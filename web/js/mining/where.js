// Where: pick a place and see what spawns there.
import { h, clear, prefs } from '../core.js';
import { FAMILY, FAMILY_ORDER, PLACE_TYPE, PLACE_GROUPS } from './data.js';
import { tierDot, shareRow, sharePct, opts } from './ui.js';

const keyOf = (p) => p.sys + '|' + p.type + '|' + p.name;

export function createWhere(env) {
  const { D } = env;
  const st = Object.assign({ sys: D.systems[0] || '', group: 'all', place: '', q: '' }, prefs.get('mn.where', {}));
  if (!D.systems.includes(st.sys)) st.sys = D.systems[0] || '';
  const save = () => prefs.set('mn.where', { sys: st.sys, group: st.group, place: st.place });
  const byKey = new Map(D.places.map((p) => [keyOf(p), p]));
  let variant = 0;
  let near = null;
  let lastNames = null;
  let followed = '';       // the place last opened because the player was there

  const listEl = h('div', { class: 'list mn-list' });
  const detail = h('div', { class: 'stack' });
  const nearBox = h('div', { hidden: true });
  const sysPick = opts(D.systems.map((s) => ({ id: s, label: s })), st.sys, (id) => { st.sys = id; save(); drawList(); });
  const groupPick = opts(PLACE_GROUPS.map((g) => ({ id: g.id, label: g.label })), st.group, (id) => { st.group = id; save(); drawList(); });
  const search = h('input', { class: 'input', type: 'search', placeholder: 'Search places', autocomplete: 'off', autocapitalize: 'off', 'aria-label': 'Search places' });
  search.addEventListener('input', () => { st.q = search.value.trim().toLowerCase(); drawList(); });

  function visible() {
    const g = PLACE_GROUPS.find((x) => x.id === st.group) || PLACE_GROUPS[0];
    return D.places.filter((p) => p.sys === st.sys && (!g.types || g.types.includes(p.type)) && (!st.q || p.name.toLowerCase().includes(st.q)));
  }
  function drawList(reveal) {
    clear(listEl);
    const list = visible();
    let last = null;
    for (const p of list) {
      if (p.type !== last) { last = p.type; listEl.append(h('div', { class: 'label mn-list-head', text: PLACE_TYPE[p.type] || p.type })); }
      listEl.append(h('button', { type: 'button', class: 'item mn-row' + (keyOf(p) === st.place ? ' on' : ''), dataset: { place: keyOf(p) }, onclick: () => select(p) },
        h('div', { class: 'grow' }, h('div', { class: 't', text: p.name }),
          p.variants.length > 1 ? h('div', { class: 's', text: `${p.variants.length} different mixes` }) : null),
        near && near === p ? h('span', { class: 'chip acc', text: 'You are here' }) : null));
    }
    if (!list.length) listEl.append(h('div', { class: 'empty', text: st.q ? 'No place with that name here.' : 'Nothing of this kind in the game data for this system.' }));
    if (reveal) {
      const row = [...listEl.children].find((c) => c.dataset && c.dataset.place === st.place);
      if (row && row.scrollIntoView) row.scrollIntoView({ block: 'nearest' });
    }
  }

  function select(p, reveal) {
    st.place = keyOf(p);
    variant = 0;
    if (reveal) {
      st.sys = p.sys; sysPick.set(p.sys);
      const g = PLACE_GROUPS.find((x) => x.id === st.group);
      if (g && g.types && !g.types.includes(p.type)) { st.group = 'all'; groupPick.set('all'); }
      if (st.q && !p.name.toLowerCase().includes(st.q)) { st.q = ''; search.value = ''; }
    }
    save();
    if (reveal) drawList(true);
    else for (const c of listEl.children) c.classList.toggle('on', !!c.dataset && c.dataset.place === st.place);
    drawDetail();
    if (detail.parentElement) detail.parentElement.scrollTop = 0;
  }

  function drawDetail() {
    clear(detail);
    const p = byKey.get(st.place);
    if (!p) { detail.append(h('div', { class: 'card' }, h('div', { class: 'empty' }, h('b', { text: 'Pick a place' }), 'Choose a place from the list to see what spawns there.'))); return; }
    const v = p.variants[Math.min(variant, p.variants.length - 1)] || {};
    const all = Object.values(v).flat().reduce((a, r) => a + r.share, 0) || 1;
    const head = h('div', { class: 'card stack' },
      h('div', { class: 'row wrap' }, h('div', { class: 'mid grow', text: p.name }),
        h('div', { class: 'chips' }, near === p ? h('span', { class: 'chip acc', text: 'You are here' }) : null, h('span', { class: 'chip', text: p.sys }), h('span', { class: 'chip', text: PLACE_TYPE[p.type] || p.type }))));
    if (p.variants.length > 1) {
      head.append(h('p', { class: 'muted', text: `The game data has ${p.variants.length} different mixes under this name. Each spot uses one of them.` }),
        opts(p.variants.map((_, i) => ({ id: i, label: 'Mix ' + (i + 1) })), variant, (i) => { variant = i; drawDetail(); }).el);
    }
    const fams = FAMILY_ORDER.filter((f) => v[f] && v[f].length);
    if (fams.length > 1) {
      head.append(h('div', { class: 'chips' }, fams.map((f) => h('span', { class: 'chip', text: `${FAMILY[f].label} ${sharePct(v[f].reduce((a, r) => a + r.share, 0) / all)}` }))),
        h('p', { class: 'fine', text: 'How the finds here split between kinds.' }));
    }
    detail.append(head);
    if (!fams.length) detail.append(h('div', { class: 'card' }, h('div', { class: 'empty', text: 'The game data lists nothing to mine here.' })));
    for (const f of fams) {
      const rows = v[f];
      const top = rows[0].pct || 1;
      const rock = f === 'ship' || f === 'vehicle' || f === 'hand';
      const card = h('div', { class: 'card stack' }, h('h3', { style: { marginBottom: 0 }, text: FAMILY[f].plural }));
      for (const r of rows) {
        card.append(shareRow(r.name, r.pct, {
          scale: 1 / top, dot: f === 'ship' && r.type ? tierDot(r.type.tier) : null,
          onClick: rock ? () => env.go('ores', { ore: r.name }) : null,
        }));
      }
      detail.append(card);
    }
    detail.append(h('p', { class: 'fine', text: `Percentages are each one’s share of that kind of find at this place, from the game’s spawn tables (data ${D.meta.patch || ''}). They do not say how many there are. Tap a rock to see what is inside.` }));
  }

  function drawNear() {
    clear(nearBox);
    nearBox.hidden = !near;
    if (!near) return;
    nearBox.append(h('button', { type: 'button', class: 'btn wide', dataset: { role: 'near' }, onclick: () => select(near, true) },
      h('span', { class: 'acc-t', text: 'Near you:' }), h('span', { class: 'ell', text: near.name })));
  }

  const el = h('div', { class: 'mn-two' },
    h('div', { class: 'mn-pane mn-pane-list' }, h('div', { class: 'card tight stack' }, nearBox, sysPick.el, groupPick.el, search), h('div', { class: 'card tight' }, listEl)),
    h('div', { class: 'mn-pane mn-pane-detail' }, detail));

  let first = !byKey.has(st.place);
  if (first) { const p = visible()[0] || D.places[0]; if (p) st.place = keyOf(p); }
  drawList();
  drawDetail();

  return {
    el, fill: true,
    show(arg) {
      if (!arg || arg.place === undefined) return;
      const p = typeof arg.place === 'number' ? D.places[arg.place] : byKey.get(arg.place);
      if (p) { first = false; select(p, true); }
    },
    // The live location is only used to point at a place in this list.
    onFrame(f) {
      const s = f && f.actor && f.actor.state;
      const names = ((s && s.location && s.location.hierarchy) || []).map((x) => x && x.displayName);
      const key = names.join('|');
      if (key === lastNames) return;
      lastNames = key;
      const hit = names.length ? D.findPlace(names) : null;
      if (hit === near) return;
      // Follow the player from place to place, unless they picked another
      // place to read about.
      const follow = first || st.place === followed;
      near = hit;
      drawNear();
      if (near && follow) { first = false; select(near, true); followed = st.place; } else { drawList(); drawDetail(); }
    },
  };
}
