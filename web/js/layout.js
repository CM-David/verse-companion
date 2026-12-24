// Movable panels: lets the player put the cards of a screen where they want
// them. A screen hands over its columns and its cards; each card gets a slot
// that can be dragged to another place or another column, or hidden. The
// arrangement is kept on the PC, so every paired tablet shows the same one:
//   layout = { v: 1, flight: { cols: [[panel ids], ...], off: [panel ids] }, ground: ..., foot: ... }
import { h, saved, toast, setClass, setText } from './core.js';

const KEY = 'layout';
const EMPTY = { v: 1 };

// arrange('flight', gridEl, [col1, col2, col3], [{ id, title, el, col }, ...])
// puts the cards into the columns and returns { bar, toggle, stop }. bar is the
// strip with the Reset and Done buttons, for the screen to place above its
// grid; toggle starts and ends arranging (the Arrange button in the top bar).
export function arrange(screen, grid, cols, panels) {
  const slots = new Map();
  let doc = EMPTY, editing = false, dragging = false;

  const bar = h('div', { class: 'arr-bar', hidden: true },
    h('span', { class: 'grow', text: 'Drag a panel to where you want it, in any column. Hide the ones you do not use.' }),
    h('button', { type: 'button', class: 'btn ghost', text: 'Reset', onclick: reset }),
    h('button', { type: 'button', class: 'btn primary', text: 'Done', onclick: () => edit(false) }));

  for (const p of panels) {
    const eye = h('button', { type: 'button', class: 'slot-eye', text: 'Hide' });
    const handle = h('div', { class: 'slot-bar' }, h('span', { class: 'slot-grip', 'aria-hidden': 'true', text: '⠿' }), h('span', { class: 'grow', text: p.title }), eye);
    const slot = h('div', { class: 'slot', dataset: { panel: p.id } }, handle, p.el);
    const s = { id: p.id, col: p.col, slot, eye, off: false };
    slots.set(p.id, s);
    eye.addEventListener('click', () => { s.off = !s.off; paint(s); save(); });
    grab(handle, slot);
  }

  function paint(s) {
    setClass(s.slot, 'off', s.off);
    setText(s.eye, s.off ? 'Show' : 'Hide');
  }

  // Puts every slot where the saved arrangement says. A card the arrangement
  // does not know yet goes to the end of the column the screen gave it.
  function place() {
    const mine = doc && doc[screen];
    const lists = cols.map(() => []);
    const seen = new Set();
    if (mine && Array.isArray(mine.cols)) {
      mine.cols.forEach((ids, i) => {
        if (i >= cols.length || !Array.isArray(ids)) return;
        for (const id of ids) if (slots.has(id) && !seen.has(id)) { seen.add(id); lists[i].push(id); }
      });
    }
    for (const p of panels) if (!seen.has(p.id)) lists[p.col].push(p.id);
    const off = new Set(mine && Array.isArray(mine.off) ? mine.off : []);
    lists.forEach((ids, i) => { for (const id of ids) cols[i].append(slots.get(id).slot); });
    for (const s of slots.values()) { s.off = off.has(s.id); paint(s); }
  }

  function read() {
    return {
      cols: cols.map((c) => [...c.children].filter((k) => k.dataset && k.dataset.panel).map((k) => k.dataset.panel)),
      off: [...slots.values()].filter((s) => s.off).map((s) => s.id),
    };
  }
  function write(fn) {
    saved.update(KEY, EMPTY, (cur) => {
      const d = cur && typeof cur === 'object' && !Array.isArray(cur) ? cur : {};
      d.v = 1;
      fn(d);
      return d;
    }).catch((e) => toast('Could not save the arrangement: ' + e.message, 'bad'));
  }
  function save() { const mine = read(); write((d) => { d[screen] = mine; }); }
  function reset() { write((d) => { delete d[screen]; }); }

  function edit(want) {
    editing = want;
    bar.hidden = !want;
    setClass(grid, 'arranging', want);
  }

  // Dragging moves the real card as the finger passes over other cards, so
  // what you see while dragging is what you get when you let go.
  function grab(handle, slot) {
    handle.addEventListener('pointerdown', (e) => {
      if (!editing || dragging || e.target.closest('button')) return;
      e.preventDefault();
      dragging = true;
      slot.classList.add('drag');
      const move = (ev) => drop(slot, ev.clientX, ev.clientY);
      const end = () => {
        document.removeEventListener('pointermove', move);
        document.removeEventListener('pointerup', end);
        document.removeEventListener('pointercancel', end);
        dragging = false;
        slot.classList.remove('drag');
        save();
      };
      document.addEventListener('pointermove', move);
      document.addEventListener('pointerup', end);
      document.addEventListener('pointercancel', end);
    });
  }
  function drop(slot, x, y) {
    let best = null, near = Infinity;
    for (const c of cols) {
      const r = c.getBoundingClientRect();
      if (!r.width) continue;
      const d = Math.max(r.left - x, x - r.right, 0) + Math.max(r.top - y, y - r.bottom, 0);
      if (d < near) { near = d; best = c; }
    }
    if (!best) return;
    let before = null;
    for (const k of best.children) {
      if (k === slot || !k.dataset || !k.dataset.panel) continue;
      const r = k.getBoundingClientRect();
      if (y < r.top + r.height / 2) { before = k; break; }
    }
    if (slot.parentNode === best && slot.nextElementSibling === before) return;
    best.insertBefore(slot, before);
  }

  place();
  saved.watch(KEY, EMPTY, (v) => { doc = v && typeof v === 'object' ? v : EMPTY; if (!dragging) place(); });
  return { bar, toggle() { edit(!editing); }, stop() { if (editing) edit(false); } };
}
