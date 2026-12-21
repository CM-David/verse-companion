// Warnings: a banner in the top bar and, if switched on, a spoken call-out.
// They only inform the player. They never trigger anything in the game.
import { prefs, on, en, num, setText } from './core.js';

export const ALERTS = [
  { id: 'missile', label: 'Missile warning' },
  { id: 'shields', label: 'A shield face is nearly down' },
  { id: 'hull', label: 'Hull at 50% and 25%' },
  { id: 'fuel', label: 'Hydrogen or quantum fuel under 20%' },
  { id: 'gear', label: 'Coming down with the landing gear up' },
  { id: 'health', label: 'Health low' },
  { id: 'oxygen', label: 'Oxygen low' },
  { id: 'temp', label: 'Body temperature out of range' },
  { id: 'rad', label: 'High radiation' },
  { id: 'quantum', label: 'Quantum drive calibrated and arrival' },
  { id: 'contract', label: 'Objective completed' },
  { id: 'crime', label: 'CrimeStat went up' },
];

const active = new Map();   // id -> { text, level, since, lastSaid }
const memo = {};            // remembered values for edge detection
let banner = null;

export function speak(text, force = false) {
  if (!force && !prefs.get('voice', false)) return;
  if (!('speechSynthesis' in window)) return;
  try {
    const u = new SpeechSynthesisUtterance(text);
    u.rate = 1.05;
    u.volume = prefs.get('voiceVolume', 1);
    u.lang = 'en-US';
    window.speechSynthesis.speak(u);
  } catch { /* speech not available */ }
}
const enabled = (id) => prefs.get('alert.' + id, true);

// hold keeps a banner up while cond is true and speaks on the way in (and
// again every `repeat` seconds if given).
function hold(id, cond, text, say, level = 'bad', repeat = 0) {
  const a = active.get(id);
  if (!cond || !enabled(id)) { if (a) active.delete(id); return; }
  const now = Date.now();
  if (!a) { active.set(id, { text, level, since: now, lastSaid: now }); speak(say); return; }
  a.text = text; a.level = level;
  if (repeat && now - a.lastSaid > repeat * 1000) { a.lastSaid = now; speak(say); }
}
// once speaks one time when cond becomes true.
function once(id, key, cond, say) {
  const was = !!memo[key];
  memo[key] = !!cond;
  if (cond && !was && enabled(id)) speak(say);
}

function check(f) {
  const v = f && f.vehicle && f.vehicle.state;
  const a = f && f.actor;
  if (!f) { active.clear(); draw(); return; }

  if (v) {
    const ann = v.annunciators || {};
    hold('missile', /MAJOR/.test(ann.misl || ''), 'Missile', 'Missile', 'bad', 4);
    const sh = v.shields, powered = !v.power || v.power.shieldGenerators;
    const low = sh && sh.faces && sh.faces.length ? Math.min(...sh.faces.map(num)) : sh ? num(sh.level) : 1;
    memo.shLow = powered && (memo.shLow ? low < 0.4 : low < 0.15);
    hold('shields', memo.shLow, 'Shields low', 'Shields low', 'warn');
    const hp = v.health === undefined || v.health === null ? 1 : num(v.health);
    once('hull', 'hull50', hp < 0.5, 'Hull fifty percent');
    hold('hull', hp < 0.25, 'Hull critical', 'Hull critical', 'bad', 20);
    const ins = (v.flight && v.flight.instruments) || {}, st = (v.flight && v.flight.state) || {};
    memo.h2 = memo.h2 ? num(ins.hydrogenFuel) < 0.3 : num(ins.hydrogenFuel) < 0.2 && num(ins.hydrogenFuel) > 0;
    once('fuel', 'h2said', memo.h2, 'Hydrogen fuel low');
    const qf = ins.quantumFuel === undefined || ins.quantumFuel === null ? 1 : num(ins.quantumFuel);
    memo.qf = memo.qf ? qf < 0.3 : qf < 0.2 && qf > 0;
    once('fuel', 'qfsaid', memo.qf, 'Quantum fuel low');
    hold('fuel', memo.h2 || memo.qf, memo.h2 ? 'Hydrogen low' : 'Quantum fuel low', '', 'warn');
    const ra = num(ins.radarAltitude);
    const gearUp = /RETRACTED$/.test(st.gear || '');
    hold('gear', !st.isLanded && gearUp && ra > 0 && ra < 120 && num(ins.verticalSpeedIndicator) < -1.5 && num(ins.speed) < 90, 'Gear up', 'Check landing gear', 'warn', 5);
    const qt = v.quantumTravel || {};
    const qs = en(qt.state, 'QUANTUM_TRAVEL_STATE_');
    once('quantum', 'calib', qs === 'ALIGNING' && num(qt.calibrationRatio) >= 1, 'Quantum calibrated');
    if (memo.qs === 'TRAVELING' && qs && qs !== 'TRAVELING' && enabled('quantum')) speak('Arrived');
    memo.qs = qs;
  } else {
    for (const id of ['missile', 'shields', 'hull', 'fuel', 'gear']) active.delete(id);
    memo.qs = '';
  }

  if (a) {
    const vit = a.vitals || {}, st = a.state || {}, env = a.environment || {};
    const r = (g) => (g && num(g.max) > 0 ? num(g.current) / num(g.max) : 1);
    once('health', 'hp50', r(vit.health) < 0.5, 'Health low');
    hold('health', r(vit.health) < 0.25, 'Health critical', 'Health critical', 'bad', 20);
    hold('oxygen', r(vit.oxygen) < 0.25, 'Oxygen low', 'Oxygen low', 'bad', 15);
    const bt = vit.bodyTemperature ? num(vit.bodyTemperature.current) : 37;
    hold('temp', bt > 0 && (bt < 35 || bt > 39), bt < 35 ? 'Too cold' : 'Too hot', bt < 35 ? 'Body temperature low' : 'Body temperature high', 'warn', 30);
    hold('rad', num(env.ambientRadiationRate) >= 0.7, 'Radiation', 'Radiation high', 'warn', 30);
    const d = st.trackedContract && st.trackedContract.details;
    if (d) {
      const key = d.contractId + ':' + num(d.objectivesCompleted);
      if (memo.objId === d.contractId && num(d.objectivesCompleted) > memo.objDone && enabled('contract')) speak('Objective complete');
      memo.objId = d.contractId; memo.objDone = num(d.objectivesCompleted); memo.objKey = key;
    }
    const cs = num(st.crimeStat);
    if (memo.crime !== undefined && cs > memo.crime && enabled('crime')) speak('Crime stat ' + cs);
    memo.crime = cs;
  } else {
    for (const id of ['health', 'oxygen', 'temp', 'rad']) active.delete(id);
  }
  draw();
}

function draw() {
  if (!banner) banner = document.getElementById('top-alert');
  let top = null;
  for (const a of active.values()) if (!top || (a.level === 'bad' && top.level !== 'bad')) top = a;
  banner.hidden = !top;
  if (top) { setText(banner, top.text); banner.className = 'top-alert ' + (top.level === 'warn' ? 'warn' : ''); }
}

export function initAlerts() { on('frame', check); }
