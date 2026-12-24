// Parts the Flight and Ground screens share: gliding numbers, the speed dial,
// the shield dial, small gauges, sliding selectors and sending an action.
import { h, svg, fmt, setText, setClass, num, clamp, api, toast } from './core.js';
import { catalogue } from './actions.js';

export const calm = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// Sends one of the game's actions, once, because the player tapped.
export async function act(name) {
  try { await api('/api/action', { body: { name, holdMs: 0, confirm: false } }); return true; } catch (e) { toast(e.message, 'bad'); return false; }
}
// Whether the game offers an action right now (unknown counts as yes).
export function offered(name) {
  const c = catalogue();
  return !c || !c.fromGame || c.byName.has(name);
}

// A number that glides to its new value. The game sends ten or twenty
// updates a second; gliding between them reads as one smooth movement.
export function glide(el, format) {
  let cur = null, target = null, raf = 0, last = 0, shown = null;
  const show = (s) => { if (s !== shown) { shown = s; el.textContent = s; } };
  const step = (t) => {
    raf = 0;
    const dt = Math.min(100, t - last);
    last = t;
    cur += (target - cur) * (1 - Math.exp(-dt / 90));
    if (Math.abs(target - cur) < Math.max(0.5, Math.abs(target) * 0.002)) cur = target;
    show(format(cur));
    if (cur !== target) raf = requestAnimationFrame(step);
  };
  return (v) => {
    if (v === null || v === undefined || isNaN(v)) { cur = target = null; show('–'); return; }
    if (cur === null || document.hidden || calm()) { cur = target = v; show(format(v)); return; }
    target = v;
    if (!raf) { last = performance.now(); raf = requestAnimationFrame(step); }
  };
}

// The big speed dial: an arc that sweeps round as you go faster.
export function speedDial(half = 400) {
  const R = 62, C = 2 * Math.PI * R, SWEEP = 0.72;
  const arc = (cls, len) => `<circle class="${cls}" cx="80" cy="80" r="${R}" fill="none" stroke-width="11" stroke-linecap="round" stroke-dasharray="${len.toFixed(1)} ${C.toFixed(1)}" transform="rotate(140.4 80 80)"/>`;
  const art = svg(`<svg class="dial-svg" viewBox="0 0 160 146" aria-hidden="true">${arc('dial-track', C * SWEEP)}${arc('dial-fill', 0)}</svg>`);
  const fill = art.querySelector('.dial-fill');
  const value = h('div', { class: 'dial-v', text: '–' });
  const unit = h('div', { class: 'dial-u' });
  const note = h('div', { class: 'dial-n' });
  const el = h('div', { class: 'dial', role: 'img', 'aria-label': 'Speed' }, art, h('div', { class: 'dial-mid' }, value, unit), note);
  const setValue = glide(value, (v) => (el._c ? fmt.num(v, 2) : fmt.int(v)));
  return {
    el,
    // speed in m/s; mode: '' | 'boost' | 'quantum'
    set(speed, text, unitText, mode, noteText) {
      // No vehicle has a top speed the game reports, so the arc eases toward full: half way at about 0.7 × half m/s.
      const r = mode === 'quantum' ? 1 : 1 - Math.exp(-Math.max(0, speed) / half);
      fill.style.strokeDasharray = `${(C * SWEEP * clamp(r, 0, 1)).toFixed(1)} ${C.toFixed(1)}`;
      fill.style.strokeOpacity = r < 0.004 ? '0' : '1'; // standing still: no stray dot at the start of the arc
      el._c = mode === 'quantum';
      setValue(text);
      setText(unit, unitText);
      setText(note, noteText || '');
      el.className = 'dial' + (mode ? ' ' + mode : '');
    },
  };
}

export function shieldDial() {
  // Four arcs around the hull figure: front on top, back below, left and right.
  const el = svg(`<svg class="shield-svg" viewBox="0 0 150 150" role="img" aria-label="Shields and hull">
    <circle cx="75" cy="75" r="60" fill="none" stroke="#182338" stroke-width="12"/>
    <path data-f="0" d="M36.4 29.0 A60 60 0 0 1 113.6 29.0" fill="none" stroke-width="12"/>
    <path data-f="3" d="M121.0 36.4 A60 60 0 0 1 121.0 113.6" fill="none" stroke-width="12"/>
    <path data-f="1" d="M113.6 121.0 A60 60 0 0 1 36.4 121.0" fill="none" stroke-width="12"/>
    <path data-f="2" d="M29.0 113.6 A60 60 0 0 1 29.0 36.4" fill="none" stroke-width="12"/>
    <path class="hull-fig" d="M75 38 L92 98 L75 88 L58 98 Z" fill="#22314b" stroke="#35506f" stroke-width="1.5"/>
    <text data-hull x="75" y="116" text-anchor="middle" font-size="12.5" font-weight="700" fill="#e6edf7"></text>
  </svg>`);
  const arcs = [...el.querySelectorAll('path[data-f]')].sort((a, b) => a.dataset.f - b.dataset.f);
  const hull = el.querySelector('[data-hull]');
  const fig = el.querySelector('.hull-fig');
  const before = [null, null, null, null];
  let hullBefore = null;
  const flash = (node) => { node.classList.remove('hit'); void node.getBoundingClientRect(); node.classList.add('hit'); };
  return {
    el,
    set(faces, level, health) {
      arcs.forEach((a, i) => {
        // The game lists faces front, back, left, right; ships with fewer faces share the overall level.
        const v = faces && faces.length === 4 ? faces[i] : faces && faces.length === 2 ? faces[i < 2 ? i : 0] : level;
        const r = clamp(num(v), 0, 1);
        a.setAttribute('stroke', r > 0.6 ? '#35d0c0' : r > 0.25 ? '#fbbf24' : '#f87171');
        a.setAttribute('opacity', (0.18 + 0.82 * r).toFixed(2));
        // A face that just lost strength took a hit: flash it.
        if (before[i] !== null && before[i] - r > 0.03) flash(a);
        before[i] = r;
      });
      hull.textContent = health === null || health === undefined ? '' : 'HULL ' + Math.round(health * 100) + '%';
      hull.setAttribute('fill', health !== null && health < 0.4 ? '#f87171' : health !== null && health < 0.7 ? '#fbbf24' : '#e6edf7');
      if (health !== null && health !== undefined) {
        if (hullBefore !== null && hullBefore - health > 0.01) flash(fig);
        hullBefore = health;
      }
    },
  };
}

export function gauge(label) {
  const v = h('div', { class: 'v', text: '–' });
  const el = h('div', { class: 'gauge' }, h('div', { class: 'label', text: label }), v);
  return { el, set(text, unit) { const s = text + '|' + (unit || ''); if (v._s !== s) { v._s = s; v.replaceChildren(text, unit ? h('small', { text: unit }) : ''); } } };
}

// A row of choices where the lit one slides to the choice you tap. It moves
// at once, pulses until the game confirms, and slides back if the game says no.
export function selector(label, options, onPick) {
  const thumb = h('i', { class: 'sel-thumb', hidden: true });
  const buttons = options.map((o, i) => h('button', { type: 'button', text: o.label, onclick: () => pick(i) }));
  const track = h('div', { class: 'sel-track' }, thumb, buttons);
  track.style.setProperty('--n', String(options.length));
  const el = h('div', { class: 'sel' }, h('span', { class: 'label', text: label }), track);
  let cur = -1, want = -1, wantUntil = 0, off = false;
  const paint = () => {
    const i = want >= 0 ? want : cur;
    thumb.hidden = i < 0;
    if (i >= 0) thumb.style.transform = `translateX(${i * 100}%)`;
    buttons.forEach((b, j) => { setClass(b, 'on', j === i); b.setAttribute('aria-pressed', String(j === i)); });
    setClass(track, 'pending', want >= 0 && want !== cur);
  };
  async function pick(i) {
    if (off || (i === cur && want < 0)) return;
    want = i;
    wantUntil = Date.now() + 2500;
    paint();
    if (!(await onPick(options[i].id))) {
      want = -1;
      paint();
      track.classList.add('refused');
      setTimeout(() => track.classList.remove('refused'), 500);
    }
  }
  return {
    el,
    set(id) {
      cur = options.findIndex((o) => o.id === id);
      if (want >= 0 && (cur === want || Date.now() > wantUntil)) want = -1;
      paint();
    },
    enable(on) { off = !on; setClass(el, 'na', !on); },
  };
}

// ---- seats ------------------------------------------------------------------
// For a ground vehicle the game sends no vehicle at all, only the player's
// seat, named after the vehicle's internal class:
//   GRIN_MXC_SCItem_SeatDashboard_Pilot_1014986035869   (maker, class, seat, id)
//   GRIN_ROC_Seat_Driver, TMBL_Cyclone_SCItem_Seat_Driver_AA, TMBL_Cyclone_Module_MT
// Everything here was checked against the seat of every ground vehicle, hover
// bike and power suit in the game data.
const MAKERS = {
  GRIN: 'Greycat Industrial', TMBL: 'Tumbril Land Systems', ANVL: 'Anvil Aerospace', RSI: 'Roberts Space Industries', ORIG: 'Origin Jumpworks',
  DRAK: 'Drake Interplanetary', MISC: 'Musashi Industrial & Starflight Concern', CNOU: 'Consolidated Outland', ARGO: 'Argo Astronautics', MRAI: 'Mirai',
  AOPO: 'Aopoa', XIAN: 'Aopoa', XNAA: 'Aopoa', AEGS: 'Aegis Dynamics', CRUS: 'Crusader Industries', KRIG: 'Kruger Intergalactic', ESPR: 'Esperia',
  GAMA: 'Gatac Manufacture', BANU: 'Banu Souli',
};
// Classes whose name is not simply the class with spaces. Several vehicles can
// share one seat (paint variants, the Ursa family, the MTC and MFC), so a name
// here is as exact as the seat allows.
const VEHICLES = {
  GRIN_MXC: 'MTC / MFC', GRIN_Greycat: 'PTV', GRIN_ROC_DS: 'ROC-DS', RSI_Ursa_Rover: 'Ursa', ARGO_CSV: 'CSV-SM', ANVL_Ballista: 'HM6 Ballista',
  ANVL_Centurion: 'HM6 Centurion', ANVL_Spartan: 'HM6 Spartan', ARGO_ATLS_PowerSuit: 'ATLS', ARGO_ATLS_GEO: 'ATLS GEO', ARGO_ATLS_IKTI: 'ATLS IKTI',
  PowerSuit: 'Power suit', TMBL_Storm_AA: 'Storm AA', CNOU_HoverQuad: 'HoverQuad',
};
const SEATS = { pilot: 'driver', driver: 'driver', copilot: 'co-driver', codriver: 'co-driver', gunner: 'gunner', support: 'support', passenger: 'passenger', turret: 'turret' };
function parseSeat(raw) {
  const text = String(raw || '').trim().replace(/_\d{5,}$/, '');
  if (!/_/.test(text)) return null; // a ship's readable seat name, or nothing
  let cls = text, where = '', variant = '';
  let m = text.match(/^(.+?)(?:_SCItem)?_Seat(?:Dashboard)?_([A-Za-z]+?)(?:_(.+))?$/);
  if (m) { [, cls, where, variant = ''] = m; } else if ((m = text.match(/^(.+)_Module_(.+)$/))) { cls = m[1]; where = 'turret'; variant = m[2] === 'Turret' ? 'TR' : m[2]; }
  const parts = cls.split('_').filter(Boolean);
  const maker = MAKERS[(parts[0] || '').toUpperCase()] || '';
  let name = VEHICLES[cls] || (maker ? parts.slice(1) : parts).join(' ') || 'Vehicle';
  // The only seat variants that name a different vehicle are the Cyclone's.
  if (cls === 'TMBL_Cyclone' && /^(AA|MT|TR)$/.test(variant)) name += ' ' + variant;
  return { name, maker, seat: SEATS[where.toLowerCase()] || where.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase() };
}

// The driver's seat of a vehicle the game does not report: seated, in the
// pilot role, with no vehicle in the frame. Returns null anywhere else.
export function driverSeat(f) {
  if (!f || (f.vehicle && f.vehicle.state)) return null;
  const a = f.actor && f.actor.state;
  if (!a || !/SEATED$/.test(a.locomotion || '') || !/PILOT$/.test(a.crewRole || '')) return null;
  const p = parseSeat(a.seatName);
  return { name: p ? p.name : 'Vehicle', maker: p ? p.maker : '' };
}

// A seat name fit to show: "MTC / MFC · driver seat". Ships give a readable
// name already, which is shown as it is.
export function seatLabel(raw) {
  const p = parseSeat(raw);
  if (!p) return String(raw || '').trim();
  return [p.name, p.seat ? p.seat + ' seat' : ''].filter(Boolean).join(' · ');
}
