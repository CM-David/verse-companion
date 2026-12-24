// Button pads: the tabbed grid of big buttons on the Flight, Ground, On Foot and
// Mining screens, plus the editor for arranging them.
import { h, clear, api, saved, toast, openSheet, formSheet, pickSheet, confirmSheet, uid, state, prefs, setClass, setText, en } from './core.js';
import { loadCatalogue, catalogue, defaultPads, labelFor, groupFor, mirror } from './actions.js';

let doc = null;
const panels = new Set();
const COLORS = ['', 'teal', 'blue', 'green', 'amber', 'red', 'violet'];
const HOLDS = [[0, 'Tap'], [500, 'Hold ½ s'], [1000, 'Hold 1 s'], [2000, 'Hold 2 s'], [3000, 'Hold 3 s'], [5000, 'Hold 5 s'], [10000, 'Hold 10 s']];
const AUTO_MODES = ['COMBAT', 'MINING', 'SALVAGE', 'SCANNING', 'QUANTUM_NAVIGATION', 'REFUEL', 'TURRET', 'MISSILE'];

export async function initPads() {
  await loadCatalogue();
  saved.watch('pads', null, (v) => {
    doc = v && v.v === 1 && Array.isArray(v.flight) && Array.isArray(v.foot) ? v : defaultPads(catalogue());
    // Pads saved before the Mining screen had its own get the standard ones.
    if (!Array.isArray(doc.mining) || !doc.mining.length) doc.mining = defaultPads(catalogue()).mining.map((p) => ({ ...p, id: 'm' + p.id, buttons: p.buttons.map((b) => ({ ...b, id: 'm' + b.id })) }));
    if (!Array.isArray(doc.ground) || !doc.ground.length) doc.ground = defaultPads(catalogue()).ground.map((p) => ({ ...p, id: 'g' + p.id, buttons: p.buttons.map((b) => ({ ...b, id: 'g' + b.id })) }));
    // Pads saved before the hand-weapon buttons existed get them once. The
    // mark is saved with the next edit, so deleting the pad sticks.
    if (!doc.added || !doc.added.weapons) {
      const w = defaultPads(catalogue()).foot.find((p) => p.name === 'Weapons');
      if (w && !doc.foot.some((x) => x.name === 'Weapons')) doc.foot.push({ ...w, id: uid(), buttons: w.buttons.map((b) => ({ ...b, id: uid() })) });
      doc.added = { ...doc.added, weapons: true };
    }
    // The tractor pads this app added for a while are taken out again.
    if (doc.added && doc.added.tractor === true) {
      const keyOnly = (p) => p.buttons.every((b) => b.type === 'key');
      doc.foot = doc.foot.filter((p) => !(p.name === 'Tractor' && keyOnly(p)));
      doc.ground = doc.ground.filter((p) => !(p.name === 'Tractor' && p.buttons.every((b) => /^tractor_beam_vehicle_/.test(b.action || ''))));
      // It also put two tractor buttons right after the first Salvage button.
      const salvage = doc.flight.find((p) => p.name === 'Salvage');
      const isT = (b) => !!b && /^tractor_beam_vehicle_/.test(b.action || '');
      if (salvage && isT(salvage.buttons[1]) && isT(salvage.buttons[2])) salvage.buttons.splice(1, 2);
      doc.added = { ...doc.added, tractor: 'removed' };
    }
    panels.forEach((p) => p.redraw());
  });
}
function save() { return saved.set('pads', doc).catch((e) => toast(e.message, 'bad')); }

function buttonLabel(b) {
  if (b.label) return b.label;
  if (b.type === 'key') return (b.keys || []).join(' + ') || 'Key';
  return labelFor(b.action);
}

async function send(b, el, confirm) {
  const now = Date.now();
  if (el._last && now - el._last < 230) return;
  el._last = now;
  try {
    if (b.type === 'key') await api('/api/key', { body: { keys: b.keys, holdMs: b.holdMs || 0 } });
    else await api('/api/action', { body: { name: b.action, holdMs: b.holdMs || 0, confirm: !!confirm } });
    el.classList.remove('sent', 'failed');
    void el.offsetWidth;
    el.classList.add('sent');
  } catch (e) {
    el.classList.remove('sent', 'failed');
    void el.offsetWidth;
    el.classList.add('failed');
    toast(e.message, 'bad');
  }
}

export function createPadPanel(ctx) {
  let current = prefs.get('pad.' + ctx, '');
  let editing = false;
  let live = [];       // [{ el, small, name }]
  let lastMode = '';
  let autoPicked = false;
  const tabs = h('div', { class: 'tabs grow' });
  const editBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Edit buttons', text: '✎', onclick: () => { editing = !editing; redraw(); } });
  const grid = h('div', { class: 'pad' });
  const tools = h('div', { class: 'row wrap', hidden: true });
  const el = h('div', { class: 'card stack' }, h('div', { class: 'row' }, tabs, editBtn), grid, tools);

  const pads = () => (doc ? doc[ctx] : []);
  const pad = () => pads().find((p) => p.id === current) || pads()[0];

  function redraw() {
    if (!doc) return;
    const cat = catalogue();
    const cur = pad();
    if (cur) current = cur.id;
    clear(tabs);
    for (const p of pads()) {
      tabs.append(h('button', { type: 'button', class: p.id === current ? 'on' : '', text: p.name, onclick: () => {
        if (editing && p.id === current) return editPad(p);
        current = p.id; autoPicked = false; prefs.set('pad.' + ctx, current); redraw();
      } }));
    }
    if (editing) tabs.append(h('button', { type: 'button', text: '+ Pad', onclick: addPad }));
    setClass(editBtn, 'on', editing);
    editBtn.textContent = editing ? '✓' : '✎';
    clear(grid);
    live = [];
    if (cur) {
      for (const b of cur.buttons) {
        const small = h('small');
        const fill = h('i', { class: 'fill' });
        const danger = b.type !== 'key' && cat.dangerous.has(b.action);
        const btn = h('button', { type: 'button', class: 'pad-btn' + (b.color ? ' c-' + b.color : '') + (danger ? ' danger' : '') + (editing ? ' editing' : '') },
          h('span', { text: buttonLabel(b) }), small, fill);
        if (b.type !== 'key' && cat.fromGame && !cat.byName.has(b.action)) btn.classList.add('na');
        if (b.holdMs) small.textContent = 'HOLD ' + (b.holdMs / 1000) + ' S';
        if (danger && !editing) small.textContent = 'HOLD TO CONFIRM';
        if (editing) btn.addEventListener('click', () => editButton(cur, b));
        else if (danger) holdToConfirm(btn, fill, () => send(b, btn, true));
        else btn.addEventListener('click', () => send(b, btn, false));
        grid.append(btn);
        if (b.type !== 'key') live.push({ el: btn, small, name: b.action, base: small.textContent });
      }
      if (editing) grid.append(h('button', { type: 'button', class: 'pad-btn add', text: '+ Add button', onclick: () => addButton(cur) }));
      if (!cur.buttons.length && !editing) grid.append(h('div', { class: 'empty', text: 'No buttons here yet. Tap ✎ to add some.' }));
    }
    tools.hidden = !editing;
    clear(tools);
    if (editing) {
      tools.append(
        h('span', { class: 'fine grow', text: 'Tap a button to change it. Tap the open pad’s tab to rename or delete it.' }),
        h('button', { class: 'btn small ghost', type: 'button', text: 'Reset all pads', onclick: resetAll }),
        h('button', { class: 'btn small primary', type: 'button', text: 'Done', onclick: () => { editing = false; redraw(); } }));
    }
    paint(state.frame);
  }

  function holdToConfirm(btn, fill, fire) {
    let timer = 0, started = 0, raf = 0;
    const stop = (cancelled) => {
      clearTimeout(timer); cancelAnimationFrame(raf);
      fill.style.width = '0';
      btn.classList.remove('down');
      if (cancelled && started && Date.now() - started < 1150) toast('Keep holding to confirm.');
      started = 0;
    };
    const tick = () => { fill.style.width = Math.min(100, (Date.now() - started) / 12) + '%'; raf = requestAnimationFrame(tick); };
    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      started = Date.now();
      btn.classList.add('down');
      tick();
      timer = setTimeout(() => { started = 0; stop(false); fire(); }, 1200);
    });
    for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) btn.addEventListener(ev, () => { if (started) stop(true); });
    btn.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  function paint(frame) {
    for (const b of live) {
      const m = mirror(b.name, frame);
      setClass(b.el, 'on', !!(m && m.on));
      setClass(b.el, 'isoff', !!(m && !m.on));
      if (!b.base) setText(b.small, m ? m.word : '');
    }
  }

  function onFrame(frame) {
    paint(frame);
    if ((ctx !== 'flight' && ctx !== 'mining' && ctx !== 'ground') || editing || !doc || !prefs.get('autoPad', true)) return;
    const mode = en(frame && frame.actor && frame.actor.state && frame.actor.state.operatorMode, 'ACTOR_OPERATOR_MODE_');
    if (mode === lastMode) return;
    lastMode = mode;
    const match = pads().find((p) => (p.auto || []).includes(mode));
    if (match && match.id !== current) { current = match.id; autoPicked = true; redraw(); }
    else if (!match && autoPicked && pads()[0]) { current = pads()[0].id; autoPicked = false; redraw(); }
  }

  // ---- editing --------------------------------------------------------------
  async function chooseAction() {
    const cat = await loadCatalogue(true).catch(() => catalogue());
    const items = cat.list.map((a) => ({
      id: a.name, title: labelFor(a.name), sub: a.name + (a.holdable ? ' · can be held' : ''), group: groupFor(a.category),
      tag: cat.dangerous.has(a.name) ? 'confirm' : '', tagKind: 'bad',
    })).sort((x, y) => x.group.localeCompare(y.group) || x.title.localeCompare(y.title));
    if (state.info && state.info.keysSupported) items.unshift({ id: '__key', title: 'Keyboard key…', sub: 'Press a key on the PC (needs “Key buttons” switched on in Settings)', group: 'Other' });
    return pickSheet({ title: 'Choose what the button does', items, placeholder: 'Search actions' });
  }
  async function askKeys(b) {
    const v = await formSheet({ title: 'Keyboard key', okLabel: 'OK', note: 'One key or one combination, pressed once per tap. Examples: N   ·   LALT+N   ·   F7   ·   RCTRL+L',
      fields: [{ key: 'keys', label: 'Keys', value: (b.keys || []).join('+'), caps: 'characters', required: true }, { key: 'label', label: 'Button label', value: b.label || '' }] });
    if (!v) return false;
    b.type = 'key';
    b.keys = v.keys.toUpperCase().split('+').map((s) => s.trim()).filter(Boolean).slice(0, 4);
    b.label = v.label;
    delete b.action;
    return true;
  }
  async function addButton(p) {
    const it = await chooseAction();
    if (!it) return;
    const b = { id: uid(), type: 'action', action: it.id };
    if (it.id === '__key') { if (!(await askKeys(b))) return; }
    p.buttons.push(b);
    await save();
  }
  function editButton(p, b) {
    const cat = catalogue();
    const info = b.type === 'key' ? null : cat.byName.get(b.action);
    const label = h('input', { class: 'input', maxlength: 28, placeholder: b.type === 'key' ? 'Key' : labelFor(b.action), autocomplete: 'off' });
    label.value = b.label || '';
    const hold = h('select', { class: 'select' }, HOLDS.map(([ms, text]) => h('option', { value: ms, text, selected: (b.holdMs || 0) === ms })));
    let color = b.color || '';
    const colors = h('div', { class: 'chips' });
    const drawColors = () => { clear(colors); for (const c of COLORS) colors.append(h('button', { type: 'button', class: 'chip' + (c === color ? ' acc' : ''), text: c || 'plain', onclick: () => { color = c; drawColors(); } })); };
    drawColors();
    const what = h('div', { class: 'row' }, h('div', { class: 'grow' }, h('div', { class: 't', text: b.type === 'key' ? 'Keyboard: ' + (b.keys || []).join(' + ') : labelFor(b.action) }),
      h('div', { class: 'fine', text: b.type === 'key' ? 'Pressed on the PC' : b.action + (info ? '' : ' · not offered by the game right now') })),
      h('button', { class: 'btn small', type: 'button', text: 'Change', onclick: async () => {
        const it = await chooseAction();
        if (!it) return;
        if (it.id === '__key') { if (!(await askKeys(b))) return; } else { b.type = 'action'; b.action = it.id; delete b.keys; b.holdMs = 0; }
        sheet.close(); await save();
      } }));
    const move = (d) => { const i = p.buttons.indexOf(b), j = i + d; if (j < 0 || j >= p.buttons.length) return; p.buttons.splice(i, 1); p.buttons.splice(j, 0, b); save(); };
    const canHold = b.type === 'key' || (info && info.holdable);
    const sheet = openSheet({
      title: 'Edit button',
      body: [what, h('label', { class: 'field' }, h('span', { text: 'Label (leave empty for the standard name)' }), label),
        canHold ? h('label', { class: 'field' }, h('span', { text: 'Press' }), hold) : null,
        h('div', { class: 'field' }, h('span', { text: 'Outline colour' }), colors),
        h('div', { class: 'row' }, h('button', { class: 'btn small', type: 'button', text: '◀ Move', onclick: () => move(-1) }), h('button', { class: 'btn small', type: 'button', text: 'Move ▶', onclick: () => move(1) }))],
      actions: [
        { label: 'Delete', kind: 'danger', onClick: () => { p.buttons = p.buttons.filter((x) => x !== b); return save(); } },
        { label: 'Save', kind: 'primary', onClick: () => { b.label = label.value.trim(); b.color = color; b.holdMs = canHold ? Number(hold.value) : 0; return save(); } },
      ],
    });
  }
  async function addPad() {
    const v = await formSheet({ title: 'New pad', okLabel: 'Add', fields: [{ key: 'name', label: 'Name', required: true, max: 18 }] });
    if (!v) return;
    const p = { id: uid(), name: v.name, auto: [], buttons: [] };
    doc[ctx].push(p);
    current = p.id;
    await save();
  }
  async function editPad(p) {
    const fields = [{ key: 'name', label: 'Name', value: p.name, required: true, max: 18 }];
    if (ctx === 'flight' || ctx === 'mining' || ctx === 'ground') fields.push({ key: 'auto', label: 'Open by itself when the seat mode is', type: 'select', value: (p.auto || [])[0] || '', options: [{ value: '', label: 'Never' }, ...AUTO_MODES.map((m) => ({ value: m, label: m.replace(/_/g, ' ').toLowerCase() }))] });
    const v = await formSheet({ title: 'Pad', fields, extraActions: [{ id: 'left', label: '◀ Move' }, { id: 'right', label: 'Move ▶' }, { id: 'delete', label: 'Delete pad', kind: 'danger' }] });
    if (!v) return;
    const list = doc[ctx], i = list.indexOf(p);
    if (v._action === 'delete') {
      if (list.length <= 1) return toast('Keep at least one pad.', 'bad');
      if (!(await confirmSheet('Delete pad', `Delete “${p.name}” and its buttons?`, 'Delete', true))) return;
      list.splice(i, 1);
    } else if (v._action === 'left' || v._action === 'right') {
      const j = i + (v._action === 'left' ? -1 : 1);
      if (j < 0 || j >= list.length) return;
      list.splice(i, 1); list.splice(j, 0, p);
    } else {
      p.name = v.name;
      if (ctx === 'flight' || ctx === 'mining' || ctx === 'ground') p.auto = v.auto ? [v.auto] : [];
    }
    await save();
  }
  async function resetAll() {
    if (!(await confirmSheet('Reset pads', 'Put every pad on every screen back to how it started? Your own changes will be lost.', 'Reset', true))) return;
    doc = defaultPads(catalogue());
    current = '';
    await save();
  }

  const panel = { el, onFrame, redraw };
  panels.add(panel);
  redraw();
  return panel;
}
