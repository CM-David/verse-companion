// Ship and vehicle reference with a personal hangar list.
// Figures come from the bundled game data (standard loadout).
import { h, clear, api, saved, fmt, openSheet, toast, prefs } from '../core.js';
import { addTimer } from './timers.js';
import { shopsBar, offersBlock, cheapest } from './shops.js';

let shopBar = null; // made once: the list is redrawn on every filter tap

let data = null, root = null, listEl = null, countEl = null, ctxRef = null;
let hangar = { v: 1, ships: [] };
const view = { q: '', mine: false, kind: 'all', career: '', sort: 'name', special: false };

async function load() {
  if (!data) data = await api('/api/gamedata/ships');
  return data;
}
const inHangar = (name) => hangar.ships.includes(name);
function toggleHangar(name) {
  return saved.update('hangar', { v: 1, ships: [] }, (d) => {
    d.ships = d.ships || [];
    const i = d.ships.indexOf(name);
    if (i >= 0) d.ships.splice(i, 1); else d.ships.push(name);
    d.ships.sort((a, b) => a.localeCompare(b));
    return d;
  });
}

const SORTS = {
  name: ['Name', (a, b) => a.n.localeCompare(b.n)],
  cargo: ['Cargo', (a, b) => (b.cargo || 0) - (a.cargo || 0)],
  crew: ['Crew', (a, b) => (b.crew || 0) - (a.crew || 0)],
  speed: ['Top speed', (a, b) => (b.max || 0) - (a.max || 0)],
  hull: ['Hull', (a, b) => (b.hp || 0) - (a.hp || 0)],
  qt: ['Quantum speed', (a, b) => ((b.qt && b.qt.speed) || 0) - ((a.qt && a.qt.speed) || 0)],
};
function sortValue(s) {
  switch (view.sort) {
    case 'crew': return [s.crew || 0, 'crew'];
    case 'speed': return [s.max ? fmt.int(s.max) : '–', 'm/s'];
    case 'hull': return [fmt.short(s.hp || 0), 'hull'];
    case 'qt': return [s.qt ? (s.qt.speed / 1e6).toFixed(0) : '–', 'Mm/s'];
    default: return [fmt.int(s.cargo || 0), 'SCU'];
  }
}

function kv(pairs) {
  const dl = h('dl', { class: 'kv' });
  for (const [k, v] of pairs) if (v !== null && v !== undefined && v !== '') dl.append(h('dt', { text: k }), h('dd', { text: String(v) }));
  return dl;
}
function group(title, pairs, extra) {
  const rows = pairs.filter(([, v]) => v !== null && v !== undefined && v !== '');
  return rows.length || extra ? h('div', null, h('h4', { text: title }), kv(rows), extra || null) : null;
}
const n = (v, unit) => (v ? fmt.int(v) + (unit ? ' ' + unit : '') : null);

function openShip(s) {
  const kind = { ship: 'Spaceship', ground: 'Ground vehicle', gravlev: 'Hover bike', suit: 'Power suit' }[s.kind] || '';
  const body = h('div', { class: 'stack' },
    h('div', { class: 'chips' },
      h('span', { class: 'chip acc', text: kind }),
      s.career ? h('span', { class: 'chip', text: s.career }) : null,
      s.role ? h('span', { class: 'chip', text: s.role }) : null,
      s.sp ? h('span', { class: 'chip info', text: 'Special edition' }) : null,
      inHangar(s.n) ? h('span', { class: 'chip ok', text: 'In my hangar' }) : null),
    h('div', { class: 'mo-spec' },
      group('Basics', [['Maker', s.mk], ['Size class', s.size || null], ['Crew', s.crew ? (s.seats && s.seats !== s.crew ? `${s.crew} (${s.seats} seats)` : s.crew) : null],
        ['Length × width × height', s.dim && s.dim[0] ? `${s.dim[0]} × ${s.dim[1]} × ${s.dim[2]} m` : null], ['Mass', s.mass ? fmt.num(s.mass / 1000, 1) + ' t' : null]]),
      group('Carrying', [['Cargo grid', s.cargo ? fmt.int(s.cargo) + ' SCU' : 'none'], ['Personal storage', s.stow ? s.stow + ' SCU' : null]]),
      group('Toughness', [['Hull', n(s.hp)], ['Shields', n(s.shield)]]),
      group('Flight', [['Combat speed (SCM)', n(s.scm, 'm/s')], ['With boost', n(s.boost, 'm/s')], ['Top speed (NAV)', n(s.max, 'm/s')],
        ['Pitch / yaw / roll', s.pyr && s.pyr[0] ? `${s.pyr[0]} / ${s.pyr[1]} / ${s.pyr[2]} °/s` : null]]),
      group('Fuel and quantum', [['Hydrogen tank', n(s.h2)], ['Quantum tank', s.qt ? n(s.qt.fuel) : null], ['Quantum speed', s.qt ? (s.qt.speed / 1e6).toFixed(0) + ' Mm/s' : null],
        ['Quantum range', s.qt && s.qt.range ? fmt.dist(s.qt.range) : null], ['Spool time', s.qt && s.qt.spool ? s.qt.spool + ' s' : null]]),
      group('Weapons', [['Pilot guns, damage/s', n(s.dps)], ['Turrets, damage/s', n(s.tdps)], ['Missiles', s.msl || null], ['Crewed turrets', s.tur || null]],
        s.guns ? h('p', { class: 'muted', style: { fontSize: '13.5px', marginTop: '6px' }, text: s.guns.map(([name, c]) => `${c}× ${name}`).join(', ') }) : null),
      group('Work gear', [['Mining lasers', s.mine ? s.mine.length : null], ['Salvage heads', s.salv || null]]),
      group('Insurance claim', s.claim ? [['Standard wait', s.claim[0] + ' min'], ['Expedited wait', s.claim[1] + ' min'], ['Expedite fee', n(s.claim[2], 'aUEC')]] : []),
      offersBlock('ships', s.n)),
    h('p', { class: 'fine', text: `Standard loadout, game data ${data.meta ? data.meta.patch : ''}. Balance patches change these numbers.` }));
  const actions = [];
  if (s.claim) actions.push({ label: 'Start claim timer', kind: 'ghost', onClick: async () => { await addTimer(`Claim: ${s.n}`, Math.round(s.claim[0] * 60)); toast('Claim timer started', 'ok'); } });
  if (s.qt) actions.push({ label: 'Plan a trip', kind: 'ghost', onClick: () => ctxRef.tool('trip', { ship: s.n }) });
  actions.push({ label: 'Best components', kind: 'ghost', onClick: () => ctxRef.tool('loadout', { ship: s.n }) });
  actions.push({ label: inHangar(s.n) ? 'Remove from my hangar' : 'Add to my hangar', kind: inHangar(s.n) ? '' : 'primary', onClick: async () => { await toggleHangar(s.n); } });
  openSheet({ title: s.n, wide: true, body, actions });
}

function drawList() {
  if (!listEl || !data) return;
  clear(listEl);
  const q = view.q.trim().toLowerCase();
  const rows = data.ships.filter((s) => {
    if (view.mine && !inHangar(s.n)) return false;
    if (view.kind === 'ship' && s.kind !== 'ship') return false;
    if (view.kind === 'ground' && s.kind === 'ship') return false;
    if (view.career && s.career !== view.career) return false;
    if (s.sp && !view.special && !view.mine && !q) return false;
    if (q && !(s.n + ' ' + s.mk + ' ' + s.role + ' ' + s.career).toLowerCase().includes(q)) return false;
    return true;
  }).sort((a, b) => SORTS[view.sort][1](a, b) || a.n.localeCompare(b.n));
  countEl.textContent = rows.length === 1 ? '1 vehicle' : rows.length + ' vehicles';
  if (!rows.length) {
    listEl.append(h('div', { class: 'empty' }, h('b', { text: view.mine ? 'Your hangar is empty' : 'Nothing matches' }),
      view.mine ? 'Open a ship and tap “Add to my hangar”.' : 'Try a shorter search or clear the filters.'));
    return;
  }
  for (const s of rows) {
    const [val, unit] = sortValue(s);
    const price = cheapest('ships', s.n);
    listEl.append(h('button', { type: 'button', class: 'mo-row', onclick: () => openShip(s) },
      h('div', { class: 'grow' },
        h('div', { class: 't' }, s.n, inHangar(s.n) ? h('span', { class: 'ok-t', text: '  ★' }) : null),
        h('div', { class: 's', text: [s.role || s.career, s.crew ? (s.crew === 1 ? 'solo' : 'crew ' + s.crew) : null, price ? fmt.int(price) + ' aUEC' : null].filter(Boolean).join(' · ') })),
      h('div', { class: 'num' }, String(val), h('small', { text: unit }))));
  }
}

function draw() {
  clear(root);
  const careers = [...new Set(data.ships.map((s) => s.career).filter(Boolean))].sort();
  const search = h('input', { class: 'input', type: 'search', placeholder: 'Search by name, maker or role', autocomplete: 'off', autocapitalize: 'off', value: view.q });
  let timer = 0;
  search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { view.q = search.value; drawList(); }, 140); });
  const seg = (opts, key) => {
    const el = h('div', { class: 'seg' });
    for (const [val, label] of opts) {
      el.append(h('button', { type: 'button', class: view[key] === val ? 'on' : '', text: label, onclick: () => { view[key] = val; prefs.set('ships.view', view); draw(); } }));
    }
    return el;
  };
  const career = h('select', { class: 'select', style: { width: 'auto', flex: '0 1 190px' }, onchange: (e) => { view.career = e.target.value; drawList(); } },
    h('option', { value: '', text: 'Any career' }), careers.map((c) => h('option', { value: c, text: c, selected: view.career === c })));
  const sort = h('select', { class: 'select', style: { width: 'auto', flex: '0 1 190px' }, onchange: (e) => { view.sort = e.target.value; drawList(); } },
    Object.entries(SORTS).map(([k, [label]]) => h('option', { value: k, text: 'Sort: ' + label, selected: view.sort === k })));
  const special = h('button', { type: 'button', class: 'chip' + (view.special ? ' acc' : ''), text: 'Special editions', onclick: () => { view.special = !view.special; draw(); } });
  countEl = h('span', { class: 'muted right' });
  listEl = h('div', { class: 'mo-rows' });
  shopBar = shopBar || shopsBar(drawList);
  root.append(
    shopBar,
    h('div', { class: 'card stack' },
      h('div', { class: 'mo-filter' }, search, seg([[false, 'All'], [true, 'My hangar']], 'mine')),
      h('div', { class: 'mo-filter' }, seg([['all', 'Everything'], ['ship', 'Ships'], ['ground', 'Ground']], 'kind'), career, sort, special, countEl)),
    h('div', { class: 'card' }, listEl));
  drawList();
}

export default {
  id: 'ships',
  title: 'Ships',
  blurb: 'Specs for every ship and vehicle, and your own hangar list.',
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l3 7 5 4-5 1-1 5h-4l-1-5-5-1 5-4z"/></svg>',
  hint() { return hangar.ships.length ? hangar.ships.length + ' in hangar' : ''; },
  mount(el, ctx) {
    root = el; ctxRef = ctx;
    Object.assign(view, prefs.get('ships.view', {}), { q: '' });
    el.append(h('div', { class: 'empty', text: 'Loading ships…' }));
    load().then(() => {
      draw();
      saved.watch('hangar', { v: 1, ships: [] }, (v) => { hangar = v && Array.isArray(v.ships) ? v : { v: 1, ships: [] }; drawList(); });
    }).catch((e) => { clear(el); el.append(h('div', { class: 'empty' }, h('b', { text: 'Could not load the ship list' }), e.message)); });
  },
};
