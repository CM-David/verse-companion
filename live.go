package main

import (
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"time"

	pb "versecompanion/internal/telemetrypb"

	"google.golang.org/protobuf/encoding/protojson"
)

// LinkStatus describes the connection between the helper and the game.
type LinkStatus struct {
	State     string  `json:"state"` // starting, no-passphrase, game-off, bad-passphrase, connecting, live, stalled
	Detail    string  `json:"detail"`
	Demo      bool    `json:"demo"`
	Since     int64   `json:"since"`
	Frames    uint64  `json:"frames"`
	Hz        float64 `json:"hz"`
	Addr      string  `json:"addr"`
	PassFrom  string  `json:"passFrom"`
	Actions   int     `json:"actions"`
	LastFrame int64   `json:"lastFrame"`
	LogFound  bool    `json:"logFound"`
}

// LogEntry is one line of the session log shown on the tablet.
type LogEntry struct {
	T    int64  `json:"t"`
	Kind string `json:"kind"` // info, ship, travel, money, contract, death, warn, blueprint
	Text string `json:"text"`
}

type MoneyPoint struct {
	T int64 `json:"t"`
	V int64 `json:"v"`
}

// Session sums up what happened since the helper started (or since the
// player changed character).
type Session struct {
	Start     int64        `json:"start"`
	Player    string       `json:"player"`
	PlayMs    int64        `json:"playMs"`
	UECStart  int64        `json:"uecStart"`
	UEC       int64        `json:"uec"`
	Earned    int64        `json:"earned"`
	Spent     int64        `json:"spent"`
	Deaths    int          `json:"deaths"`
	Downed    int          `json:"downed"`
	Jumps     int          `json:"jumps"`
	JumpM     float64      `json:"jumpM"`
	TopSpeed  float64      `json:"topSpeed"`
	Ships     []string     `json:"ships"`
	Places    []string     `json:"places"`
	Contracts []string     `json:"contracts"`
	Done      int          `json:"done"`       // contracts completed (from Game.log)
	Blueprint []string     `json:"blueprints"` // blueprints received (from Game.log)
	Money     []MoneyPoint `json:"money"`
}

type prevState struct {
	gameState   pb.GameState
	player      string
	uec         int64
	vehicle     string
	place       string
	juris       string
	crime       uint32
	haveActor   bool
	qt          pb.QuantumTravelState
	contractID  string
	objDone     uint32
	lastFrameAt time.Time
}

// Live holds the newest telemetry frame plus everything derived from the
// stream. Tablets poll it through the event stream.
type Live struct {
	mu sync.Mutex

	frame     *pb.TelemetryStreamResponse
	frameJSON []byte
	frameSeq  uint64

	link      LinkStatus
	sess      Session
	log       []LogEntry
	statusSeq uint64

	contract    *pb.ContractDetails
	contractRev uint32
	prev        prevState

	dataSeq  uint64
	dataKeys []dataChange

	scan    *ScanReading // the newest auto-read mining scan, if any
	scanSeq uint64
}

type dataChange struct {
	Seq uint64 `json:"seq"`
	Key string `json:"key"`
	Rev int64  `json:"rev"`
}

var frameMarshal = protojson.MarshalOptions{EmitUnpopulated: true}

func newLive() *Live {
	l := &Live{}
	l.link.State = "starting"
	l.link.Since = time.Now().UnixMilli()
	l.sess.Start = time.Now().UnixMilli()
	return l
}

func (l *Live) setLink(fn func(*LinkStatus)) {
	l.mu.Lock()
	defer l.mu.Unlock()
	before := l.link.State
	fn(&l.link)
	if l.link.State != before {
		l.link.Since = time.Now().UnixMilli()
	}
	l.statusSeq++
}

// clearFrame drops the current frame, used when the stream ends so tablets
// never show stale numbers as if they were live.
func (l *Live) clearFrame() {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.frame != nil {
		l.frame = nil
		l.frameJSON = nil
		l.frameSeq++
	}
	l.prev.lastFrameAt = time.Time{}
	l.link.Hz = 0
	l.statusSeq++
}

func (l *Live) addLog(kind, text string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.addLogLocked(time.Now(), kind, text)
}

func (l *Live) addLogLocked(at time.Time, kind, text string) {
	l.log = append(l.log, LogEntry{T: at.UnixMilli(), Kind: kind, Text: text})
	if len(l.log) > 120 {
		l.log = l.log[len(l.log)-120:]
	}
	l.statusSeq++
}

func (l *Live) noteData(key string, rev int64) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.dataSeq++
	l.dataKeys = append(l.dataKeys, dataChange{Seq: l.dataSeq, Key: key, Rev: rev})
	if len(l.dataKeys) > 50 {
		l.dataKeys = l.dataKeys[len(l.dataKeys)-50:]
	}
}

func addUnique(list []string, v string, max int) []string {
	if v == "" {
		return list
	}
	for _, x := range list {
		if x == v {
			return list
		}
	}
	list = append(list, v)
	if len(list) > max {
		list = list[len(list)-max:]
	}
	return list
}

func vehicleLabel(v *pb.VehicleState) string {
	if v == nil {
		return ""
	}
	name := strings.TrimSpace(v.GetName())
	if name == "" {
		name = strings.ReplaceAll(v.GetClassName(), "_", " ")
	}
	return name
}

func placeOf(loc *pb.ActorLocation) string {
	h := loc.GetHierarchy()
	for i := len(h) - 1; i >= 0; i-- {
		if n := strings.TrimSpace(h[i].GetDisplayName()); n != "" {
			return n
		}
	}
	return ""
}

func groupDigits(n int64) string {
	neg := n < 0
	if neg {
		n = -n
	}
	s := fmt.Sprintf("%d", n)
	var b strings.Builder
	for i, c := range s {
		if i > 0 && (len(s)-i)%3 == 0 {
			b.WriteByte(',')
		}
		b.WriteRune(c)
	}
	if neg {
		return "-" + b.String()
	}
	return b.String()
}

func distanceText(m float64) string {
	switch {
	case m >= 1e9:
		return fmt.Sprintf("%.1f Gm", m/1e9)
	case m >= 1e6:
		return fmt.Sprintf("%.1f Mm", m/1e6)
	case m >= 1e3:
		return fmt.Sprintf("%.0f km", m/1e3)
	}
	return fmt.Sprintf("%.0f m", m)
}

// ingest takes one frame from the game.
func (l *Live) ingest(f *pb.TelemetryStreamResponse) {
	now := time.Now()
	l.mu.Lock()
	defer l.mu.Unlock()

	// The game sends contract details once per revision; keep the last copy.
	if tc := f.GetActor().GetState().GetTrackedContract(); tc != nil {
		if tc.Details != nil {
			l.contract, l.contractRev = tc.Details, tc.Revision
		} else if l.contract != nil && tc.Revision == l.contractRev {
			tc.Details = l.contract
		}
	} else if f.GetActor() != nil {
		l.contract, l.contractRev = nil, 0
	}

	l.derive(f, now)

	if !l.prev.lastFrameAt.IsZero() {
		gap := now.Sub(l.prev.lastFrameAt).Seconds()
		if gap > 0 && gap < 5 {
			hz := 1 / gap
			if l.link.Hz == 0 {
				l.link.Hz = hz
			} else {
				l.link.Hz = l.link.Hz*0.95 + hz*0.05
			}
			if f.GetGame().GetState() == pb.GameState_GAME_STATE_IN_GAME && gap < 2 {
				l.sess.PlayMs += int64(gap * 1000)
			}
		}
	}
	l.prev.lastFrameAt = now

	l.frame = f
	l.frameJSON = nil
	l.frameSeq++
	l.link.Frames++
	l.link.LastFrame = now.UnixMilli()
}

func (l *Live) derive(f *pb.TelemetryStreamResponse, now time.Time) {
	p := &l.prev
	s := &l.sess

	if gs := f.GetGame().GetState(); gs != p.gameState {
		switch gs {
		case pb.GameState_GAME_STATE_IN_GAME:
			text := "Entered the 'verse"
			if n := f.GetGame().GetDebug().GetShardName(); n != "" {
				text += " (" + n + ")"
			}
			l.addLogLocked(now, "info", text)
		case pb.GameState_GAME_STATE_FRONT_END:
			if p.gameState != pb.GameState_GAME_STATE_UNSPECIFIED {
				l.addLogLocked(now, "info", "Back at the main menu")
			}
		}
		p.gameState = gs
	}

	for _, ev := range f.GetEvents().GetEvents() {
		switch ev.GetType() {
		case pb.GameEvent_GAME_EVENT_TYPE_ACTOR_DEAD:
			s.Deaths++
			l.addLogLocked(now, "death", "You died")
		case pb.GameEvent_GAME_EVENT_TYPE_ACTOR_DOWNED:
			s.Downed++
			l.addLogLocked(now, "death", "You are down")
		case pb.GameEvent_GAME_EVENT_TYPE_ACTOR_RESPAWN:
			l.addLogLocked(now, "info", "Respawned")
		}
	}

	actor := f.GetActor()
	if actor == nil {
		p.haveActor = false
	} else {
		st := actor.GetState()
		if name := st.GetPlayerName(); name != "" && name != p.player {
			if p.player != "" {
				// A different character: start the money count again.
				s.UECStart, s.Earned, s.Spent, s.Money = 0, 0, 0, nil
				p.uec = 0
			}
			p.player = name
			s.Player = name
			l.addLogLocked(now, "info", "Flying as "+name)
		}

		if f.GetGame().GetState() == pb.GameState_GAME_STATE_IN_GAME {
			uec := st.GetUecBalance()
			if uec != p.uec {
				if p.uec != 0 && uec != 0 {
					d := uec - p.uec
					if d > 0 {
						s.Earned += d
						l.addLogLocked(now, "money", "+"+groupDigits(d)+" aUEC")
					} else {
						s.Spent += -d
						l.addLogLocked(now, "money", "-"+groupDigits(-d)+" aUEC")
					}
				} else if s.UECStart == 0 {
					s.UECStart = uec
				}
				p.uec = uec
				s.UEC = uec
				if uec != 0 {
					s.Money = append(s.Money, MoneyPoint{T: now.UnixMilli(), V: uec})
					if len(s.Money) > 400 {
						s.Money = s.Money[len(s.Money)-400:]
					}
				}
				l.statusSeq++
			}
		}

		if place := placeOf(st.GetLocation()); place != "" && place != p.place {
			p.place = place
			s.Places = addUnique(s.Places, place, 60)
			l.addLogLocked(now, "travel", "Now at "+place)
		}
		if j := st.GetLocation().GetJurisdiction().GetDisplayName(); j != p.juris {
			if j != "" {
				l.addLogLocked(now, "info", "Entered "+j+" space")
			}
			p.juris = j
		}
		if c := st.GetCrimeStat(); c != p.crime {
			if p.haveActor {
				if c > p.crime {
					l.addLogLocked(now, "warn", fmt.Sprintf("CrimeStat is now %d", c))
				} else {
					l.addLogLocked(now, "info", fmt.Sprintf("CrimeStat dropped to %d", c))
				}
			}
			p.crime = c
		}

		if d := st.GetTrackedContract().GetDetails(); d != nil {
			if d.GetContractId() != p.contractID {
				p.contractID = d.GetContractId()
				p.objDone = d.GetObjectivesCompleted()
				if t := strings.TrimSpace(d.GetTitle()); t != "" {
					s.Contracts = addUnique(s.Contracts, t, 60)
					l.addLogLocked(now, "contract", "Tracking: "+t)
				}
			} else if d.GetObjectivesCompleted() > p.objDone {
				p.objDone = d.GetObjectivesCompleted()
				l.addLogLocked(now, "contract", fmt.Sprintf("Objective done (%d of %d)", d.GetObjectivesCompleted(), d.GetObjectivesTotal()))
			} else {
				p.objDone = d.GetObjectivesCompleted()
			}
		} else if st.GetTrackedContract() == nil {
			p.contractID = ""
		}
		p.haveActor = true
	}

	veh := f.GetVehicle().GetState()
	name := vehicleLabel(veh)
	if name != p.vehicle {
		if name != "" {
			s.Ships = addUnique(s.Ships, name, 40)
			l.addLogLocked(now, "ship", "At the controls of "+name)
		} else {
			l.addLogLocked(now, "ship", "Left the controls of "+p.vehicle)
		}
		p.vehicle = name
	}
	if veh != nil {
		if sp := float64(veh.GetFlight().GetInstruments().GetSpeed()); sp > s.TopSpeed &&
			veh.GetQuantumTravel().GetState() != pb.QuantumTravelState_QUANTUM_TRAVEL_STATE_TRAVELING {
			s.TopSpeed = sp
		}
		qt := veh.GetQuantumTravel()
		if st := qt.GetState(); st != p.qt {
			if st == pb.QuantumTravelState_QUANTUM_TRAVEL_STATE_TRAVELING {
				s.Jumps++
				text := "Quantum jump"
				if d := qt.GetDestination().GetDisplayName(); d != "" {
					text += " to " + d
				}
				if qt.RemainingDistanceM != nil {
					s.JumpM += qt.GetRemainingDistanceM()
					text += " (" + distanceText(qt.GetRemainingDistanceM()) + ")"
				}
				l.addLogLocked(now, "travel", text)
			}
			p.qt = st
		}
	} else {
		p.qt = pb.QuantumTravelState_QUANTUM_TRAVEL_STATE_UNSPECIFIED
	}
}

// frameBytes returns the newest frame as JSON, or "null" when there is none.
func (l *Live) frameBytes() ([]byte, uint64) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.frame == nil {
		return []byte("null"), l.frameSeq
	}
	if l.frameJSON == nil {
		b, err := frameMarshal.Marshal(l.frame)
		if err != nil {
			b = []byte("null")
		}
		l.frameJSON = b
	}
	return l.frameJSON, l.frameSeq
}

type statusPayload struct {
	Link    LinkStatus   `json:"link"`
	Session Session      `json:"session"`
	Log     []LogEntry   `json:"log"`
	Scan    *ScanReading `json:"scan,omitempty"`
}

func (l *Live) statusBytes() ([]byte, uint64) {
	l.mu.Lock()
	defer l.mu.Unlock()
	p := statusPayload{Link: l.link, Session: l.sess, Log: l.log, Scan: l.scan}
	if p.Log == nil {
		p.Log = []LogEntry{}
	}
	b, _ := json.Marshal(p)
	return b, l.statusSeq
}

func (l *Live) dataSince(seq uint64) ([]dataChange, uint64) {
	l.mu.Lock()
	defer l.mu.Unlock()
	var out []dataChange
	for _, d := range l.dataKeys {
		if d.Seq > seq {
			out = append(out, d)
		}
	}
	return out, l.dataSeq
}

func (l *Live) sessionCopy() Session {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.sess
}

func (l *Live) linkCopy() LinkStatus {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.link
}
