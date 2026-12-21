// Logbook: one entry per play session, written by the helper on the PC
// (sessions longer than a minute). Everything stays on your own PC.
import { h, clear, saved, fmt, openSheet, confirmSheet, toast, state, num } from '../core.js';
import { barChart } from './chart.js';

const KEY = 'logbook';
let entries = [], root = null, live = null, chart = null, lastDraw = 0;

const net = (e) => num(e.earned) - num(e.spent);
const signed = (v) => (v > 0 ? '+' : v < 0 ? '−' : '') + fmt.int(Math.abs(v));
const shortDay = (ms) => new Date(ms).toLocaleDateString([], { day: 'numeric', month: 'short' });

function remove(e) {
  return saved.update(KEY, [], (list) => (Array.isArray(list) ? list : []).filter((x) => !(x.start === e.start && x.player === e.player)))
    .catch((err) => toast(err.message, 'bad'));
}

function openEntry(e, isLive) {
  const chips = (title, list) => (list && list.length ? h('div', null, h('div', { class: 'label', style: { marginBottom: '6px' }, text: title }), h('div', { class: 'chips' }, list.map((x) => h('span', { class: 'chip', text: x })))) : null);
  const dl = h('dl', { class: 'kv' });
  const add = (k, v) => { if (v !== null && v !== undefined && v !== '') dl.append(h('dt', { text: k }), h('dd', { text: String(v) })); };
  add('Pilot', e.player);
  add('Started', fmt.dayTime(e.start));
  add('Time played', fmt.span(e.playMs));
  add('Earned', fmt.int(e.earned) + ' aUEC');
  add('Spent', fmt.int(e.spent) + ' aUEC');
  add('Net', signed(net(e)) + ' aUEC');
  add('Balance at the end', e.uec ? fmt.int(e.uec) + ' aUEC' : null);
  add('Quantum jumps', e.jumps ? `${e.jumps} · ${fmt.dist(e.jumpM)}` : '0');
  add('Top speed', e.topSpeed ? fmt.int(e.topSpeed) + ' m/s' : null);
  add('Contracts finished', e.done || 0);
  add('Deaths', e.deaths || 0);
  add('Downed', e.downed || 0);
  const actions = [{ label: 'Close', kind: 'primary' }];
  if (!isLive) actions.unshift({ label: 'Delete entry', kind: 'danger', onClick: async () => { if (await confirmSheet('Delete this session?', 'It is removed from the logbook on every paired tablet.', 'Delete', true)) await remove(e); } });
  openSheet({
    title: isLive ? 'This session' : fmt.day(e.start), wide: true,
    body: h('div', { class: 'stack' }, dl, chips('Ships flown', e.ships), chips('Places visited', e.places), chips('Contracts tracked', e.contracts), chips('Blueprints received', e.blueprints)),
    actions,
  });
}

function draw() {
  if (!root) return;
  lastDraw = Date.now();
  clear(root);
  const all = entries.slice().sort((a, b) => b.start - a.start);
  const showLive = live && num(live.playMs) > 0 && !all.some((e) => e.start === live.start && e.player === live.player);
  const forTotals = showLive ? [live, ...all] : all;
  const sum = (f) => forTotals.reduce((s, e) => s + num(f(e)), 0);
  const tile = (label, value, unit) => h('div', { class: 'mo-stat' }, h('div', { class: 'label', text: label }), h('div', { class: 'v' }, value, unit ? h('small', { text: unit }) : null));
  const demo = state.info && state.info.demo;

  root.append(h('div', { class: 'card' }, h('h3', { text: 'All time' }),
    h('div', { class: 'mo-stats' },
      tile('Sessions', fmt.int(forTotals.length)),
      tile('Time played', fmt.span(sum((e) => e.playMs))),
      tile('Net aUEC', signed(sum(net))),
      tile('Quantum jumps', fmt.int(sum((e) => e.jumps))),
      tile('Jump distance', fmt.dist(sum((e) => e.jumpM))),
      tile('Deaths', fmt.int(sum((e) => e.deaths))))));

  const recent = (showLive ? [live, ...all] : all).slice(0, 30).reverse();
  if (recent.length >= 2) {
    chart = barChart({ height: 180, label: 'Net earnings per session' });
    root.append(h('div', { class: 'card' }, h('h3', { text: 'Net earnings per session (aUEC)' }), chart.el,
      h('p', { class: 'fine', text: 'Bars above the line are sessions that ended richer, bars below it poorer. Tap a bar for the amount; the list below has every number.' })));
    chart.set(recent.map((e) => ({ label: shortDay(e.start), v: net(e), tip: signed(net(e)) + ' aUEC' })));
  }

  const list = h('div', { class: 'mo-rows' });
  const row = (e, isLive) => {
    const n = net(e);
    list.append(h('button', { type: 'button', class: 'mo-row', onclick: () => openEntry(e, isLive) },
      h('div', { class: 'grow' },
        h('div', { class: 't' }, isLive ? 'This session' : fmt.dayTime(e.start), isLive ? h('span', { class: 'chip acc', style: { marginLeft: '8px' }, text: 'Live' }) : null),
        h('div', { class: 's', text: [fmt.span(e.playMs), (e.ships || []).slice(0, 2).join(', '), (e.places || []).length ? (e.places || []).length + ' places' : null, e.deaths ? (e.deaths === 1 ? '1 death' : e.deaths + ' deaths') : null].filter(Boolean).join(' · ') })),
      h('div', { class: 'num' }, h('span', { class: n > 0 ? 'ok-t' : n < 0 ? 'bad-t' : '', text: signed(n) }), h('small', { text: 'aUEC net' }))));
  };
  if (showLive) row(live, true);
  for (const e of all) row(e, false);
  const card = h('div', { class: 'card' }, h('h3', { text: 'Sessions' }));
  if (!showLive && !all.length) {
    card.append(h('div', { class: 'empty' }, h('b', { text: 'Nothing logged yet' }), 'Each play session longer than a minute is written here automatically while the helper runs.'));
  } else card.append(list);
  if (demo) card.append(h('div', { class: 'note', style: { marginTop: '10px' }, text: 'Demo mode: the made-up flight is shown as “This session” but is not written to the logbook.' }));
  root.append(card);
}

export default {
  id: 'logbook',
  title: 'Logbook',
  blurb: 'Every session: time played, money made, jumps, places and ships.',
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3.500h11a1.5 1.5 0 0 1 1.5 1.500v15.500H7.500A1.5 1.5 0 0 1 6 19z"/><path d="M6 19a1.5 1.5 0 0 1 1.5-1.500h11M9.5 8h5.500M9.5 11.500h5.5"/></svg>',
  hint() { return entries.length ? entries.length + (entries.length === 1 ? ' session' : ' sessions') : ''; },
  mount(el) {
    root = el;
    live = state.status && state.status.session;
    saved.watch(KEY, [], (v) => { entries = Array.isArray(v) ? v : []; draw(); });
  },
  show() { draw(); },
  onStatus(st) {
    live = st && st.session;
    // the live row changes slowly; redraw now and then, never under an open sheet
    if (Date.now() - lastDraw > 15000 && !document.querySelector('#sheet-root .sheet')) draw();
  },
};
