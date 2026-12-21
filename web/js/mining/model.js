// Mining maths with no screen and no network in it, so it can be checked on
// its own. Everything here is an estimate built on community-extracted game
// data; the screens say so.

// How much laser power a rock soaks up per unit of mass (game data:
// DecayPerMass on every mineable rock).
export const DECAY_PER_MASS = 0.2;

// Up to this share of your full power counts as "comfortable".
export const COMFORT = 0.85;

export function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
// "-30" (percent) -> 0.7
export function pctFactor(p) { return 1 + (Number(p) || 0) / 100; }

// ---- scan signatures ---------------------------------------------------------

const FAMILY_ORDER = { ship: 0, salvage: 1, vehicle: 2, hand: 3, harvest: 4 };

// table: [{ sig, family, name, ... }]. A scan of several deposits of one kind
// reads as the base signature times how many there are.
export function decodeSignature(value, table, maxCount = 40) {
  const exact = [], near = [];
  value = Math.round(Number(value) || 0);
  if (value <= 0) return { exact, near };
  const tolerance = Math.max(45, value * 0.004);
  for (const e of table) {
    if (!(e.sig > 0)) continue;
    const q = value / e.sig;
    const n = Math.round(q);
    if (n >= 1 && n <= maxCount && n * e.sig === value) { exact.push({ entry: e, count: n }); continue; }
    for (const c of new Set([Math.floor(q), Math.ceil(q)])) {
      if (c < 1 || c > maxCount) continue;
      const diff = value - c * e.sig;
      if (diff !== 0 && Math.abs(diff) <= tolerance) near.push({ entry: e, count: c, diff });
    }
  }
  const fam = (m) => FAMILY_ORDER[m.entry.family] ?? 9;
  exact.sort((a, b) => a.count - b.count || fam(a) - fam(b) || a.entry.name.localeCompare(b.entry.name));
  near.sort((a, b) => Math.abs(a.diff) - Math.abs(b.diff) || a.count - b.count || fam(a) - fam(b));
  return { exact, near: near.slice(0, 4) };
}

// ---- lasers, modules, gadgets --------------------------------------------------

// A module's power multiplier counts toward breaking only when the game
// describes it as "Mining Laser Power". "Extraction Laser Power" only speeds
// up collecting the pieces afterwards.
export function miningPowerFactor(mod) {
  const pow = mod && mod.mods ? mod.mods.pow : undefined;
  if (pow === undefined || pow === null) return 1;
  const d = mod.desc || {};
  if ('Mining Laser Power' in d) return Number(pow) || 1;
  if ('Extraction Laser Power' in d) return 1;
  return Number(pow) || 1;
}
export function extractionPowerFactor(mod) {
  const d = (mod && mod.desc) || {};
  if (!('Extraction Laser Power' in d)) return 1;
  const v = parseFloat(d['Extraction Laser Power']);
  return v > 0 ? v / 100 : 1;
}

// One laser head with its modules. fitted: [{ mod, on }]; a module with
// on === false (an active module that is not fired) is left out.
export function laserStats(laser, fitted = []) {
  const lm = (laser && laser.mods) || {};
  const s = { pow: 1, ext: 1, res: pctFactor(lm.res), inst: pctFactor(lm.inst), win: pctFactor(lm.win), rate: pctFactor(lm.rate) };
  for (const f of fitted) {
    if (!f || !f.mod || f.on === false) continue;
    const m = f.mod.mods || {};
    s.pow *= miningPowerFactor(f.mod);
    s.ext *= extractionPowerFactor(f.mod);
    s.res *= pctFactor(m.res);
    s.inst *= pctFactor(m.inst);
    s.win *= pctFactor(m.win);
    s.rate *= pctFactor(m.rate);
  }
  s.pmax = (Number(laser && laser.pmax) || 0) * s.pow;
  s.pmin = (Number(laser && laser.pmin) || 0) * s.pow;
  s.extract = (Number(laser && laser.ext) || 0) * s.ext;
  return s;
}

// rock: { mass, res (percent as the scanner shows it), inst }
// lasers: [laserStats(...)] for every laser on the rock; gadget: record or null.
//
//   power     = sum of the lasers' full power
//   modifier  = every laser's resistance factor multiplied together, times the gadget's (once)
//   effective = rock resistance x modifier, kept between 0 and 100%
//   needed    = mass x 0.2 / (1 - effective)
export function breakCalc(rock, lasers, gadget) {
  let power = 0, minPower = 0, resFactor = 1, instFactor = 1;
  for (const l of lasers) { power += l.pmax; minPower += l.pmin; resFactor *= l.res; instFactor *= l.inst; }
  const g = (gadget && gadget.mods) || {};
  resFactor *= pctFactor(g.res);
  instFactor *= pctFactor(g.inst);
  const mass = Math.max(0, Number(rock.mass) || 0);
  const baseRes = clamp((Number(rock.res) || 0) / 100, 0, 1);
  const effRes = clamp(baseRes * resFactor, 0, 1);
  const needed = effRes >= 1 ? Infinity : mass * DECAY_PER_MASS / (1 - effRes);
  const pct = power > 0 ? needed / power : Infinity;
  const maxMass = power * (1 - effRes) / DECAY_PER_MASS;
  let verdict;
  if (!lasers.length || power <= 0) verdict = 'no-laser';
  else if (mass <= 0) verdict = 'no-rock';
  else if (effRes >= 1) verdict = 'impossible';
  else if (pct <= COMFORT) verdict = 'easy';
  else if (pct <= 1) verdict = 'tight';
  else verdict = 'short';
  const inst = Number(rock.inst) > 0 ? Number(rock.inst) * instFactor : null;
  return { power, minPower, resFactor, instFactor, baseRes, effRes, needed, pct, maxMass, verdict, inst, mass };
}

export function canBreak(r) { return r.verdict === 'easy' || r.verdict === 'tight'; }

// ---- suggestions ---------------------------------------------------------------

// setup: { lasers: [{ laser, fitted: [{mod,on}|null, ...] (one entry per slot) }], gadget }
// catalogue: { lasers, modules, gadgets }
// Returns changes that would lower the share of power needed, best first in
// each group. The caller turns them into words and applies them on a tap.
export function suggest(rock, setup, catalogue) {
  const statsOf = (ls) => ls.map((l) => laserStats(l.laser, l.fitted));
  const base = breakCalc(rock, statsOf(setup.lasers), setup.gadget);
  const out = [];
  if (!setup.lasers.length || !(base.mass > 0)) return { base, list: out };
  const better = (r) => r.pct < base.pct * 0.995 || (base.verdict === 'impossible' && r.verdict !== 'impossible');
  const push = (item, r) => { if (better(r)) out.push({ ...item, pct: r.pct, verdict: r.verdict, ok: canBreak(r) }); };

  // Fire the active modules that are fitted but switched off.
  if (setup.lasers.some((l) => l.fitted.some((f) => f && f.mod && f.mod.active && f.on === false))) {
    const ls = setup.lasers.map((l) => ({ laser: l.laser, fitted: l.fitted.map((f) => (f && f.mod ? { mod: f.mod, on: true } : f)) }));
    push({ kind: 'activate' }, breakCalc(rock, statsOf(ls), setup.gadget));
  }
  // A different gadget on the rock.
  for (const g of catalogue.gadgets) {
    if (setup.gadget && setup.gadget.key === g.key) continue;
    push({ kind: 'gadget', gadget: g }, breakCalc(rock, statsOf(setup.lasers), g));
  }
  // One more module in a free slot.
  setup.lasers.forEach((l, li) => {
    const slot = l.fitted.findIndex((f) => !f || !f.mod);
    if (slot < 0) return;
    for (const m of catalogue.modules) {
      const helps = miningPowerFactor(m) > 1 || (m.mods && m.mods.res < 0);
      if (!helps) continue;
      const ls = setup.lasers.map((x, i) => (i !== li ? x : { laser: x.laser, fitted: x.fitted.map((f, si) => (si === slot ? { mod: m, on: true } : f)) }));
      push({ kind: 'module', laserIndex: li, slot, mod: m }, breakCalc(rock, statsOf(ls), setup.gadget));
    }
  });
  // A different laser head of the same size.
  setup.lasers.forEach((l, li) => {
    for (const head of catalogue.lasers) {
      if (head.size !== l.laser.size || head.key === l.laser.key) continue;
      const fitted = l.fitted.filter((f) => f && f.mod).slice(0, head.slots);
      const ls = setup.lasers.map((x, i) => (i !== li ? x : { laser: head, fitted }));
      push({ kind: 'head', laserIndex: li, laser: head }, breakCalc(rock, statsOf(ls), setup.gadget));
    }
  });
  // More lasers like the strongest one already there.
  if (!canBreak(base) && base.verdict !== 'impossible') {
    const stats = statsOf(setup.lasers);
    let best = 0;
    stats.forEach((s, i) => { if (s.pmax > stats[best].pmax) best = i; });
    for (let n = 1; n <= 12; n++) {
      const r = breakCalc(rock, stats.concat(Array(n).fill(stats[best])), setup.gadget);
      if (canBreak(r)) { out.push({ kind: 'more', count: n, like: setup.lasers[best].laser, pct: r.pct, verdict: r.verdict, ok: true }); break; }
    }
  }
  const order = { activate: 0, gadget: 1, module: 2, head: 3, more: 4 };
  out.sort((a, b) => order[a.kind] - order[b.kind] || a.pct - b.pct);
  return { base, list: out };
}

// ---- haul --------------------------------------------------------------------------

// lines: [{ ore, scu }], prices: { oreName: price per SCU }
export function haulTotals(lines, prices) {
  let scu = 0, value = 0, unpriced = 0;
  const rows = lines.map((l) => {
    const amount = Math.max(0, Number(l.scu) || 0);
    const p = Number(prices && prices[l.ore]);
    const price = p > 0 ? p : null;
    const total = price ? amount * price : 0;
    scu += amount; value += total;
    if (!price && amount > 0) unpriced++;
    return { ...l, scu: amount, price, total };
  });
  return { rows, scu, value, unpriced };
}

// crew: [{ name, w }] where w is how many shares that person gets.
export function splitShares(total, crew) {
  const sum = crew.reduce((a, c) => a + Math.max(0, Number(c.w) || 0), 0);
  return crew.map((c) => ({ ...c, share: sum > 0 ? total * Math.max(0, Number(c.w) || 0) / sum : 0 }));
}

// ---- refinery ---------------------------------------------------------------------

// job: { start, end } in milliseconds.
export function jobState(job, now) {
  const total = Math.max(1, job.end - job.start);
  const left = Math.max(0, job.end - now);
  return { left, ratio: clamp(1 - left / total, 0, 1), done: now >= job.end };
}
