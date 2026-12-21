package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	pb "versecompanion/internal/telemetrypb"

	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
)

// ActionInfo is one action the game lets a companion tool trigger.
type ActionInfo struct {
	Name     string `json:"name"`
	Category string `json:"category"`
	Holdable bool   `json:"holdable"`
}

const defaultTelemetryPort = "2942"

const helpEnable = "Start Star Citizen, then open Options > Comms, FOIP, VR & Head Tracking and set Game Telemetry to Yes."

// Telemetry keeps one connection to the game's local telemetry service.
type Telemetry struct {
	cfg  *Config
	live *Live

	demoAddr string
	demoPass string

	mu        sync.Mutex
	client    pb.GameTelemetryServiceClient
	pass      string
	actions   []ActionInfo
	actionSet map[string]ActionInfo
	known     []ActionInfo
	knownSet  map[string]ActionInfo
	lastErr   string
	lastDisc  discovery
	refused   map[string]bool
	kick      chan struct{}
}

func newTelemetry(cfg *Config, live *Live) *Telemetry {
	t := &Telemetry{cfg: cfg, live: live, kick: make(chan struct{}, 1), refused: map[string]bool{}, knownSet: map[string]ActionInfo{}}
	_ = json.Unmarshal(knownActionsJSON, &t.known)
	for _, a := range t.known {
		t.knownSet[a.Name] = a
	}
	return t
}

// Retry asks the connection loop to try again now, forgetting refused passphrases.
func (t *Telemetry) Retry() {
	t.mu.Lock()
	t.refused = map[string]bool{}
	t.mu.Unlock()
	select {
	case t.kick <- struct{}{}:
	default:
	}
}

func (t *Telemetry) wait(ctx context.Context, d time.Duration) {
	select {
	case <-ctx.Done():
	case <-t.kick:
	case <-time.After(d):
	}
}

type target struct {
	addr string
	pass string
	from string
}

// targets lists what to try, best first.
func (t *Telemetry) targets() (list []target, refusedAny bool) {
	if t.demoAddr != "" {
		return []target{{addr: t.demoAddr, pass: t.demoPass, from: "demo"}}, false
	}
	var manual, gameDir, logPath, addr string
	t.cfg.view(func(c *Config) {
		manual, gameDir, logPath, addr = cleanPass(c.Passphrase), c.GameDir, c.LogPath, strings.TrimSpace(c.TelemetryAddr)
	})
	if logPath == "" {
		logPath = findGameLog("", gameDir)
	}
	disc := discoverPassphrases(gameDir, logPath)
	t.mu.Lock()
	t.lastDisc = disc
	refused := t.refused
	t.mu.Unlock()

	port := defaultTelemetryPort
	for _, c := range disc.Candidates {
		if c.Port != "" {
			port = c.Port
			break
		}
	}
	pick := func(p string) string {
		if addr != "" {
			return addr
		}
		if p != "" {
			return "127.0.0.1:" + p
		}
		return "127.0.0.1:" + port
	}
	if manual != "" {
		if refused[manual] {
			refusedAny = true
		} else {
			list = append(list, target{addr: pick(""), pass: manual, from: "Settings"})
		}
	}
	for _, c := range disc.Candidates {
		if c.Pass == manual {
			continue
		}
		if refused[c.Pass] {
			refusedAny = true
			continue
		}
		list = append(list, target{addr: pick(c.Port), pass: c.Pass, from: c.From})
	}
	return list, refusedAny
}

// Run keeps the link alive until ctx ends.
func (t *Telemetry) Run(ctx context.Context) {
	for ctx.Err() == nil {
		list, refusedAny := t.targets()
		if len(list) == 0 {
			if refusedAny {
				t.live.setLink(func(l *LinkStatus) {
					l.State = "bad-passphrase"
					l.Detail = "The game refused the passphrase. In the game options press the Game Telemetry Passphrase button to copy the current one, then paste it into Settings here."
				})
			} else {
				t.live.setLink(func(l *LinkStatus) {
					l.State = "no-passphrase"
					l.Detail = "No telemetry passphrase found yet. " + helpEnable + " The helper then reads the passphrase from your game profile, or you can paste it into Settings."
				})
			}
			t.wait(ctx, 6*time.Second)
			continue
		}
		tg := list[0]
		t.live.setLink(func(l *LinkStatus) {
			if l.State != "game-off" && l.State != "stalled" {
				l.State = "connecting"
				l.Detail = "Looking for the game on " + tg.addr
			}
			l.Addr = tg.addr
			l.PassFrom = tg.from
		})
		err := t.session(ctx, tg)
		t.live.clearFrame()
		t.mu.Lock()
		t.client = nil
		t.actions, t.actionSet = nil, nil
		if err != nil {
			t.lastErr = time.Now().Format("15:04:05") + " " + err.Error()
		}
		t.mu.Unlock()
		t.live.setLink(func(l *LinkStatus) { l.Actions = 0 })
		if ctx.Err() != nil {
			return
		}
		switch status.Code(err) {
		case codes.Unauthenticated:
			t.mu.Lock()
			t.refused[tg.pass] = true
			t.mu.Unlock()
			t.live.setLink(func(l *LinkStatus) {
				l.State = "bad-passphrase"
				l.Detail = "The game refused the passphrase from " + tg.from + "."
			})
			t.wait(ctx, 1500*time.Millisecond)
		case codes.ResourceExhausted:
			t.wait(ctx, 2500*time.Millisecond)
		default:
			t.live.setLink(func(l *LinkStatus) {
				l.State = "game-off"
				l.Detail = "The game is not answering on " + tg.addr + ". " + helpEnable
			})
			t.wait(ctx, 3*time.Second)
		}
	}
}

// authCtx sets the passphrase header. It replaces any header already on ctx:
// the game refuses a call that carries "authorization" twice.
func authCtx(ctx context.Context, pass string) context.Context {
	md, _ := metadata.FromOutgoingContext(ctx)
	md = md.Copy()
	md.Set("authorization", "Bearer "+pass)
	return metadata.NewOutgoingContext(ctx, md)
}

// session runs one connection: it returns when the stream ends.
func (t *Telemetry) session(ctx context.Context, tg target) error {
	conn, err := grpc.NewClient(tg.addr,
		grpc.WithTransportCredentials(insecure.NewCredentials()),
		grpc.WithDefaultCallOptions(grpc.MaxCallRecvMsgSize(8<<20)))
	if err != nil {
		return err
	}
	defer conn.Close()
	client := pb.NewGameTelemetryServiceClient(conn)

	sctx, cancel := context.WithCancel(authCtx(ctx, tg.pass))
	defer cancel()
	stream, err := client.TelemetryStream(sctx, &pb.TelemetryStreamRequest{})
	if err != nil {
		return err
	}

	var lastFrame time.Time
	var lmu sync.Mutex
	opened := time.Now()
	first := true

	// Watchdog: tell the player when the stream is open but silent.
	go func() {
		tick := time.NewTicker(2 * time.Second)
		defer tick.Stop()
		for {
			select {
			case <-sctx.Done():
				return
			case <-tick.C:
				lmu.Lock()
				lf := lastFrame
				lmu.Unlock()
				ref := lf
				if ref.IsZero() {
					ref = opened
				}
				silent := time.Since(ref)
				if silent > 45*time.Second {
					cancel()
					return
				}
				if silent > 6*time.Second && !lf.IsZero() {
					t.live.setLink(func(l *LinkStatus) {
						l.State = "stalled"
						l.Detail = "Connected, but the game has stopped sending data."
					})
				}
			}
		}
	}()

	for {
		f, err := stream.Recv()
		if err != nil {
			if errors.Is(sctx.Err(), context.Canceled) && ctx.Err() == nil && status.Code(err) == codes.Canceled {
				return status.Error(codes.Unavailable, "the game stopped sending data")
			}
			return err
		}
		lmu.Lock()
		lastFrame = time.Now()
		lmu.Unlock()
		t.live.ingest(f)
		if first {
			first = false
			t.mu.Lock()
			t.client = client
			t.pass = tg.pass
			t.mu.Unlock()
			t.live.setLink(func(l *LinkStatus) {
				l.State = "live"
				l.Detail = ""
			})
			go t.loadActions(sctx)
		} else if t.live.linkCopy().State == "stalled" {
			t.live.setLink(func(l *LinkStatus) { l.State, l.Detail = "live", "" })
		}
	}
}

// loadActions asks the game which actions it accepts right now.
func (t *Telemetry) loadActions(ctx context.Context) {
	t.mu.Lock()
	client, pass := t.client, t.pass
	t.mu.Unlock()
	if client == nil {
		return
	}
	cctx, cancel := context.WithTimeout(authCtx(ctx, pass), 5*time.Second)
	defer cancel()
	resp, err := client.ListTriggerableActions(cctx, &pb.ListTriggerableActionsRequest{})
	var list []ActionInfo
	if err == nil {
		for _, a := range resp.GetActions() {
			list = append(list, ActionInfo{Name: a.GetActionName(), Category: a.GetCategory(), Holdable: a.GetHoldable()})
		}
	}
	set := map[string]ActionInfo{}
	for _, a := range list {
		set[a.Name] = a
	}
	t.mu.Lock()
	t.actions, t.actionSet = list, set
	if err != nil {
		t.lastErr = time.Now().Format("15:04:05") + " action list: " + err.Error()
	}
	t.mu.Unlock()
	t.live.setLink(func(l *LinkStatus) { l.Actions = len(list) })
}

// Catalogue returns the actions to offer in the button editor. While the game
// is connected its own list is the authority; otherwise the built-in snapshot.
func (t *Telemetry) Catalogue() (list []ActionInfo, fromGame bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if len(t.actions) > 0 {
		return append([]ActionInfo(nil), t.actions...), true
	}
	return append([]ActionInfo(nil), t.known...), false
}

var triggerNames = map[pb.TriggerGameActionStatus]string{
	pb.TriggerGameActionStatus_TRIGGER_GAME_ACTION_STATUS_OK:               "OK",
	pb.TriggerGameActionStatus_TRIGGER_GAME_ACTION_STATUS_UNKNOWN_ACTION:   "UNKNOWN_ACTION",
	pb.TriggerGameActionStatus_TRIGGER_GAME_ACTION_STATUS_MAP_INACTIVE:     "MAP_INACTIVE",
	pb.TriggerGameActionStatus_TRIGGER_GAME_ACTION_STATUS_RATE_LIMITED:     "RATE_LIMITED",
	pb.TriggerGameActionStatus_TRIGGER_GAME_ACTION_STATUS_FAILED:           "FAILED",
	pb.TriggerGameActionStatus_TRIGGER_GAME_ACTION_STATUS_HOLD_NOT_ALLOWED: "HOLD_NOT_ALLOWED",
	pb.TriggerGameActionStatus_TRIGGER_GAME_ACTION_STATUS_FILTERED:         "FILTERED",
}

var triggerHelp = map[string]string{
	"UNKNOWN_ACTION":   "The game does not know that action.",
	"MAP_INACTIVE":     "That control is not available right now (wrong seat or on foot).",
	"RATE_LIMITED":     "Too fast: the game ignores repeats within a fifth of a second.",
	"FAILED":           "The game could not do that.",
	"HOLD_NOT_ALLOWED": "That action cannot be held.",
	"FILTERED":         "The game is blocking actions right now (a menu is open or a cutscene is playing).",
}

// dangerous actions need an extra confirmation from the tablet.
var dangerous = map[string]bool{"v_eject": true, "v_emergency_exit": true, "v_self_destruct": true, "v_jettison_volatile_cargo": true}

// Trigger sends one action that the player tapped.
func (t *Telemetry) Trigger(ctx context.Context, name string, holdMs uint32) (string, string, error) {
	t.mu.Lock()
	client, pass := t.client, t.pass
	_, inGame := t.actionSet[name]
	haveList := len(t.actions) > 0
	_, inKnown := t.knownSet[name]
	t.mu.Unlock()
	if client == nil {
		return "", "", errors.New("The game is not connected.")
	}
	if haveList && !inGame {
		return "UNKNOWN_ACTION", "The game does not offer that action.", nil
	}
	if !haveList && !inKnown {
		return "UNKNOWN_ACTION", "That action is not on the documented list.", nil
	}
	if holdMs > 10000 {
		holdMs = 10000
	}
	req := &pb.TriggerGameActionRequest{ActionName: name}
	if holdMs > 0 {
		req.HoldMs = &holdMs
	}
	cctx, cancel := context.WithTimeout(authCtx(ctx, pass), 4*time.Second)
	defer cancel()
	resp, err := client.TriggerGameAction(cctx, req)
	if err != nil {
		if status.Code(err) == codes.Unimplemented || status.Code(err) == codes.FailedPrecondition || status.Code(err) == codes.PermissionDenied {
			return "", "", errors.New("The game refused. Set Game Telemetry Actions to Yes in the game options.")
		}
		return "", "", fmt.Errorf("The game did not answer (%s).", status.Code(err))
	}
	st := triggerNames[resp.GetStatus()]
	if st == "" {
		st = "FAILED"
	}
	msg := resp.GetMessage()
	if st != "OK" && msg == "" {
		msg = triggerHelp[st]
	}
	return st, msg, nil
}

type telemetryDiag struct {
	LastError  string   `json:"lastError"`
	Checked    []string `json:"checked"`
	Found      []string `json:"found"`
	Candidates []string `json:"candidates"`
	Refused    int      `json:"refused"`
}

func (t *Telemetry) Diag() telemetryDiag {
	t.mu.Lock()
	defer t.mu.Unlock()
	d := telemetryDiag{LastError: t.lastErr, Checked: t.lastDisc.Checked, Found: t.lastDisc.Found, Refused: len(t.refused)}
	for _, c := range t.lastDisc.Candidates {
		d.Candidates = append(d.Candidates, c.From)
	}
	return d
}
