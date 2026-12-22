// Flight: everything the game reports while you are at the controls of a vehicle.
import { h, svg, fmt, setText, setClass, meter, state, en, num, prefs, clamp, api, toast, saved, formSheet } from '../core.js';
import { createPadPanel } from '../pads.js';
import { catalogue, mirror } from '../actions.js';
import { linkHelp, contractCard } from '../widgets.js';

const ANN = ['pwr', 'wpn', 'thr', 'shld', 'cool', 'qdrv', 'radr', 'prox', 'hit', 'misl'];
const QT_WORDS = { OFF: 'Off', IDLE: 'Idle', ALIGNING: 'Aligning', TRAVELING: 'In quantum', COOLDOWN: 'Cooling down' };
// Power groups the game reports. The ones with an action can be switched from here.
const POWER = [['powerplants', 'Plant', 'v_power_toggle'], ['engines', 'Thrusters', 'v_power_toggle_thrusters'], ['shieldGenerators', 'Shields', 'v_power_toggle_shields'],
  ['weapons', 'Weapons', 'v_power_toggle_weapons'], ['coolers', 'Coolers'], ['lifeSupport', 'Life sup.'], ['gravityGenerators', 'Gravity'], ['sensors', 'Sensors']];
// Two-way switches, each backed by one of the game's own toggle actions.
const SWITCHES = [
  ['Gear', 'v_toggle_landing_system', 'Up', 'Down'],
  ['Lights', 'v_lights', 'Off', 'On'],
  ['Flight', 'v_ifcs_vector_decoupling_toggle', 'Coupled', 'Decoupled'],
  ['Doors', 'v_toggle_all_doors', 'Closed', 'Open'],
  ['Locks', 'v_toggle_all_doorlocks', 'Unlocked', 'Locked'],
];

// Power assignment: how much of the ship's power goes to each system. The game
// has controls for it but does not let a companion tool trigger them, so these
// buttons press a key on the PC instead: whichever key you bound to that
// control in the game. One press per tap, like any other key button.
const ASSIGN = [['weapons', 'Weapons'], ['shields', 'Shields'], ['engine', 'Engines']];
const ASSIGN_KEY = 'power_keys';
const ASSIGN_EMPTY = { v: 1, keys: {} };
const comboOf = (text) => String(text || '').toUpperCase().split('+').map((k) => k.trim()).filter(Boolean).slice(0, 4);

const calm = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// Sends one of the game's actions, once, because the player tapped.
async function act(name) {
  try { await api('/api/action', { body: { name, holdMs: 0, confirm: false } }); return true; } catch (e) { toast(e.message, 'bad'); return false; }
}
// Whether the game offers an action right now (unknown counts as yes).
function offered(name) {
  const c = catalogue();
  return !c || !c.fromGame || c.byName.has(name);
}

// A number that glides to its new value. The game sends ten or twenty
// updates a second; gliding between them reads as one smooth movement.
function glide(el, format) {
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
function speedDial() {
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
      // No ship has a top speed the game reports, so the arc eases toward full: half way at about 280 m/s.
      const r = mode === 'quantum' ? 1 : 1 - Math.exp(-Math.max(0, speed) / 400);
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

function shieldDial() {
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

function gauge(label) {
  const v = h('div', { class: 'v', text: '–' });
  const el = h('div', { class: 'gauge' }, h('div', { class: 'label', text: label }), v);
  return { el, set(text, unit) { const s = text + '|' + (unit || ''); if (v._s !== s) { v._s = s; v.replaceChildren(text, unit ? h('small', { text: unit }) : ''); } } };
}

// A row of choices where the lit one slides to the choice you tap. It moves
// at once, pulses until the game confirms, and slides back if the game says no.
function selector(label, options, onPick) {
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

export default {
  id: 'flight',
  title: 'Flight',
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M12 3l6.5 17-6.5-4-6.5 4z"/></svg>',

  mount(root, ctx) {
    root.classList.add('fill');
    const help = linkHelp(ctx.go);
    const seatless = h('div', { class: 'card wait-card', hidden: true },
      h('h2', { text: 'Not at the controls' }),
      h('p', { class: 'muted', text: 'Take the pilot seat of a ship or vehicle and this screen fills with its shields, fuel, quantum drive and buttons.' }),
      h('div', { class: 'row', style: { justifyContent: 'center' } }, h('button', { class: 'btn', type: 'button', text: 'Go to On Foot', onclick: () => ctx.go('foot') })));

    // Column 1: the ship
    const name = h('div', { class: 'name', text: '–' });
    const maker = h('div', { class: 'muted', style: { fontSize: '13px' } });
    const chips = h('div', { class: 'chips' });
    const chip = {};
    for (const k of ['mode', 'landed', 'gear', 'seat']) { chip[k] = h('span', { class: 'chip' }); chips.append(chip[k]); }
    const dial = shieldDial();
    const shieldPct = h('div', { class: 'big', text: '–' });
    const setShieldPct = glide(shieldPct, (v) => Math.round(v) + '%');
    const shieldNote = h('div', { class: 'faces' });
    const speed = speedDial();
    const g = { alt: gauge('Altitude'), vsi: gauge('Climb'), hdg: gauge('Heading'), g: gauge('G-force'), atm: gauge('Air density') };
    const h2 = meter('Hydrogen fuel'), qf = meter('Quantum fuel'), boost = meter('Boost');
    const col1 = h('div', { class: 'col' },
      h('div', { class: 'card stack' }, h('div', { class: 'ship-head' }, h('div', { class: 'grow' }, name, maker)), chips,
        h('div', { class: 'shield-wrap' }, dial.el, h('div', { class: 'stack', style: { gap: '4px' } }, h('div', { class: 'label', text: 'Shields' }), shieldPct, shieldNote))),
      h('div', { class: 'card stack' },
        h('div', { class: 'hero' }, speed.el, h('div', { class: 'hero-side' }, g.alt.el, g.vsi.el, g.hdg.el)),
        h('div', { class: 'gauges' }, g.g.el, g.atm.el)),
      h('div', { class: 'card stack' }, h2.el, qf.el, boost.el));

    // Column 2: quick controls, warnings, quantum, power
    const modeSel = selector('Mode', [{ id: 'NAVIGATION', label: 'Nav' }, { id: 'SCM', label: 'SCM' }],
      (id) => act(id === 'NAVIGATION' ? 'v_master_mode_set_nav' : 'v_master_mode_set_scm'));
    const switches = SWITCHES.map(([label, action, offWord, onWord]) => ({
      action, sel: selector(label, [{ id: 'off', label: offWord }, { id: 'on', label: onWord }], () => act(action)),
    }));
    const quick = h('div', { class: 'card stack quick' }, h('h3', { style: { marginBottom: 0 }, text: 'Quick controls' }), modeSel.el, switches.map((s) => s.sel.el));

    const ann = {};
    const annBox = h('div', { class: 'ann' }, ANN.map((k) => (ann[k] = h('b', { text: k.toUpperCase() }))));
    const qtState = h('span', { class: 'chip' });
    const qtDest = h('div', { class: 'qt-dest', text: '–' });
    const qtEta = h('div', { class: 'big', text: '–' });
    const qtDist = h('div', { class: 'muted' });
    let qtRow = null;
    const spool = meter('Spool'), calib = meter('Calibration');
    const qtCard = h('div', { class: 'card stack qt-card' }, h('h3', { style: { marginBottom: 0 } }, 'Quantum drive', h('span', { class: 'right' }, qtState)),
      qtDest, (qtRow = h('div', { class: 'row between' }, qtEta, qtDist)), spool.el, calib.el);
    const preset = h('span', { class: 'right' });
    const ready = h('div', { class: 'mid', text: '–' });
    const decoy = h('div', { class: 'mid', text: '–' }), noise = h('div', { class: 'mid', text: '–' });
    // Power: a lamp for each group; the four the game lets a tool switch are buttons.
    const powerGrid = h('div', { class: 'pw-grid' });
    const ptile = {};
    for (const [k, label, action] of POWER) {
      const t = h(action ? 'button' : 'div', { class: 'pw-tile' + (action ? ' tap' : ''), type: action ? 'button' : null }, h('i'), h('span', { text: label }));
      if (action) {
        t.addEventListener('click', async () => {
          if (t.classList.contains('na')) return;
          t.classList.add('pending');
          t._until = Date.now() + 2500;
          if (!(await act(action))) t.classList.remove('pending');
        });
      }
      ptile[k] = t;
      powerGrid.append(t);
    }
    // Power assignment steppers. Each button presses the key saved for it.
    let assignKeys = {};
    const assignBtns = [];
    const assignNote = h('p', { class: 'fine' });
    const keysOn = () => !!(state.info && state.info.canKeys);
    async function press(id, el) {
      if (!(state.info && state.info.keysSupported)) return;
      if (!keysOn()) { toast('Switch on “Allow keyboard buttons” in Settings > Helper first.', 'bad'); return; }
      const keys = comboOf(assignKeys[id]);
      if (!keys.length) { editAssign(); return; }
      const now = Date.now();
      if (el._last && now - el._last < 180) return;
      el._last = now;
      el.classList.remove('sent', 'failed');
      void el.offsetWidth;
      try {
        await api('/api/key', { body: { keys, holdMs: 0 } });
        el.classList.add('sent');
      } catch (e) {
        el.classList.add('failed');
        toast(e.message, 'bad');
      }
    }
    async function editAssign() {
      const field = (key, label) => ({ key, label, value: assignKeys[key] || '', caps: 'characters', max: 30, placeholder: 'e.g. RALT+NUM7' });
      const v = await formSheet({
        title: 'Keys for power assignment', wide: true,
        note: 'The game has no power-assignment action a companion tool may trigger, so these buttons press a key on the PC. In the game, open Options > Keybindings, find the power assignment controls (increase and decrease for weapons, shields and engines, and reset) and give each a keyboard key. Then type the same keys here, one key or one combination each: F6, RALT+NUM7, LCTRL+UP.',
        fields: [
          field('weaponsUp', 'Weapons: more power'), field('weaponsDown', 'Weapons: less power'),
          field('shieldsUp', 'Shields: more power'), field('shieldsDown', 'Shields: less power'),
          field('engineUp', 'Engines: more power'), field('engineDown', 'Engines: less power'),
          field('reset', 'Reset to even'),
        ],
      });
      if (!v) return;
      const keys = {};
      for (const k of ['weaponsUp', 'weaponsDown', 'shieldsUp', 'shieldsDown', 'engineUp', 'engineDown', 'reset']) keys[k] = comboOf(v[k]).join('+');
      saved.update(ASSIGN_KEY, ASSIGN_EMPTY, () => ({ v: 1, keys })).catch((e) => toast(e.message, 'bad'));
    }
    const stepBtn = (id, text, label) => {
      const b = h('button', { type: 'button', class: 'pa-btn', 'aria-label': label, text });
      b.addEventListener('click', () => press(id, b));
      assignBtns.push({ id, el: b });
      return b;
    };
    const assignRows = ASSIGN.map(([id, label]) => h('div', { class: 'pa-row' },
      stepBtn(id + 'Down', '−', label + ': less power'), h('span', { class: 'pa-name', text: label }), stepBtn(id + 'Up', '+', label + ': more power')));
    const assignReset = stepBtn('reset', 'Reset', 'Reset power to even');
    assignReset.classList.add('pa-reset');
    const assignBox = h('div', { class: 'pa stack', hidden: true },
      h('div', { class: 'row' }, h('span', { class: 'label grow', text: 'Send power to' }),
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Set the keys', text: '✎', onclick: editAssign })),
      h('div', { class: 'pa-rows' }, assignRows), assignReset, assignNote);
    function paintAssign() {
      const supported = !!(state.info && state.info.keysSupported);
      assignBox.hidden = !supported;
      if (!supported) return;
      let unset = 0;
      for (const b of assignBtns) { const none = !comboOf(assignKeys[b.id]).length; if (none) unset++; setClass(b.el, 'unset', none); }
      setText(assignNote, !keysOn() ? 'These press keys on the PC. Switch on “Allow keyboard buttons” in Settings > Helper to use them.'
        : unset === assignBtns.length ? 'Tap ✎ to choose the key each button presses.'
          : unset ? 'Dimmed buttons have no key yet. Tap ✎ to set one.' : 'Each tap presses its key once. The game does not report the split, so it is not shown here.');
    }
    saved.watch(ASSIGN_KEY, ASSIGN_EMPTY, (d) => { assignKeys = (d && d.keys) || {}; paintAssign(); });

    const contract = contractCard();
    const col2 = h('div', { class: 'col' },
      quick,
      h('div', { class: 'card' }, h('h3', { text: 'Warnings' }), annBox),
      qtCard,
      h('div', { class: 'card stack' }, h('h3', { style: { marginBottom: 0 } }, 'Weapons and power', preset),
        h('div', { class: 'row', style: { gap: '22px' } },
          h('div', null, h('div', { class: 'label', text: 'Ready' }), ready),
          h('div', null, h('div', { class: 'label', text: 'Decoys' }), decoy),
          h('div', null, h('div', { class: 'label', text: 'Noise' }), noise)),
        powerGrid, assignBox),
      contract.el);

    // Column 3: buttons
    const pads = createPadPanel('flight');
    const col3 = h('div', { class: 'col' }, pads.el);
    const cockpit = h('div', { class: 'cockpit', hidden: true }, col1, col2, col3);
    root.append(help.el, seatless, cockpit);

    this.onStatus = () => help.update();
    this.onFrame = (f) => {
      const v = f && f.vehicle && f.vehicle.state;
      const live = !!f && state.online;
      help.el.hidden = live;
      seatless.hidden = !live || !!v;
      const show = live && !!v;
      if (show && cockpit.hidden) {
        // Taking a seat: the cards rise into place, one column after another.
        cockpit.classList.add('enter');
        setTimeout(() => cockpit.classList.remove('enter'), 700);
      }
      cockpit.hidden = !show;
      if (!live) help.update();
      if (!live || !v) return;

      setText(name, v.name || (v.className || '').replace(/_/g, ' ') || 'Vehicle');
      setText(maker, v.manufacturer || '');
      const fl = v.flight || {}, st = fl.state || {}, ins = fl.instruments || {};
      const mm = v.masterMode ? en(v.masterMode.mode, 'VEHICLE_MASTER_MODE_') : '';
      chip.mode.hidden = !mm || mm === 'UNSPECIFIED';
      setText(chip.mode, mm === 'NAVIGATION' ? 'NAV' : mm);
      chip.mode.className = 'chip ' + (mm === 'NAVIGATION' ? 'info' : 'acc');
      const vt = en(v.type, 'VEHICLE_TYPE_');
      if (vt === 'GROUND' || vt === 'GRAVLEV' || vt === 'BOAT') {
        setText(chip.landed, vt === 'GROUND' ? 'Ground vehicle' : vt === 'GRAVLEV' ? 'Hover vehicle' : 'Boat');
        chip.landed.className = 'chip';
      } else {
        setText(chip.landed, st.isLanded ? 'Landed' : 'Flying');
        chip.landed.className = 'chip ' + (st.isLanded ? '' : 'ok');
      }
      const gear = en(st.gear, 'VEHICLE_COMPONENT_DEPLOYMENT_STATE_');
      chip.gear.hidden = !gear || gear === 'UNSPECIFIED';
      setText(chip.gear, 'Gear ' + ({ DEPLOYED: 'down', RETRACTED: 'up', DEPLOYING: 'lowering', RETRACTING: 'raising' }[gear] || ''));
      chip.gear.className = 'chip ' + (gear === 'DEPLOYED' ? 'warn' : '');
      const a = (f.actor && f.actor.state) || {};
      const op = en(a.operatorMode, 'ACTOR_OPERATOR_MODE_');
      const role = en(a.crewRole, 'ACTOR_CREW_ROLE_');
      setText(chip.seat, [role && role !== 'UNSPECIFIED' ? role.toLowerCase() : '', op && op !== 'UNSPECIFIED' && op !== 'INACTIVE' ? op.replace(/_/g, ' ').toLowerCase() : ''].filter(Boolean).join(' · ') || 'seated');

      const sh = v.shields;
      dial.set(sh && sh.faces, sh ? sh.level : 0, v.health === undefined ? null : v.health);
      setShieldPct(sh ? num(sh.level) * 100 : null);
      const faces = (sh && sh.faces) || [];
      const fsig = faces.map(pc).join('|');
      if (shieldNote._sig !== fsig) {
        shieldNote._sig = fsig;
        shieldNote.replaceChildren(...(faces.length === 4 ? ['Front', 'Back', 'Left', 'Right'] : faces.map((_, i) => 'Face ' + (i + 1))).map((n, i) => h('span', null, n + ' ', h('b', { text: pc(faces[i]) }))));
      }

      const qt = v.quantumTravel;
      const qs = qt ? en(qt.state, 'QUANTUM_TRAVEL_STATE_') : '';
      const kmh = prefs.get('kmh', false);
      const sp = num(ins.speed);
      const b = ins.boost || {};
      if (qs === 'TRAVELING') speed.set(sp, sp / 299792458, 'c', 'quantum', 'In quantum');
      else speed.set(sp, kmh ? sp * 3.6 : sp, kmh ? 'km/h' : 'm/s', b.engaged ? 'boost' : '', b.engaged ? 'Boosting' : mm === 'NAVIGATION' ? 'Nav mode' : mm === 'SCM' ? 'SCM' : '');
      const ra = num(ins.radarAltitude);
      if (ra > 0 && ra < 20000) g.alt.set(ra >= 10000 ? fmt.num(ra / 1000, 1) : fmt.int(ra), ra >= 10000 ? 'km radar' : 'm radar');
      else if (ins.altitude !== undefined && ins.altitude !== null) g.alt.set(num(ins.altitude) >= 10000 ? fmt.num(num(ins.altitude) / 1000, 1) : fmt.int(ins.altitude), num(ins.altitude) >= 10000 ? 'km' : 'm');
      else g.alt.set('–');
      const vs = num(ins.verticalSpeedIndicator);
      g.vsi.set((vs > 0.05 ? '+' : '') + (Math.abs(vs) < 0.05 ? '0' : fmt.int(vs)), 'm/s');
      g.hdg.set(String(Math.round(num(ins.heading))).padStart(3, '0'), '°');
      g.g.set(ins.gMeter ? fmt.num(ins.gMeter.current, 1) : '–', ins.gMeter ? 'G · max ' + fmt.num(ins.gMeter.max, 1) : '');
      g.atm.set(fmt.num(ins.atmosphericDensity, 2), 'kg/m³');
      const lvl = (r) => (r < 0.2 ? 'bad' : r < 0.5 ? 'warn' : '');
      h2.set(num(ins.hydrogenFuel), fmt.pct(num(ins.hydrogenFuel)), lvl(num(ins.hydrogenFuel)));
      if (ins.quantumFuel === undefined || ins.quantumFuel === null) qf.set(0, 'none');
      else qf.set(num(ins.quantumFuel), fmt.pct(num(ins.quantumFuel)), lvl(num(ins.quantumFuel)));
      boost.set(num(b.reserves), b.engaged ? 'burning · ' + fmt.pct(num(b.reserves)) : fmt.pct(num(b.reserves)), b.critical ? 'bad' : b.engaged ? 'warn' : '');
      setClass(boost.el, 'burn', !!b.engaged);

      // Quick controls show what the game reports, and only what it reports.
      modeSel.el.hidden = !mm || mm === 'UNSPECIFIED';
      modeSel.set(mm);
      modeSel.enable(offered('v_master_mode_set_nav') && offered('v_master_mode_set_scm'));
      let shown = modeSel.el.hidden ? 0 : 1;
      for (const s of switches) {
        const m = mirror(s.action, f);
        s.sel.el.hidden = !m;
        if (!m) continue;
        shown++;
        s.sel.set(m.on ? 'on' : 'off');
        s.sel.enable(offered(s.action));
      }
      quick.hidden = !shown;

      const an = v.annunciators || {};
      for (const k of ANN) {
        const s = en(an[k], 'ANNUNCIATOR_STATE_');
        ann[k].className = s === 'NOMINAL' ? 'nom' : s.startsWith('MINOR') ? 'minor' : s.startsWith('MAJOR') ? 'major' : '';
        setClass(ann[k], 'flash', s.endsWith('FLASHING'));
      }

      setText(qtState, QT_WORDS[qs] || '–');
      qtState.className = 'chip ' + (qs === 'TRAVELING' ? 'info' : qs === 'ALIGNING' ? 'acc' : qs === 'COOLDOWN' ? 'warn' : 'off');
      setClass(qtCard, 'qt-run', qs === 'TRAVELING');
      setClass(qtCard, 'qt-align', qs === 'ALIGNING');
      setText(qtDest, (qt && qt.destination && qt.destination.displayName) || (qs === 'OFF' || !qs ? 'Drive is off' : 'No destination set'));
      const eta = qt && qt.etaSeconds;
      qtRow.hidden = eta === undefined || eta === null;
      setText(qtEta, eta === undefined || eta === null ? '–' : fmt.dur(eta));
      const left = qt && qt.remainingDistanceM;
      setText(qtDist, left === undefined || left === null ? '' : fmt.dist(num(left)) + ' to go');
      spool.set(qt ? num(qt.spoolRatio) : 0, qt ? fmt.pct(num(qt.spoolRatio)) : '–');
      calib.set(qt ? num(qt.calibrationRatio) : 0, qt ? fmt.pct(num(qt.calibrationRatio)) : '–', qt && num(qt.calibrationRatio) >= 1 ? 'ok' : '');

      const w = f.weapons;
      setText(preset, w && w.presetName ? 'Group: ' + w.presetName : '');
      const ws = (w && w.weapons) || [];
      setText(ready, w ? `${ws.filter((x) => x.readyToFire).length} / ${ws.length}` : '–');
      const cm = (w && w.countermeasures) || [];
      const count = (t) => { const c = cm.find((x) => x.type === 'COUNTERMEASURE_TYPE_' + t); return c ? String(c.amount) : '–'; };
      setText(decoy, count('DECOY')); setText(noise, count('NOISE'));
      const pw = v.power || {};
      for (const [k, , action] of POWER) {
        const t = ptile[k];
        const on = !!(v.power && pw[k]);
        // A tile you tapped stops pulsing when the game shows the change, or after a moment.
        if (t.classList.contains('pending') && (t._on !== on || Date.now() > (t._until || 0))) t.classList.remove('pending');
        t._on = on;
        setClass(t, 'on', on);
        if (action) { setClass(t, 'na', !offered(action)); t.setAttribute('aria-pressed', String(on)); }
      }

      paintAssign();
      contract.update(f);
      pads.onFrame(f);
    };
    this.onFrame(state.frame);
  },
};

function pc(v) { return Math.round(num(v) * 100) + '%'; }
