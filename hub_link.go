package main

// This helper's side of the social features: which hub it uses, the
// player's account there, the copy of the player's view that tablets read,
// the tablet-facing routes, and (when the player hosts) the server that
// other helpers connect to.
//
// Nothing in this file reads telemetry. The handle is typed by the player.

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	hubLocalKey     = "local" // where the built-in hub's account is kept in the config
	hubAnswerLimit  = 2 << 20 // most a remote hub may send in one answer
	hubHoldLimit    = 8 << 20 // most of a remote hub's data this helper keeps
	hubCallTimeout  = 12 * time.Second
	hubRefusedRetry = 60 * time.Second
	hubAskGap       = 100 * time.Millisecond // least time between two state questions to a hub
)

// hubAccount is the player's account on one hub.
type hubAccount struct {
	ID     string `json:"id"`
	Secret string `json:"secret"`
	Handle string `json:"handle"`
}

// Hub is the social hub as this helper sees it.
type Hub struct {
	dir       string
	once      sync.Once
	closeOnce sync.Once
	up        atomic.Bool
	app       *App

	ctx    context.Context
	cancel context.CancelFunc
	wg     sync.WaitGroup
	client *http.Client

	mu       sync.Mutex
	closed   bool
	svc      *hubService // the built-in hub (made-up in demo mode)
	mode     string      // demo | local | remote
	url      string      // the other hub's address in remote mode
	acct     hubAccount
	state    string // ok | connecting | offline | needs-account | refused
	detail   string
	hubInfo  json.RawMessage // what the hub says about itself, shown before there is an account
	parts    map[string]json.RawMessage
	hashes   map[string]string
	mergeSeq uint64
	rev      int64
	gen      uint64
	stopSync context.CancelFunc

	host     *http.Server
	hostPort int
	hostTLS  bool
	hostErr  string
}

func newHub(dir string) *Hub { return &Hub{dir: dir} }

// hubUp returns the hub, starting it on first use.
func (a *App) hubUp() *Hub {
	h := a.hub
	h.once.Do(func() { h.start(a) })
	return h
}

func (h *Hub) start(a *App) {
	h.app = a
	h.ctx, h.cancel = context.WithCancel(context.Background())
	h.client = &http.Client{
		// A hub has no business sending this helper somewhere else.
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	h.parts, h.hashes = map[string]json.RawMessage{}, map[string]string{}
	if a.demo {
		h.svc = newDemoHubService()
		h.mode = "demo"
	} else {
		svc, err := openHubService(filepath.Join(h.dir, "hub.json"))
		if err != nil {
			log.Printf("Could not read the saved hub (%v). Social features run without saving until that is fixed.", err)
			svc = newHubService()
		}
		h.svc = svc
		h.mode = "local"
		a.cfg.view(func(c *Config) {
			if c.HubURL != "" {
				h.mode, h.url = "remote", c.HubURL
			}
			h.acct = c.HubAccounts[hubKey(c.HubURL)]
		})
	}
	h.wg.Add(1)
	go func() {
		defer h.wg.Done()
		h.svc.run(h.ctx)
	}()
	h.up.Store(true)
	h.restartSync()
}

func hubKey(url string) string {
	if url == "" {
		return hubLocalKey
	}
	return url
}

// Close stops everything and saves the built-in hub.
func (h *Hub) Close() {
	if h == nil || !h.up.Load() {
		return
	}
	h.closeOnce.Do(func() {
		h.mu.Lock()
		h.closed = true
		h.mu.Unlock()
		h.stopHosting()
		h.cancel()
		h.wg.Wait()
		h.svc.Close()
	})
}

// hubTarget is a snapshot of where requests go right now.
type hubTarget struct {
	gen  uint64
	mode string
	url  string
	acct hubAccount
	svc  *hubService
}

func (h *Hub) target() hubTarget {
	h.mu.Lock()
	defer h.mu.Unlock()
	return hubTarget{gen: h.gen, mode: h.mode, url: h.url, acct: h.acct, svc: h.svc}
}

// restartSync drops the copied view and starts following the current hub
// and account from scratch.
func (h *Hub) restartSync() {
	h.mu.Lock()
	if h.closed {
		h.mu.Unlock()
		return
	}
	if h.stopSync != nil {
		h.stopSync()
	}
	h.gen++
	gen := h.gen
	h.parts, h.hashes = map[string]json.RawMessage{}, map[string]string{}
	h.mergeSeq++
	h.hubInfo = nil
	h.state, h.detail = "connecting", ""
	if h.acct.ID == "" {
		h.state = "needs-account"
	}
	ctx, cancel := context.WithCancel(h.ctx)
	h.stopSync = cancel
	h.rev++
	rev := h.rev
	h.wg.Add(1)
	h.mu.Unlock()
	h.app.live.noteData("hub", rev)
	go h.syncLoop(ctx, gen)
}

func (h *Hub) setState(gen uint64, state, detail string) {
	h.mu.Lock()
	if h.gen != gen || (h.state == state && h.detail == detail) {
		h.mu.Unlock()
		return
	}
	h.state, h.detail = state, detail
	h.rev++
	rev := h.rev
	h.mu.Unlock()
	h.app.live.noteData("hub", rev)
}

func sleepCtx(ctx context.Context, d time.Duration) {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
	case <-t.C:
	}
}

// syncLoop keeps the copy of the player's view up to date. For the built-in
// hub this is a function call that waits; for a remote hub it is a long poll.
func (h *Hub) syncLoop(ctx context.Context, gen uint64) {
	defer h.wg.Done()
	backoff := 2 * time.Second
	var asked time.Time
	for ctx.Err() == nil {
		t := h.target()
		if t.gen != gen {
			return
		}
		// A hub that answers at once every time (broken, or unfriendly) must
		// not keep this helper spinning.
		if gap := hubAskGap - time.Since(asked); gap > 0 {
			sleepCtx(ctx, gap)
		}
		asked = time.Now()
		if t.acct.ID == "" {
			h.setState(gen, "needs-account", "")
			h.loadHello(ctx, gen, t)
			sleepCtx(ctx, 30*time.Second) // creating an account restarts this loop
			continue
		}
		h.mu.Lock()
		have := make(map[string]string, len(h.hashes))
		for k, v := range h.hashes {
			have[k] = v
		}
		seq := h.mergeSeq
		// Ask without waiting until the copy is known to be good. A waiting
		// question only comes back when something changes, and the screen
		// would say "offline" until then although the hub is back.
		quick := len(h.parts) == 0 || h.state != "ok"
		h.mu.Unlock()
		wait := hubPollMax
		if quick {
			wait = 0
		}
		ans, e := h.callState(ctx, t, have, wait)
		if ctx.Err() != nil {
			return
		}
		if e != nil {
			switch e.Code {
			case "auth":
				h.setState(gen, "refused", "The hub does not know this account any more. You can make a new one.")
				sleepCtx(ctx, hubRefusedRetry)
			case "rate":
				sleepCtx(ctx, time.Duration(clampInt(e.Wait, 2, 120))*time.Second)
			default:
				h.setState(gen, "offline", e.Msg)
				sleepCtx(ctx, backoff)
				if backoff *= 2; backoff > 30*time.Second {
					backoff = 30 * time.Second
				}
			}
			continue
		}
		backoff = 2 * time.Second
		if h.merge(gen, seq, ans) {
			h.mu.Lock()
			tooMuch := h.gen == gen && h.state == "offline"
			h.mu.Unlock()
			if tooMuch { // the hub sent more than this helper keeps: do not ask again at once
				sleepCtx(ctx, hubRefusedRetry)
			}
		}
	}
}

// loadHello fetches what a hub says about itself, for the screen that asks
// the player to choose a handle.
func (h *Hub) loadHello(ctx context.Context, gen uint64, t hubTarget) {
	var info map[string]any
	if t.mode == "remote" {
		if e := h.remote(ctx, http.MethodGet, t.url+"/hub/v1/hello", hubAccount{}, nil, &info, hubCallTimeout); e != nil {
			h.mu.Lock()
			if h.gen == gen {
				h.detail = e.Msg
			}
			h.mu.Unlock()
			return
		}
	} else {
		info = t.svc.hello()
	}
	// What a hub says about itself is somebody else's data: take only a count
	// and one of the two known words from it, whatever it sends.
	users := 0
	switch n := info["users"].(type) {
	case int:
		users = n
	case float64:
		if n >= 0 && n < 1e7 {
			users = int(n)
		}
	}
	registration := "open"
	if s, _ := info["registration"].(string); s == "closed" {
		registration = "closed"
	}
	b, err := json.Marshal(map[string]any{
		"name": cleanText(fmt.Sprint(info["name"]), 40), "motd": cleanText(fmt.Sprint(info["motd"]), 200),
		"users": users, "registration": registration, "admin": false, "demo": t.mode == "demo",
	})
	if err != nil {
		return
	}
	h.mu.Lock()
	changed := h.gen == gen && !bytes.Equal(h.hubInfo, b)
	var rev int64
	if changed {
		h.hubInfo = b
		h.rev++
		rev = h.rev
	}
	h.mu.Unlock()
	if changed {
		h.app.live.noteData("hub", rev)
	}
}

var rePartName = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9:_-]{0,47}$`)

// merge applies an answer to the copied view. It reports false when the
// answer was based on an older copy and must be asked for again.
func (h *Hub) merge(gen, seq uint64, ans hubStateAnswer) bool {
	h.mu.Lock()
	if h.gen != gen {
		h.mu.Unlock()
		return true
	}
	if h.mergeSeq != seq {
		h.mu.Unlock()
		return false
	}
	changed := false
	for name, raw := range ans.Parts {
		if !rePartName.MatchString(name) || len(h.parts) >= 64 && h.parts[name] == nil {
			continue
		}
		h.parts[name] = raw
		hash := ans.Hashes[name]
		if len(hash) > 64 {
			hash = "" // not one of ours: the part is simply asked for in full next time
		}
		h.hashes[name] = hash
		changed = true
	}
	for _, name := range ans.Gone {
		if _, ok := h.parts[name]; ok {
			delete(h.parts, name)
			delete(h.hashes, name)
			changed = true
		}
	}
	total := 0
	for _, raw := range h.parts {
		total += len(raw)
	}
	if total > hubHoldLimit {
		h.parts, h.hashes = map[string]json.RawMessage{}, map[string]string{}
		h.state, h.detail = "offline", "The hub sent more data than this helper accepts."
		changed = true
	} else if h.state != "ok" {
		h.state, h.detail = "ok", ""
		changed = true
	}
	var rev int64
	if changed {
		h.mergeSeq++
		h.rev++
		rev = h.rev
	}
	h.mu.Unlock()
	if changed {
		h.app.live.noteData("hub", rev)
	}
	return true
}

// refresh brings the copied view up to date right now, so a tablet that
// just did something sees the result at once.
func (h *Hub) refresh(ctx context.Context) {
	for i := 0; i < 3; i++ {
		t := h.target()
		if t.acct.ID == "" {
			return
		}
		h.mu.Lock()
		have := make(map[string]string, len(h.hashes))
		for k, v := range h.hashes {
			have[k] = v
		}
		seq := h.mergeSeq
		h.mu.Unlock()
		ans, e := h.callState(ctx, t, have, 0)
		if e != nil || h.merge(t.gen, seq, ans) {
			return
		}
	}
}

// ---- talking to a hub ---------------------------------------------------------

func (h *Hub) callState(ctx context.Context, t hubTarget, have map[string]string, wait time.Duration) (hubStateAnswer, *hubErr) {
	if t.mode != "remote" {
		return t.svc.pollState(ctx, t.acct.ID, have, wait)
	}
	var out hubStateAnswer
	body := map[string]any{"have": have, "wait": int(wait / time.Second)}
	if e := h.remote(ctx, http.MethodPost, t.url+"/hub/v1/state", t.acct, body, &out, wait+hubCallTimeout); e != nil {
		return out, e
	}
	if len(out.Parts) > 64 || len(out.Gone) > 256 {
		return out, &hubErr{Code: "not-hub", Msg: "The hub sent an answer this helper does not understand."}
	}
	return out, nil
}

// remote sends one request to another hub and reads its JSON answer.
func (h *Hub) remote(ctx context.Context, method, addr string, acct hubAccount, body, out any, timeout time.Duration) *hubErr {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	var rd io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return errBad("The request was not understood.")
		}
		rd = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, addr, rd)
	if err != nil {
		return &hubErr{Code: "bad-address", Msg: "That hub address does not look right."}
	}
	req.Header.Set("User-Agent", "VerseCompanion/"+version)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if acct.ID != "" {
		req.Header.Set("Authorization", "Bearer "+acct.ID+"."+acct.Secret)
	}
	resp, err := h.client.Do(req)
	if err != nil {
		return &hubErr{Code: "offline", Msg: "Cannot reach the hub. Check the address, and that the hub is running."}
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, hubAnswerLimit+1))
	if err != nil || len(raw) > hubAnswerLimit {
		return &hubErr{Code: "offline", Msg: "The hub's answer was cut off or too large."}
	}
	var env struct {
		OK    bool   `json:"ok"`
		Error string `json:"error"`
		Code  string `json:"code"`
		Wait  int    `json:"wait"`
	}
	if json.Unmarshal(raw, &env) != nil {
		return &hubErr{Code: "not-hub", Msg: "That address did not answer like a Verse Companion hub."}
	}
	msg := cleanText(env.Error, 300)
	switch {
	case resp.StatusCode == http.StatusUnauthorized:
		return &hubErr{Code: "auth", Msg: errNoAccount.Msg}
	case resp.StatusCode == http.StatusTooManyRequests:
		if msg == "" {
			msg = "The hub asked to slow down. Try again in a moment."
		}
		return &hubErr{Code: "rate", Msg: msg, Wait: clampInt(env.Wait, 1, 3600)}
	case !env.OK:
		code := cleanText(env.Code, 24)
		if code == "" {
			code = "refused"
		}
		if msg == "" {
			msg = fmt.Sprintf("The hub refused (%d).", resp.StatusCode)
		}
		return &hubErr{Code: code, Msg: msg}
	}
	if out != nil && json.Unmarshal(raw, out) != nil {
		return &hubErr{Code: "not-hub", Msg: "The hub sent an answer this helper does not understand."}
	}
	return nil
}

var reRemoteID = regexp.MustCompile(`^[a-z0-9]{2,40}$`)

// register makes an account on the hub t points at.
func (h *Hub) register(ctx context.Context, t hubTarget, handle, code string) (hubAccount, *hubErr) {
	handle, e := checkHandle(handle)
	if e != nil {
		return hubAccount{}, e
	}
	if t.mode != "remote" {
		id, secret, e := t.svc.Register(handle, "", true)
		if e != nil {
			return hubAccount{}, e
		}
		return hubAccount{ID: id, Secret: secret, Handle: handle}, nil
	}
	var out struct {
		ID     string `json:"id"`
		Secret string `json:"secret"`
	}
	body := map[string]string{"handle": handle, "code": strings.TrimSpace(code)}
	if e := h.remote(ctx, http.MethodPost, t.url+"/hub/v1/register", hubAccount{}, body, &out, hubCallTimeout); e != nil {
		return hubAccount{}, e
	}
	if !reRemoteID.MatchString(out.ID) || out.Secret == "" || len(out.Secret) > 150 || strings.ContainsAny(out.Secret, " \r\n\t") {
		return hubAccount{}, &hubErr{Code: "not-hub", Msg: "The hub sent an answer this helper does not understand."}
	}
	return hubAccount{ID: out.ID, Secret: out.Secret, Handle: handle}, nil
}

// do runs one operation for the player on the current hub.
func (h *Hub) do(ctx context.Context, op string, a json.RawMessage) (json.RawMessage, *hubErr) {
	t := h.target()
	if t.acct.ID == "" {
		return nil, &hubErr{Code: "no-account", Msg: "Choose a handle first."}
	}
	var res json.RawMessage
	if t.mode != "remote" {
		v, e := t.svc.Do(t.acct.ID, op, a)
		if e != nil {
			return nil, e
		}
		res, _ = json.Marshal(v)
	} else {
		var out struct {
			R json.RawMessage `json:"r"`
		}
		if len(a) == 0 {
			a = json.RawMessage("null")
		}
		body := map[string]any{"op": op, "a": a}
		if e := h.remote(ctx, http.MethodPost, t.url+"/hub/v1/do", t.acct, body, &out, hubCallTimeout); e != nil {
			return nil, e
		}
		res = out.R
	}
	if len(res) == 0 {
		res = json.RawMessage("{}")
	}
	switch op {
	case "me.delete":
		h.saveAccount(t, hubAccount{})
		return res, nil
	case "me.rename":
		var r struct {
			Handle string `json:"handle"`
		}
		if json.Unmarshal(res, &r) == nil && reHandle.MatchString(r.Handle) {
			acct := t.acct
			acct.Handle = r.Handle
			h.storeAccount(t, acct)
		}
	}
	h.refresh(ctx)
	return res, nil
}

// storeAccount remembers an account (in the config, except in demo mode).
func (h *Hub) storeAccount(t hubTarget, acct hubAccount) {
	h.mu.Lock()
	if h.gen == t.gen {
		h.acct = acct
	}
	h.mu.Unlock()
	if t.mode == "demo" {
		return
	}
	key := hubKey(t.url)
	if err := h.app.cfg.edit(func(c *Config) {
		if c.HubAccounts == nil {
			c.HubAccounts = map[string]hubAccount{}
		}
		if acct.ID == "" {
			delete(c.HubAccounts, key)
		} else {
			c.HubAccounts[key] = acct
		}
	}); err != nil {
		log.Printf("Could not save the hub account: %v", err)
	}
}

// saveAccount is storeAccount followed by a fresh start of the sync.
func (h *Hub) saveAccount(t hubTarget, acct hubAccount) {
	h.storeAccount(t, acct)
	h.restartSync()
}

// switchTo points this helper at another hub.
func (h *Hub) switchTo(mode, addr string, acct hubAccount) {
	h.mu.Lock()
	h.mode, h.url, h.acct = mode, addr, acct
	h.mu.Unlock()
	h.restartSync()
}

// normalHubURL tidies an address typed by the player.
func normalHubURL(s string) (string, *hubErr) {
	bad := &hubErr{Code: "bad-address", Msg: "A hub address looks like http://203.0.113.5:8766 or https://hub.example.org"}
	s = strings.TrimSpace(s)
	if s == "" || len(s) > 200 || strings.ContainsAny(s, " \t\r\n") {
		return "", bad
	}
	if !strings.Contains(s, "://") {
		s = "http://" + s
	}
	u, err := url.Parse(s)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return "", bad
	}
	return u.Scheme + "://" + strings.ToLower(u.Host) + strings.TrimRight(u.Path, "/"), nil
}

// ---- hosting -------------------------------------------------------------------

// startHosting serves the built-in hub to other helpers on its own port.
func (h *Hub) startHosting() error {
	var port int
	var cert, key string
	var trust bool
	h.app.cfg.view(func(c *Config) { port, cert, key, trust = c.HubPort, c.HubCert, c.HubKey, c.HubTrustProxy })
	h.mu.Lock()
	if h.closed {
		h.mu.Unlock()
		return fmt.Errorf("the helper is shutting down")
	}
	if h.host != nil && h.hostPort == port {
		h.mu.Unlock()
		return nil
	}
	h.mu.Unlock()
	h.stopHosting()

	useTLS := cert != "" && key != ""
	if useTLS {
		// Find out now, while the player is looking, not after the switch went on.
		if _, err := tls.LoadX509KeyPair(cert, key); err != nil {
			h.mu.Lock()
			h.hostErr = "Could not read the certificate files named in the settings (hubCert and hubKey)."
			h.mu.Unlock()
			return err
		}
	}
	h.svc.ensureCode()
	ln, err := net.Listen("tcp", fmt.Sprintf(":%d", port))
	if err != nil {
		h.mu.Lock()
		h.hostErr = fmt.Sprintf("Could not open port %d. Something else may be using it.", port)
		h.mu.Unlock()
		return err
	}
	face := newHubHTTP(h.svc, trust)
	srv := face.server()
	ln = face.listen(ln)
	h.mu.Lock()
	h.host, h.hostPort, h.hostTLS, h.hostErr = srv, port, useTLS, ""
	h.mu.Unlock()
	go func() {
		var err error
		if useTLS {
			err = srv.ServeTLS(ln, cert, key)
		} else {
			err = srv.Serve(ln)
		}
		if err != nil && err != http.ErrServerClosed {
			log.Printf("The shared hub stopped: %v", err)
			h.mu.Lock()
			stopped := h.host == srv
			if stopped {
				h.host = nil
				h.hostErr = "The shared hub stopped: " + err.Error()
			}
			h.mu.Unlock()
			if stopped {
				h.bumpRev()
			}
		}
	}()
	return nil
}

func (h *Hub) stopHosting() {
	h.mu.Lock()
	srv := h.host
	h.host = nil
	h.mu.Unlock()
	if srv == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
	defer cancel()
	if srv.Shutdown(ctx) != nil {
		srv.Close() // long polls do not end by themselves
	}
}

func (h *Hub) hostingView() map[string]any {
	h.mu.Lock()
	on, port, tls, herr, mode := h.host != nil, h.hostPort, h.hostTLS, h.hostErr, h.mode
	svc := h.svc
	h.mu.Unlock()
	if !on {
		h.app.cfg.view(func(c *Config) { port = c.HubPort })
	}
	code := ""
	if mode == "local" {
		svc.mu.Lock()
		code = svc.d.Code
		svc.mu.Unlock()
	}
	addrs := lanAddresses()
	if addrs == nil {
		addrs = []string{}
	}
	return map[string]any{"on": on, "port": port, "code": code, "addresses": addrs, "https": tls, "error": herr, "canHost": mode == "local"}
}

// ---- what tablets read -----------------------------------------------------------

// view is the answer to GET /api/hub/state.
func (h *Hub) view() map[string]any {
	hosting := h.hostingView()
	h.mu.Lock()
	defer h.mu.Unlock()
	state := map[string]json.RawMessage{}
	type orgPart struct {
		name string
		raw  json.RawMessage
	}
	var orgs []orgPart
	for name, raw := range h.parts {
		if strings.HasPrefix(name, "org:") {
			var o struct {
				Name string `json:"name"`
			}
			json.Unmarshal(raw, &o)
			orgs = append(orgs, orgPart{o.Name, raw})
			continue
		}
		state[name] = raw
	}
	if len(h.parts) > 0 {
		sort.Slice(orgs, func(i, j int) bool { return lessFold(orgs[i].name, orgs[j].name) })
		list := make([]json.RawMessage, 0, len(orgs))
		for _, o := range orgs {
			list = append(list, o.raw)
		}
		b, _ := json.Marshal(list)
		state["orgs"] = b
	} else if h.hubInfo != nil {
		state["hub"] = h.hubInfo
	}
	return map[string]any{
		"ok": true, "rev": h.rev, "state": state,
		"conn": map[string]any{"mode": h.mode, "state": h.state, "detail": h.detail, "url": h.url, "handle": h.acct.Handle, "hosting": hosting},
	}
}

func (a *App) hubRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/hub/state", a.auth(a.handleHubState))
	mux.HandleFunc("POST /api/hub/do", a.auth(a.handleHubDo))
	mux.HandleFunc("POST /api/hub/account", a.auth(a.handleHubAccount))
	mux.HandleFunc("POST /api/hub/join", a.auth(a.handleHubJoin))
	mux.HandleFunc("POST /api/hub/leave", a.auth(a.handleHubLeave))
	mux.HandleFunc("POST /api/hub/host", a.auth(a.handleHubHost))
	mux.HandleFunc("POST /api/hub/test", a.auth(a.handleHubTest))
}

// hubSay answers a tablet after a hub said no. The request itself reached
// the helper fine, so the status stays 200 and "ok" is false.
func hubSay(w http.ResponseWriter, e *hubErr) {
	out := map[string]any{"ok": false, "error": e.Msg, "code": e.Code}
	if e.Wait > 0 {
		out["wait"] = e.Wait
	}
	writeJSON(w, http.StatusOK, out)
}

func (a *App) handleHubState(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, a.hubUp().view())
}

func (a *App) handleHubDo(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Op string          `json:"op"`
		A  json.RawMessage `json:"a"`
	}
	if !readJSON(w, r, &req, hubBodyLimit) {
		return
	}
	res, e := a.hubUp().do(r.Context(), req.Op, req.A)
	if e != nil {
		hubSay(w, e)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "r": res})
}

// handleHubAccount creates the player's account on the hub in use.
func (a *App) handleHubAccount(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Handle string `json:"handle"`
		Code   string `json:"code"`
	}
	if !readJSON(w, r, &req, 4096) {
		return
	}
	h := a.hubUp()
	t := h.target()
	h.mu.Lock()
	state := h.state
	h.mu.Unlock()
	if t.acct.ID != "" && state != "refused" {
		hubSay(w, errTaken("This helper already has an account on this hub ("+t.acct.Handle+"). You can rename it instead."))
		return
	}
	acct, e := h.register(r.Context(), t, req.Handle, req.Code)
	if e != nil {
		hubSay(w, e)
		return
	}
	h.saveAccount(t, acct)
	h.refresh(r.Context())
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "id": acct.ID, "handle": acct.Handle})
}

// handleHubJoin switches this helper to somebody else's hub.
func (a *App) handleHubJoin(w http.ResponseWriter, r *http.Request) {
	var req struct {
		URL    string `json:"url"`
		Code   string `json:"code"`
		Handle string `json:"handle"`
	}
	if !readJSON(w, r, &req, 4096) {
		return
	}
	h := a.hubUp()
	if a.demo {
		hubSay(w, errNo("Demo mode uses a made-up hub. Start the helper without -demo to join a real one."))
		return
	}
	h.mu.Lock()
	hosting := h.host != nil
	h.mu.Unlock()
	if hosting {
		hubSay(w, errNo("You are hosting a hub. Stop hosting before you join another one."))
		return
	}
	addr, e := normalHubURL(req.URL)
	if e != nil {
		hubSay(w, e)
		return
	}
	var hello struct {
		Name string `json:"name"`
		API  int    `json:"api"`
	}
	if e := h.remote(r.Context(), http.MethodGet, addr+"/hub/v1/hello", hubAccount{}, nil, &hello, hubCallTimeout); e != nil {
		hubSay(w, e)
		return
	}
	if hello.API != hubAPI {
		hubSay(w, &hubErr{Code: "version", Msg: "That hub speaks a different version. Both sides need the same version of Verse Companion."})
		return
	}
	t := hubTarget{mode: "remote", url: addr}
	a.cfg.view(func(c *Config) { t.acct = c.HubAccounts[addr] })
	if t.acct.ID != "" { // an account from an earlier visit: is it still good?
		if _, e := h.callState(r.Context(), t, nil, 0); e != nil {
			if e.Code != "auth" {
				hubSay(w, e)
				return
			}
			t.acct = hubAccount{}
		}
	}
	if t.acct.ID == "" {
		if strings.TrimSpace(req.Handle) == "" {
			hubSay(w, &hubErr{Code: "needs-handle", Msg: "Choose a handle for this hub."})
			return
		}
		acct, e := h.register(r.Context(), t, req.Handle, req.Code)
		if e != nil {
			hubSay(w, e)
			return
		}
		t.acct = acct
	}
	if err := a.cfg.edit(func(c *Config) {
		c.HubURL = addr
		if c.HubAccounts == nil {
			c.HubAccounts = map[string]hubAccount{}
		}
		c.HubAccounts[addr] = t.acct
	}); err != nil {
		fail(w, http.StatusInternalServerError, "Could not save settings: "+err.Error())
		return
	}
	h.switchTo("remote", addr, t.acct)
	h.refresh(r.Context())
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "url": addr, "name": cleanText(hello.Name, 40), "handle": t.acct.Handle})
}

// handleHubLeave goes back to the built-in hub. The account on the other
// hub is kept, so joining again later needs no new handle.
func (a *App) handleHubLeave(w http.ResponseWriter, r *http.Request) {
	h := a.hubUp()
	if t := h.target(); t.mode != "remote" {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
		return
	}
	var acct hubAccount
	if err := a.cfg.edit(func(c *Config) {
		c.HubURL = ""
		acct = c.HubAccounts[hubLocalKey]
	}); err != nil {
		fail(w, http.StatusInternalServerError, "Could not save settings: "+err.Error())
		return
	}
	h.switchTo("local", "", acct)
	h.refresh(r.Context())
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// handleHubHost starts or stops sharing the built-in hub with other helpers.
func (a *App) handleHubHost(w http.ResponseWriter, r *http.Request) {
	var req struct {
		On   bool   `json:"on"`
		Name string `json:"name"`
		Port int    `json:"port"`
	}
	if !readJSON(w, r, &req, 4096) {
		return
	}
	h := a.hubUp()
	t := h.target()
	if t.mode == "demo" {
		hubSay(w, errNo("Demo mode uses a made-up hub that cannot be shared. Start the helper without -demo to host."))
		return
	}
	if t.mode == "remote" {
		hubSay(w, errNo("You are connected to someone else's hub. Leave it first, then host your own."))
		return
	}
	if req.Port != 0 && (req.Port < 1024 || req.Port > 65535) {
		hubSay(w, errBad("Pick a port between 1024 and 65535."))
		return
	}
	var mainPort int
	a.cfg.view(func(c *Config) { mainPort = c.Port })
	if req.Port == mainPort {
		hubSay(w, errBad("That port is the one tablets use. Pick a different one for the hub."))
		return
	}
	if !req.On {
		h.stopHosting()
		if err := a.cfg.edit(func(c *Config) { c.HubHost = false }); err != nil {
			fail(w, http.StatusInternalServerError, "Could not save settings: "+err.Error())
			return
		}
		h.bumpRev()
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "hosting": h.hostingView()})
		return
	}
	if name := cleanText(req.Name, 40); name != "" {
		t.svc.mu.Lock()
		t.svc.d.Name = name
		t.svc.bump()
		t.svc.mu.Unlock()
	}
	if req.Port != 0 {
		if err := a.cfg.edit(func(c *Config) { c.HubPort = req.Port }); err != nil {
			fail(w, http.StatusInternalServerError, "Could not save settings: "+err.Error())
			return
		}
	}
	if err := h.startHosting(); err != nil {
		h.bumpRev()
		hubSay(w, &hubErr{Code: "port", Msg: h.hostingView()["error"].(string)})
		return
	}
	if err := a.cfg.edit(func(c *Config) { c.HubHost = true }); err != nil {
		fail(w, http.StatusInternalServerError, "Could not save settings: "+err.Error())
		return
	}
	h.bumpRev()
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "hosting": h.hostingView()})
}

// bumpRev tells tablets that something about the connection changed.
func (h *Hub) bumpRev() {
	h.mu.Lock()
	h.rev++
	rev := h.rev
	h.mu.Unlock()
	h.app.live.noteData("hub", rev)
}

// handleHubTest asks a hub who it is, without joining.
func (a *App) handleHubTest(w http.ResponseWriter, r *http.Request) {
	var req struct {
		URL string `json:"url"`
	}
	if !readJSON(w, r, &req, 4096) {
		return
	}
	h := a.hubUp()
	addr, e := normalHubURL(req.URL)
	if e != nil {
		hubSay(w, e)
		return
	}
	var hello struct {
		Name         string `json:"name"`
		Motd         string `json:"motd"`
		Version      string `json:"version"`
		API          int    `json:"api"`
		NeedsCode    bool   `json:"needsCode"`
		Registration string `json:"registration"`
		Users        int    `json:"users"`
	}
	if e := h.remote(r.Context(), http.MethodGet, addr+"/hub/v1/hello", hubAccount{}, nil, &hello, hubCallTimeout); e != nil {
		hubSay(w, e)
		return
	}
	var known bool
	a.cfg.view(func(c *Config) { known = c.HubAccounts[addr].ID != "" })
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true, "url": addr, "name": cleanText(hello.Name, 40), "motd": cleanText(hello.Motd, 200),
		"version": cleanText(hello.Version, 20), "sameVersion": hello.API == hubAPI, "needsCode": hello.NeedsCode,
		"registration": cleanText(hello.Registration, 10), "users": hello.Users, "haveAccount": known,
		"encrypted": strings.HasPrefix(addr, "https://"),
	})
}

// ---- wiring used by main.go ---------------------------------------------------

// startSharedHub brings the hub up with the helper and, if the player chose
// to host, shares it with other helpers.
func (a *App) startSharedHub(ctx context.Context) {
	h := a.hubUp()
	var host bool
	a.cfg.view(func(c *Config) { host = c.HubHost })
	if host && !a.demo && h.target().mode == "local" {
		if err := h.startHosting(); err != nil {
			log.Printf("Could not share the hub with friends: %v", err)
		} else {
			v := h.hostingView()
			fmt.Printf("  Sharing your hub with friends on port %v. Join code: %v\n\n", v["port"], v["code"])
		}
	}
}

func (a *App) hubDiag() map[string]any {
	h := a.hub
	if h == nil || !h.up.Load() {
		return map[string]any{"started": false}
	}
	t := h.target()
	h.mu.Lock()
	out := map[string]any{"started": true, "mode": h.mode, "state": h.state, "detail": h.detail, "url": h.url,
		"account": h.acct.ID != "", "parts": len(h.parts), "rev": h.rev}
	h.mu.Unlock()
	out["hosting"] = h.hostingView()
	t.svc.mu.Lock()
	out["builtIn"] = map[string]any{"players": len(t.svc.d.Users), "orgs": len(t.svc.d.Orgs), "parties": len(t.svc.d.Parties), "saved": t.svc.path != ""}
	t.svc.mu.Unlock()
	return out
}

// runHubOnly serves just a hub, for a small server ("-hub").
func runHubOnly(ctx context.Context, a *App) {
	var port int
	var cert, key, admin string
	var trust bool
	a.cfg.view(func(c *Config) {
		port, cert, key, trust, admin = c.HubPort, c.HubCert, c.HubKey, c.HubTrustProxy, c.HubAdminHandle
	})
	path := filepath.Join(a.hub.dir, "hub.json")
	svc, err := openHubService(path)
	if err != nil {
		fatal("Could not read the saved hub %s:\n  %v\n\n  Fix the file, or move it away to start with an empty hub.", path, err)
	}
	svc.mu.Lock()
	svc.adminHandle = strings.TrimSpace(admin)
	if svc.adminHandle != "" && svc.d.Admin == "" {
		if u := svc.userByHandle(svc.adminHandle); u != nil {
			svc.d.Admin = u.ID
			svc.markDirty()
		}
	}
	name, players := svc.d.Name, len(svc.d.Users)
	svc.mu.Unlock()
	code := svc.ensureCode()
	go svc.run(ctx)

	face := newHubHTTP(svc, trust)
	srv := face.server()
	ln, err := net.Listen("tcp", fmt.Sprintf(":%d", port))
	if err != nil {
		fatal("Could not open port %d: %v\n\n  Is a hub already running? If another program uses that port,\n  change \"hubPort\" in %s.", port, err, a.cfg.path)
	}
	ln = face.listen(ln)
	useTLS := cert != "" && key != ""
	scheme := "http"
	if useTLS {
		scheme = "https"
	}
	fmt.Println()
	fmt.Println("  Verse Companion hub", version, "(hub only)")
	fmt.Println("  Unofficial fan-made tool. Not endorsed by or affiliated with")
	fmt.Println("  Cloud Imperium Games or Roberts Space Industries.")
	fmt.Println()
	fmt.Printf("  Hub name:   %s (%d players so far)\n", name, players)
	fmt.Println("  Join code: ", code)
	fmt.Println("  Players enter this address and the join code in the app:")
	addrs := lanAddresses()
	if len(addrs) == 0 {
		fmt.Printf("      %s://<this machine's address>:%d\n", scheme, port)
	}
	for _, ip := range addrs {
		fmt.Printf("      %s://%s:%d\n", scheme, ip, port)
	}
	if !useTLS {
		fmt.Println("  Not encrypted by itself: put it behind an HTTPS proxy or a VPN, or set")
		fmt.Println("  \"hubCert\" and \"hubKey\" in", a.cfg.path)
	}
	fmt.Println("  Data is saved in", path)
	fmt.Println("  Press Ctrl+C to stop.")
	fmt.Println()
	go func() {
		<-ctx.Done()
		sctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
		defer cancel()
		if srv.Shutdown(sctx) != nil {
			srv.Close()
		}
	}()
	if useTLS {
		err = srv.ServeTLS(ln, cert, key)
	} else {
		err = srv.Serve(ln)
	}
	svc.Close()
	if err != nil && err != http.ErrServerClosed {
		fatal("The hub stopped: %v", err)
	}
}
