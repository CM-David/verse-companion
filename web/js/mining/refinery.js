// Refinery: timers for work orders, so you know when to go back for them.
// The timers are kept on the PC, so every paired tablet shows the same ones.
import { h, clear, fmt, saved, uid, toast, emit, prefs, state, openSheet, confirmSheet } from '../core.js';
import { speak } from '../alerts.js';
import { REFINING } from './data.js';
import { jobState } from './model.js';

const KEY = 'refinery';
const EMPTY = { v: 1, jobs: [] };

function clean(doc) {
  const jobs = doc && Array.isArray(doc.jobs) ? doc.jobs : [];
  return jobs.filter((j) => j && j.id && Number(j.end) > 0).map((j) => ({
    id: String(j.id), where: String(j.where || ''), method: String(j.method || ''), note: String(j.note || ''),
    start: Number(j.start) || Number(j.end), end: Number(j.end), picked: Number(j.picked) || 0,
  }));
}
function change(fn) {
  return saved.update(KEY, EMPTY, (doc) => {
    const d = doc && typeof doc === 'object' ? doc : {};
    return { ...d, v: 1, jobs: fn(clean(d)) };
  }).catch((e) => { toast('Could not save: ' + e.message, 'bad'); });
}

// ---- finished orders are announced wherever you are in the app -------------------
let jobs = [];
let started = false;
let lastBadge = -1;
const views = new Set();

function check() {
  const now = Date.now();
  const ready = jobs.filter((j) => !j.picked && now >= j.end);
  const said = new Set(prefs.get('mn.refSaid', []));
  const fresh = ready.filter((j) => !said.has(j.id));
  if (fresh.length) {
    for (const j of fresh) said.add(j.id);
    prefs.set('mn.refSaid', [...said].filter((id) => jobs.some((j) => j.id === id)).slice(-200));
    const text = fresh.length === 1 ? `Refinery order ready${fresh[0].where ? ' at ' + fresh[0].where : ''}` : `${fresh.length} refinery orders are ready`;
    toast(text, 'ok');
    // Only speak for orders that finished just now, not ones from hours ago.
    if (fresh.some((j) => now - j.end < 120000)) speak(text + '.');
  }
  if (ready.length !== lastBadge) { lastBadge = ready.length; emit('badge', { id: 'mining', n: ready.length }); }
}
export function startRefineryWatch() {
  if (started) return;
  started = true;
  saved.watch(KEY, EMPTY, (doc) => { jobs = clean(doc); check(); for (const fn of views) fn(); });
  setInterval(check, 1000);
}

// ---- the screen ---------------------------------------------------------------------
const two = (n) => String(n).padStart(2, '0');

function jobSheet(job, here) {
  return new Promise((resolve) => {
    let done = false;
    const left = job ? Math.max(0, Math.ceil((job.end - Date.now()) / 1000)) : 0;
    const where = h('input', { class: 'input', type: 'text', placeholder: 'For example the station’s name', maxlength: 60, autocomplete: 'off', value: job ? job.where : '' });
    const note = h('input', { class: 'input', type: 'text', placeholder: 'For example 24 SCU of Quantainium', maxlength: 120, autocomplete: 'off', value: job ? job.note : '' });
    const method = h('select', { class: 'select' }, h('option', { value: '', text: 'Not noted' }),
      REFINING.map((m) => h('option', { value: m.name, text: `${m.name} (${m.yield.toLowerCase()} yield, ${m.speed.toLowerCase()})`, selected: !!job && job.method === m.name })));
    const numIn = (label, max, value) => {
      const input = h('input', { class: 'input', type: 'number', inputmode: 'numeric', min: 0, max, step: 1, placeholder: '0', 'aria-label': label, value: value ? String(value) : '' });
      return { input, el: h('label', { class: 'field' }, h('span', { text: label }), input) };
    };
    const hh = numIn('Hours', 999, Math.floor(left / 3600)), mm = numIn('Minutes', 59, Math.floor((left % 3600) / 60)), ss = numIn('Seconds', 59, left % 60);
    // Places typed before, and where you are right now, one tap away.
    const known = [...new Set([here, ...jobs.map((j) => j.where), ...prefs.get('mn.refPlaces', [])].filter(Boolean))].slice(0, 6);
    const quick = known.length ? h('div', { class: 'chips' }, known.map((n) => h('button', { type: 'button', class: 'chip mn-tap' + (n === here ? ' acc' : ''), text: n === here ? `Here: ${n}` : n, onclick: () => { where.value = n; } }))) : null;
    openSheet({
      title: job ? 'Change work order' : 'New work order',
      body: [
        h('label', { class: 'field' }, h('span', { text: 'Where' }), where), quick,
        h('div', { class: 'field' }, h('span', { text: job ? 'Time still to go' : 'Time to finish, as the refinery terminal shows it' }), h('div', { class: 'mn-dur' }, hh.el, mm.el, ss.el)),
        h('label', { class: 'field' }, h('span', { text: 'Method' }), method),
        h('label', { class: 'field' }, h('span', { text: 'Note' }), note),
      ],
      actions: [
        { label: 'Cancel', kind: 'ghost' },
        { label: job ? 'Save' : 'Start timer', kind: 'primary', onClick: () => {
          const secs = (Math.max(0, Math.floor(Number(hh.input.value) || 0)) * 3600) + (Math.max(0, Math.floor(Number(mm.input.value) || 0)) * 60) + Math.max(0, Math.floor(Number(ss.input.value) || 0));
          if (!job && secs <= 0) { toast('Type how long the refinery says it will take.', 'bad'); return false; }
          done = true;
          resolve({ where: where.value.trim(), note: note.value.trim(), method: method.value, secs });
        } },
      ],
      onClose: () => { if (!done) resolve(null); },
    });
  });
}

export function createRefinery(env) {
  const box = h('div', { class: 'stack' });
  let timer = 0;
  let shownReady = -1;
  const live = new Map(); // job id -> { time, fill, bar }
  let here = '';

  async function add() {
    const v = await jobSheet(null, here);
    if (!v) return;
    const now = Date.now();
    if (v.where) prefs.set('mn.refPlaces', [...new Set([v.where, ...prefs.get('mn.refPlaces', [])])].slice(0, 8));
    await change((l) => [...l, { id: uid(), where: v.where, method: v.method, note: v.note, start: now, end: now + v.secs * 1000, picked: 0 }]);
    toast('Timer started', 'ok');
  }
  async function edit(job) {
    const v = await jobSheet(job, here);
    if (!v) return;
    const now = Date.now();
    await change((l) => l.map((j) => (j.id === job.id ? { ...j, where: v.where, method: v.method, note: v.note, end: now + v.secs * 1000, start: Math.min(j.start, now) } : j)));
  }
  async function remove(job) {
    if (!(await confirmSheet('Remove work order', `Remove the timer${job.where ? ' for ' + job.where : ''}?`, 'Remove', true))) return;
    await change((l) => l.filter((j) => j.id !== job.id));
  }
  const pick = (job, on) => change((l) => l.map((j) => (j.id === job.id ? { ...j, picked: on ? Date.now() : 0 } : j)));

  const title = (j) => j.where || 'Refinery order';
  const subOf = (j) => [j.method, j.note].filter(Boolean).join(' · ');

  function draw() {
    const now = Date.now();
    clear(box);
    live.clear();
    const running = jobs.filter((j) => !j.picked && now < j.end).sort((a, b) => a.end - b.end);
    const ready = jobs.filter((j) => !j.picked && now >= j.end).sort((a, b) => a.end - b.end);
    const picked = jobs.filter((j) => j.picked).sort((a, b) => b.picked - a.picked);
    shownReady = ready.length;

    const card = h('div', { class: 'card stack' },
      h('h3', { style: { marginBottom: 0 } }, 'Work orders', h('span', { class: 'right', text: jobs.length ? [running.length ? `${running.length} running` : '', ready.length ? `${ready.length} ready` : ''].filter(Boolean).join(' · ') : '' })));
    if (!running.length && !ready.length) {
      card.append(h('div', { class: 'empty' }, h('b', { text: 'No work orders running' }),
        'When you hand ore to a refinery, start a timer here with the time the terminal shows. You get a message when it is done, on any screen of this app.'));
    }
    for (const j of ready) {
      card.append(h('div', { class: 'mn-job ready', dataset: { job: j.id } },
        h('div', { class: 'row wrap' }, h('div', { class: 'grow' }, h('div', { class: 'mid', text: title(j) }), subOf(j) ? h('div', { class: 'muted', text: subOf(j) }) : null),
          h('span', { class: 'chip ok', text: 'Ready to collect' })),
        h('div', { class: 'row wrap between' }, h('span', { class: 'muted', text: `Finished ${fmt.ago(j.end)} (${fmt.dayTime(j.end)})` }),
          h('div', { class: 'row' },
            h('button', { class: 'btn mn-sm ghost', type: 'button', text: 'Remove', onclick: () => remove(j) }),
            h('button', { class: 'btn mn-sm primary', type: 'button', text: 'Collected', dataset: { role: 'collect' }, onclick: () => pick(j, true) })))));
    }
    for (const j of running) {
      const time = h('div', { class: 'mn-time' });
      const fill = h('i');
      card.append(h('div', { class: 'mn-job', dataset: { job: j.id } },
        h('div', { class: 'row wrap' }, h('div', { class: 'grow' }, h('div', { class: 'mid', text: title(j) }), subOf(j) ? h('div', { class: 'muted', text: subOf(j) }) : null), time),
        h('div', { class: 'bar thick' }, fill),
        h('div', { class: 'row wrap between' }, h('span', { class: 'muted', text: `Ready ${fmt.dayTime(j.end)}` }),
          h('div', { class: 'row' },
            h('button', { class: 'btn mn-sm ghost', type: 'button', text: 'Remove', onclick: () => remove(j) }),
            h('button', { class: 'btn mn-sm', type: 'button', text: 'Change', onclick: () => edit(j) })))));
      live.set(j.id, { job: j, time, fill });
    }
    card.append(h('div', { class: 'row wrap' }, h('button', { class: 'btn primary', type: 'button', text: '+ New work order', dataset: { role: 'add-job' }, onclick: add })));
    box.append(card);

    if (picked.length) {
      const list = h('div', { class: 'list' });
      for (const j of picked.slice(0, 20)) {
        list.append(h('div', { class: 'item', dataset: { job: j.id } },
          h('div', { class: 'grow' }, h('div', { class: 't', text: title(j) }), h('div', { class: 's', text: [subOf(j), 'collected ' + fmt.ago(j.picked)].filter(Boolean).join(' · ') })),
          h('button', { class: 'btn mn-sm ghost', type: 'button', text: 'Not yet', onclick: () => pick(j, false) })));
      }
      box.append(h('div', { class: 'card stack' },
        h('h3', { style: { marginBottom: 0 } }, 'Collected', h('span', { class: 'right' }, h('button', { class: 'btn mn-sm ghost', type: 'button', text: 'Clear list', onclick: () => change((l) => l.filter((j) => !j.picked)) }))),
        list));
    }
    drawTimes();
  }

  function drawTimes() {
    const now = Date.now();
    for (const { job, time, fill } of live.values()) {
      const s = jobState(job, now);
      const text = fmt.dur(s.left / 1000);
      if (time.textContent !== text) time.textContent = text;
      fill.style.width = (s.ratio * 100).toFixed(1) + '%';
    }
    // A timer ran out (or another tablet changed something): rebuild the list.
    if (jobs.filter((j) => !j.picked && now >= j.end).length !== shownReady) draw();
  }

  const methods = h('div', { class: 'card stack' },
    h('h3', { style: { marginBottom: 0 }, text: 'Refining methods' }),
    h('div', { class: 'scroll-x' }, h('table', { class: 'table' },
      h('thead', null, h('tr', null, h('th', { text: 'Method' }), h('th', { text: 'Yield' }), h('th', { text: 'Cost' }), h('th', { text: 'Speed' }))),
      h('tbody', null, REFINING.map((m) => h('tr', null, h('td', null, h('b', { text: m.name })),
        h('td', { class: m.yield === 'High' ? 'ok-t' : m.yield === 'Low' ? 'warn-t' : '', text: m.yield }),
        h('td', { class: m.cost === 'Low' ? 'ok-t' : m.cost === 'High' ? 'warn-t' : '', text: m.cost }),
        h('td', { text: m.speed })))))),
    h('p', { class: 'fine', text: 'These are the ratings on the game’s own refinery screen. The exact time, yield and fee depend on the refinery and the ore, so read them off the terminal.' }));

  views.add(() => draw());
  startRefineryWatch();
  draw();

  return {
    el: h('div', { class: 'mn-split mn-split-wide' }, box, methods),
    show() { clearInterval(timer); timer = setInterval(drawTimes, 1000); draw(); },
    hide() { clearInterval(timer); timer = 0; },
    onFrame(f) {
      const s = f && f.actor && f.actor.state;
      const names = ((s && s.location && s.location.hierarchy) || []).map((x) => x && x.displayName).filter(Boolean);
      here = names.length > 1 ? names[names.length - 1] : '';
    },
  };
}
