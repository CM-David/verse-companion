package main

import (
	"bufio"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	pb "versecompanion/internal/telemetrypb"
)

// Tests must not depend on whether Star Citizen is installed on this PC, so
// they only look in the folders they make themselves.
func init() {
	systemGameDirs = func() []string { return nil }
	// Social and Org are switched off in the program for now. Their code is
	// still tested, so that switching them back on is safe.
	socialEnabled = true
}

func testConfig(t *testing.T) *Config {
	t.Helper()
	c := defaultConfig()
	c.path = filepath.Join(t.TempDir(), "config.json")
	c.UseGameLog = false
	return c
}

func waitFor(t *testing.T, what string, d time.Duration, ok func() bool) {
	t.Helper()
	deadline := time.Now().Add(d)
	for time.Now().Before(deadline) {
		if ok() {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", what)
}

func TestDiscoverPassphrase(t *testing.T) {
	root := filepath.Join(t.TempDir(), "StarCitizen")
	prof := filepath.Join(root, "LIVE", "user", "client", "0", "Profiles", "default")
	if err := os.MkdirAll(prof, 0o755); err != nil {
		t.Fatal(err)
	}
	xml := `<Attributes Version="1"><Attr name="Foo" value="1"/>` + "\n" + ` <Attr name="GameTelemetryPassphrase" value=" correct horse battery "/></Attributes>`
	os.WriteFile(filepath.Join(prof, "attributes.xml"), []byte(xml), 0o644)
	os.MkdirAll(filepath.Join(root, "PTU", "USER"), 0o755)
	os.WriteFile(filepath.Join(root, "PTU", "user.cfg"), []byte("r_displayinfo = 1\ngrpc.client.server.port = 3001\nserver.game.telemetry.passphrase = ptu-secret\n"), 0o644)
	old := time.Now().Add(-time.Hour)
	os.Chtimes(filepath.Join(root, "PTU", "user.cfg"), old, old)

	d := discoverPassphrases(root, "")
	if len(d.Candidates) != 2 {
		t.Fatalf("want 2 candidates, got %+v", d.Candidates)
	}
	if d.Candidates[0].Pass != "correct horse battery" || d.Candidates[0].From != "LIVE game profile" {
		t.Errorf("newest candidate wrong: %+v", d.Candidates[0])
	}
	if d.Candidates[1].Pass != "ptu-secret" || d.Candidates[1].Port != "3001" {
		t.Errorf("user.cfg candidate wrong: %+v", d.Candidates[1])
	}
	if cleanPass("bad\x01pass") != "" || cleanPass(strings.Repeat("x", 129)) != "" {
		t.Error("cleanPass accepted a bad passphrase")
	}
}

func startMock(t *testing.T, ctx context.Context, skip time.Duration) (*mockGame, string) {
	t.Helper()
	m := newMockGame("test-pass")
	m.start = time.Now().Add(-skip)
	addr, err := m.serve(ctx, "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	return m, addr
}

func TestTelemetryLinkAndActions(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	mock, addr := startMock(t, ctx, 11*time.Second) // start in the "board" phase: seated, power off
	cfg := testConfig(t)
	cfg.Passphrase, cfg.TelemetryAddr = "test-pass", addr
	live := newLive()
	tel := newTelemetry(cfg, live)
	go tel.Run(ctx)

	waitFor(t, "live link with action list", 5*time.Second, func() bool {
		l := live.linkCopy()
		return l.State == "live" && l.Actions == 193
	})
	b, _ := live.frameBytes()
	for _, want := range []string{`"playerName":"DemoPilot"`, `"lightsEnabled":false`, `"uecBalance":"184250"`, `"title":"Claim Jumpers at Calliope"`} {
		if !strings.Contains(string(b), want) {
			t.Errorf("frame JSON lacks %s", want)
		}
	}

	st, _, err := tel.Trigger(ctx, "v_lights", 0)
	if err != nil || st != "OK" {
		t.Fatalf("v_lights: %q %v", st, err)
	}
	waitFor(t, "lights on in the stream", 2*time.Second, func() bool {
		b, _ := live.frameBytes()
		return strings.Contains(string(b), `"lightsEnabled":true`)
	})
	if st, _, _ := tel.Trigger(ctx, "v_lights", 0); st != "RATE_LIMITED" {
		t.Errorf("fast repeat: want RATE_LIMITED, got %q", st)
	}
	if st, _, _ := tel.Trigger(ctx, "fire_everything", 0); st != "UNKNOWN_ACTION" {
		t.Errorf("unknown action: got %q", st)
	}
	if st, _, _ := tel.Trigger(ctx, "v_toggle_landing_system", 500); st != "HOLD_NOT_ALLOWED" {
		t.Errorf("hold on a tap action: got %q", st)
	}
	if st, _, _ := tel.Trigger(ctx, "v_invoke_ping", 800); st != "OK" {
		t.Errorf("held ping: got %q", st)
	}
	// The contract details arrive once; later frames must still carry them.
	time.Sleep(300 * time.Millisecond)
	b, _ = live.frameBytes()
	if !strings.Contains(string(b), `"title":"Claim Jumpers at Calliope"`) {
		t.Error("contract details were not kept between frames")
	}

	// A silent game is reported, and the link recovers.
	mock.mu.Lock()
	mock.silent = true
	mock.mu.Unlock()
	waitFor(t, "stalled state", 12*time.Second, func() bool { return live.linkCopy().State == "stalled" })
	mock.mu.Lock()
	mock.silent = false
	mock.mu.Unlock()
	waitFor(t, "live again", 3*time.Second, func() bool { return live.linkCopy().State == "live" })
}

func TestBadPassphraseThenFixed(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	_, addr := startMock(t, ctx, 0)
	cfg := testConfig(t)
	cfg.Passphrase, cfg.TelemetryAddr = "wrong", addr
	live := newLive()
	tel := newTelemetry(cfg, live)
	go tel.Run(ctx)
	waitFor(t, "bad-passphrase", 5*time.Second, func() bool { return live.linkCopy().State == "bad-passphrase" })
	if _, _, err := tel.Trigger(ctx, "v_lights", 0); err == nil {
		t.Error("trigger worked without a link")
	}
	cfg.edit(func(c *Config) { c.Passphrase = "test-pass" })
	tel.Retry()
	waitFor(t, "live after fixing the passphrase", 5*time.Second, func() bool { return live.linkCopy().State == "live" })
}

func TestGameOff(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	cfg := testConfig(t)
	cfg.Passphrase, cfg.TelemetryAddr = "x", "127.0.0.1:1"
	live := newLive()
	go newTelemetry(cfg, live).Run(ctx)
	waitFor(t, "game-off", 5*time.Second, func() bool { return live.linkCopy().State == "game-off" })
}

func actorFrame(uec int64, place string, rev uint32, details *pb.ContractDetails) *pb.TelemetryStreamResponse {
	return &pb.TelemetryStreamResponse{
		Game: &pb.GameFrame{State: pb.GameState_GAME_STATE_IN_GAME},
		Actor: &pb.ActorFrame{State: &pb.ActorState{
			PlayerName: "Tester", UecBalance: uec,
			Location:        &pb.ActorLocation{Hierarchy: []*pb.LocationName{{DisplayName: "Stanton"}, {DisplayName: place}}},
			TrackedContract: &pb.ActorContract{Revision: rev, Details: details},
		}},
	}
}

func TestSessionDerivation(t *testing.T) {
	l := newLive()
	l.ingest(actorFrame(0, "Lorville", 1, &pb.ContractDetails{ContractId: "c1", Title: "Haul ore", ObjectivesTotal: 2}))
	l.ingest(actorFrame(1000, "Lorville", 1, nil))
	l.ingest(actorFrame(1500, "Lorville", 1, nil))
	l.ingest(actorFrame(1200, "Everus Harbor", 1, nil))
	s := l.sessionCopy()
	if s.UECStart != 1000 || s.Earned != 500 || s.Spent != 300 || s.UEC != 1200 {
		t.Errorf("money wrong: %+v", s)
	}
	if len(s.Places) != 2 || len(s.Contracts) != 1 || s.Player != "Tester" {
		t.Errorf("places/contracts wrong: %+v", s)
	}
	b, _ := l.frameBytes()
	if !strings.Contains(string(b), `"title":"Haul ore"`) {
		t.Error("kept contract details missing from the frame")
	}

	// Quantum jump and ship changes.
	dist := 4.2e10
	f := actorFrame(1200, "Everus Harbor", 1, nil)
	f.Vehicle = &pb.VehicleFrame{State: &pb.VehicleState{Name: "Cutter", QuantumTravel: &pb.VehicleQuantumTravel{State: pb.QuantumTravelState_QUANTUM_TRAVEL_STATE_TRAVELING, RemainingDistanceM: &dist}}}
	f.Events = &pb.EventsFrame{Events: []*pb.GameEvent{{Type: pb.GameEvent_GAME_EVENT_TYPE_ACTOR_DEAD}}}
	l.ingest(f)
	l.ingest(actorFrame(1200, "Everus Harbor", 1, nil))
	s = l.sessionCopy()
	if s.Jumps != 1 || s.JumpM != dist || s.Deaths != 1 || len(s.Ships) != 1 {
		t.Errorf("jump/death/ship wrong: %+v", s)
	}
	kinds := map[string]int{}
	_, _ = l.statusBytes()
	for _, e := range l.log {
		kinds[e.Kind]++
	}
	if kinds["money"] != 2 || kinds["ship"] != 2 || kinds["death"] != 1 || kinds["contract"] != 1 {
		t.Errorf("log kinds wrong: %v", kinds)
	}
	l.clearFrame()
	if b, _ := l.frameBytes(); string(b) != "null" {
		t.Error("frame not cleared")
	}
}

func TestGameLogLines(t *testing.T) {
	l := newLive()
	lines := []string{
		`<2026-12-20T21:14:03.123Z> [Notice] <SHUDEvent_OnNotification> Added notification "Contract Complete: Claim Jumpers at <EM4>Calliope</EM4>: " [1] to queue.`,
		`<2026-12-20T21:15:03.123Z> [Notice] <SHUDEvent_OnNotification> Added notification "Received Blueprint: Karna Rifle: " [2] to queue.`,
		`<2026-12-20T21:16:00.000Z> [Notice] <CEntityComponentShoppingProvider::SendStandardItemBuyRequest> Sending SShopBuyRequest - playerId[1] shopId[55] shopName[SCShop_CenterMass_NewBabbage] kioskId[2] client_price[1250.000000] price[1250.000000] itemClassGUID[x] itemName[klwe_rifle_energy_01] quantity[2]`,
		`<2026-12-20T21:17:00.000Z> <Join PU> address[1.2.3.4] port[64090] shard[pub_use1b_123_040] locationId[1]`,
		`something unrelated`,
	}
	for _, ln := range lines {
		l.applyLogLine(ln, false)
	}
	s := l.sessionCopy()
	if s.Done != 1 || len(s.Blueprint) != 1 || s.Blueprint[0] != "Karna Rifle" {
		t.Errorf("log session wrong: %+v", s)
	}
	if len(l.log) != 4 {
		t.Errorf("want 4 log entries, got %d: %+v", len(l.log), l.log)
	}
	if !strings.Contains(l.log[0].Text, "Claim Jumpers at Calliope") || !strings.Contains(l.log[2].Text, "1,250 aUEC") {
		t.Errorf("log text wrong: %+v", l.log)
	}
	q := newLive()
	q.applyLogLine(lines[0], true)
	q.applyLogLine(lines[1], true)
	if len(q.log) != 0 || len(q.sessionCopy().Blueprint) != 1 || q.sessionCopy().Done != 0 {
		t.Error("quiet backlog read should only collect blueprints")
	}
}

func TestStore(t *testing.T) {
	s := newStore(t.TempDir())
	if d := s.Get("pads"); string(d.Value) != "null" || d.Rev != 0 {
		t.Fatalf("empty doc wrong: %+v", d)
	}
	d, err := s.Put("pads", json.RawMessage(`{"a":1}`), -1)
	if err != nil || d.Rev != 1 {
		t.Fatal(d, err)
	}
	if _, err := s.Put("pads", json.RawMessage(`{"a":2}`), 0); err != errConflict {
		t.Errorf("want conflict, got %v", err)
	}
	if d, err := s.Put("pads", json.RawMessage(`{"a":3}`), 1); err != nil || d.Rev != 2 {
		t.Errorf("matching rev refused: %v", err)
	}
	if got := s.Get("pads"); string(got.Value) != `{"a":3}` {
		t.Errorf("got %s", got.Value)
	}
}

func TestHTTP(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	_, addr := startMock(t, ctx, 11*time.Second)
	cfg := testConfig(t)
	cfg.Passphrase, cfg.TelemetryAddr, cfg.PIN = "test-pass", addr, "123456"
	app := &App{cfg: cfg, live: newLive(), store: newStore(t.TempDir()), started: time.Now(), gzCache: map[string][]byte{}}
	app.hub = newHub(t.TempDir())
	app.tel = newTelemetry(cfg, app.live)
	go app.tel.Run(ctx)
	srv := httptest.NewServer(app.routes())
	defer srv.Close()

	do := func(method, path, token, body string) (int, map[string]any) {
		req, _ := http.NewRequest(method, srv.URL+path, strings.NewReader(body))
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		var out map[string]any
		json.NewDecoder(resp.Body).Decode(&out)
		return resp.StatusCode, out
	}

	if code, _ := do("GET", "/api/info", "", ""); code != 401 {
		t.Errorf("unpaired info: %d", code)
	}
	if code, _ := do("POST", "/api/pair", "", `{"pin":"000000"}`); code != 403 {
		t.Errorf("wrong pin: %d", code)
	}
	code, out := do("POST", "/api/pair", "", `{"pin":"123456"}`)
	token, _ := out["token"].(string)
	if code != 200 || token == "" {
		t.Fatalf("pair failed: %d %v", code, out)
	}
	if code, out := do("GET", "/api/info", token, ""); code != 200 || out["version"] != version {
		t.Errorf("info: %d %v", code, out)
	}
	waitFor(t, "live", 5*time.Second, func() bool { return app.live.linkCopy().Actions > 0 })
	if _, out := do("GET", "/api/catalogue", token, ""); len(out["actions"].([]any)) != 193 || out["fromGame"] != true {
		t.Errorf("catalogue wrong: %v", out["fromGame"])
	}
	if _, out := do("POST", "/api/action", token, `{"name":"v_toggle_landing_system"}`); out["ok"] != true {
		t.Errorf("action failed: %v", out)
	}
	if code, _ := do("POST", "/api/action", token, `{"name":"v_self_destruct"}`); code != 400 {
		t.Errorf("self destruct without confirm: %d", code)
	}
	if _, out := do("POST", "/api/action", token, `{"name":"v_self_destruct","confirm":true}`); out["ok"] != true {
		t.Errorf("confirmed dangerous action failed: %v", out)
	}
	if code, _ := do("POST", "/api/key", token, `{"keys":["LALT","N"]}`); code != 403 {
		t.Errorf("keys while switched off: %d", code)
	}
	if code, out := do("PUT", "/api/data/pads", token, `{"x":[1,2]}`); code != 200 || out["rev"].(float64) != 1 {
		t.Errorf("data put: %d %v", code, out)
	}
	if code, _ := do("PUT", "/api/data/pads?rev=0", token, `{"x":[]}`); code != 409 {
		t.Errorf("stale put: %d", code)
	}
	if code, _ := do("PUT", "/api/data/..%2Fconfig", token, `1`); code != 400 {
		t.Errorf("bad key accepted: %d", code)
	}
	if _, out := do("GET", "/api/data/pads", token, ""); out["value"].(map[string]any)["x"] == nil {
		t.Errorf("data get: %v", out)
	}
	if code, out := do("PUT", "/api/settings", token, `{"pushHz":5,"passphrase":"test-pass"}`); code != 200 || out["pushHz"].(float64) != 5 || out["passphraseSet"] != true {
		t.Errorf("settings: %d %v", code, out)
	}
	if _, out := do("GET", "/api/settings", token, ""); out["passphrase"] != nil {
		t.Error("settings must never return the passphrase")
	}
	if code, out := do("GET", "/api/diagnostics", token, ""); code != 200 || out["link"] == nil {
		t.Errorf("diagnostics: %d", code)
	}
	for _, name := range []string{"mining", "blueprints", "loadout"} {
		resp, err := http.Get(srv.URL + "/api/gamedata/" + name + "?token=" + token)
		if err != nil || resp.StatusCode != 200 {
			t.Fatalf("gamedata %s: %v", name, err)
		}
		var v map[string]any
		if err := json.NewDecoder(resp.Body).Decode(&v); err != nil || v["meta"] == nil {
			t.Errorf("gamedata %s did not decode: %v", name, err)
		}
		resp.Body.Close()
	}

	// The event stream starts with a frame and a status.
	resp, err := http.Get(srv.URL + "/api/events?token=" + token)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	sc := bufio.NewScanner(resp.Body)
	sc.Buffer(make([]byte, 1<<20), 1<<20)
	seen := map[string]bool{}
	deadline := time.Now().Add(3 * time.Second)
	for sc.Scan() && time.Now().Before(deadline) && !(seen["frame"] && seen["status"]) {
		if ev, ok := strings.CutPrefix(sc.Text(), "event: "); ok {
			seen[ev] = true
		}
	}
	if !seen["frame"] || !seen["status"] {
		t.Errorf("event stream lacked frame/status: %v", seen)
	}
	if code, _ := do("POST", "/api/unpair", token, ""); code != 200 {
		t.Errorf("unpair: %d", code)
	}
	if code, _ := do("GET", "/api/info", token, ""); code != 401 {
		t.Errorf("token still valid after unpair: %d", code)
	}
}

// The address a tablet can most likely reach is listed first.
func TestOrderAddresses(t *testing.T) {
	got := orderAddresses([]string{"172.28.96.1", "10.8.0.2", "192.168.56.1", "192.168.1.20"}, "192.168.1.20")
	want := []string{"192.168.1.20", "192.168.56.1", "10.8.0.2", "172.28.96.1"}
	if strings.Join(got, " ") != strings.Join(want, " ") {
		t.Fatalf("order with a known outbound address: got %v, want %v", got, want)
	}
	// No outbound address known (no network route): home ranges first, then the rest.
	got = orderAddresses([]string{"172.28.96.1", "100.90.1.2", "10.8.0.2", "192.168.1.20"}, "")
	want = []string{"192.168.1.20", "10.8.0.2", "100.90.1.2", "172.28.96.1"}
	if strings.Join(got, " ") != strings.Join(want, " ") {
		t.Fatalf("order without an outbound address: got %v, want %v", got, want)
	}
	// A VPN that takes the default route still comes first: it is what the PC reports.
	got = orderAddresses([]string{"192.168.1.20", "10.8.0.2"}, "10.8.0.2")
	if got[0] != "10.8.0.2" || len(got) != 2 {
		t.Fatalf("outbound address must lead: %v", got)
	}
}

func TestWebStamp(t *testing.T) {
	dir := t.TempDir()
	write := func(name, text string) {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("a.js", "one")
	write("b.css", "two")
	first := webStamp(os.DirFS(dir))
	if len(first) != 16 || first != webStamp(os.DirFS(dir)) {
		t.Fatalf("stamp should be 16 characters and steady, got %q", first)
	}
	write("a.js", "one!")
	changed := webStamp(os.DirFS(dir))
	if changed == first {
		t.Fatal("stamp did not change when a file changed")
	}
	write("a.js", "one")
	if webStamp(os.DirFS(dir)) != first {
		t.Fatal("stamp did not return when the file was put back")
	}
	if builtInStamp() == "" || builtInStamp() == webStamp(os.DirFS(t.TempDir())) {
		t.Fatal("the built-in app has no stamp of its own")
	}
}

func TestBuildShops(t *testing.T) {
	items := []uexPrice{
		{Item: "FR-66", Terminal: 2, Buy: 900},
		{Item: "FR-66", Terminal: 1, Buy: 700},
		{Item: "FR-66", Terminal: 1, Buy: 800}, // the same shop twice: the first one counts
		{Item: "Hot Dog", Terminal: 1, Buy: 5}, // not a component the app shows
		{Item: "Rampart", Terminal: 2, Buy: 0}, // listed but not sold
	}
	vehicles := []uexPrice{{Vehicle: "Prospector", Terminal: 3, Buy: 2061000}}
	terminals := []uexTerminal{
		{ID: 1, Name: "Dumper's Depot", City: "Area 18", Planet: "ArcCorp", System: "Stanton"},
		{ID: 2, Name: "Platinum Bay", Station: "Port Tressler", Planet: "microTech", System: "Stanton"},
		{ID: 3, Name: "New Deal", City: "Lorville", Planet: "Hurston", System: "Stanton"},
		{ID: 4, Name: "Unused"},
	}
	doc := buildShops(items, vehicles, terminals, map[string]bool{"fr-66": true, "rampart": true}, time.Unix(100, 0))
	if !doc.Have || doc.At != 100000 {
		t.Fatalf("have=%v at=%d", doc.Have, doc.At)
	}
	got := doc.Items["fr-66"]
	if len(got) != 2 || got[0] != [2]float64{1, 700} || got[1] != [2]float64{2, 900} {
		t.Fatalf("fr-66 offers = %v", got)
	}
	if len(doc.Items) != 1 {
		t.Fatalf("items kept = %v", doc.Items)
	}
	if p := doc.Ships["prospector"]; len(p) != 1 || p[0][1] != 2061000 {
		t.Fatalf("prospector offers = %v", p)
	}
	if doc.Places["2"] != [3]string{"Platinum Bay", "Port Tressler, microTech", "Stanton"} {
		t.Fatalf("place 2 = %v", doc.Places["2"])
	}
	if _, ok := doc.Places["4"]; ok || len(doc.Places) != 3 {
		t.Fatalf("places = %v", doc.Places)
	}
}
