// Crew payout calculator: one person holds the money and pays the others.
// Shares can be weighted, costs are paid back first, and the transfer fee
// can be carried by everyone instead of only the person paying out.
import { h, clear, saved, fmt, toast, formSheet, openSheet, uid, state, num } from '../core.js';

const KEY = 'split';
const fresh = () => ({ v: 1, total: 0, fee: 0.5, fair: true, payer: 'a', crew: [{ id: 'a', name: 'Me', shares: 1, cost: 0 }, { id: 'b', name: 'Crew 2', shares: 1, cost: 0 }] });
let doc = fresh(), root = null, resultEl = null, totalInput = null;

function change(fn) {
  return saved.update(KEY, fresh(), (d) => {
    if (!d || !Array.isArray(d.crew)) d = fresh();
    fn(d);
    return d;
  }).catch((e) => toast(e.message, 'bad'));
}

// work out who gets what. Returns { rows, fees, left, problem }.
export function settle(d) {
  const crew = d.crew.filter((c) => c.shares > 0 || c.cost > 0);
  const P = Math.max(0, num(d.total)), f = Math.max(0, num(d.fee)) / 100;
  const payer = crew.find((c) => c.id === d.payer) || crew[0];
  if (!payer) return { rows: [], fees: 0, left: 0, problem: 'Add at least one crew member.' };
  const W = crew.reduce((s, c) => s + num(c.shares), 0);
  const C = crew.reduce((s, c) => s + num(c.cost), 0);
  if (W <= 0) return { rows: [], fees: 0, left: 0, problem: 'Give at least one person a share.' };
  if (C > P) return { rows: [], fees: 0, left: 0, problem: 'The costs to pay back are more than the money to share.' };
  const others = crew.filter((c) => c !== payer);
  const Wo = others.reduce((s, c) => s + num(c.shares), 0), Co = others.reduce((s, c) => s + num(c.cost), 0);
  let perShare;
  if (d.fair) perShare = (P - (1 + f) * Co - num(payer.cost)) / ((1 + f) * Wo + num(payer.shares));
  else perShare = (P - C) / W;
  if (perShare < 0) return { rows: [], fees: 0, left: 0, problem: 'After costs and fees there is nothing left to share.' };
  const rows = [];
  let sent = 0, fees = 0;
  for (const c of others) {
    const amount = Math.floor(num(c.cost) + perShare * num(c.shares));
    const fee = Math.ceil(amount * f);
    sent += amount; fees += fee;
    rows.push({ id: c.id, name: c.name, amount, fee, payer: false, shares: num(c.shares), cost: num(c.cost) });
  }
  const keeps = Math.floor(P - sent - fees);
  rows.unshift({ id: payer.id, name: payer.name, amount: keeps, fee: 0, payer: true, shares: num(payer.shares), cost: num(payer.cost) });
  return { rows, fees, left: P - sent - fees - keeps, problem: '' };
}

function summaryText(d, r) {
  const lines = [`Payout of ${fmt.int(d.total)} aUEC`];
  for (const x of r.rows) lines.push(x.payer ? `${x.name} keeps ${fmt.int(x.amount)}` : `${x.name} gets ${fmt.int(x.amount)}`);
  if (r.fees) lines.push(`Transfer fees: ${fmt.int(r.fees)} (${d.fee}%${d.fair ? ', shared by everyone' : ', paid by ' + r.rows[0].name})`);
  return lines.join('\n');
}

function drawResult() {
  if (!resultEl) return;
  clear(resultEl);
  const r = settle(doc);
  if (r.problem) { resultEl.append(h('div', { class: 'empty', text: r.problem })); return; }
  if (!num(doc.total)) { resultEl.append(h('div', { class: 'empty', text: 'Type the money to share to see each payout.' })); return; }
  const rows = h('div', { class: 'mo-rows' });
  for (const x of r.rows) {
    rows.append(h('div', { class: 'mo-row' },
      h('div', { class: 'grow' }, h('div', { class: 't', text: x.name }),
        h('div', { class: 's', text: [x.payer ? 'holds the money' : 'send this amount', x.shares !== 1 ? `${x.shares} shares` : null, x.cost ? `incl. ${fmt.int(x.cost)} costs back` : null].filter(Boolean).join(' · ') })),
      h('div', { class: 'num' }, fmt.int(x.amount), h('small', { text: x.payer ? 'keeps' : x.fee ? `+ ${fmt.int(x.fee)} fee` : 'aUEC' }))));
  }
  resultEl.append(rows,
    h('div', { class: 'chips', style: { marginTop: '10px' } },
      h('span', { class: 'chip', text: `Fees in total: ${fmt.int(r.fees)} aUEC` }),
      h('span', { class: 'chip' + (doc.fair ? ' ok' : ''), text: doc.fair ? 'Fee shared by everyone' : `Fee paid by ${r.rows[0].name}` })),
    h('div', { class: 'row', style: { marginTop: '12px' } },
      h('button', { type: 'button', class: 'btn', text: 'Show as text to copy', onclick: () => showText(summaryText(doc, r)) })));
}

async function showText(text) {
  let copied = false;
  try { if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); copied = true; } } catch { /* fall through */ }
  const area = h('textarea', { class: 'input sel', readonly: true, style: { minHeight: '180px' } });
  area.value = text;
  openSheet({ title: copied ? 'Copied' : 'Payout summary', body: [h('p', { class: 'muted', text: copied ? 'The summary is on the clipboard.' : 'Press and hold the text to copy it.' }), area], actions: [{ label: 'Close', kind: 'primary' }] });
  if (!copied) setTimeout(() => { area.focus(); area.select(); }, 100);
}

async function editMember(c) {
  const v = await formSheet({
    title: c ? 'Crew member' : 'Add crew member',
    fields: [
      { key: 'name', label: 'Name', required: true, max: 30, value: c ? c.name : '' },
      { key: 'shares', label: 'Shares', type: 'number', value: c ? c.shares : 1, min: 0, step: 0.5, hint: '1 is a normal share. Use 2 for double, 0.5 for half, 0 for costs only.' },
      { key: 'cost', label: 'Costs to pay back first (aUEC)', type: 'number', value: c ? c.cost : 0, min: 0, hint: 'Fuel, repairs or ammunition this person paid for the crew.' },
    ],
    extraActions: c && doc.crew.length > 1 ? [{ id: 'remove', label: 'Remove', kind: 'danger' }] : [],
  });
  if (!v) return;
  if (v._action === 'remove') { change((d) => { d.crew = d.crew.filter((x) => x.id !== c.id); if (d.payer === c.id && d.crew[0]) d.payer = d.crew[0].id; }); return; }
  const shares = Math.max(0, Math.min(100, num(v.shares))), cost = Math.max(0, Math.round(num(v.cost)));
  change((d) => {
    if (c) { const x = d.crew.find((y) => y.id === c.id); if (x) Object.assign(x, { name: v.name, shares, cost }); } else if (d.crew.length < 40) d.crew.push({ id: uid(), name: v.name, shares, cost });
  });
}

function draw() {
  if (!root) return;
  clear(root);
  totalInput = h('input', { class: 'input', type: 'number', inputmode: 'numeric', min: 0, placeholder: '0', style: { fontSize: '24px', fontWeight: '700' } });
  totalInput.value = doc.total || '';
  totalInput.addEventListener('input', () => { doc.total = Math.max(0, Math.round(num(totalInput.value))); drawResult(); });
  totalInput.addEventListener('change', () => change((d) => { d.total = Math.max(0, Math.round(num(totalInput.value))); }));
  const sess = state.status && state.status.session;
  const earned = sess ? Math.max(0, Math.round(num(sess.earned))) : 0;
  const fee = h('input', { class: 'input', type: 'number', inputmode: 'decimal', min: 0, max: 20, step: 0.1, style: { width: '110px' } });
  fee.value = doc.fee;
  fee.addEventListener('change', () => change((d) => { d.fee = Math.max(0, Math.min(20, num(fee.value))); }));
  const fair = h('button', { type: 'button', class: 'switch' + (doc.fair ? ' on' : ''), onclick: () => change((d) => { d.fair = !d.fair; }) });

  const crew = h('div', { class: 'mo-rows' });
  for (const c of doc.crew) {
    const isPayer = c.id === doc.payer;
    crew.append(h('div', { class: 'mo-row' },
      h('button', { type: 'button', class: 'chip' + (isPayer ? ' acc' : ' off'), text: isPayer ? 'Holds the money' : 'Make payer', onclick: () => change((d) => { d.payer = c.id; }) }),
      h('button', { type: 'button', class: 'mo-row grow', style: { border: '0', padding: '0', minHeight: '44px' }, onclick: () => editMember(c) },
        h('div', { class: 'grow' }, h('div', { class: 't', text: c.name }), h('div', { class: 's', text: `${c.shares} ${c.shares === 1 ? 'share' : 'shares'}${c.cost ? ` · ${fmt.int(c.cost)} costs back` : ''}` })),
        h('span', { class: 'muted', text: 'Change ›' }))));
  }
  resultEl = h('div');
  root.append(h('div', { class: 'cols' },
    h('div', { class: 'c6 stack' },
      h('div', { class: 'card stack' }, h('h3', { text: 'Money to share' }),
        h('label', { class: 'field' }, h('span', { text: 'aUEC earned by the crew' }), totalInput),
        earned ? h('button', { type: 'button', class: 'btn small', text: `Use what I earned this session: ${fmt.int(earned)}`, onclick: () => change((d) => { d.total = earned; }) }) : null,
        h('div', { class: 'setting' }, h('div', { class: 'grow' }, h('b', { text: 'Transfer fee (%)' }), h('span', { text: 'What the game charges on money sent to another player. Check the rate on the in-game transfer screen.' })), fee),
        h('div', { class: 'setting' }, h('div', { class: 'grow' }, h('b', { text: 'Share the fee' }), h('span', { text: 'On: everyone carries the fee. Off: the person paying out covers it alone.' })), fair)),
      h('div', { class: 'card' }, h('h3', null, 'Crew', h('button', { type: 'button', class: 'btn small right', text: '+ Add', onclick: () => editMember(null) })), crew,
        h('div', { class: 'row', style: { marginTop: '10px' } }, h('button', { type: 'button', class: 'btn small ghost', text: 'Start over', onclick: () => change((d) => { Object.assign(d, fresh()); }) })))),
    h('div', { class: 'c6 stack' },
      h('div', { class: 'card' }, h('h3', { text: 'Payouts' }), resultEl),
      h('p', { class: 'fine', text: 'Assumes the fee is added on top of each amount sent, the way the in-game transfer screen totals it. Amounts are rounded down to whole aUEC; the payer keeps the remainder.' }))));
  drawResult();
}

export default {
  id: 'split',
  title: 'Crew split',
  blurb: 'Fair payouts with weighted shares, costs and the transfer fee.',
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"/><path d="M12 3.5V12l6 6M12 12L5.2 7"/></svg>',
  mount(el) {
    root = el;
    saved.watch(KEY, fresh(), (v) => {
      const typing = totalInput && document.activeElement === totalInput;
      doc = v && Array.isArray(v.crew) && v.crew.length ? v : fresh();
      if (typing) { drawResult(); } else draw();
    });
  },
};
