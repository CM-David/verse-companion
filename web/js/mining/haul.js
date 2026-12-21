// Haul: what the load is worth, how full the hold is and who gets what.
// Prices are typed in by the player: the game files hold none.
import { h, clear, fmt, saved, uid, toast, pickSheet, formSheet, confirmSheet } from '../core.js';
import { HOLDS, FAMILY, TIER_LABEL } from './data.js';
import { haulTotals, splitShares } from './model.js';
import { numberSheet, scuText, opts, tierDot, plain } from './ui.js';

const PRICES_KEY = 'mine_prices';
const PRICES_EMPTY = { v: 1, prices: {} };
const clone = (v) => JSON.parse(JSON.stringify(v));

function cleanHaul(x) {
  const s = x && typeof x === 'object' ? x : {};
  const lines = (Array.isArray(s.lines) ? s.lines : []).filter((l) => l && l.ore).slice(0, 40).map((l) => ({ id: l.id || uid(), ore: String(l.ore), scu: Math.max(0, Number(l.scu) || 0) }));
  let crew = (Array.isArray(s.crew) ? s.crew : []).filter((c) => c && c.name).slice(0, 20).map((c) => ({ id: c.id || uid(), name: String(c.name), w: Math.max(1, Math.min(99, Math.round(Number(c.w) || 1))) }));
  if (!crew.length) crew = [{ id: uid(), name: 'You', w: 1 }];
  return { lines, crew, hold: HOLDS.some((hd) => hd.id === s.hold) ? s.hold : 'prospector', costs: Math.max(0, Number(s.costs) || 0), mode: s.mode === 'shares' ? 'shares' : 'equal' };
}

export function createHaul(env) {
  const { D } = env;
  let haul = cleanHaul(env.doc.get().haul);
  let prices = {};
  let dirty = false, seq = 0, timer = 0;

  function persist() {
    const my = ++seq;
    dirty = true;
    clearTimeout(timer);
    timer = setTimeout(async () => {
      await env.doc.patch((d) => { d.haul = clone(haul); });
      if (my === seq) dirty = false;
    }, 400);
  }
  const changed = () => { draw(); persist(); };
  function setPrice(name, value) {
    if (value > 0) prices[name] = value; else delete prices[name];
    draw();
    saved.update(PRICES_KEY, PRICES_EMPTY, (d) => {
      const doc = d && typeof d === 'object' ? d : {};
      const p = doc.prices && typeof doc.prices === 'object' ? doc.prices : {};
      if (value > 0) p[name] = value; else delete p[name];
      return { ...doc, v: 1, prices: p };
    }).catch((e) => toast('Could not save the price: ' + e.message, 'bad'));
  }

  async function pickOre(title) {
    const order = ['ship', 'vehicle', 'hand'];
    const famOf = (o) => (o.main ? o.main.family : 'ship');
    const ores = D.ores.filter((o) => o.known).sort((a, b) => order.indexOf(famOf(a)) - order.indexOf(famOf(b)) || a.name.localeCompare(b.name));
    const items = [{ id: '', title: 'Something else…', sub: 'Type any name' }].concat(ores.map((o) => ({
      id: o.name, title: o.name, group: FAMILY[famOf(o)].plural,
      sub: [TIER_LABEL[o.tierX], prices[o.name] ? `${fmt.int(prices[o.name])} aUEC per SCU last time` : ''].filter(Boolean).join(' · '),
    })));
    const pick = await pickSheet({ title, items, placeholder: 'Search ores' });
    if (!pick) return null;
    if (pick.id) return pick.id;
    const v = await formSheet({ title: 'What is it?', okLabel: 'Next', fields: [{ key: 'name', label: 'Name', required: true, max: 40 }] });
    return v ? v.name : null;
  }
  async function addLine() {
    const ore = await pickOre('What did you bring back?');
    if (!ore) return;
    const scu = await numberSheet({ title: `How much ${ore}?`, label: 'SCU', unit: 'SCU', decimals: 2, max: 7, okLabel: 'Add' });
    if (scu === null) return;
    const old = haul.lines.find((l) => l.ore.toLowerCase() === ore.toLowerCase());
    if (old) { old.scu = Math.round((old.scu + scu) * 100) / 100; toast(`Added to the ${old.ore} line`, 'ok'); }
    else haul.lines.push({ id: uid(), ore, scu });
    changed();
  }

  const loadCard = h('div', { class: 'card stack' });
  const holdCard = h('div', { class: 'card stack' });
  const splitCard = h('div', { class: 'card stack' });

  function draw() {
    const t = haulTotals(haul.lines, prices);

    clear(loadCard);
    loadCard.append(h('h3', { style: { marginBottom: 0 } }, 'This load', h('span', { class: 'right', text: haul.lines.length ? `${haul.lines.length} line${haul.lines.length === 1 ? '' : 's'}` : '' })));
    if (!t.rows.length) {
      loadCard.append(h('div', { class: 'empty' }, h('b', { text: 'Nothing in the load yet' }), 'Add each ore and how many SCU of it you have.'));
    } else {
      const grid = h('div', { class: 'mn-haul' },
        h('div', { class: 'mn-haul-row head' }, h('span', { text: 'Ore' }), h('span', { text: 'SCU' }), h('span', { text: 'Price per SCU' }), h('span', { text: 'Worth' }), h('span')));
      for (const r of t.rows) {
        const line = haul.lines.find((l) => l.id === r.id);
        const o = D.findOre(r.ore);
        grid.append(h('div', { class: 'mn-haul-row', dataset: { line: r.ore } },
          h('span', { class: 'mn-inline ell' }, tierDot(o ? o.tierX : ''), h('b', { class: 'ell', text: r.ore })),
          h('button', { type: 'button', class: 'mn-cellbtn', 'aria-label': `SCU of ${r.ore}`, dataset: { cell: 'scu' }, text: plain(r.scu), onclick: async () => {
            const v = await numberSheet({ title: `How much ${r.ore}?`, label: 'SCU', unit: 'SCU', value: line.scu, decimals: 2, max: 7 });
            if (v === null) return;
            line.scu = v; changed();
          } }),
          h('button', { type: 'button', class: 'mn-cellbtn' + (r.price ? '' : ' empty'), 'aria-label': `Price of ${r.ore}`, dataset: { cell: 'price' }, text: r.price ? fmt.int(r.price) : 'Set price', onclick: async () => {
            const v = await numberSheet({ title: `${r.ore}: price per SCU`, label: 'aUEC for one SCU, as the terminal shows it', unit: 'aUEC', value: r.price || '', decimals: 2, max: 9, allowEmpty: true, hint: 'Remembered for next time, on every paired tablet.' });
            if (v === null) return;
            setPrice(r.ore, v);
          } }),
          h('span', { class: 'mn-worth' + (r.price ? '' : ' dim'), text: r.price ? fmt.int(r.total) : '–' }),
          h('button', { type: 'button', class: 'icon-btn mn-x', 'aria-label': `Remove ${r.ore}`, text: '✕', onclick: () => { haul.lines = haul.lines.filter((l) => l.id !== r.id); changed(); } })));
      }
      grid.append(h('div', { class: 'mn-haul-row total' }, h('b', { text: 'Total' }), h('b', { dataset: { role: 'total-scu' }, text: plain(Math.round(t.scu * 100) / 100) }), h('span'), h('b', { dataset: { role: 'total-value' }, text: fmt.int(t.value) + ' aUEC' }), h('span')));
      loadCard.append(grid);
      if (t.unpriced) loadCard.append(h('div', { class: 'note warn', text: `${t.unpriced} line${t.unpriced === 1 ? ' has' : 's have'} no price yet, so the total leaves ${t.unpriced === 1 ? 'it' : 'them'} out. Tap “Set price”.` }));
    }
    loadCard.append(h('div', { class: 'row wrap' },
      h('button', { class: 'btn primary', type: 'button', text: '+ Add ore', dataset: { role: 'add-line' }, onclick: addLine }),
      haul.lines.length ? h('button', { class: 'btn ghost', type: 'button', text: 'Start a new load', onclick: async () => {
        if (!(await confirmSheet('Start a new load', 'Clear every line of this load? Your prices stay.', 'Clear', true))) return;
        haul.lines = []; haul.costs = 0; changed();
      } }) : null));
    loadCard.append(h('p', { class: 'fine', text: 'The game files hold no prices, so none are filled in for you. Type what the trade terminal shows; each price is remembered until you change it.' }));

    // Hold
    const hold = HOLDS.find((x) => x.id === haul.hold) || HOLDS[0];
    const ratio = hold.scu > 0 ? t.scu / hold.scu : 0;
    const fill = h('i');
    fill.style.width = (Math.min(1, ratio) * 100).toFixed(1) + '%';
    clear(holdCard);
    holdCard.append(h('h3', { style: { marginBottom: 0 }, text: 'Ore hold' }),
      h('button', { type: 'button', class: 'mn-head', dataset: { role: 'hold' }, onclick: async () => {
        const pick = await pickSheet({ title: 'Which ship or vehicle?', items: HOLDS.map((x) => ({ id: x.id, title: x.name, sub: `${plain(x.scu)} SCU of ore · ${x.note}`, tag: x.id === haul.hold ? 'Chosen' : '', tagKind: 'acc' })) });
        if (!pick) return;
        haul.hold = pick.id; changed();
      } }, h('span', { class: 'fine', text: 'Mining with' }), h('b', { text: `${hold.name} ▾` }), h('span', { class: 'fine', text: `${plain(hold.scu)} SCU of ore · ${hold.note}` })),
      h('div', { class: 'meter' }, h('div', { class: 'row' }, h('span', { text: 'Filled' }), h('b', { dataset: { role: 'hold-fill' }, text: `${scuText(t.scu)} of ${plain(hold.scu)} · ${fmt.int(ratio * 100)}%` })),
        h('div', { class: 'bar thick ' + (ratio > 1 ? 'bad' : ratio >= 0.9 ? 'warn' : '') }, fill)),
      h('p', { class: ratio > 1 ? 'bad-t' : 'muted', text: ratio > 1 ? `That is ${scuText(t.scu - hold.scu)} more than this hold takes.` : `Room for ${scuText(hold.scu - t.scu)} more.` }),
      h('p', { class: 'fine', text: 'Hold sizes come from the game data (ore pods of each ship).' }));

    // Split
    const net = Math.max(0, t.value - haul.costs);
    const shares = splitShares(net, haul.crew.map((c) => ({ ...c, w: haul.mode === 'equal' ? 1 : c.w })));
    clear(splitCard);
    splitCard.append(h('h3', { style: { marginBottom: 0 }, text: 'Crew split' }),
      opts([{ id: 'equal', label: 'Equal shares' }, { id: 'shares', label: 'Weighted shares' }], haul.mode, (id) => { haul.mode = id; changed(); }).el);
    const list = h('div', { class: 'list' });
    for (const s of shares) {
      const c = haul.crew.find((x) => x.id === s.id);
      list.append(h('div', { class: 'item mn-crew', dataset: { crew: c.name } },
        h('button', { type: 'button', class: 'grow mn-plain', 'aria-label': `Rename ${c.name}`, onclick: async () => {
          const v = await formSheet({ title: 'Crew member', fields: [{ key: 'name', label: 'Name', value: c.name, required: true, max: 30 }] });
          if (!v) return;
          c.name = v.name; changed();
        } }, h('div', { class: 't', text: c.name }), h('div', { class: 's', text: haul.mode === 'shares' ? `${c.w} share${c.w === 1 ? '' : 's'}` : 'Equal share' })),
        haul.mode === 'shares' ? h('div', { class: 'mn-step' },
          h('button', { type: 'button', 'aria-label': `One share less for ${c.name}`, text: '−', onclick: () => { c.w = Math.max(1, c.w - 1); changed(); } }),
          h('b', { text: String(c.w) }),
          h('button', { type: 'button', 'aria-label': `One share more for ${c.name}`, text: '+', onclick: () => { c.w = Math.min(99, c.w + 1); changed(); } })) : null,
        h('b', { class: 'mn-pay', text: fmt.int(s.share) }),
        haul.crew.length > 1 ? h('button', { type: 'button', class: 'icon-btn mn-x', 'aria-label': `Remove ${c.name}`, text: '✕', onclick: () => { haul.crew = haul.crew.filter((x) => x.id !== c.id); changed(); } }) : null));
    }
    splitCard.append(list,
      h('div', { class: 'row wrap' },
        h('button', { class: 'btn', type: 'button', text: '+ Add crew member', dataset: { role: 'add-crew' }, onclick: async () => {
          const v = await formSheet({ title: 'Add crew member', okLabel: 'Add', fields: [{ key: 'name', label: 'Name', required: true, max: 30 }] });
          if (!v) return;
          haul.crew.push({ id: uid(), name: v.name, w: 1 }); changed();
        } }),
        h('button', { class: 'btn ghost', type: 'button', dataset: { role: 'costs' }, text: haul.costs ? `Costs: ${fmt.int(haul.costs)} aUEC` : 'Take off costs first', onclick: async () => {
          const v = await numberSheet({ title: 'Costs to take off first', label: 'Refinery fee, fuel, repairs…', unit: 'aUEC', value: haul.costs || '', max: 9, allowEmpty: true });
          if (v === null) return;
          haul.costs = v; changed();
        } })),
      h('dl', { class: 'kv' },
        h('dt', { text: 'Load is worth' }), h('dd', { text: fmt.int(t.value) + ' aUEC' }),
        haul.costs ? [h('dt', { text: 'Costs' }), h('dd', { text: '− ' + fmt.int(haul.costs) + ' aUEC' })] : null,
        h('dt', { text: 'To share out' }), h('dd', { dataset: { role: 'net' }, text: fmt.int(net) + ' aUEC' })));
  }

  saved.watch(PRICES_KEY, PRICES_EMPTY, (doc) => {
    const p = doc && doc.prices && typeof doc.prices === 'object' ? doc.prices : {};
    prices = {};
    for (const [k, v] of Object.entries(p)) if (Number(v) > 0) prices[k] = Number(v);
    draw();
  });
  draw();

  return {
    el: h('div', { class: 'mn-split mn-split-wide' }, h('div', { class: 'stack' }, loadCard), h('div', { class: 'stack' }, holdCard, splitCard)),
    onDoc(doc) {
      if (dirty) return;
      const next = cleanHaul(doc.haul);
      const strip = (x) => JSON.stringify([x.lines.map((l) => [l.ore, l.scu]), x.crew.map((c) => [c.name, c.w]), x.hold, x.costs, x.mode]);
      if (doc.haul && strip(next) !== strip(haul)) { haul = next; draw(); }
    },
  };
}
