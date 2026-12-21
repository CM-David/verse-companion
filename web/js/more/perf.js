// Performance and server panel. Needs "Game Telemetry Debug Info" switched
// on in the game's options. Shown on this tablet only.
import { h, clear, saved, fmt, toast, formSheet, uid, state, on, setText, num } from '../core.js';
import { lineChart, SERIES } from './chart.js';

const KEY = 'bench';
const KEEP = 180;            // seconds of history in the graphs
let root = null, built = false, els = {}, fpsChart = null, pingChart = null, listening = false;
const hist = [];             // [{ t, fps, ping }], one per second
let lastSample = 0;
let run = null;              // { start, fps: [], ping: [], sfps: [] } while a benchmark records
let runs = { v: 1, runs: [] };

const dbg = (f) => (f && f.game && f.game.debug) || null;

function sample(f) {
  const d = dbg(f);
  if (!d) return;
  const now = Date.now();
  if (run) {
    run.fps.push(num(d.fps));
    if (d.network) run.ping.push(num(d.network.pingMs));
    if (d.server) run.sfps.push(num(d.server.fps));
    if (now - run.start > 300000) stopRun();
  }
  if (now - lastSample < 1000) return;
  lastSample = now;
  hist.push({ t: now, fps: num(d.fps), ping: d.network ? num(d.network.pingMs) : 0 });
  while (hist.length > KEEP) hist.shift();
}

function stat(label, key, unit) {
  const v = h('span', { text: '–' });
  els[key] = v;
  return h('div', { class: 'mo-stat' }, h('div', { class: 'label', text: label }), h('div', { class: 'v' }, v, unit ? h('small', { text: unit }) : null));
}

function build() {
  built = true;
  clear(root);
  els = {};
  fpsChart = lineChart({ height: 150, color: SERIES.teal, unit: 'fps', label: 'Frames per second, last three minutes' });
  pingChart = lineChart({ height: 130, color: SERIES.blue, unit: 'ms', label: 'Ping, last three minutes' });
  const hero = h('div', { class: 'mo-stat hero' }, h('div', { class: 'label', text: 'Frames per second' }), h('div', { class: 'v' }, (els.fps = h('span', { text: '–' }))));
  els.fpsRange = h('span', { class: 'muted' });
  els.pingRange = h('span', { class: 'muted' });
  els.vramFill = h('i');
  els.vramText = h('b', { text: '–' });
  els.shard = h('span', { class: 'chip', hidden: true });
  els.benchBtn = h('button', { type: 'button', class: 'btn primary', onclick: () => (run ? stopRun() : startRun()) });
  els.benchLive = h('span', { class: 'muted' });
  els.benchList = h('div', { class: 'mo-rows' });
  root.append(h('div', { class: 'cols' },
    h('div', { class: 'c7 stack' },
      h('div', { class: 'card stack' }, h('h3', null, 'Your PC', els.shard),
        h('div', { class: 'mo-stats' }, hero, stat('Frame time', 'ft', 'ms'), stat('Game thread', 'main', 'ms'), stat('Render thread', 'render', 'ms'), stat('Graphics card', 'gpu', 'ms')),
        h('div', { class: 'meter' }, h('div', { class: 'row' }, h('span', { text: 'Video memory' }), els.vramText), h('div', { class: 'bar' }, els.vramFill))),
      h('div', { class: 'card' }, h('h3', null, 'Frames per second', h('span', { class: 'right' }, els.fpsRange)), fpsChart.el)),
    h('div', { class: 'c5 stack' },
      h('div', { class: 'card stack' }, h('h3', { text: 'Connection and server' }),
        h('div', { class: 'mo-stats' }, stat('Ping', 'ping', 'ms'), stat('Packet loss', 'loss', '%'), stat('Download', 'down', 'kbit/s'), stat('Upload', 'up', 'kbit/s'), stat('Server rate', 'sfps', 'fps'), stat('Server hitches', 'hitch', ''))),
      h('div', { class: 'card' }, h('h3', null, 'Ping', h('span', { class: 'right' }, els.pingRange)), pingChart.el),
      h('div', { class: 'card stack' }, h('h3', { text: 'Benchmark' }),
        h('p', { class: 'muted', text: 'Record a stretch of play (up to five minutes) to compare graphics settings or places: average, lowest and the slowest 1% of frames.' }),
        h('div', { class: 'row wrap' }, els.benchBtn, els.benchLive),
        els.benchList))));
  drawBench();
}

function range(list, unit, digits = 0) {
  if (list.length < 2) return '';
  const lo = Math.min(...list), hi = Math.max(...list), avg = list.reduce((a, b) => a + b, 0) / list.length;
  return `low ${lo.toFixed(digits)} · average ${avg.toFixed(digits)} · high ${hi.toFixed(digits)} ${unit}`;
}

function update(f) {
  const d = dbg(f);
  if (!d) {
    if (built || !root.firstChild) {
      built = false;
      clear(root);
      const link = state.status && state.status.link;
      root.append(h('div', { class: 'card wait-card' }, h('h2', { text: 'No performance figures yet' }),
        h('p', { class: 'muted', text: link && link.state === 'live' ? 'The game is connected but is not sending its debug figures.' : 'The game is not connected right now.' }),
        h('ol', { class: 'steps' },
          h('li', { text: 'In Star Citizen open Options, then “Comms, FOIP, VR & Head Tracking”.' }),
          h('li', { text: 'Set “Game Telemetry Debug Info” to Yes (Game Telemetry itself must be on too).' }),
          h('li', { text: 'Come back here: frame rate, ping and server figures appear within a second.' }))));
    }
    return;
  }
  if (!built) build();
  const n = (v, digits = 0) => (v === undefined || v === null ? '–' : Number(v).toFixed(digits));
  setText(els.fps, n(d.fps));
  setText(els.ft, n(d.frameTimeMs, 1));
  setText(els.main, n(d.mainThreadMs, 1));
  setText(els.render, n(d.renderThreadMs, 1));
  setText(els.gpu, d.gpuMs === undefined || d.gpuMs === null ? '–' : n(d.gpuMs, 1));
  const v = d.vram || {};
  const ratio = v.budgetMb ? num(v.usedMb) / num(v.budgetMb) : 0;
  els.vramFill.style.width = Math.min(100, ratio * 100).toFixed(1) + '%';
  els.vramFill.parentNode.className = 'bar ' + (ratio > 0.97 ? 'bad' : ratio > 0.88 ? 'warn' : '');
  setText(els.vramText, v.budgetMb ? `${fmt.num(num(v.usedMb) / 1024, 1)} of ${fmt.num(num(v.budgetMb) / 1024, 1)} GB` : '–');
  const net = d.network || {}, srv = d.server || {};
  setText(els.ping, n(net.pingMs));
  setText(els.loss, n(net.packetLossPercent, 1));
  setText(els.down, n(num(net.bitsPerSecondIn) / 1000));
  setText(els.up, n(num(net.bitsPerSecondOut) / 1000));
  setText(els.sfps, n(srv.fps));
  setText(els.hitch, n(srv.hitchCount));
  els.shard.hidden = !(d.shardName || d.shardId);
  setText(els.shard, d.shardName || d.shardId || '');
  if (run) setText(els.benchLive, `Recording… ${fmt.dur((Date.now() - run.start) / 1000)} · ${run.fps.length} samples`);
}
let lastChart = 0;
function updateCharts() {
  if (!built || Date.now() - lastChart < 1000) return;
  lastChart = Date.now();
  fpsChart.set(hist.map((x) => ({ t: x.t, v: x.fps })));
  pingChart.set(hist.map((x) => ({ t: x.t, v: x.ping })));
  setText(els.fpsRange, range(hist.map((x) => x.fps), 'fps'));
  setText(els.pingRange, range(hist.map((x) => x.ping), 'ms'));
}

function startRun() {
  if (!dbg(state.frame)) { toast('No performance figures to record yet.', 'bad'); return; }
  run = { start: Date.now(), fps: [], ping: [], sfps: [] };
  drawBench();
}
async function stopRun() {
  const r = run;
  run = null;
  drawBench();
  if (!r || r.fps.length < 10) { toast('That was too short to measure.', 'bad'); return; }
  const sorted = r.fps.slice().sort((a, b) => a - b);
  const avg = (l) => (l.length ? l.reduce((a, b) => a + b, 0) / l.length : 0);
  const lowN = Math.max(1, Math.round(sorted.length / 100));
  const st = state.frame && state.frame.actor && state.frame.actor.state;
  const hier = (st && st.location && st.location.hierarchy) || [];
  const res = {
    id: uid(), at: Date.now(), secs: Math.round((Date.now() - r.start) / 1000), avg: avg(r.fps), min: sorted[0], max: sorted[sorted.length - 1],
    low1: avg(sorted.slice(0, lowN)), ping: avg(r.ping), sfps: avg(r.sfps), where: hier.length ? hier[hier.length - 1].displayName || '' : '', label: '',
  };
  const v = await formSheet({
    title: 'Benchmark result',
    note: `Average ${res.avg.toFixed(0)} fps · lowest ${res.min.toFixed(0)} · slowest 1% ${res.low1.toFixed(0)} · over ${fmt.dur(res.secs)}`,
    fields: [{ key: 'label', label: 'Name this run (optional)', placeholder: 'e.g. High settings, DLSS quality', max: 50 }],
    okLabel: 'Keep', extraActions: [],
  });
  if (!v) return;
  res.label = v.label || '';
  saved.update(KEY, { v: 1, runs: [] }, (d) => { d.runs = Array.isArray(d.runs) ? d.runs : []; d.runs.unshift(res); d.runs = d.runs.slice(0, 20); return d; }).catch((e) => toast(e.message, 'bad'));
}
function drawBench() {
  if (!els.benchBtn) return;
  setText(els.benchBtn, run ? 'Stop and show result' : 'Start recording');
  els.benchBtn.className = 'btn ' + (run ? 'danger' : 'primary');
  if (!run) setText(els.benchLive, '');
  clear(els.benchList);
  for (const r of runs.runs) {
    els.benchList.append(h('div', { class: 'mo-row' },
      h('div', { class: 'grow' }, h('div', { class: 't', text: r.label || 'Benchmark' }),
        h('div', { class: 's', text: [fmt.dayTime(r.at), fmt.dur(r.secs), r.where, r.ping ? `ping ${Math.round(r.ping)} ms` : null].filter(Boolean).join(' · ') })),
      h('div', { class: 'num' }, `${Math.round(r.avg)} fps`, h('small', { text: `lowest ${Math.round(r.min)} · 1% ${Math.round(r.low1)}` })),
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Delete result', text: '✕', onclick: () => saved.update(KEY, { v: 1, runs: [] }, (d) => { d.runs = (d.runs || []).filter((x) => x.id !== r.id); return d; }) })));
  }
}

export default {
  id: 'perf',
  title: 'Performance',
  blurb: 'Frame rate, video memory, ping and server health, with a benchmark.',
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 18a8.5 8.5 0 1 1 16 0"/><path d="M12 14l4-5"/><circle cx="12" cy="14.5" r="1.2"/></svg>',
  hint() { const d = dbg(state.frame); return d ? Math.round(num(d.fps)) + ' fps' : ''; },
  mount(el) {
    root = el;
    if (!listening) { listening = true; on('frame', sample); }
    saved.watch(KEY, { v: 1, runs: [] }, (v) => { runs = v && Array.isArray(v.runs) ? v : { v: 1, runs: [] }; drawBench(); });
    update(state.frame);
  },
  show() { update(state.frame); lastChart = 0; updateCharts(); },
  onFrame(f) { update(f); updateCharts(); },
};
