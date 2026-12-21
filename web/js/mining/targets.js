// Targets: the list of what you are out to get. Blueprints adds to the same
// list; its entries are left alone here apart from ticking them off.
import { h, clear, fmt, saved, uid, toast, formSheet, pickSheet, confirmSheet } from '../core.js';
import { FAMILY, TIER_LABEL } from './data.js';
import { tierDot, sharePct, plain } from './ui.js';
import { placeNames } from './ores.js';

export const TARGETS_KEY = 'mine_targets';
export const TARGETS_EMPTY = { v: 1, list: [] };
const UNITS = [{ value: 'scu', label: 'SCU' }, { value: 'items', label: 'Items' }];
const listOf = (doc) => (doc && Array.isArray(doc.list) ? doc.list : []);
const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

// Changes the shared list. fn gets the list and returns the new one; entries
// it does not touch stay exactly as they are.
function change(fn) {
  return saved.update(TARGETS_KEY, TARGETS_EMPTY, (doc) => {
    const d = doc && typeof doc === 'object' ? doc : {};
    return { ...d, v: 1, list: fn(listOf(d)) };
  }).catch((e) => { toast('Could not save: ' + e.message, 'bad'); });
}

// Adds an ore by name unless it is already waiting on the list.
export async function addTarget(name) {
  let doc;
  try { doc = await saved.get(TARGETS_KEY, TARGETS_EMPTY); } catch (e) { toast(e.message, 'bad'); return false; }
  if (listOf(doc).some((e) => e && !e.done && same(e.name, name))) { toast(`${name} is already in your targets`); return false; }
  await change((list) => [...list, { id: uid(), name, amount: 0, unit: 'scu', note: '', src: 'manual', done: false }]);
  toast(`${name} added to your targets`, 'ok');
  return true;
}

export function createTargets(env) {
  const { D } = env;
  let list = [];
  const box = h('div', { class: 'stack' });
  const sigBox = h('div', { class: 'stack' });

  const amountText = (e) => (Number(e.amount) > 0 ? `${plain(Number(e.amount))} ${e.unit === 'items' ? (Number(e.amount) === 1 ? 'item' : 'items') : 'SCU'}` : '');
  function facts(e) {
    const o = D.findOre(e.name);
    if (!o || !o.main) return { ore: o, text: o ? 'No deposits in the game data' : '' };
    const groups = D.spawnGroups(o.main);
    const where = groups.slice(0, 2).map((g) => `${placeNames(g.places)} (${sharePct(g.pct)})`).join(', then ');
    const sig = o.main.family === 'ship' ? `Signature ${fmt.int(o.main.sig)}` : `${FAMILY[o.main.family].label}, signature ${fmt.int(o.main.sig)}`;
    return { ore: o, text: sig + (where ? ` · Best: ${where}` : '') };
  }

  async function pickOre() {
    const fam = (o) => (o.main ? FAMILY[o.main.family].plural : 'Side ores');
    const order = ['ship', 'vehicle', 'hand'];
    const ores = D.ores.filter((o) => o.known).sort((a, b) => order.indexOf(a.main ? a.main.family : 'ship') - order.indexOf(b.main ? b.main.family : 'ship') || a.name.localeCompare(b.name));
    const items = [{ id: '', title: 'Something else…', sub: 'Type any name' }].concat(ores.map((o) => ({
      id: o.name, title: o.name, group: fam(o), sub: [TIER_LABEL[o.tierX], o.main ? 'signature ' + fmt.int(o.main.sig) : ''].filter(Boolean).join(' · '),
    })));
    return pickSheet({ title: 'What are you after?', items, placeholder: 'Search ores' });
  }
  async function add() {
    const pick = await pickOre();
    if (!pick) return;
    const v = await formSheet({
      title: pick.id ? `How much ${pick.id}?` : 'New target', okLabel: 'Add',
      fields: [
        pick.id ? null : { key: 'name', label: 'Name', required: true, max: 60 },
        { key: 'amount', label: 'Amount (leave empty for “as much as I find”)', type: 'number', min: 0, step: 'any' },
        { key: 'unit', label: 'Counted in', type: 'select', options: UNITS, value: 'scu' },
        { key: 'note', label: 'Note', max: 120, placeholder: 'Optional' },
      ].filter(Boolean),
    });
    if (!v) return;
    const name = pick.id || v.name;
    await change((l) => [...l, { id: uid(), name, amount: Math.max(0, Number(v.amount) || 0), unit: v.unit === 'items' ? 'items' : 'scu', note: v.note || '', src: 'manual', done: false }]);
    toast(`${name} added`, 'ok');
  }
  async function edit(e) {
    const v = await formSheet({
      title: 'Change target',
      fields: [
        { key: 'name', label: 'Name', value: e.name, required: true, max: 60 },
        { key: 'amount', label: 'Amount (leave empty for “as much as I find”)', type: 'number', min: 0, step: 'any', value: Number(e.amount) > 0 ? e.amount : '' },
        { key: 'unit', label: 'Counted in', type: 'select', options: UNITS, value: e.unit === 'items' ? 'items' : 'scu' },
        { key: 'note', label: 'Note', max: 120, value: e.note || '', placeholder: 'Optional' },
      ],
    });
    if (!v) return;
    await change((l) => l.map((x) => (x && x.id === e.id && x.src !== 'blueprints'
      ? { ...x, name: v.name, amount: Math.max(0, Number(v.amount) || 0), unit: v.unit === 'items' ? 'items' : 'scu', note: v.note || '' } : x)));
  }
  async function remove(e) {
    if (!(await confirmSheet('Remove target', `Take ${e.name} off your list?`, 'Remove', true))) return;
    await change((l) => l.filter((x) => !(x && x.id === e.id && x.src !== 'blueprints')));
  }
  const tick = (e) => change((l) => l.map((x) => (x && x.id === e.id ? { ...x, done: !x.done } : x)));

  function rowFor(e) {
    const f = facts(e);
    const mine = e.src !== 'blueprints';
    const amount = amountText(e);
    const main = [
      h('div', { class: 't' }, e.name, amount ? h('span', { class: 'mn-amount', text: amount }) : null),
      f.text ? h('div', { class: 's', text: f.text }) : null,
      e.note ? h('div', { class: 's mn-note-line', text: e.note }) : null,
    ];
    return h('div', { class: 'item mn-target' + (e.done ? ' done' : ''), dataset: { target: e.name, src: mine ? 'manual' : 'blueprints' } },
      h('button', { type: 'button', class: 'mn-tick' + (e.done ? ' on' : ''), 'aria-label': e.done ? `Mark ${e.name} as still needed` : `Tick off ${e.name}`, 'aria-pressed': String(!!e.done), text: e.done ? '✓' : '', onclick: () => tick(e) }),
      f.ore ? tierDot(f.ore.tierX) : h('i', { class: 'mn-dot mn-t-none' }),
      f.ore && f.ore.known
        ? h('button', { type: 'button', class: 'grow mn-plain', 'aria-label': `Show ${e.name} in Ores`, onclick: () => env.go('ores', { ore: f.ore.name }) }, main)
        : h('div', { class: 'grow' }, main),
      mine ? [
        h('button', { class: 'btn mn-sm ghost', type: 'button', text: 'Change', onclick: () => edit(e) }),
        h('button', { class: 'icon-btn mn-x', type: 'button', 'aria-label': `Remove ${e.name}`, text: '✕', onclick: () => remove(e) }),
      ] : h('span', { class: 'chip info', text: 'From Blueprints' }));
  }

  function draw() {
    clear(box);
    const items = list.filter((e) => e && typeof e === 'object' && e.name);
    const open = items.filter((e) => !e.done), done = items.filter((e) => e.done);
    const fromBp = items.some((e) => e.src === 'blueprints');
    const card = h('div', { class: 'card stack' },
      h('h3', { style: { marginBottom: 0 } }, 'What you are after',
        h('span', { class: 'right', text: items.length ? `${open.length} to get${done.length ? ` · ${done.length} done` : ''}` : '' })));
    if (!items.length) {
      card.append(h('div', { class: 'empty' }, h('b', { text: 'Nothing on your list yet' }),
        'Add the ores you want, or send the materials for a blueprint from the Blueprints screen. The list is shared with every paired tablet.'));
    } else {
      const l = h('div', { class: 'list' });
      for (const e of open.concat(done)) l.append(rowFor(e));
      card.append(l);
    }
    card.append(h('div', { class: 'row wrap' },
      h('button', { class: 'btn primary', type: 'button', text: '+ Add a target', dataset: { role: 'add-target' }, onclick: add }),
      done.some((e) => e.src !== 'blueprints') ? h('button', { class: 'btn ghost', type: 'button', text: 'Clear the ticked ones', onclick: async () => {
        await change((l) => l.filter((x) => !(x && x.done && x.src !== 'blueprints')));
      } }) : null,
      fromBp ? h('button', { class: 'btn ghost', type: 'button', text: 'Open Blueprints', onclick: () => env.ctx.go('blueprints', { tab: 'mine' }) }) : null));
    if (fromBp) card.append(h('p', { class: 'fine', text: 'Entries marked “From Blueprints” are kept up to date by the Blueprints screen. Change or remove them there; you can still tick them off here.' }));
    box.append(card);

    // The numbers to watch for on the scanner.
    clear(sigBox);
    const seen = new Set();
    const rows = [];
    for (const e of open) {
      const o = D.findOre(e.name);
      if (!o || !o.main || seen.has(o.main.sig + o.main.family)) continue;
      seen.add(o.main.sig + o.main.family);
      rows.push({ label: o.main.family === 'ship' ? o.name : FAMILY[o.main.family].label + ' gems', sig: o.main.sig, tier: o.main.family === 'ship' ? o.tierX : '' });
    }
    if (rows.length) {
      rows.sort((a, b) => a.sig - b.sig);
      const counts = [1, 2, 3, 4, 5, 6];
      const body = h('tbody');
      for (const r of rows) {
        body.append(h('tr', null, h('td', null, h('span', { class: 'mn-inline' }, tierDot(r.tier), r.label)),
          counts.map((c) => h('td', { class: 'num' }, h('button', { type: 'button', class: 'mn-cell', text: fmt.int(r.sig * c), onclick: () => env.go('scan', { value: r.sig * c }) })))));
      }
      sigBox.append(h('div', { class: 'card stack' },
        h('h3', { style: { marginBottom: 0 }, text: 'Scanner numbers to watch for' }),
        h('div', { class: 'scroll-x' }, h('table', { class: 'table mn-sigtable' },
          h('thead', null, h('tr', null, h('th', { text: 'Target' }), counts.map((c) => h('th', { class: 'num', text: c === 1 ? '1 rock' : c + ' rocks' })))), body)),
        h('p', { class: 'fine', text: 'A group of the same rocks reads as the base number times how many there are.' })));
    }
  }

  saved.watch(TARGETS_KEY, TARGETS_EMPTY, (doc) => { list = listOf(doc); draw(); });
  draw();
  return { el: h('div', { class: 'stack mn-narrow' }, box, sigBox) };
}
