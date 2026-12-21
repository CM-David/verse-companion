// Tick-off checklists. Starter lists are our own wording and can be changed
// or removed; lists and ticks are shared by every paired tablet.
import { h, clear, saved, toast, formSheet, confirmSheet, uid, prefs } from '../core.js';

const KEY = 'checklists';
const STARTERS = [
  ['Before take-off', [
    'Ship retrieved and you are at the right hangar or pad', 'Hydrogen and quantum fuel topped up', 'Repairs and rearm done',
    'Medical pens, multi-tool and spare magazines on you', 'Food and drink in your pack', 'Cargo and mission items loaded',
    'Crew aboard and seated', 'Power on, engines on, doors closed', 'Ask for take-off clearance', 'Landing gear up once clear']],
  ['Mining run', [
    'Laser head and modules fitted for today’s rocks', 'Gadgets in the storage box', 'Ore bags empty, hold space checked',
    'Refinery chosen and route planned', 'Scan mode on, ping for signatures', 'Read mass and resistance before firing',
    'Keep the charge inside the green window', 'Ease off when instability climbs', 'Collect the good fragments, leave the inert rock',
    'Sell or refine, then start a refinery timer']],
  ['Salvage run', [
    'Scraper heads fitted, spare canisters aboard', 'Cargo grid empty for boxes', 'Find a wreck: contract, beacon or scan',
    'Check the area is safe before you slow down', 'Strip the hull plating first', 'Take components and cargo if you are allowed to',
    'Break the hull apart, then collect the pieces', 'Move filled boxes off the buffer before it is full', 'Sell materials and components']],
  ['Cargo haul', [
    'Check what the destination buys before you load', 'Keep money aside for fuel and repairs', 'Cargo locked on the grid, doors closed',
    'Fuel checked for the whole trip', 'Pick a route that avoids risky stops', 'Ask for landing clearance early',
    'Unload or sell before doing anything else', 'Note the price you got for next time']],
  ['Bunker or ground mission', [
    'Armour, helmet and undersuit on', 'Main weapon, sidearm and spare magazines', 'Medical pens and a med gun',
    'Multi-tool with tractor attachment', 'Contract accepted and tracked', 'Park away from the entrance and power down',
    'Check your fire: guards may be friendly', 'Carry out only what you can run with', 'Back to the ship, store the loot, leave']],
  ['Rescue call', [
    'Med gun with refills, spare medical pens', 'A bed or seat free for the patient', 'Confirm where the caller is and what is around them',
    'Agree how you will talk: voice or chat', 'Scan the area before you land', 'Stabilise first, move after',
    'Take them to the nearest clinic or medical bed', 'Tell them when you are leaving']],
  ['Before logging off', [
    'Land or dock somewhere safe', 'Sell or store cargo and ore', 'Store valuables in the local inventory',
    'Check refinery jobs and start a timer', 'Note where you parked and what comes next', 'Leave the pilot seat; log out from a bed if the ship has one']],
];
function starterDoc() {
  return { v: 1, lists: STARTERS.map(([name, items], i) => ({ id: 's' + i, name, items: items.map((text, j) => ({ id: `s${i}_${j}`, text, done: false })) })) };
}

let doc = starterDoc(), root = null, currentId = prefs.get('checklists.open', ''), editing = false;

function change(fn) {
  return saved.update(KEY, starterDoc(), (d) => {
    if (!d || !Array.isArray(d.lists)) d = starterDoc();
    fn(d);
    return d;
  }).catch((e) => toast(e.message, 'bad'));
}
const find = (d, id) => d.lists.find((l) => l.id === id);

function draw() {
  if (!root) return;
  clear(root);
  if (!doc.lists.length) {
    root.append(h('div', { class: 'card' }, h('div', { class: 'empty' }, h('b', { text: 'No checklists' }), 'Make your own or bring back the starter lists.'),
      h('div', { class: 'row', style: { justifyContent: 'center' } },
        h('button', { type: 'button', class: 'btn primary', text: 'New checklist', onclick: newList }),
        h('button', { type: 'button', class: 'btn', text: 'Bring back the starter lists', onclick: restore }))));
    return;
  }
  let cur = find(doc, currentId);
  if (!cur) { cur = doc.lists[0]; currentId = cur.id; }
  const side = h('div', { class: 'mo-side' });
  for (const l of doc.lists) {
    const done = l.items.filter((i) => i.done).length;
    side.append(h('button', { type: 'button', class: l.id === cur.id ? 'on' : '', onclick: () => { currentId = l.id; editing = false; prefs.set('checklists.open', l.id); draw(); } },
      h('span', { class: 'ell', text: l.name }), h('small', { text: `${done}/${l.items.length}` })));
  }
  side.append(h('button', { type: 'button', onclick: newList }, h('span', { class: 'muted', text: '+ New checklist' })));

  const done = cur.items.filter((i) => i.done).length;
  const head = h('div', { class: 'row wrap' },
    h('div', { class: 'grow' }, h('div', { class: 'mid', text: cur.name }), h('div', { class: 'muted', text: cur.items.length ? `${done} of ${cur.items.length} done` : 'No steps yet' })),
    !editing && done ? h('button', { type: 'button', class: 'btn small', text: 'Untick all', onclick: () => change((d) => { const l = find(d, cur.id); if (l) l.items.forEach((i) => { i.done = false; }); }) }) : null,
    h('button', { type: 'button', class: 'btn small' + (editing ? ' primary' : ''), text: editing ? 'Done editing' : 'Edit', onclick: () => { editing = !editing; draw(); } }));
  const fill = h('i'); fill.style.width = (cur.items.length ? (done / cur.items.length) * 100 : 0) + '%';
  const bar = h('div', { class: 'bar' + (cur.items.length && done === cur.items.length ? ' ok' : '') }, fill);
  const items = h('div', { class: 'stack', style: { gap: '8px' } });
  cur.items.forEach((it, idx) => {
    if (!editing) {
      items.append(h('button', { type: 'button', class: 'mo-check' + (it.done ? ' on' : ''), onclick: () => change((d) => { const l = find(d, cur.id); const x = l && l.items.find((y) => y.id === it.id); if (x) x.done = !x.done; }) },
        h('i', { text: '✓' }), h('span', { class: 'grow', text: it.text })));
    } else {
      const move = (by) => change((d) => { const l = find(d, cur.id); if (!l) return; const i = l.items.findIndex((y) => y.id === it.id); const j = i + by; if (i < 0 || j < 0 || j >= l.items.length) return; [l.items[i], l.items[j]] = [l.items[j], l.items[i]]; });
      items.append(h('div', { class: 'row' },
        h('button', { type: 'button', class: 'mo-check grow', onclick: () => renameStep(cur.id, it) }, h('span', { class: 'grow', text: it.text }), h('span', { class: 'muted', text: 'Change' })),
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Move up', text: '↑', disabled: idx === 0, onclick: () => move(-1) }),
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Move down', text: '↓', disabled: idx === cur.items.length - 1, onclick: () => move(1) }),
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Remove step', text: '✕', onclick: () => change((d) => { const l = find(d, cur.id); if (l) l.items = l.items.filter((y) => y.id !== it.id); }) })));
    }
  });
  const main = h('div', { class: 'card stack' }, head, bar, items);
  if (editing) {
    main.append(h('div', { class: 'row wrap' },
      h('button', { type: 'button', class: 'btn primary', text: '+ Add a step', onclick: () => addStep(cur.id) }),
      h('button', { type: 'button', class: 'btn', text: 'Rename list', onclick: () => renameList(cur) }),
      h('button', { type: 'button', class: 'btn danger', text: 'Delete list', onclick: () => deleteList(cur) }),
      h('button', { type: 'button', class: 'btn ghost', text: 'Bring back the starter lists', onclick: restore })));
  } else if (cur.items.length && done === cur.items.length) {
    main.append(h('div', { class: 'note', text: 'All done. Fly safe.' }));
  }
  root.append(h('div', { class: 'mo-two' }, side, main));
}

async function newList() {
  const v = await formSheet({ title: 'New checklist', fields: [{ key: 'name', label: 'Name', required: true, max: 40, placeholder: 'e.g. Bounty hunting' }], okLabel: 'Create' });
  if (!v) return;
  const id = uid();
  await change((d) => { d.lists.push({ id, name: v.name, items: [] }); });
  currentId = id; editing = true; draw();
}
async function addStep(listId) {
  const v = await formSheet({ title: 'New step', fields: [{ key: 'text', label: 'What to check', required: true, max: 120 }], okLabel: 'Add' });
  if (v) change((d) => { const l = find(d, listId); if (l && l.items.length < 60) l.items.push({ id: uid(), text: v.text, done: false }); });
}
async function renameStep(listId, it) {
  const v = await formSheet({ title: 'Change step', fields: [{ key: 'text', label: 'What to check', required: true, max: 120, value: it.text }] });
  if (v) change((d) => { const l = find(d, listId); const x = l && l.items.find((y) => y.id === it.id); if (x) x.text = v.text; });
}
async function renameList(l) {
  const v = await formSheet({ title: 'Rename checklist', fields: [{ key: 'name', label: 'Name', required: true, max: 40, value: l.name }] });
  if (v) change((d) => { const x = find(d, l.id); if (x) x.name = v.name; });
}
async function deleteList(l) {
  if (await confirmSheet('Delete this checklist?', `“${l.name}” and its steps will be removed from every paired tablet.`, 'Delete', true)) {
    editing = false;
    change((d) => { d.lists = d.lists.filter((x) => x.id !== l.id); });
  }
}
async function restore() {
  if (!(await confirmSheet('Bring back the starter lists?', 'Starter lists you deleted come back and changed ones return to their original steps. Lists you made yourself stay.', 'Bring back'))) return;
  change((d) => {
    const fresh = starterDoc().lists;
    const own = d.lists.filter((l) => !fresh.some((f) => f.id === l.id));
    d.lists = [...fresh, ...own];
  });
}

export default {
  id: 'checklists',
  title: 'Checklists',
  blurb: 'Tick-off lists for take-off, mining, salvage, cargo and more.',
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6.500l1.5 1.5 2.5-3M4 12.500l1.5 1.5 2.5-3M4 18.500l1.5 1.5 2.5-3M11.5 7h8.500M11.5 13h8.500M11.5 19h8.5"/></svg>',
  mount(el) {
    root = el;
    saved.watch(KEY, starterDoc(), (v) => { doc = v && Array.isArray(v.lists) ? v : starterDoc(); draw(); });
  },
};
