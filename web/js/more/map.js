// System map: a zoomable top-down chart of a star system, drawn from the
// bundled game data. Drag to move, pinch to zoom, tap a body for details.
// Your own position comes from the live feed and is only shown on this tablet.
import { h, clear, state, prefs, fmt, openSheet } from '../core.js';
import { loadPlaces } from '../pickers.js';

const COLOR = { star: '#f0c15a', planet: '#1fb3a4', moon: '#9fb0c8', station: '#4a94e8', gate: '#dd7d45', asteroids: '#7c8aa3', you: '#ffffff' };
const KIND = { star: 'Star', planet: 'Planet', moon: 'Moon', station: 'Station', gate: 'Jump gateway', asteroids: 'Asteroid field', city: 'City', outpost: 'Outpost', poi: 'Point of interest' };
const SURFACE = new Set(['city', 'outpost', 'poi']);
const MERGE_PX = 13;       // closer than this to its parent: drawn as part of the parent
const TAP_PX = 28;

let data = null, root = null, ctxRef = null;
let canvas = null, g = null, W = 0, H = 0, dpr = 1;
let view = { s: 0, cx: 0, cy: 0, k: 1e-5 };
let fitK = 1e-5, sel = -1, hereI = -1, destI = -1, drawn = [], raf = 0;
let panel = null, sysSeg = null, meBtn = null;

function prep(d) {
  const gates = new Map();
  for (const j of d.jumps || []) { gates.set(j.a, j.b); gates.set(j.b, j.a); }
  const places = d.places.map((p, i) => ({ ...p, i, kind: gates.has(i) ? 'gate' : p.k, other: gates.has(i) ? gates.get(i) : -1, kids: [] }));
  for (const p of places) if (p.p >= 0) places[p.p].kids.push(p.i);
  return { systems: d.systems, places, meta: d.meta || {} };
}
const P = (i) => data.places[i];
const isSurface = (p) => SURFACE.has(p.k) && p.p >= 0 && P(p.p).k !== 'star';
const sx = (x) => W / 2 + (x - view.cx) * view.k;
const sy = (y) => H / 2 - (y - view.cy) * view.k;

function fit(sys) {
  let r = 1;
  for (const p of data.places) if (p.s === sys && !isSurface(p)) r = Math.max(r, Math.hypot(p.x, p.y));
  fitK = (Math.min(W, H) / 2 - 34) / r;
  view = { s: sys, cx: 0, cy: 0, k: fitK };
}
function clampView() {
  view.k = Math.min(0.05, Math.max(fitK * 0.6, view.k));
}
function zoomAt(px, py, factor) {
  const wx = view.cx + (px - W / 2) / view.k, wy = view.cy - (py - H / 2) / view.k;
  view.k *= factor;
  clampView();
  view.cx = wx - (px - W / 2) / view.k;
  view.cy = wy + (py - H / 2) / view.k;
  schedule();
}
function centreOn(i, minK) {
  const p = P(i);
  if (p.s !== view.s) { fit(p.s); drawSeg(); }
  view.cx = p.x; view.cy = p.y;
  if (minK && view.k < minK) view.k = minK;
  clampView();
  schedule();
}
// The first ancestor that is drawn on the map (surface places resolve to their moon or planet).
function mapBody(i) { let p = P(i); while (isSurface(p)) p = P(p.p); return p.i; }

function schedule() { if (!raf) raf = requestAnimationFrame(() => { raf = 0; draw(); }); }

function resize() {
  if (!canvas) return;
  const r = canvas.getBoundingClientRect();
  if (!r.width || !r.height) return;
  const first = !W;
  const oldFit = fitK;
  dpr = Math.min(3, window.devicePixelRatio || 1);
  W = r.width; H = r.height;
  canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
  if (first) fit(view.s);
  else {
    const keep = view.k / oldFit, c = { cx: view.cx, cy: view.cy, s: view.s };
    fit(view.s);
    view = { s: c.s, cx: c.cx, cy: c.cy, k: fitK * keep };
    clampView();
  }
  draw();
}

function draw() {
  if (!g || !data || !W) return;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  const items = [];
  const all = data.places.filter((p) => p.s === view.s && !isSurface(p));
  const star = all.find((p) => p.k === 'star');
  // which bodies are far enough from their parent to be drawn on their own
  const shown = new Set();
  const visible = (p) => {
    if (p.k === 'star' || p.p < 0 || P(p.p).k === 'star') return true;
    const par = P(p.p);
    if (!visible(par)) return false;
    return Math.hypot(sx(p.x) - sx(par.x), sy(p.y) - sy(par.y)) >= MERGE_PX || p.i === sel || p.i === hereI;
  };
  for (const p of all) if (visible(p)) shown.add(p.i);

  // orbit rings
  g.lineWidth = 1;
  if (star) {
    g.strokeStyle = 'rgba(138,154,179,.16)';
    for (const p of all) {
      if (p.k !== 'planet' || p.p !== star.i) continue;
      const r = Math.hypot(p.x - star.x, p.y - star.y) * view.k;
      if (r < 6 || r > 20000) continue;
      g.beginPath(); g.arc(sx(star.x), sy(star.y), r, 0, Math.PI * 2); g.stroke();
    }
  }
  g.strokeStyle = 'rgba(138,154,179,.12)';
  for (const p of all) {
    if (!shown.has(p.i) || p.p < 0 || P(p.p).k === 'star' || (p.k !== 'moon' && p.k !== 'planet')) continue;
    const par = P(p.p), r = Math.hypot(p.x - par.x, p.y - par.y) * view.k;
    if (r < MERGE_PX || r > 6000) continue;
    g.beginPath(); g.arc(sx(par.x), sy(par.y), r, 0, Math.PI * 2); g.stroke();
  }

  // quantum route and the line to the selection
  const line = (a, b, dash, color) => {
    g.save(); g.setLineDash(dash); g.strokeStyle = color; g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(sx(a.x), sy(a.y)); g.lineTo(sx(b.x), sy(b.y)); g.stroke(); g.restore();
  };
  const here = hereI >= 0 && P(hereI).s === view.s ? P(hereI) : null;
  if (here && destI >= 0 && P(destI).s === view.s && destI !== hereI) line(here, P(destI), [6, 5], 'rgba(230,237,247,.55)');
  else if (here && sel >= 0 && P(sel).s === view.s && mapBody(sel) !== hereI) line(here, P(mapBody(sel)), [2, 5], 'rgba(230,237,247,.3)');

  // marks
  const mark = (p) => {
    const x = sx(p.x), y = sy(p.y);
    if (x < -40 || y < -40 || x > W + 40 || y > H + 40) return;
    const kind = p.kind;
    let r = 4;
    g.fillStyle = COLOR[kind] || COLOR.station;
    g.strokeStyle = '#0e1521'; g.lineWidth = 2;
    if (kind === 'star') { r = 9; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); g.strokeStyle = 'rgba(240,193,90,.28)'; g.lineWidth = 6; g.beginPath(); g.arc(x, y, r + 4, 0, 7); g.stroke(); }
    else if (kind === 'planet') { r = 6.5; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); g.stroke(); }
    else if (kind === 'moon') { r = 4; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); g.stroke(); }
    else if (kind === 'gate') { r = 6; g.lineWidth = 2; g.strokeStyle = COLOR.gate; g.beginPath(); g.arc(x, y, r, 0, 7); g.stroke(); g.beginPath(); g.arc(x, y, 2, 0, 7); g.fill(); }
    else if (kind === 'asteroids') { r = 4; g.beginPath(); g.moveTo(x, y - r); g.lineTo(x + r, y); g.lineTo(x, y + r); g.lineTo(x - r, y); g.closePath(); g.fill(); }
    else { r = 4; g.beginPath(); g.rect(x - r, y - r, r * 2, r * 2); g.fill(); g.stroke(); }
    const rank = p.i === sel || p.i === hereI ? 0 : kind === 'star' ? 1 : kind === 'planet' ? 2 : kind === 'gate' ? 3 : kind === 'moon' ? 4 : kind === 'station' ? 5 : 6;
    items.push({ p, x, y, r, rank });
  };
  const order = { asteroids: 0, station: 1, gate: 2, moon: 3, planet: 4, star: 5 };
  for (const p of all.filter((q) => shown.has(q.i)).sort((a, b) => order[a.kind] - order[b.kind])) mark(p);

  // selection and "you are here"
  if (sel >= 0 && P(sel).s === view.s) {
    const b = P(mapBody(sel));
    g.strokeStyle = '#e6edf7'; g.lineWidth = 2; g.beginPath(); g.arc(sx(b.x), sy(b.y), 12, 0, 7); g.stroke();
  }
  if (here) {
    const x = sx(here.x), y = sy(here.y);
    g.strokeStyle = COLOR.you; g.lineWidth = 2;
    g.beginPath(); g.arc(x, y, 16, 0, 7); g.stroke();
    g.beginPath(); g.moveTo(x - 22, y); g.lineTo(x - 16, y); g.moveTo(x + 16, y); g.lineTo(x + 22, y); g.moveTo(x, y - 22); g.lineTo(x, y - 16); g.moveTo(x, y + 16); g.lineTo(x, y + 22); g.stroke();
  }

  // labels: most important first, skipped when they would overlap
  g.font = '600 12.5px -apple-system, system-ui, "Segoe UI", sans-serif';
  g.textBaseline = 'middle';
  const marks = items.map((it) => ({ x: it.x - it.r - 1, y: it.y - it.r - 1, w: it.r * 2 + 2, h: it.r * 2 + 2 }));
  const labels = [];
  const hits = (r, list) => list.some((t) => r.x < t.x + t.w && r.x + r.w > t.x && r.y < t.y + t.h && r.y + r.h > t.y);
  const inside = (r) => r.x >= 2 && r.y >= 2 && r.x + r.w <= W - 2 && r.y + r.h <= H - 2;
  for (const it of items.slice().sort((a, b) => a.rank - b.rank)) {
    const text = it.p.i === hereI ? it.p.n + ' (you)' : it.p.n;
    const w = g.measureText(text).width, pad = it.p.i === hereI ? 26 : it.r + 6, d = pad * 0.6;
    const spots = [{ x: it.x + pad, y: it.y - 8 }, { x: it.x - pad - w, y: it.y - 8 }, { x: it.x - w / 2, y: it.y + pad }, { x: it.x - w / 2, y: it.y - pad - 16 },
      { x: it.x + d, y: it.y + d }, { x: it.x + d, y: it.y - d - 16 }, { x: it.x - d - w, y: it.y + d }, { x: it.x - d - w, y: it.y - d - 16 }];
    const box = (s) => ({ x: s.x - 2, y: s.y - 1, w: w + 4, h: 18 });
    // names of planets, the star, the selection and your own position may cover a small mark; the rest may not
    let spot = spots.find((s) => { const r = box(s); return inside(r) && !hits(r, labels) && !hits(r, marks); });
    if (!spot && it.rank <= 2) spot = spots.find((s) => { const r = box(s); return inside(r) && !hits(r, labels); });
    if (!spot) continue;
    const r = box(spot);
    labels.push(r);
    g.fillStyle = 'rgba(7,11,18,.72)'; g.fillRect(r.x, r.y, r.w, r.h);
    g.fillStyle = it.rank <= 2 ? '#e6edf7' : '#b4c0d4';
    g.fillText(text, spot.x, spot.y + 8);
  }

  // scale bar
  const target = 110 / view.k;                       // km shown by about 110 px
  const pow = Math.pow(10, Math.floor(Math.log10(target)));
  const nice = [1, 2, 5, 10].map((m) => m * pow).filter((v) => v <= target).pop() || pow;
  const bw = nice * view.k;
  g.strokeStyle = '#8a9ab3'; g.lineWidth = 1.5;
  g.beginPath(); g.moveTo(14, H - 18); g.lineTo(14, H - 12); g.lineTo(14 + bw, H - 12); g.lineTo(14 + bw, H - 18); g.stroke();
  g.fillStyle = '#8a9ab3'; g.font = '600 12px -apple-system, system-ui, "Segoe UI", sans-serif';
  g.fillText(fmt.dist(nice * 1000), 18, H - 26);
  drawn = items;
}

// ---- touch ---------------------------------------------------------------
function wire() {
  const pts = new Map();
  let moved = 0, downAt = 0, lastTap = { t: 0, x: 0, y: 0 }, pinch = 0, mid = null;
  const pos = (e) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  canvas.addEventListener('pointerdown', (e) => {
    try { canvas.setPointerCapture(e.pointerId); } catch { /* not supported */ }
    pts.set(e.pointerId, pos(e));
    if (pts.size === 1) { moved = 0; downAt = Date.now(); }
    if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch = Math.hypot(a.x - b.x, a.y - b.y); mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; moved = 99; }
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId)) return;
    const was = pts.get(e.pointerId), now = pos(e);
    pts.set(e.pointerId, now);
    if (pts.size === 1) {
      moved += Math.abs(now.x - was.x) + Math.abs(now.y - was.y);
      view.cx -= (now.x - was.x) / view.k; view.cy += (now.y - was.y) / view.k;
      schedule();
    } else if (pts.size === 2) {
      const [a, b] = [...pts.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y), m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      if (pinch > 0 && d > 0) {
        view.cx -= (m.x - mid.x) / view.k; view.cy += (m.y - mid.y) / view.k;
        zoomAt(m.x, m.y, d / pinch);
      }
      pinch = d; mid = m;
    }
  });
  const up = (e) => {
    if (!pts.has(e.pointerId)) return;
    const at = pts.get(e.pointerId);
    pts.delete(e.pointerId);
    if (pts.size || e.type === 'pointercancel') return;
    if (moved < 9 && Date.now() - downAt < 450) {
      const t = Date.now();
      if (t - lastTap.t < 320 && Math.hypot(at.x - lastTap.x, at.y - lastTap.y) < 34) { zoomAt(at.x, at.y, 2.6); lastTap.t = 0; return; }
      lastTap = { t, x: at.x, y: at.y };
      tap(at.x, at.y);
    }
  };
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);
  canvas.addEventListener('wheel', (e) => { e.preventDefault(); const p = pos(e); zoomAt(p.x, p.y, e.deltaY < 0 ? 1.25 : 0.8); }, { passive: false });
}
function tap(x, y) {
  let best = null, bd = TAP_PX;
  for (const it of drawn) {
    const d = Math.hypot(it.x - x, it.y - y) - (it.rank <= 2 ? 4 : 0);
    if (d < bd) { bd = d; best = it; }
  }
  select(best ? best.p.i : -1);
}
function select(i) {
  sel = i;
  drawPanel();
  schedule();
}

// ---- side panel --------------------------------------------------------------
function kindLine(p) {
  const par = p.p >= 0 ? P(p.p) : null;
  return [KIND[p.kind] || KIND[p.k] || 'Place', par && par.k !== 'star' ? (isSurface(p) ? 'on ' : 'at ') + par.n : null, data.systems[p.s] + ' system'].filter(Boolean).join(' · ');
}
function kidsSheet(p) {
  const groups = [['moon', 'Moons'], ['station', 'Stations in orbit'], ['city', 'Cities'], ['outpost', 'Outposts'], ['poi', 'Points of interest'], ['asteroids', 'Asteroid fields']];
  const body = h('div', { class: 'stack' });
  for (const [k, title] of groups) {
    const list = p.kids.map(P).filter((c) => c.k === k).sort((a, b) => a.n.localeCompare(b.n));
    if (!list.length) continue;
    body.append(h('div', { class: 'label', text: `${title} (${list.length})` }),
      h('div', { class: 'list' }, list.map((c) => h('button', { type: 'button', class: 'item', onclick: () => { sheet.close(); select(c.i); if (!isSurface(c)) centreOn(c.i, MERGE_PX * 2.2 / Math.max(1, Math.hypot(c.x - p.x, c.y - p.y))); } },
        h('span', { class: 'grow' }, h('span', { class: 't', text: c.n })), h('span', { class: 'muted', text: '›' })))));
  }
  const sheet = openSheet({ title: 'At ' + p.n, body: [body] });
}
function drawPanel() {
  if (!panel) return;
  clear(panel);
  const here = hereI >= 0 ? P(hereI) : null;
  if (sel < 0) {
    panel.append(h('div', { class: 'card stack' },
      h('h3', { text: data.systems[view.s] + ' system' }),
      h('p', { class: 'muted', text: 'Drag to move, pinch to zoom, tap twice to zoom in. Tap a planet, moon or station for its details. Moons and orbiting stations appear as you zoom in on a planet.' }),
      here ? h('p', { class: 'muted' }, 'You are at ', h('b', { text: here.n }), here.s === view.s ? '.' : ` in the ${data.systems[here.s]} system.`) : null,
      legend()));
    return;
  }
  const p = P(sel);
  const card = h('div', { class: 'card stack' }, h('div', null, h('div', { class: 'mo-map-name', text: p.n }), h('div', { class: 'muted', text: kindLine(p) })));
  const rows = [];
  if (here && here.i !== p.i && mapBody(here.i) !== p.i) {
    if (here.s === p.s) rows.push(['From where you are', fmt.dist(Math.hypot(p.x - here.x, p.y - here.y, p.z - here.z) * 1000)]);
    else rows.push(['From where you are', 'another system']);
  } else if (here && (here.i === p.i || mapBody(here.i) === p.i)) rows.push(['From where you are', 'you are here']);
  const star = data.places.find((q) => q.s === p.s && q.k === 'star');
  if (star && p.k !== 'star') rows.push(['From the star', fmt.dist(Math.hypot(p.x - star.x, p.y - star.y, p.z - star.z) * 1000)]);
  const count = (k) => p.kids.filter((c) => P(c).k === k).length;
  const moons = count('moon'), stations = count('station'), surface = p.kids.filter((c) => SURFACE.has(P(c).k)).length;
  if (p.k !== 'star') {
    if (moons) rows.push(['Moons', String(moons)]);
    if (stations) rows.push(['Stations in orbit', String(stations)]);
    if (surface) rows.push(['Places on the surface', String(surface)]);
  }
  if (rows.length) { const dl = h('dl', { class: 'kv' }); for (const [k, v] of rows) dl.append(h('dt', { text: k }), h('dd', { text: v })); card.append(dl); }
  if (p.kind === 'gate' && p.other >= 0) {
    const o = P(p.other);
    card.append(h('p', { class: 'muted', text: `The jump point here leads to the ${data.systems[o.s]} system.` }),
      h('button', { type: 'button', class: 'btn', text: `Show ${data.systems[o.s]}`, onclick: () => { fit(o.s); drawSeg(); select(o.i); } }));
  }
  const acts = h('div', { class: 'row wrap' });
  if (p.q) {
    acts.append(h('button', { type: 'button', class: 'btn primary', text: 'Trip to here', onclick: () => ctxRef.tool('trip', { to: p.n }) }),
      h('button', { type: 'button', class: 'btn', text: 'Trip from here', onclick: () => ctxRef.tool('trip', { from: p.n }) }));
  }
  if (p.k !== 'star' && p.kids.length) acts.append(h('button', { type: 'button', class: 'btn', text: 'What is here', onclick: () => kidsSheet(p) }));
  if (!isSurface(p)) acts.append(h('button', { type: 'button', class: 'btn ghost', text: 'Centre', onclick: () => centreOn(p.i) }));
  if (acts.childNodes.length) card.append(acts);
  panel.append(card, h('button', { type: 'button', class: 'btn ghost small', text: 'Clear selection', onclick: () => select(-1) }));
}
function legend() {
  const sw = (kind, shape) => h('span', { class: 'mo-map-key' }, h('i', { class: 'k-' + shape, style: { color: COLOR[kind] } }), KIND[kind]);
  return h('div', { class: 'mo-map-legend' }, sw('star', 'dot'), sw('planet', 'dot'), sw('moon', 'dot'), sw('station', 'sq'), sw('gate', 'ring'), sw('asteroids', 'dia'));
}
function drawSeg() {
  if (!sysSeg) return;
  clear(sysSeg);
  data.systems.forEach((name, i) => sysSeg.append(h('button', { type: 'button', class: i === view.s ? 'on' : '', text: name, onclick: () => { fit(i); prefs.set('map.sys', i); if (sel >= 0 && P(sel).s !== i) sel = -1; drawSeg(); drawPanel(); schedule(); } })));
  if (meBtn) meBtn.hidden = hereI < 0;
}

// ---- live position (this tablet only) ---------------------------------------
function findLive(f) {
  const hier = (f && f.actor && f.actor.state && f.actor.state.location && f.actor.state.location.hierarchy) || [];
  let here = -1;
  for (let i = hier.length - 1; i >= 0 && here < 0; i--) {
    const name = (hier[i].displayName || '').toLowerCase();
    if (!name) continue;
    const hit = data.places.find((p) => p.n.toLowerCase() === name && p.k !== 'star');
    if (hit) here = mapBody(hit.i);
  }
  let dest = -1;
  const qt = f && f.vehicle && f.vehicle.state && f.vehicle.state.quantumTravel;
  const dn = qt && qt.destination && (qt.destination.displayName || '').toLowerCase();
  if (dn && /SPOOL|ALIGN|TRAVEL|CALIBRAT/.test(String(qt.state || ''))) {
    const hit = data.places.find((p) => p.n.toLowerCase() === dn);
    if (hit) dest = mapBody(hit.i);
  }
  return { here, dest };
}

export default {
  id: 'map',
  title: 'System map',
  blurb: 'A zoomable map of each star system, with where you are.',
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="2.2"/><ellipse cx="12" cy="12" rx="9" ry="4.2"/><ellipse cx="12" cy="12" rx="9" ry="4.2" transform="rotate(60 12 12)"/><circle cx="19.2" cy="9.6" r="1.1"/></svg>',
  hint() { return hereI >= 0 && data ? P(hereI).n : ''; },
  mount(el, ctx) {
    root = el; ctxRef = ctx;
    el.append(h('div', { class: 'empty', text: 'Loading the star map…' }));
    loadPlaces().then((d) => {
      data = prep(d);
      const live = findLive(state.frame);
      hereI = live.here; destI = live.dest;
      const want = hereI >= 0 ? P(hereI).s : prefs.get('map.sys', data.systems.indexOf('Stanton'));
      view.s = want >= 0 && want < data.systems.length ? want : 0;
      clear(el);
      canvas = h('canvas', { class: 'mo-map-canvas', 'aria-label': 'Map of the star system' });
      g = canvas.getContext('2d');
      sysSeg = h('div', { class: 'seg' });
      meBtn = h('button', { type: 'button', class: 'btn small', text: 'Find me', hidden: true, onclick: () => { if (hereI >= 0) { select(hereI); centreOn(hereI, fitK * 6); } } });
      const zoom = h('div', { class: 'mo-map-zoom' },
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Zoom in', text: '+', onclick: () => zoomAt(W / 2, H / 2, 1.8) }),
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Zoom out', text: '−', onclick: () => zoomAt(W / 2, H / 2, 1 / 1.8) }),
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Show the whole system', text: '⤢', onclick: () => { fit(view.s); schedule(); } }));
      panel = h('div', { class: 'stack mo-map-side' });
      el.append(h('div', { class: 'mo-map' },
        h('div', { class: 'card mo-map-main' }, h('div', { class: 'row wrap mo-map-bar' }, sysSeg, meBtn, h('span', { class: 'grow' }), h('span', { class: 'fine', text: 'Game data ' + (data.meta.patch || '').split('-')[0] })),
          h('div', { class: 'mo-map-wrap' }, canvas, zoom)),
        panel));
      wire();
      drawSeg(); drawPanel();
      if (window.ResizeObserver) new ResizeObserver(resize).observe(canvas); else window.addEventListener('resize', resize);
      requestAnimationFrame(resize);
    }).catch((e) => { clear(el); el.append(h('div', { class: 'empty' }, h('b', { text: 'Could not load the star map' }), e.message)); });
  },
  // { place: name } selects and centres a place.
  show(arg) {
    if (canvas) requestAnimationFrame(resize);
    if (!data || !arg || !arg.place) return;
    const hit = data.places.find((p) => p.n === arg.place);
    if (hit) { select(hit.i); centreOn(mapBody(hit.i), fitK * 4); }
  },
  onFrame(f) {
    if (!data || !canvas) return;
    const live = findLive(f);
    if (live.here === hereI && live.dest === destI) return;
    hereI = live.here; destI = live.dest;
    if (meBtn) meBtn.hidden = hereI < 0;
    if (sel < 0) drawPanel();
    schedule();
  },
};
