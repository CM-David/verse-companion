// Notes and a savings goal, shared by every paired tablet. The goal bar
// reads the live wallet balance on this tablet only.
import { h, clear, saved, fmt, toast, formSheet, uid, state, num } from '../core.js';

const KEY = 'notes';
const fresh = () => ({ v: 1, goal: null, notes: [] });
let doc = fresh(), root = null, goalEl = null, lastGoal = '';

function change(fn) {
  return saved.update(KEY, fresh(), (d) => {
    if (!d || !Array.isArray(d.notes)) d = fresh();
    fn(d);
    return d;
  }).catch((e) => toast(e.message, 'bad'));
}

function balance() {
  const st = state.frame && state.frame.actor && state.frame.actor.state;
  if (st && st.uecBalance !== undefined && num(st.uecBalance) > 0) return num(st.uecBalance);
  const s = state.status && state.status.session;
  return s && num(s.uec) > 0 ? num(s.uec) : null;
}

function drawGoal() {
  if (!goalEl) return;
  const g = doc.goal;
  const bal = balance();
  const sess = state.status && state.status.session;
  const key = JSON.stringify([g, bal, sess && Math.round(num(sess.playMs) / 60000)]);
  if (key === lastGoal) return;
  lastGoal = key;
  clear(goalEl);
  if (!g) {
    goalEl.append(h('div', { class: 'empty' }, h('b', { text: 'No savings goal' }), 'Set a target, for example the price of a ship, and watch the bar fill as you earn.'),
      h('div', { class: 'row', style: { justifyContent: 'center' } }, h('button', { type: 'button', class: 'btn primary', text: 'Set a goal', onclick: editGoal })));
    return;
  }
  const ratio = bal === null ? 0 : Math.min(1, bal / g.amount);
  const fill = h('i'); fill.style.width = (ratio * 100).toFixed(1) + '%';
  const togo = bal === null ? null : Math.max(0, g.amount - bal);
  let pace = '';
  if (sess && togo > 0 && num(sess.playMs) > 300000) {
    const perHour = ((num(sess.earned) - num(sess.spent)) / num(sess.playMs)) * 3600000;
    if (perHour > 0) pace = `At this session’s pace (${fmt.short(perHour)} an hour) that is about ${fmt.span((togo / perHour) * 3600000)} of play.`;
  }
  goalEl.append(
    h('div', { class: 'row wrap' },
      h('div', { class: 'grow' }, h('div', { class: 'label', text: 'Saving for' }), h('div', { class: 'mid', text: g.name })),
      h('button', { type: 'button', class: 'btn small', text: 'Change', onclick: editGoal })),
    h('div', { class: 'row between', style: { marginTop: '10px' } },
      h('span', { class: 'big' }, bal === null ? '–' : (ratio * 100).toFixed(ratio >= 0.1 ? 0 : 1) + '%'),
      h('span', { class: 'muted', text: `${bal === null ? '–' : fmt.int(bal)} of ${fmt.int(g.amount)} aUEC` })),
    h('div', { class: 'bar thick' + (ratio >= 1 ? ' ok' : ''), style: { marginTop: '8px' } }, fill),
    h('p', { class: 'muted', style: { marginTop: '8px' }, text: bal === null ? 'Your balance shows here once the game is connected.' : togo === 0 ? 'You have enough. Go and get it.' : `${fmt.int(togo)} aUEC to go. ${pace}` }));
}

async function editGoal() {
  const g = doc.goal;
  const v = await formSheet({
    title: 'Savings goal',
    fields: [
      { key: 'name', label: 'What are you saving for?', required: true, max: 50, value: g ? g.name : '', placeholder: 'e.g. Cutlass Black' },
      { key: 'amount', label: 'Price in aUEC', type: 'number', required: true, min: 1, value: g ? g.amount : '' },
    ],
    extraActions: g ? [{ id: 'remove', label: 'Remove goal', kind: 'danger' }] : [],
  });
  if (!v) return;
  if (v._action === 'remove') { change((d) => { d.goal = null; }); return; }
  if (!(v.amount > 0)) { toast('The price must be more than zero.', 'bad'); return; }
  change((d) => { d.goal = { name: v.name, amount: Math.round(v.amount) }; });
}

async function editNote(n) {
  const v = await formSheet({
    title: n ? 'Note' : 'New note', wide: true,
    fields: [
      { key: 'title', label: 'Title', max: 60, value: n ? n.title : '', placeholder: 'e.g. Good mining spots' },
      { key: 'text', label: 'Text', type: 'textarea', max: 4000, value: n ? n.text : '' },
    ],
    extraActions: n ? [{ id: 'remove', label: 'Delete', kind: 'danger' }] : [],
  });
  if (!v) return;
  if (v._action === 'remove') { change((d) => { d.notes = d.notes.filter((x) => x.id !== n.id); }); return; }
  if (!v.title && !v.text) return;
  change((d) => {
    if (n) { const x = d.notes.find((y) => y.id === n.id); if (x) Object.assign(x, { title: v.title, text: v.text, updated: Date.now() }); } else if (d.notes.length < 200) d.notes.unshift({ id: uid(), title: v.title, text: v.text, updated: Date.now() });
  });
}

function draw() {
  if (!root) return;
  clear(root);
  lastGoal = '';
  goalEl = h('div');
  const grid = h('div', { class: 'mo-notes' });
  for (const n of doc.notes) {
    grid.append(h('button', { type: 'button', class: 'mo-note', onclick: () => editNote(n) },
      h('b', { text: n.title || 'Untitled' }), h('span', { text: n.text || '' }), h('div', { class: 'fine', style: { marginTop: '6px' }, text: n.updated ? fmt.ago(n.updated) : '' })));
  }
  root.append(
    h('div', { class: 'card' }, h('h3', { text: 'Savings goal' }), goalEl),
    h('div', { class: 'card' }, h('h3', null, 'Notes', h('button', { type: 'button', class: 'btn small right', text: '+ New note', onclick: () => editNote(null) })),
      doc.notes.length ? grid : h('div', { class: 'empty', text: 'Keep prices, routes, loadouts or reminders here. Notes are stored on your PC and show on every paired tablet.' })));
  drawGoal();
}

export default {
  id: 'notes',
  title: 'Notes and goal',
  blurb: 'A notepad and a savings goal that tracks your balance.',
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 4.500h14v10l-5 5H5z"/><path d="M14 19.500v-5h5M8.5 9h7M8.5 12.500h4"/></svg>',
  hint() {
    const g = doc.goal, bal = balance();
    return g && bal !== null ? Math.min(100, Math.floor((bal / g.amount) * 100)) + '% of goal' : '';
  },
  mount(el) {
    root = el;
    saved.watch(KEY, fresh(), (v) => { doc = v && Array.isArray(v.notes) ? v : fresh(); draw(); });
  },
  show() { drawGoal(); },
  onStatus() { drawGoal(); },
};
