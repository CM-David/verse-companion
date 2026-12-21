// One blueprint: what it needs, what material quality changes, and which
// contracts can award it.
import { h, clear, prefs, clamp, setText, openSheet } from '../core.js';
import { db, effect, combined, missionsFor, oddsText, rankText, howText, oreInfo, amountText, loadMining } from './data.js';
import { isOwned, wantQty, setOwned, setWanted, onMine } from './store.js';
import { icon, stepper } from './ui.js';

// Quality chosen per part, kept while the app stays open: id -> { each, qs }
const partQuality = new Map();
// Sheets opened from these screens, so a jump elsewhere can close them all.
const sheets = new Set();
export function closeSheets() { for (const s of [...sheets]) s.close(); }

const PRESETS = [0, 250, 500, 750, 1000];

function qualitySlider(value, label, onInput, onDone) {
  const input = h('input', { class: 'bp-range', type: 'range', min: 0, max: 1000, step: 10, 'aria-label': label, value });
  input.addEventListener('input', () => onInput(Number(input.value)));
  if (onDone) input.addEventListener('change', () => onDone(Number(input.value)));
  return input;
}

// env: { go(sectionId, arg), openMission(index), close() (only inside a sheet) }
export function blueprintView(bp, env, { title = true } = {}) {
  const parts = bp.parts;
  let master = clamp(Math.round(Number(prefs.get('bp.quality', 500)) || 0), 0, 1000);
  const st = partQuality.get(bp.id) || { each: false, qs: [] };
  const leave = (fn) => { if (env.close) env.close(); fn(); };
  const qOf = (i) => {
    const q = st.each && st.qs[i] !== undefined ? st.qs[i] : master;
    return parts[i].ing.mq > 1 ? Math.max(q, parts[i].ing.mq) : q;
  };

  // ---- head and the owned / wanted buttons ----
  const actions = h('div', { class: 'row wrap bp-actions' });
  const drawActions = () => {
    clear(actions);
    const own = isOwned(bp), want = wantQty(bp);
    if (bp.def) actions.append(h('span', { class: 'chip ok bp-tall' }, icon('check'), 'You know this one from the start'));
    else {
      actions.append(h('button', { class: 'btn' + (own ? ' primary' : ''), type: 'button', 'aria-pressed': String(own), onclick: () => setOwned([bp.id], !own) },
        icon('check'), own ? 'I have this blueprint' : 'Mark as owned'));
    }
    if (want) {
      actions.append(h('div', { class: 'bp-want' }, icon('star'), h('span', { text: 'On wish list' }), stepper(want, (v) => setWanted(bp.id, v))));
    } else {
      actions.append(h('button', { class: 'btn', type: 'button', onclick: () => setWanted(bp.id, 1) }, icon('star'), 'Add to wish list'));
    }
  };
  const chip = (text, kind = '') => h('span', { class: 'chip ' + kind, text });
  const head = h('div', { class: 'stack bp-head' },
    title ? h('h2', { class: 'bp-title' }, bp.n, bp.variant ? h('small', { text: ' · ' + bp.variant }) : null) : (bp.variant ? h('div', { class: 'muted', text: 'Variant: ' + bp.variant }) : null),
    h('div', { class: 'chips' }, [bp.c, bp.weight, bp.size, bp.grade].filter(Boolean).map((t) => chip(t)), bp.time ? chip(bp.time + ' to craft', 'info') : null),
    actions);

  // ---- recipe ----
  const fxRows = [];          // { i, mod, val }
  const qLabels = [];         // per part quality read-outs (only in "each part" mode)
  const hintEls = [];         // { name, el, btn }
  const sumBox = h('div', { class: 'bp-sum' });
  const qVal = h('b', { class: 'bp-qval' });
  const hasEffect = parts.some((p) => p.mods.some((m) => !effect(m, 0).fixed));
  const anyOdd = parts.some((p) => p.mods.some((m) => m.odd));
  const partsBox = h('div', { class: 'bp-parts' });

  const update = () => {
    setText(qVal, String(master));
    for (const r of fxRows) {
      const e = effect(r.mod, qOf(r.i));
      setText(r.val, e.text);
      r.val.className = e.tone ? e.tone + '-t' : (e.fixed ? 'dim' : '');
    }
    qLabels.forEach((el, i) => { if (el) setText(el, String(qOf(i))); });
    clear(sumBox);
    const all = combined(parts, qOf).filter((s) => !s.fixed);
    for (const s of all) {
      sumBox.append(h('div', { class: 'bp-stat' }, h('span', { text: s.n }), h('b', { class: s.tone ? s.tone + '-t' : '', text: s.text }), h('small', { text: s.range })));
    }
    sumBox.hidden = !all.length;
  };

  const drawParts = () => {
    clear(partsBox);
    fxRows.length = 0; qLabels.length = 0; hintEls.length = 0;
    let lastChoice = 0;
    parts.forEach((p, i) => {
      if (p.choice && p.choice.id !== lastChoice) {
        lastChoice = p.choice.id;
        partsBox.append(h('div', { class: 'note', text: `Your pick: this item needs any ${p.choice.k} of the next ${p.choice.n} parts.` }));
      }
      const hint = h('div', { class: 's' });
      const jump = h('button', { class: 'btn small ghost bp-jump', type: 'button', hidden: true, onclick: () => leave(() => env.go('mining', { ore: (oreInfo(p.ing.name) || {}).ore || p.ing.name })) }, 'Mining', icon('next'));
      hintEls.push({ name: p.ing.name, el: hint, btn: jump, mq: p.ing.mq });
      const card = h('div', { class: 'bp-part' + (p.choice ? ' pick' : '') },
        h('div', { class: 'row between' }, h('span', { class: 'label', text: p.name }), st.each && hasEffect ? h('span', { class: 'fine' }, 'quality ', (qLabels[i] = h('b'))) : null),
        h('div', { class: 'row bp-ing' },
          h('div', { class: 'grow' }, h('div', { class: 't' }, h('b', { text: amountText(p.ing.q, p.ing.unit) }), ' ', p.ing.name), hint),
          jump));
      if (p.mods.length) {
        const fx = h('div', { class: 'bp-fxs' });
        for (const m of p.mods) {
          const e = effect(m, 0);
          const val = h('b');
          fxRows.push({ i, mod: m, val });
          fx.append(h('div', { class: 'bp-fx' }, h('span', { text: m.n }), val, h('small', { text: e.fixed ? 'quality makes no difference' : e.range })));
        }
        card.append(fx);
      }
      if (st.each && hasEffect && p.mods.some((m) => !effect(m, 0).fixed)) {
        card.append(qualitySlider(qOf(i), 'Quality of ' + p.ing.name, (v) => { st.qs[i] = v; partQuality.set(bp.id, st); update(); }));
      }
      partsBox.append(card);
    });
    drawHints();
    update();
  };

  const drawHints = () => {
    for (const x of hintEls) {
      const bits = [howText(x.name)];
      if (x.mq > 1) bits.push('needs quality ' + x.mq + ' or better');
      setText(x.el, bits.filter(Boolean).join(' · '));
      x.btn.hidden = !oreInfo(x.name);
    }
  };

  const range = qualitySlider(master, 'Material quality', (v) => { master = v; update(); }, (v) => prefs.set('bp.quality', v));
  const presets = h('div', { class: 'bp-presets' }, PRESETS.map((v) => h('button', { type: 'button', text: String(v), onclick: () => { master = v; range.value = v; prefs.set('bp.quality', v); update(); } })));
  const eachSwitch = h('button', { type: 'button', class: 'switch' + (st.each ? ' on' : ''), 'aria-pressed': String(st.each), 'aria-label': 'Set each part separately' });
  eachSwitch.addEventListener('click', () => {
    st.each = !st.each;
    if (st.each) st.qs = parts.map((_, i) => (st.qs[i] !== undefined ? st.qs[i] : master));
    partQuality.set(bp.id, st);
    eachSwitch.classList.toggle('on', st.each);
    eachSwitch.setAttribute('aria-pressed', String(st.each));
    masterBox.hidden = st.each;
    drawParts();
  });
  const masterBox = h('div', { class: 'bp-master', hidden: st.each },
    h('div', { class: 'row between' }, h('span', { class: 'muted', text: 'Material quality' }), qVal), range, presets);
  const quality = hasEffect ? h('div', { class: 'stack bp-quality' },
    masterBox,
    parts.length > 1 ? h('div', { class: 'setting bp-each' }, h('div', { class: 'grow' }, h('b', { text: 'Set each part separately' }), h('span', { text: 'When your materials differ in quality.' })), eachSwitch) : null,
  ) : h('p', { class: 'muted', text: 'Material quality makes no difference to this item.' });

  const recipe = h('div', { class: 'card stack' },
    h('h3', { style: { marginBottom: 0 } }, 'What it needs'),
    quality,
    partsBox,
    hasEffect ? h('div', { class: 'stack bp-result' }, h('div', { class: 'label', text: 'What you get at this quality' }), sumBox,
      h('p', { class: 'fine', text: 'Compared with the standard item. Quality runs from 0 to 1000; around 500 is neutral. Parts that change the same stat are multiplied together here.' + (anyOdd ? ' One value in the game data looked wrong (9 instead of 0.9) and was read as 0.9.' : '') })) : null);

  // ---- where to get it ----
  const sources = h('div', { class: 'card stack' }, h('h3', { style: { marginBottom: 0 } }, 'Where to get it'));
  const list = missionsFor(bp);
  if (bp.def) sources.append(h('p', { text: 'You know this blueprint from the start. Nothing to unlock.' }));
  if (!list.length && !bp.def) {
    sources.append(h('p', { class: 'muted', text: 'The game data lists no contract that awards this blueprint. It may come from somewhere the data does not cover, or not be handed out yet.' }));
  }
  if (list.length) {
    const rows = h('div', { class: 'list' });
    const draw = (all) => {
      clear(rows);
      for (const o of all ? list : list.slice(0, 5)) {
        const m = o.m;
        rows.append(h('button', { class: 'item bp-src', type: 'button', onclick: () => leave(() => env.openMission(m.i)) },
          h('div', { class: 'grow' },
            h('div', { class: 't', text: m.title }),
            h('div', { class: 's', text: [m.giver, m.kind, 'rank: ' + rankText(m)].filter(Boolean).join(' · ') }),
            m.where ? h('div', { class: 's', text: m.where }) : null),
          h('div', { class: 'bp-odds' }, h('span', { class: 'chip acc', text: oddsText(o) }), m.illegal ? h('span', { class: 'chip bad', text: 'Unlawful' }) : null),
          icon('next', 'dim')));
      }
      if (!all && list.length > 5) rows.append(h('button', { class: 'btn ghost wide', type: 'button', text: `Show all ${list.length} contracts`, onclick: () => draw(true) }));
    };
    draw(false);
    sources.append(rows, h('p', { class: 'fine', text: '“1 of 7” means the contract hands out one blueprint from a pool of seven. How the game picks inside a pool is not in the data.' }));
  }

  const el = h('div', { class: 'stack bp-detail' }, head, recipe, sources,
    h('p', { class: 'fine center', text: `Game data: ${db.meta.patch || 'unknown patch'}${db.meta.date ? ', ' + db.meta.date : ''}. Recipes can change with a patch.` }));
  drawActions();
  drawParts();
  loadMining().then((ok) => { if (ok) drawHints(); });
  return { el, refresh: drawActions };
}

// Shows a blueprint in a dialog (used in portrait and from the other tabs).
export function openBlueprint(bp, env) {
  let off = null, sheet = null;
  const view = blueprintView(bp, { ...env, close: () => sheet && sheet.close() }, { title: false });
  sheet = openSheet({ title: bp.n, body: view.el, wide: true, onClose: () => { if (off) off(); sheets.delete(sheet); } });
  sheets.add(sheet);
  off = onMine(view.refresh);
  return sheet;
}
export function trackSheet(sheet) { sheets.add(sheet); return sheet; }
export function untrackSheet(sheet) { sheets.delete(sheet); }
