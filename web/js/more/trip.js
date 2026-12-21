// Quantum trip planner: straight-line distance between two places, and the
// time and fuel for a ship's standard quantum drive. Positions and drive
// figures come from the bundled game data; the result is an estimate.
import { h, clear, api, prefs, state, fmt, pickSheet, toast } from '../core.js';

let data = null;
async function load() {
  if (!data) {
    const [p, s] = await Promise.all([api('/api/gamedata/places'), api('/api/gamedata/ships')]);
    data = { systems: p.systems, places: p.places, jumps: p.jumps || [], ships: s.ships.filter((x) => x.qt && x.qt.speed), meta: p.meta };
    data.places.forEach((pl, i) => { pl.i = i; });
  }
  return data;
}

const KIND_RANK = { city: 0, planet: 1, moon: 2, station: 3, asteroids: 4, poi: 5, outpost: 6, star: 9 };
const KIND_MANY = { city: 'Cities', planet: 'Planets', moon: 'Moons', station: 'Stations and gateways', asteroids: 'Asteroid bases and clusters', poi: 'Points of interest', outpost: 'Outposts', star: 'Stars' };
const KIND_ONE = { city: 'City', planet: 'Planet', moon: 'Moon', station: 'Station', asteroids: 'Asteroids', poi: 'Point of interest', outpost: 'Outpost', star: 'Star' };

let root = null, fromI = -1, toI = -1, ship = null, shipByHand = false, lastHere = -1, lastShipName = '', pendingShip = '', pendingRoute = null;

function placeSub(p) {
  const parent = p.p >= 0 ? data.places[p.p] : null;
  return [KIND_ONE[p.k], parent && parent.k !== 'star' ? parent.n : null, data.systems[p.s]].filter(Boolean).join(' · ');
}
function metres(a, b) { return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) * 1000; }
function words(sec) {
  sec = Math.round(sec);
  if (sec < 60) return sec + ' s';
  const m = Math.floor(sec / 60), s = sec % 60;
  if (m < 60) return s ? `${m} min ${s} s` : `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

// route returns the legs between two places, hopping through jump gateways
// when they are in different systems. null when no link is known.
function route(a, b) {
  if (a.s === b.s) return [{ kind: 'qt', a, b, m: metres(a, b) }];
  const links = [];
  for (const j of data.jumps) {
    const pa = data.places[j.a], pb = data.places[j.b];
    links.push({ from: pa, to: pb }, { from: pb, to: pa });
  }
  const seen = new Set([a.s]);
  let queue = [{ s: a.s, path: [] }];
  while (queue.length) {
    const next = [];
    for (const q of queue) {
      if (q.s === b.s) {
        const legs = [];
        let at = a;
        for (const l of q.path) {
          if (at !== l.from) legs.push({ kind: 'qt', a: at, b: l.from, m: metres(at, l.from) });
          legs.push({ kind: 'jump', a: l.from, b: l.to });
          at = l.to;
        }
        if (at !== b) legs.push({ kind: 'qt', a: at, b, m: metres(at, b) });
        return legs;
      }
      for (const l of links) {
        if (l.from.s !== q.s || seen.has(l.to.s)) continue;
        seen.add(l.to.s);
        next.push({ s: l.to.s, path: [...q.path, l] });
      }
    }
    queue = next;
  }
  return null;
}
function legCost(leg, sh) {
  const q = sh.qt;
  return { secs: (q.spool || 0) + leg.m / q.speed, fuel: q.range ? leg.m * (q.fuel / q.range) : 0 };
}

async function pickPlace(title) {
  const items = data.places.filter((p) => p.q && p.k !== 'star')
    .sort((a, b) => a.s - b.s || KIND_RANK[a.k] - KIND_RANK[b.k] || a.n.localeCompare(b.n))
    .map((p) => ({ id: p.i, title: p.n, sub: placeSub(p), group: `${data.systems[p.s]} · ${KIND_MANY[p.k]}` }));
  const it = await pickSheet({ title, items, placeholder: 'Search places', empty: 'No place with that name.' });
  return it ? it.id : -1;
}
async function pickShip() {
  const items = data.ships.slice().sort((a, b) => (a.sp || 0) - (b.sp || 0) || a.n.localeCompare(b.n))
    .map((s) => ({ id: s.n, title: s.n, sub: `${(s.qt.speed / 1e6).toFixed(0)} Mm/s · tank ${fmt.int(s.qt.fuel)} · ${s.role}`, group: s.sp ? 'Special editions' : 'Ships' }));
  const it = await pickSheet({ title: 'Which ship?', items, placeholder: 'Search ships', empty: 'No ship with that name.' });
  return it ? data.ships.find((s) => s.n === it.id) : null;
}

// What the live feed says about where we are and what we fly (shown only on
// this tablet; nothing is sent anywhere).
function hereIndex(f) {
  const hier = (f && f.actor && f.actor.state && f.actor.state.location && f.actor.state.location.hierarchy) || [];
  for (let i = hier.length - 1; i >= 0; i--) {
    const name = (hier[i].displayName || '').toLowerCase();
    if (!name) continue;
    const hit = data.places.find((p) => p.q && p.n.toLowerCase() === name);
    if (hit) return hit.i;
  }
  return -1;
}
function liveShip(f) {
  const name = f && f.vehicle && f.vehicle.state && f.vehicle.state.name;
  if (!name) return null;
  const low = name.toLowerCase();
  return data.ships.find((s) => !s.sp && (s.n.toLowerCase() === low || s.n.toLowerCase().endsWith(' ' + low))) || null;
}

function pickRow(label, main, sub, onclick) {
  return h('button', { type: 'button', class: 'mo-pick', onclick },
    h('span', { class: 'label', text: label }),
    h('span', { class: 'grow' }, h('b', { text: main }), sub ? h('span', { class: 's', text: sub }) : null),
    h('span', { class: 'go', text: '›' }));
}

function draw() {
  if (!root || !data) return;
  clear(root);
  const from = data.places[fromI], to = data.places[toI];
  const here = hereIndex(state.frame);
  lastHere = here;

  const routeCard = h('div', { class: 'card stack' }, h('h3', { text: 'Route' }),
    pickRow('From', from ? from.n : 'Choose a starting point', from ? placeSub(from) : '', async () => { const i = await pickPlace('Where from?'); if (i >= 0) { fromI = i; save(); draw(); } }),
    pickRow('To', to ? to.n : 'Choose a destination', to ? placeSub(to) : '', async () => { const i = await pickPlace('Where to?'); if (i >= 0) { toI = i; save(); draw(); } }),
    h('div', { class: 'row wrap' },
      h('button', { type: 'button', class: 'btn small', disabled: !(from && to), onclick: () => { [fromI, toI] = [toI, fromI]; save(); draw(); } }, '⇅ Swap'),
      here >= 0 && here !== fromI ? h('button', { type: 'button', class: 'btn small', onclick: () => { fromI = here; save(); draw(); } }, `From where I am: ${data.places[here].n}`) : null));

  const shipCard = h('div', { class: 'card stack' }, h('h3', { text: 'Ship' }),
    pickRow('Ship', ship ? ship.n : 'Choose a ship', ship ? `Standard drive: ${(ship.qt.speed / 1e6).toFixed(0)} Mm/s, ${ship.qt.spool || '?'} s spool, quantum tank ${fmt.int(ship.qt.fuel)}` : 'Travel time depends on the quantum drive',
      async () => { const s = await pickShip(); if (s) { ship = s; shipByHand = true; save(); draw(); } }),
    h('p', { class: 'fine', text: 'Uses the drive the ship is sold with. A different drive changes speed and fuel use.' }));

  const result = h('div', { class: 'card stack' }, h('h3', { text: 'Estimate' }));
  if (!from || !to) {
    result.append(h('div', { class: 'empty', text: 'Pick a start and a destination to see distance, time and fuel.' }));
  } else if (from === to) {
    result.append(h('div', { class: 'empty', text: 'Start and destination are the same place.' }));
  } else {
    const legs = route(from, to);
    if (!legs) {
      result.append(h('div', { class: 'empty', text: 'No known jump link between these systems.' }));
    } else {
      let secs = 0, fuel = 0, m = 0, far = false;
      for (const l of legs) {
        if (l.kind !== 'qt') continue;
        m += l.m;
        if (ship) { const c = legCost(l, ship); l.cost = c; secs += c.secs; fuel += c.fuel; if (c.fuel > ship.qt.fuel) far = true; }
      }
      const jumps = legs.filter((l) => l.kind === 'jump').length;
      const stats = h('div', { class: 'mo-stats' },
        h('div', { class: 'mo-stat' }, h('div', { class: 'label', text: 'Quantum time' }), h('div', { class: 'v', text: ship ? words(secs) : '–' })),
        h('div', { class: 'mo-stat' }, h('div', { class: 'label', text: 'Distance' }), h('div', { class: 'v', text: fmt.dist(m) })),
        h('div', { class: 'mo-stat' }, h('div', { class: 'label', text: 'Quantum fuel' }), h('div', { class: 'v', text: ship ? fmt.int(fuel) : '–' }),
          ship ? h('div', { class: 'sub', text: `${Math.round((fuel / ship.qt.fuel) * 100)}% of a ${fmt.int(ship.qt.fuel)} tank` }) : null));
      result.append(stats);
      const chips = h('div', { class: 'chips' });
      if (!ship) chips.append(h('span', { class: 'chip warn', text: 'Choose a ship for time and fuel' }));
      else if (far) chips.append(h('span', { class: 'chip bad', text: 'A leg is longer than one tank: plan a refuel stop' }));
      else if (fuel > ship.qt.fuel) chips.append(h('span', { class: 'chip warn', text: 'Refuel on the way: the whole trip needs more than one tank' }));
      else chips.append(h('span', { class: 'chip ok', text: 'Within range on one tank' }));
      if (jumps) chips.append(h('span', { class: 'chip info', text: jumps === 1 ? '1 jump point' : jumps + ' jump points' }));
      result.append(chips);
      const list = h('div', { class: 'mo-legs' });
      legs.forEach((l, i) => {
        if (l.kind === 'jump') {
          list.append(h('div', { class: 'mo-leg jump' }, h('span', { class: 'n', text: i + 1 }),
            h('div', null, h('div', { class: 't', text: `Jump point to ${data.systems[l.b.s]}` }), h('div', { class: 's', text: `From ${l.a.n} to ${l.b.n}. You fly the tunnel by hand; not counted in the time.` })),
            h('div', { class: 'r', text: 'Jump' })));
        } else {
          list.append(h('div', { class: 'mo-leg' }, h('span', { class: 'n', text: i + 1 }),
            h('div', null, h('div', { class: 't', text: `${l.a.n} → ${l.b.n}` }), h('div', { class: 's', text: fmt.dist(l.m) + (l.cost ? ` · fuel ${fmt.int(l.cost.fuel)}` : '') })),
            h('div', { class: 'r' }, l.cost ? words(l.cost.secs) : '–', l.cost && l.cost.fuel > ship.qt.fuel ? h('small', { class: 'bad-t', text: 'too far in one go' }) : null)));
        }
      });
      result.append(list);
      result.append(h('p', { class: 'fine', text: 'Straight-line estimate: spool time plus cruising at the drive’s top speed. Real trips take a little longer (the drive speeds up and slows down, and you may have to route around a planet).' }));
    }
  }

  const near = h('div', { class: 'card' }, h('h3', { text: from ? `Closest to ${from.n}` : 'Closest places' }));
  if (from) {
    const list = data.places.filter((p) => p.q && p.s === from.s && p !== from && (p.k === 'city' || p.k === 'station' || p.k === 'planet' || p.k === 'moon') && !/^Comm Array/i.test(p.n))
      .map((p) => ({ p, m: metres(from, p) })).sort((a, b) => a.m - b.m).slice(0, 8);
    const rows = h('div', { class: 'mo-rows' });
    for (const x of list) {
      rows.append(h('button', { type: 'button', class: 'mo-row', onclick: () => { toI = x.p.i; save(); draw(); } },
        h('div', { class: 'grow' }, h('div', { class: 't', text: x.p.n }), h('div', { class: 's', text: placeSub(x.p) })),
        h('div', { class: 'num' }, fmt.dist(x.m), ship ? h('small', { text: words(legCost(x, ship).secs) }) : null)));
    }
    near.append(rows);
  } else {
    near.append(h('div', { class: 'empty', text: 'Pick a starting point to list what is close by.' }));
  }

  root.append(h('div', { class: 'cols' },
    h('div', { class: 'c5 stack' }, routeCard, shipCard),
    h('div', { class: 'c7 stack' }, result, near)),
  h('p', { class: 'fine', text: `Positions and drive figures: game data ${data.meta ? data.meta.patch : ''}.` }));
}

function applyRoute(r) {
  const find = (name) => { const hit = name ? data.places.find((x) => x.n === name && x.q) : null; return hit ? hit.i : -1; };
  const f = find(r.from), t = find(r.to);
  if (f >= 0) fromI = f;
  if (t >= 0) toI = t;
}
function save() {
  prefs.set('trip', { from: fromI >= 0 ? data.places[fromI].n : '', to: toI >= 0 ? data.places[toI].n : '', ship: ship ? ship.n : '', byHand: shipByHand });
}
function restore() {
  const p = prefs.get('trip', {});
  const find = (name) => { const hit = name ? data.places.find((x) => x.n === name && x.q) : null; return hit ? hit.i : -1; };
  fromI = find(p.from); toI = find(p.to);
  ship = p.ship ? data.ships.find((s) => s.n === p.ship) || null : null;
  shipByHand = !!p.byHand && !!ship;
}

export default {
  id: 'trip',
  title: 'Trip planner',
  blurb: 'Quantum travel time, distance and fuel between two places.',
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="5.5" cy="17.5" r="2.5"/><circle cx="18.5" cy="6.5" r="2.5"/><path d="M8 16.5c4-1 3.5-8 8-9"/></svg>',
  mount(el) {
    root = el;
    el.append(h('div', { class: 'empty', text: 'Loading the star map…' }));
    load().then(() => {
      restore();
      if (fromI < 0) { const here = hereIndex(state.frame); if (here >= 0) fromI = here; }
      if (!shipByHand) { const s = liveShip(state.frame); if (s) ship = s; }
      if (pendingShip) { const s = data.ships.find((x) => x.n === pendingShip); if (s) { ship = s; shipByHand = true; save(); } pendingShip = ''; }
      if (pendingRoute) { applyRoute(pendingRoute); pendingRoute = null; save(); }
      draw();
    }).catch((e) => { clear(el); el.append(h('div', { class: 'empty' }, h('b', { text: 'Could not load the star map' }), e.message)); });
  },
  // { ship: name } preselects a ship (used by the Ships tool);
  // { from: place, to: place } preselects an end of the route (used by the map).
  show(arg) {
    if (!arg) return;
    if (arg.from || arg.to) {
      if (!data) { pendingRoute = { from: arg.from || '', to: arg.to || '' }; return; }
      applyRoute(arg);
      save(); draw();
    }
    if (!arg.ship) return;
    if (!data) { pendingShip = arg.ship; return; }
    const s = data.ships.find((x) => x.n === arg.ship);
    if (s) { ship = s; shipByHand = true; save(); draw(); } else toast('That vehicle has no quantum drive.');
  },
  onFrame(f) {
    if (!data || !root) return;
    const here = hereIndex(f);
    const s = liveShip(f);
    const name = s ? s.n : '';
    let redraw = here !== lastHere;
    if (!shipByHand && s && name !== lastShipName) { ship = s; redraw = true; }
    lastShipName = name;
    if (redraw && !document.querySelector('#sheet-root .sheet')) draw();
  },
};
