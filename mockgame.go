package main

import (
	"context"
	"encoding/json"
	"math"
	"net"
	"strings"
	"sync"
	"time"

	pb "versecompanion/internal/telemetrypb"

	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
)

// mockGame is a stand-in for Star Citizen's telemetry service. It plays a
// short looping flight so the tablet app can be tried without the game, and
// it answers button presses the way the real service does.
type mockGame struct {
	pb.UnimplementedGameTelemetryServiceServer
	pass    string
	actions []ActionInfo
	actSet  map[string]ActionInfo

	mu         sync.Mutex
	start      time.Time
	seq        uint64
	phase      int
	events     []pb.GameEvent_GameEventType
	lastAction map[string]time.Time
	silent     bool // test hook: stop sending frames

	seated, landed, gearDown, lights, vtol         bool
	power, pShields, pThrusters, pWeapons          bool
	coupled, esp, gsafe, limiter, prox, gravComp   bool
	stability, core, wind, command, cruise, advHud bool
	doorsOpen, doorsLocked, nav, lightAmp, qtReq   bool
	opMode                                         pb.ActorOperatorMode
	uec                                            int64
	objDone                                        uint32
	contractRev                                    uint32
	sentRev                                        uint32
	triggered                                      []string
}

type mockPhase struct {
	name string
	secs float64
}

var mockPhases = []mockPhase{
	{"station", 10}, {"board", 6}, {"takeoff", 10}, {"spool", 7}, {"quantum", 16},
	{"arrive", 5}, {"mining", 16}, {"combat", 20}, {"land", 12}, {"foot", 10}, {"rover", 12}, {"hover", 10},
}

func newMockGame(pass string) *mockGame {
	m := &mockGame{pass: pass, start: time.Now(), phase: -1, lastAction: map[string]time.Time{}, actSet: map[string]ActionInfo{}, uec: 184250, contractRev: 1}
	_ = json.Unmarshal(knownActionsJSON, &m.actions)
	for _, a := range m.actions {
		m.actSet[a.Name] = a
	}
	return m
}

// serve runs the mock on addr ("127.0.0.1:0" picks a free port) and returns
// the address it listens on.
func (m *mockGame) serve(ctx context.Context, addr string) (string, error) {
	lis, err := net.Listen("tcp", addr)
	if err != nil {
		return "", err
	}
	srv := grpc.NewServer()
	pb.RegisterGameTelemetryServiceServer(srv, m)
	go func() {
		<-ctx.Done()
		srv.Stop()
	}()
	go srv.Serve(lis)
	return lis.Addr().String(), nil
}

func (m *mockGame) check(ctx context.Context) error {
	md, _ := metadata.FromIncomingContext(ctx)
	// Like the game: exactly one header, or the call is refused.
	if v := md.Get("authorization"); len(v) == 1 && v[0] == "Bearer "+m.pass {
		return nil
	}
	return status.Error(codes.Unauthenticated, "wrong or missing passphrase")
}

func (m *mockGame) ListTriggerableActions(ctx context.Context, _ *pb.ListTriggerableActionsRequest) (*pb.ListTriggerableActionsResponse, error) {
	if err := m.check(ctx); err != nil {
		return nil, err
	}
	resp := &pb.ListTriggerableActionsResponse{}
	for _, a := range m.actions {
		resp.Actions = append(resp.Actions, &pb.TriggerableAction{ActionName: a.Name, Category: a.Category, Holdable: a.Holdable})
	}
	return resp, nil
}

func (m *mockGame) TriggerGameAction(ctx context.Context, req *pb.TriggerGameActionRequest) (*pb.TriggerGameActionResponse, error) {
	if err := m.check(ctx); err != nil {
		return nil, err
	}
	reply := func(s pb.TriggerGameActionStatus, msg string) (*pb.TriggerGameActionResponse, error) {
		return &pb.TriggerGameActionResponse{Status: s, Message: msg}, nil
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	name := req.GetActionName()
	a, ok := m.actSet[name]
	if !ok {
		return reply(pb.TriggerGameActionStatus_TRIGGER_GAME_ACTION_STATUS_UNKNOWN_ACTION, "")
	}
	if req.HoldMs != nil && !a.Holdable {
		return reply(pb.TriggerGameActionStatus_TRIGGER_GAME_ACTION_STATUS_HOLD_NOT_ALLOWED, "")
	}
	if t, seen := m.lastAction[name]; seen && time.Since(t) < 200*time.Millisecond {
		return reply(pb.TriggerGameActionStatus_TRIGGER_GAME_ACTION_STATUS_RATE_LIMITED, "")
	}
	m.lastAction[name] = time.Now()
	vehicleAction := strings.HasPrefix(a.Category, "spaceship") || a.Category == "seat_general" || a.Category == "lights_controller"
	if vehicleAction && !m.seated {
		return reply(pb.TriggerGameActionStatus_TRIGGER_GAME_ACTION_STATUS_MAP_INACTIVE, "")
	}
	m.triggered = append(m.triggered, name)
	if len(m.triggered) > 50 {
		m.triggered = m.triggered[1:]
	}
	m.apply(name)
	return reply(pb.TriggerGameActionStatus_TRIGGER_GAME_ACTION_STATUS_OK, "")
}

func setOnOff(name string, target *bool) {
	switch {
	case strings.HasSuffix(name, "_on"):
		*target = true
	case strings.HasSuffix(name, "_off"):
		*target = false
	default:
		*target = !*target
	}
}

// apply changes the mock's switches the way the game would.
func (m *mockGame) apply(name string) {
	switch {
	case strings.HasPrefix(name, "v_lights"):
		setOnOff(name, &m.lights)
	case name == "v_toggle_landing_system":
		m.gearDown = !m.gearDown
	case name == "v_deploy_landing_system":
		m.gearDown = true
	case name == "v_retract_landing_system":
		m.gearDown = false
	case strings.HasPrefix(name, "v_vtol"):
		setOnOff(name, &m.vtol)
	case name == "v_flightready":
		m.power, m.pShields, m.pThrusters, m.pWeapons = true, true, true, true
	case name == "v_power_toggle" || name == "v_power_set_on" || name == "v_power_set_off":
		setOnOff(strings.Replace(name, "set_", "", 1), &m.power)
		m.pShields, m.pThrusters, m.pWeapons = m.power, m.power, m.power
	case strings.Contains(name, "power_") && strings.Contains(name, "shields"):
		setOnOff(name, &m.pShields)
	case strings.Contains(name, "power_") && strings.Contains(name, "thrusters"):
		setOnOff(name, &m.pThrusters)
	case strings.Contains(name, "power_") && strings.Contains(name, "weapons"):
		setOnOff(name, &m.pWeapons)
	case strings.HasPrefix(name, "v_ifcs_vector_decoupling"):
		dec := !m.coupled
		setOnOff(name, &dec)
		m.coupled = !dec
	case name == "v_ifcs_toggle_esp":
		m.esp = !m.esp
	case name == "v_ifcs_toggle_gforce_safety":
		m.gsafe = !m.gsafe
	case name == "v_ifcs_gsafe_on":
		m.gsafe = true
	case name == "v_ifcs_gsafe_off":
		m.gsafe = false
	case strings.HasPrefix(name, "v_ifcs_speed_limiter_o") || name == "v_ifcs_speed_limiter_toggle":
		setOnOff(name, &m.limiter)
	case strings.HasPrefix(name, "v_ifcs_proximity_assist"):
		setOnOff(name, &m.prox)
	case strings.HasPrefix(name, "v_ifcs_gravity_compensation"):
		setOnOff(name, &m.gravComp)
	case strings.HasPrefix(name, "v_ifcs_stability"):
		setOnOff(name, &m.stability)
	case strings.HasPrefix(name, "v_ifcs_core"):
		setOnOff(name, &m.core)
	case strings.HasPrefix(name, "v_ifcs_wind_compensation"):
		setOnOff(name, &m.wind)
	case strings.HasPrefix(name, "v_ifcs_command"):
		setOnOff(name, &m.command)
	case strings.HasPrefix(name, "v_flight_advanced_hud"):
		setOnOff(name, &m.advHud)
	case strings.HasPrefix(name, "v_light_amplification"):
		setOnOff(name, &m.lightAmp)
	case name == "v_toggle_all_doors":
		m.doorsOpen = !m.doorsOpen
	case name == "v_open_all_doors":
		m.doorsOpen = true
	case name == "v_close_all_doors":
		m.doorsOpen = false
	case name == "v_toggle_all_doorlocks":
		m.doorsLocked = !m.doorsLocked
	case name == "v_lock_all_doors":
		m.doorsLocked = true
	case name == "v_unlock_all_doors":
		m.doorsLocked = false
	case name == "v_master_mode_cycle":
		m.nav = !m.nav
	case name == "v_master_mode_set_nav":
		m.nav = true
	case name == "v_master_mode_set_scm":
		m.nav = false
	case name == "v_toggle_qdrive_engagement":
		m.qtReq = !m.qtReq
	case name == "v_set_flight_mode":
		m.opMode = pb.ActorOperatorMode_ACTOR_OPERATOR_MODE_FLIGHT
	case name == "v_set_guns_mode":
		m.opMode = pb.ActorOperatorMode_ACTOR_OPERATOR_MODE_COMBAT
	case name == "v_set_mining_mode":
		m.opMode = pb.ActorOperatorMode_ACTOR_OPERATOR_MODE_MINING
	case name == "v_set_scan_mode":
		m.opMode = pb.ActorOperatorMode_ACTOR_OPERATOR_MODE_SCANNING
	case name == "v_set_quantum_mode":
		m.opMode = pb.ActorOperatorMode_ACTOR_OPERATOR_MODE_QUANTUM_NAVIGATION
	case name == "v_set_salvage_mode":
		m.opMode = pb.ActorOperatorMode_ACTOR_OPERATOR_MODE_SALVAGE
	case name == "v_set_refuel_mode":
		m.opMode = pb.ActorOperatorMode_ACTOR_OPERATOR_MODE_REFUEL
	}
}

// enter sets the switches a phase starts with.
func (m *mockGame) enter(phase int) {
	ev := func(t pb.GameEvent_GameEventType) { m.events = append(m.events, t) }
	switch mockPhases[phase].name {
	case "station":
		if m.seated {
			ev(pb.GameEvent_GAME_EVENT_TYPE_ACTOR_LEAVE_SEAT)
		}
		m.seated, m.landed, m.gearDown = false, true, true
		m.power, m.pShields, m.pThrusters, m.pWeapons = false, false, false, false
		m.lights, m.vtol, m.nav, m.qtReq, m.doorsOpen, m.doorsLocked = false, false, false, false, false, true
		m.coupled, m.esp, m.gsafe, m.prox, m.gravComp, m.stability, m.core, m.command = true, true, true, true, true, true, true, true
		m.limiter, m.wind, m.cruise, m.advHud, m.lightAmp = false, false, false, true, false
		m.objDone = 0
		m.contractRev++
	case "board":
		m.seated = true
		m.opMode = pb.ActorOperatorMode_ACTOR_OPERATOR_MODE_FLIGHT
		ev(pb.GameEvent_GAME_EVENT_TYPE_ACTOR_ENTER_SEAT)
	case "takeoff":
		m.power, m.pShields, m.pThrusters, m.pWeapons = true, true, true, true
		m.landed, m.gearDown, m.lights = false, false, true
	case "spool":
		m.nav = true
		m.opMode = pb.ActorOperatorMode_ACTOR_OPERATOR_MODE_QUANTUM_NAVIGATION
	case "arrive":
		m.nav = false
		m.opMode = pb.ActorOperatorMode_ACTOR_OPERATOR_MODE_FLIGHT
		m.objDone = 1
	case "mining":
		m.opMode = pb.ActorOperatorMode_ACTOR_OPERATOR_MODE_MINING
	case "combat":
		m.opMode = pb.ActorOperatorMode_ACTOR_OPERATOR_MODE_COMBAT
		m.objDone = 2
	case "land":
		m.opMode = pb.ActorOperatorMode_ACTOR_OPERATOR_MODE_FLIGHT
		m.gearDown = true
	case "foot":
		m.seated, m.landed = false, true
		m.power, m.pShields, m.pThrusters, m.pWeapons, m.lights = false, false, false, false, false
		m.uec += 18500
		m.contractRev++
		ev(pb.GameEvent_GAME_EVENT_TYPE_ACTOR_LEAVE_SEAT)
	case "rover":
		// A drive in an armed ground vehicle parked outside the facility. The game
		// reports the seat and the weapons for it, and no vehicle at all.
		m.seated, m.landed = true, true
		m.power, m.pThrusters, m.pWeapons, m.pShields, m.lights = true, true, true, false, true
		m.doorsOpen, m.doorsLocked = false, false
		m.opMode = pb.ActorOperatorMode_ACTOR_OPERATOR_MODE_COMBAT
		ev(pb.GameEvent_GAME_EVENT_TYPE_ACTOR_ENTER_SEAT)
	case "hover":
		// Then a hover bike, which this demo has report itself like a ship does.
		m.opMode = pb.ActorOperatorMode_ACTOR_OPERATOR_MODE_FLIGHT
	}
}

func f32(v float64) float32 { return float32(v) }
func pf32(v float64) *float32 {
	x := float32(v)
	return &x
}
func clamp01(v float64) float64 { return math.Max(0, math.Min(1, v)) }
func lerp(a, b, t float64) float64 {
	return a + (b-a)*clamp01(t)
}
func avail(active bool) *pb.Availability   { return &pb.Availability{Enabled: true, Active: active} }
func loc(id, name string) *pb.LocationName { return &pb.LocationName{Id: id, DisplayName: name} }

// frame builds the next telemetry frame.
func (m *mockGame) frame(now time.Time) *pb.TelemetryStreamResponse {
	m.mu.Lock()
	defer m.mu.Unlock()

	total := 0.0
	for _, p := range mockPhases {
		total += p.secs
	}
	el := math.Mod(now.Sub(m.start).Seconds(), total)
	phase, pt, plen := 0, 0.0, 1.0
	for i, p := range mockPhases {
		if el < p.secs {
			phase, pt, plen = i, el, p.secs
			break
		}
		el -= p.secs
	}
	if phase != m.phase {
		m.phase = phase
		m.enter(phase)
	}
	name := mockPhases[phase].name
	k := pt / plen // progress through the phase, 0..1
	wob := math.Sin(now.Sub(m.start).Seconds() * 1.7)

	m.seq++
	f := &pb.TelemetryStreamResponse{
		Header: &pb.FrameHeader{Sequence: m.seq, GameTimeUnixMs: now.UnixMilli()},
		Game: &pb.GameFrame{State: pb.GameState_GAME_STATE_IN_GAME, GameMode: "SC_Default", Debug: &pb.GameDebugInfo{
			Fps: f32(61 + 6*wob), FrameTimeMs: f32(16.4 - 1.5*wob), MainThreadMs: f32(9.1 + wob), RenderThreadMs: f32(6.2 + 0.5*wob),
			GpuMs: pf32(11.3 - wob), Vram: &pb.VideoMemory{UsedMb: 9450, BudgetMb: 12288},
			Network:            &pb.NetworkStats{PingMs: f32(47 + 9*wob), PacketLossPercent: 0, BitsPerSecondIn: 182000, BitsPerSecondOut: 54000},
			Server:             &pb.ServerPerformance{Fps: f32(27 + 3*wob), MinFrameTimeMs: 21, MaxFrameTimeMs: f32(58 + 10*wob), HitchCount: 2},
			UniverseTimeUnixMs: now.UnixMilli() + 930*365*24*3600*1000, ShardId: strPtr("demo_use1b_040"), ShardName: strPtr("Demo shard"),
		}},
	}
	if len(m.events) > 0 {
		f.Events = &pb.EventsFrame{}
		for _, t := range m.events {
			f.Events.Events = append(f.Events.Events, &pb.GameEvent{Type: t})
		}
		m.events = nil
	}

	// Where the player is.
	hier := []*pb.LocationName{loc("stanton", "Stanton"), loc("stanton4", "microTech"), loc("porttressler", "Port Tressler")}
	armistice, juris := true, loc("uee", "UEE")
	switch name {
	case "spool":
		hier = hier[:2]
		armistice = false
	case "quantum":
		hier = hier[:1]
		armistice = false
	case "arrive", "mining", "combat":
		hier = []*pb.LocationName{loc("stanton", "Stanton"), loc("stanton4", "microTech"), loc("calliope", "Calliope")}
		armistice = false
	case "land", "foot", "rover", "hover":
		hier = []*pb.LocationName{loc("stanton", "Stanton"), loc("stanton4", "microTech"), loc("calliope", "Calliope"), loc("smca6", "Shubin Mining Facility SMCa-6")}
		armistice = name == "foot" || (name == "land" && k > 0.6)
	}

	// The player.
	health, oxygen, bodyTemp, heart := 100.0, 1.0, 36.9, 72.0
	extTemp, rad, breathable, gravity, pressure := 21.0, 0.01, true, 1.0, 1.0
	switch name {
	case "combat":
		heart = 118 + 8*wob
	case "foot":
		extTemp, breathable, gravity, pressure = -47, false, 0.2, 0.0
		oxygen = lerp(1, 0.78, k)
		bodyTemp = lerp(36.9, 36.1, k)
		heart = 88
		rad = 0.12
	}
	locomotion, role, seat := pb.ActorLocomotionState_ACTOR_LOCOMOTION_STATE_ON_FOOT, pb.ActorCrewRole_ACTOR_CREW_ROLE_UNSPECIFIED, ""
	if m.seated {
		locomotion, role, seat = pb.ActorLocomotionState_ACTOR_LOCOMOTION_STATE_SEATED, pb.ActorCrewRole_ACTOR_CREW_ROLE_PILOT, "Pilot seat"
	}
	if name == "rover" {
		seat = "GRIN_MXC_SCItem_SeatDashboard_Pilot_1014986035869"
	}
	state := &pb.ActorState{
		Locomotion: locomotion, CrewRole: role, SeatName: seat, UecBalance: m.uec, CrimeStat: 0, PlayerName: "DemoPilot",
		Location: &pb.ActorLocation{Hierarchy: hier, Jurisdiction: juris, ArmisticeZone: armistice},
	}
	if m.seated {
		op := m.opMode
		state.OperatorMode = &op
	}
	if name != "foot" {
		tc := &pb.ActorContract{Revision: m.contractRev*10 + m.objDone}
		if tc.Revision != m.sentRev {
			m.sentRev = tc.Revision
			objectives := []string{"Fly to Calliope", "Clear the claim jumpers from the mining site", "Land at SMCa-6 and report in"}
			ends := now.Add(40 * time.Minute).UnixMilli()
			tc.Details = &pb.ContractDetails{
				ContractId: "demo-contract-1", Title: "Claim Jumpers at Calliope", GiverName: "Shubin Interstellar",
				CurrentObjective: &pb.ContractObjective{Text: objectives[int(m.objDone)%3]}, ObjectivesCompleted: m.objDone, ObjectivesTotal: 3, EndsAtUnixMs: &ends,
			}
		}
		state.TrackedContract = tc
	}
	f.Actor = &pb.ActorFrame{
		Vitals: &pb.ActorVitals{
			Health: &pb.Gauge{Current: f32(health), Max: 100}, Oxygen: &pb.Gauge{Current: f32(oxygen), Max: 1},
			Hunger: &pb.Gauge{Current: 82, Max: 100}, Thirst: &pb.Gauge{Current: 67, Max: 100},
			BodyTemperature: &pb.Gauge{Current: f32(bodyTemp), Max: 45}, HeartRate: f32(heart), Gravity: f32(gravity), Pressure: f32(pressure),
		},
		State:       state,
		Environment: &pb.ActorEnvironment{ExternalTemperature: f32(extTemp), AmbientRadiationRate: f32(rad), BreathableAtmosphere: breathable},
	}
	if !m.seated {
		return f
	}

	if name == "rover" {
		f.Weapons = &pb.WeaponsFrame{
			Settings: &pb.WeaponsSettings{},
			Weapons: []*pb.WeaponState{
				{Name: "KLWE_LaserRepeater_S2_1014986035838", IsPowered: true, ReadyToFire: true, ContainedInPreset: true},
				{Name: "KLWE_LaserRepeater_S2_1014986035840", IsPowered: true, ReadyToFire: true, ContainedInPreset: true},
			},
			Countermeasures: []*pb.Countermeasures{{Type: pb.Countermeasures_COUNTERMEASURE_TYPE_DECOY}, {Type: pb.Countermeasures_COUNTERMEASURE_TYPE_NOISE}},
		}
		return f
	}
	if name == "hover" {
		f.Vehicle = &pb.VehicleFrame{State: m.rover(k, wob)}
		return f
	}

	// The ship.
	speed, alt, ralt, vsi, heading, h2, qf, gNow := 0.0, 412000.0, 0.0, 0.0, 214.0, 0.93, 0.88, 1.0
	shields := []float64{1, 1, 1, 1}
	hull := 1.0
	boostOn, boostRes := false, 1.0
	qt := &pb.VehicleQuantumTravel{State: pb.QuantumTravelState_QUANTUM_TRAVEL_STATE_OFF}
	ann := map[string]pb.VehicleAnnunciator_AnnunciatorState{}
	nominal, off := pb.VehicleAnnunciator_ANNUNCIATOR_STATE_NOMINAL, pb.VehicleAnnunciator_ANNUNCIATOR_STATE_OFF
	decoy, noise := uint32(24), uint32(12)
	dest := loc("calliope", "Calliope")
	const jump = 5.21e10
	switch name {
	case "takeoff":
		speed, ralt, vsi, gNow = lerp(0, 210, k), lerp(0, 3400, k), lerp(2, 60, k), 1.8
		heading = lerp(214, 96, k)
	case "spool":
		speed, ralt = 220, 3400
		heading = 96
		qt = &pb.VehicleQuantumTravel{State: pb.QuantumTravelState_QUANTUM_TRAVEL_STATE_ALIGNING, SpoolRatio: f32(clamp01(k * 2)), CalibrationRatio: f32(clamp01(k*1.6 - 0.4)), Destination: dest}
		if k < 0.2 {
			qt.State = pb.QuantumTravelState_QUANTUM_TRAVEL_STATE_IDLE
		}
	case "quantum":
		speed = 283e6 * math.Min(1, math.Sin(k*math.Pi)*3)
		left := jump * (1 - k)
		eta := float32((1 - k) * plen)
		qt = &pb.VehicleQuantumTravel{State: pb.QuantumTravelState_QUANTUM_TRAVEL_STATE_TRAVELING, SpoolRatio: 1, CalibrationRatio: 1, Destination: dest, EtaSeconds: &eta, RemainingDistanceM: &left}
		qf = lerp(0.88, 0.71, k)
		heading = 96
	case "arrive":
		speed = lerp(900, 120, k)
		qf = 0.71
		qt = &pb.VehicleQuantumTravel{State: pb.QuantumTravelState_QUANTUM_TRAVEL_STATE_COOLDOWN, SpoolRatio: f32(1 - k)}
		ralt, heading = 9800, 31
	case "mining":
		speed, ralt, qf, h2 = 6+3*wob, lerp(900, 140, k), 0.71, 0.9
		heading = 31 + 20*k
	case "combat":
		speed, ralt, qf, h2 = 265+40*wob, 4200+600*wob, 0.71, lerp(0.9, 0.78, k)
		heading = math.Mod(31+400*k, 360)
		gNow = 4.6 + 2.2*wob
		hit := clamp01(math.Sin(k*math.Pi) * 1.4)
		shields = []float64{1 - 0.92*hit, 1 - 0.3*hit, 1 - 0.55*hit, 1 - 0.1*hit}
		hull = lerp(1, 0.63, clamp01(k*1.6-0.3))
		boostOn, boostRes = wob > 0.2, 0.35+0.3*(1+wob)/2
		ann["hit"] = pb.VehicleAnnunciator_ANNUNCIATOR_STATE_MINOR_FLASHING
		ann["shld"] = pb.VehicleAnnunciator_ANNUNCIATOR_STATE_MINOR_ON
		if k > 0.35 && k < 0.6 {
			ann["misl"] = pb.VehicleAnnunciator_ANNUNCIATOR_STATE_MAJOR_FLASHING
			ann["shld"] = pb.VehicleAnnunciator_ANNUNCIATOR_STATE_MAJOR_FLASHING
		}
		decoy, noise = uint32(lerp(24, 15, k)), uint32(lerp(12, 8, k))
	case "land":
		speed, ralt, vsi = lerp(180, 0, k*1.3), lerp(1600, 0, k*1.2), -lerp(40, 0, k)
		qf, h2, hull = 0.71, 0.78, 0.63
		shields = []float64{lerp(0.2, 1, k), lerp(0.7, 1, k), lerp(0.5, 1, k), lerp(0.9, 1, k)}
		heading = 172
		m.landed = k > 0.85
		decoy, noise = 15, 8
		if ralt < 300 && !m.landed {
			ann["prox"] = pb.VehicleAnnunciator_ANNUNCIATOR_STATE_MINOR_ON
		}
	case "board":
		ralt = 0
	}
	a := func(key string, powered bool) pb.VehicleAnnunciator_AnnunciatorState {
		if s, ok := ann[key]; ok {
			return s
		}
		if !powered {
			return off
		}
		return nominal
	}
	gear := pb.VehicleComponentDeploymentState_VEHICLE_COMPONENT_DEPLOYMENT_STATE_RETRACTED
	if m.gearDown {
		gear = pb.VehicleComponentDeploymentState_VEHICLE_COMPONENT_DEPLOYMENT_STATE_DEPLOYED
	}
	vtol := pb.VehicleComponentDeploymentState_VEHICLE_COMPONENT_DEPLOYMENT_STATE_RETRACTED
	if m.vtol {
		vtol = pb.VehicleComponentDeploymentState_VEHICLE_COMPONENT_DEPLOYMENT_STATE_DEPLOYED
	}
	doors := &pb.VehicleDoorState{OpenState: pb.VehicleDoorState_DOOR_OPEN_STATE_CLOSED, LockState: pb.VehicleDoorState_DOOR_LOCK_STATE_UNLOCKED}
	if m.doorsOpen {
		doors.OpenState = pb.VehicleDoorState_DOOR_OPEN_STATE_OPENED
	}
	if m.doorsLocked {
		doors.LockState = pb.VehicleDoorState_DOOR_LOCK_STATE_LOCKED
	}
	mode := pb.VehicleMasterMode_VEHICLE_MASTER_MODE_SCM
	if m.nav {
		mode = pb.VehicleMasterMode_VEHICLE_MASTER_MODE_NAVIGATION
	}
	level := 0.0
	faces := make([]float32, 4)
	for i, s := range shields {
		if !m.pShields {
			s = 0
		}
		faces[i] = f32(s)
		level += s / 4
	}
	altitude := float32(alt + ralt)
	f.Vehicle = &pb.VehicleFrame{State: &pb.VehicleState{
		Name: "Prospector", ClassName: "MISC_Prospector", Manufacturer: "Musashi Industrial & Starflight Concern", Type: pb.VehicleType_VEHICLE_TYPE_SPACESHIP,
		LightsEnabled: m.lights, Doors: doors, Health: pf32(hull),
		Annunciators: &pb.VehicleAnnunciator{
			Pwr: a("pwr", m.power), Wpn: a("wpn", m.pWeapons), Thr: a("thr", m.pThrusters), Shld: a("shld", m.pShields), Cool: a("cool", m.power),
			Qdrv: a("qdrv", m.power), Radr: a("radr", m.power), Prox: a("prox", m.power), Hit: a("hit", m.power), Misl: a("misl", m.power),
		},
		Flight: &pb.VehicleFlight{
			State: &pb.VehicleFlightState{IsLanded: m.landed, Gear: &gear, Vtol: &vtol},
			Settings: &pb.VehicleFlightSettings{
				IfcsCoupled: avail(m.coupled), IfcsEsp: avail(m.esp), IfcsGravityCompensation: avail(m.gravComp), IfcsGSafe: avail(m.gsafe),
				IfcsCruiseMode: avail(m.cruise), IfcsSpeedLimiter: avail(m.limiter), IfcsProximityAssist: avail(m.prox),
				IfcsProximityAssistLanding: avail(m.prox), IfcsStability: avail(m.stability), IfcsCore: avail(m.core),
				IfcsWindCompensation: &pb.Availability{Enabled: false}, IfcsCommandBehaviour: avail(m.command),
				AdvancedHudEnabledScm: m.advHud, AdvancedHudEnabledNav: m.advHud, FlightLightAmplification: m.lightAmp, CoursePrediction: true,
			},
			Instruments: &pb.VehicleFlightInstruments{
				Speed: f32(speed), HydrogenFuel: f32(h2), QuantumFuel: pf32(qf), GMeter: &pb.Gauge{Current: f32(gNow), Max: 7.4},
				Boost:    &pb.VehicleThrusterBoost{Engaged: boostOn, Output: f32(boolTo(boostOn, 1, 0)), Reserves: f32(boostRes), Critical: boostRes < 0.2},
				Altitude: &altitude, RadarAltitude: f32(ralt), VerticalSpeedIndicator: f32(vsi), AtmosphericDensity: f32(boolTo(ralt < 5000 && name != "quantum", 0.4, 0)), Heading: f32(heading),
			},
		},
		Power: &pb.VehiclePowerState{Powerplants: m.power, Engines: m.pThrusters, Weapons: m.pWeapons, Coolers: m.power, LifeSupport: m.power,
			GravityGenerators: m.power, Sensors: m.power, ShieldGenerators: m.pShields, ShieldEmitters: m.pShields},
		Shields:       &pb.VehicleShields{Level: f32(level), Faces: faces},
		MasterMode:    &pb.VehicleMasterModeState{Mode: mode, Spooled: m.nav && name != "arrive"},
		QuantumTravel: qt,
	}}
	ready := m.pWeapons && !m.nav
	f.Weapons = &pb.WeaponsFrame{
		Settings: &pb.WeaponsSettings{StaggeredFire: false, GimbalsLocked: false, UseLagPips: false, PrecisionLines: true}, PresetIndex: 0, PresetName: "Guns",
		Weapons: []*pb.WeaponState{
			{Name: "CF-117 Bulldog Repeater", IsPowered: m.pWeapons, ReadyToFire: ready, ContainedInPreset: true},
			{Name: "CF-117 Bulldog Repeater", IsPowered: m.pWeapons, ReadyToFire: ready, ContainedInPreset: true},
		},
		Countermeasures: []*pb.Countermeasures{
			{Type: pb.Countermeasures_COUNTERMEASURE_TYPE_DECOY, Amount: decoy},
			{Type: pb.Countermeasures_COUNTERMEASURE_TYPE_NOISE, Amount: noise},
		},
	}
	return f
}

func strPtr(s string) *string { return &s }
func boolTo(b bool, yes, no float64) float64 {
	if b {
		return yes
	}
	return no
}

func (m *mockGame) TelemetryStream(_ *pb.TelemetryStreamRequest, stream grpc.ServerStreamingServer[pb.TelemetryStreamResponse]) error {
	if err := m.check(stream.Context()); err != nil {
		return err
	}
	tick := time.NewTicker(50 * time.Millisecond)
	defer tick.Stop()
	for {
		select {
		case <-stream.Context().Done():
			return nil
		case now := <-tick.C:
			m.mu.Lock()
			silent := m.silent
			m.mu.Unlock()
			if silent {
				continue
			}
			if err := stream.Send(m.frame(now)); err != nil {
				return err
			}
		}
	}
}

// rover is the hover bike of the demo's last scene. It has
// no gear, master mode, quantum drive or shields, so those are left out the
// way the game leaves out what a vehicle does not have.
func (m *mockGame) rover(k, wob float64) *pb.VehicleState {
	speed := 0.0
	if m.power && m.pThrusters {
		speed = math.Max(0, math.Sin(k*math.Pi)*17+1.5*wob)
	}
	onOff := func(on bool) pb.VehicleAnnunciator_AnnunciatorState {
		if on {
			return pb.VehicleAnnunciator_ANNUNCIATOR_STATE_NOMINAL
		}
		return pb.VehicleAnnunciator_ANNUNCIATOR_STATE_OFF
	}
	doors := &pb.VehicleDoorState{OpenState: pb.VehicleDoorState_DOOR_OPEN_STATE_CLOSED, LockState: pb.VehicleDoorState_DOOR_LOCK_STATE_UNLOCKED}
	if m.doorsOpen {
		doors.OpenState = pb.VehicleDoorState_DOOR_OPEN_STATE_OPENED
	}
	if m.doorsLocked {
		doors.LockState = pb.VehicleDoorState_DOOR_LOCK_STATE_LOCKED
	}
	altitude := float32(1284 + 6*math.Sin(k*9))
	return &pb.VehicleState{
		Name: "Dragonfly Black", ClassName: "DRAK_Dragonfly_Black", Manufacturer: "Drake Interplanetary", Type: pb.VehicleType_VEHICLE_TYPE_GRAVLEV,
		LightsEnabled: m.lights, Doors: doors, Health: pf32(0.94),
		Annunciators: &pb.VehicleAnnunciator{Pwr: onOff(m.power), Wpn: onOff(m.pWeapons), Thr: onOff(m.pThrusters), Cool: onOff(m.power), Radr: onOff(m.power)},
		Flight: &pb.VehicleFlight{Instruments: &pb.VehicleFlightInstruments{
			Speed: f32(speed), Altitude: &altitude, AtmosphericDensity: 0.02, Heading: f32(math.Mod(140+90*k, 360)),
		}},
		Power: &pb.VehiclePowerState{Powerplants: m.power, Engines: m.pThrusters, Weapons: m.pWeapons, Coolers: m.power, Sensors: m.power},
	}
}
