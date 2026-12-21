// Blueprint data: loading the bundled game data, indexing it, and the small
// look-up tables and sums the Blueprints screens share.
import { api } from '../core.js';

export let db = null;      // filled by loadData()
let loading = null;
let ores = null;           // lower-case material name -> { ore, how, tier }
let oresLoading = null;

export function loadData() {
  if (!loading) {
    loading = api('/api/gamedata/blueprints').then((raw) => { db = index(raw); return db; })
      .catch((e) => { loading = null; throw e; });
  }
  return loading;
}

// The mining data only adds hints ("ship-mined ore"), so a failure here is quiet.
export function loadMining() {
  if (!oresLoading) {
    oresLoading = api('/api/gamedata/mining').then((m) => {
      const how = new Map();
      for (const r of m.rocks || []) {
        for (const p of r.parts || []) {
          if (!how.has(p.ore)) how.set(p.ore, new Set());
          how.get(p.ore).add(r.env === 'asteroid' || r.env === 'surface' ? 'ship' : r.env);
        }
      }
      const map = new Map();
      for (const o of m.ores || []) {
        const set = how.get(o.name) || new Set();
        const info = { ore: o.name, tier: o.tier || '', how: set.has('ship') ? 'ship' : set.has('vehicle') ? 'vehicle' : set.has('hand') ? 'hand' : '' };
        map.set(o.name.toLowerCase(), info);
        if (o.refined) map.set(o.refined.toLowerCase(), info);
      }
      ores = map;
      return true;
    }).catch(() => { oresLoading = null; return false; });
  }
  return oresLoading;
}

// What the mining data knows about a recipe material, or null.
export function oreInfo(name) {
  if (!ores) return null;
  return ores.get(String(name).toLowerCase().replace(/\s*\(ore\)$/, '')) || null;
}
const HOW_TEXT = { ship: 'Ship-mined ore', vehicle: 'Mined with a ground vehicle', hand: 'Hand-mined' };
export function howText(name) {
  const info = oreInfo(name);
  if (!info) return ores ? 'Not in the mining data' : '';
  const bits = [HOW_TEXT[info.how] || 'Source not in the mining data'];
  if (info.tier) bits.push(info.tier);
  if (info.ore.toLowerCase() !== String(name).toLowerCase().replace(/\s*\(ore\)$/, '')) bits.push('refined from ' + info.ore);
  return bits.join(' · ');
}

// ---- look-up tables -----------------------------------------------------------
// Location codes used by the contract data and the places they stand for.
// Checked against each code's "ResolvedLocations" and against starmap.json in
// StarCitizenWiki/scunpacked-data (patch 4.10.3): Stanton1 resolves to Hurston
// and its moons, Pyro2 to Monox, Pyro5 to Pyro V together with Pyro IV, Arial
// is a moon of Hurston and Levski sits in Nyx.
const PLACE = {
  Stanton: ['Stanton', ''], 'Stanton System': ['Stanton', ''],
  Stanton1: ['Stanton', 'Hurston'], Stanton2: ['Stanton', 'Crusader'], Stanton3: ['Stanton', 'ArcCorp'], Stanton4: ['Stanton', 'microTech'],
  Arial: ['Stanton', 'Arial (moon of Hurston)'],
  Pyro: ['Pyro', ''], 'Pyro System': ['Pyro', ''],
  Pyro1: ['Pyro', 'Pyro I'], Pyro2: ['Pyro', 'Monox'], Pyro3: ['Pyro', 'Bloom'], Pyro4: ['Pyro', 'Pyro IV'], Pyro5: ['Pyro', 'Pyro V and Pyro IV'], Pyro6: ['Pyro', 'Terminus'],
  Nyx: ['Nyx', ''], 'Nyx System': ['Nyx', ''], Levski: ['Nyx', 'Levski'],
};
const PLACE_BOTH = { StantonAndNyx: ['Stanton', 'Nyx'], StantonAndPyro: ['Stanton', 'Pyro'] };
export const SYSTEMS = ['Stanton', 'Pyro', 'Nyx'];

// Contract titles the game fills in when it creates the contract. From the
// "MissionTokens" of those contracts in scunpacked-data (patch 4.10.3).
const TITLE_FILL = {
  'Bit Zeros|[Contractor|RecoverItemTitle]': ['Bleeding Edge Tech', 'Turning the Tables', 'Upgrade Grab'],
  'Dead Saints|[Contractor|RecoverItemTitle]': ['Cleaning Up a Mess', 'Getting Our Gear Back', 'Stash Retrieval'],
};
const TOKEN_WORD = {
  Location: 'place', 'Location|Address': 'place', NearbyLocation: 'nearby place', DefendLocationWrapperLocation: 'place',
  TargetName: 'target', 'TargetName|Last': 'target', Ship: 'ship',
};
// Ship components are graded A to D in the game; the data stores 1 to 4.
const GRADE = { 1: 'A', 2: 'B', 3: 'C', 4: 'D' };
const GRADED = new Set(['Coolers', 'Power plants', 'Quantum drives', 'Radars', 'Shields']);
const SHIP_GEAR = new Set(['Ship weapons', 'Coolers', 'Power plants', 'Quantum drives', 'Radars', 'Shields', 'Mining gear', 'Salvage and tractor']);
const WEIGHTS = new Set(['Heavy', 'Medium', 'Light', 'Small', 'Large']);

// ---- words --------------------------------------------------------------------
export function norm(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ''); }

export function craftTime(sec) {
  sec = Math.round(sec || 0);
  if (!sec) return '';
  if (sec < 60) return sec + ' s';
  const hh = Math.floor(sec / 3600), mm = Math.floor((sec % 3600) / 60), ss = sec % 60;
  if (hh) return mm ? `${hh} h ${mm} min` : `${hh} h`;
  return ss ? `${mm} min ${ss} s` : `${mm} min`;
}

export function amountText(amount, unit) {
  if (unit === 'scu') return (amount >= 10 ? amount.toFixed(1) : amount.toFixed(2)).replace(/\.?0+$/, '') + ' SCU';
  return Math.round(amount) + (Math.round(amount) === 1 ? ' piece' : ' pieces');
}

function splitCamel(s) { return s.replace(/([a-z])([A-Z])/g, '$1 $2'); }

function tidyTitle(m) {
  const fill = TITLE_FILL[m.giver + '|' + m.t];
  if (fill) return { title: fill.join(' / '), note: 'Shows up under one of these names.' };
  let t = m.t;
  if (t.includes('_') && !t.includes(' ')) {
    // No real title in the data, only the game's working name.
    const parts = t.split('_');
    if (norm(parts[0]) === norm(m.giver)) parts.shift();
    return { title: parts.map(splitCamel).join(' – '), note: 'The data has no proper title for this one; this is the game’s working name.' };
  }
  t = t.replace(/\[([^\]]*)\]/g, (_, k) => '(' + (TOKEN_WORD[k] || '…') + ')');
  return { title: t, note: '' };
}

// ---- indexing -----------------------------------------------------------------
function index(raw) {
  const bps = raw.bps || [], pools = raw.pools || [], missions = raw.missions || [];
  const out = { bps, pools, missions, meta: raw.meta || {}, byId: new Map(), byNorm: new Map(), cats: [], givers: [], kinds: [] };

  // contracts: tidy titles, places, and which blueprints each can award
  const poolMissions = pools.map(() => []);
  missions.forEach((m, i) => {
    m.i = i;
    const tt = tidyTitle(m);
    m.title = tt.title;
    m.titleNote = tt.note;
    const bySys = new Map();
    const put = (sys, body) => { if (!bySys.has(sys)) bySys.set(sys, new Set()); if (body) bySys.get(sys).add(body); };
    for (const code of [...(m.loc || []), ...(m.sys || [])]) {
      if (PLACE_BOTH[code]) { for (const s of PLACE_BOTH[code]) put(s, ''); continue; }
      const p = PLACE[code];
      if (p) put(p[0], p[1]); else put('Other', code);
    }
    m.systems = [...bySys.keys()];
    m.where = [...bySys].map(([sys, bodies]) => (bodies.size ? `${sys}: ${[...bodies].join(', ')}` : sys)).join(' · ');
    const set = new Set();
    for (const [p] of m.pools || []) {
      if (!poolMissions[p]) continue;
      poolMissions[p].push(i);
      for (const b of pools[p]) set.add(b);
    }
    m.bps = [...set];
    m.hay = (m.title + ' ' + m.t + ' ' + m.giver + ' ' + m.kind + ' ' + m.rank + ' ' + m.where).toLowerCase();
  });
  out.poolMissions = poolMissions;

  // blueprints
  for (const b of bps) {
    b.n = String(b.n || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
    if (!b.n || b.n.includes('PLACEHOLDER')) {
      // The game data has no name for this one; describe it from its id.
      const toks = b.id.replace(/^BP_CRAFT_/, '').replace(/_SCItem$/i, '').split('_');
      b.n = `Unnamed ${b.c.toLowerCase().replace(/s$/, '')} (${toks[toks.length - 1]})`;
    }
  }
  const nameCount = new Map();
  for (const b of bps) nameCount.set(b.n, (nameCount.get(b.n) || 0) + 1);
  const dupGroups = new Map();
  bps.forEach((b, i) => {
    b.i = i;
    out.byId.set(b.id, b);
    const k = norm(b.n);
    if (!out.byNorm.has(k)) out.byNorm.set(k, []);
    out.byNorm.get(k).push(b);
    if (nameCount.get(b.n) > 1) { if (!dupGroups.has(b.n)) dupGroups.set(b.n, []); dupGroups.get(b.n).push(b); }

    b.parts = flatten(b);
    const ms = new Set();
    for (const p of b.pools || []) for (const mi of poolMissions[p] || []) ms.add(mi);
    b.missions = [...ms];
    const size = SHIP_GEAR.has(b.c) ? (/_S0?(\d{1,2})(?:_|$)/.exec(b.id) || [])[1] : '';
    b.size = size && size !== '0' ? 'Size ' + size : '';
    b.grade = GRADED.has(b.c) && GRADE[b.g] ? 'Grade ' + GRADE[b.g] : '';
    b.weight = WEIGHTS.has(b.st) ? b.st : '';
    b.time = craftTime(b.ct);
    const givers = new Set(b.missions.map((mi) => missions[mi].giver));
    b.hay = [b.n, b.c, b.weight, b.size, b.grade, ...b.parts.map((p) => p.ing.name), ...givers, b.def ? 'known from the start default' : ''].join(' ').toLowerCase();
  });
  // Tell blueprints with the same name apart by what differs in their ids.
  for (const group of dupGroups.values()) {
    const toks = group.map((b) => b.id.replace(/^BP_CRAFT_/, '').replace(/_SCItem$/i, '').split('_'));
    const common = toks[0].filter((t) => toks.every((l) => l.includes(t)));
    group.forEach((b, gi) => { b.variant = toks[gi].filter((t) => !common.includes(t)).join(' ') || String(gi + 1); });
  }
  out.sorted = [...bps].sort((a, b) => a.n.localeCompare(b.n, 'en', { numeric: true, sensitivity: 'base' }) || a.id.localeCompare(b.id));
  out.sorted.forEach((b, i) => { b.rank = i; });

  const count = (key, list) => {
    const mcount = new Map();
    for (const x of list) mcount.set(x[key] || '', (mcount.get(x[key] || '') || 0) + 1);
    return [...mcount].map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
  };
  out.cats = count('c', bps);
  out.givers = count('giver', missions);
  out.kinds = count('kind', missions).filter((k) => k.name);
  return out;
}

// Turns a recipe into a flat list of parts. Each part has one ingredient and
// the stats its quality changes. A few recipes let you pick k of n parts.
function flatten(bp) {
  const parts = [];
  let choiceId = 0;
  const walk = (g, choice) => {
    const kids = g.c || [];
    const groups = kids.filter((k) => Array.isArray(k.c));
    if (groups.length) {
      const ch = g.k && g.k < groups.length ? { id: ++choiceId, k: g.k, n: groups.length } : choice;
      for (const sub of groups) walk(sub, ch);
    }
    for (const leaf of kids) {
      if (leaf.r === undefined && leaf.i === undefined) continue;
      const res = leaf.r !== undefined;
      parts.push({
        name: g.n && !g.n.includes('PLACEHOLDER') ? g.n : 'Unnamed part',
        mods: (g.m || []).map(cleanMod),
        ing: { name: res ? leaf.r : leaf.i, unit: res ? 'scu' : 'items', q: Number(leaf.q) || 0, mq: Number(leaf.mq) || 0 },
        choice,
      });
    }
  };
  for (const g of bp.req || []) walk(g, null);
  return parts;
}

// One stat change: { n, s: [[qualityFrom, qualityTo, valueAtStart, valueAtEnd]…] }.
// Most are multipliers (0.9 = 10% less). Where the data file has no values the
// change is a whole-number step instead ("Power Pips"): in the game data those
// run -1/0/+1, -2…+2 or -3…+3 across 3, 5 or 7 quality bands, centred on the
// middle band (checked against all 150 of them in scunpacked-data 4.10.3).
function cleanMod(m) {
  const segs = (m.s || []).map((s) => s.slice());
  const add = segs.length > 0 && segs.every((s) => s[2] === null || s[2] === undefined);
  let odd = false;
  if (add) {
    const mid = (segs.length - 1) / 2;
    segs.forEach((s, i) => { s[2] = i - mid; s[3] = i - mid; });
  } else {
    for (const s of segs) {
      // The game data has a slip for a few armour parts (9 where 0.9 fits the pattern).
      for (const k of [2, 3]) if (s[k] > 4) { s[k] = s[k] / 10; odd = true; }
    }
  }
  return { n: m.n, s: segs, add, odd };
}

// ---- quality sums ---------------------------------------------------------------
export function modAt(mod, q) {
  const segs = mod.s;
  if (!segs.length) return mod.add ? 0 : 1;
  if (q <= segs[0][0]) return segs[0][2];
  for (let i = 0; i < segs.length; i++) {
    const [a, b, v0, v1] = segs[i];
    if (q <= b) {
      if (q < a) return v0;            // in the gap between two bands
      return b > a ? v0 + (v1 - v0) * ((q - a) / (b - a)) : v1;
    }
  }
  return segs[segs.length - 1][3];
}
export function modEnds(mod) { return [modAt(mod, 0), modAt(mod, 1000)]; }

function pctText(p) {
  if (Math.abs(p) < 0.05) return 'no change';
  const a = Math.abs(p);
  return (p > 0 ? '+' : '−') + (Math.abs(a - Math.round(a)) < 0.05 ? String(Math.round(a)) : a.toFixed(1)) + '%';
}
function stepText(v) { return v === 0 ? 'no change' : (v > 0 ? '+' : '−') + Math.abs(v); }
export function valueText(v, add) { return add ? stepText(Math.round(v)) : pctText((v - 1) * 100); }
// tone: 'ok' when the value sits on the high-quality side, 'bad' on the low side.
function toneOf(v, lo, hi, add) {
  const base = add ? 0 : 1;
  if (Math.abs(v - base) < 0.0005) return '';
  if (hi !== base && Math.sign(v - base) === Math.sign(hi - base)) return 'ok';
  if (lo !== base && Math.sign(v - base) === Math.sign(lo - base)) return 'bad';
  return '';
}
export function effect(mod, q) {
  const v = modAt(mod, q), [lo, hi] = modEnds(mod);
  return { text: valueText(v, mod.add), tone: toneOf(v, lo, hi, mod.add), fixed: Math.abs(hi - lo) < 0.0005, range: `${valueText(lo, mod.add)} to ${valueText(hi, mod.add)}` };
}
// The overall change per stat when several parts touch the same one.
// Multipliers are multiplied together and steps are added up.
export function combined(parts, qOf, used) {
  const stats = new Map();
  parts.forEach((p, i) => {
    if (used && !used(p, i)) return;
    for (const m of p.mods) {
      const [lo, hi] = modEnds(m), v = modAt(m, qOf(i));
      const s = stats.get(m.n) || { n: m.n, add: m.add, v: m.add ? 0 : 1, lo: m.add ? 0 : 1, hi: m.add ? 0 : 1, parts: 0 };
      if (m.add) { s.v += v; s.lo += lo; s.hi += hi; } else { s.v *= v; s.lo *= lo; s.hi *= hi; }
      s.parts++;
      stats.set(m.n, s);
    }
  });
  return [...stats.values()].map((s) => ({ n: s.n, text: valueText(s.v, s.add), tone: toneOf(s.v, s.lo, s.hi, s.add), fixed: Math.abs(s.hi - s.lo) < 0.0005, parts: s.parts, range: `${valueText(s.lo, s.add)} to ${valueText(s.hi, s.add)}` }));
}

// ---- names and facts --------------------------------------------------------------
export function bpFacts(bp, withTime = true) {
  return [bp.c, bp.weight, bp.size, bp.grade, withTime ? bp.time : ''].filter(Boolean).join(' · ');
}
export function sourceText(bp) {
  if (bp.def) return 'known from the start';
  const n = bp.missions.length;
  return n ? (n === 1 ? '1 contract' : n + ' contracts') : '';
}

// ---- where a blueprint comes from ----------------------------------------------------
// Each contract lists reward pools with a chance; a pool holds several
// blueprints. How the game picks inside a pool is not in the data, so "share"
// assumes an even pick.
export function missionsFor(bp) {
  const list = bp.missions.map((mi) => {
    const m = db.missions[mi];
    let miss = 1, size = 0, chance = 0;
    for (const [p, c] of m.pools) {
      const pool = db.pools[p];
      if (!pool || !pool.includes(bp.i)) continue;
      miss *= 1 - c / pool.length;
      if (!size || pool.length < size) size = pool.length;
      chance = Math.max(chance, c);
    }
    return { m, p: 1 - miss, size, chance };
  });
  return list.sort((a, b) => b.p - a.p || (a.m.ri || 0) - (b.m.ri || 0) || a.m.title.localeCompare(b.m.title));
}
export function oddsText(o) {
  if (o.size <= 1) return o.chance >= 1 ? 'Always' : Math.round(o.chance * 100) + '% chance';
  const share = `1 of ${o.size}`;
  return o.chance >= 1 ? share : `${share} · ${Math.round(o.chance * 100)}% chance`;
}
export function rankText(m) { return m.rank ? m.rank : 'no rank listed'; }

// ---- materials for a wish list ---------------------------------------------------------
// wanted: [[blueprint, quantity]…]. Returns one row per material.
// Where a recipe lets you choose between parts, the smallest ones are counted.
export function materialsFor(wanted) {
  const rows = new Map();
  let choices = false;
  for (const [bp, qty] of wanted) {
    const pick = [];
    const byChoice = new Map();
    for (const p of bp.parts) {
      if (!p.choice) { pick.push(p); continue; }
      if (!byChoice.has(p.choice.id)) byChoice.set(p.choice.id, { k: p.choice.k, list: [] });
      byChoice.get(p.choice.id).list.push(p);
    }
    for (const c of byChoice.values()) {
      choices = true;
      pick.push(...c.list.slice().sort((a, b) => a.ing.q - b.ing.q).slice(0, c.k));
    }
    for (const p of pick) {
      const key = p.ing.unit + '|' + p.ing.name;
      const r = rows.get(key) || { name: p.ing.name, unit: p.ing.unit, amount: 0, mq: 0, uses: new Map() };
      r.amount += p.ing.q * qty;
      if (p.ing.mq > 1) r.mq = Math.max(r.mq, p.ing.mq);
      r.uses.set(bp.id, { bp, qty });
      rows.set(key, r);
    }
  }
  const list = [...rows.values()].map((r) => {
    const info = oreInfo(r.name);
    const amount = r.unit === 'scu' ? Math.ceil(r.amount * 100 - 1e-6) / 100 : Math.ceil(r.amount - 1e-6);
    return { ...r, amount, uses: [...r.uses.values()], how: info ? info.how : '', sendName: info ? info.ore : r.name };
  });
  const order = { ship: 0, vehicle: 1, hand: 2, '': 3 };
  list.sort((a, b) => order[a.how] - order[b.how] || a.name.localeCompare(b.name));
  return { rows: list, choices };
}

// ---- matching names from the game log ------------------------------------------------
// The helper passes on the name from a "Received Blueprint" notification. Its
// exact wording is not certain, so the match ignores case, punctuation and
// the word "blueprint".
export function matchReceived(name) {
  if (!db) return [];
  const words = String(name || '').replace(/blueprints?/ig, ' ').replace(/^\s*(received|new)\b/i, ' ');
  const k = norm(words);
  if (!k) return [];
  if (db.byNorm.has(k)) return db.byNorm.get(k);
  if (k.length < 5) return [];
  // otherwise accept it only when exactly one blueprint name fits inside it (or the other way round)
  const hits = [];
  for (const [key, list] of db.byNorm) {
    if (key.length >= 5 && (k.includes(key) || key.includes(k))) hits.push([key, list]);
  }
  if (hits.length === 1) return hits[0][1];
  // several fit: prefer the longest name that is fully contained in what the game said
  const inside = hits.filter(([key]) => k.includes(key)).sort((a, b) => b[0].length - a[0].length);
  if (inside.length && (inside.length === 1 || inside[0][0].length > inside[1][0].length)) return inside[0][1];
  return [];
}
