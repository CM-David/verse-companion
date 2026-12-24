// Ground: the driver's seat of a rover, buggy, tank or hover bike. It shows
// what the game reports for the vehicle, which is less than for a ship, and
// keeps its buttons on screen even when the game reports nothing at all.
import { h, fmt, setText, setClass, meter, state, en, num, prefs, toast } from '../core.js';
import { createPadPanel } from '../pads.js';
import { mirror } from '../actions.js';
import { speedDial, gauge, selector, act, offered, driverSeat } from '../cockpit.js';
import { linkHelp, contractCard } from '../widgets.js';
import { arrange } from '../layout.js';

const ANN = ['pwr', 'wpn', 'thr', 'shld', 'cool', 'radr', 'prox', 'hit', 'misl'];
const ANN_TEXT = { thr: 'ENG' };
const POWER = [['powerplants', 'Power', 'v_power_toggle'], ['engines', 'Engine', 'v_power_toggle_thrusters'], ['weapons', 'Weapons', 'v_power_toggle_weapons'],
  ['shieldGenerators', 'Shields', 'v_power_toggle_shields'], ['coolers', 'Coolers'], ['sensors', 'Sensors']];
const SWITCHES = [
  ['Lights', 'v_lights', 'Off', 'On'],
  ['Doors', 'v_toggle_all_doors', 'Closed', 'Open'],
  ['Locks', 'v_toggle_all_doorlocks', 'Unlocked', 'Locked'],
];
// What the seat is set up to do. The game calls the driving mode "flight".
const SEAT_MODES = [
  { id: 'FLIGHT', label: 'Drive', action: 'v_set_flight_mode' },
  { id: 'COMBAT', label: 'Guns', action: 'v_set_guns_mode' },
  { id: 'MINING', label: 'Mining', action: 'v_set_mining_mode' },
  { id: 'SCANNING', label: 'Scan', action: 'v_set_scan_mode' },
];
const KIND = { GROUND: 'Ground vehicle', GRAVLEV: 'Hover vehicle', BOAT: 'Boat', SPACESHIP: 'Spaceship' };

export default {
  id: 'ground',
  title: 'Ground',
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 15v-3.5l3-1 2-4h7l3 4 3 1V15"/><circle cx="7.5" cy="16" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/><path d="M10 16h4"/></svg>',

  mount(root, ctx) {
    root.classList.add('fill');
    const help = linkHelp(ctx.go);

    // Column 1: the vehicle
    const noneTitle = h('h3', { style: { marginBottom: 0 } });
    const noneText = h('p', { class: 'muted' }), noneFine = h('p', { class: 'fine' });
    const none = h('div', { class: 'card stack' }, noneTitle, noneText, noneFine);
    const name = h('div', { class: 'name', text: '–' });
    const maker = h('div', { class: 'muted', style: { fontSize: '13px' } });
    const chipKind = h('span', { class: 'chip' }), chipSeat = h('span', { class: 'chip' });
    const head = h('div', { class: 'card stack' }, h('div', { class: 'ship-head' }, h('div', { class: 'grow' }, name, maker)), h('div', { class: 'chips' }, chipKind, chipSeat));
    const speed = speedDial(30);
    const g = { hdg: gauge('Heading'), alt: gauge('Altitude'), air: gauge('Air density') };
    const drive = h('div', { class: 'card stack' }, h('div', { class: 'hero' }, speed.el, h('div', { class: 'hero-side' }, g.hdg.el, g.alt.el, g.air.el)));
    const hull = meter('Hull'), shield = meter('Shields'), fuel = meter('Fuel');
    const cond = h('div', { class: 'card stack' }, hull.el, shield.el, fuel.el);

    // Column 2: switches, power, warnings
    const seatSel = selector('Seat', SEAT_MODES.map((m) => ({ id: m.id, label: m.label })), (id) => act(SEAT_MODES.find((m) => m.id === id).action));
    const switches = SWITCHES.map(([label, action, offWord, onWord]) => ({
      action, sel: selector(label, [{ id: 'off', label: offWord }, { id: 'on', label: onWord }], () => act(action)),
    }));
    seatSel.el.classList.add('tall');
    const quick = h('div', { class: 'card stack quick' }, h('h3', { style: { marginBottom: 0 }, text: 'Quick controls' }), seatSel.el, switches.map((s) => s.sel.el));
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
    const powerCard = h('div', { class: 'card stack' }, h('h3', { style: { marginBottom: 0 }, text: 'Power' }), powerGrid);
    const ann = {};
    const annCard = h('div', { class: 'card' }, h('h3', { text: 'Warnings' }), h('div', { class: 'ann' }, ANN.map((k) => (ann[k] = h('b', { text: ANN_TEXT[k] || k.toUpperCase() })))));
    // Weapons: the one thing the game still reports for a vehicle it otherwise leaves out.
    const wReady = h('span', { class: 'right' });
    const wList = h('div', { class: 'stack', style: { gap: '6px' } });
    const weaponCard = h('div', { class: 'card stack' }, h('h3', { style: { marginBottom: 0 } }, 'Weapons', wReady), wList);
    const contract = contractCard();

    // Column 3: buttons. These need nothing from the game's read-outs.
    const pads = createPadPanel('ground');
    // The note about what the game reports stays at the top of the first column; every other card can be moved or hidden.
    const cols = [h('div', { class: 'col' }, none), h('div', { class: 'col' }), h('div', { class: 'col' })];
    const cockpit = h('div', { class: 'cockpit', hidden: true }, cols);
    const lay = arrange('ground', cockpit, cols, [
      { id: 'vehicle', title: 'Vehicle', el: head, col: 0 }, { id: 'speed', title: 'Speed and instruments', el: drive, col: 0 }, { id: 'condition', title: 'Hull, shields and fuel', el: cond, col: 0 },
      { id: 'quick', title: 'Quick controls', el: quick, col: 1 }, { id: 'weapons', title: 'Weapons', el: weaponCard, col: 1 }, { id: 'power', title: 'Power', el: powerCard, col: 1 },
      { id: 'warnings', title: 'Warnings', el: annCard, col: 1 }, { id: 'contract', title: 'Contract', el: contract.el, col: 1 },
      { id: 'pads', title: 'Buttons', el: pads.el, col: 2 },
    ]);
    root.append(help.el, lay.bar, cockpit);

    let had = null;
    this.arrange = () => { if (cockpit.hidden) toast('The panels show once the game is connected.'); else lay.toggle(); };
    this.onStatus = () => help.update();
    this.onFrame = (f) => {
      const live = !!f && state.online;
      help.el.hidden = live;
      cockpit.hidden = !live;
      if (!live) { lay.stop(); help.update(); return; }
      const v = f.vehicle && f.vehicle.state;
      const seat = driverSeat(f);
      const a = (f.actor && f.actor.state) || {};
      const op = en(a.operatorMode, 'ACTOR_OPERATOR_MODE_');
      const role = en(a.crewRole, 'ACTOR_CREW_ROLE_');
      const seatMode = v || seat ? SEAT_MODES.find((m) => m.id === op) : null;
      const vt = v ? en(v.type, 'VEHICLE_TYPE_') : '';
      const sitting = !!(v || seat);
      if (had !== sitting) {
        if (sitting && had !== null) { cockpit.classList.add('enter'); setTimeout(() => cockpit.classList.remove('enter'), 700); }
        had = sitting;
      }
      none.hidden = !!v;
      head.hidden = !sitting;
      drive.hidden = !v;
      setText(noneTitle, seat ? 'No read-outs for this vehicle' : 'No vehicle reported');
      setText(noneText, seat ? 'The game reports your seat and weapons in this vehicle, but not its speed, hull, power, lights or doors.' : 'Take the driver’s seat and this screen follows the vehicle.');
      setText(noneFine, seat ? 'The buttons still work. They cannot show whether something is on or off, because the game does not say.' : 'The buttons on the right work either way.');
      if (sitting) {
        setText(name, v ? v.name || (v.className || '').replace(/_/g, ' ') || 'Vehicle' : seat.name);
        setText(maker, v ? v.manufacturer || '' : seat.maker);
        setText(chipKind, v ? KIND[vt] || 'Vehicle' : 'Ground vehicle');
        setText(chipSeat, [role && role !== 'UNSPECIFIED' ? (role === 'PILOT' && vt !== 'SPACESHIP' ? 'driver' : role.toLowerCase()) : '',
          seatMode ? seatMode.label.toLowerCase() : op && op !== 'UNSPECIFIED' && op !== 'INACTIVE' ? op.replace(/_/g, ' ').toLowerCase() : ''].filter(Boolean).join(' · ') || 'seated');
      }
      // The seat mode comes from the player, so it shows with or without a vehicle.
      seatSel.el.hidden = !seatMode;
      if (seatMode) { seatSel.set(op); seatSel.enable(SEAT_MODES.every((m) => offered(m.action))); }
      const ws = (sitting && f.weapons && f.weapons.weapons) || [];
      weaponCard.hidden = !ws.length;
      if (ws.length) {
        setText(wReady, `${ws.filter((x) => x.readyToFire).length} / ${ws.length} ready`);
        const sig = ws.map((x) => x.name + (x.readyToFire ? 1 : 0) + (x.isPowered ? 1 : 0)).join('|');
        if (wList._sig !== sig) {
          wList._sig = sig;
          wList.replaceChildren(...ws.map((x) => h('div', { class: 'row between' }, h('span', { text: weaponName(x.name) }),
            h('span', { class: 'chip ' + (x.readyToFire ? 'ok' : x.isPowered ? 'warn' : 'off'), text: x.readyToFire ? 'Ready' : x.isPowered ? 'Not ready' : 'Off' }))));
        }
      }
      contract.update(f);
      pads.onFrame(f);
      if (!v) { cond.hidden = powerCard.hidden = annCard.hidden = true; quick.hidden = !seatMode; for (const s of switches) s.sel.el.hidden = true; return; }

      // Driving read-outs come from the same instruments a ship has; a vehicle may fill in only some.
      const ins = v.flight && v.flight.instruments;
      drive.hidden = !ins;
      if (ins) {
        const mph = prefs.get('kmh', false);
        const sp = num(ins.speed);
        speed.set(sp, mph ? sp * 3.6 : sp, mph ? 'km/h' : 'm/s', '', sp < 0.3 ? 'Stopped' : '');
        g.hdg.set(String(Math.round(num(ins.heading))).padStart(3, '0'), '°');
        if (ins.altitude !== undefined && ins.altitude !== null) g.alt.set(Math.abs(num(ins.altitude)) >= 10000 ? fmt.num(num(ins.altitude) / 1000, 1) : fmt.int(ins.altitude), Math.abs(num(ins.altitude)) >= 10000 ? 'km' : 'm');
        else g.alt.set('–');
        g.air.set(fmt.num(ins.atmosphericDensity, 2), 'kg/m³');
      }

      const lvl = (r) => (r < 0.25 ? 'bad' : r < 0.5 ? 'warn' : '');
      const hasHull = v.health !== undefined && v.health !== null;
      hull.el.hidden = !hasHull;
      if (hasHull) hull.set(num(v.health), fmt.pct(num(v.health)), lvl(num(v.health)));
      shield.el.hidden = !v.shields;
      if (v.shields) shield.set(num(v.shields.level), fmt.pct(num(v.shields.level)), lvl(num(v.shields.level)));
      const hasFuel = !!ins && num(ins.hydrogenFuel) > 0;
      fuel.el.hidden = !hasFuel;
      if (hasFuel) fuel.set(num(ins.hydrogenFuel), fmt.pct(num(ins.hydrogenFuel)), lvl(num(ins.hydrogenFuel)));
      cond.hidden = !hasHull && !v.shields && !hasFuel;

      // Quick controls show what the game reports, and only what it reports.
      let shown = seatMode ? 1 : 0;
      for (const s of switches) {
        const m = mirror(s.action, f);
        s.sel.el.hidden = !m;
        if (!m) continue;
        shown++;
        s.sel.set(m.on ? 'on' : 'off');
        s.sel.enable(offered(s.action));
      }
      quick.hidden = !shown;

      powerCard.hidden = !v.power;
      const pw = v.power || {};
      for (const [k, , action] of POWER) {
        const t = ptile[k];
        const on = !!pw[k];
        if (t.classList.contains('pending') && (t._on !== on || Date.now() > (t._until || 0))) t.classList.remove('pending');
        t._on = on;
        setClass(t, 'on', on);
        if (action) { setClass(t, 'na', !offered(action)); t.setAttribute('aria-pressed', String(on)); }
      }

      annCard.hidden = !v.annunciators;
      const an = v.annunciators || {};
      for (const k of ANN) {
        const s = en(an[k], 'ANNUNCIATOR_STATE_');
        ann[k].className = s === 'NOMINAL' ? 'nom' : s.startsWith('MINOR') ? 'minor' : s.startsWith('MAJOR') ? 'major' : '';
        setClass(ann[k], 'flash', s.endsWith('FLASHING'));
      }
    };
    this.onFrame(state.frame);
  },
};

// "KLWE_LaserRepeater_S2_1014986035838" -> "Laser Repeater S2". The game gives
// weapons on these vehicles by internal name only.
function weaponName(raw) {
  const parts = String(raw || '').replace(/_\d{5,}$/, '').split('_').filter(Boolean);
  if (parts.length > 1 && /^[A-Z]{3,5}$/.test(parts[0])) parts.shift();
  return parts.join(' ').replace(/([a-z])([A-Z])/g, '$1 $2') || 'Weapon';
}
