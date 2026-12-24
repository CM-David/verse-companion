// Verse Companion helper: runs on the gaming PC, reads Star Citizen's local
// telemetry service and serves a touch app to tablets on the home network.
//
// This is an unofficial fan-made tool. It is not endorsed by or affiliated
// with Cloud Imperium Games or Roberts Space Industries.
package main

import (
	"bytes"
	"compress/gzip"
	"context"
	"embed"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"
)

//go:embed web
var webFS embed.FS

//go:embed gamedata/*.json
var gamedataFS embed.FS

//go:embed actions_known.json
var knownActionsJSON []byte

var version = "0.2.0" // a build may stamp another label with -ldflags "-X main.version=..."

// socialEnabled switches the Social and Org screens and the hub behind them.
// They are off for now: the hub does not start, its port is never opened, the
// tablet app does not show the two screens, and "-hub" refuses to run. The
// code and its tests stay, so setting this to true brings it all back.
var socialEnabled = false

type App struct {
	cfg      *Config
	live     *Live
	tel      *Telemetry
	store    *Store
	hub      *Hub
	autoRead *autoReader
	demo     bool
	started  time.Time
	dataDir  string

	pairMu     sync.Mutex
	pairFails  int
	pairLocked time.Time

	webDir string

	gzMu    sync.Mutex
	gzCache map[string][]byte
}

func main() {
	demo := flag.Bool("demo", false, "play a looping demo flight instead of connecting to the game")
	cfgPath := flag.String("config", "", "path to config.json (default: next to the program)")
	mockAddr := flag.String("mockgame", "", "developer option: only run a fake game telemetry service on this address")
	mockPass := flag.String("mockpass", "demo-passphrase", "developer option: passphrase for -mockgame")
	hubOnly := flag.Bool("hub", false, "only run the social hub (for hosting it on a server)")
	webDir := flag.String("web", "", "developer option: serve the app's files from this folder instead of the built-in copy")
	readImage := flag.String("readimage", "", "developer option: print what auto-read makes of a screenshot file, then exit")
	flag.Parse()

	if *readImage != "" {
		abs, _ := filepath.Abs(*readImage)
		page, err := readImageFile(abs)
		if err != nil {
			fmt.Println("Could not read the picture:", err)
			os.Exit(1)
		}
		fmt.Println("--- text found ---")
		fmt.Println(page.describe())
		if out := os.Getenv("VC_INK_OUT"); out != "" && page.Ink != nil {
			if err := saveInk(page.Ink, out); err != nil {
				fmt.Println("Could not save the ink picture:", err)
			}
		}
		if spec := os.Getenv("VC_GLYPH_LABELS"); spec != "" && page.Ink != nil {
			labels := map[int]string{}
			for _, part := range strings.Split(spec, ";") {
				if k, v, ok := strings.Cut(part, "="); ok {
					var n int
					fmt.Sscan(k, &n)
					labels[n] = v
				}
			}
			fmt.Print(page.Ink.glyphSamples(labels))
		}
		if os.Getenv("VC_GLYPHS") != "" && page.Ink != nil {
			fmt.Println("--- characters ---")
			fmt.Print(page.Ink.glyphDump())
		}
		fmt.Println("--- scan numbers ---")
		if r, ok := readingOf(page); ok {
			b, _ := json.Marshal(r)
			fmt.Println(string(b))
		} else {
			fmt.Println("none")
		}
		return
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()

	if *mockAddr != "" {
		addr, err := newMockGame(*mockPass).serve(ctx, *mockAddr)
		if err != nil {
			log.Fatal(err)
		}
		fmt.Println("Fake game telemetry service on", addr, "passphrase:", *mockPass)
		<-ctx.Done()
		return
	}

	path := *cfgPath
	if path == "" {
		exe, err := os.Executable()
		if err != nil {
			log.Fatal(err)
		}
		path = filepath.Join(filepath.Dir(exe), "config.json")
	}
	cfg, firstRun, err := loadConfig(path)
	if err != nil {
		fatal("Could not read the settings file %s:\n  %v\n\n  Fix the file, or delete it to start again with fresh settings.", path, err)
	}

	dataDir := filepath.Join(filepath.Dir(path), "data")
	app := &App{cfg: cfg, live: newLive(), store: newStore(dataDir), demo: *demo, started: time.Now(), dataDir: dataDir, gzCache: map[string][]byte{}, autoRead: &autoReader{}}
	app.hub = newHub(filepath.Join(dataDir, "hub"))
	app.webDir = *webDir

	if *hubOnly {
		if !socialEnabled {
			fatal("Social and Org are switched off in this build, so there is no hub to run.")
		}
		runHubOnly(ctx, app)
		return
	}

	app.tel = newTelemetry(cfg, app.live)
	if *demo {
		addr, err := newMockGame("demo-passphrase").serve(ctx, "127.0.0.1:0")
		if err != nil {
			log.Fatal(err)
		}
		app.tel.demoAddr, app.tel.demoPass = addr, "demo-passphrase"
		app.live.setLink(func(l *LinkStatus) { l.Demo = true })
	} else {
		go watchGameLog(ctx, cfg, app.live)
	}
	go app.tel.Run(ctx)
	go app.keepLogbook(ctx)
	go app.runAutoRead(ctx)
	if socialEnabled {
		app.startSharedHub(ctx)
	}

	srv := &http.Server{Addr: fmt.Sprintf(":%d", cfg.Port), Handler: app.routes(), ReadHeaderTimeout: 10 * time.Second}
	ln, err := net.Listen("tcp", srv.Addr)
	if err != nil {
		fatal("Could not open port %d: %v\n\n  Is the helper already running? If another program uses that port,\n  change \"port\" in %s.", cfg.Port, err, path)
	}
	app.banner(firstRun, path)
	trayDone := make(chan struct{})
	go func() {
		runTray(ctx, app, stop)
		close(trayDone)
	}()
	go func() {
		<-ctx.Done()
		app.saveLogbook()
		sctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		srv.Shutdown(sctx)
	}()
	if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
		fatal("The helper stopped: %v", err)
	}
	app.hub.Close() // saves the built-in social hub
	select {        // give the tray icon a moment to take itself away
	case <-trayDone:
	case <-time.After(time.Second):
	}
}

// lanAddresses lists this PC's IPv4 addresses, the most likely one first. A
// gaming PC often has several (virtual machine and VPN adapters next to the
// real network card), and only one of them is the one a tablet can reach.
func lanAddresses() []string {
	var out []string
	ifaces, _ := net.Interfaces()
	for _, i := range ifaces {
		if i.Flags&net.FlagUp == 0 || i.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, _ := i.Addrs()
		for _, a := range addrs {
			if ipn, ok := a.(*net.IPNet); ok {
				if ip4 := ipn.IP.To4(); ip4 != nil && !ip4.IsLinkLocalUnicast() {
					out = append(out, ip4.String())
				}
			}
		}
	}
	return orderAddresses(out, outboundAddress())
}

// orderAddresses sorts addresses, the one a tablet most likely reaches first.
func orderAddresses(list []string, first string) []string {
	sort.Strings(list)
	sort.SliceStable(list, func(i, j int) bool { return addressRank(list[i], first) < addressRank(list[j], first) })
	return list
}

// outboundAddress is the address this PC uses to reach other networks, or "".
// Nothing is sent: connecting a UDP socket only asks the system which network
// card it would use. 192.0.2.1 is an address reserved for documentation.
func outboundAddress() string {
	c, err := net.Dial("udp4", "192.0.2.1:9")
	if err != nil {
		return ""
	}
	defer c.Close()
	if a, ok := c.LocalAddr().(*net.UDPAddr); ok && a.IP.To4() != nil {
		return a.IP.String()
	}
	return ""
}

// addressRank orders addresses by how likely a tablet on the home network can
// reach them: the outbound one, then the ranges home routers hand out.
func addressRank(ip, first string) int {
	switch {
	case ip == first:
		return 0
	case strings.HasPrefix(ip, "192.168."):
		return 1
	case strings.HasPrefix(ip, "10."):
		return 2
	}
	return 3
}

func (a *App) banner(firstRun bool, path string) {
	fmt.Println()
	fmt.Println("  Verse Companion helper", version)
	fmt.Println("  Unofficial fan-made tool. Not endorsed by or affiliated with")
	fmt.Println("  Cloud Imperium Games or Roberts Space Industries.")
	fmt.Println()
	if a.demo {
		fmt.Println("  DEMO MODE: showing a made-up flight, not your game.")
		fmt.Println()
	}
	fmt.Println("  On your iPad, open Safari and go to:")
	addrs := lanAddresses()
	if len(addrs) == 0 {
		fmt.Printf("      http://<this PC's address>:%d\n", a.cfg.Port)
	}
	for i, ip := range addrs {
		if i == 1 {
			fmt.Println("  If that does not open, this PC has other addresses to try:")
		}
		fmt.Printf("      http://%s:%d\n", ip, a.cfg.Port)
	}
	fmt.Println()
	fmt.Println("  Pairing PIN:", a.cfg.PIN)
	fmt.Println()
	if !a.demo {
		fmt.Println("  In Star Citizen: Options > Comms, FOIP, VR & Head Tracking")
		fmt.Println("      Game Telemetry          = Yes")
		fmt.Println("      Game Telemetry Actions  = Yes   (lets tablet buttons work)")
		fmt.Println()
	}
	if firstRun {
		fmt.Println("  Settings were created at", path)
	}
	fmt.Println("  Leave this window open while you play. Press Ctrl+C to quit.")
	fmt.Println()
}

// ---- web server ----------------------------------------------------------

func (a *App) routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/pair", a.handlePair)
	mux.HandleFunc("GET /api/info", a.auth(a.handleInfo))
	mux.HandleFunc("GET /api/events", a.auth(a.handleEvents))
	mux.HandleFunc("GET /api/catalogue", a.auth(a.handleCatalogue))
	mux.HandleFunc("POST /api/action", a.auth(a.handleAction))
	mux.HandleFunc("POST /api/key", a.auth(a.handleKey))
	mux.HandleFunc("GET /api/data/{key}", a.auth(a.handleDataGet))
	mux.HandleFunc("PUT /api/data/{key}", a.auth(a.handleDataPut))
	mux.HandleFunc("GET /api/gamedata/{name}", a.auth(a.handleGamedata))
	mux.HandleFunc("GET /api/settings", a.auth(a.handleSettingsGet))
	mux.HandleFunc("PUT /api/settings", a.auth(a.handleSettingsPut))
	mux.HandleFunc("POST /api/retry", a.auth(a.handleRetry))
	mux.HandleFunc("GET /api/diagnostics", a.auth(a.handleDiag))
	mux.HandleFunc("POST /api/unpair", a.auth(a.handleUnpair))
	mux.HandleFunc("GET /api/shops", a.auth(a.handleShopsGet))
	mux.HandleFunc("POST /api/shops/refresh", a.auth(a.handleShopsRefresh))
	if socialEnabled {
		a.hubRoutes(mux)
	}

	sub, err := fs.Sub(webFS, "web")
	if err != nil {
		log.Fatal(err)
	}
	static := http.FileServer(http.FS(sub))
	if a.webDir != "" {
		static = http.FileServer(http.Dir(a.webDir))
	}
	mux.Handle("/", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		static.ServeHTTP(w, r)
	}))
	return mux
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(v)
}

func fail(w http.ResponseWriter, code int, msg string) {
	writeJSON(w, code, map[string]any{"ok": false, "error": msg})
}

func readJSON(w http.ResponseWriter, r *http.Request, v any, limit int64) bool {
	r.Body = http.MaxBytesReader(w, r.Body, limit)
	if err := json.NewDecoder(r.Body).Decode(v); err != nil {
		fail(w, http.StatusBadRequest, "Could not read the request.")
		return false
	}
	return true
}

func tokenFrom(r *http.Request) string {
	if h := r.Header.Get("Authorization"); strings.HasPrefix(h, "Bearer ") {
		return strings.TrimPrefix(h, "Bearer ")
	}
	return r.URL.Query().Get("token")
}

func (a *App) auth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !a.cfg.hasToken(tokenFrom(r)) {
			fail(w, http.StatusUnauthorized, "This device is not paired.")
			return
		}
		next(w, r)
	}
}

func (a *App) handlePair(w http.ResponseWriter, r *http.Request) {
	var req struct {
		PIN string `json:"pin"`
	}
	if !readJSON(w, r, &req, 4096) {
		return
	}
	a.pairMu.Lock()
	if time.Now().Before(a.pairLocked) {
		wait := int(time.Until(a.pairLocked).Seconds()) + 1
		a.pairMu.Unlock()
		fail(w, http.StatusTooManyRequests, fmt.Sprintf("Too many wrong PINs. Try again in %d seconds.", wait))
		return
	}
	var pin string
	a.cfg.view(func(c *Config) { pin = c.PIN })
	if strings.TrimSpace(req.PIN) != pin {
		a.pairFails++
		if a.pairFails >= 5 {
			a.pairFails = 0
			a.pairLocked = time.Now().Add(60 * time.Second)
		}
		a.pairMu.Unlock()
		fail(w, http.StatusForbidden, "That PIN is not right. It is shown in the helper window on the PC.")
		return
	}
	a.pairFails = 0
	a.pairMu.Unlock()
	t := randomToken()
	if err := a.cfg.addToken(t); err != nil {
		fail(w, http.StatusInternalServerError, "Could not save the pairing.")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "token": t})
}

func (a *App) handleUnpair(w http.ResponseWriter, r *http.Request) {
	a.cfg.removeToken(tokenFrom(r))
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (a *App) handleInfo(w http.ResponseWriter, r *http.Request) {
	var allowKeys bool
	a.cfg.view(func(c *Config) { allowKeys = c.AllowKeys })
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true, "version": version, "demo": a.demo, "os": runtime.GOOS,
		"canKeys": canSendKeys && allowKeys, "keysSupported": canSendKeys, "social": socialEnabled, "webBuild": a.webBuild(),
	})
}

// handleEvents is the live feed to a tablet (server-sent events).
func (a *App) handleEvents(w http.ResponseWriter, r *http.Request) {
	fl, ok := w.(http.Flusher)
	if !ok {
		fail(w, http.StatusInternalServerError, "Streaming is not supported.")
		return
	}
	h := w.Header()
	h.Set("Content-Type", "text/event-stream")
	h.Set("Cache-Control", "no-store")
	h.Set("X-Accel-Buffering", "no")
	var hz int
	a.cfg.view(func(c *Config) { hz = c.PushHz })
	fmt.Fprint(w, "retry: 2000\n\n")
	send := func(event string, data []byte) error {
		if _, err := fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, data); err != nil {
			return err
		}
		fl.Flush()
		return nil
	}
	tick := time.NewTicker(time.Second / time.Duration(hz))
	defer tick.Stop()
	first := true
	var frameSeq, statusSeq uint64
	_, dataSeq := a.live.dataSince(^uint64(0))
	lastStatus, lastSent := time.Time{}, time.Now()
	for {
		a.live.mu.Lock()
		fs, ss := a.live.frameSeq, a.live.statusSeq
		a.live.mu.Unlock()
		if first || fs != frameSeq {
			b, seq := a.live.frameBytes()
			frameSeq = seq
			if send("frame", b) != nil {
				return
			}
			lastSent = time.Now()
		}
		if first || (ss != statusSeq && time.Since(lastStatus) > 250*time.Millisecond) || time.Since(lastStatus) > 5*time.Second {
			b, seq := a.live.statusBytes()
			statusSeq = seq
			lastStatus = time.Now()
			if send("status", b) != nil {
				return
			}
			lastSent = time.Now()
		}
		if changes, seq := a.live.dataSince(dataSeq); len(changes) > 0 {
			dataSeq = seq
			b, _ := json.Marshal(changes)
			if send("data", b) != nil {
				return
			}
		}
		if time.Since(lastSent) > 15*time.Second {
			if _, err := fmt.Fprint(w, ": ping\n\n"); err != nil {
				return
			}
			fl.Flush()
			lastSent = time.Now()
		}
		first = false
		select {
		case <-r.Context().Done():
			return
		case <-tick.C:
		}
	}
}

func (a *App) handleCatalogue(w http.ResponseWriter, r *http.Request) {
	list, fromGame := a.tel.Catalogue()
	danger := []string{}
	for k := range dangerous {
		danger = append(danger, k)
	}
	sort.Strings(danger)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "actions": list, "fromGame": fromGame, "dangerous": danger})
}

func (a *App) handleAction(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name    string `json:"name"`
		HoldMs  uint32 `json:"holdMs"`
		Confirm bool   `json:"confirm"`
	}
	if !readJSON(w, r, &req, 4096) {
		return
	}
	if dangerous[req.Name] && !req.Confirm {
		fail(w, http.StatusBadRequest, "Hold the button to confirm this one.")
		return
	}
	st, msg, err := a.tel.Trigger(r.Context(), req.Name, req.HoldMs)
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	if dangerous[req.Name] && st == "OK" {
		a.live.addLog("warn", "Sent from tablet: "+req.Name)
	}
	if st != "OK" {
		writeJSON(w, http.StatusOK, map[string]any{"ok": false, "status": st, "error": msg})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "status": st})
}

func (a *App) handleKey(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Keys   []string `json:"keys"`
		HoldMs int      `json:"holdMs"`
	}
	if !readJSON(w, r, &req, 4096) {
		return
	}
	var allow, focus bool
	a.cfg.view(func(c *Config) { allow, focus = c.AllowKeys, c.RequireGameFocus })
	if len(req.Keys) == 0 || len(req.Keys) > 4 {
		fail(w, http.StatusBadRequest, "A key button needs one to four keys.")
		return
	}
	if _, err := resolveKeys(req.Keys); err != nil {
		fail(w, http.StatusBadRequest, err.Error())
		return
	}
	if !allow {
		fail(w, http.StatusForbidden, "Key buttons are switched off. Turn them on in Settings.")
		return
	}
	if a.demo {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "simulated": true})
		return
	}
	if err := pressKeys(req.Keys, req.HoldMs, focus); err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (a *App) handleDataGet(w http.ResponseWriter, r *http.Request) {
	key := r.PathValue("key")
	if !reDataKey.MatchString(key) {
		fail(w, http.StatusBadRequest, "Bad name.")
		return
	}
	d := a.store.Get(key)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "rev": d.Rev, "updated": d.Updated, "value": d.Value})
}

func (a *App) handleDataPut(w http.ResponseWriter, r *http.Request) {
	key := r.PathValue("key")
	if !reDataKey.MatchString(key) {
		fail(w, http.StatusBadRequest, "Bad name.")
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 2<<20))
	if err != nil || !json.Valid(body) {
		fail(w, http.StatusBadRequest, "That is not valid data (or it is larger than 2 MB).")
		return
	}
	base := int64(-1)
	if q := r.URL.Query().Get("rev"); q != "" {
		fmt.Sscan(q, &base)
	}
	d, err := a.store.Put(key, json.RawMessage(body), base)
	if errors.Is(err, errConflict) {
		writeJSON(w, http.StatusConflict, map[string]any{"ok": false, "error": "Another device changed this first.", "rev": d.Rev, "value": d.Value})
		return
	}
	if err != nil {
		fail(w, http.StatusInternalServerError, "Could not save: "+err.Error())
		return
	}
	a.live.noteData(key, d.Rev)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "rev": d.Rev})
}

func (a *App) handleGamedata(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	if !reDataKey.MatchString(name) {
		fail(w, http.StatusNotFound, "No such data.")
		return
	}
	if a.webDir != "" {
		// Developer mode: read the file from disk so it can change without a rebuild.
		raw, err := os.ReadFile(filepath.Join(a.webDir, "..", "gamedata", name+".json"))
		if err != nil {
			fail(w, http.StatusNotFound, "No such data.")
			return
		}
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.Write(raw)
		return
	}
	a.gzMu.Lock()
	gz, ok := a.gzCache[name]
	if !ok {
		raw, err := gamedataFS.ReadFile("gamedata/" + name + ".json")
		if err == nil {
			var buf bytes.Buffer
			zw, _ := gzip.NewWriterLevel(&buf, gzip.BestCompression)
			zw.Write(raw)
			zw.Close()
			gz = buf.Bytes()
			a.gzCache[name] = gz
		}
	}
	a.gzMu.Unlock()
	if gz == nil {
		fail(w, http.StatusNotFound, "No such data.")
		return
	}
	etag := `"` + version + "-" + name + fmt.Sprint(len(gz)) + `"`
	w.Header().Set("ETag", etag)
	w.Header().Set("Cache-Control", "private, no-cache")
	if r.Header.Get("If-None-Match") == etag {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	if strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
		w.Header().Set("Content-Encoding", "gzip")
		w.Write(gz)
		return
	}
	zr, err := gzip.NewReader(bytes.NewReader(gz))
	if err == nil {
		io.Copy(w, zr)
	}
}

func (a *App) settingsView() map[string]any {
	out := map[string]any{"ok": true}
	a.cfg.view(func(c *Config) {
		out["passphraseSet"] = c.Passphrase != ""
		out["gameDir"] = c.GameDir
		out["telemetryAddr"] = c.TelemetryAddr
		out["pushHz"] = c.PushHz
		out["useGameLog"] = c.UseGameLog
		out["logPath"] = c.LogPath
		out["allowKeys"] = c.AllowKeys
		out["requireGameFocus"] = c.RequireGameFocus
		out["autoRead"] = c.AutoRead
		out["hubUrl"] = c.HubURL
		out["hubHost"] = c.HubHost
		out["hubPort"] = c.HubPort
		out["port"] = c.Port
	})
	out["keysSupported"] = canSendKeys
	ar := a.autoRead.copy()
	out["autoReadSupported"] = autoReadSupported
	out["autoReadState"] = ar.State
	return out
}

func (a *App) handleSettingsGet(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, a.settingsView())
}

func (a *App) handleSettingsPut(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Passphrase       *string `json:"passphrase"`
		GameDir          *string `json:"gameDir"`
		TelemetryAddr    *string `json:"telemetryAddr"`
		PushHz           *int    `json:"pushHz"`
		UseGameLog       *bool   `json:"useGameLog"`
		LogPath          *string `json:"logPath"`
		AllowKeys        *bool   `json:"allowKeys"`
		RequireGameFocus *bool   `json:"requireGameFocus"`
		AutoRead         *bool   `json:"autoRead"`
	}
	if !readJSON(w, r, &req, 16<<10) {
		return
	}
	if req.Passphrase != nil && *req.Passphrase != "" && cleanPass(*req.Passphrase) == "" {
		fail(w, http.StatusBadRequest, "That does not look like a passphrase (up to 128 plain characters).")
		return
	}
	if req.TelemetryAddr != nil && *req.TelemetryAddr != "" {
		if _, _, err := net.SplitHostPort(strings.TrimSpace(*req.TelemetryAddr)); err != nil {
			fail(w, http.StatusBadRequest, "The address should look like 127.0.0.1:2942.")
			return
		}
	}
	relink := false
	err := a.cfg.edit(func(c *Config) {
		if req.Passphrase != nil {
			c.Passphrase = cleanPass(*req.Passphrase)
			relink = true
		}
		if req.GameDir != nil {
			c.GameDir = strings.TrimSpace(*req.GameDir)
			relink = true
		}
		if req.TelemetryAddr != nil {
			c.TelemetryAddr = strings.TrimSpace(*req.TelemetryAddr)
			relink = true
		}
		if req.PushHz != nil && *req.PushHz >= 1 && *req.PushHz <= 20 {
			c.PushHz = *req.PushHz
		}
		if req.UseGameLog != nil {
			c.UseGameLog = *req.UseGameLog
		}
		if req.LogPath != nil {
			c.LogPath = strings.TrimSpace(*req.LogPath)
		}
		if req.AllowKeys != nil {
			c.AllowKeys = *req.AllowKeys
		}
		if req.RequireGameFocus != nil {
			c.RequireGameFocus = *req.RequireGameFocus
		}
		if req.AutoRead != nil {
			c.AutoRead = *req.AutoRead && autoReadSupported
		}
	})
	if err != nil {
		fail(w, http.StatusInternalServerError, "Could not save settings: "+err.Error())
		return
	}
	if relink {
		a.tel.Retry()
	}
	writeJSON(w, http.StatusOK, a.settingsView())
}

func (a *App) handleRetry(w http.ResponseWriter, r *http.Request) {
	a.tel.Retry()
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (a *App) handleDiag(w http.ResponseWriter, r *http.Request) {
	var port, tokens, hz int
	var logPath, gameDir string
	var useLog bool
	a.cfg.view(func(c *Config) {
		port, tokens, hz, logPath, gameDir, useLog = c.Port, len(c.Tokens), c.PushHz, c.LogPath, c.GameDir, c.UseGameLog
	})
	found := ""
	if useLog {
		found = findGameLog(logPath, gameDir)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true, "version": version, "os": runtime.GOOS + "/" + runtime.GOARCH, "demo": a.demo,
		"started": a.started.UnixMilli(), "addresses": lanAddresses(), "port": port, "paired": tokens, "pushHz": hz,
		"link": a.live.linkCopy(), "telemetry": a.tel.Diag(), "gameLog": found, "configPath": a.cfg.path, "dataDir": a.dataDir,
		"hub": a.hubDiag(), "autoRead": a.autoRead.copy(),
	})
}

// ---- logbook -------------------------------------------------------------

type logbookEntry struct {
	Session
	Ended int64 `json:"ended"`
}

// saveLogbook records the current session in the saved "logbook" list.
func (a *App) saveLogbook() {
	s := a.live.sessionCopy()
	if s.PlayMs < 60_000 || a.demo {
		return
	}
	s.Money = nil
	entry := logbookEntry{Session: s, Ended: time.Now().UnixMilli()}
	d, err := a.store.Update("logbook", func(old json.RawMessage) (json.RawMessage, error) {
		var list []logbookEntry
		_ = json.Unmarshal(old, &list)
		replaced := false
		for i := range list {
			if list[i].Start == entry.Start && list[i].Player == entry.Player {
				list[i] = entry
				replaced = true
			}
		}
		if !replaced {
			list = append(list, entry)
		}
		if len(list) > 300 {
			list = list[len(list)-300:]
		}
		return json.Marshal(list)
	})
	if err == nil {
		a.live.noteData("logbook", d.Rev)
	}
}

func (a *App) keepLogbook(ctx context.Context) {
	tick := time.NewTicker(2 * time.Minute)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			a.saveLogbook()
		}
	}
}
