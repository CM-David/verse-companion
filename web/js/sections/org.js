// Org: lasting groups on the hub. Ranks and permissions, announcements, an
// operations calendar, a shared fleet list, a ledger and diplomacy. The parts
// live in ../org/ and share the Social building blocks.
//
// Privacy rule (as in Social): the hub only gets what players typed or picked.
import { h, clear, on, emit, prefs, subnav } from '../core.js';
import { hub, startHub, onHub, conn, state, signedIn, reload, emblem } from '../hub.js';
import { whenIdle, tap, button, flash } from '../social/ui.js';
import { findView, openOrgCard } from '../org/ui.js';
import { homeTab } from '../org/home.js';
import { membersTab } from '../org/members.js';
import { opsTab } from '../org/ops.js';
import { fleetTab, ledgerTab, diplomacyTab } from '../org/more.js';
import { manageTab } from '../org/manage.js';

const BUILD = { home: homeTab, members: membersTab, ops: opsTab, fleet: fleetTab, ledger: ledgerTab, diplomacy: diplomacyTab, manage: manageTab };
let ctx = null, banner = null, gate = null, switcher = null, nav = null, body = null, finder = null;
let tab = prefs.get('og.tab', 'home');
if (!BUILD[tab]) tab = 'home';
let cur = prefs.get('og.org', '');
let finding = false, visible = false, navSig = '', gateSig = '', swSig = '', pendingFlash = null, pendingLink = null;
const built = {};

on('online', (up) => { if (up) startHub(); });
// The dot on the rail: org invites, and applications the player may decide on.
onHub(() => {
  const s = state();
  let n = signedIn() ? (s.orgInvites || []).length : 0;
  for (const o of s.orgs || []) if (o.my && o.my.perms && o.my.perms.members) n += (o.applications || []).length;
  emit('badge', { id: 'org', n });
});

const currentOrg = () => { const orgs = state().orgs || []; return orgs.find((o) => o.id === cur) || orgs[0] || null; };
const env = {
  go(id, arg) { if (ctx) ctx.go(id, arg); },
  tab(id, ref) { setTab(id); if (ref) { pendingFlash = ref; flashSoon(); } },
  // open('') goes back to the player's orgs; open(id) shows that org.
  open(orgId, tabId) {
    finding = false;
    if (orgId) { cur = orgId; prefs.set('og.org', cur); }
    if (tabId && BUILD[tabId]) { tab = tabId; prefs.set('og.tab', tab); }
    render();
  },
  // Something changed that the hub sends no event for (an application): look again.
  poke() { if (finder) { finder.reset(); if (finding || !currentOrg()) finder.refresh(); } },
  org: currentOrg,
};
function flashSoon() {
  setTimeout(() => { if (pendingFlash && built[tab] && !finding) { flash(built[tab].el, pendingFlash); pendingFlash = null; } }, 80);
}
function setTab(t) {
  if (!BUILD[t]) t = 'home';
  tab = t;
  prefs.set('og.tab', t);
  render();
}
function waitCard(title, text, actions) {
  return h('div', { class: 'card so-gatecard' }, h('h2', { text: title }), h('p', { class: 'muted', text }), actions ? h('div', { class: 'so-actrow' }, actions) : null);
}
// A link from a notice: { orgId, tab, opId }. Waits until the hub state is there.
function applyLink() {
  if (!pendingLink || !signedIn()) return;
  const a = pendingLink;
  pendingLink = null;
  if (!a.orgId) { if (a.tab && BUILD[a.tab]) tab = a.tab; return; }
  if ((state().orgs || []).some((o) => o.id === a.orgId)) {
    finding = false;
    cur = a.orgId;
    prefs.set('og.org', cur);
    if (a.tab && BUILD[a.tab]) tab = a.tab;
    else tab = 'home';
    if (a.opId) pendingFlash = a.opId;
  } else {
    finding = true;
    setTimeout(() => openOrgCard(a.orgId, env), 0);
  }
}

function render() {
  if (!body) return;
  const c = conn(), s = state();
  let g = '', make = null;
  if (!hub.view) {
    g = 'boot:' + hub.error;
    make = () => hub.error ? waitCard('Cannot reach the helper', hub.error, button('Try again', '', (b) => tap(b, () => reload()))) : waitCard('Connecting to the hub…', 'One moment.');
  } else if (!signedIn()) {
    g = 'account:' + c.state + c.detail;
    make = () => c.state === 'offline' ? waitCard('The hub cannot be reached', (c.detail || 'It may be switched off.') + ' The helper keeps trying by itself.')
      : waitCard('Orgs live on the hub', 'Choose your handle under Social first. After that you can find an org here, or start your own.', button('Open Social', 'primary', () => env.go('social')));
  }
  if (g !== gateSig) { gateSig = g; clear(gate); if (make) gate.append(make()); }
  gate.hidden = !g;
  for (const x of [switcher, nav, body]) x.hidden = !!g;
  banner.hidden = !(c.state === 'offline' && !g);
  if (!banner.hidden) banner.textContent = 'The hub cannot be reached right now, so this may be out of date. ' + (c.detail || '') + ' The helper keeps trying.';
  if (g) { navSig = swSig = ''; return; }
  applyLink();

  const orgs = s.orgs || [];
  const org = currentOrg();
  const showFind = finding || !org;
  const invites = (s.orgInvites || []).length;
  const sw = JSON.stringify([orgs.map((o) => [o.id, o.tag, o.name, o.color]), org && org.id, showFind, invites]);
  if (sw !== swSig) {
    swSig = sw;
    clear(switcher);
    switcher.hidden = !orgs.length;
    for (const o of orgs) {
      switcher.append(h('button', { type: 'button', class: 'og-sw' + (!showFind && org && o.id === org.id ? ' on' : ''), onclick: () => env.open(o.id) }, emblem(o, 30), h('span', { text: o.name })));
    }
    switcher.append(h('button', { type: 'button', class: 'og-sw og-sw-find' + (showFind ? ' on' : ''), onclick: () => { finding = true; render(); } }, h('span', { text: invites ? `Find or start (${invites})` : 'Find or start' })));
  }
  if (!finder) { finder = findView(env); body.append(finder.el); }
  finder.el.hidden = !showFind;
  nav.hidden = showFind;
  for (const x of Object.values(built)) x.el.hidden = true;
  if (showFind) { navSig = ''; finder.refresh(); return; }

  const my = org.my || { perms: {} };
  const now = Date.now();
  const unanswered = (org.ops || []).filter((o) => o.start > now && !o.my).length;
  const apps = my.perms.members ? (org.applications || []).length : 0;
  const manageName = my.perms.manage || my.perms.members || my.owner ? 'Manage' : 'Membership';
  const sig = JSON.stringify([tab, org.id, unanswered, apps, manageName]);
  if (sig !== navSig) {
    navSig = sig;
    clear(nav).append(subnav([
      { id: 'home', label: 'Home' }, { id: 'members', label: 'Members' }, { id: 'ops', label: unanswered ? `Operations (${unanswered})` : 'Operations' },
      { id: 'fleet', label: 'Fleet' }, { id: 'ledger', label: 'Ledger' }, { id: 'diplomacy', label: 'Diplomacy' }, { id: 'manage', label: apps ? `${manageName} (${apps})` : manageName },
    ], tab, (t) => setTab(t)));
  }
  if (!built[tab]) { built[tab] = BUILD[tab](env); body.append(built[tab].el); }
  built[tab].el.hidden = false;
  built[tab].refresh(org);
  if (pendingFlash) flashSoon();
}

export default {
  id: 'org', title: 'Org',
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.2l7.3 2.700v5.600c0 4.400-2.900 7.600-7.300 9.300-4.400-1.700-7.300-4.900-7.300-9.300V5.900z"/><path d="M8.6 14.600l3.400-6 3.400 6M9.800 12.600h4.400"/></svg>',
  mount(root, c) {
    ctx = c;
    root.classList.add('so', 'og');
    banner = h('div', { class: 'note warn so-banner', hidden: true });
    gate = h('div', { class: 'so-gate' });
    switcher = h('div', { class: 'og-switch' });
    nav = h('div', { class: 'so-nav' });
    body = h('div', { class: 'so-body' });
    root.append(banner, gate, switcher, nav, body);
    startHub();
    onHub(() => whenIdle(render));
    setInterval(() => { if (visible) whenIdle(render); }, 30000);
    render();
  },
  show(arg) {
    visible = true;
    if (arg && (arg.orgId || arg.tab)) pendingLink = arg;
    render();
  },
  hide() { visible = false; },
};
