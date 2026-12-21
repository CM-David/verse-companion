// Mining: decode scan signatures, check whether your lasers can crack a rock,
// look up ores and places, keep a list of what you are after, value a load and
// time refinery orders. The parts live in ../mining/.
import { h, clear, state, on, prefs, saved, subnav, toast } from '../core.js';
import { loadMining } from '../mining/data.js';
import { createScan } from '../mining/scan.js';
import { createBreak } from '../mining/breaker.js';
import { createOres } from '../mining/ores.js';
import { createWhere } from '../mining/where.js';
import { createTargets, addTarget, TARGETS_KEY, TARGETS_EMPTY } from '../mining/targets.js';
import { createHaul } from '../mining/haul.js';
import { createRefinery, startRefineryWatch } from '../mining/refinery.js';
import { createPadPanel } from '../pads.js';

// Each part is built the first time its tab is opened. A part returns
// { el, fill?, show?(arg), hide?(), onFrame?(f), onStatus?(s), onDoc?(doc), key?(event) }.
const TABS = [
  { id: 'scan', label: 'Scan', build: createScan },
  { id: 'break', label: 'Break', build: createBreak },
  { id: 'ores', label: 'Ores', build: createOres },
  { id: 'where', label: 'Where', build: createWhere },
  { id: 'targets', label: 'Targets', build: createTargets },
  { id: 'haul', label: 'Haul', build: createHaul },
  { id: 'refinery', label: 'Refinery', build: createRefinery },
];
const TAB = new Map(TABS.map((t) => [t.id, t]));
// Other words a link may use for a tab.
const TAB_NAMES = { breaker: 'break', ore: 'ores', place: 'where', places: 'where', target: 'targets', load: 'haul', refine: 'refinery', timers: 'refinery' };

// Laser loadouts and the current load, kept on the PC for every paired tablet:
//   mining = { v: 1, setup: { ships, gadget }, loadouts: [{ id, name, setup }], haul: { lines, crew, hold, costs, mode } }
// The target list (mine_targets), prices (mine_prices) and refinery timers
// (refinery) are documents of their own, looked after by their tabs.
const KIT_KEY = 'mining';
const KIT_EMPTY = { v: 1 };
const cleanKit = (v) => ({ ...(v && typeof v === 'object' && !Array.isArray(v) ? v : {}), v: 1 });

let ctx = null, nav = null, body = null;
let controls = null, pads = null;                  // the mining and scanning buttons, and the box they sit in
let controlsOpen = !!prefs.get('mn.controls', false);
let tab = prefs.get('mn.tab', 'scan');
if (!TAB.has(tab)) tab = 'scan';
const built = {};        // tab id -> { el, part, shown }
let ready = false;       // the game data and the saved kit are loaded
let visible = false;     // Mining is the screen that is showing
let pending = null;      // a link that arrived before the data
let kit = cleanKit(null);
let saving = Promise.resolve();
let readyJobs = 0;       // refinery orders waiting to be collected
let openTargets = 0;     // targets not ticked off yet

// What every part gets to work with.
const env = {
  D: null,                                   // the indexed game data
  ctx: { go(id, arg) { if (ctx) ctx.go(id, arg); } },
  go(id, arg) { setTab(id, arg); },          // open another mining tab
  addTarget,
  doc: {
    get: () => kit,
    // Changes go to the newest saved copy, one after another.
    patch(fn) {
      saving = saving.then(() => saved.update(KIT_KEY, KIT_EMPTY, (cur) => { const d = cleanKit(cur); fn(d); return d; }))
        .then((v) => { kit = cleanKit(v); })
        .catch((e) => { toast('Could not save: ' + e.message, 'bad'); });
      return saving;
    },
  },
};

// A part that throws must not take the other tabs with it.
function call(part, hook, arg) {
  if (typeof part[hook] !== 'function') return undefined;
  try { return part[hook](arg); } catch (e) { console.error(e); return undefined; }
}

function drawNav() {
  if (!nav) return;
  const label = (t) => (t.id === 'targets' && openTargets ? `Targets (${openTargets})` : t.id === 'refinery' && readyJobs ? `Refinery (${readyJobs} ready)` : t.label);
  const bar = subnav(TABS.map((t) => ({ id: t.id, label: label(t) })), tab, (id) => setTab(id, undefined, true));
  // Opens the ship's mining and scanning buttons above whichever tab is showing.
  bar.append(h('button', { type: 'button', class: 'mn-ctl' + (controlsOpen ? ' open' : ''), dataset: { role: 'controls' }, 'aria-pressed': String(controlsOpen), text: controlsOpen ? 'Controls ▴' : 'Controls ▾', onclick: toggleControls }));
  clear(nav).append(bar);
  const cur = nav.querySelector('button.on');
  if (cur && visible) cur.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function toggleControls() {
  controlsOpen = !controlsOpen;
  prefs.set('mn.controls', controlsOpen);
  if (controls) controls.hidden = !controlsOpen;
  if (controlsOpen && pads) pads.onFrame(state.frame);
  drawNav();
}

function build(id) {
  const el = h('div', { class: 'mn-tab', dataset: { tab: id }, hidden: true });
  let part = {};
  try {
    part = TAB.get(id).build(env);
    if (part.fill) el.classList.add('fill');
    el.append(part.el);
  } catch (e) {
    console.error(e);
    part = {};
    clear(el).append(h('div', { class: 'card empty mn-loading' }, h('b', { text: 'This tab failed to open' }), e.message));
  }
  body.append(el);
  return (built[id] = { el, part, shown: false });
}

function leave(id) {
  const b = built[id];
  if (!b) return;
  b.el.hidden = true;
  if (b.shown) { b.shown = false; call(b.part, 'hide'); }
}

// Shows a tab's part and hands it the link and the newest live data.
function enter(id, arg) {
  const b = built[id] || build(id);
  b.el.hidden = false;
  if (!visible) return;
  b.shown = true;
  call(b.part, 'show', arg);
  if (state.status) call(b.part, 'onStatus', state.status);
  call(b.part, 'onFrame', state.frame);
}

function setTab(id, arg, fromNav) {
  id = TAB_NAMES[id] || id;
  if (!TAB.has(id)) return;
  const prev = tab;
  tab = id;
  prefs.set('mn.tab', id);
  drawNav(); // always: the tab row redraws itself on a tap and would lose the Controls button
  if (!ready) { pending = { tab: id, arg }; return; }
  if (prev !== id) leave(prev);
  enter(id, arg);
}

// Links from other screens: { tab: 'targets' } opens a tab, { ore: 'Gold' }
// opens Ores on that ore, { place } opens Where and { value } decodes a
// signature. A bare tab name works too.
function readLink(arg) {
  if (typeof arg === 'string') arg = { tab: arg };
  if (!arg || typeof arg !== 'object') return null;
  let id = arg.tab ? String(arg.tab).toLowerCase() : arg.ore ? 'ores' : arg.place !== undefined ? 'where' : arg.value ? 'scan' : '';
  id = TAB_NAMES[id] || id;
  return TAB.has(id) ? { tab: id, arg } : null;
}

async function start() {
  clear(body).append(h('div', { class: 'card empty mn-loading' }, h('b', { text: 'Loading mining data…' }), 'Reading rocks, ores and places from the helper.'));
  let data, doc;
  try {
    [data, doc] = await Promise.all([loadMining(), saved.get(KIT_KEY, KIT_EMPTY)]);
  } catch (e) {
    clear(body).append(h('div', { class: 'card empty mn-loading' }, h('b', { text: 'Could not load the mining data' }), e.message,
      h('div', { style: { marginTop: '14px' } }, h('button', { class: 'btn', type: 'button', text: 'Try again', onclick: start }))));
    return;
  }
  env.D = data;
  kit = cleanKit(doc);
  clear(body);
  ready = true;
  // Another tablet changed the loadout or the load: tell the parts that keep one.
  saved.watch(KIT_KEY, KIT_EMPTY, (v) => { kit = cleanKit(v); for (const b of Object.values(built)) call(b.part, 'onDoc', kit); });
  saved.watch(TARGETS_KEY, TARGETS_EMPTY, (v) => {
    const n = (v && Array.isArray(v.list) ? v.list : []).filter((e) => e && typeof e === 'object' && e.name && !e.done).length;
    if (n !== openTargets) { openTargets = n; drawNav(); }
  });
  const link = pending;
  pending = null;
  setTab(link ? link.tab : tab, link ? link.arg : undefined);
}

// A keyboard, if there is one, types into the open tab's number pad.
function onKey(e) {
  if (!visible || !ready || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
  const b = built[tab];
  if (!b || typeof b.part.key !== 'function') return;
  const sheets = document.getElementById('sheet-root');
  if (sheets && sheets.childElementCount) return; // a sheet is open: the keys are its own
  const at = document.activeElement;
  if (at && at !== document.body) {
    if (at.matches('input, textarea, select, [contenteditable]')) return;
    if (e.key === 'Enter' || e.key === ' ' || e.key === 'Tab') return; // these belong to the focused button
  }
  if (call(b.part, 'key', e)) e.preventDefault();
}

// Refinery timers are watched from the start, on whatever screen you are, so
// the rail can show a dot and the "ready" message is not missed.
on('online', (up) => { if (up) startRefineryWatch(); });
if (state.online) startRefineryWatch();
on('badge', (b) => { if (b && b.id === 'mining' && (b.n || 0) !== readyJobs) { readyJobs = b.n || 0; drawNav(); } });

export default {
  id: 'mining',
  title: 'Mining',
  // A rough rock with cut faces.
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 16L7 7l6.5-3 6 4.5 1 7-5.5 4.5H7z"/><path d="M7 7l4.5 5.5 8-4M11.5 12.5L7 20M11.5 12.5l3.5 7.5"/></svg>',

  mount(root, c) {
    ctx = c;
    root.classList.add('fill', 'mn-root');
    nav = h('div', { class: 'mn-nav' });
    body = h('div', { class: 'mn-body' });
    pads = createPadPanel('mining');
    controls = h('div', { class: 'mn-controls', hidden: !controlsOpen }, pads.el);
    root.append(nav, controls, body);
    drawNav();
    document.addEventListener('keydown', onKey);
    start();
  },
  show(arg) {
    visible = true;
    const link = readLink(arg);
    if (!ready) { if (link) { pending = link; tab = link.tab; prefs.set('mn.tab', tab); drawNav(); } return; }
    if (link) setTab(link.tab, link.arg);
    else enter(tab);
  },
  hide() {
    visible = false;
    const b = built[tab];
    if (b && b.shown) { b.shown = false; call(b.part, 'hide'); }
  },
  // Live data only goes to the tab that is open.
  onFrame(f) {
    if (pads && controlsOpen) pads.onFrame(f);
    const b = built[tab];
    if (b && b.shown) call(b.part, 'onFrame', f);
  },
  onStatus(s) { const b = built[tab]; if (b && b.shown) call(b.part, 'onStatus', s); },
};
