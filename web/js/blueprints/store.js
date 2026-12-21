// What you own and want: one saved doc on the PC, shared by every paired
// tablet.  blueprints = { v: 1, owned: { [id]: 1 }, wanted: { [id]: quantity } }
import { saved, toast, uid } from '../core.js';

const EMPTY = { v: 1, owned: {}, wanted: {} };
export const mine = { owned: {}, wanted: {}, ready: false };
const subs = new Set();
let started = false;
let chain = Promise.resolve();

function clean(doc) {
  const d = doc && typeof doc === 'object' ? doc : {};
  return { ...d, v: 1, owned: d.owned && typeof d.owned === 'object' ? d.owned : {}, wanted: d.wanted && typeof d.wanted === 'object' ? d.wanted : {} };
}
function tell() { for (const fn of [...subs]) { try { fn(); } catch (e) { console.error(e); } } }

// onMine calls fn whenever the owned / wanted marks change (here or on another tablet).
export function onMine(fn) { subs.add(fn); return () => subs.delete(fn); }

export function startMine() {
  if (started) return;
  started = true;
  saved.watch('blueprints', EMPTY, (v) => {
    const d = clean(v);
    mine.owned = d.owned;
    mine.wanted = d.wanted;
    mine.ready = true;
    tell();
  });
}

export function isOwned(bp) { return !!(bp.def || mine.owned[bp.id]); }
export function wantQty(bp) { return Math.max(0, Math.floor(Number(mine.wanted[bp.id]) || 0)); }

// change applies fn to our copy straight away so the screen reacts at once,
// then to the newest saved copy, one change after another.
function change(fn) {
  const local = { owned: { ...mine.owned }, wanted: { ...mine.wanted } };
  fn(local);
  mine.owned = local.owned;
  mine.wanted = local.wanted;
  tell();
  chain = chain.then(() => saved.update('blueprints', EMPTY, (doc) => { const d = clean(doc); fn(d); return d; }))
    .catch((e) => toast('Could not save: ' + e.message, 'bad'));
  return chain;
}

export function setOwned(ids, on) {
  return change((d) => { for (const id of ids) { if (on) d.owned[id] = 1; else delete d.owned[id]; } });
}
export function setWanted(id, qty) {
  qty = Math.max(0, Math.min(99, Math.floor(qty)));
  return change((d) => { if (qty) d.wanted[id] = qty; else delete d.wanted[id]; });
}

// Hands the materials list to the Mining screen. Only entries that came from
// Blueprints before are replaced; everything else in the list is left alone.
//   mine_targets = { v: 1, list: [{ id, name, amount, unit, note, src, done }] }
export async function sendTargets(rows) {
  await saved.update('mine_targets', { v: 1, list: [] }, (doc) => {
    const d = doc && typeof doc === 'object' ? doc : {};
    const list = Array.isArray(d.list) ? d.list : [];
    const old = new Map(list.filter((e) => e && e.src === 'blueprints').map((e) => [e.unit + '|' + e.name, e]));
    const fresh = rows.map((r) => {
      const prev = old.get(r.unit + '|' + r.name);
      return {
        id: prev ? prev.id : uid(), name: r.name, amount: r.amount, unit: r.unit, note: r.note, src: 'blueprints',
        done: !!(prev && prev.done && Number(prev.amount) >= r.amount),
      };
    });
    return { ...d, v: 1, list: [...list.filter((e) => !e || e.src !== 'blueprints'), ...fresh] };
  });
}
