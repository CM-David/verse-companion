// The shared link to the helper's social hub, used by the Social and Org
// screens. docs/hub-api.md describes everything that travels over it.
//
// Privacy rule: the hub only ever gets what the player typed or picked.
// Nothing in this file (or in the screens that use it) may read the live game
// data to fill in a hub field.
import { api, on, emit, h, fmt, toast } from './core.js';

const EMPTY_CONN = { mode: 'local', state: 'connecting', detail: '', url: '', handle: '', hosting: { on: false, port: 8766, code: '', addresses: [], https: false, error: '', canHost: false } };

export const hub = {
  view: null,     // the last answer of GET /api/hub/state: { rev, state, conn }
  error: '',      // why the last refresh failed ('' when it worked)
};

const subs = new Set();
let started = false, running = null, again = false;

function notify() {
  const s = state();
  const unread = s.notices && typeof s.notices.unread === 'number' ? s.notices.unread : 0;
  emit('badge', { id: 'social', n: signedIn() ? unread : 0 });
  for (const fn of [...subs]) { try { fn(hub.view); } catch (e) { console.error(e); } }
}

// reload fetches the hub view. Calls made while one is running share it and
// trigger one more run afterwards, so the newest state always wins.
export function reload() {
  if (running) { again = true; return running; }
  running = (async () => {
    try {
      do {
        again = false;
        hub.view = await api('/api/hub/state');
        hub.error = '';
      } while (again);
    } catch (e) {
      hub.error = e.message || 'Could not reach the helper.';
    } finally {
      running = null;
    }
    notify();
    return hub.view;
  })();
  return running;
}

// startHub wires the change events once. Both screens call it when they mount.
export function startHub() {
  if (started) return;
  started = true;
  on('data:hub', (c) => { if (!hub.view || !c || typeof c.rev !== 'number' || c.rev > hub.view.rev) reload(); });
  on('online', (up) => { if (up) reload(); });
  reload();
}

// onHub calls fn(view) now (when a view is there) and after every change.
// It returns a function that stops the calls.
export function onHub(fn) {
  subs.add(fn);
  if (hub.view) { try { fn(hub.view); } catch (e) { console.error(e); } }
  return () => subs.delete(fn);
}

export const conn = () => (hub.view && hub.view.conn) || EMPTY_CONN;
export const state = () => (hub.view && hub.view.state) || {};
export const me = () => state().me || null;
export const signedIn = () => conn().state === 'ok' && !!state().me;

// hubDo runs one operation and resolves to its result object once the fresh
// state is in. It rejects with an Error whose message is a sentence for the
// player; e.data.code is the hub's error code.
export async function hubDo(op, a) {
  const res = await api('/api/hub/do', { body: a === undefined ? { op } : { op, a } });
  await reload();
  return (res && res.r) || {};
}
// hubAsk runs one of the read-only operations (user.find, org.search, org.view,
// admin.users) and resolves to its result. Nothing changes, so no refresh.
export async function hubAsk(op, a) {
  const res = await api('/api/hub/do', { body: a === undefined ? { op } : { op, a } });
  return (res && res.r) || {};
}
// The other routes, same contract as hubDo.
export async function hubCall(route, body) {
  const res = await api('/api/hub/' + route, { body: body || {} });
  await reload();
  return res || {};
}

// act runs fn() for a tap: the button is disabled while it runs (so nothing is
// sent twice), a failure is shown as a toast, and `done` (optional) is shown
// when it worked. Resolves to fn's result, or undefined when it failed.
export async function act(btn, fn, done) {
  if (btn && btn.disabled) return undefined;
  if (btn) { btn.disabled = true; btn.classList.add('busy'); }
  try {
    const r = await fn();
    if (done) toast(done, 'ok');
    return r === undefined ? true : r;
  } catch (e) {
    toast(e.message || 'That did not work.', 'bad');
    return undefined;
  } finally {
    if (btn) { btn.disabled = false; btn.classList.remove('busy'); }
  }
}

// ---- small shared pieces -------------------------------------------------------
export const nameOf = (p) => (p && (p.display || p.handle)) || '(gone)';

const AV_COLORS = ['#3d6fb8', '#2f8a7e', '#8660b9', '#b0683a', '#5d7f35', '#b24d6c', '#3f88a8', '#6f67c9'];
function hash(s) { let x = 0; for (let i = 0; i < s.length; i++) x = (x * 31 + s.charCodeAt(i)) >>> 0; return x; }
function initials(p) {
  const words = nameOf(p).replace(/[^A-Za-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
  if (!words.length) return '?';
  return (words.length > 1 ? words[0][0] + words[1][0] : words[0].slice(0, 2)).toUpperCase();
}
// avatar: a round badge with the player's initials. With a profile that has
// `status` it also carries a presence dot (online / busy / away / offline).
export function avatar(p, size = 40) {
  const el = h('span', { class: 'av', style: { width: size + 'px', height: size + 'px', fontSize: Math.round(size * 0.38) + 'px', background: AV_COLORS[hash((p && p.handle) || '') % AV_COLORS.length] }, 'aria-hidden': 'true' }, initials(p));
  if (p && p.status) el.append(h('i', { class: 'av-dot s-' + p.status }));
  return el;
}
// presence: "Online", "Busy", "Away" or "Offline · seen 3 h ago".
export function presence(p) {
  if (!p) return '';
  if (p.status === 'online') return 'Online';
  if (p.status === 'busy') return 'Busy';
  if (p.status === 'away') return 'Away';
  return p.seen ? 'Offline · seen ' + fmt.ago(p.seen) : 'Offline';
}
// emblem: an org's badge, made from its tag and colour.
export function emblem(org, size = 44) {
  const color = /^#[0-9a-f]{6}$/i.test((org && org.color) || '') ? org.color : '#35d0c0';
  const n = parseInt(color.slice(1), 16), lum = (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  const tag = ((org && org.tag) || '?').slice(0, 6);
  return h('span', { class: 'emb', style: { width: size + 'px', height: size + 'px', fontSize: Math.max(9, Math.round(size * (tag.length > 4 ? 0.22 : tag.length > 3 ? 0.26 : 0.32))) + 'px', background: color, color: lum > 0.55 ? '#06121a' : '#ffffff' }, 'aria-hidden': 'true' }, tag);
}
