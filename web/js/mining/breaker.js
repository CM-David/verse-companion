// Break: can these lasers crack this rock? An estimate from the game data,
// never a promise.
import { h, clear, fmt, prefs, openSheet, formSheet, pickSheet, confirmSheet, toast, uid } from '../core.js';
import { SHIPS, miningShipOf } from './data.js';
import { laserStats, suggest, canBreak, COMFORT } from './model.js';
import { numpad, typeKey, groupDigits, effectText, factorText, kg } from './ui.js';

const FIELDS = [
  { id: 'mass', label: 'Mass', unit: 'kg', max: 7, hint: 'from the scan panel' },
  { id: 'res', label: 'Resistance', unit: '%', max: 3, limit: 100 },
  { id: 'inst', label: 'Instability', unit: '', max: 5, hint: 'optional' },
];
const clone = (v) => JSON.parse(JSON.stringify(v));
// "a Sabir", "an OptiMax"
const an = (name) => (/^[aeiou]/i.test(name) ? 'an ' : 'a ') + name;

export function createBreak(env) {
  const { D } = env;
  const shipName = (sh) => (SHIPS.find((p) => p.id === sh.preset) || { name: 'Custom ship' }).name;
  const firstOfSize = (size) => (D.lasers.find((l) => l.size === size) || D.lasers[0] || {}).key;

  function stockShip(presetId) {
    const p = SHIPS.find((s) => s.id === presetId);
    if (!p) return { id: uid(), preset: 'custom', lasers: [{ key: firstOfSize(1), on: true, mods: [] }] };
    return { id: uid(), preset: p.id, lasers: p.lasers.map((l) => ({ key: D.laserByKey.has(l.stock) ? l.stock : firstOfSize(l.size), on: true, mods: [] })) };
  }
  function cleanSetup(s) {
    if (!s || !Array.isArray(s.ships) || !s.ships.length) return { ships: [stockShip('prospector')], gadget: null };
    const ships = s.ships.slice(0, 8).map((sh) => ({
      id: sh.id || uid(), preset: SHIPS.some((p) => p.id === sh.preset) ? sh.preset : 'custom',
      lasers: (sh.lasers || []).filter((l) => l && D.laserByKey.has(l.key)).slice(0, 6).map((l) => ({
        key: l.key, on: l.on !== false,
        mods: Array.from({ length: D.laserByKey.get(l.key).slots }, (_, i) => { const m = (l.mods || [])[i]; return m && D.moduleByKey.has(m.key) ? { key: m.key, on: m.on !== false } : null; }),
      })),
    }));
    return { ships, gadget: D.gadgetByKey.has(s.gadget) ? s.gadget : null };
  }

  let setup = cleanSetup(env.doc.get().setup);
  let rock = Object.assign({ mass: '', res: '', inst: '' }, prefs.get('mn.rock', {}));
  let active = 'mass', fresh = true;
  let dirty = false, seq = 0, saveTimer = 0;
  let flying = null;       // the mining ship the game says you are sitting in
  let readSeq = Number(prefs.get('mn.rockRead', 0)) || 0; // the last auto-read this tablet used
  let readAt = 0;          // when the rock on show was read from the game's picture
  let kept = '';           // that ship's id, once the player chose to keep other lasers

  function persist() {
    const my = ++seq;
    dirty = true;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      await env.doc.patch((d) => { d.setup = clone(setup); });
      if (my === seq) dirty = false;
    }, 500);
  }
  function changed() { drawSetup(); drawResult(); persist(); }

  // Everything the model needs, plus where each laser came from.
  function resolve() {
    const lasers = [];
    for (const sh of setup.ships) {
      sh.lasers.forEach((l, i) => {
        if (l.on === false) return;
        const laser = D.laserByKey.get(l.key);
        if (!laser) return;
        const fitted = Array.from({ length: laser.slots }, (_, si) => {
          const m = l.mods[si];
          const mod = m && D.moduleByKey.get(m.key);
          return mod ? { mod, on: mod.active ? m.on !== false : true } : null;
        });
        lasers.push({ laser, fitted, ship: sh, slotRef: l, number: i + 1 });
      });
    }
    return { lasers, gadget: setup.gadget ? D.gadgetByKey.get(setup.gadget) : null };
  }
  const totalLasers = () => setup.ships.reduce((a, s) => a + s.lasers.length, 0);
  const laserWords = (ref) => (totalLasers() > 1 ? `laser ${ref.number} on the ${shipName(ref.ship)}` : 'your laser');

  // ---- the rock -------------------------------------------------------------
  const fieldEls = {};
  const fieldsBox = h('div', { class: 'mn-fields' });
  const readNote = h('p', { class: 'fine acc-t', hidden: true, dataset: { role: 'auto-read' } });
  for (const f of FIELDS) {
    const val = h('b');
    const btn = h('button', { type: 'button', class: 'mn-field', dataset: { field: f.id }, onclick: () => { active = f.id; fresh = true; drawFields(); } },
      h('span', { class: 'label', text: f.label }), h('div', { class: 'mn-field-v' }, val, f.unit ? h('small', { text: f.unit }) : null),
      f.hint ? h('span', { class: 'fine', text: f.hint }) : null);
    fieldEls[f.id] = { btn, val };
    fieldsBox.append(btn);
  }
  function drawFields() {
    for (const f of FIELDS) {
      const e = fieldEls[f.id];
      e.btn.classList.toggle('on', active === f.id);
      e.val.textContent = rock[f.id] ? groupDigits(rock[f.id]) : '–';
      e.val.className = rock[f.id] ? '' : 'dim';
    }
    readNote.hidden = !readAt;
    if (readAt) readNote.textContent = 'Read from the game’s screen at ' + fmt.clock(readAt) + '. Check it against your scan panel.';
  }
  function onKey(k) {
    const f = FIELDS.find((x) => x.id === active);
    const prev = rock[active] || '';
    let t = typeKey(fresh && /^\d$/.test(k) ? '' : prev, k, { max: f.max });
    fresh = false;
    if (f.limit && Number(t) > f.limit) t = prev;
    rock[active] = t;
    readAt = 0;
    prefs.set('mn.rock', rock);
    drawFields();
    drawResult();
  }
  const pad = numpad(onKey);
  const rockCard = h('div', { class: 'card mn-entry' },
    h('div', { class: 'stack' }, h('h3', { style: { marginBottom: 0 }, text: 'The rock' }), fieldsBox, readNote,
      h('div', { class: 'row wrap' },
        h('button', { class: 'btn mn-sm ghost', type: 'button', text: 'Next field', onclick: () => { const i = FIELDS.findIndex((x) => x.id === active); active = FIELDS[(i + 1) % FIELDS.length].id; fresh = true; drawFields(); } }),
        h('button', { class: 'btn mn-sm ghost', type: 'button', text: 'New rock', onclick: () => { rock = { mass: '', res: '', inst: '' }; active = 'mass'; fresh = true; readAt = 0; prefs.set('mn.rock', rock); drawFields(); drawResult(); } }))),
    pad);

  // ---- the verdict ----------------------------------------------------------
  const resultCard = h('div', { class: 'card stack' });
  const WORDS = {
    'no-rock': ['Type the rock’s mass', ''], 'no-laser': ['No laser switched on', 'warn'], impossible: ['Cannot be cracked like this', 'bad'],
    easy: ['Comfortable', 'ok'], tight: ['Possible, near the limit', 'warn'], short: ['Not enough power', 'bad'],
  };
  function describe(s, model) {
    const ref = s.laserIndex !== undefined ? model.lasers[s.laserIndex] : null;
    const after = s.verdict === 'impossible' ? 'still cannot be cracked' : s.ok ? `needs ${fmt.int(s.pct * 100)}% of your power` : `is still short: needs ${fmt.int(s.pct * 100)}%`;
    if (s.kind === 'activate') return { title: 'Fire your active modules', sub: 'Then it ' + after, apply: () => { for (const sh of setup.ships) for (const l of sh.lasers) for (const m of l.mods) if (m) m.on = true; } };
    if (s.kind === 'gadget') return { title: `Put ${an(s.gadget.name)} gadget on the rock`, sub: `${effectText(s.gadget, 'gadget')}. Then it ${after}`, apply: () => { setup.gadget = s.gadget.key; } };
    if (s.kind === 'module') return { title: `Add ${an(s.mod.name)} module to ${laserWords(ref)}`, sub: `${effectText(s.mod, 'module')}. Then it ${after}`, apply: () => { ref.slotRef.mods[s.slot] = { key: s.mod.key, on: true }; } };
    if (s.kind === 'head') return { title: `Swap ${laserWords(ref)} for ${an(s.laser.name)}`, sub: `${fmt.int(s.laser.pmax)} power${s.laser.mods.res ? ', resistance ' + factorText(1 + s.laser.mods.res / 100) : ''}. Then it ${after}`,
      apply: () => { ref.slotRef.key = s.laser.key; ref.slotRef.mods = ref.slotRef.mods.filter(Boolean).slice(0, s.laser.slots); } };
    return { title: `Bring ${s.count} more laser${s.count > 1 ? 's' : ''} like your ${s.like.name}`, sub: `With ${s.count} more it ${after}.`,
      apply: s.count <= 6 && setup.ships.length < 8 ? () => { setup.ships.push({ id: uid(), preset: 'custom', lasers: Array.from({ length: s.count }, () => ({ key: s.like.key, on: true, mods: [] })) }); } : null };
  }
  function drawResult() {
    const model = resolve();
    const rk = { mass: Number(rock.mass) || 0, res: Number(rock.res) || 0, inst: Number(rock.inst) || 0 };
    const sg = suggest(rk, model, D);
    const r = sg.base;
    const [word, level] = WORDS[r.verdict];
    clear(resultCard);
    resultCard.dataset.verdict = r.verdict;
    const head = h('div', { class: 'mn-verdict ' + level }, h('div', { class: 'label', text: 'Can I crack it?' }), h('div', { class: 'mn-verdict-word', text: word }));
    resultCard.append(head);
    const pctText = isFinite(r.pct) ? fmt.int(r.pct * 100) + '%' : '–';
    let line = '';
    if (r.verdict === 'no-rock') line = `Your lasers can crack up to ${kg(r.maxMass)} at ${fmt.num(rk.res, 0)}% resistance. Type the mass and resistance from the scan to check a rock.`;
    else if (r.verdict === 'no-laser') line = 'Switch a laser on, or add one, to see what it can crack.';
    else if (r.verdict === 'impossible') line = 'With this gear the rock’s resistance ends up at 100%, so no amount of power cracks it. Lower the resistance first.';
    else if (r.verdict === 'easy') line = `You need about ${pctText} of your full laser power, which leaves room to hold the charge steady.`;
    else if (r.verdict === 'tight') line = `You need about ${pctText} of your full power. It should crack, but slowly and with little room for error.`;
    else line = `It needs ${fmt.int(r.needed)} power and you have ${fmt.int(r.power)}. You are ${fmt.int(r.needed - r.power)} short.`;
    resultCard.append(h('p', { text: line }));
    if (r.verdict !== 'no-laser' && r.verdict !== 'no-rock') {
      const fill = h('i');
      fill.style.width = (Math.min(1, isFinite(r.pct) ? r.pct : 1) * 100).toFixed(1) + '%';
      resultCard.append(h('div', { class: 'mn-need' },
        h('div', { class: 'bar thick ' + level }, fill),
        h('div', { class: 'row between fine' }, h('span', { text: 'Power needed' }), h('span', { text: `comfortable up to ${Math.round(COMFORT * 100)}% · limit 100%` }))));
    }
    const dl = h('dl', { class: 'kv' });
    const row = (k, v, cls) => dl.append(h('dt', { text: k }), h('dd', { class: cls || '', text: v }));
    if (r.verdict !== 'no-laser') {
      if (r.mass > 0) row('Power needed', isFinite(r.needed) ? `${fmt.int(r.needed)}  (${pctText} of yours)` : 'more than any laser has');
      row('Your combined power', `${fmt.int(r.power)}  (${model.lasers.length} laser${model.lasers.length === 1 ? '' : 's'})`);
      row('Resistance with your gear', r.baseRes <= 0 ? '0%' : Math.abs(r.resFactor - 1) < 0.0005 ? `${fmt.num(r.effRes * 100, 0)}%  (unchanged)` : `${fmt.num(r.baseRes * 100, 0)}% → ${fmt.num(r.effRes * 100, 1)}%`);
      row('Biggest rock at this resistance', kg(r.maxMass));
      if (r.inst !== null) row('Instability with your gear', Math.abs(r.instFactor - 1) < 0.0005 ? `${fmt.int(rk.inst)}  (unchanged)` : `${fmt.int(rk.inst)} → ${fmt.int(r.inst)}`);
    }
    resultCard.append(dl);
    if (canBreak(r) && r.needed < r.minPower) {
      resultCard.append(h('div', { class: 'note', text: `Even your lowest laser setting (${fmt.int(r.minPower)}) is more than this rock needs. Ease in gently, or use fewer lasers, so it does not overcharge.` }));
    }
    // What would help.
    const want = r.verdict === 'short' || r.verdict === 'impossible' || r.verdict === 'tight';
    if (want && sg.list.length) {
      const limits = { activate: 1, gadget: 3, module: 3, head: 2, more: 1 };
      const seen = {};
      const list = h('div', { class: 'list' });
      for (const s of sg.list) {
        seen[s.kind] = (seen[s.kind] || 0) + 1;
        if (seen[s.kind] > limits[s.kind]) continue;
        const d = describe(s, model);
        const kids = [h('div', { class: 'grow' }, h('div', { class: 't', text: d.title }), h('div', { class: 's', text: d.sub })),
          d.apply ? h('span', { class: 'chip ' + (s.ok ? 'ok' : ''), text: 'Try it' }) : null];
        list.append(d.apply ? h('button', { class: 'item mn-tip', type: 'button', dataset: { kind: s.kind, ok: s.ok ? '1' : '0' }, onclick: () => { d.apply(); changed(); toast('Changed your loadout', 'ok'); } }, kids)
          : h('div', { class: 'item mn-tip', dataset: { kind: s.kind } }, kids));
      }
      resultCard.append(h('div', { class: 'label', text: r.verdict === 'tight' ? 'To make it easier' : 'What would help' }), list);
    } else if (want && r.verdict !== 'tight') {
      resultCard.append(h('div', { class: 'note warn', text: 'Nothing in the game data gets this rock open with the lasers you have. It needs more or bigger lasers.' }));
    }
    resultCard.append(h('div', { class: 'row between wrap' },
      h('span', { class: 'fine', text: 'An estimate from game data. Patches change mining often.' }),
      h('button', { class: 'btn mn-sm ghost', type: 'button', text: 'How this is worked out', onclick: explain })));
  }

  function explain() {
    const p = (t) => h('p', { text: t });
    openSheet({
      title: 'How the break estimate is worked out', wide: true,
      body: [
        p('A rock soaks up laser power in proportion to its mass: about 0.2 power for every kilogram. Resistance takes a share of your power away before it does any work.'),
        h('div', { class: 'note', text: 'Power needed = mass × 0.2 ÷ (1 − resistance)' }),
        p('Your power is the full power of every laser on the rock, added together. A module multiplies its own laser when the game describes it as changing “Mining Laser Power”. Modules that only change “Extraction Laser Power” are left out, because that only speeds up collecting the pieces.'),
        p('Resistance changes from laser heads, modules and the gadget multiply together. A −30% laser head with a −50% gadget leaves 0.7 × 0.5 = 35% of the rock’s resistance. The gadget counts once, however many lasers are on the rock.'),
        p(`“Comfortable” means you need ${Math.round(COMFORT * 100)}% of your full power or less. Between that and 100% it should still crack, with less room for error.`),
        p('Not covered: how fast the rock charges, how narrow the green zone is, and overcharge damage. Ground vehicles and the hand tool are left out because the game data lists their lasers on a different scale, so the sums would not mean anything.'),
        h('p', { class: 'fine', text: `Numbers: community-extracted game data ${D.meta.patch || ''} (every rock lists a decay of 0.2 per unit of mass) and the break formula the mining community uses. Treat the answer as a good guess and trust your scanner over this screen.` }),
      ],
      actions: [{ label: 'Close', kind: 'primary' }],
    });
  }

  // ---- the lasers -------------------------------------------------------------
  const setupBox = h('div', { class: 'stack' });

  async function pickLaser(size, currentKey) {
    const items = D.lasers.filter((l) => !size || l.size === size).sort((x, y) => x.size - y.size || x.name.localeCompare(y.name)).map((l) => ({
      id: l.key, title: l.name, group: 'Size ' + l.size,
      sub: `${fmt.int(l.pmax)} power · ${l.slots} module slot${l.slots === 1 ? '' : 's'}${effectText(l, 'laser') ? ' · ' + effectText(l, 'laser') : ''}`,
      tag: l.key === currentKey ? 'Fitted' : '', tagKind: 'acc',
    }));
    return pickSheet({ title: 'Choose a laser head', items, placeholder: 'Search lasers' });
  }
  async function pickModule(currentKey) {
    const items = [{ id: '', title: 'Empty slot', sub: 'Take the module out', group: '' }].concat(D.modules.slice().sort((x, y) => Number(!!x.active) - Number(!!y.active) || x.name.localeCompare(y.name)).map((m) => ({
      id: m.key, title: m.name, group: m.active ? 'Active modules (fired by hand, limited uses)' : 'Passive modules (always on)',
      sub: effectText(m, 'module'), tag: m.key === currentKey ? 'Fitted' : '', tagKind: 'acc',
    })));
    return pickSheet({ title: 'Choose a module', items, placeholder: 'Search modules' });
  }
  async function pickGadget() {
    const items = [{ id: '', title: 'No gadget', sub: 'Nothing attached to the rock' }].concat(D.gadgets.map((g) => ({
      id: g.key, title: g.name, sub: effectText(g, 'gadget'), tag: g.key === setup.gadget ? 'In use' : '', tagKind: 'acc',
    })));
    return pickSheet({ title: 'Gadget on the rock', items, placeholder: 'Search gadgets' });
  }
  async function pickShip(title) {
    const items = SHIPS.map((s) => ({ id: s.id, title: `${s.maker} ${s.name}`, sub: `${s.lasers.length} laser${s.lasers.length > 1 ? 's' : ''}, size ${s.lasers[0].size} · comes with ${s.lasers.map((l) => (D.laserByKey.get(l.stock) || {}).name || '?').filter((v, i, a) => a.indexOf(v) === i).join(', ')}` }))
      .concat([{ id: 'custom', title: 'Custom', sub: 'Any number of lasers of any size' }]);
    return pickSheet({ title, items, placeholder: 'Search ships' });
  }

  function laserRow(sh, l, i) {
    const laser = D.laserByKey.get(l.key);
    const preset = SHIPS.find((p) => p.id === sh.preset);
    const size = preset ? preset.lasers[i] && preset.lasers[i].size : 0;
    const fitted = Array.from({ length: laser.slots }, (_, si) => { const m = l.mods[si]; const mod = m && D.moduleByKey.get(m.key); return mod ? { mod, on: mod.active ? m.on !== false : true } : null; });
    const st = laserStats(laser, fitted);
    const off = l.on === false;
    const slots = h('div', { class: 'mn-slots' });
    for (let si = 0; si < laser.slots; si++) {
      const m = l.mods[si];
      const mod = m && D.moduleByKey.get(m.key);
      slots.append(h('button', { type: 'button', class: 'mn-slot' + (mod ? ' full' : ''), dataset: { slot: String(si) }, onclick: async () => {
        const pick = await pickModule(mod ? mod.key : '');
        if (!pick) return;
        l.mods[si] = pick.id ? { key: pick.id, on: true } : null;
        changed();
      } }, h('span', { class: 'fine', text: 'Module ' + (si + 1) }), h('b', { class: 'ell', text: mod ? mod.name : '+ Add' })));
      if (mod && mod.active) {
        const firing = m.on !== false;
        slots.append(h('button', { type: 'button', class: 'chip mn-fire ' + (firing ? 'warn' : 'off'), text: firing ? 'Firing' : 'Not fired', title: 'Count this active module or not', onclick: () => { m.on = !firing; changed(); } }));
      }
    }
    if (!laser.slots) slots.append(h('span', { class: 'fine', text: 'This laser head takes no modules.' }));
    const chips = h('div', { class: 'chips' },
      h('span', { class: 'chip info', text: `Power ${fmt.int(st.pmax)}` }),
      Math.abs(st.res - 1) > 0.0005 ? h('span', { class: 'chip ' + (st.res < 1 ? 'ok' : 'warn'), text: 'Resistance ' + factorText(st.res) }) : null,
      Math.abs(st.inst - 1) > 0.0005 ? h('span', { class: 'chip', text: 'Instability ' + factorText(st.inst) }) : null,
      Math.abs(st.win - 1) > 0.0005 ? h('span', { class: 'chip', text: 'Charge window ' + factorText(st.win) }) : null,
      Math.abs(st.rate - 1) > 0.0005 ? h('span', { class: 'chip', text: 'Charge rate ' + factorText(st.rate) }) : null);
    const multi = totalLasers() > 1;
    return h('div', { class: 'mn-laser' + (off ? ' off' : ''), dataset: { laser: String(i) } },
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'mn-head grow', onclick: async () => {
          const pick = await pickLaser(size, l.key);
          if (!pick) return;
          l.key = pick.id;
          l.mods = l.mods.filter(Boolean).slice(0, D.laserByKey.get(pick.id).slots);
          changed();
        } }, h('span', { class: 'fine', text: `Laser ${i + 1} · size ${laser.size}` }), h('b', { class: 'ell', text: laser.name })),
        multi || off ? h('button', { type: 'button', class: 'switch mn-hit' + (off ? '' : ' on'), 'aria-label': 'Laser in use', 'aria-pressed': String(!off), onclick: () => { l.on = off; changed(); } }) : null,
        sh.preset === 'custom' && sh.lasers.length > 1 ? h('button', { type: 'button', class: 'icon-btn mn-x', 'aria-label': 'Remove laser', text: '✕', onclick: () => { sh.lasers.splice(i, 1); changed(); } }) : null),
      slots, chips);
  }

  // ---- the ship you are in ----------------------------------------------------
  // The game says which ship you are flying, not which lasers are on it. So a
  // loadout nobody touched follows the ship by itself; anything you set up is
  // only changed when you tap.
  function isStock() {
    if (setup.gadget || setup.ships.length !== 1) return false;
    const sh = setup.ships[0];
    const p = SHIPS.find((x) => x.id === sh.preset);
    if (!p || sh.lasers.length !== p.lasers.length) return false;
    return sh.lasers.every((l, i) => l.on !== false && !(l.mods || []).some(Boolean) && (l.key === p.lasers[i].stock || !D.laserByKey.has(p.lasers[i].stock)));
  }
  function useStock(p) {
    const fresh2 = stockShip(p.id);
    setup.ships[0].preset = fresh2.preset; setup.ships[0].lasers = fresh2.lasers;
  }
  function flyingCard() {
    if (!flying || kept === flying.id || setup.ships[0].preset === flying.id) return null;
    const full = flying.maker + ' ' + flying.name;
    const mine = (env.doc.get().loadouts || []).filter((lo) => lo && lo.setup && Array.isArray(lo.setup.ships) && lo.setup.ships[0] && lo.setup.ships[0].preset === flying.id).slice(-3);
    return h('div', { class: 'card stack', dataset: { role: 'flying' } },
      h('div', { class: 'note', text: `You are flying ${an(full)}, and these lasers are set up for ${an(shipName(setup.ships[0]))}.` }),
      h('div', { class: 'row wrap' },
        mine.map((lo) => h('button', { class: 'btn mn-sm primary', type: 'button', text: `Use “${lo.name}”`, onclick: () => { setup = cleanSetup(clone(lo.setup)); for (const sh of setup.ships) sh.id = uid(); changed(); toast(`Loaded “${lo.name}”`, 'ok'); } })),
        h('button', { class: 'btn mn-sm' + (mine.length ? '' : ' primary'), type: 'button', dataset: { role: 'use-stock' }, text: `Use the ${flying.name}’s own lasers`, onclick: () => { useStock(flying); changed(); } }),
        h('button', { class: 'btn mn-sm ghost', type: 'button', text: 'Keep these', onclick: () => { kept = flying.id; drawSetup(); } })));
  }

  function drawSetup() {
    clear(setupBox);
    const fly = flyingCard();
    if (fly) setupBox.append(fly);
    const gadget = setup.gadget ? D.gadgetByKey.get(setup.gadget) : null;
    setup.ships.forEach((sh, si) => {
      const card = h('div', { class: 'card stack mn-ship', dataset: { ship: String(si) } },
        h('h3', { style: { marginBottom: 0 } }, si === 0 ? 'Your lasers' : 'Helper ' + si,
          h('span', { class: 'right row' },
            h('button', { class: 'btn mn-sm', type: 'button', text: shipName(sh) + ' ▾', onclick: async () => {
              const pick = await pickShip('Which ship?');
              if (!pick) return;
              const fresh2 = stockShip(pick.id);
              sh.preset = fresh2.preset; sh.lasers = fresh2.lasers;
              changed();
            } }),
            setup.ships.length > 1 ? h('button', { class: 'btn mn-sm ghost', type: 'button', text: 'Remove', onclick: () => { setup.ships.splice(si, 1); changed(); } }) : null)));
      if (si === 0 && flying && sh.preset === flying.id) card.append(h('p', { class: 'fine', dataset: { role: 'flying-match' }, text: 'This is the ship you are flying. Check the laser and modules match what is fitted.' }));
      sh.lasers.forEach((l, i) => card.append(laserRow(sh, l, i)));
      if (sh.preset === 'custom' && sh.lasers.length < 6) {
        card.append(h('div', null, h('button', { class: 'btn mn-sm ghost', type: 'button', text: '+ Add a laser', onclick: async () => {
          const pick = await pickLaser(0, '');
          if (!pick) return;
          sh.lasers.push({ key: pick.id, on: true, mods: [] });
          changed();
        } })));
      }
      setupBox.append(card);
    });
    setupBox.append(h('div', { class: 'card stack' },
      h('h3', { style: { marginBottom: 0 }, text: 'On the rock and around it' }),
      h('button', { type: 'button', class: 'mn-head', dataset: { role: 'gadget' }, onclick: async () => {
        const pick = await pickGadget();
        if (!pick) return;
        setup.gadget = pick.id || null;
        changed();
      } }, h('span', { class: 'fine', text: 'Gadget on the rock' }), h('b', { text: gadget ? gadget.name : 'None' }),
      gadget ? h('span', { class: 'fine', text: effectText(gadget, 'gadget') }) : null),
      h('div', { class: 'row wrap' },
        setup.ships.length < 8 ? h('button', { class: 'btn mn-sm', type: 'button', text: '+ Add a helper ship', onclick: async () => {
          const pick = await pickShip('Who is helping?');
          if (!pick) return;
          setup.ships.push(stockShip(pick.id));
          changed();
        } }) : null,
        h('button', { class: 'btn mn-sm ghost', type: 'button', text: 'Saved loadouts', onclick: loadouts }))));
  }

  function summary(s) {
    return s.ships.map((sh) => `${shipName(sh)}: ` + sh.lasers.map((l) => {
      const laser = D.laserByKey.get(l.key);
      const mods = (l.mods || []).filter(Boolean).map((m) => (D.moduleByKey.get(m.key) || {}).name).filter(Boolean);
      return (laser ? laser.name : '?') + (mods.length ? ' + ' + mods.join(', ') : '');
    }).join(' / ')).join('  ·  ') + (s.gadget && D.gadgetByKey.get(s.gadget) ? `  ·  ${D.gadgetByKey.get(s.gadget).name} gadget` : '');
  }

  function loadouts() {
    const list = h('div', { class: 'list' });
    let sheet = null;
    const draw = () => {
      clear(list);
      const all = env.doc.get().loadouts || [];
      if (!all.length) list.append(h('div', { class: 'empty' }, h('b', { text: 'No saved loadouts yet' }), 'Set up your lasers, then save them here. Saved loadouts show on every paired tablet.'));
      for (const lo of all) {
        list.append(h('div', { class: 'item', dataset: { loadout: lo.name } },
          h('div', { class: 'grow' }, h('div', { class: 't', text: lo.name }), h('div', { class: 's', text: summary(cleanSetup(lo.setup)) })),
          h('button', { class: 'btn mn-sm primary', type: 'button', text: 'Use', onclick: () => { setup = cleanSetup(clone(lo.setup)); for (const sh of setup.ships) sh.id = uid(); changed(); sheet.close(); toast(`Loaded “${lo.name}”`, 'ok'); } }),
          h('button', { class: 'btn mn-sm danger', type: 'button', text: 'Delete', onclick: async () => {
            if (!(await confirmSheet('Delete loadout', `Delete “${lo.name}”?`, 'Delete', true))) return;
            await env.doc.patch((d) => { d.loadouts = (d.loadouts || []).filter((x) => x.id !== lo.id); });
            draw();
          } })));
      }
    };
    sheet = openSheet({
      title: 'Saved loadouts', wide: true, body: [h('p', { class: 'muted', text: 'Now: ' + summary(setup) }), list],
      actions: [
        { label: 'Close', kind: 'ghost' },
        { label: 'Save current as…', kind: 'primary', keepOpen: true, onClick: async () => {
          const v = await formSheet({ title: 'Save this loadout', fields: [{ key: 'name', label: 'Name', value: setup.ships.map(shipName).join(' + '), required: true, max: 40 }] });
          if (!v) return;
          await env.doc.patch((d) => { d.loadouts = (d.loadouts || []).filter((x) => x.name !== v.name).concat([{ id: uid(), name: v.name, setup: clone(setup) }]).slice(-30); });
          toast('Loadout saved', 'ok');
          draw();
        } },
      ],
    });
    draw();
  }

  const el = h('div', { class: 'mn-split' }, h('div', { class: 'stack' }, rockCard, resultCard), setupBox);
  drawFields(); drawSetup(); drawResult();

  return {
    el,
    // An auto-read scan (Settings > Helper) fills the rock in, once.
    onStatus(s) {
      const r = s && s.scan;
      if (!r || !r.at || r.at === readSeq) return;
      readSeq = r.at;
      prefs.set('mn.rockRead', readSeq);
      if (!(r.mass > 0)) return;
      const whole = (v, max) => (v === undefined || v === null ? '' : String(Math.min(max, Math.round(v))));
      rock = { mass: whole(r.mass, 9999999), res: whole(r.res, 100), inst: whole(r.inst, 99999) };
      readAt = Date.now();
      active = 'mass'; fresh = true;
      prefs.set('mn.rock', rock);
      drawFields();
      drawResult();
    },
    // The live vehicle name only picks which ship's lasers are shown.
    onFrame(f) {
      const ship = miningShipOf(f);
      if ((ship && ship.id) === (flying && flying.id)) return;
      flying = ship;
      if (ship && setup.ships[0].preset !== ship.id && isStock()) {
        useStock(ship);
        changed();
        toast(`Lasers set for the ${ship.name} you are flying`, 'ok');
      } else drawSetup();
    },
    onDoc(doc) {
      if (dirty) return;
      const next = cleanSetup(doc.setup);
      const strip = (s) => JSON.stringify({ g: s.gadget, s: s.ships.map((x) => [x.preset, x.lasers]) });
      if (doc.setup && strip(next) !== strip(setup)) { setup = next; drawSetup(); drawResult(); }
    },
    key(e) {
      if (/^\d$/.test(e.key)) onKey(e.key);
      else if (e.key === 'Backspace') onKey('back');
      else if (e.key === 'Tab' || e.key === 'Enter') { const i = FIELDS.findIndex((x) => x.id === active); active = FIELDS[(i + 1) % FIELDS.length].id; fresh = true; drawFields(); }
      else return false;
      return true;
    },
  };
}
