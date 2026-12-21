// Flight: everything the game reports while you are at the controls of a vehicle.
import { h, svg, fmt, setText, setClass, meter, state, en, num, prefs, clamp } from '../core.js';
import { createPadPanel } from '../pads.js';
import { linkHelp, contractCard } from '../widgets.js';

const ANN = ['pwr', 'wpn', 'thr', 'shld', 'cool', 'qdrv', 'radr', 'prox', 'hit', 'misl'];
const QT_WORDS = { OFF: 'Off', IDLE: 'Idle', ALIGNING: 'Aligning', TRAVELING: 'In quantum', COOLDOWN: 'Cooling down' };
const POWER = [['powerplants', 'Plant'], ['engines', 'Engines'], ['weapons', 'Weapons'], ['shieldGenerators', 'Shields'], ['coolers', 'Coolers'], ['lifeSupport', 'Life sup.'], ['gravityGenerators', 'Gravity'], ['sensors', 'Sensors']];

function shieldDial() {
  // Four arcs around the hull figure: front on top, back below, left and right.
  const el = svg(`<svg class="shield-svg" viewBox="0 0 150 150" role="img" aria-label="Shields and hull">
    <circle cx="75" cy="75" r="60" fill="none" stroke="#182338" stroke-width="12"/>
    <path data-f="0" d="M36.4 29.0 A60 60 0 0 1 113.6 29.0" fill="none" stroke-width="12"/>
    <path data-f="3" d="M121.0 36.4 A60 60 0 0 1 121.0 113.6" fill="none" stroke-width="12"/>
    <path data-f="1" d="M113.6 121.0 A60 60 0 0 1 36.4 121.0" fill="none" stroke-width="12"/>
    <path data-f="2" d="M29.0 113.6 A60 60 0 0 1 29.0 36.4" fill="none" stroke-width="12"/>
    <path d="M75 38 L92 98 L75 88 L58 98 Z" fill="#22314b" stroke="#35506f" stroke-width="1.5"/>
    <text data-hull x="75" y="116" text-anchor="middle" font-size="12.5" font-weight="700" fill="#e6edf7"></text>
  </svg>`);
  const arcs = [...el.querySelectorAll('path[data-f]')].sort((a, b) => a.dataset.f - b.dataset.f);
  const hull = el.querySelector('[data-hull]');
  return {
    el,
    set(faces, level, health) {
      arcs.forEach((a, i) => {
        // The game lists faces front, back, left, right; ships with fewer faces share the overall level.
        const v = faces && faces.length === 4 ? faces[i] : faces && faces.length === 2 ? faces[i < 2 ? i : 0] : level;
        const r = clamp(num(v), 0, 1);
        a.setAttribute('stroke', r > 0.6 ? '#35d0c0' : r > 0.25 ? '#fbbf24' : '#f87171');
        a.setAttribute('opacity', (0.18 + 0.82 * r).toFixed(2));
      });
      hull.textContent = health === null || health === undefined ? '' : 'HULL ' + Math.round(health * 100) + '%';
      hull.setAttribute('fill', health !== null && health < 0.4 ? '#f87171' : health !== null && health < 0.7 ? '#fbbf24' : '#e6edf7');
    },
  };
}

function gauge(label) {
  const v = h('div', { class: 'v', text: '–' });
  const el = h('div', { class: 'gauge' }, h('div', { class: 'label', text: label }), v);
  return { el, set(text, unit) { const s = text + '|' + (unit || ''); if (v._s !== s) { v._s = s; v.replaceChildren(text, unit ? h('small', { text: unit }) : ''); } } };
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
    const shieldNote = h('div', { class: 'faces' });
    const g = { speed: gauge('Speed'), alt: gauge('Altitude'), vsi: gauge('Climb'), hdg: gauge('Heading'), g: gauge('G-force'), atm: gauge('Air density') };
    const h2 = meter('Hydrogen fuel'), qf = meter('Quantum fuel'), boost = meter('Boost');
    const col1 = h('div', { class: 'col' },
      h('div', { class: 'card stack' }, h('div', { class: 'ship-head' }, h('div', { class: 'grow' }, name, maker)), chips,
        h('div', { class: 'shield-wrap' }, dial.el, h('div', { class: 'stack', style: { gap: '4px' } }, h('div', { class: 'label', text: 'Shields' }), shieldPct, shieldNote))),
      h('div', { class: 'card stack' }, h('div', { class: 'gauges' }, g.speed.el, g.alt.el, g.vsi.el, g.hdg.el, g.g.el, g.atm.el)),
      h('div', { class: 'card stack' }, h2.el, qf.el, boost.el));

    // Column 2: warnings, quantum, weapons
    const ann = {};
    const annBox = h('div', { class: 'ann' }, ANN.map((k) => (ann[k] = h('b', { text: k.toUpperCase() }))));
    const qtState = h('span', { class: 'chip' });
    const qtDest = h('div', { class: 'qt-dest', text: '–' });
    const qtEta = h('div', { class: 'big', text: '–' });
    const qtDist = h('div', { class: 'muted' });
    let qtRow = null;
    const spool = meter('Spool'), calib = meter('Calibration');
    const preset = h('span', { class: 'right' });
    const ready = h('div', { class: 'mid', text: '–' });
    const decoy = h('div', { class: 'mid', text: '–' }), noise = h('div', { class: 'mid', text: '–' });
    const powerChips = h('div', { class: 'chips' });
    const pchip = {};
    for (const [k, label] of POWER) { pchip[k] = h('span', { class: 'chip off', text: label }); powerChips.append(pchip[k]); }
    const contract = contractCard();
    const col2 = h('div', { class: 'col' },
      h('div', { class: 'card' }, h('h3', { text: 'Warnings' }), annBox),
      h('div', { class: 'card stack' }, h('h3', { style: { marginBottom: 0 } }, 'Quantum drive', h('span', { class: 'right' }, qtState)),
        qtDest, (qtRow = h('div', { class: 'row between' }, qtEta, qtDist)), spool.el, calib.el),
      h('div', { class: 'card stack' }, h('h3', { style: { marginBottom: 0 } }, 'Weapons and power', preset),
        h('div', { class: 'row', style: { gap: '22px' } },
          h('div', null, h('div', { class: 'label', text: 'Ready' }), ready),
          h('div', null, h('div', { class: 'label', text: 'Decoys' }), decoy),
          h('div', null, h('div', { class: 'label', text: 'Noise' }), noise)),
        powerChips),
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
      cockpit.hidden = !live || !v;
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
      setText(shieldPct, sh ? Math.round(num(sh.level) * 100) + '%' : '–');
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
      if (qs === 'TRAVELING') g.speed.set(fmt.num(sp / 299792458, 2), 'c');
      else g.speed.set(fmt.int(kmh ? sp * 3.6 : sp), kmh ? 'km/h' : 'm/s');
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
      const b = ins.boost || {};
      boost.set(num(b.reserves), b.engaged ? 'burning · ' + fmt.pct(num(b.reserves)) : fmt.pct(num(b.reserves)), b.critical ? 'bad' : b.engaged ? 'warn' : '');

      const an = v.annunciators || {};
      for (const k of ANN) {
        const s = en(an[k], 'ANNUNCIATOR_STATE_');
        ann[k].className = s === 'NOMINAL' ? 'nom' : s.startsWith('MINOR') ? 'minor' : s.startsWith('MAJOR') ? 'major' : '';
        setClass(ann[k], 'flash', s.endsWith('FLASHING'));
      }

      setText(qtState, QT_WORDS[qs] || '–');
      qtState.className = 'chip ' + (qs === 'TRAVELING' ? 'info' : qs === 'ALIGNING' ? 'acc' : qs === 'COOLDOWN' ? 'warn' : 'off');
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
      for (const [k] of POWER) pchip[k].className = 'chip ' + (v.power ? (pw[k] ? 'ok' : 'off') : 'off');

      contract.update(f);
      pads.onFrame(f);
    };
    this.onFrame(state.frame);
  },
};

function pc(v) { return Math.round(num(v) * 100) + '%'; }
