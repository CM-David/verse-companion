// Building blocks shared by the Social screens: icons, the tap guard, player
// rows, small form pieces and a few facts worked out from the hub state.
//
// Everything on the hub was typed by other people, so it only ever reaches the
// page as text (h() with text or text children). Nothing here reads the game.
import { h, svg, clear, fmt, toast, openSheet } from '../core.js';
import { act, avatar, state, onHub } from '../hub.js';

// ---- icons (own drawings, 24 x 24, lines only) -----------------------------------
const ICONS = {
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  next: '<path d="M9 5l7 7-7 7"/>',
  search: '<circle cx="11" cy="11" r="6.2"/><path d="M16 16l4.5 4.5"/>',
  more: '<circle cx="5.5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="18.5" cy="12" r="1.2"/>',
  crown: '<path d="M4.2 17.5L3 8.2l5 4.1 4-6.6 4 6.6 5-4.1-1.2 9.3z"/>',
  mic: '<rect x="9.2" y="3.5" width="5.6" height="10.5" rx="2.8"/><path d="M5.8 11.5a6.2 6.2 0 0 0 12.4 0M12 17.7V21"/>',
  pin: '<path d="M12 21c4.2-4.6 6.3-8 6.3-10.9a6.3 6.3 0 0 0-12.6 0C5.7 13 7.8 16.4 12 21z"/><circle cx="12" cy="10.2" r="2.3"/>',
  ship: '<path d="M12 3.5l6 16-6-3.8-6 3.8z"/>',
  flag: '<path d="M6 21V4M6 5h11.5l-2.4 3.8 2.4 3.7H6"/>',
  clock: '<circle cx="12" cy="12" r="8.2"/><path d="M12 7.5V12l3 2"/>',
  bell: '<path d="M6.2 16.5V11a5.8 5.8 0 0 1 11.6 0v5.5l1.7 2h-15zM10 20.6a2.2 2.2 0 0 0 4 0"/>',
  users: '<circle cx="9" cy="8.5" r="3.1"/><path d="M3.2 19.5c.5-3.3 2.8-5.2 5.8-5.2s5.3 1.9 5.8 5.2"/><path d="M15.8 5.8a3.1 3.1 0 0 1 0 5.6M17.6 14.6c1.8.6 2.9 2.2 3.2 4.9"/>',
  send: '<path d="M4 11.5L20 4.5l-5.5 15.5-3.2-6.3z"/><path d="M11.3 13.7L20 4.5"/>',
  edit: '<path d="M4.5 19.5l1-4.2L16.2 4.6a1.9 1.9 0 0 1 2.7 0l.5.5a1.9 1.9 0 0 1 0 2.7L8.7 18.5z"/><path d="M14.5 6.3l3.2 3.2"/>',
  block: '<circle cx="12" cy="12" r="8.2"/><path d="M6.3 6.3l11.4 11.4"/>',
  key: '<circle cx="8" cy="15.5" r="3.6"/><path d="M10.7 12.9L19.5 4M15.5 8l2.6 2.6"/>',
  globe: '<circle cx="12" cy="12" r="8.2"/><path d="M3.8 12h16.4M12 3.8c2.6 2.6 3.6 5.3 3.6 8.2s-1 5.6-3.6 8.2c-2.6-2.6-3.6-5.3-3.6-8.2s1-5.6 3.6-8.2z"/>',
  lock: '<rect x="5.5" y="10.5" width="13" height="9.5" rx="2.2"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/>',
  home: '<path d="M4 11.5l8-7 8 7"/><path d="M6.5 10v9.5h11V10"/><path d="M10 19.5v-5h4v5"/>',
  link: '<path d="M9.5 14.5l5-5"/><path d="M8.3 10.7L6 13a3.5 3.5 0 0 0 5 5l2.3-2.3M15.7 13.3L18 11a3.5 3.5 0 0 0-5-5l-2.3 2.3"/>',
  // beacon kinds
  medical: '<rect x="4" y="4" width="16" height="16" rx="4.5"/><path d="M12 8v8M8 12h8"/>',
  rescue: '<circle cx="12" cy="12" r="8.2"/><circle cx="12" cy="12" r="3.2"/><path d="M6.2 6.2l3.5 3.5M14.3 14.3l3.5 3.5M17.8 6.2l-3.5 3.5M9.7 14.3l-3.5 3.5"/>',
  refuel: '<path d="M12 3.5c3.3 4.1 5.6 7 5.6 10.1a5.6 5.6 0 0 1-11.2 0c0-3.1 2.3-6 5.6-10.1z"/><path d="M9.3 14.2a2.8 2.8 0 0 0 2.3 2.6"/>',
  repair: '<path d="M14.6 6.4a4 4 0 0 0-5.3 5.3L4 17l3 3 5.3-5.3a4 4 0 0 0 5.3-5.3l-2.7 2.7-2.4-.6-.6-2.4z"/>',
  escort: '<path d="M12 3.5l7 2.6v5.4c0 4.2-2.8 7.3-7 9-4.2-1.7-7-4.8-7-9V6.1z"/><path d="M9 12l2.2 2.2L15.2 10"/>',
  combat: '<circle cx="12" cy="12" r="6.5"/><path d="M12 2.5v5M12 16.5v5M2.5 12h5M16.5 12h5"/>',
  transport: '<circle cx="5.5" cy="17.5" r="2.2"/><circle cx="18.5" cy="17.5" r="2.2"/><path d="M5.5 15.3C6 8.5 18 8.5 18.5 15.3"/><path d="M16 12.8l2.5 2.5 2.5-2.5"/>',
  crew: '<circle cx="12" cy="7.5" r="3"/><path d="M6 19.5c.5-3.6 2.8-5.6 6-5.6s5.5 2 6 5.6"/><path d="M4 10.5v4M2 12.5h4M20 10.5v4M18 12.5h4"/>',
  other: '<circle cx="12" cy="12" r="8.2"/><path d="M9.6 9.6a2.5 2.5 0 1 1 3.6 2.2c-.8.4-1.2 1-1.2 1.9"/><path d="M12 16.7v.2"/>',
};
export function icon(name, cls = '') {
  return svg(`<svg class="so-ico ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ICONS.other}</svg>`);
}

// ---- taps ---------------------------------------------------------------------------
// tap is act() from the hub client (the button is off while its request runs,
// so nothing is sent twice) plus two things the screens need:
// - while any request is running the screens are not redrawn, so the button
//   that was tapped is never swapped for a fresh one that could be tapped again;
// - when the hub says "slow down", the button stays off for as long as it asked.
let busy = 0;
const waiting = new Set();
function flush() {
  const fns = [...waiting];
  waiting.clear();
  for (const fn of fns) { try { fn(); } catch (e) { console.error(e); } }
}
function rateWait(e) {
  const w = e && e.data && e.data.code === 'rate' ? Number(e.data.wait) : 0;
  return w > 0 ? Math.min(w, 120) : 0;
}
function holdOff(btn, seconds) {
  if (!btn || !seconds) return;
  btn.disabled = true;
  setTimeout(() => { btn.disabled = false; }, seconds * 1000);
}
export function tap(btn, fn, done) {
  let wait = 0;
  busy++;
  return act(btn, async () => {
    try { return await fn(); } catch (e) { wait = rateWait(e); throw e; }
  }, done).then((r) => { holdOff(btn, wait); return r; })
    .finally(() => { busy--; if (!busy) flush(); });
}
// whenIdle runs fn now, or right after the running requests are done.
export function whenIdle(fn) { if (busy) waiting.add(fn); else fn(); }

// ---- small DOM pieces -------------------------------------------------------------
// put replaces what is inside el. Arrays are flattened, empty values skipped.
export function put(el, ...kids) {
  clear(el);
  const add = (k) => {
    if (k === null || k === undefined || k === false) return;
    if (Array.isArray(k)) k.forEach(add);
    else el.append(k.nodeType ? k : document.createTextNode(String(k)));
  };
  add(kids);
  return el;
}
// sync redraws el only when sig (a string made from the data) changed.
export function sync(el, sig, build) {
  if (el._sig === sig) return false;
  el._sig = sig;
  put(el, build());
  return true;
}
export const sigOf = (...parts) => JSON.stringify(parts);

export function head(title, right) {
  return h('h3', null, title, right !== undefined && right !== null && right !== '' ? h('span', { class: 'right' }, right) : null);
}
export function emptyBox(title, text) {
  return h('div', { class: 'empty so-empty' }, title ? h('b', { text: title }) : null, text || null);
}
// A fact with a small icon in front: place, ship, time…
export function fact(ico, text, cls = '') {
  return h('span', { class: 'so-fact ' + cls }, icon(ico), h('span', { text }));
}
// A button with an optional icon. kind: '', 'primary', 'danger', 'ghost', 'blue'.
export function button(label, kind, onClick, ico) {
  const b = h('button', { type: 'button', class: 'btn so-btn ' + (kind || '') }, ico ? icon(ico) : null, h('span', { text: label }));
  if (onClick) b.addEventListener('click', () => onClick(b));
  return b;
}
// A chip that can be tapped: a choice in a row of choices.
export function choice(label, on, onClick, ico) {
  const b = h('button', { type: 'button', class: 'so-choice' + (on ? ' on' : ''), 'aria-pressed': String(!!on) }, ico ? icon(ico) : null, h('span', { text: label }));
  if (onClick) b.addEventListener('click', () => onClick(b));
  return b;
}
// One row that works as a switch. The whole row is the target; the switch
// only moves when the hub has confirmed the change.
export function toggleRow(title, hint, value, onToggle) {
  const btn = h('button', { type: 'button', class: 'so-toggle', role: 'switch', 'aria-checked': String(!!value) },
    h('span', { class: 'grow' }, h('b', { text: title }), hint ? h('span', { text: hint }) : null),
    h('span', { class: 'switch' + (value ? ' on' : '') }));
  btn.addEventListener('click', () => tap(btn, () => onToggle(!value)));
  return btn;
}
// A row that shows a value and opens a picker or a form when tapped.
export function pickRow(label, value, placeholder, onPick, onClear) {
  const main = h('button', { type: 'button', class: 'so-pick-main' },
    h('span', { class: 'label', text: label }),
    h('b', { class: value ? '' : 'so-unset', text: value || placeholder }));
  main.addEventListener('click', () => onPick(main));
  const wipe = value && onClear ? h('button', { type: 'button', class: 'so-pick-x', 'aria-label': 'Clear: ' + label }, icon('close')) : null;
  if (wipe) wipe.addEventListener('click', () => onClear(wipe));
  return h('div', { class: 'so-pick' }, main, wipe);
}
// A text field with a label. opts: max, placeholder, value, area, caps, hint, type, mode
export function field(label, opts = {}) {
  const common = { class: 'input', placeholder: opts.placeholder || '', maxlength: opts.max || 200, autocomplete: 'off', autocapitalize: opts.caps || 'sentences' };
  const input = opts.area ? h('textarea', { ...common, rows: opts.rows || 3 })
    : h('input', { ...common, type: opts.type || 'text', inputmode: opts.mode || null, autocorrect: opts.plain ? 'off' : null, spellcheck: opts.plain ? 'false' : null, enterkeyhint: opts.enter || null });
  input.value = opts.value || '';
  const el = h('label', { class: 'field' }, h('span', { text: label }), input, opts.hint ? h('span', { class: 'fine', text: opts.hint }) : null);
  return { el, input, get value() { return input.value.trim(); } };
}
// Runs fn when Enter (or the keyboard's Go / Search key) is pressed in the field.
export function onEnter(input, fn) {
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); fn(); } });
}

// ---- sheets -------------------------------------------------------------------------
// dialog opens a sheet with a form in it. `send` runs when the main button is
// tapped (guarded like every other button). What the hub answers when it says
// no is shown inside the sheet, word for word. send may call fail('…') and
// return false for a field that is still empty.
export function dialog({ title, body, ok = 'Save', kind = 'primary', send, done, wide = false, onClose }) {
  const err = h('p', { class: 'so-err', role: 'alert', hidden: true });
  const okBtn = h('button', { class: 'btn ' + kind, type: 'button', text: ok });
  const fail = (msg) => { err.textContent = msg || ''; err.hidden = !msg; if (msg) err.scrollIntoView({ block: 'nearest' }); };
  const sh = openSheet({ title, wide, body: [body, err], onClose });
  const submit = () => {
    let wait = 0;
    tap(okBtn, async () => {
      fail('');
      try {
        if ((await send({ fail })) === false) return false;
      } catch (e) {
        wait = rateWait(e);
        fail((e && e.message) || 'That did not work.');
        return false;
      }
      sh.close();
      if (done) toast(done, 'ok');
      return true;
    }).then(() => holdOff(okBtn, wait));
  };
  okBtn.addEventListener('click', submit);
  sh.el.append(h('div', { class: 'sheet-foot' },
    h('button', { class: 'btn ghost', type: 'button', text: 'Cancel', onclick: () => sh.close() }), okBtn));
  sh.el.classList.add('so-sheet');
  return { close: sh.close, el: sh.el, fail, submit };
}
// liveSheet opens a sheet whose body is drawn again whenever the hub changes.
// draw(close) returns the nodes to show, or null to close the sheet.
export function liveSheet({ title, draw, wide = false }) {
  const box = h('div', { class: 'so-live' });
  let stop = null, open = true;
  const sh = openSheet({ title, wide, body: box, onClose: () => { open = false; if (stop) stop(); } });
  sh.el.classList.add('so-sheet');
  const redraw = () => {
    if (!open) return;
    const kids = draw(sh.close);
    if (kids === null) { sh.close(); return; }
    put(box, kids);
  };
  stop = onHub(() => whenIdle(redraw));
  if (!box.firstChild) redraw();
  return { close: sh.close, el: sh.el, redraw, setTitle(t) { const t2 = sh.el.querySelector('.sheet-head h2'); if (t2) t2.textContent = t; } };
}

// ---- players ------------------------------------------------------------------------
// The display name is free text and can copy somebody else's, so the handle is
// always shown with it.
export function nameNodes(p) {
  const handle = (p && p.handle) || '(gone)';
  const display = (p && p.display) || '';
  if (!display || display === handle) return [h('b', { text: handle })];
  return [h('b', { text: display }), ' ', h('span', { class: 'so-handle', text: '@' + handle })];
}
// One row for one player. With onOpen the left part is a button (it opens the
// player sheet); buttons on the right sit next to it, never inside it.
export function playerRow(p, { sub = null, right = null, onOpen = null, size = 44, ref = '', cls = '' } = {}) {
  const inner = [avatar(p, size), h('span', { class: 'grow so-who' }, h('span', { class: 'so-name' }, nameNodes(p)), sub ? h('span', { class: 's' }, sub) : null)];
  const main = onOpen && p && p.id ? h('button', { type: 'button', class: 'so-main', onclick: () => onOpen(p) }, inner) : h('div', { class: 'so-main' }, inner);
  const row = h('div', { class: 'so-row ' + cls }, main, right ? h('div', { class: 'so-acts' }, right) : null);
  if (ref) row.dataset.ref = ref;
  return row;
}
// "Mining run · Aaron Halo · MOLE"
export function doing(p) { return [p.activity, p.place, p.ship].filter(Boolean).join(' · '); }

// What this player is to the one holding the tablet.
export function relation(id) {
  const s = state();
  if (!id) return 'gone';
  if (s.me && s.me.id === id) return 'me';
  if ((s.blocked || []).some((b) => b.id === id)) return 'blocked';
  if ((s.friends || []).some((f) => f.id === id)) return 'friend';
  const rq = s.requests || {};
  if ((rq.in || []).some((r) => r.id === id)) return 'asksMe';
  if ((rq.out || []).some((r) => r.id === id)) return 'asked';
  return 'none';
}

// ---- audiences, times ---------------------------------------------------------------
// Who a beacon or a group post can be shown to, as choices for a form.
export function audiences(withParty) {
  const s = state();
  const out = [{ value: 'friends', label: 'My friends', ico: 'users' }];
  if (withParty && s.party) out.push({ value: 'party', label: 'My party', ico: 'flag' });
  for (const o of s.orgs || []) if (o && o.id) out.push({ value: 'org:' + o.id, label: `[${o.tag}] ${o.name}`, ico: 'escort' });
  out.push({ value: 'hub', label: 'Everyone on this hub', ico: 'globe' });
  return out;
}
export function audienceText(x) {
  if (x.scope === 'hub') return 'Everyone on this hub';
  if (x.scope === 'friends') return x.mine ? 'Your friends' : 'Friends';
  if (x.scope === 'party') return x.mine ? 'Your party' : 'Party';
  return x.scopeName || 'Org members';
}
// Times come from the hub's clock, which may be another machine: these are
// only ever shown, never used to decide anything.
export function leftText(until) {
  const ms = until - Date.now();
  if (!(ms > 0)) return 'ending now';
  if (ms < 60000) return 'under a minute left';
  return fmt.span(ms) + ' left';
}
export const agoText = (at) => (at ? fmt.ago(at) : '');
export const plural = (n, one, many) => `${n} ${n === 1 ? one : many || one + 's'}`;

// Brings one card or row into view and lights it up for a moment (used when a
// notice is tapped). Ids are compared as plain strings, never put in a selector.
export function flash(root, id) {
  if (!root || !id) return false;
  for (const el of root.querySelectorAll('[data-ref]')) {
    if (el.dataset.ref !== id) continue;
    el.scrollIntoView({ block: 'center' });
    el.classList.remove('so-flash');
    void el.offsetWidth;
    el.classList.add('so-flash');
    setTimeout(() => el.classList.remove('so-flash'), 2400);
    return true;
  }
  return false;
}
