// Loads the mining data that ships with the helper and arranges it for the
// screens: rock types, the signature table, places and what spawns there.
import { api } from '../core.js';

export const TIER_RANK = { legendary: 5, epic: 4, rare: 3, uncommon: 2, common: 1, '': 0 };
export const TIER_LABEL = { legendary: 'Legendary', epic: 'Epic', rare: 'Rare', uncommon: 'Uncommon', common: 'Common', '': '' };

// How a deposit is mined. Rocks in space and on the ground share a family
// because the same ship lasers work on both.
export const FAMILY = {
  ship: { label: 'Ship mining', plural: 'Ship-mineable rocks', one: 'rock' },
  vehicle: { label: 'Ground vehicle', plural: 'Ground-vehicle deposits', one: 'deposit' },
  hand: { label: 'Hand tool', plural: 'Hand-mineable deposits', one: 'deposit' },
  salvage: { label: 'Salvage', plural: 'Salvage', one: 'wreck' },
  harvest: { label: 'Harvest', plural: 'Plants and cave finds', one: 'find' },
};
export const FAMILY_ORDER = ['ship', 'vehicle', 'hand', 'salvage', 'harvest'];
const ENV_FAMILY = { asteroid: 'ship', surface: 'ship', vehicle: 'vehicle', hand: 'hand' };

export const PLACE_TYPE = {
  planet: 'Planet', moon: 'Moon', belt: 'Asteroid belt', cluster: 'Asteroid cluster', lagrange: 'Lagrange point or asteroid base',
  cave: 'Cave', star: 'Open space', special: 'Derelict site', unknown: 'Other site',
};
// Filter buttons on the Where screen.
export const PLACE_GROUPS = [
  { id: 'all', label: 'All', types: null },
  { id: 'bodies', label: 'Planets and moons', types: ['planet', 'moon'] },
  { id: 'space', label: 'Belts and Lagrange points', types: ['belt', 'cluster', 'lagrange', 'star'] },
  { id: 'caves', label: 'Caves', types: ['cave'] },
  { id: 'other', label: 'Other', types: ['special', 'unknown'] },
];
const TYPE_ORDER = ['planet', 'moon', 'belt', 'cluster', 'star', 'lagrange', 'cave', 'special', 'unknown'];
const SYS_ORDER = ['Stanton', 'Pyro', 'Nyx'];

// Mining ships: laser hardpoints, the lasers they come with and their ore pods.
// Source: scunpacked-data (ships.json and ship-items.json, game 4.10.3):
// each ship's mining ports and the capacity of its ore pod item.
export const SHIPS = [
  { id: 'prospector', name: 'Prospector', maker: 'MISC', lasers: [{ size: 1, stock: 'Mining_Laser_GRIN_Arbor_S1' }], ore: 32, pods: '4 pods of 8 SCU' },
  { id: 'golem', name: 'Golem', maker: 'Drake', lasers: [{ size: 1, stock: 'Mining_Laser_DRAK_Golem_S1' }], ore: 32, pods: '2 pods of 16 SCU' },
  { id: 'mole', name: 'MOLE', maker: 'Argo', lasers: [{ size: 2, stock: 'Mining_Laser_GRIN_Arbor_S2' }, { size: 2, stock: 'Mining_Laser_GRIN_Arbor_S2' }, { size: 2, stock: 'Mining_Laser_GRIN_Arbor_S2' }], ore: 96, pods: '8 pods of 12 SCU' },
  { id: 'hyun', name: 'Hyun', maker: 'Gatac', lasers: [{ size: 1, stock: 'Mining_Laser_GRIN_Arbor_S1' }], ore: 32, pods: '4 pods of 8 SCU' },
];
// Ground vehicles only matter for how much they carry (same source).
export const HOLDS = [
  ...SHIPS.map((s) => ({ id: s.id, name: s.name, scu: s.ore, note: s.pods })),
  { id: 'roc', name: 'ROC', scu: 1.2, note: '1 ore pod' },
  { id: 'rocds', name: 'ROC-DS', scu: 3.4, note: '1 ore pod' },
];

// Refining methods as the game's own refinery screen rates them.
// Source: scunpacked-data labels.json, keys refinery_ui_ProcessingType_*_Details (game 4.10.3).
export const REFINING = [
  { name: 'Dinyx Solventation', yield: 'High', cost: 'Low', speed: 'Slowest', rank: 9 },
  { name: 'Ferron Exchange', yield: 'High', cost: 'Moderate', speed: 'Very slow', rank: 8 },
  { name: 'Pyrometric Chromalysis', yield: 'High', cost: 'High', speed: 'Slightly fast', rank: 4 },
  { name: 'Thermonatic Deposition', yield: 'Moderate', cost: 'Low', speed: 'Slow', rank: 7 },
  { name: 'Electrostarolysis', yield: 'Moderate', cost: 'Moderate', speed: 'Moderate', rank: 5 },
  { name: 'Gaskin Process', yield: 'Moderate', cost: 'High', speed: 'Fast', rank: 3 },
  { name: 'Kazen Winnowing', yield: 'Low', cost: 'Low', speed: 'Slightly slow', rank: 6 },
  { name: 'Cormack Method', yield: 'Low', cost: 'Moderate', speed: 'Very fast', rank: 2 },
  { name: 'XCR Reaction', yield: 'Low', cost: 'High', speed: 'Fastest', rank: 1 },
];

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

// The mining ship the player is sitting in, from the live vehicle name, or
// null. Used to pre-fill the Break screen; nothing is sent anywhere.
export function miningShipOf(frame) {
  const v = frame && frame.vehicle && frame.vehicle.state;
  if (!v) return null;
  const hay = norm(v.name) + ' ' + norm(v.className);
  return SHIPS.find((s) => hay.includes(norm(s.name))) || null;
}
// The live location as names, outermost first ("Stanton System", …, "Aberdeen").
export function placeNames(frame) {
  const s = frame && frame.actor && frame.actor.state;
  return ((s && s.location && s.location.hierarchy) || []).map((x) => x && x.displayName);
}
// Whether a signature-table entry is in a place's spawn tables.
export function spawnsAt(place, entry) {
  if (!place || !entry) return false;
  return place.variants.some((v) => (v[entry.family] || []).some((r) => entry.members.includes(r.name)));
}

function index(raw) {
  const D = { raw, meta: raw.meta || {}, decay: raw.decayPerMass || 0.2, ores: raw.ores || [], lasers: raw.lasers || [], modules: raw.modules || [], gadgets: raw.gadgets || [] };

  // Rock types: the asteroid and the surface version of one deposit count as one.
  const types = new Map();
  D.types = [];
  D.typeOfRock = [];
  (raw.rocks || []).forEach((r, i) => {
    const family = ENV_FAMILY[r.env] || 'ship';
    const id = family + ':' + r.name;
    let t = types.get(id);
    if (!t) {
      t = { id, name: r.name, sig: r.sig, tier: r.tier || '', family, envs: [], parts: r.parts || [], minEl: r.minEl || 0 };
      types.set(id, t);
      D.types.push(t);
    }
    if (!t.envs.includes(r.env)) t.envs.push(r.env);
    D.typeOfRock[i] = t;
  });
  D.typeById = types;

  // Ores: add tier, signature and the rock types that carry them.
  D.oreByName = new Map();
  for (const o of D.ores) {
    o.own = D.types.filter((t) => t.name === o.name);
    o.carriers = D.types.filter((t) => t.name !== o.name && t.parts.some((p) => p.ore === o.name));
    const main = o.own.find((t) => t.family === 'ship') || o.own[0] || null;
    o.main = main;
    o.tierX = o.tier || (main && main.tier) || '';
    o.sig = main ? main.sig : 0;
    o.families = [...new Set(o.own.map((t) => t.family))];
    o.known = o.own.length > 0 || o.carriers.length > 0;
    D.oreByName.set(norm(o.name), o);
    if (o.refined) D.oreByName.set(norm(o.refined), o);
  }
  D.findOre = (name) => D.oreByName.get(norm(name)) || D.oreByName.get(norm(String(name || '').replace(/\s*\((ore|raw)\)\s*$/i, ''))) || null;

  // Signature table for the scan decoder.
  const table = [];
  for (const t of D.types) if (t.family === 'ship' && t.sig > 0) table.push({ sig: t.sig, family: 'ship', name: t.name, tier: t.tier, type: t, members: [t.name] });
  for (const fam of ['vehicle', 'hand']) {
    const bySig = new Map();
    for (const t of D.types) if (t.family === fam && t.sig > 0) { if (!bySig.has(t.sig)) bySig.set(t.sig, []); bySig.get(t.sig).push(t); }
    for (const [sig, ts] of bySig) {
      table.push({ sig, family: fam, name: fam === 'vehicle' ? 'Ground-vehicle gem deposit' : 'Hand-mineable gem deposit', tier: '', types: ts, members: ts.map((t) => t.name).sort() });
    }
  }
  const otherBySig = new Map();
  for (const o of raw.others || []) {
    if (!(o.sig > 0)) continue;
    const fam = o.kind === 'salvageable' ? 'salvage' : 'harvest';
    const k = fam + ':' + o.sig;
    if (!otherBySig.has(k)) otherBySig.set(k, { sig: o.sig, family: fam, names: new Set() });
    otherBySig.get(k).names.add(o.name);
  }
  for (const g of otherBySig.values()) {
    const names = [...g.names].sort();
    let name;
    if (g.family === 'salvage') {
      const wrecks = names.filter((n) => n !== 'Wreckage');
      name = wrecks.length ? wrecks.map((n) => n + ' wreck').join(' or ') + (names.includes('Wreckage') ? ', or loose wreckage' : '') : 'Loose wreckage';
    } else name = 'Harvestable plant or cave find';
    table.push({ sig: g.sig, family: g.family, name, tier: '', members: names });
  }
  table.sort((a, b) => FAMILY_ORDER.indexOf(a.family) - FAMILY_ORDER.indexOf(b.family) || a.sig - b.sig);
  D.sigTable = table;

  // Places. The same name can come with several spawn tables (different
  // spots of one site); those become "variants" of one place.
  const pmap = new Map();
  D.places = [];
  for (const p of raw.places || []) {
    const key = p.sys + '|' + p.type + '|' + p.name;
    let pl = pmap.get(key);
    if (!pl) { pl = { id: D.places.length, sys: p.sys, type: p.type, name: p.name, variants: [], sigs: new Set() }; pmap.set(key, pl); D.places.push(pl); }
    const rows = new Map(); // family|name -> row
    for (const [kind, idx, share] of p.d || []) {
      let fam, name, type = null;
      if (kind === 'r') { type = D.typeOfRock[idx]; if (!type) continue; fam = type.family; name = type.name; }
      else { const o = (raw.others || [])[idx]; if (!o) continue; fam = o.kind === 'salvageable' ? 'salvage' : 'harvest'; name = o.name; }
      const k = fam + '|' + name;
      const row = rows.get(k) || { family: fam, name, type, share: 0 };
      row.share += share;
      rows.set(k, row);
    }
    const fams = {};
    for (const row of rows.values()) (fams[row.family] = fams[row.family] || []).push(row);
    for (const list of Object.values(fams)) {
      const total = list.reduce((a, r) => a + r.share, 0) || 1;
      for (const r of list) r.pct = r.share / total;
      list.sort((a, b) => b.share - a.share);
    }
    const sig = JSON.stringify(Object.entries(fams).map(([f, l]) => [f, l.map((r) => [r.name, Math.round(r.share * 1e4)])]));
    if (!pl.sigs.has(sig)) { pl.sigs.add(sig); pl.variants.push(fams); }
  }
  D.places.sort((a, b) => SYS_ORDER.indexOf(a.sys) - SYS_ORDER.indexOf(b.sys) || TYPE_ORDER.indexOf(a.type) - TYPE_ORDER.indexOf(b.type)
    || a.name.localeCompare(b.name, 'en', { numeric: true }));
  D.places.forEach((p, i) => { p.id = i; });
  D.systems = SYS_ORDER.filter((s) => D.places.some((p) => p.sys === s)).concat([...new Set(D.places.map((p) => p.sys))].filter((s) => !SYS_ORDER.includes(s)));

  // Where a rock type turns up: best share (of its own family) first.
  const spawnCache = new Map();
  D.spawnsOf = (type) => {
    if (!type) return [];
    if (spawnCache.has(type.id)) return spawnCache.get(type.id);
    const out = [];
    for (const pl of D.places) {
      let best = null;
      for (const v of pl.variants) {
        const row = (v[type.family] || []).find((r) => r.name === type.name);
        if (row && (!best || row.pct > best.pct)) best = row;
      }
      if (best) out.push({ place: pl, pct: best.pct, share: best.share, varies: pl.variants.length > 1 });
    }
    out.sort((a, b) => b.pct - a.pct || a.place.id - b.place.id);
    spawnCache.set(type.id, out);
    return out;
  };
  // The same list with equal neighbours folded together ("HUR L1, HUR L2 and 10 more").
  D.spawnGroups = (type) => {
    const groups = [];
    for (const s of D.spawnsOf(type)) {
      const pct = Math.round(s.pct * 1000) / 1000;
      const last = groups[groups.length - 1];
      if (last && last.sys === s.place.sys && last.type === s.place.type && last.pct === pct) last.places.push(s.place);
      else groups.push({ sys: s.place.sys, type: s.place.type, pct, places: [s.place] });
    }
    return groups;
  };
  // Find the place the player is at from the live location names
  // (outermost first). Used for a hint only.
  D.findPlace = (names) => {
    const list = (names || []).filter(Boolean);
    for (let i = list.length - 1; i >= 1; i--) {
      const n = norm(list[i]);
      if (!n) continue;
      const hit = D.places.find((p) => norm(p.name) === n) || D.places.find((p) => p.type === 'lagrange' && norm(p.name).length >= 4 && n.startsWith(norm(p.name)));
      if (hit) return hit;
    }
    return null;
  };

  D.laserByKey = new Map(D.lasers.map((l) => [l.key, l]));
  D.moduleByKey = new Map(D.modules.map((m) => [m.key, m]));
  D.gadgetByKey = new Map(D.gadgets.map((g) => [g.key, g]));
  return D;
}

let loading = null;
export function loadMining() {
  if (!loading) loading = api('/api/gamedata/mining').then(index).catch((e) => { loading = null; throw e; });
  return loading;
}
// For checks outside the app.
export { index as indexMining };
