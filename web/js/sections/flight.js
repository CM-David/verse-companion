// Flight: everything the game reports while you are at the controls of a vehicle.
import { h, fmt, setText, setClass, meter, state, en, num, prefs, api, toast, saved, formSheet } from '../core.js';
import { createPadPanel } from '../pads.js';
import { mirror } from '../actions.js';
import { glide, speedDial, shieldDial, gauge, selector, act, offered } from '../cockpit.js';
import { linkHelp, contractCard } from '../widgets.js';
import { arrange } from '../layout.js';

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

// What the pilot seat is set up to do, next to the Nav and SCM master mode:
// every operator mode the game has an action to switch to. Missile and turret
// mode have none, so with those active no tile is lit.
const SEAT_MODES = [
  { id: 'FLIGHT', label: 'Fly', action: 'v_set_flight_mode' },
  { id: 'COMBAT', label: 'Guns', action: 'v_set_guns_mode' },
  { id: 'MINING', label: 'Mine', action: 'v_set_mining_mode' },
  { id: 'SALVAGE', label: 'Salvage', action: 'v_set_salvage_mode' },
  { id: 'SCANNING', label: 'Scan', action: 'v_set_scan_mode' },
  { id: 'QUANTUM_NAVIGATION', label: 'Quantum', action: 'v_set_quantum_mode' },
  { id: 'REFUEL', label: 'Refuel', action: 'v_set_refuel_mode' },
];

// Power assignment: how much of the ship's power goes to each system. The game
// has controls for it but does not let a companion tool trigger them, so these
// buttons press a key on the PC instead: whichever key you bound to that
// control in the game. One press per tap, like any other key button.
const ASSIGN = [['weapons', 'Weapons'], ['shields', 'Shields'], ['engine', 'Engines']];
const ASSIGN_KEY = 'power_keys';
const ASSIGN_EMPTY = { v: 1, keys: {} };
const comboOf = (text) => String(text || '').toUpperCase().split('+').map((k) => k.trim()).filter(Boolean).slice(0, 4);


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
    const shipCard = h('div', { class: 'card stack' }, h('div', { class: 'ship-head' }, h('div', { class: 'grow' }, name, maker)), chips,
        h('div', { class: 'shield-wrap' }, dial.el, h('div', { class: 'stack', style: { gap: '4px' } }, h('div', { class: 'label', text: 'Shields' }), shieldPct, shieldNote)));
    const speedCard = h('div', { class: 'card stack' },
        h('div', { class: 'hero' }, speed.el, h('div', { class: 'hero-side' }, g.alt.el, g.vsi.el, g.hdg.el)),
        h('div', { class: 'gauges' }, g.g.el, g.atm.el));
    const fuelCard = h('div', { class: 'card stack' }, h2.el, qf.el, boost.el);

    // Column 2: quick controls, warnings, quantum, power
    const modeSel = selector('Mode', [{ id: 'NAVIGATION', label: 'Nav' }, { id: 'SCM', label: 'SCM' }],
      (id) => act(id === 'NAVIGATION' ? 'v_master_mode_set_nav' : 'v_master_mode_set_scm'));
    const seatTiles = SEAT_MODES.map((m) => {
      const t = h('button', { class: 'pw-tile tap', type: 'button' }, h('i'), h('span', { text: m.label }));
      t.addEventListener('click', async () => {
        if (t.classList.contains('na') || t.classList.contains('on')) return;
        t.classList.add('pending');
        t._until = Date.now() + 2500;
        if (!(await act(m.action))) t.classList.remove('pending');
      });
      return { m, t };
    });
    const seatBox = h('div', { class: 'stack', style: { gap: '6px' } }, h('span', { class: 'label', text: 'Seat mode' }), h('div', { class: 'pw-grid' }, seatTiles.map((x) => x.t)));
    const switches = SWITCHES.map(([label, action, offWord, onWord]) => ({
      action, sel: selector(label, [{ id: 'off', label: offWord }, { id: 'on', label: onWord }], () => act(action)),
    }));
    const quick = h('div', { class: 'card stack quick' }, h('h3', { style: { marginBottom: 0 }, text: 'Quick controls' }), modeSel.el, seatBox, switches.map((s) => s.sel.el));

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
    const annCard = h('div', { class: 'card' }, h('h3', { text: 'Warnings' }), annBox);
    const powerCard = h('div', { class: 'card stack' }, h('h3', { style: { marginBottom: 0 } }, 'Weapons and power', preset),
        h('div', { class: 'row', style: { gap: '22px' } },
          h('div', null, h('div', { class: 'label', text: 'Ready' }), ready),
          h('div', null, h('div', { class: 'label', text: 'Decoys' }), decoy),
          h('div', null, h('div', { class: 'label', text: 'Noise' }), noise)),
        powerGrid, assignBox);

    // Column 3: buttons
    const pads = createPadPanel('flight');
    const cols = [h('div', { class: 'col' }), h('div', { class: 'col' }), h('div', { class: 'col' })];
    const cockpit = h('div', { class: 'cockpit', hidden: true }, cols);
    // Every card can be moved or hidden; this is where each one starts.
    const lay = arrange('flight', cockpit, cols, [
      { id: 'ship', title: 'Ship and shields', el: shipCard, col: 0 }, { id: 'speed', title: 'Speed and instruments', el: speedCard, col: 0 }, { id: 'fuel', title: 'Fuel', el: fuelCard, col: 0 },
      { id: 'quick', title: 'Quick controls', el: quick, col: 1 }, { id: 'warnings', title: 'Warnings', el: annCard, col: 1 }, { id: 'quantum', title: 'Quantum drive', el: qtCard, col: 1 },
      { id: 'power', title: 'Weapons and power', el: powerCard, col: 1 }, { id: 'contract', title: 'Contract', el: contract.el, col: 1 },
      { id: 'pads', title: 'Buttons', el: pads.el, col: 2 },
    ]);
    root.append(help.el, seatless, lay.bar, cockpit);

    this.arrange = () => { if (cockpit.hidden) toast('Take the pilot seat first: the panels show once you are at the controls.'); else lay.toggle(); };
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
      if (!show) lay.stop();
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
      // The seat row shows when the game says what the seat is doing; a mode with no action (missile, turret) leaves none lit.
      seatBox.hidden = !op || op === 'UNSPECIFIED' || op === 'INACTIVE';
      if (!seatBox.hidden) {
        shown++;
        for (const { m, t } of seatTiles) {
          const on = m.id === op;
          if (t.classList.contains('pending') && (on || Date.now() > (t._until || 0))) t.classList.remove('pending');
          setClass(t, 'on', on);
          setClass(t, 'na', !offered(m.action));
          t.setAttribute('aria-pressed', String(on));
        }
      }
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
