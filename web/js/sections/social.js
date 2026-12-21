// Social: friends, parties, help beacons, the group finder and notices, all on
// the helper's hub (docs/hub-api.md). The parts live in ../social/.
//
// Privacy rule for this whole screen: the hub only gets what the player typed
// or picked. Nothing here reads the live game data.
import { h, clear, on, prefs, subnav } from '../core.js';
import { hub, startHub, onHub, conn, state, hubCall, reload } from '../hub.js';
import { whenIdle, tap, field, onEnter, button, flash, plural } from '../social/ui.js';
import { setPlayerNav } from '../social/player.js';
import { peopleTab } from '../social/people.js';
import { partyTab } from '../social/party.js';
import { beaconsTab, groupsTab } from '../social/boards.js';
import { noticesTab } from '../social/notices.js';
import { meTab, openJoin } from '../social/mehub.js';

const BUILD = { people: peopleTab, party: partyTab, beacons: beaconsTab, groups: groupsTab, notices: noticesTab, hub: meTab };
let ctx = null, nav = null, body = null, gate = null, banner = null;
let tab = prefs.get('so.tab', 'people');
if (!BUILD[tab]) tab = 'people';
const built = {};
let visible = false, navSig = '', gateSig = '', pendingFlash = null;

// The hub link starts with the app, so the rail shows new notices even before
// this screen was opened.
on('online', (up) => { if (up) startHub(); });

const env = {
  tab(id, ref) { setTab(id); if (ref) { pendingFlash = ref; flashSoon(); } },
  go(id, arg) { if (ctx) ctx.go(id, arg); },
  showing(id) { return visible && tab === id && !gateSig; },
};

function flashSoon() {
  setTimeout(() => { if (pendingFlash && built[tab]) { flash(built[tab].el, pendingFlash); pendingFlash = null; } }, 60);
}

function counts() {
  const s = state();
  return { people: ((s.requests && s.requests.in) || []).length, party: (s.partyInvites || []).length, beacons: (s.beacons || []).filter((b) => !b.mine && !b.myState).length, notices: (s.notices && s.notices.unread) || 0 };
}
function drawNav() {
  const c = counts();
  const label = (t, n) => (n ? `${t} (${n})` : t);
  const sig = JSON.stringify([tab, c]);
  if (sig === navSig) return;
  navSig = sig;
  clear(nav).append(subnav([
    { id: 'people', label: label('People', c.people) }, { id: 'party', label: label('Party', c.party) }, { id: 'beacons', label: label('Beacons', c.beacons) },
    { id: 'groups', label: 'Groups' }, { id: 'notices', label: label('Notices', c.notices) }, { id: 'hub', label: 'Me and hub' },
  ], tab, (t) => setTab(t)));
}

function setTab(t) {
  if (!BUILD[t]) t = 'people';
  if (t !== tab && built[tab] && built[tab].hidden) built[tab].hidden();
  tab = t;
  prefs.set('so.tab', t);
  render();
  if (built[t] && built[t].shown && env.showing(t)) built[t].shown();
}

// ---- before there is an account, and when the hub is away -------------------------
function accountCard(c, s) {
  const hb = s.hub || {};
  const refused = c.state === 'refused';
  const handle = field('Your handle', { max: 24, caps: 'off', plain: true, enter: 'go', placeholder: 'For example Night_Owl', hint: '3 to 24 letters, numbers, - or _ (no spaces). It is not taken from the game: pick what you like.' });
  const code = c.mode === 'remote' ? field('Join code', { max: 12, caps: 'characters', plain: true, placeholder: 'From the friend who hosts' }) : null;
  const go = button('Create my account', 'primary', (b) => tap(b, () => hubCall('account', { handle: handle.value, ...(code ? { code: code.value } : {}) }), 'Welcome aboard.'), 'check');
  onEnter(handle.input, () => go.click());
  const intro = c.mode === 'demo' ? 'This is the demo hub: a made-up world with ten made-up players and three orgs, so you can try everything. They answer by themselves. Nothing here is real, and nothing is saved.'
    : c.mode === 'remote' ? `You are joining ${hb.name ? '“' + hb.name + '”' : 'a friend’s hub'}. Pick the handle you want to be known by there.`
      : 'Friends, parties, beacons and orgs live on a hub. Your helper has its own, on this PC, and there is no central server. Pick a handle to start. Later you can let friends join your hub, or join a friend’s hub instead.';
  return h('div', { class: 'card so-gatecard' },
    h('h2', { text: refused ? 'Make a new account' : 'Choose your handle' }),
    refused ? h('p', { class: 'note warn', text: c.detail || 'The hub does not know this account any more. You can make a new one.' }) : null,
    c.state === 'needs-account' && c.detail ? h('p', { class: 'note warn', text: c.detail }) : null,
    h('p', { class: 'muted', text: intro }),
    handle.el, code ? code.el : null,
    h('div', { class: 'so-actrow' }, go,
      c.mode === 'local' ? button('Join a friend’s hub instead', '', () => openJoin(), 'link') : null,
      c.mode === 'remote' ? button('Back to my own hub', '', (b) => tap(b, () => hubCall('leave'))) : null),
    h('p', { class: 'fine', text: 'Other players only ever see what you type or pick in Social and Org. Nothing is read from the game.' }));
}
function waitCard(title, text, actions) {
  return h('div', { class: 'card so-gatecard' }, h('h2', { text: title }), h('p', { class: 'muted', text }), actions ? h('div', { class: 'so-actrow' }, actions) : null);
}

function render() {
  if (!body) return;
  const c = conn(), s = state();
  let g = '', make = null;
  if (!hub.view) {
    g = 'boot:' + hub.error;
    make = () => hub.error ? waitCard('Cannot reach the helper', hub.error, button('Try again', '', (b) => tap(b, () => reload()))) : waitCard('Connecting to the hub…', 'One moment.');
  } else if (c.state === 'needs-account' || c.state === 'refused') {
    g = 'account:' + c.state + c.mode + c.detail + ((s.hub && s.hub.name) || '');
    make = () => accountCard(c, s);
  } else if (c.state === 'connecting' || !s.me) {
    g = 'wait:' + c.state + c.detail;
    make = () => c.state === 'offline'
      ? waitCard('The hub cannot be reached', (c.detail || 'It may be switched off.') + ' The helper keeps trying by itself.', c.mode === 'remote' ? button('Back to my own hub', '', (b) => tap(b, () => hubCall('leave'))) : null)
      : waitCard('Connecting to the hub…', 'One moment.');
  }
  if (g !== gateSig) {
    gateSig = g;
    clear(gate);
    if (make) gate.append(make());
  }
  gate.hidden = !g;
  nav.hidden = !!g;
  body.hidden = !!g;
  banner.hidden = !(c.state === 'offline' && !g);
  if (!banner.hidden) banner.textContent = 'The hub cannot be reached right now, so this may be out of date. ' + (c.detail || '') + ' The helper keeps trying.';
  if (g) { navSig = ''; return; }
  drawNav();
  if (!built[tab]) { built[tab] = BUILD[tab](env); body.append(built[tab].el); }
  for (const [id, x] of Object.entries(built)) x.el.hidden = id !== tab;
  built[tab].refresh();
  if (pendingFlash) flashSoon();
}

export default {
  id: 'social', title: 'Social',
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8.5" r="3.2"/><path d="M3 19.5c.6-3.4 2.9-5.3 6-5.3s5.4 1.9 6 5.3"/><path d="M15.6 5.6a3.2 3.2 0 0 1 0 5.8M17.4 14.5c1.9.6 3.1 2.300 3.6 5"/></svg>',
  mount(root, c) {
    ctx = c;
    root.classList.add('so');
    banner = h('div', { class: 'note warn so-banner', hidden: true });
    gate = h('div', { class: 'so-gate' });
    nav = h('div', { class: 'so-nav' });
    body = h('div', { class: 'so-body' });
    root.append(nav, banner, gate, body);
    setPlayerNav((t) => { if (ctx) ctx.go('social', { tab: t }); });
    startHub();
    onHub(() => whenIdle(render));
    setInterval(() => { if (visible) whenIdle(render); }, 30000);
    render();
  },
  show(arg) {
    visible = true;
    if (arg && arg.tab && BUILD[arg.tab]) { tab = arg.tab; prefs.set('so.tab', tab); }
    if (arg && arg.ref) pendingFlash = arg.ref;
    render();
    if (built[tab] && built[tab].shown && env.showing(tab)) built[tab].shown();
  },
  hide() { visible = false; if (built[tab] && built[tab].hidden) built[tab].hidden(); },
};
