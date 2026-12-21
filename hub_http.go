package main

// The network face of a hub: what other helpers talk to. It can end up on
// the open internet, so every request is limited in size and rate, every
// account call needs the account's key, and web pages are turned away.

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	hubBodyLimit     = 64 << 10
	maxHubConns      = 2048 // connections a shared hub holds open at one time
	maxHubConnsPerIP = 64   // and from one address
)

type hubHTTP struct {
	svc        *hubService
	trustProxy bool         // read the caller's address from X-Forwarded-For (one proxy in front)
	general    *rateLimiter // every request, per address
	regs       *rateLimiter // new accounts, per address
	badCode    *rateLimiter // wrong join codes, per address
	badAuth    *rateLimiter // wrong account keys, per address
}

func newHubHTTP(svc *hubService, trustProxy bool) *hubHTTP {
	return &hubHTTP{
		svc: svc, trustProxy: trustProxy,
		general: newRateLimiter(240, 50*time.Millisecond), // bursts of 240, then 20 a second
		regs:    newRateLimiter(10, 6*time.Minute),        // 10 new accounts, then 10 an hour
		badCode: newRateLimiter(10, time.Minute),          // 10 wrong codes, then one a minute
		badAuth: newRateLimiter(20, 3*time.Second),        // 20 wrong keys, then 20 a minute
	}
}

func (s *hubHTTP) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /hub/v1/hello", s.guard(s.handleHello))
	mux.HandleFunc("POST /hub/v1/register", s.guard(s.handleRegister))
	mux.HandleFunc("POST /hub/v1/do", s.guard(s.handleDo))
	mux.HandleFunc("POST /hub/v1/state", s.guard(s.handleState))
	mux.HandleFunc("/", s.guard(func(w http.ResponseWriter, r *http.Request, ip string) {
		hubFail(w, http.StatusNotFound, "not-found", "This is a Verse Companion hub. There is nothing to open in a browser.")
	}))
	return mux
}

// server wraps the handler with timeouts that suit long polls.
func (s *hubHTTP) server() *http.Server {
	return &http.Server{
		Handler: s.handler(), ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 20 * time.Second,
		WriteTimeout: hubPollMax + 15*time.Second, IdleTimeout: 90 * time.Second, MaxHeaderBytes: 16 << 10,
	}
}

func hubFail(w http.ResponseWriter, status int, code, msg string) {
	writeJSON(w, status, map[string]any{"ok": false, "error": msg, "code": code})
}

func hubSlowDown(w http.ResponseWriter, secs int, msg string) {
	if secs < 1 {
		secs = 1
	}
	if msg == "" {
		msg = "Too many requests. Try again in " + strconv.Itoa(secs) + " seconds."
		if secs == 1 {
			msg = "Too many requests. Try again in a second."
		}
	}
	w.Header().Set("Retry-After", strconv.Itoa(secs))
	writeJSON(w, http.StatusTooManyRequests, map[string]any{"ok": false, "error": msg, "code": "rate", "wait": secs})
}

// clientIP is the address a request is counted under. Behind a proxy
// (hubTrustProxy) that is the last address in X-Forwarded-For: the one the
// proxy wrote itself, whatever the caller put in front of it. The header is
// only believed when the connection comes from this machine or a private
// network, which is where such a proxy runs.
func (s *hubHTTP) clientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	ip := net.ParseIP(host)
	if s.trustProxy && ip != nil && (ip.IsLoopback() || ip.IsPrivate()) {
		list := strings.Split(strings.Join(r.Header.Values("X-Forwarded-For"), ","), ",")
		if fwd := net.ParseIP(strings.TrimSpace(list[len(list)-1])); fwd != nil {
			ip = fwd
		}
	}
	return ipKey(ip, host)
}

// ipKey is what limits are counted by: the address itself for IPv4, the /64
// for IPv6 (one caller usually has a whole /64 to pick addresses from).
func ipKey(ip net.IP, fallback string) string {
	if ip == nil {
		return fallback
	}
	if v4 := ip.To4(); v4 != nil {
		return v4.String()
	}
	return ip.Mask(net.CIDRMask(64, 128)).String()
}

// hubListener caps how many connections a shared hub holds open, in all and
// per address, so nobody can use them up by opening many and saying nothing.
type hubListener struct {
	net.Listener
	perIP int // 0 = no cap per address (behind a proxy every caller looks the same)
	mu    sync.Mutex
	total int
	byIP  map[string]int
}

// listen wraps the listener a shared hub is served on.
func (s *hubHTTP) listen(ln net.Listener) net.Listener {
	l := &hubListener{Listener: ln, perIP: maxHubConnsPerIP, byIP: map[string]int{}}
	if s.trustProxy {
		l.perIP = 0
	}
	return l
}

func (l *hubListener) Accept() (net.Conn, error) {
	for {
		c, err := l.Listener.Accept()
		if err != nil {
			return nil, err
		}
		key := c.RemoteAddr().String()
		if a, ok := c.RemoteAddr().(*net.TCPAddr); ok {
			key = ipKey(a.IP, key)
		}
		l.mu.Lock()
		if l.total >= maxHubConns || (l.perIP > 0 && l.byIP[key] >= l.perIP) {
			l.mu.Unlock()
			c.Close()
			continue
		}
		l.total++
		l.byIP[key]++
		l.mu.Unlock()
		return &hubConn{Conn: c, l: l, key: key}, nil
	}
}

type hubConn struct {
	net.Conn
	l    *hubListener
	key  string
	once sync.Once
}

func (c *hubConn) Close() error {
	c.once.Do(func() {
		c.l.mu.Lock()
		c.l.total--
		if c.l.byIP[c.key]--; c.l.byIP[c.key] <= 0 {
			delete(c.l.byIP, c.key)
		}
		c.l.mu.Unlock()
	})
	return c.Conn.Close()
}

type hubHandler func(w http.ResponseWriter, r *http.Request, ip string)

func (s *hubHTTP) guard(next hubHandler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		// Helpers never send these headers; a browser running a web page
		// does. ("none" is a person typing the address into a browser.)
		if site := r.Header.Get("Sec-Fetch-Site"); r.Header.Get("Origin") != "" || (site != "" && site != "none") {
			hubFail(w, http.StatusForbidden, "origin", "Hubs only talk to Verse Companion helpers, not to web pages.")
			return
		}
		ip := s.clientIP(r)
		if ok, wait := s.general.take(ip); !ok {
			hubSlowDown(w, waitSecs(wait), "")
			return
		}
		if r.Method == http.MethodPost {
			// A web form cannot send JSON as JSON without the browser asking first.
			if ct, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); ct != "application/json" {
				hubFail(w, http.StatusUnsupportedMediaType, "bad-request", "The request was not understood.")
				return
			}
		}
		r.Body = http.MaxBytesReader(w, r.Body, hubBodyLimit)
		next(w, r, ip)
	}
}

// hubReadBody decodes a JSON request. An empty body is fine when optional.
func hubReadBody(w http.ResponseWriter, r *http.Request, v any, optional bool) bool {
	raw, err := io.ReadAll(r.Body)
	var tooBig *http.MaxBytesError
	if errors.As(err, &tooBig) {
		hubFail(w, http.StatusRequestEntityTooLarge, "too-large", "That request is too large.")
		return false
	}
	if err == nil && optional && len(bytes.TrimSpace(raw)) == 0 {
		return true
	}
	if err != nil || !strictJSON(raw, v) {
		hubFail(w, http.StatusBadRequest, "bad-request", "The request was not understood.")
		return false
	}
	return true
}

// strictJSON decodes exactly one JSON value into v. Fields v does not have,
// and anything after the value, make it fail.
func strictJSON(raw []byte, v any) bool {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if dec.Decode(v) != nil {
		return false
	}
	_, err := dec.Token()
	return err == io.EOF
}

// user checks the account key of a request.
func (s *hubHTTP) user(w http.ResponseWriter, r *http.Request, ip string) (string, bool) {
	// Every try costs one up front and gets it back when the key is right,
	// so tries made at the same moment cannot slip past the limit together.
	if ok, wait := s.badAuth.take(ip); !ok {
		hubSlowDown(w, waitSecs(wait), "")
		return "", false
	}
	tok, isBearer := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	uid := ""
	if isBearer && len(tok) <= 200 {
		uid = s.svc.auth(tok)
	}
	if uid == "" {
		hubFail(w, http.StatusUnauthorized, "auth", errNoAccount.Msg)
		return "", false
	}
	s.badAuth.give(ip)
	return uid, true
}

func (s *hubHTTP) handleHello(w http.ResponseWriter, r *http.Request, ip string) {
	writeJSON(w, http.StatusOK, s.svc.hello())
}

func (s *hubHTTP) handleRegister(w http.ResponseWriter, r *http.Request, ip string) {
	// Like account keys: pay up front, get it back unless it counts. A new
	// account keeps its "new accounts" token, a wrong code its "wrong codes" one.
	if ok, wait := s.regs.take(ip); !ok {
		hubSlowDown(w, waitSecs(wait), "Too many new accounts from this address. Try again later.")
		return
	}
	if ok, wait := s.badCode.take(ip); !ok {
		s.regs.give(ip)
		hubSlowDown(w, waitSecs(wait), "Too many wrong join codes. Try again later.")
		return
	}
	var req struct {
		Handle string `json:"handle"`
		Code   string `json:"code"`
	}
	if !hubReadBody(w, r, &req, false) {
		s.regs.give(ip)
		s.badCode.give(ip)
		return
	}
	id, secret, e := s.svc.Register(req.Handle, req.Code, false)
	if e != nil {
		s.regs.give(ip)
		if e.Code != "bad-code" {
			s.badCode.give(ip)
		}
		status := http.StatusForbidden
		switch e.Code {
		case "bad-request":
			status = http.StatusBadRequest
		case "conflict":
			status = http.StatusConflict
		}
		hubFail(w, status, e.Code, e.Msg)
		return
	}
	s.badCode.give(ip)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "id": id, "secret": secret})
}

func (s *hubHTTP) refuse(w http.ResponseWriter, e *hubErr) {
	switch e.Code {
	case "rate":
		hubSlowDown(w, e.Wait, e.Msg)
	case "auth":
		hubFail(w, http.StatusUnauthorized, e.Code, e.Msg)
	default:
		// The request itself was fine; the hub just said no. 200 keeps
		// that apart from transport trouble.
		writeJSON(w, http.StatusOK, map[string]any{"ok": false, "error": e.Msg, "code": e.Code})
	}
}

func (s *hubHTTP) handleDo(w http.ResponseWriter, r *http.Request, ip string) {
	uid, ok := s.user(w, r, ip)
	if !ok {
		return
	}
	var req struct {
		Op string          `json:"op"`
		A  json.RawMessage `json:"a"`
	}
	if !hubReadBody(w, r, &req, false) {
		return
	}
	res, e := s.svc.Do(uid, req.Op, req.A)
	if e != nil {
		s.refuse(w, e)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "r": res})
}

func (s *hubHTTP) handleState(w http.ResponseWriter, r *http.Request, ip string) {
	uid, ok := s.user(w, r, ip)
	if !ok {
		return
	}
	var req struct {
		Have map[string]string `json:"have"`
		Wait int               `json:"wait"`
	}
	if !hubReadBody(w, r, &req, true) {
		return
	}
	if len(req.Have) > 64 {
		hubFail(w, http.StatusBadRequest, "bad-request", "The request was not understood.")
		return
	}
	wait := time.Duration(clampInt(req.Wait, 0, int(hubPollMax/time.Second))) * time.Second
	ans, e := s.svc.pollState(r.Context(), uid, req.Have, wait)
	if e != nil {
		s.refuse(w, e)
		return
	}
	out := map[string]any{"ok": true, "rev": ans.Rev, "parts": ans.Parts, "hashes": ans.Hashes, "gone": ans.Gone}
	b, err := json.Marshal(out)
	if err != nil {
		hubFail(w, http.StatusInternalServerError, "server", "The hub could not put its answer together.")
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	if len(b) > 1024 && strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
		w.Header().Set("Content-Encoding", "gzip")
		zw := gzip.NewWriter(w)
		zw.Write(b)
		zw.Close()
		return
	}
	w.Write(b)
}
