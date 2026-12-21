// Blueprints: every crafting recipe in the bundled game data – what it needs,
// what material quality changes, which contracts award it – plus what you own
// and what you are after. The parts live in ../blueprints/.
import { h, clear, state, on, emit, prefs, subnav, toast } from '../core.js';
import { db, loadData } from '../blueprints/data.js';
import { mine, startMine, onMine } from '../blueprints/store.js';
import { onLayoutChange } from '../blueprints/ui.js';
import { closeSheets } from '../blueprints/detail.js';
import { browseTab } from '../blueprints/browse.js';
import { missionsTab } from '../blueprints/missions.js';
import { myListTab, receivedTab, noteReceived, receivedLists, hasReceivedNames } from '../blueprints/mylist.js';

const BUILD = { browse: browseTab, missions: missionsTab, mine: myListTab, got: receivedTab };
let ctx = null, nav = null, body = null;
let tab = prefs.get('bp.tab', 'browse');
if (!BUILD[tab]) tab = 'browse';
const built = {};            // tab id -> { el, refresh, layout, … }
const stale = new Set();     // tabs to refresh when next shown
let ready = false;           // game data loaded and tabs can be built
let pending = null;          // a deep link that arrived before the data
let waiting = 0;             // received blueprints waiting for a tap

const env = {
  go(id, arg) { closeSheets(); if (ctx) ctx.go(id, arg); },
  openMission(i) { closeSheets(); setTab('missions'); built.missions.open(i); },
  showGiver(name) { closeSheets(); setTab('missions'); built.missions.showGiver(name); },
  browse(arg) { closeSheets(); setTab('browse'); built.browse.apply(arg); },
  demo() { return !!(state.info && state.info.demo); },
  changed() { marksChanged(); },
};

function drawNav() {
  if (!nav) return;
  clear(nav).append(subnav([
    { id: 'browse', label: 'Browse' }, { id: 'missions', label: 'Contracts' }, { id: 'mine', label: 'My list' },
    { id: 'got', label: waiting ? `Received (${waiting})` : 'Received' },
  ], tab, (t) => setTab(t, true)));
}

function setTab(t, fromNav) {
  if (!BUILD[t]) t = 'browse';
  tab = t;
  prefs.set('bp.tab', t);
  if (!fromNav) drawNav();
  if (!ready) return;
  if (!built[t]) { built[t] = BUILD[t](env); body.append(built[t].el); stale.delete(t); }
  for (const [id, x] of Object.entries(built)) x.el.hidden = id !== t;
  if (stale.delete(t)) built[t].refresh();
}

// Owned / wanted marks changed (here or on another tablet), or the received list did.
function marksChanged() {
  updateWaiting();
  for (const id of Object.keys(built)) { if (id === tab) built[id].refresh(); else stale.add(id); }
}

function updateWaiting() {
  const n = db && mine.ready ? receivedLists().waiting.length : 0;
  if (n !== waiting) { waiting = n; drawNav(); }
  // Before this screen has been opened there is no ctx yet; the app also listens for 'badge'.
  if (ctx) ctx.setBadge('blueprints', n); else emit('badge', { id: 'blueprints', n });
}

async function start() {
  clear(body).append(h('div', { class: 'card empty bp-loading' }, h('b', { text: 'Loading blueprints…' }), 'Reading the recipe list from the helper.'));
  try {
    await loadData();
  } catch (e) {
    clear(body).append(h('div', { class: 'card empty' }, h('b', { text: 'Could not load the blueprint list' }), e.message,
      h('div', { style: { marginTop: '14px' } }, h('button', { class: 'btn', type: 'button', text: 'Try again', onclick: start }))));
    return;
  }
  clear(body);
  ready = true;
  startMine();
  setTab(tab);
  updateWaiting();
  if (pending) { const p = pending; pending = null; applyLink(p); }
}

// Links from other screens: { id } opens one blueprint, { q } searches (names,
// materials and givers), { tab } opens a tab.
const TAB_NAMES = { contracts: 'missions', list: 'mine', mylist: 'mine', wishlist: 'mine', received: 'got' };
function applyLink(arg) {
  if (!arg || typeof arg !== 'object') return;
  if (!ready) { pending = arg; return; }
  if (arg.id || arg.q !== undefined) env.browse(arg.id ? { id: String(arg.id) } : { q: String(arg.q || '') });
  else if (arg.tab) { const t = TAB_NAMES[arg.tab] || arg.tab; if (BUILD[t]) { closeSheets(); setTab(t); } }
}

// The helper reports blueprints the game says you received. This runs even
// while another screen is open, so the rail can show a dot.
function handleStatus(s) {
  const fresh = noteReceived(s && s.session);
  if (!hasReceivedNames()) return;
  loadData().then(() => {
    startMine();
    if (fresh.length) {
      toast(fresh.length === 1 ? `Blueprint received: ${fresh[0]}` : `${fresh.length} blueprints received`, 'ok');
      if (built.got) { if (tab === 'got') built.got.refresh(); else stale.add('got'); }
    }
    updateWaitingSoon();
  }).catch(() => {});
}
let soon = 0;
function updateWaitingSoon() { clearTimeout(soon); soon = setTimeout(() => { if (mine.ready) updateWaiting(); else updateWaitingSoon(); }, 300); }
on('status', handleStatus);
onMine(() => { if (ready) marksChanged(); else if (hasReceivedNames()) updateWaitingSoon(); });
onLayoutChange(() => { closeSheets(); for (const x of Object.values(built)) x.layout(); });

export default {
  id: 'blueprints',
  title: 'Blueprints',
  // A plan sheet with a folded corner and a part drawn on it.
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5h11.5L20 9.5V19H4z"/><path d="M15.5 5v4.5H20"/><circle cx="10" cy="13" r="2.7"/><path d="M10 8.8v1.5M10 15.7v1.5M5.8 13h1.5M12.7 13h1.5"/></svg>',

  mount(root, c) {
    ctx = c;
    root.classList.add('fill', 'bp-root');
    nav = h('div', { class: 'bp-nav' });
    body = h('div', { class: 'bp-body' });
    root.append(nav, body);
    drawNav();
    start();
  },
  show(arg) { applyLink(arg); },
  hide() { closeSheets(); },
};
