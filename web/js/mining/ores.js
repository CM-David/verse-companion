// Ores: every mineable material, what it sits in and where to look for it.
import { h, clear, fmt, prefs, toast } from '../core.js';
import { FAMILY, PLACE_TYPE, TIER_RANK, TIER_LABEL } from './data.js';
import { tierChip, tierDot, familyChip, shareRow, signed, opts, plain } from './ui.js';
import { partsTable } from './scan.js';

const FILTERS = [{ id: 'all', label: 'All' }, { id: 'ship', label: 'Ship' }, { id: 'vehicle', label: 'Vehicle' }, { id: 'hand', label: 'Hand' }];
const SORTS = [{ id: 'tier', label: 'Rarest first' }, { id: 'name', label: 'A to Z' }, { id: 'sig', label: 'By signature' }];

// "HUR L1, HUR L2 and 9 more"
export function placeNames(places) {
  const n = places.length;
  if (n <= 2) return places.map((p) => p.name).join(' and ');
  return `${places[0].name}, ${places[1].name} and ${n - 2} more`;
}

// The best places for one rock type, as tappable rows.
export function spawnRows(env, type, limit = 8) {
  const { D } = env;
  const groups = D.spawnGroups(type);
  const box = h('div', { class: 'stack mn-spawns' });
  if (!groups.length) {
    box.append(h('p', { class: 'muted', text: 'The game data lists no place where this spawns.' }));
    return box;
  }
  const top = groups[0].pct || 1;
  let all = groups.length <= limit + 1;
  const draw = () => {
    clear(box);
    for (const g of all ? groups : groups.slice(0, limit)) {
      box.append(shareRow(placeNames(g.places), g.pct, {
        scale: 1 / top,
        sub: `${g.sys} · ${PLACE_TYPE[g.type] || g.type}` + (g.places.length > 1 ? ` · the same mix at all ${g.places.length}` : ''),
        onClick: () => env.go('where', { place: g.places[0].id }),
      }));
    }
    if (!all) box.append(h('div', null, h('button', { class: 'btn mn-sm ghost', type: 'button', text: `Show all ${groups.length}`, onclick: () => { all = true; draw(); } })));
  };
  draw();
  return box;
}

export function createOres(env) {
  const { D } = env;
  const st = Object.assign({ filter: 'all', sort: 'tier', sel: '' }, prefs.get('mn.ores', {}));
  const save = () => prefs.set('mn.ores', st);

  const famOf = (o) => (o.families.length ? o.families : o.carriers.length ? ['ship'] : []);
  const subOf = (o) => {
    if (!o.known) return 'No deposits in the game data';
    if (o.main && o.main.family === 'ship') return `${TIER_LABEL[o.tierX] || 'Ship mining'} · signature ${fmt.int(o.sig)}`;
    if (o.main) return `${FAMILY[o.main.family].label} · signature ${fmt.int(o.main.sig)}`;
    return 'Only as a side ore in other rocks';
  };
  function visible() {
    const list = D.ores.filter((o) => st.filter === 'all' || famOf(o).includes(st.filter));
    const byName = (a, b) => a.name.localeCompare(b.name);
    const sigOf = (o) => (o.main ? o.main.sig : 0) || 1e9;
    if (st.sort === 'name') list.sort(byName);
    else if (st.sort === 'sig') list.sort((a, b) => sigOf(a) - sigOf(b) || byName(a, b));
    else list.sort((a, b) => Number(b.known) - Number(a.known) || (TIER_RANK[b.tierX] || 0) - (TIER_RANK[a.tierX] || 0) || sigOf(a) - sigOf(b) || byName(a, b));
    return list;
  }

  const listEl = h('div', { class: 'list mn-list' });
  const detail = h('div', { class: 'stack' });
  const filter = opts(FILTERS, st.filter, (id) => { st.filter = id; save(); drawList(); });
  const sort = opts(SORTS, st.sort, (id) => { st.sort = id; save(); drawList(); });

  function drawList(reveal) {
    clear(listEl);
    const list = visible();
    for (const o of list) {
      listEl.append(h('button', { type: 'button', class: 'item mn-row' + (o.name === st.sel ? ' on' : '') + (o.known ? '' : ' faint'), dataset: { ore: o.name }, onclick: () => select(o.name) },
        tierDot(o.tierX), h('div', { class: 'grow' }, h('div', { class: 't', text: o.name }), h('div', { class: 's', text: subOf(o) })),
        o.volatile ? h('span', { class: 'chip warn', text: 'Volatile' }) : null));
    }
    if (!list.length) listEl.append(h('div', { class: 'empty', text: 'Nothing in this group.' }));
    if (reveal) {
      const row = [...listEl.children].find((c) => c.dataset && c.dataset.ore === st.sel);
      if (row && row.scrollIntoView) row.scrollIntoView({ block: 'nearest' });
    }
  }

  function select(name, reveal) {
    st.sel = name;
    save();
    if (reveal) drawList(true);
    else for (const c of listEl.children) c.classList.toggle('on', !!c.dataset && c.dataset.ore === name);
    drawDetail();
    if (detail.parentElement) detail.parentElement.scrollTop = 0;
  }

  function drawDetail() {
    clear(detail);
    const o = D.findOre(st.sel) || visible()[0];
    if (!o) return;
    const head = h('div', { class: 'card stack' },
      h('div', { class: 'row wrap' }, h('div', { class: 'mid grow', text: o.name }),
        h('div', { class: 'chips' }, tierChip(o.tierX), famOf(o).map(familyChip), o.volatile ? h('span', { class: 'chip warn', text: 'Volatile' }) : null)));
    const dl = h('dl', { class: 'kv' });
    const row = (k, v) => dl.append(h('dt', { text: k }), h('dd', { text: v }));
    if (o.main) row('Scan signature', fmt.int(o.main.sig) + (o.main.family === 'ship' ? ' for each rock' : ` (the same for every ${FAMILY[o.main.family].label.toLowerCase()} gem)`));
    row('What it does to a rock’s resistance', o.res ? signed(o.res * 100, 0) + (o.res > 0 ? '  (harder to crack)' : '  (easier to crack)') : 'Nothing');
    row('Instability it adds', plain(o.inst));
    row('Density', plain(o.dens));
    if (o.refined) row('Refines into', o.refined);
    head.append(dl);
    if (o.volatile) head.append(h('div', { class: 'note warn', text: 'The game marks this ore as volatile: it turns unstable while it sits in your hold. Do not carry it around for long.' }));
    head.append(h('div', { class: 'row wrap' },
      h('button', { class: 'btn mn-sm primary', type: 'button', text: 'Add to targets', onclick: () => env.addTarget(o.name) }),
      h('button', { class: 'btn mn-sm', type: 'button', text: 'Blueprints that use it', onclick: () => env.ctx.go('blueprints', { q: o.name }) }),
      o.main && o.main.family === 'ship' ? h('button', { class: 'btn mn-sm ghost', type: 'button', text: 'Decode its signature', onclick: () => env.go('scan', { value: o.main.sig }) }) : null));
    detail.append(head);

    if (!o.known) {
      detail.append(h('div', { class: 'card' }, h('div', { class: 'empty' }, h('b', { text: 'No deposits in the game data' }),
        'The game files list this material, but no rock or deposit that contains it. It may not be in the game yet, or it does not come from mining.')));
      return;
    }
    for (const t of o.own) {
      const card = h('div', { class: 'card stack' });
      if (t.family === 'ship') {
        card.append(h('h3', { style: { marginBottom: 0 }, text: `Inside a ${t.name} rock` }), h('div', { class: 'scroll-x' }, partsTable(D, t)),
          h('p', { class: 'fine', text: 'Shares and quality are the ranges the game rolls between. The rest of the rock is worthless inert material.' }));
      } else {
        const p = t.parts[0] || { min: 0, max: 0, q: [0, 0] };
        card.append(h('h3', { style: { marginBottom: 0 }, text: FAMILY[t.family].label + ' deposit' }),
          h('p', { text: `Each deposit is ${p.min}–${p.max}% ${t.name}, quality ${p.q[0]}–${p.q[1]}.` }),
          h('p', { class: 'fine', text: t.family === 'hand' ? 'Small gems you crack with the hand mining tool and carry in your backpack.' : 'Gem deposits for a ground mining vehicle such as the ROC.' }));
      }
      detail.append(card);
    }
    if (o.carriers.length) {
      detail.append(h('div', { class: 'card stack' }, h('h3', { style: { marginBottom: 0 }, text: 'Also a side ore in' }),
        h('div', { class: 'chips' }, o.carriers.map((t) => {
          const part = t.parts.find((p) => p.ore === o.name);
          return h('button', { class: 'chip mn-tap', type: 'button', text: `${t.name} rocks (${part.min}–${part.max}%)`, onclick: () => select(t.name, true) });
        }))));
    }
    for (const t of o.own) {
      detail.append(h('div', { class: 'card stack' },
        h('h3', { style: { marginBottom: 0 }, text: o.own.length > 1 ? `Where to find it (${FAMILY[t.family].label.toLowerCase()})` : 'Where to find it, best first' }),
        spawnRows(env, t),
        h('p', { class: 'fine', text: `The percentage is its share of all ${FAMILY[t.family].plural.toLowerCase()} at that place, from the game’s spawn tables (data ${D.meta.patch || ''}). Tap a place to see everything there.` })));
    }
  }

  const el = h('div', { class: 'mn-two' },
    h('div', { class: 'mn-pane mn-pane-list' }, h('div', { class: 'card tight stack' }, filter.el, sort.el), h('div', { class: 'card tight' }, listEl)),
    h('div', { class: 'mn-pane mn-pane-detail' }, detail));
  if (!st.sel || !D.findOre(st.sel)) st.sel = (visible()[0] || {}).name || '';
  drawList();
  drawDetail();

  return {
    el, fill: true,
    show(arg) {
      if (!arg || !arg.ore) return;
      const o = D.findOre(arg.ore);
      if (!o) { toast(`“${arg.ore}” is not a mineable ore in the game data.`, 'bad'); return; }
      if (st.filter !== 'all' && !famOf(o).includes(st.filter)) { st.filter = 'all'; filter.set('all'); }
      select(o.name, true);
    },
  };
}
