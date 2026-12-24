// What the game lets a companion trigger, with friendly names, the live state
// each button can mirror, and the button pads the app starts with.
import { api, en } from './core.js';

export const GROUPS = {
  spaceship_movement: 'Flight', spaceship_power: 'Power', spaceship_quantum: 'Quantum', spaceship_general: 'Ship',
  seat_general: 'Seat, doors and modes', lights_controller: 'Lights', spaceship_docking: 'Docking', spaceship_radar: 'Radar',
  spaceship_scanning: 'Scanning', spaceship_mining: 'Mining', spaceship_salvage: 'Salvage', spaceship_weapons: 'Weapon settings',
  spaceship_target_hailing: 'Hailing', player: 'On foot', player_choice: 'On foot', player_emotes: 'Emotes',
  player_input_optical_tracking: 'Face and head tracking',
};

const NAMES = {
  v_lights: 'Lights', mobiglas: 'mobiGlas', toggleEquipHelmet: 'Helmet', toggle_flashlight: 'Flashlight', v_starmap: 'Star map',
  visor_wipe: 'Wipe visor', pc_pit_inventory: 'Inventory', v_flightready: 'Flight ready', v_self_destruct: 'Self-destruct',
  v_eject: 'Eject', v_emergency_exit: 'Emergency exit', v_toggle_landing_system: 'Landing gear', v_deploy_landing_system: 'Gear down',
  v_retract_landing_system: 'Gear up', v_atc_request: 'Call ATC', v_atc_loading_area_request: 'Loading area', v_toggle_docking_request: 'Docking request',
  v_toggle_qdrive_engagement: 'Quantum drive', v_master_mode_cycle: 'Master mode', v_master_mode_set_nav: 'NAV mode', v_master_mode_set_scm: 'SCM mode',
  v_power_toggle: 'Power', v_power_set_on: 'Power on', v_power_set_off: 'Power off', v_power_toggle_shields: 'Shields', v_power_set_shields_on: 'Shields on',
  v_power_set_shields_off: 'Shields off', v_power_toggle_thrusters: 'Thrusters', v_power_set_thrusters_on: 'Thrusters on', v_power_set_thrusters_off: 'Thrusters off',
  v_power_toggle_weapons: 'Weapons', v_power_set_weapons_on: 'Weapons on', v_power_set_weapons_off: 'Weapons off',
  v_ifcs_vector_decoupling_toggle: 'Decoupled', v_ifcs_vector_decoupling_on: 'Decouple', v_ifcs_vector_decoupling_off: 'Couple',
  v_ifcs_toggle_esp: 'ESP', v_ifcs_toggle_gforce_safety: 'G-safe', v_ifcs_gsafe_on: 'G-safe on', v_ifcs_gsafe_off: 'G-safe off',
  v_ifcs_speed_limiter_toggle: 'Speed limiter', v_ifcs_speed_limiter_up: 'Limiter +', v_ifcs_speed_limiter_down: 'Limiter −',
  v_ifcs_proximity_assist_toggle: 'Proximity assist', v_ifcs_gravity_compensation_toggle: 'Gravity comp', v_ifcs_stability_toggle: 'Stability',
  v_ifcs_core_toggle: 'IFCS core', v_ifcs_wind_compensation_toggle: 'Wind comp', v_ifcs_command_toggle: 'Command level',
  v_ifcs_reset_gmeter_max: 'Reset max G', v_ifcs_throttle_swap_mode: 'Throttle mode', v_ifcs_throttle_set_sticky: 'Sticky throttle',
  v_ifcs_throttle_set_normal: 'Normal throttle', v_flight_advanced_hud_toggle: 'Advanced HUD', v_vtol_toggle: 'VTOL',
  v_transform_cycle: 'Transform', v_transform_deploy: 'Deploy config', v_transform_retract: 'Retract config',
  v_toggle_all_doors: 'Doors', v_open_all_doors: 'Open doors', v_close_all_doors: 'Close doors', v_toggle_all_doorlocks: 'Door locks',
  v_lock_all_doors: 'Lock doors', v_unlock_all_doors: 'Unlock doors', v_toggle_all_portlocks: 'Port locks', v_lock_all_ports: 'Lock ports',
  v_unlock_all_ports: 'Unlock ports', v_light_amplification_toggle: 'Night vision', v_operator_mode_cycle_forward: 'Next mode',
  v_operator_mode_cycle_back: 'Previous mode', v_set_flight_mode: 'Flight mode', v_set_guns_mode: 'Guns mode', v_set_mining_mode: 'Mining mode',
  v_set_quantum_mode: 'Quantum mode', v_set_refuel_mode: 'Refuel mode', v_set_salvage_mode: 'Salvage mode', v_set_scan_mode: 'Scan mode',
  v_enter_remote_turret_1: 'Remote turret 1', v_enter_remote_turret_2: 'Remote turret 2', v_enter_remote_turret_3: 'Remote turret 3',
  v_invoke_ping: 'Ping', v_scanning_trigger_scan: 'Scan', v_inc_scan_focus_level: 'Scan focus +', v_dec_scan_focus_level: 'Scan focus −',
  v_target_hail: 'Hail target', v_toggle_mining_laser_type: 'Laser type', v_mining_use_consumable1: 'Module 1', v_mining_use_consumable2: 'Module 2',
  v_mining_use_consumable3: 'Module 3', v_mining_use_permanent_modifier: 'Use modifier', v_jettison_volatile_cargo: 'Jettison cargo',
  foip_cyclechannel: 'Cycle voice channel', foip_pushtotalk: 'Push to talk', foip_pushtotalk_proximity: 'Talk (nearby)',
  foip_viewownplayer: 'View own face', headtrack_enabled: 'Head tracking', headtrack_recenter_device: 'Recenter tracking',
  hmd_recenter: 'Recenter headset', hmd_theater_mode_toggle: 'Theatre mode', hmd_toggle: 'VR headset',
};
const WORDS = {
  ifcs: 'IFCS', hud: 'HUD', vtol: 'VTOL', esp: 'ESP', atc: 'ATC', ui: 'UI', pip: 'PIP', pips: 'pips', qdrive: 'quantum drive',
  gforce: 'G-force', gsafe: 'G-safe', gmeter: 'G meter', foip: 'FOIP', hmd: 'headset', inc: 'more', dec: 'less',
};

export function labelFor(name) {
  if (NAMES[name]) return NAMES[name];
  if (name.startsWith('emote_')) {
    const e = name.slice(6);
    return e.charAt(0).toUpperCase() + e.slice(1);
  }
  let parts = name.replace(/^v_/, '').split('_').filter((p) => p !== 'toggle');
  let tail = '';
  const last = parts[parts.length - 1];
  if (last === 'on' || last === 'off') { tail = ' ' + last; parts = parts.slice(0, -1); }
  const text = parts.map((p) => WORDS[p] || p).join(' ') + tail;
  return text.charAt(0).toUpperCase() + text.slice(1);
}
export function groupFor(category) { return GROUPS[category] || category.replace(/_/g, ' '); }

// ---- live state behind buttons ---------------------------------------------
const veh = (f) => f && f.vehicle && f.vehicle.state;
const settings = (f) => { const v = veh(f); return v && v.flight && v.flight.settings; };
const power = (f) => { const v = veh(f); return v && v.power; };
const avail = (a) => (a && a.enabled ? !!a.active : null);
const deployed = (s) => (s ? /DEPLOYED$|DEPLOYING$/.test(s) : null);
const flag = (v) => (v === undefined || v === null ? null : !!v);
const opMode = (f) => en(f && f.actor && f.actor.state && f.actor.state.operatorMode, 'ACTOR_OPERATOR_MODE_');
const isOp = (m) => (f) => (veh(f) ? opMode(f) === m : null);

// Each entry returns true / false, or null when the game does not report it.
const MIRRORS = {
  v_lights: (f) => flag(veh(f) && veh(f).lightsEnabled),
  v_toggle_landing_system: (f) => deployed(veh(f) && veh(f).flight && veh(f).flight.state && veh(f).flight.state.gear),
  v_vtol_toggle: (f) => deployed(veh(f) && veh(f).flight && veh(f).flight.state && veh(f).flight.state.vtol),
  v_transform_cycle: (f) => deployed(veh(f) && veh(f).flight && veh(f).flight.state && veh(f).flight.state.transformation),
  v_power_toggle: (f) => flag(power(f) && power(f).powerplants),
  v_power_toggle_shields: (f) => flag(power(f) && power(f).shieldGenerators),
  v_power_toggle_thrusters: (f) => flag(power(f) && power(f).engines),
  v_power_toggle_weapons: (f) => flag(power(f) && power(f).weapons),
  v_master_mode_cycle: (f) => { const m = veh(f) && veh(f).masterMode; return m ? /NAVIGATION$/.test(m.mode) : null; },
  v_ifcs_vector_decoupling_toggle: (f) => { const c = avail(settings(f) && settings(f).ifcsCoupled); return c === null ? null : !c; },
  v_ifcs_toggle_esp: (f) => avail(settings(f) && settings(f).ifcsEsp),
  v_ifcs_toggle_gforce_safety: (f) => avail(settings(f) && settings(f).ifcsGSafe),
  v_ifcs_speed_limiter_toggle: (f) => avail(settings(f) && settings(f).ifcsSpeedLimiter),
  v_ifcs_proximity_assist_toggle: (f) => avail(settings(f) && settings(f).ifcsProximityAssist),
  v_ifcs_gravity_compensation_toggle: (f) => avail(settings(f) && settings(f).ifcsGravityCompensation),
  v_ifcs_stability_toggle: (f) => avail(settings(f) && settings(f).ifcsStability),
  v_ifcs_core_toggle: (f) => avail(settings(f) && settings(f).ifcsCore),
  v_ifcs_wind_compensation_toggle: (f) => avail(settings(f) && settings(f).ifcsWindCompensation),
  v_ifcs_command_toggle: (f) => avail(settings(f) && settings(f).ifcsCommandBehaviour),
  v_flight_advanced_hud_toggle: (f) => {
    const s = settings(f), m = veh(f) && veh(f).masterMode;
    if (!s) return null;
    return m && /NAVIGATION$/.test(m.mode) ? !!s.advancedHudEnabledNav : !!s.advancedHudEnabledScm;
  },
  v_light_amplification_toggle: (f) => {
    if (f && f.turret) return !!f.turret.lightAmplification;
    return flag(settings(f) && settings(f).flightLightAmplification);
  },
  v_toggle_all_doors: (f) => { const d = veh(f) && veh(f).doors; return d ? /OPENED$/.test(d.openState) : null; },
  v_toggle_all_doorlocks: (f) => { const d = veh(f) && veh(f).doors; return d ? /_LOCKED$/.test(d.lockState) : null; },
  v_toggle_qdrive_engagement: (f) => { const q = veh(f) && veh(f).quantumTravel; return q ? /ALIGNING$|TRAVELING$/.test(q.state) : null; },
  v_set_flight_mode: isOp('FLIGHT'), v_set_guns_mode: isOp('COMBAT'), v_set_mining_mode: isOp('MINING'), v_set_scan_mode: isOp('SCANNING'),
  v_set_quantum_mode: isOp('QUANTUM_NAVIGATION'), v_set_salvage_mode: isOp('SALVAGE'), v_set_refuel_mode: isOp('REFUEL'),
};
const WORDS_ON = {
  v_toggle_landing_system: ['DOWN', 'UP'], v_master_mode_cycle: ['NAV', 'SCM'], v_toggle_all_doors: ['OPEN', 'CLOSED'],
  v_toggle_all_doorlocks: ['LOCKED', 'UNLOCKED'], v_ifcs_vector_decoupling_toggle: ['DECOUPLED', 'COUPLED'],
  v_vtol_toggle: ['DEPLOYED', 'STOWED'], v_toggle_qdrive_engagement: ['ENGAGED', 'IDLE'],
};
// mirror(name, frame) -> { on: true|false, word } or null when there is nothing to show.
export function mirror(name, frame) {
  const fn = MIRRORS[name];
  if (!fn) return null;
  const v = fn(frame);
  if (v === null || v === undefined) return null;
  const w = WORDS_ON[name] || (name.startsWith('v_set_') ? ['ACTIVE', ''] : ['ON', 'OFF']);
  return { on: v, word: v ? w[0] : w[1] };
}

// ---- catalogue --------------------------------------------------------------
let cat = null;
export async function loadCatalogue(force = false) {
  if (cat && !force) return cat;
  const r = await api('/api/catalogue');
  const byName = new Map();
  for (const a of r.actions) byName.set(a.name, a);
  cat = { list: r.actions, byName, fromGame: r.fromGame, dangerous: new Set(r.dangerous) };
  return cat;
}
export function catalogue() { return cat; }

// ---- starting pads ----------------------------------------------------------
const B = (action, extra) => Object.assign({ type: 'action', action }, extra || {});
const K = (label, keys, extra) => Object.assign({ type: 'key', keys: keys.split('+'), label }, extra || {});

// Key buttons for what the game offers no action for: hand weapons.
// Each one presses a keyboard key on the PC, so it needs
// "Allow keyboard buttons" in Settings and the game window in front. The keys
// are the game's usual ones.
export const FOOT_KEY_PADS = [
  { name: 'Weapons', buttons: [K('Sidearm', '1'), K('Primary', '2'), K('Secondary', '3'), K('Multi-tool', '4'), K('Melee', '5'), K('Reload', 'R'),
    K('Holster', 'R', { holdMs: 1000 }), K('Fire mode', 'V'), K('Grenade', 'G'), K('Weapon light', 'U')] },
];
export function defaultPads(c) {
  const has = (n) => c.byName.has(n);
  const pick = (names) => names.filter((n) => typeof n === 'object' || has(n)).map((n) => (typeof n === 'object' ? n : B(n)));
  const inCat = (category, max = 16) => c.list.filter((a) => a.category === category).slice(0, max).map((a) => B(a.name));
  const flight = [
    { name: 'Flight', buttons: pick(['v_flightready', 'v_toggle_landing_system', 'v_lights', 'v_master_mode_cycle', 'v_toggle_qdrive_engagement', 'v_atc_request',
      'v_toggle_docking_request', 'v_toggle_all_doors', 'v_toggle_all_doorlocks', 'v_ifcs_vector_decoupling_toggle', 'v_vtol_toggle',
      B('v_invoke_ping', { holdMs: 1000 }), 'v_ifcs_speed_limiter_toggle', 'v_ifcs_speed_limiter_down', 'v_ifcs_speed_limiter_up', 'v_target_hail']) },
    { name: 'Power', buttons: pick(['v_power_toggle', 'v_power_toggle_shields', 'v_power_toggle_thrusters', 'v_power_toggle_weapons', 'v_flightready', 'v_lights']) },
    { name: 'IFCS', buttons: pick(['v_ifcs_toggle_esp', 'v_ifcs_toggle_gforce_safety', 'v_ifcs_proximity_assist_toggle', 'v_ifcs_gravity_compensation_toggle',
      'v_ifcs_stability_toggle', 'v_ifcs_core_toggle', 'v_ifcs_wind_compensation_toggle', 'v_ifcs_command_toggle', 'v_flight_advanced_hud_toggle',
      'v_light_amplification_toggle', 'v_ifcs_throttle_swap_mode', 'v_ifcs_reset_gmeter_max']) },
    { name: 'Modes', buttons: pick(['v_set_flight_mode', 'v_set_guns_mode', 'v_set_scan_mode', 'v_set_mining_mode', 'v_set_salvage_mode', 'v_set_quantum_mode',
      'v_set_refuel_mode', 'v_operator_mode_cycle_back', 'v_operator_mode_cycle_forward', 'v_enter_remote_turret_1', 'v_enter_remote_turret_2']) },
    { name: 'Mining', auto: ['MINING'], buttons: pick(['v_set_mining_mode', 'v_toggle_mining_laser_type', 'v_mining_use_consumable1', 'v_mining_use_consumable2',
      'v_mining_use_consumable3', 'v_mining_use_permanent_modifier', B('v_scanning_trigger_scan', { holdMs: 1000 }), B('v_invoke_ping', { holdMs: 1000 }), 'v_jettison_volatile_cargo']) },
    { name: 'Scan', auto: ['SCANNING'], buttons: pick(['v_set_scan_mode', B('v_scanning_trigger_scan', { holdMs: 1000 }), B('v_invoke_ping', { holdMs: 1000 }),
      'v_inc_scan_focus_level', 'v_dec_scan_focus_level', 'v_set_flight_mode']) },
    { name: 'Salvage', auto: ['SALVAGE'], buttons: [...pick(['v_set_salvage_mode']), ...inCat('spaceship_salvage', 15)] },
    { name: 'Weapons', auto: ['COMBAT'], buttons: [...pick(['v_set_guns_mode', 'v_power_toggle_weapons']), ...inCat('spaceship_weapons', 14)] },
    { name: 'Emergency', buttons: pick(['v_close_all_doors', 'v_lock_all_doors', 'v_power_set_off', 'v_emergency_exit', 'v_eject', 'v_self_destruct']) },
  ];
  const emotes = c.list.filter((a) => a.category === 'player_emotes').map((a) => a.name);
  const firstEmotes = ['emote_wave', 'emote_salute', 'emote_greet', 'emote_agree', 'emote_disagree', 'emote_cheer', 'emote_clap', 'emote_point', 'emote_come',
    'emote_wait', 'emote_dance', 'emote_sit', 'emote_laugh', 'emote_bow', 'emote_flex', 'emote_whistle'].filter(has);
  const foot = [
    { name: 'Suit', buttons: pick(['mobiglas', 'v_starmap', 'pc_pit_inventory', 'toggleEquipHelmet', 'toggle_flashlight', 'visor_wipe']) },
    { name: 'Emotes', buttons: firstEmotes.map((n) => B(n)) },
    { name: 'More emotes', buttons: emotes.filter((n) => !firstEmotes.includes(n)).map((n) => B(n)) },
    { name: 'Voice', buttons: [...pick([B('foip_pushtotalk', { holdMs: 3000 }), B('foip_pushtotalk_proximity', { holdMs: 3000 }), 'foip_cyclechannel',
      'headtrack_enabled', 'headtrack_recenter_device', 'hmd_recenter'])] },
    ...FOOT_KEY_PADS,
  ];
  // The Mining screen's own controls: what you reach for while scanning and
  // cracking, without going back to Flight.
  const mining = [
    { name: 'Scan', auto: ['SCANNING'], buttons: pick(['v_set_scan_mode', B('v_scanning_trigger_scan', { holdMs: 1000 }), B('v_invoke_ping', { holdMs: 1000 }),
      'v_inc_scan_focus_level', 'v_dec_scan_focus_level', 'v_set_mining_mode']) },
    { name: 'Mining', auto: ['MINING'], buttons: pick(['v_set_mining_mode', 'v_toggle_mining_laser_type', 'v_mining_use_consumable1', 'v_mining_use_consumable2',
      'v_mining_use_consumable3', 'v_mining_use_permanent_modifier', 'v_set_scan_mode', 'v_jettison_volatile_cargo']) },
    { name: 'Ship', buttons: pick(['v_set_flight_mode', 'v_flightready', 'v_toggle_landing_system', 'v_lights', 'v_power_toggle', 'v_ifcs_vector_decoupling_toggle']) },
  ];
  // The Ground screen: what a rover, buggy or tank driver reaches for. The game
  // has no driving actions of its own, so these are the seat, door, light and
  // power actions that also work in a ground vehicle.
  const ground = [
    { name: 'Drive', buttons: pick([B('v_flightready', { label: 'Start up' }), 'v_lights', 'v_toggle_all_doors', 'v_toggle_all_doorlocks', B('v_power_toggle', { label: 'Power' }),
      B('v_power_toggle_thrusters', { label: 'Engine' }), 'v_light_amplification_toggle', B('v_set_flight_mode', { label: 'Drive mode' }), B('v_invoke_ping', { holdMs: 1000 }),
      'mobiglas', 'v_starmap']) },
    { name: 'Mining', auto: ['MINING'], buttons: pick(['v_set_mining_mode', 'v_toggle_mining_laser_type', 'v_mining_use_consumable1', 'v_mining_use_consumable2',
      'v_mining_use_consumable3', 'v_set_scan_mode', B('v_scanning_trigger_scan', { holdMs: 1000 }), B('v_invoke_ping', { holdMs: 1000 }), 'v_jettison_volatile_cargo',
      B('v_set_flight_mode', { label: 'Drive mode' })]) },
    { name: 'Weapons', auto: ['COMBAT'], buttons: pick(['v_set_guns_mode', 'v_power_toggle_weapons', 'v_power_toggle_shields', 'v_weapon_gimbals_state_toggle',
      'v_enter_remote_turret_1', 'v_enter_remote_turret_2', 'v_enter_remote_turret_3', B('v_set_flight_mode', { label: 'Drive mode' })]) },
    { name: 'Emergency', buttons: pick(['v_close_all_doors', 'v_lock_all_doors', 'v_power_set_off', 'v_emergency_exit', 'v_self_destruct']) },
  ];
  let n = 0;
  const finish = (pads) => pads.filter((p) => p.buttons.length).map((p) => ({ id: 'p' + (++n), name: p.name, auto: p.auto || [], buttons: p.buttons.map((b) => ({ id: 'b' + (++n), ...b })) }));
  return { v: 1, flight: finish(flight), foot: finish(foot), mining: finish(mining), ground: finish(ground) };
}
