// Cards shared by the Flight and On Foot screens.
import { h, clear, fmt, setText, state, api, toast, num } from './core.js';

export const LINK_TEXT = {
  starting: ['Starting…', 'warn'], connecting: ['Looking for the game…', 'warn'], 'game-off': ['Game not found', 'bad'],
  'no-passphrase': ['Needs passphrase', 'bad'], 'bad-passphrase': ['Passphrase refused', 'bad'], stalled: ['No data from game', 'warn'], live: ['Live', 'ok'],
};

// A card that explains how to get the game talking to the helper.
export function linkHelp(go) {
  const title = h('h2', { text: 'Waiting for Star Citizen' });
  const detail = h('p', { class: 'muted' });
  const steps = h('ol', { class: 'steps', style: { padding: 0, margin: 0 } });
  const el = h('div', { class: 'card wait-card' }, title, detail, steps,
    h('div', { class: 'row', style: { justifyContent: 'center' } },
      h('button', { class: 'btn', type: 'button', text: 'Try again now', onclick: () => api('/api/retry', { method: 'POST' }).then(() => toast('Trying again…')).catch((e) => toast(e.message, 'bad')) }),
      h('button', { class: 'btn ghost', type: 'button', text: 'Connection settings', onclick: () => go('settings', 'connection') })));
  function update() {
    const link = state.status && state.status.link;
    const s = !state.online ? 'offline' : link ? link.state : 'starting';
    setText(title, s === 'offline' ? 'Cannot reach the helper' : s === 'live' ? 'Connected' : 'Waiting for Star Citizen');
    setText(detail, s === 'offline' ? 'The helper program on your PC is not answering. Check that its window is still open and that the tablet is on the same Wi-Fi.' : (link && link.detail) || '');
    const order = ['helper', 'game', 'pass', 'data'];
    const done = { helper: s !== 'offline', game: ['bad-passphrase', 'stalled', 'live'].includes(s), pass: ['stalled', 'live'].includes(s), data: s === 'live' };
    const text = {
      helper: 'Helper running on the PC, tablet on the same network',
      game: 'Star Citizen running with Options > Comms, FOIP, VR & Head Tracking > Game Telemetry set to Yes',
      pass: 'Passphrase accepted (read from your game profile, or pasted into Settings)',
      data: 'Game is sending data',
    };
    clear(steps);
    for (const k of order) steps.append(h('li', { class: done[k] ? 'done' : '', text: text[k] }));
  }
  update();
  return { el, update };
}

export function contractCard() {
  const title = h('div', { class: 'mid', style: { fontSize: '19px' } });
  const giver = h('div', { class: 'muted', style: { fontSize: '13.5px' } });
  const obj = h('p');
  const prog = h('div', { class: 'bar' }, h('i'));
  const meta = h('div', { class: 'row between fine' }, h('span'), h('span'));
  const body = h('div', { class: 'stack', style: { gap: '8px' } }, title, giver, obj, prog, meta);
  const none = h('p', { class: 'muted', text: 'No contract is being tracked. Track one in the mobiGlas and it shows here.' });
  const el = h('div', { class: 'card' }, h('h3', { text: 'Tracked contract' }), body, none);
  return {
    el,
    update(frame) {
      const d = frame && frame.actor && frame.actor.state && frame.actor.state.trackedContract && frame.actor.state.trackedContract.details;
      body.hidden = !d; none.hidden = !!d;
      if (!d) return;
      setText(title, d.title || 'Contract');
      setText(giver, d.giverName || '');
      setText(obj, (d.currentObjective && d.currentObjective.text) || '');
      const total = num(d.objectivesTotal), done = num(d.objectivesCompleted);
      prog.hidden = !total;
      prog.firstChild.style.width = total ? (done / total * 100) + '%' : '0';
      setText(meta.children[0], total ? `${done} of ${total} objectives` : '');
      const ends = num(d.endsAtUnixMs);
      setText(meta.children[1], ends ? 'Time left ' + fmt.dur((ends - Date.now()) / 1000) : '');
    },
  };
}

export function logCard(max = 14) {
  const list = h('div', { class: 'log' });
  const el = h('div', { class: 'card' }, h('h3', { text: 'Session log' }), list);
  let sig = '';
  return {
    el,
    update(status) {
      const log = (status && status.log) || [];
      const s = log.length + ':' + (log.length ? log[log.length - 1].t : 0);
      if (s === sig) return;
      sig = s;
      clear(list);
      if (!log.length) list.append(h('p', { class: 'muted', text: 'Nothing yet.' }));
      for (const e of log.slice(-max).reverse()) {
        list.append(h('div', null, h('time', { text: fmt.hm(e.t) }), h('span', { class: 'k-' + e.kind, text: e.text })));
      }
    },
  };
}

// A small line chart of the balance over the session.
export function sparkline() {
  const NS = 'http://www.w3.org/2000/svg';
  const el = document.createElementNS(NS, 'svg');
  el.setAttribute('class', 'spark');
  el.setAttribute('viewBox', '0 0 300 54');
  el.setAttribute('preserveAspectRatio', 'none');
  const area = document.createElementNS(NS, 'path');
  const line = document.createElementNS(NS, 'path');
  area.setAttribute('fill', 'rgba(53,208,192,.14)');
  line.setAttribute('fill', 'none'); line.setAttribute('stroke', '#35d0c0'); line.setAttribute('stroke-width', '2');
  line.setAttribute('vector-effect', 'non-scaling-stroke');
  el.append(area, line);
  let sig = '';
  return {
    el,
    update(points) {
      const s = points ? points.length + ':' + (points.length ? points[points.length - 1].v : 0) : '';
      if (s === sig) return;
      sig = s;
      if (!points || points.length < 2) { line.setAttribute('d', ''); area.setAttribute('d', ''); return; }
      const t0 = points[0].t, t1 = Math.max(points[points.length - 1].t, t0 + 1);
      let lo = Infinity, hi = -Infinity;
      for (const p of points) { lo = Math.min(lo, p.v); hi = Math.max(hi, p.v); }
      if (hi === lo) hi = lo + 1;
      let d = '';
      let lastY = 0;
      points.forEach((p, i) => {
        const x = (p.t - t0) / (t1 - t0) * 300, y = 50 - (p.v - lo) / (hi - lo) * 46;
        d += i ? ` L${x.toFixed(1)} ${lastY.toFixed(1)} L${x.toFixed(1)} ${y.toFixed(1)}` : `M${x.toFixed(1)} ${y.toFixed(1)}`;
        lastY = y;
      });
      line.setAttribute('d', d);
      area.setAttribute('d', d + ' L300 54 L0 54 Z');
    },
  };
}
