// Browse: the searchable list of every blueprint, with the chosen one shown
// alongside (landscape) or in a dialog (portrait).
import { h, clear, fmt, prefs, toast } from '../core.js';
import { db, bpFacts, sourceText, amountText } from './data.js';
import { isOwned, wantQty, onMine } from './store.js';
import { chipBtn, marks, chunked, searchBox, words, hasAll, isNarrow } from './ui.js';
import { blueprintView, openBlueprint } from './detail.js';

const SORTS = [['name', 'Name'], ['cat', 'Category'], ['time', 'Quickest to craft'], ['slow', 'Longest to craft']];
const BLANK = { text: '', cat: '', own: '', wanted: false, src: false, def: false };

export function browseTab(env) {
  const f = { ...BLANK, sort: prefs.get('bp.sort', 'name') };
  if (!SORTS.some((s) => s[0] === f.sort)) f.sort = 'name';
  let sel = null, view = null, offView = null, list = null, shown = [], ws = [];
  const rows = new Map();   // id -> row element, for the rows drawn so far

  const search = searchBox('Search by name, material or contract giver', '', (v) => { f.text = v; drawAll(); });
  const catRow = h('div', { class: 'bp-hscroll' });
  const filterRow = h('div', { class: 'bp-hscroll' });
  const sortSel = h('select', { class: 'select bp-select', 'aria-label': 'Sort the list', onchange: () => { f.sort = sortSel.value; prefs.set('bp.sort', f.sort); drawList(); } },
    SORTS.map(([v, l]) => h('option', { value: v, text: 'Sort: ' + l, selected: v === f.sort })));
  const countLine = h('div', { class: 'bp-countline' });
  const listEl = h('div', { class: 'bp-list' });
  const side = h('div', { class: 'bp-pane bp-side' });
  const el = h('div', { class: 'bp-split' }, h('div', { class: 'bp-pane bp-listpane' }, h('div', { class: 'bp-tools' }, search.el, catRow, filterRow, countLine), listEl), side);

  // Everything except the category filter (the category chips show these counts).
  const passes = (b) => {
    if (f.own === 'owned' && !isOwned(b)) return false;
    if (f.own === 'missing' && isOwned(b)) return false;
    if (f.wanted && !wantQty(b)) return false;
    if (f.src && !b.def && !b.missions.length) return false;
    if (f.def && !b.def) return false;
    return !ws.length || hasAll(b.hay, ws);
  };
  const usesMarks = () => !!(f.own || f.wanted);
  const anyFilter = () => !!(f.text || f.cat || f.own || f.wanted || f.src || f.def);

  function drawFilters(base) {
    const perCat = new Map();
    for (const b of base) perCat.set(b.c, (perCat.get(b.c) || 0) + 1);
    clear(catRow).append(chipBtn('All', !f.cat, () => { f.cat = ''; drawAll(); }, fmt.int(base.length)));
    for (const c of db.cats) {
      const n = perCat.get(c.name) || 0;
      if (!n && f.cat !== c.name) continue;
      catRow.append(chipBtn(c.name, f.cat === c.name, () => { f.cat = f.cat === c.name ? '' : c.name; drawAll(); }, fmt.int(n)));
    }
    const on = catRow.querySelector('.on');
    if (f.cat && on && on.scrollIntoView) on.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const flip = (key, value) => () => { f[key] = f[key] === value ? (typeof value === 'boolean' ? false : '') : value; drawAll(); };
    clear(filterRow).append(
      chipBtn('Owned', f.own === 'owned', flip('own', 'owned')),
      chipBtn('Not owned', f.own === 'missing', flip('own', 'missing')),
      chipBtn('Wish list', f.wanted, flip('wanted', true)),
      chipBtn('Has a known source', f.src, flip('src', true)),
      chipBtn('Known from the start', f.def, flip('def', true)));
  }

  // The line under the name. When the search found the blueprint through a
  // material or a giver rather than its name, say so.
  function sub(b) {
    const facts = [bpFacts(b), sourceText(b)].filter(Boolean).join(' · ');
    if (!ws.length) return facts;
    const name = b.n.toLowerCase();
    const loose = ws.filter((w) => !name.includes(w));
    if (!loose.length) return facts;
    for (const p of b.parts) {
      const ing = p.ing.name.toLowerCase();
      if (loose.some((w) => ing.includes(w))) return `Needs ${amountText(p.ing.q, p.ing.unit)} ${p.ing.name} · ${b.c}`;
    }
    for (const mi of b.missions) {
      const g = db.missions[mi].giver;
      if (loose.some((w) => g.toLowerCase().includes(w))) return `From ${g} · ${b.c}`;
    }
    return facts;
  }

  function row(b) {
    const r = h('button', { class: 'bp-row' + (b === sel ? ' on' : ''), type: 'button', onclick: () => pick(b) },
      h('div', { class: 'grow' }, h('div', { class: 't ell' }, b.n, b.variant ? h('small', { class: 'dim', text: ' · ' + b.variant }) : null), h('div', { class: 's ell', text: sub(b) })),
      marks(b));
    rows.set(b.id, r);
    return r;
  }

  function drawList(base) {
    if (!base) { ws = words(f.text); base = db.sorted.filter(passes); }
    shown = f.cat ? base.filter((b) => b.c === f.cat) : base.slice();
    if (f.sort === 'cat') shown.sort((a, b) => a.c.localeCompare(b.c) || a.rank - b.rank);
    else if (f.sort === 'time') shown.sort((a, b) => a.ct - b.ct || a.rank - b.rank);
    else if (f.sort === 'slow') shown.sort((a, b) => b.ct - a.ct || a.rank - b.rank);
    clear(countLine).append(h('div', { class: 'row grow' },
      h('span', { text: shown.length === 1 ? '1 blueprint' : `${fmt.int(shown.length)} blueprints` }),
      anyFilter() ? h('button', { class: 'btn small ghost', type: 'button', text: 'Clear filters', onclick: () => { Object.assign(f, BLANK); search.set(''); drawAll(); } }) : null), sortSel);
    rows.clear();
    if (list) list.stop();
    list = chunked(listEl, shown, row, { scroller: isNarrow() ? null : listEl,
      empty: h('div', { class: 'empty' }, h('b', { text: 'Nothing matches' }), 'Try another word or fewer filters. You can search for a material such as “Quantainium” to see what uses it.') });
    if (!isNarrow()) listEl.scrollTop = 0;
  }
  function drawAll() {
    ws = words(f.text);
    const base = db.sorted.filter(passes);
    drawFilters(base);
    drawList(base);
  }

  function drawSide() {
    if (offView) { offView(); offView = null; }
    view = null;
    clear(side);
    if (isNarrow()) return;
    if (!sel) {
      const own = db.bps.reduce((n, b) => n + (isOwned(b) ? 1 : 0), 0);
      side.append(h('div', { class: 'card stack bp-intro' },
        h('h3', { style: { marginBottom: 0 } }, 'Blueprints'),
        h('div', { class: 'big' }, fmt.int(own), h('small', { text: `of ${fmt.int(db.bps.length)} owned` })),
        h('p', { class: 'muted', text: 'Pick a blueprint on the left to see what it needs, how material quality changes the result, and which contracts award it.' }),
        h('ul', { class: 'bp-tips' },
          h('li', { text: 'Search for a material, for example “Quantainium”, to list everything that uses it.' }),
          h('li', { text: 'Mark what you own, and put what you are after on the wish list.' }),
          h('li', { text: 'My list adds up the materials for the wish list and can send them to Mining.' })),
        h('p', { class: 'fine', text: `Game data: ${db.meta.patch || 'unknown patch'}${db.meta.date ? ', ' + db.meta.date : ''}.` })));
      return;
    }
    view = blueprintView(sel, env);
    offView = onMine(view.refresh);
    side.append(view.el);
    side.scrollTop = 0;
  }

  function pick(b) {
    if (isNarrow()) { openBlueprint(b, env); return; }
    sel = b;
    for (const r of listEl.querySelectorAll('.bp-row.on')) r.classList.remove('on');
    const r = rows.get(b.id);
    if (r) r.classList.add('on');
    drawSide();
  }

  drawAll();
  drawSide();

  return {
    el,
    // owned / wanted marks changed
    refresh() {
      if (usesMarks()) {
        const scroller = isNarrow() ? el.closest('.screen') : listEl;
        const top = scroller ? scroller.scrollTop : 0, n = list ? list.count() : 0;
        drawAll();
        if (list) list.ensure(n);
        if (scroller) scroller.scrollTop = top;
      } else {
        for (const [id, r] of rows) {
          const old = r.querySelector('.bp-marks');
          if (old) old.replaceWith(marks(db.byId.get(id)));
        }
      }
      if (!sel && !isNarrow()) drawSide();
    },
    layout() { drawAll(); drawSide(); },
    // apply({ q, id, cat, own }) – used by deep links and the other tabs
    apply(arg = {}) {
      if (arg.id) {
        const b = db.byId.get(arg.id);
        if (!b) { toast('That blueprint is not in the bundled game data'); return; }
        Object.assign(f, BLANK); search.set('');
        sel = isNarrow() ? null : b;
        drawAll();
        if (list) list.ensure(shown.indexOf(b) + 1);
        const r = rows.get(b.id);
        if (r) r.scrollIntoView({ block: 'center' });
        if (isNarrow()) openBlueprint(b, env); else drawSide();
        return;
      }
      Object.assign(f, BLANK, { text: arg.q || '', cat: arg.cat || '', own: arg.own || '' });
      search.set(f.text);
      drawAll();
    },
  };
}
