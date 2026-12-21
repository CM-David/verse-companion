// Contracts that can award blueprints: what to run to get a certain one, and
// what is still missing from each contract giver.
import { h, clear, openSheet } from '../core.js';
import { db, bpFacts, rankText, SYSTEMS } from './data.js';
import { isOwned, wantQty, onMine } from './store.js';
import { icon, chipBtn, marks, progress, chunked, searchBox, words, hasAll, isNarrow } from './ui.js';
import { openBlueprint, trackSheet, untrackSheet } from './detail.js';

function ownedOf(list) { let n = 0; for (const i of list) if (isOwned(db.bps[i])) n++; return n; }
function wantedIn(list) { for (const i of list) { const b = db.bps[i]; if (wantQty(b) && !isOwned(b)) return true; } return false; }

// One contract in full: facts, then each reward pool with its blueprints.
export function missionView(m, env, { title = true } = {}) {
  const el = h('div', { class: 'stack bp-detail' });
  const rewards = h('div', { class: 'stack' });
  const have = h('div', { class: 'stack' });
  const draw = () => {
    const own = ownedOf(m.bps);
    clear(have).append(
      h('div', { class: 'row between' }, h('span', { class: 'muted', text: 'Blueprints you already have' }), h('b', { text: `${own} of ${m.bps.length}` })),
      progress(own, m.bps.length));
    clear(rewards);
    m.pools.forEach(([p, chance], n) => {
      const pool = (db.pools[p] || []).map((i) => db.bps[i]).sort((a, b) => a.rank - b.rank);
      const head = pool.length === 1 ? 'This blueprint' : `One of these ${pool.length}`;
      const list = h('div', { class: 'list' });
      for (const b of pool) {
        list.append(h('button', { class: 'item bp-row', type: 'button', onclick: () => openBlueprint(b, env) },
          h('div', { class: 'grow' }, h('div', { class: 't ell', text: b.n }), h('div', { class: 's ell', text: bpFacts(b) })), marks(b), icon('next', 'dim')));
      }
      rewards.append(h('div', { class: 'card stack' },
        h('h3', { style: { marginBottom: 0 } }, m.pools.length > 1 ? `Reward ${n + 1}` : 'Reward', h('span', { class: 'right', text: `${head} · ${chance >= 1 ? 'every time' : Math.round(chance * 100) + '% chance'}` })),
        list));
    });
  };
  const giver = db.givers.find((g) => g.name === m.giver);
  el.append(...[
    h('div', { class: 'stack bp-head' },
      title ? h('h2', { class: 'bp-title', text: m.title }) : null,
      m.titleNote ? h('p', { class: 'fine', text: m.titleNote }) : null,
      h('div', { class: 'chips' },
        h('span', { class: 'chip', text: m.giver }), m.kind ? h('span', { class: 'chip', text: m.kind }) : null,
        h('span', { class: 'chip ' + (m.illegal ? 'bad' : 'ok'), text: m.illegal ? 'Unlawful' : 'Lawful' }),
        m.x > 1 ? h('span', { class: 'chip off', text: m.x + ' versions' }) : null)),
    h('div', { class: 'card stack' },
      h('dl', { class: 'kv' },
        h('dt', { text: 'Offered in' }), h('dd', { text: m.where || 'not listed in the data' }),
        h('dt', { text: 'Rank needed' }), h('dd', { text: rankText(m) }),
        m.rep ? [h('dt', { text: 'Reputation per run' }), h('dd', { text: '+' + m.rep })] : null),
      have),
    rewards,
    giver && giver.n > 1 ? h('button', { class: 'btn ghost wide', type: 'button', onclick: () => env.showGiver(m.giver) }, `All ${giver.n} contracts from ${m.giver}`, icon('next')) : null,
    h('p', { class: 'fine center', text: 'Each reward hands out one blueprint from its pool. How the game picks inside a pool is not in the data.' })].filter(Boolean));
  draw();
  return { el, refresh: draw };
}

export function missionsTab(env) {
  const f = { text: '', giver: '', kind: '', sys: '', legal: '', missing: false };
  let sel = null;          // chosen contract (landscape pane)
  let view = null;         // its view
  let list = null;         // chunked list handle
  let shown = [];
  let giverSets = null;    // giver -> blueprint indexes

  const giverSet = (name) => {
    if (!giverSets) {
      giverSets = new Map();
      for (const m of db.missions) {
        if (!giverSets.has(m.giver)) giverSets.set(m.giver, new Set());
        for (const i of m.bps) giverSets.get(m.giver).add(i);
      }
    }
    return [...(giverSets.get(name) || [])];
  };

  const search = searchBox('Search contracts, givers, places', '', (v) => { f.text = v; drawList(); });
  const giverRow = h('div', { class: 'bp-hscroll' });
  const filterRow = h('div', { class: 'bp-hscroll' });
  const kindSel = h('select', { class: 'select bp-select', 'aria-label': 'Type of contract', onchange: () => { f.kind = kindSel.value; drawList(); } },
    h('option', { value: '', text: 'Any type' }), db.kinds.map((k) => h('option', { value: k.name, text: `${k.name} (${k.n})` })));
  const countLine = h('div', { class: 'bp-countline' });
  const summary = h('div');
  const listEl = h('div', { class: 'bp-list' });
  const side = h('div', { class: 'bp-pane bp-side' });
  const tools = h('div', { class: 'bp-tools' }, search.el, giverRow, filterRow, summary, countLine);
  const el = h('div', { class: 'bp-split' }, h('div', { class: 'bp-pane bp-listpane' }, tools, listEl), side);

  function drawFilters() {
    clear(giverRow).append(chipBtn('All givers', !f.giver, () => { f.giver = ''; drawFilters(); drawList(); }));
    for (const g of db.givers) {
      const set = giverSet(g.name);
      giverRow.append(chipBtn(g.name, f.giver === g.name, () => { f.giver = f.giver === g.name ? '' : g.name; drawFilters(); drawList(); }, `${ownedOf(set)}/${set.length}`));
    }
    clear(filterRow);
    for (const s of SYSTEMS) filterRow.append(chipBtn(s, f.sys === s, () => { f.sys = f.sys === s ? '' : s; drawFilters(); drawList(); }));
    filterRow.append(
      chipBtn('Lawful', f.legal === 'ok', () => { f.legal = f.legal === 'ok' ? '' : 'ok'; drawFilters(); drawList(); }),
      chipBtn('Unlawful', f.legal === 'bad', () => { f.legal = f.legal === 'bad' ? '' : 'bad'; drawFilters(); drawList(); }),
      chipBtn('Still missing some', f.missing, () => { f.missing = !f.missing; drawFilters(); drawList(); }));
    const on = giverRow.querySelector('.on');
    if (on && on.scrollIntoView && f.giver) on.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function row(m) {
    const own = ownedOf(m.bps);
    const r = h('button', { class: 'bp-row bp-mrow' + (sel === m ? ' on' : ''), type: 'button', onclick: () => pick(m) },
      h('div', { class: 'grow' },
        h('div', { class: 't', text: m.title }),
        h('div', { class: 's ell', text: [m.giver, m.kind, m.rank].filter(Boolean).join(' · ') }),
        m.where ? h('div', { class: 's ell', text: m.where }) : null),
      wantedIn(m.bps) ? h('span', { class: 'bp-mark want', title: 'Can award something on your wish list' }, icon('star')) : null,
      h('div', { class: 'bp-have' + (own >= m.bps.length ? ' all' : '') }, h('b', { text: `${own}/${m.bps.length}` }), progress(own, m.bps.length)));
    r.dataset.i = m.i;
    return r;
  }

  function drawSummary() {
    clear(summary);
    summary.hidden = !f.giver;
    if (!f.giver) return;
    const set = giverSet(f.giver), own = ownedOf(set), left = set.length - own;
    summary.append(h('div', { class: 'card tight stack bp-giver' },
      h('div', { class: 'row between' }, h('b', { class: 'ell', text: f.giver }), h('span', { class: 'nowrap', text: `${own} of ${set.length} blueprints` })),
      progress(own, set.length),
      left ? h('button', { class: 'btn small wide', type: 'button', text: `See the ${left} you are missing`, onclick: () => missingSheet(f.giver) })
        : h('span', { class: 'ok-t', text: 'You have every blueprint this giver hands out.' })));
  }

  function drawList() {
    const ws = words(f.text);
    shown = db.missions.filter((m) => {
      if (f.giver && m.giver !== f.giver) return false;
      if (f.kind && m.kind !== f.kind) return false;
      if (f.sys && !m.systems.includes(f.sys)) return false;
      if (f.legal === 'ok' && m.illegal) return false;
      if (f.legal === 'bad' && !m.illegal) return false;
      if (f.missing && ownedOf(m.bps) >= m.bps.length) return false;
      return !ws.length || hasAll(m.hay, ws);
    }).sort((a, b) => a.giver.localeCompare(b.giver) || (a.ri || 0) - (b.ri || 0) || a.title.localeCompare(b.title));
    drawSummary();
    clear(countLine).append(h('div', { class: 'row grow' },
      h('span', { text: shown.length === 1 ? '1 contract' : `${shown.length} contracts` }),
      (f.text || f.giver || f.kind || f.sys || f.legal || f.missing) ? h('button', { class: 'btn small ghost', type: 'button', text: 'Clear filters', onclick: () => { Object.assign(f, { text: '', giver: '', kind: '', sys: '', legal: '', missing: false }); search.set(''); drawFilters(); drawList(); } }) : null), kindSel);
    kindSel.value = f.kind;
    if (list) list.stop();
    list = chunked(listEl, shown, row, { scroller: isNarrow() ? null : listEl, empty: h('div', { class: 'empty' }, h('b', { text: 'No contract fits' }), 'Try fewer filters.') });
    if (!isNarrow()) listEl.scrollTop = 0;
  }

  function drawSide() {
    clear(side);
    view = null;
    if (isNarrow()) return;
    if (!sel) {
      side.append(h('div', { class: 'card empty' }, h('b', { text: 'Pick a contract' }),
        'You will see which blueprints it can award and which of them you still need. The numbers on each row are blueprints you have out of those it can give.'));
      return;
    }
    view = missionView(sel, env);
    side.append(view.el);
    side.scrollTop = 0;
  }

  function pick(m) {
    if (isNarrow()) {
      const v = missionView(m, { ...env, showGiver: (g) => { sheet.close(); env.showGiver(g); } }, { title: false });
      const off = onMine(v.refresh);
      const sheet = trackSheet(openSheet({ title: m.title, body: v.el, wide: true, onClose: () => { off(); untrackSheet(sheet); } }));
      return;
    }
    sel = m;
    for (const r of listEl.querySelectorAll('.bp-row.on')) r.classList.remove('on');
    const r = listEl.querySelector(`.bp-row[data-i="${m.i}"]`);
    if (r) r.classList.add('on');
    drawSide();
  }

  function missingSheet(giver) {
    const body = h('div', { class: 'bp-list flat' });
    const fill = () => {
      const left = giverSet(giver).map((i) => db.bps[i]).filter((b) => !isOwned(b)).sort((a, b) => a.rank - b.rank);
      chunked(body, left, (b) => h('button', { class: 'bp-row', type: 'button', onclick: () => openBlueprint(b, env) },
        h('div', { class: 'grow' }, h('div', { class: 't ell', text: b.n }), h('div', { class: 's ell', text: bpFacts(b) })), marks(b), icon('next', 'dim')),
      { size: 400, empty: h('div', { class: 'empty', text: 'Nothing missing any more.' }) });
    };
    fill();
    const off = onMine(fill);
    const sheet = trackSheet(openSheet({ title: `Missing from ${giver}`, body, wide: true, onClose: () => { off(); untrackSheet(sheet); } }));
  }

  drawFilters();
  drawList();
  drawSide();

  return {
    el,
    // owned / wanted marks changed
    refresh() {
      const top = listEl.scrollTop, n = list ? list.count() : 0;
      drawFilters();
      drawList();
      if (list) list.ensure(n);
      listEl.scrollTop = top;
      if (view) view.refresh();
    },
    layout() { drawList(); drawSide(); },
    // open one contract (from a blueprint's "where to get it")
    open(i) {
      const m = db.missions[i];
      if (!m) return;
      Object.assign(f, { text: '', giver: m.giver, kind: '', sys: '', legal: '', missing: false });
      search.set('');
      drawFilters();
      sel = isNarrow() ? null : m;
      drawList();
      if (isNarrow()) { pick(m); return; }
      drawSide();
      if (list) list.ensure(shown.indexOf(m) + 1);
      const r = listEl.querySelector(`.bp-row[data-i="${m.i}"]`);
      if (r) r.scrollIntoView({ block: 'center' });
    },
    showGiver(name) {
      Object.assign(f, { text: '', giver: name, kind: '', sys: '', legal: '', missing: false });
      search.set('');
      drawFilters();
      drawList();
    },
  };
}
