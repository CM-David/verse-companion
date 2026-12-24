// "More": a shelf of small tools. Each tool lives in its own file under
// ../more/ and is only built when it is first opened.
import { h, svg, clear, prefs, setText, on } from '../core.js';
import trip from '../more/trip.js';
import map from '../more/map.js';
import ships from '../more/ships.js';
import timers, { startTimerWatch } from '../more/timers.js';
import checklists from '../more/checklists.js';
import split from '../more/split.js';
import logbook from '../more/logbook.js';
import perf from '../more/perf.js';
import notes from '../more/notes.js';
import loadout from '../more/loadout.js';

const tools = [trip, map, ships, loadout, timers, checklists, split, logbook, perf, notes];
const byId = new Map(tools.map((t) => [t.id, t]));

let ctxRef = null, shelf = null, stage = null, stageTitle = null, stageBody = null, current = null;
const hints = new Map();

function open(id, arg) {
  const t = byId.get(id);
  if (!t) return close();
  if (current && current !== t) { current.el.hidden = true; if (current.hide) current.hide(); }
  if (!t.el) {
    t.el = h('div', { class: 'mo-tool' });
    stageBody.append(t.el);
    try { t.mount(t.el, toolCtx); } catch (e) { console.error(e); t.el.append(h('div', { class: 'empty' }, h('b', { text: 'This tool failed to open' }), e.message)); }
  }
  current = t;
  t.el.hidden = false;
  shelf.hidden = true;
  stage.hidden = false;
  setText(stageTitle, t.title);
  prefs.set('more.tool', id);
  if (t.show) t.show(arg);
}
function close() {
  if (current) { current.el.hidden = true; if (current.hide) current.hide(); }
  current = null;
  stage.hidden = true;
  shelf.hidden = false;
  prefs.set('more.tool', '');
  drawHints();
}
const toolCtx = {
  go(id, arg) { ctxRef.go(id, arg); },
  tool(id, arg) { open(id, arg); },
};

function drawHints() {
  for (const t of tools) {
    const el = hints.get(t.id);
    if (!el) continue;
    let text = '';
    try { text = t.hint ? t.hint() || '' : ''; } catch { text = ''; }
    setText(el, text);
    el.hidden = !text;
  }
}

export default {
  id: 'more',
  title: 'More',
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="3.5" width="7" height="7" rx="2"/><rect x="13.5" y="3.5" width="7" height="7" rx="2"/><rect x="3.5" y="13.5" width="7" height="7" rx="2"/><path d="M17 14v6M14 17h6"/></svg>',
  mount(root, ctx) {
    ctxRef = ctx;
    shelf = h('div', { class: 'mo-shelf' });
    for (const t of tools) {
      const hint = h('span', { class: 'chip acc mo-hint', hidden: true });
      hints.set(t.id, hint);
      shelf.append(h('button', { type: 'button', class: 'mo-tile', onclick: () => open(t.id) },
        h('span', { class: 'mo-ico' }, svg(t.icon)),
        h('span', { class: 'grow' }, h('b', { text: t.title }), h('span', { class: 'muted', text: t.blurb })),
        hint));
    }
    stageTitle = h('h2', { class: 'mo-title' });
    stageBody = h('div', { class: 'mo-body' });
    stage = h('div', { class: 'mo-stage', hidden: true },
      h('div', { class: 'row mo-head' },
        h('button', { type: 'button', class: 'btn small', onclick: close }, '‹ All tools'),
        stageTitle),
      stageBody);
    root.append(shelf, stage);
    const last = prefs.get('more.tool', '');
    if (last && byId.has(last)) open(last);
    setInterval(() => { if (!shelf.hidden && !root.hidden) drawHints(); }, 2000);
  },
  show(arg) {
    if (arg && typeof arg === 'object' && arg.tool) open(arg.tool, arg);
    else if (typeof arg === 'string') open(arg);
    else if (current && current.show) current.show();
    drawHints();
  },
  hide() { if (current && current.hide) current.hide(); },
  onFrame(f) { if (current && current.onFrame) current.onFrame(f); },
  onStatus(st) { if (current && current.onStatus) current.onStatus(st); },
};

// Timers must ring even when this screen was never opened.
let watching = false;
on('online', (up) => { if (up && !watching) { watching = true; startTimerWatch(); } });
