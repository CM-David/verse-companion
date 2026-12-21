// Two small charts drawn as SVG: a line over time and signed bars.
// One series each, one axis each. Values are also shown as plain numbers
// next to every chart, so nothing depends on reading the picture.
import { h, clamp } from '../core.js';

const NS = 'http://www.w3.org/2000/svg';
function s(tag, attrs, ...kids) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) if (v !== null && v !== undefined) el.setAttribute(k, v);
  for (const k of kids) if (k !== null && k !== undefined) el.append(k.nodeType ? k : document.createTextNode(String(k)));
  return el;
}

// Colours checked against the card background for contrast and for
// colour-blind separation (teal/orange pair, blue alone).
export const SERIES = { teal: '#1fb3a4', orange: '#dd7d45', blue: '#4a94e8' };
const SURFACE = '#0e1521';

// "Nice" axis steps: 1, 2, 2.5, 5 × 10ⁿ
function niceStep(range, ticks) {
  const raw = range / Math.max(1, ticks);
  const pow = Math.pow(10, Math.floor(Math.log10(raw || 1)));
  for (const m of [1, 2, 2.5, 5, 10]) if (raw <= m * pow) return m * pow;
  return 10 * pow;
}
function compact(v) {
  const a = Math.abs(v);
  if (a >= 1e6) return (v / 1e6).toFixed(a >= 1e7 ? 0 : 1) + 'M';
  if (a >= 1e4) return Math.round(v / 1e3) + 'K';
  if (a >= 1000) return Math.round(v).toLocaleString('en-US');
  return String(Math.round(v * 10) / 10);
}

function frame(height) {
  const tip = h('div', { class: 'mo-tip', hidden: true });
  const el = h('div', { class: 'mo-chart', style: { height: height + 'px' } }, tip);
  return { el, tip };
}
function placeTip(tip, el, x, y) {
  tip.hidden = false;
  const w = tip.offsetWidth, max = el.clientWidth;
  tip.style.left = clamp(x - w / 2, 2, Math.max(2, max - w - 2)) + 'px';
  tip.style.top = Math.max(0, y - tip.offsetHeight - 10) + 'px';
}

// lineChart: points [{ t: ms, v: number }], oldest first.
export function lineChart({ height = 150, color = SERIES.teal, unit = '', digits = 0, label = '' } = {}) {
  const { el, tip } = frame(height);
  let pts = [], geo = null, svgEl = null, cross = null;
  const m = { l: 38, r: 50, t: 10, b: 20 };

  function draw() {
    const W = el.clientWidth;
    if (svgEl) svgEl.remove();
    svgEl = null; geo = null; cross = null;
    if (!W) return;
    const svg = s('svg', { width: W, height, role: 'img', 'aria-label': label });
    svgEl = svg;
    el.prepend(svg);
    const pw = W - m.l - m.r, ph = height - m.t - m.b;
    if (pts.length < 2 || pw < 40) {
      svg.append(s('text', { x: W / 2, y: height / 2, 'text-anchor': 'middle', class: 'mo-axis' }, 'Collecting…'));
      return;
    }
    let hi = Math.max(...pts.map((p) => p.v));
    const step = niceStep(hi || 1, 3);
    hi = Math.max(step, Math.ceil(hi / step) * step);
    const t0 = pts[0].t, t1 = pts[pts.length - 1].t || t0 + 1;
    const X = (t) => m.l + ((t - t0) / Math.max(1, t1 - t0)) * pw;
    const Y = (v) => m.t + ph - (v / hi) * ph;
    for (let v = 0; v <= hi + 1e-9; v += step) {
      svg.append(s('line', { x1: m.l, x2: m.l + pw, y1: Y(v), y2: Y(v), class: 'mo-grid' }));
      svg.append(s('text', { x: m.l - 6, y: Y(v) + 4, 'text-anchor': 'end', class: 'mo-axis' }, compact(v)));
    }
    const span = (t1 - t0) / 1000;
    svg.append(s('text', { x: m.l, y: height - 4, class: 'mo-axis' }, span >= 90 ? Math.round(span / 60) + ' min ago' : Math.round(span) + ' s ago'));
    svg.append(s('text', { x: m.l + pw, y: height - 4, 'text-anchor': 'end', class: 'mo-axis' }, 'now'));
    const d = pts.map((p, i) => (i ? 'L' : 'M') + X(p.t).toFixed(1) + ' ' + Y(p.v).toFixed(1)).join(' ');
    svg.append(s('path', { d: `${d} L${X(t1).toFixed(1)} ${Y(0)} L${X(t0).toFixed(1)} ${Y(0)} Z`, fill: color, opacity: 0.1 }));
    svg.append(s('path', { d, fill: 'none', stroke: color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
    const last = pts[pts.length - 1];
    svg.append(s('circle', { cx: X(last.t), cy: Y(last.v), r: 4, fill: color, stroke: SURFACE, 'stroke-width': 2 }));
    svg.append(s('text', { x: X(last.t) + 9, y: Y(last.v) + 4, class: 'mo-end' }, last.v.toFixed(digits) + (unit ? ' ' + unit : '')));
    cross = s('g', { visibility: 'hidden' },
      s('line', { y1: m.t, y2: m.t + ph, class: 'mo-cross' }),
      s('circle', { r: 4, fill: color, stroke: SURFACE, 'stroke-width': 2 }));
    svg.append(cross);
    geo = { X, Y, t1 };
  }

  function point(e) {
    if (!geo || !pts.length) return;
    const box = el.getBoundingClientRect();
    const x = e.clientX - box.left;
    let best = pts[0], bd = Infinity;
    for (const p of pts) { const dd = Math.abs(geo.X(p.t) - x); if (dd < bd) { bd = dd; best = p; } }
    const cx = geo.X(best.t), cy = geo.Y(best.v);
    cross.setAttribute('visibility', 'visible');
    cross.firstChild.setAttribute('x1', cx); cross.firstChild.setAttribute('x2', cx);
    cross.lastChild.setAttribute('cx', cx); cross.lastChild.setAttribute('cy', cy);
    const ago = Math.round((geo.t1 - best.t) / 1000);
    tip.replaceChildren(h('b', { text: best.v.toFixed(digits) + (unit ? ' ' + unit : '') }), h('span', { text: ago < 2 ? 'now' : ago + ' s ago' }));
    placeTip(tip, el, cx, cy);
  }
  function leave() { tip.hidden = true; if (cross) cross.setAttribute('visibility', 'hidden'); }
  el.addEventListener('pointerdown', point);
  el.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse' || e.buttons) point(e); });
  el.addEventListener('pointerleave', leave);
  el.addEventListener('pointerup', (e) => { if (e.pointerType !== 'mouse') setTimeout(leave, 1600); });
  if (window.ResizeObserver) new ResizeObserver(() => draw()).observe(el);

  return { el, set(points) { pts = points || []; leave(); draw(); } };
}

// barChart: items [{ label, v, tip }] — positive bars go up, negative down.
export function barChart({ height = 170, label = '' } = {}) {
  const { el, tip } = frame(height);
  let items = [], svgEl = null, picked = -1;
  const m = { l: 44, r: 8, t: 12, b: 22 };

  function draw() {
    const W = el.clientWidth;
    if (svgEl) svgEl.remove();
    svgEl = null;
    if (!W) return;
    const svg = s('svg', { width: W, height, role: 'img', 'aria-label': label });
    svgEl = svg;
    el.prepend(svg);
    const pw = W - m.l - m.r, ph = height - m.t - m.b;
    if (!items.length) return;
    let hi = Math.max(0, ...items.map((i) => i.v)), lo = Math.min(0, ...items.map((i) => i.v));
    const step = niceStep((hi - lo) || 1, 4);
    hi = Math.ceil(hi / step) * step; lo = Math.floor(lo / step) * step;
    if (hi === lo) hi = lo + step;
    const Y = (v) => m.t + ph - ((v - lo) / (hi - lo)) * ph;
    for (let v = lo; v <= hi + 1e-9; v += step) {
      svg.append(s('line', { x1: m.l, x2: m.l + pw, y1: Y(v), y2: Y(v), class: Math.abs(v) < 1e-9 ? 'mo-base' : 'mo-grid' }));
      svg.append(s('text', { x: m.l - 6, y: Y(v) + 4, 'text-anchor': 'end', class: 'mo-axis' }, compact(v)));
    }
    const band = pw / items.length;
    const bw = Math.max(3, Math.min(24, band - 2));
    const every = Math.ceil(items.length / Math.max(1, Math.floor(pw / 64)));
    items.forEach((it, i) => {
      const cx = m.l + band * (i + 0.5), x = cx - bw / 2;
      const y0 = Y(0), y1 = Y(it.v);
      const hgt = Math.max(1, Math.abs(y1 - y0));
      const r = Math.min(4, bw / 2, hgt);
      const up = it.v >= 0;
      // rounded at the data end, square at the baseline
      const d = up
        ? `M${x} ${y0} V${y0 - hgt + r} Q${x} ${y0 - hgt} ${x + r} ${y0 - hgt} H${x + bw - r} Q${x + bw} ${y0 - hgt} ${x + bw} ${y0 - hgt + r} V${y0} Z`
        : `M${x} ${y0} V${y0 + hgt - r} Q${x} ${y0 + hgt} ${x + r} ${y0 + hgt} H${x + bw - r} Q${x + bw} ${y0 + hgt} ${x + bw} ${y0 + hgt - r} V${y0} Z`;
      const bar = s('path', { d, fill: up ? SERIES.teal : SERIES.orange, opacity: picked === -1 || picked === i ? 1 : 0.55 });
      svg.append(bar);
      if (i % every === 0 || i === items.length - 1) svg.append(s('text', { x: cx, y: height - 5, 'text-anchor': 'middle', class: 'mo-axis' }, it.label));
      const hit = s('rect', { x: m.l + band * i, y: m.t, width: band, height: ph, fill: 'transparent', tabindex: 0 });
      const show = () => {
        picked = i;
        draw();
        tip.replaceChildren(h('b', { text: it.tip || compact(it.v) }), h('span', { text: it.label }));
        placeTip(tip, el, cx, Math.min(y0, y1));
      };
      hit.addEventListener('pointerdown', show);
      hit.addEventListener('focus', show);
      svg.append(hit);
    });
  }
  el.addEventListener('pointerleave', () => { if (picked !== -1) { picked = -1; tip.hidden = true; draw(); } });
  if (window.ResizeObserver) new ResizeObserver(() => { picked = -1; tip.hidden = true; draw(); }).observe(el);
  return { el, set(list) { items = list || []; picked = -1; tip.hidden = true; draw(); } };
}
