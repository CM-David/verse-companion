// Small building blocks shared by the Blueprints screens.
import { h, svg, clear } from '../core.js';
import { isOwned, wantQty } from './store.js';

const ICONS = {
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  star: '<path d="M12 3.8l2.5 5.2 5.7.8-4.1 4 1 5.7-5.1-2.7-5.1 2.7 1-5.7-4.1-4 5.7-.8z"/>',
  next: '<path d="M9 5l7 7-7 7"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  search: '<circle cx="11" cy="11" r="6.2"/><path d="M16 16l4.5 4.5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
};
export function icon(name, cls = '') {
  return svg(`<svg class="bp-ico ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`);
}

// The same rule the main stylesheet uses for "portrait or small screen".
const narrowQuery = window.matchMedia('(orientation: portrait), (max-width: 860px)');
export function isNarrow() { return narrowQuery.matches; }
export function onLayoutChange(fn) { narrowQuery.addEventListener('change', fn); }

// A chip that works as a switch. Big enough for a finger.
export function chipBtn(label, on, onClick, count) {
  return h('button', { type: 'button', class: 'bp-chip' + (on ? ' on' : ''), 'aria-pressed': String(!!on), onclick: onClick },
    label, count !== undefined && count !== null ? h('i', { text: String(count) }) : null);
}

// Owned / wanted marks shown at the end of a row.
export function marks(bp) {
  const el = h('span', { class: 'bp-marks' });
  const want = wantQty(bp);
  if (want) el.append(h('span', { class: 'bp-mark want', title: 'On your wish list' }, icon('star'), want > 1 ? String(want) : null));
  if (isOwned(bp)) el.append(h('span', { class: 'bp-mark own', title: 'You have this one' }, icon('check')));
  return el;
}

// A plain "12 of 40" progress line with a bar.
export function progress(done, total) {
  const pct = total ? (done / total) * 100 : 0;
  return h('div', { class: 'bar' + (total && done >= total ? ' ok' : '') }, h('i', { style: { width: pct.toFixed(1) + '%' } }));
}

// A − 1 + control.
export function stepper(value, onChange, min = 0, max = 99) {
  const out = h('b', { text: String(value) });
  const set = (v) => { v = Math.max(min, Math.min(max, v)); if (v === value) return; value = v; out.textContent = String(v); onChange(v); };
  return h('div', { class: 'bp-step' },
    h('button', { type: 'button', 'aria-label': 'One less', onclick: (e) => { e.stopPropagation(); set(value - 1); } }, icon('minus')),
    out,
    h('button', { type: 'button', 'aria-label': 'One more', onclick: (e) => { e.stopPropagation(); set(value + 1); } }, icon('plus')));
}

// Draws a long list a piece at a time: the first rows now, the next ones when
// the end of the list scrolls into view. scroller is the element that scrolls
// (or null when the whole screen does).
export function chunked(listEl, items, row, { size = 60, scroller = null, empty = null } = {}) {
  let n = 0, io = null;
  const more = h('div', { class: 'bp-more' });
  clear(listEl);
  if (!items.length) { if (empty) listEl.append(empty); return { count: () => 0, ensure() {}, stop() {} }; }
  listEl.append(more);
  const add = () => {
    const frag = document.createDocumentFragment();
    const end = Math.min(items.length, n + size);
    for (; n < end; n++) frag.append(row(items[n], n));
    listEl.insertBefore(frag, more);
    if (n >= items.length) { if (io) io.disconnect(); io = null; more.remove(); }
  };
  add();
  if (n < items.length) {
    io = new IntersectionObserver((entries) => {
      if (!io || !entries.some((e) => e.isIntersecting)) return;
      add();
      // Look again: on a tall screen the end may still be in view.
      if (io) { io.unobserve(more); io.observe(more); }
    }, { root: scroller, rootMargin: '500px 0px' });
    io.observe(more);
  }
  return {
    count: () => n,
    ensure(k) { while (n < Math.min(items.length, k)) add(); },
    stop() { if (io) io.disconnect(); io = null; },
  };
}

// A search box with a clear button. onInput is called a moment after typing stops.
export function searchBox(placeholder, value, onInput) {
  let timer = 0;
  const input = h('input', { class: 'input', type: 'search', placeholder, autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false', enterkeyhint: 'search', value: value || '' });
  const wipe = h('button', { type: 'button', class: 'bp-wipe', 'aria-label': 'Clear the search', hidden: !value, onclick: () => { input.value = ''; wipe.hidden = true; onInput(''); input.focus(); } }, icon('close'));
  input.addEventListener('input', () => {
    wipe.hidden = !input.value;
    clearTimeout(timer);
    timer = setTimeout(() => onInput(input.value), 140);
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); });
  const el = h('div', { class: 'bp-search' }, icon('search', 'lead'), input, wipe);
  return { el, input, set(v) { input.value = v; wipe.hidden = !v; } };
}

// Splits what was typed into lower-case words; every word has to be found.
export function words(text) { return String(text || '').toLowerCase().split(/\s+/).filter(Boolean); }
export function hasAll(hay, list) { for (const w of list) if (!hay.includes(w)) return false; return true; }
