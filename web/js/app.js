// Start-up, pairing, the section rail and routing live data to the open screen.
import { state, api, on, h, svg, clear, connectEvents, disconnectEvents, prefs, toast, setText, fmt, setAwake, en, num } from './core.js';
import { initPads } from './pads.js';
import { initAlerts } from './alerts.js';
import { LINK_TEXT } from './widgets.js';
import foot from './sections/foot.js';
import flight from './sections/flight.js';
import ground from './sections/ground.js';
import { driverSeat } from './cockpit.js';
import mining from './sections/mining.js';
import blueprints from './sections/blueprints.js';
import more from './sections/more.js';
import settings from './sections/settings.js';

// Social and Org are only loaded when the helper has them switched on.
const sections = [foot, flight, ground, mining, blueprints, more, settings];
const byId = new Map(sections.map((s) => [s.id, s]));
async function addSocial() {
  const [social, org] = await Promise.all([import('./sections/social.js'), import('./sections/org.js')]);
  sections.splice(sections.indexOf(more), 0, social.default, org.default);
  byId.set(social.default.id, social.default);
  byId.set(org.default.id, org.default);
}
const $ = (id) => document.getElementById(id);
let current = null;
let wasAt = null; // 'foot', 'flight' or 'ground': where the last frame put the player
let nextAt = null, nextSince = 0; // a change of place has to hold for a moment before the screen follows
let wired = false;

// ---- pairing ----------------------------------------------------------------
function showPairing(message) {
  disconnectEvents();
  $('boot').hidden = true;
  $('app').hidden = true;
  $('pair').hidden = false;
  let pin = '';
  const dots = $('pin-dots'), pad = $('pin-pad'), err = $('pair-error');
  err.textContent = message || '';
  const draw = () => { clear(dots); for (let i = 0; i < 6; i++) dots.append(h('i', { class: i < pin.length ? 'on' : '' })); };
  const press = async (k) => {
    if (k === '⌫') pin = pin.slice(0, -1);
    else if (pin.length < 6) pin += k;
    draw();
    if (pin.length < 6) return;
    err.textContent = '';
    try {
      const r = await api('/api/pair', { body: { pin } });
      state.token = r.token;
      localStorage.setItem('vc.token', r.token);
      $('pair').hidden = true;
      start();
    } catch (e) {
      err.textContent = e.message;
      pin = '';
      draw();
    }
  };
  clear(pad);
  for (const k of ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', '⌫']) {
    pad.append(k ? h('button', { type: 'button', text: k, onclick: () => press(k) }) : h('span'));
  }
  draw();
}

// ---- sections ---------------------------------------------------------------
const ctx = {
  go(id, arg) { show(id, arg); },
  setBadge(id, n) {
    const b = document.querySelector(`#rail button[data-id="${id}"] .dot`);
    if (b) b.hidden = !n;
  },
};

function buildRail() {
  const rail = $('rail');
  clear(rail);
  for (const s of sections) {
    if (s.id === 'settings') rail.append(h('div', { class: 'rail-gap' }));
    rail.append(h('button', { type: 'button', dataset: { id: s.id }, onclick: () => { show(s.id); } }, svg(s.icon), h('span', { text: s.short || s.title }), h('i', { class: 'dot', hidden: true })));
  }
}

function show(id, arg) {
  const s = byId.get(id) || foot;
  if (current && current !== s) {
    current.root.hidden = true;
    if (current.hide) current.hide();
  }
  if (!s.root) {
    s.root = h('section', { class: 'screen', dataset: { id: s.id } });
    $('screens').append(s.root);
    try { s.mount(s.root, ctx); } catch (e) { console.error(e); s.root.append(h('div', { class: 'empty' }, h('b', { text: 'This screen failed to open' }), e.message)); }
  }
  s.root.hidden = false;
  current = s;
  prefs.set('screen', s.id);
  for (const b of document.querySelectorAll('#rail button')) b.classList.toggle('on', b.dataset.id === s.id);
  setText($('top-title'), s.title);
  $('top-arrange').hidden = !s.arrange;
  if (s.show) s.show(arg);
  if (s.onStatus && state.status) s.onStatus(state.status);
  if (s.onFrame) s.onFrame(state.frame);
}

// ---- top bar ----------------------------------------------------------------
function drawTop() {
  const link = state.status && state.status.link;
  const chip = $('top-link');
  let text, kind;
  if (!state.online) [text, kind] = ['Helper offline', 'bad'];
  else if (!link) [text, kind] = ['Connecting…', 'warn'];
  else {
    [text, kind] = LINK_TEXT[link.state] || [link.state, 'warn'];
    if (link.state === 'live' && link.hz) text = `Live · ${Math.round(link.hz)} Hz`;
  }
  setText(chip, text);
  chip.className = 'chip link-chip ' + kind;
  $('top-demo').hidden = !(link && link.demo);

  const f = state.frame;
  const st = f && f.actor && f.actor.state;
  const hier = ((st && st.location && st.location.hierarchy) || []).map((x) => x.displayName).filter(Boolean);
  const seat = driverSeat(f);
  const ship = (f && f.vehicle && f.vehicle.state && f.vehicle.state.name) || (seat && seat.name) || '';
  const who = (st && st.playerName) || (state.status && state.status.session && state.status.session.player) || '';
  setText($('top-sub'), [who, ship, hier[hier.length - 1]].filter(Boolean).join('  ·  '));
  drawPerf();
}
// Frame rate, ping and server rate, always in view. They come with the game's
// "Game Telemetry Debug Info" option; without it the three read "–".
function drawPerf() {
  const d = state.online && state.frame && state.frame.game && state.frame.game.debug;
  const put = (id, v, unit, warn, bad, low) => {
    const el = $(id), ok = d && v > 0;
    setText(el, ok ? Math.round(v) + unit : '–');
    el.className = !ok ? '' : (low ? v < bad : v > bad) ? 'bad' : (low ? v < warn : v > warn) ? 'warn' : '';
  };
  put('top-fps', d ? num(d.fps) : 0, '', 30, 20, true);
  put('top-ping', d && d.network ? num(d.network.pingMs) : 0, ' ms', 120, 250, false);
  put('top-sfps', d && d.server ? num(d.server.fps) : 0, '', 15, 8, true);
}
function drawClock() { setText($('top-clock'), fmt.clock(Date.now())); }

// ---- live data --------------------------------------------------------------
function onFrame(f) {
  const v = f && f.vehicle && f.vehicle.state;
  const vt = v ? en(v.type, 'VEHICLE_TYPE_') : '';
  // A ground vehicle is not reported as a vehicle at all: only the driver's seat gives it away.
  const now = !v ? (driverSeat(f) ? 'ground' : 'foot') : vt === 'GROUND' || vt === 'GRAVLEV' ? 'ground' : 'flight';
  if (now !== nextAt) { nextAt = now; nextSince = Date.now(); }
  const at = wasAt === null || Date.now() - nextSince >= 700 ? now : wasAt;
  if (f && wasAt !== at) {
    const first = wasAt === null;
    wasAt = at;
    if (prefs.get('autoSwitch', true) && current && (current.id === 'foot' || current.id === 'flight' || current.id === 'ground') && current.id !== at) {
      show(at);
      if (!first) toast(at === 'flight' ? 'At the controls: Flight' : at === 'ground' ? 'In the driver’s seat: Ground' : 'On foot');
    }
  }
  if (current && current.onFrame) current.onFrame(f);
  drawTopSoon();
}
let topTimer = 0;
function drawTopSoon() { if (!topTimer) topTimer = setTimeout(() => { topTimer = 0; drawTop(); }, 400); }

// ---- updates ----------------------------------------------------------------
// The page keeps running the app it loaded. When the helper comes back after a
// restart with a different app inside, load that one.
let reloading = false;
async function checkForUpdate() {
  const had = state.info && state.info.webBuild;
  if (!had || reloading) return;
  let now;
  try { now = (await api('/api/info')).webBuild; } catch { return; }
  if (!now || now === had || reloading) return;
  reloading = true;
  toast('The helper was updated. Loading the new version…');
  setTimeout(() => location.reload(), 1200);
}

// ---- start --------------------------------------------------------------------
async function start() {
  $('boot').hidden = false;
  $('boot-text').textContent = 'Connecting to the helper…';
  try {
    state.info = await api('/api/info');
  } catch (e) {
    if (!state.token) return; // the pairing was refused: the PIN pad is showing
    $('boot-text').textContent = e.message + ' Retrying…';
    setTimeout(start, 2500);
    return;
  }
  if (!wired) {
    wired = true;
    try { await initPads(); } catch (e) { console.error(e); }
    if (state.info.social) { try { await addSocial(); } catch (e) { console.error(e); } }
    initAlerts();
    buildRail();
    on('frame', onFrame);
    on('status', (s) => { if (current && current.onStatus) current.onStatus(s); drawTop(); });
    on('online', () => { drawTop(); if (current && current.onFrame) current.onFrame(state.frame); if (current && current.onStatus && state.status) current.onStatus(state.status); });
    on('online', (up) => { if (up) checkForUpdate(); });
    on('badge', (b) => ctx.setBadge(b.id, b.n));
    $('top-link').onclick = () => show('settings', 'connection');
    $('top-perf').onclick = () => show('more', 'perf');
    $('top-arrange').onclick = () => { if (current && current.arrange) current.arrange(); };
    setInterval(drawClock, 15000);
  }
  $('boot').hidden = true;
  $('app').hidden = false;
  show(prefs.get('screen', 'foot'));
  connectEvents();
  drawTop(); drawClock();
  if (prefs.get('awake', false)) document.addEventListener('pointerdown', () => setAwake(true), { once: true });
}

on('unpaired', () => {
  state.token = '';
  localStorage.removeItem('vc.token');
  showPairing('This tablet is not paired any more. Enter the PIN again.');
});
window.addEventListener('error', (e) => console.error('error:', e.message));

if (state.token) start();
else showPairing();
