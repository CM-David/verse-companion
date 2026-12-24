// Best-in-slot components: every swappable ship component ranked per goal,
// for the slots of one ship or for any size. Figures come from the bundled
// game data and are not play-tested. Each part opens a sheet with all its
// figures and the shops that sell it (see shops.js for where that comes from).
import { h, clear, api, fmt, prefs, state, on, openSheet } from '../core.js';
import { shopsBar, cheapest, offersBlock } from './shops.js';

// goals: [stat, label, 1 = higher is better / -1 = lower is better]
// stats: stat -> [label, unit]
const KINDS = {
  pp: { one: 'Power plant', many: 'Power plants',
    goals: [['pwr', 'Most power', 1], ['em', 'Quietest', -1], ['hp', 'Toughest', 1]],
    stats: { pwr: ['Power', 'segments'], em: ['EM signature', ''], hp: ['Health', ''] } },
  cool: { one: 'Cooler', many: 'Coolers',
    goals: [['cool', 'Most cooling', 1], ['ir', 'Quietest', -1], ['hp', 'Toughest', 1]],
    stats: { cool: ['Cooling', ''], pw: ['Power draw', 'segments'], ir: ['IR signature', ''], em: ['EM signature', ''], hp: ['Health', ''] } },
  shld: { one: 'Shield generator', many: 'Shield generators',
    goals: [['shp', 'Strongest', 1], ['reg', 'Fastest regen', 1], ['dd', 'Quickest to recover', -1], ['em', 'Quietest', -1]],
    stats: { shp: ['Shield', 'hp'], reg: ['Regen', 'hp/s'], dd: ['Delay after a hit', 's'], dn: ['Delay when down', 's'], pw: ['Power draw', 'segments'], em: ['EM signature', ''], hp: ['Health', ''] } },
  qd: { one: 'Quantum drive', many: 'Quantum drives',
    goals: [['spd', 'Fastest', 1], ['eff', 'Most efficient', 1], ['spool', 'Quickest spool', -1], ['cd', 'Shortest cooldown', -1]],
    stats: { spd: ['Speed', 'Mm/s'], eff: ['Distance per fuel', 'k Gm/SCU'], spool: ['Spool', 's'], cd: ['Cooldown', 's'], em: ['EM signature', ''], hp: ['Health', ''] } },
  jd: { one: 'Jump module', many: 'Jump modules',
    goals: [['tune', 'Fastest tuning', 1], ['align', 'Fastest alignment', 1], ['fuelx', 'Least fuel', -1]],
    stats: { tune: ['Tuning rate', ''], align: ['Alignment rate', ''], fuelx: ['Fuel use', '×'], hp: ['Health', ''] } },
  radar: { one: 'Radar', many: 'Radars',
    goals: [['sens', 'Most sensitive', 1], ['aim', 'Longest aim assist', 1], ['hp', 'Toughest', 1]],
    stats: { sens: ['Sensitivity', '×'], aim: ['Aim-assist range', 'm'], em: ['EM signature', ''], hp: ['Health', ''] } },
  gun: { one: 'Gun', many: 'Guns', types: true,
    goals: [['dps', 'Most damage', 1], ['sus', 'Best sustained', 1], ['alpha', 'Hardest hit', 1], ['rng', 'Longest range', 1], ['vel', 'Fastest shots', 1]],
    stats: { dps: ['Damage', '/s'], sus: ['Sustained', '/s'], alpha: ['Per shot', ''], rof: ['Rate of fire', '/min'], rng: ['Range', 'm'], vel: ['Shot speed', 'm/s'] } },
  msl: { one: 'Missile', many: 'Missiles', types: true,
    goals: [['dmg', 'Most damage', 1], ['spd', 'Fastest', 1], ['lock', 'Quickest lock', -1], ['rng', 'Longest lock range', 1]],
    stats: { dmg: ['Damage', ''], spd: ['Speed', 'm/s'], lock: ['Lock time', 's'], rng: ['Lock range', 'm'] } },
  laser: { one: 'Mining laser', many: 'Mining lasers',
    goals: [['pwr', 'Most power', 1], ['res', 'Best on hard rocks', -1], ['inst', 'Steadiest', -1], ['win', 'Widest green zone', 1], ['slots', 'Most module slots', 1]],
    stats: { pwr: ['Power', ''], res: ['Resistance', '%'], inst: ['Instability', '%'], win: ['Green zone', '%'], slots: ['Module slots', ''], rng: ['Range', 'm'] } },
};
const ORDER = ['pp', 'cool', 'shld', 'qd', 'jd', 'radar', 'gun', 'msl', 'laser'];

let data = null, root = null, body = null, shipSel = null, auto = null;
const view = { ship: '', byHand: false, kind: 'shld', size: 1 };

async function load() {
  if (data) return data;
  const [l, m] = await Promise.all([api('/api/gamedata/loadout'), api('/api/gamedata/mining')]);
  const tied = new Set(l.tied || []);   // lasers that only fit one ship
  const lasers = (m.lasers || []).filter((x) => x.size >= 1 && !tied.has(x.key)).map((x) => {
    const mods = x.mods || {};
    return { n: x.name, mk: x.maker, s: x.size, pwr: x.pmax, res: mods.res || 0, inst: mods.inst || 0, win: mods.win || 0, slots: x.slots || 0, rng: x.range };
  });
  data = { meta: l.meta || {}, items: { ...l.items, laser: lasers }, ships: l.ships || {} };
  data.names = Object.keys(data.ships).sort((a, b) => a.localeCompare(b));
  return data;
}

function show(v) {
  if (v === undefined || v === null) return '–';
  const a = Math.abs(v);
  return a >= 100 ? Math.round(v).toLocaleString('en-US') : String(Math.round(v * 100) / 100);
}
const withUnit = (v, unit) => show(v) + (unit === '×' || unit === '%' ? unit : unit ? ' ' + unit : '');
const sameName = (a, b) => !!a && !!b && (a === b || a.startsWith(b + ' ') || b.startsWith(a + ' '));

// rank lists the components of one kind and size, best first for a goal.
function rank(kind, size, goal, type) {
  const [key, , dir] = goal;
  return (data.items[kind] || [])
    .filter((x) => x.s === size && x[key] !== undefined && (!type || x.t === type))
    .sort((a, b) => (b[key] - a[key]) * dir || (b.hp || 0) - (a.hp || 0) || a.n.localeCompare(b.n));
}
function sizesOf(kind) { return [...new Set((data.items[kind] || []).map((x) => x.s))].sort((a, b) => a - b); }

function facts(kind, x, skip) {
  const k = KINDS[kind];
  const out = [[x.c, x.g ? 'grade ' + x.g : ''].filter(Boolean).join(', '), x.k || '', x.t || '', x.mk || ''].filter(Boolean);
  for (const [key, [label, unit]] of Object.entries(k.stats)) {
    if (key !== skip && x[key] !== undefined) out.push(`${label} ${withUnit(x[key], unit)}`);
  }
  return out.join(' · ');
}

// "from 12,300 aUEC", "not in shops", or nothing when no prices were fetched.
function priceNote(x) {
  const p = cheapest('items', x.n);
  return p === null ? '' : p ? 'from ' + fmt.int(p) + ' aUEC' : 'not in shops';
}

// Everything known about one component, and where it is sold.
function openPart(kind, x, stock) {
  const k = KINDS[kind];
  const dl = h('dl', { class: 'kv' });
  const row = (label, v) => { if (v !== undefined && v !== null && v !== '') dl.append(h('dt', { text: label }), h('dd', { text: String(v) })); };
  row('Maker', x.mk);
  row('Size', x.s);
  row('Class', x.c);
  row('Grade', x.g);
  row('Kind', x.k);
  row('Damage type', x.t);
  for (const [key, [label, unit]] of Object.entries(k.stats)) if (x[key] !== undefined) row(label, withUnit(x[key], unit));
  openSheet({ title: x.n, wide: true,
    body: h('div', { class: 'stack' },
      h('div', { class: 'chips' }, h('span', { class: 'chip acc', text: `${k.one} · size ${x.s}` }), sameName(x.n, stock) ? h('span', { class: 'chip', text: 'Fitted as standard' }) : null),
      h('div', { class: 'mo-spec' }, h('div', null, h('h4', { text: 'Specs' }), dl), offersBlock('items', x.n)),
      h('p', { class: 'fine', text: `Specs from game data ${data.meta.patch || ''}. Balance patches change these numbers.` })) });
}

// One line of a component list: its name, its figures, the cheapest price.
function partRow(kind, x, stock, lead, figure) {
  return h('button', { type: 'button', class: 'mo-row', onclick: () => openPart(kind, x, stock) },
    lead || null,
    h('div', { class: 'grow' },
      h('div', { class: 't' }, x.n, sameName(x.n, stock) ? h('span', { class: 'chip lo-std', text: 'standard' }) : null),
      h('div', { class: 's', text: [facts(kind, x, figure && figure[0]), priceNote(x)].filter(Boolean).join(' · ') })),
    figure ? h('div', { class: 'num' }, show(x[figure[0]]), h('small', { text: figure[1] })) : null);
}

function openRanking(kind, size, stock, goalKey) {
  const k = KINDS[kind];
  let goal = k.goals.find((g) => g[0] === goalKey) || k.goals[0], type = '';
  const list = h('div', { class: 'mo-rows' });
  const goals = h('div', { class: 'seg lo-seg' }), types = h('div', { class: 'seg lo-seg' });
  const kindsOfDamage = k.types ? [...new Set((data.items[kind] || []).filter((x) => x.s === size && x.t).map((x) => x.t))].sort() : [];
  const draw = () => {
    clear(goals);
    for (const g of k.goals) goals.append(h('button', { type: 'button', class: g === goal ? 'on' : '', text: g[1], onclick: () => { goal = g; draw(); } }));
    clear(types);
    if (kindsOfDamage.length > 1) {
      for (const t of ['', ...kindsOfDamage]) types.append(h('button', { type: 'button', class: t === type ? 'on' : '', text: t || 'All', onclick: () => { type = t; draw(); } }));
    }
    types.hidden = kindsOfDamage.length < 2;
    clear(list);
    const rows = rank(kind, size, goal, type);
    if (!rows.length) list.append(h('div', { class: 'empty', text: 'Nothing of this size in the game data.' }));
    rows.forEach((x, i) => {
      const [, unit] = k.stats[goal[0]];
      list.append(partRow(kind, x, stock, h('div', { class: 'lo-n' + (i === 0 ? ' top' : ''), text: String(i + 1) }), [goal[0], unit || k.stats[goal[0]][0]]));
    });
  };
  draw();
  openSheet({ title: `${k.many}, size ${size}`, wide: true,
    body: h('div', { class: 'stack' }, goals, types, list,
      h('p', { class: 'fine', text: 'Ranked on the one figure you picked. Tap a part for all its specs and where to buy it. Parts tied to a single ship are left out.' })) });
}

function slotCard(kind, size, count, stock) {
  const k = KINDS[kind];
  const rows = h('div', { class: 'mo-rows' });
  let any = false;
  for (const g of k.goals) {
    const list = rank(kind, size, g, '');
    if (!list.length) continue;
    any = true;
    const best = list[0], ties = list.filter((x) => x[g[0]] === best[g[0]]).length - 1;
    const [, unit] = k.stats[g[0]];
    rows.append(h('button', { type: 'button', class: 'mo-row', onclick: () => openRanking(kind, size, stock, g[0]) },
      h('div', { class: 'grow' },
        h('div', { class: 's', text: g[1] }),
        h('div', { class: 't' }, best.n, ties > 0 ? h('span', { class: 'muted lo-tie', text: ` and ${ties} equal` }) : null,
          sameName(best.n, stock) ? h('span', { class: 'chip lo-std', text: 'standard' }) : null)),
      h('div', { class: 'num' }, show(best[g[0]]), h('small', { text: unit || k.stats[g[0]][0] }))));
  }
  if (!any) rows.append(h('div', { class: 'muted lo-none', text: 'No swappable parts of this size in the game data.' }));
  return h('div', { class: 'card stack lo-slot' },
    h('div', { class: 'lo-head' },
      h('b', { text: `${k.one} · size ${size}` }),
      count ? h('span', { class: 'chip', text: count === 1 ? '1 slot' : count + ' slots' }) : null),
    stock ? h('div', { class: 'muted lo-stock', text: 'Fitted as standard: ' + stock }) : null,
    rows);
}

function drawBody() {
  clear(body);
  const slots = view.ship && data.ships[view.ship];
  if (slots) {
    for (const [kind, size, count, stock] of slots) if (KINDS[kind]) body.append(slotCard(kind, size, count, stock));
  } else {
    const kind = KINDS[view.kind] ? view.kind : 'shld';
    const sizes = sizesOf(kind);
    if (!sizes.includes(view.size)) view.size = sizes[0];
    const pick = (label, cur, opts, set) => h('label', { class: 'lo-pick' }, h('span', { class: 'muted', text: label }),
      h('select', { class: 'select', onchange: (e) => { set(e.target.value); prefs.set('loadout.view', view); drawBody(); } },
        opts.map(([v, t]) => h('option', { value: v, text: t, selected: String(v) === String(cur) }))));
    body.append(
      h('div', { class: 'card mo-filter' },
        pick('Component', kind, ORDER.map((id) => [id, KINDS[id].many]), (v) => { view.kind = v; }),
        pick('Size', view.size, sizes.map((s) => [s, 'Size ' + s]), (v) => { view.size = Number(v); })),
      slotCard(kind, view.size, 0, ''));
    // The whole list for this kind and size, by name.
    const all = (data.items[kind] || []).filter((x) => x.s === view.size).sort((a, b) => a.n.localeCompare(b.n));
    if (all.length) {
      body.append(h('div', { class: 'card stack' },
        h('div', { class: 'lo-head' }, h('b', { text: `All ${KINDS[kind].many.toLowerCase()} · size ${view.size}` }), h('span', { class: 'chip', text: String(all.length) })),
        h('div', { class: 'mo-rows' }, all.map((x) => partRow(kind, x, '')))));
    }
  }

  body.append(h('p', { class: 'fine', text: `Best on paper, from game data ${data.meta.patch || ''}: not play-tested, and balance patches change the numbers. `
    + 'Gun slots show the gun size fitted as standard; a fixed mount can take one size larger than a gimbal. Tap a part for its specs and where to buy it.' }));
}

// The ship the game says you are in, matched to the game-data name.
function liveShip(f) {
  const name = f && f.vehicle && f.vehicle.state && f.vehicle.state.name;
  if (!name) return '';
  const low = name.toLowerCase();
  return data.names.filter((n) => n.toLowerCase() === low || n.toLowerCase().endsWith(' ' + low)).sort((a, b) => a.length - b.length)[0] || '';
}
function follow(f) {
  if (!data || !root || view.byHand) return;
  const s = liveShip(f);
  if (s && s !== view.ship) { view.ship = s; if (shipSel) shipSel.value = s; setAuto(); drawBody(); }
}
function setAuto() {
  if (!auto) return;
  auto.textContent = view.byHand ? 'Follow the ship I am in' : view.ship ? 'Following the ship you are in' : 'Sit in a ship and its slots show here';
  auto.disabled = !view.byHand;
}

function draw() {
  clear(root);
  shipSel = h('select', { class: 'select', onchange: (e) => { view.ship = e.target.value; view.byHand = true; prefs.set('loadout.view', view); setAuto(); drawBody(); } },
    h('option', { value: '', text: 'Any ship: browse by size' }),
    data.names.map((n) => h('option', { value: n, text: n, selected: n === view.ship })));
  auto = h('button', { type: 'button', class: 'btn small ghost', onclick: () => { view.byHand = false; prefs.set('loadout.view', view); setAuto(); follow(state.frame); } });
  body = h('div', { class: 'stack' });
  root.append(shopsBar(() => drawBody()), h('div', { class: 'card mo-filter' }, h('label', { class: 'lo-pick grow' }, h('span', { class: 'muted', text: 'Ship' }), shipSel), auto), body);
  setAuto();
  drawBody();
}

export default {
  id: 'loadout',
  title: 'Best components',
  blurb: 'The best part for every slot, ranked by what you want from it.',
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/><path d="M16.5 4l1 2.2 2.4.3-1.8 1.6.5 2.4-2.1-1.2-2.1 1.2.5-2.4-1.8-1.6 2.4-.3zM4 16.5h7M7.5 13v7"/></svg>',
  mount(el) {
    root = el;
    Object.assign(view, prefs.get('loadout.view', {}));
    el.append(h('div', { class: 'empty', text: 'Loading components…' }));
    load().then(() => {
      if (view.ship && !data.ships[view.ship]) { view.ship = ''; view.byHand = false; }
      draw();
      follow(state.frame);
      on('frame', follow);
    }).catch((e) => { clear(el); el.append(h('div', { class: 'empty' }, h('b', { text: 'Could not load the component list' }), e.message)); });
  },
  show(arg) {
    if (arg && arg.ship && !data) { view.ship = arg.ship; view.byHand = true; return; }
    if (arg && arg.ship && data && data.ships[arg.ship]) { view.ship = arg.ship; view.byHand = true; if (shipSel) shipSel.value = arg.ship; setAuto(); drawBody(); }
  },
};
