// Org operations: the calendar of planned sessions, with slots to sign up for.
import { h, confirmSheet, openSheet, fmt, toast } from '../core.js';
import { hubDo, nameOf } from '../hub.js';
import { tap, sync, sigOf, emptyBox, button, choice, field, dialog, plural, fact, playerRow } from '../social/ui.js';
import { oneOf } from '../social/boards.js';
import { openPlayer } from '../social/player.js';
import { pickPlace } from '../pickers.js';
import { addTimer } from '../more/timers.js';

const KINDS = ['Mining', 'Salvage', 'Cargo', 'Combat', 'Bounties', 'Racing', 'Training', 'Meeting', 'Social'];
const pad = (n) => String(n).padStart(2, '0');
const toLocal = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const fromLocal = (v) => { const t = new Date(v).getTime(); return isNaN(t) ? 0 : t; };
const lengthText = (min) => (min % 60 ? fmt.span(min * 60000) : min / 60 + ' h');

function opForm(org, op) {
  const title = field('Title', { max: 80, value: op ? op.title : '', placeholder: 'For example: Aaron Halo mining night' });
  const kind = field('Kind', { max: 24, value: op ? op.kind : '', placeholder: 'For example: Mining' });
  const kinds = h('div', { class: 'chips' }, KINDS.map((k) => h('button', { type: 'button', class: 'chip', text: k, onclick: () => { kind.input.value = k; } })));
  const tomorrow = new Date(Date.now() + 86400000);
  tomorrow.setHours(20, 0, 0, 0);
  const start = h('input', { class: 'input', type: 'datetime-local', value: toLocal(op ? op.start : tomorrow.getTime()) });
  const lens = [60, 90, 120, 180, 240];
  if (op && !lens.includes(op.minutes)) lens.push(op.minutes);
  const minutes = oneOf(lens.sort((a, b) => a - b).map((m) => ({ value: m, label: lengthText(m) })), op ? op.minutes : 120);
  const place = field('Where', { max: 60, value: op ? op.place : '', placeholder: 'Type it, or pick a place' });
  const pick = button('Pick', '', async () => { const v = await pickPlace({ title: 'Where' }); if (v) place.input.value = v.slice(0, 60); }, 'pin');
  const brief = field('Briefing', { max: 1500, area: true, rows: 4, value: op ? op.brief : '', placeholder: 'The plan, what to bring, where to meet' });
  const rows = [];
  const box = h('div', { class: 'og-slots' });
  const addRow = (role, count) => {
    if (rows.length >= 12) { toast('An operation can have up to 12 kinds of slots.'); return; }
    const r = {
      role: h('input', { class: 'input', type: 'text', maxlength: 24, placeholder: 'Role, for example Scout', value: role || '', autocomplete: 'off' }),
      count: h('input', { class: 'input', type: 'number', inputmode: 'numeric', min: 1, max: 100, value: String(count || 1), 'aria-label': 'Seats' }),
    };
    r.el = h('div', { class: 'og-slot' }, r.role, r.count, h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Remove this slot', onclick: () => { rows.splice(rows.indexOf(r), 1); r.el.remove(); } }, '✕'));
    rows.push(r);
    box.append(r.el);
  };
  for (const s of (op && op.slots) || []) addRow(s.role, s.count);
  dialog({ title: op ? 'Edit operation' : 'Plan an operation', ok: op ? 'Save' : 'Plan it', done: op ? 'Saved.' : 'Planned. Every member gets a notice.', wide: true,
    body: [title.el, h('div', { class: 'so-two' }, h('label', { class: 'field' }, h('span', { text: 'Starts (your local time)' }), start), kind.el), kinds,
      h('div', { class: 'label', text: 'Planned length' }), minutes.el, h('div', { class: 'so-inline' }, place.el, pick), brief.el,
      h('div', { class: 'label', text: 'Slots to sign up for (optional): role and seats' }), box, h('div', null, button('Add a slot', 'small', () => addRow('', 1), 'plus'))],
    send: ({ fail }) => {
      const at = fromLocal(start.value);
      if (!title.value) { fail('Give the operation a title.'); return false; }
      if (!at) { fail('Pick a start time.'); return false; }
      const slots = rows.filter((r) => r.role.value.trim()).map((r) => ({ role: r.role.value.trim(), count: Math.min(100, Math.max(1, Math.round(Number(r.count.value)) || 1)) }));
      return hubDo('org.op', { orgId: org.id, op: { title: title.value, start: at, minutes: minutes.value, kind: kind.value, place: place.value, brief: brief.value, slots, ...(op ? { id: op.id } : {}) } });
    } });
}

function whoSheet(op) {
  const group = (ans, title) => {
    const list = (op.rsvps || []).filter((r) => r.answer === ans);
    return list.length ? [h('div', { class: 'label', text: `${title} (${list.length})` }), h('div', { class: 'so-list' }, list.map((r) => playerRow(r, { sub: r.role || '', onOpen: openPlayer, size: 36 })))] : null;
  };
  openSheet({ title: op.title, body: [group('yes', 'Coming'), group('maybe', 'Maybe'), group('no', 'Not coming'), (op.rsvps || []).length ? null : h('p', { class: 'muted', text: 'Nobody has answered yet.' })] });
}

function answer(org, op, ans, btn) {
  const same = op.my && op.my.answer === ans;
  const send = (role) => tap(btn, () => hubDo('org.rsvp', { orgId: org.id, opId: op.id, answer: same && role === undefined ? 'none' : ans, ...(role ? { role } : {}) }));
  if (ans === 'no' || !(op.slots || []).length || same) { send(undefined); return; }
  // Yes or maybe on an operation with slots: ask which seat.
  const sh = openSheet({ title: ans === 'yes' ? 'Which slot do you take?' : 'Which slot would you take?', body: h('div', { class: 'so-menu' },
    op.slots.map((s) => {
      const full = ans === 'yes' && s.taken >= s.count;
      const b = button(`${s.role} · ${s.taken} of ${s.count} taken`, '', () => { sh.close(); send(s.role); });
      if (full) b.disabled = true;
      return b;
    }),
    button('No particular slot', 'ghost', () => { sh.close(); send(''); })) });
}

export function opsTab() {
  const bar = h('div', { class: 'so-bar' });
  const list = h('div', { class: 'og-ops' });
  const el = h('div', { class: 'so-tab' }, bar, list);

  async function remove(btn, org, op) {
    if (!(await confirmSheet('Remove “' + op.title + '”?', op.start + op.minutes * 60000 > Date.now() ? 'Members who said yes or maybe are told that it was cancelled.' : 'It is taken off the calendar.', 'Remove', true))) return;
    tap(btn, () => hubDo('org.opRemove', { orgId: org.id, id: op.id }), 'Operation removed.');
  }
  function remind(op) {
    const until = (op.start - Date.now()) / 1000;
    const early = until > 900;
    addTimer(op.title, Math.max(5, early ? until - 600 : until)).then(
      () => toast(early ? 'Reminder set for 10 minutes before the start. It rings on any screen (More, Timers).' : 'Reminder set for the start. It rings on any screen (More, Timers).', 'ok'),
      (e) => toast(e.message || 'Could not set the reminder.', 'bad'));
  }
  function card(org, op, now, canPlan) {
    const end = op.start + op.minutes * 60000;
    const past = end <= now, running = op.start <= now && !past;
    const when = past ? 'ended ' + fmt.ago(end) : running ? 'running now' : 'in ' + fmt.span(op.start - now);
    const mine = op.my ? op.my.answer : '';
    return h('div', { class: 'card og-op' + (past ? ' past' : ''), dataset: { ref: op.id } },
      h('div', { class: 'so-post-head' },
        h('div', { class: 'grow' }, op.kind ? h('div', { class: 'chips' }, h('span', { class: 'chip acc', text: op.kind })) : null,
          h('div', { class: 'so-post-title so-wrap', text: op.title }),
          h('div', { class: 'muted', text: `${fmt.dayTime(op.start)} · ${lengthText(op.minutes)} · planned by ${nameOf(op.by)}` })),
        h('span', { class: 'chip ' + (running ? 'ok' : ''), text: when })),
      op.place ? fact('pin', op.place) : null,
      op.brief ? h('p', { class: 'so-pre sel', text: op.brief }) : null,
      (op.slots || []).length ? h('div', { class: 'chips' }, op.slots.map((s) => h('span', { class: 'chip ' + (s.taken >= s.count ? 'off' : ''), text: `${s.role} ${s.taken}/${s.count}` }))) : null,
      mine && op.my.role ? h('div', { class: 'muted', text: 'Your slot: ' + op.my.role }) : null,
      h('div', { class: 'so-actrow' },
        past ? h('span', { class: 'muted', text: `${op.yes} came or said yes, ${op.maybe} maybe, ${op.no} no` }) : [
          choice(`Yes · ${op.yes}`, mine === 'yes', (b) => answer(org, op, 'yes', b), 'check'),
          choice(`Maybe · ${op.maybe}`, mine === 'maybe', (b) => answer(org, op, 'maybe', b)),
          choice(`No · ${op.no}`, mine === 'no', (b) => answer(org, op, 'no', b), 'close')],
        button('Who', 'ghost', () => whoSheet(op), 'users'),
        !past && !running ? button('Remind me', 'ghost', () => remind(op), 'clock') : null,
        canPlan ? button('Edit', 'ghost', () => opForm(org, op), 'edit') : null,
        canPlan ? button('Remove', 'ghost danger', (b) => remove(b, org, op)) : null));
  }

  function refresh(org) {
    const my = org.my || { perms: {} };
    const now = Date.now();
    const ops = org.ops || [];
    const coming = ops.filter((o) => o.start + o.minutes * 60000 > now);
    const past = ops.filter((o) => o.start + o.minutes * 60000 <= now).reverse().slice(0, 12);
    sync(bar, sigOf(org.id, coming.length, my.perms.ops), () => [
      h('div', { class: 'grow' }, h('b', { text: 'Operations' }), h('div', { class: 'muted', text: coming.length ? plural(coming.length, 'operation') + ' planned. Times are shown in your local time.' : 'Planned sessions for the org, with slots to sign up for.' })),
      my.perms.ops ? button('Plan an operation', 'primary', () => opForm(org, null), 'plus') : null]);
    sync(list, sigOf(org.id, ops, my.perms.ops, Math.floor(now / 60000)), () => [
      coming.length ? coming.map((o) => card(org, o, now, my.perms.ops)) : emptyBox('Nothing planned', my.perms.ops ? 'Plan the first operation: pick a time, say what you will do and which seats need filling.' : 'When someone plans an operation it shows up here, and you get a notice.'),
      past.length ? h('div', { class: 'label og-past-label', text: 'Earlier' }) : null,
      past.map((o) => card(org, o, now, my.perms.ops))]);
  }
  return { el, refresh };
}
