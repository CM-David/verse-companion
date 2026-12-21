// Countdown timers that every paired tablet shares. A finished timer shows
// a message and is read out (if spoken alerts are on); it never does
// anything in the game.
import { h, clear, saved, fmt, toast, formSheet, uid, emit, setText } from '../core.js';
import { speak } from '../alerts.js';

const KEY = 'timers';
const EMPTY = { v: 1, list: [] };
let doc = EMPTY, root = null, listEl = null, started = false, firstLoad = true;
const rung = new Set();     // finished timers already announced on this tablet
const rows = new Map();     // id -> { row, left, fill, sub }

export function addTimer(label, seconds) {
  const now = Date.now();
  seconds = Math.max(1, Math.round(seconds));
  return saved.update(KEY, EMPTY, (d) => {
    d.list = Array.isArray(d.list) ? d.list : [];
    d.list.push({ id: uid(), label: String(label).slice(0, 60), start: now, ends: now + seconds * 1000, secs: seconds });
    if (d.list.length > 40) d.list = d.list.slice(-40);
    return d;
  });
}
function change(fn) { return saved.update(KEY, EMPTY, (d) => { d.list = Array.isArray(d.list) ? d.list : []; fn(d); return d; }).catch((e) => toast(e.message, 'bad')); }

function check() {
  const now = Date.now();
  let due = 0;
  for (const t of doc.list) {
    if (t.ends > now) continue;
    due++;
    if (rung.has(t.id)) continue;
    rung.add(t.id);
    if (now - t.ends < 90000) {
      toast(`Timer done: ${t.label}`, 'ok');
      speak(`Timer done. ${t.label}`);
    }
  }
  emit('badge', { id: 'more', n: due });
  if (root && !root.hidden) tickRows(now);
}

// startTimerWatch runs once per page, whether or not the tool was opened.
export function startTimerWatch() {
  if (started) return;
  started = true;
  saved.watch(KEY, EMPTY, (v) => {
    doc = v && Array.isArray(v.list) ? v : EMPTY;
    if (firstLoad) {
      // Do not announce timers that ran out before this page was opened.
      firstLoad = false;
      for (const t of doc.list) if (t.ends <= Date.now() - 5000) rung.add(t.id);
    }
    drawList();
  });
  setInterval(check, 1000);
}

function tickRows(now) {
  for (const t of doc.list) {
    const r = rows.get(t.id);
    if (!r) continue;
    const left = (t.ends - now) / 1000;
    const done = left <= 0;
    r.row.classList.toggle('done', done);
    setText(r.left, done ? 'Done' : fmt.dur(left));
    setText(r.sub, done ? `Finished ${fmt.ago(t.ends)}` : `Rings at ${fmt.clock(t.ends)}`);
    r.fill.style.width = (done ? 100 : Math.max(0, Math.min(100, (1 - left / Math.max(1, t.secs)) * 100))).toFixed(1) + '%';
  }
}

function drawList() {
  if (!listEl) return;
  clear(listEl);
  rows.clear();
  const list = doc.list.slice().sort((a, b) => a.ends - b.ends);
  if (!list.length) {
    listEl.append(h('div', { class: 'empty' }, h('b', { text: 'No timers yet' }), 'Start one above. Timers keep running on the PC helper’s shared list, so every paired tablet sees them.'));
    return;
  }
  for (const t of list) {
    const left = h('div', { class: 'left' });
    const sub = h('div', { class: 'fine' });
    const fill = h('i');
    const row = h('div', { class: 'mo-timer' },
      h('div', { class: 'grow' }, h('div', { class: 't', style: { fontWeight: '650' }, text: t.label }), sub),
      h('div', { class: 'row' }, left,
        h('button', { type: 'button', class: 'btn small', text: '+1 min', onclick: () => change((d) => { const x = d.list.find((y) => y.id === t.id); if (x) { x.ends = Math.max(x.ends, Date.now()) + 60000; x.secs += 60; rung.delete(t.id); } }) }),
        h('button', { type: 'button', class: 'btn small', text: 'Again', onclick: () => change((d) => { const x = d.list.find((y) => y.id === t.id); if (x) { x.start = Date.now(); x.ends = x.start + x.secs * 1000; rung.delete(t.id); } }) }),
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Remove timer', text: '✕', onclick: () => change((d) => { d.list = d.list.filter((y) => y.id !== t.id); }) })),
      h('div', { class: 'bar' }, fill));
    rows.set(t.id, { row, left, fill, sub });
    listEl.append(row);
  }
  tickRows(Date.now());
}

async function custom() {
  const v = await formSheet({
    title: 'New timer',
    fields: [
      { key: 'label', label: 'What is it for?', placeholder: 'e.g. Refinery job at CRU-L1', max: 60 },
      { key: 'min', label: 'Minutes', type: 'number', value: 15, min: 0, required: true },
      { key: 'sec', label: 'Extra seconds', type: 'number', value: 0, min: 0 },
    ],
    okLabel: 'Start',
  });
  if (!v) return;
  const secs = Math.round((v.min || 0) * 60 + (v.sec || 0));
  if (secs < 1 || secs > 7 * 86400) { toast('Pick a time between one second and seven days.', 'bad'); return; }
  await addTimer(v.label || fmt.span(secs * 1000) + ' timer', secs);
}

export default {
  id: 'timers',
  title: 'Timers',
  blurb: 'Countdowns for claims, refinery jobs, cooldowns and breaks.',
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="13.5" r="7.5"/><path d="M12 9.5v4l2.5 2M9.5 3h5M12 3v3"/></svg>',
  hint() {
    const now = Date.now();
    const done = doc.list.filter((t) => t.ends <= now).length, run = doc.list.length - done;
    return done ? `${done} done` : run ? `${run} running` : '';
  },
  mount(el) {
    root = el;
    const quick = h('div', { class: 'mo-quick' });
    for (const m of [1, 3, 5, 10, 15, 20, 30, 45, 60, 90]) {
      quick.append(h('button', { type: 'button', class: 'btn', text: m + ' min', onclick: () => addTimer(m + ' min timer', m * 60).catch((e) => toast(e.message, 'bad')) }));
    }
    quick.append(h('button', { type: 'button', class: 'btn primary', text: 'Custom…', onclick: custom }));
    listEl = h('div', { class: 'stack' });
    el.append(
      h('div', { class: 'card' }, h('h3', { text: 'Start a timer' }), quick,
        h('p', { class: 'fine', style: { marginTop: '10px' }, text: 'Tip: open a ship in the Ships tool to start a timer with its insurance claim time.' })),
      h('div', { class: 'card' }, h('h3', { text: 'Timers' }), listEl));
    startTimerWatch();
    drawList();
  },
  show() { drawList(); },
};
