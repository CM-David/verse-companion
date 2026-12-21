// Shared plumbing for every screen: talking to the helper on the PC, the live
// feed, saved data, small DOM helpers, dialogs and number formatting.

export const state = {
  token: localStorage.getItem('vc.token') || '',
  info: null,     // helper facts: version, demo, canKeys…
  frame: null,    // newest telemetry frame from the game (or null)
  status: null,   // { link, session, log }
  online: false,  // is the tablet connected to the helper
};

// ---- tiny event bus --------------------------------------------------------
const listeners = new Map();
export function on(ev, fn) {
  if (!listeners.has(ev)) listeners.set(ev, new Set());
  listeners.get(ev).add(fn);
  return () => listeners.get(ev).delete(fn);
}
export function emit(ev, data) {
  const set = listeners.get(ev);
  if (!set) return;
  for (const fn of [...set]) {
    try { fn(data); } catch (e) { console.error(ev, e); }
  }
}

// ---- preferences kept on this device ---------------------------------------
export const prefs = {
  get(key, fallback) {
    try {
      const v = localStorage.getItem('vc.' + key);
      return v === null ? fallback : JSON.parse(v);
    } catch { return fallback; }
  },
  set(key, value) {
    localStorage.setItem('vc.' + key, JSON.stringify(value));
    emit('pref:' + key, value);
  },
};

// ---- helper API ------------------------------------------------------------
export async function api(path, opts = {}) {
  const headers = {};
  if (state.token) headers.Authorization = 'Bearer ' + state.token;
  let body;
  if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }
  let res;
  try {
    res = await fetch(path, { method: opts.method || (body ? 'POST' : 'GET'), headers, body });
  } catch {
    throw new Error('Cannot reach the helper on the PC. Is it still running?');
  }
  let data = null;
  try { data = await res.json(); } catch { /* no body */ }
  if (res.status === 401 && path !== '/api/pair') {
    emit('unpaired');
    throw new Error('This device is not paired.');
  }
  if (!res.ok || (data && data.ok === false)) {
    const e = new Error((data && data.error) || `The helper answered with an error (${res.status}).`);
    e.status = res.status;
    e.data = data;
    throw e;
  }
  return data;
}

// ---- live feed -------------------------------------------------------------
let es = null;
let lastPairCheck = 0;
export function connectEvents() {
  if (es) es.close();
  es = new EventSource('/api/events?token=' + encodeURIComponent(state.token));
  es.addEventListener('frame', (e) => {
    state.frame = JSON.parse(e.data);
    emit('frame', state.frame);
  });
  es.addEventListener('status', (e) => {
    state.status = JSON.parse(e.data);
    emit('status', state.status);
  });
  es.addEventListener('data', (e) => {
    for (const c of JSON.parse(e.data)) emit('data:' + c.key, c);
  });
  es.onopen = () => { state.online = true; emit('online', true); };
  es.onerror = () => {
    if (state.online) { state.online = false; emit('online', false); }
    // The browser retries by itself. If the pairing was removed it would
    // retry forever, so check now and then.
    if (Date.now() - lastPairCheck > 8000) {
      lastPairCheck = Date.now();
      api('/api/info').catch(() => {});
    }
  };
}
export function disconnectEvents() {
  if (es) es.close();
  es = null;
  state.online = false;
}

// ---- saved data (kept on the PC, shared by every paired device) -------------
const docs = new Map(); // key -> { value, rev, loading }
const queues = new Map(); // key -> the last queued update
const rewatch = new Set(); // watchers to refresh after a reconnect
let everOnline = false;
on('online', (up) => {
  if (!up) return;
  if (!everOnline) { everOnline = true; return; }
  for (const d of docs.values()) d.loading = null;
  for (const fn of [...rewatch]) fn();
});
async function loadDoc(key) {
  let d = docs.get(key);
  if (!d) { d = { value: undefined, rev: -1, loading: null }; docs.set(key, d); }
  if (!d.loading) {
    d.loading = api('/api/data/' + key).then((r) => { d.value = r.value; d.rev = r.rev; return d; })
      .catch((e) => { d.loading = null; throw e; });
  }
  return d.loading;
}
export const saved = {
  // get returns the saved value, or fallback when nothing was saved yet.
  async get(key, fallback = null) {
    const d = await loadDoc(key);
    return d.value === null || d.value === undefined ? fallback : d.value;
  },
  async set(key, value) {
    const d = docs.get(key) || { value: undefined, rev: -1, loading: null };
    docs.set(key, d);
    d.value = value;
    d.loading = Promise.resolve(d);
    const r = await api('/api/data/' + key, { method: 'PUT', body: value });
    d.rev = r.rev;
    emit('saved:' + key, value);
    return value;
  },
  // update reads the newest copy, lets fn change it, and saves it. Updates to
  // the same document run one after the other, so two in a row never work from
  // the same old copy.
  update(key, fallback, fn) {
    const run = (queues.get(key) || Promise.resolve()).catch(() => {}).then(async () => {
      const cur = await saved.get(key, fallback);
      const draft = cur === undefined ? cur : JSON.parse(JSON.stringify(cur));
      const next = fn(draft);
      return saved.set(key, next === undefined ? draft : next);
    });
    queues.set(key, run);
    return run;
  },
  // watch calls fn(value) now and again whenever the value changes, on this
  // device or another one. Returns a function that stops watching.
  watch(key, fallback, fn) {
    let stopped = false;
    const push = (v) => { if (!stopped) fn(v === null || v === undefined ? fallback : v); };
    saved.get(key, fallback).then(push).catch(() => push(fallback));
    const off1 = on('saved:' + key, push);
    const off2 = on('data:' + key, async (c) => {
      const d = docs.get(key);
      if (d && c.rev <= d.rev) return;
      if (d) d.loading = null;
      try { push(await saved.get(key, fallback)); } catch { /* offline */ }
    });
    // After the live feed reconnects, changes made meanwhile were missed:
    // read again and pass the value on if it is a newer one.
    const again = async () => {
      const before = (docs.get(key) || {}).rev;
      try { const v = await saved.get(key, fallback); if ((docs.get(key) || {}).rev !== before) push(v); } catch { /* offline */ }
    };
    rewatch.add(again);
    return () => { stopped = true; off1(); off2(); rewatch.delete(again); };
  },
};

// ---- DOM helpers -----------------------------------------------------------
// h('div', {class: 'card', onclick: fn}, 'text', childNode, [more])
export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'value') el.value = v;
      else if (k === 'checked' || k === 'disabled' || k === 'selected' || k === 'hidden') el[k] = !!v;
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  add(el, kids);
  return el;
}
function add(el, kids) {
  for (const k of kids) {
    if (k === null || k === undefined || k === false) continue;
    if (Array.isArray(k)) add(el, k);
    else el.append(k.nodeType ? k : document.createTextNode(String(k)));
  }
}
// svg turns one of our own icon strings into an element. Never pass text
// that came from outside the app.
export function svg(markup) {
  const t = document.createElement('template');
  t.innerHTML = markup.trim();
  return t.content.firstElementChild;
}
export function clear(el) { el.replaceChildren(); return el; }
export function setText(el, text) { if (el.textContent !== text) el.textContent = text; }
export function setClass(el, name, onoff) { if (el.classList.contains(name) !== !!onoff) el.classList.toggle(name, !!onoff); }

// ---- numbers and words -----------------------------------------------------
const nf = new Intl.NumberFormat('en-US');
export const fmt = {
  int(n) { return n === null || n === undefined || isNaN(n) ? '–' : nf.format(Math.round(n)); },
  num(n, digits = 1) { return n === null || n === undefined || isNaN(n) ? '–' : Number(n).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits }); },
  pct(ratio, digits = 0) { return ratio === null || ratio === undefined || isNaN(ratio) ? '–' : (ratio * 100).toFixed(digits) + '%'; },
  money(n) { return fmt.int(n); },
  short(n) {
    if (n === null || n === undefined || isNaN(n)) return '–';
    const a = Math.abs(n);
    if (a >= 1e9) return (n / 1e9).toFixed(a >= 1e10 ? 0 : 1) + 'B';
    if (a >= 1e6) return (n / 1e6).toFixed(a >= 1e7 ? 0 : 1) + 'M';
    if (a >= 1e4) return (n / 1e3).toFixed(a >= 1e5 ? 0 : 1) + 'k';
    return fmt.int(n);
  },
  dist(m) {
    if (m === null || m === undefined || isNaN(m)) return '–';
    const a = Math.abs(m);
    if (a >= 1e9) return (m / 1e9).toFixed(1) + ' Gm';
    if (a >= 1e6) return (m / 1e6).toFixed(1) + ' Mm';
    if (a >= 1e4) return (m / 1e3).toFixed(0) + ' km';
    if (a >= 1e3) return (m / 1e3).toFixed(1) + ' km';
    return Math.round(m) + ' m';
  },
  // 75 -> "1:15", 3700 -> "1:01:40"
  dur(sec) {
    if (sec === null || sec === undefined || isNaN(sec)) return '–';
    sec = Math.max(0, Math.ceil(sec));
    const hh = Math.floor(sec / 3600), mm = Math.floor((sec % 3600) / 60), ss = sec % 60;
    return hh ? `${hh}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}` : `${mm}:${String(ss).padStart(2, '0')}`;
  },
  // 5400000 ms -> "1 h 30 min"
  span(ms) {
    if (!ms || ms < 0) return '0 min';
    const m = Math.round(ms / 60000);
    if (m < 60) return m + ' min';
    const hh = Math.floor(m / 60), mm = m % 60;
    if (hh < 48) return mm ? `${hh} h ${mm} min` : `${hh} h`;
    return Math.round(hh / 24) + ' days';
  },
  clock(ms) { return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); },
  hm(ms) { const d = new Date(ms); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); },
  day(ms) { return new Date(ms).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }); },
  dayTime(ms) { return fmt.day(ms) + ', ' + fmt.clock(ms); },
  ago(ms) {
    const s = Math.max(0, (Date.now() - ms) / 1000);
    if (s < 45) return 'just now';
    if (s < 3600) return Math.round(s / 60) + ' min ago';
    if (s < 86400) return Math.round(s / 3600) + ' h ago';
    return Math.round(s / 86400) + ' d ago';
  },
};
// "ACTOR_LOCOMOTION_STATE_ON_FOOT" with prefix "ACTOR_LOCOMOTION_STATE_" -> "ON_FOOT"
export function en(value, prefix) {
  if (typeof value !== 'string') return '';
  return value.startsWith(prefix) ? value.slice(prefix.length) : value;
}
export function num(v) { const n = Number(v); return isNaN(n) ? 0 : n; }
export function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
export function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

// ---- toast -----------------------------------------------------------------
let toastTimer = 0;
export function toast(msg, kind = '') {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.className = 'toast ' + kind;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, kind === 'bad' ? 4200 : 2600);
}

// ---- sheets (dialogs) ------------------------------------------------------
// openSheet({ title, body, actions: [{label, kind, onClick, keepOpen}], wide, onClose })
export function openSheet({ title, body, actions = [], wide = false, onClose }) {
  const root = document.getElementById('sheet-root');
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    back.remove();
    if (onClose) onClose();
  };
  const foot = h('div', { class: 'sheet-foot' });
  for (const a of actions) {
    foot.append(h('button', {
      class: 'btn ' + (a.kind || ''), type: 'button', text: a.label,
      onclick: async () => {
        try {
          const r = a.onClick ? await a.onClick() : undefined;
          if (!a.keepOpen && r !== false) close();
        } catch (e) { toast(e.message, 'bad'); }
      },
    }));
  }
  const sheet = h('div', { class: 'sheet' + (wide ? ' wide' : ''), role: 'dialog', 'aria-modal': 'true' },
    h('div', { class: 'sheet-head' }, h('h2', { text: title }), h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close', text: '✕', onclick: close })),
    h('div', { class: 'sheet-body' }, body),
    actions.length ? foot : null);
  const back = h('div', { class: 'sheet-back', onclick: (e) => { if (e.target === back) close(); } }, sheet);
  root.append(back);
  return { close, el: sheet };
}

export function confirmSheet(title, message, okLabel = 'OK', danger = false) {
  return new Promise((resolve) => {
    let answered = false;
    openSheet({
      title,
      body: h('p', { text: message }),
      actions: [
        { label: 'Cancel', kind: 'ghost' },
        { label: okLabel, kind: danger ? 'danger' : 'primary', onClick: () => { answered = true; resolve(true); } },
      ],
      onClose: () => { if (!answered) resolve(false); },
    });
  });
}

// formSheet asks for a few values.
// fields: [{ key, label, type: 'text'|'number'|'textarea'|'select'|'switch'|'datetime', value, options: [{value,label}] | ['a','b'], placeholder, hint, required }]
// Resolves to an object of values, or null if cancelled.
export function formSheet({ title, fields, okLabel = 'Save', note, wide = false, extraActions = [] }) {
  return new Promise((resolve) => {
    let done = false;
    const inputs = {};
    const body = [];
    if (note) body.push(h('p', { class: 'muted', text: note }));
    for (const f of fields) {
      let input;
      if (f.type === 'select') {
        input = h('select', { class: 'select' }, (f.options || []).map((o) => {
          const v = typeof o === 'object' ? o.value : o, l = typeof o === 'object' ? o.label : o;
          return h('option', { value: v, text: l, selected: String(v) === String(f.value ?? '') });
        }));
      } else if (f.type === 'textarea') {
        input = h('textarea', { class: 'input', placeholder: f.placeholder || '', maxlength: f.max || 2000 });
        input.value = f.value || '';
      } else if (f.type === 'switch') {
        input = h('button', { type: 'button', class: 'switch' + (f.value ? ' on' : ''), onclick: () => input.classList.toggle('on') });
      } else {
        input = h('input', {
          class: 'input', type: f.type === 'number' ? 'number' : f.type === 'datetime' ? 'datetime-local' : 'text',
          inputmode: f.type === 'number' ? 'decimal' : null, placeholder: f.placeholder || '', maxlength: f.max || 200,
          autocomplete: 'off', autocapitalize: f.caps || 'sentences', step: f.step || null, min: f.min ?? null,
        });
        input.value = f.value ?? '';
      }
      inputs[f.key] = input;
      if (f.type === 'switch') {
        body.push(h('div', { class: 'setting' }, h('div', { class: 'grow' }, h('b', { text: f.label }), f.hint ? h('span', { text: f.hint }) : null), input));
      } else {
        body.push(h('label', { class: 'field' }, h('span', { text: f.label }), input, f.hint ? h('span', { class: 'fine', text: f.hint }) : null));
      }
    }
    const read = () => {
      const out = {};
      for (const f of fields) {
        const el = inputs[f.key];
        if (f.type === 'switch') out[f.key] = el.classList.contains('on');
        else if (f.type === 'number') out[f.key] = el.value === '' ? null : Number(el.value);
        else out[f.key] = el.value.trim();
        if (f.required && (out[f.key] === '' || out[f.key] === null)) {
          toast(`Please fill in “${f.label}”.`, 'bad');
          el.focus();
          return null;
        }
      }
      return out;
    };
    const sheet = openSheet({
      title, wide, body,
      actions: [
        ...extraActions.map((a) => ({ label: a.label, kind: a.kind || 'ghost', onClick: () => { done = true; resolve({ _action: a.id }); } })),
        { label: 'Cancel', kind: 'ghost' },
        { label: okLabel, kind: 'primary', onClick: () => { const v = read(); if (!v) return false; done = true; resolve(v); } },
      ],
      onClose: () => { if (!done) resolve(null); },
    });
    const first = sheet.el.querySelector('input, textarea, select');
    if (first && !('ontouchstart' in window)) first.focus();
  });
}

// pickSheet shows a searchable list and resolves to the chosen item (or null).
// items: [{ id, title, sub, group }]
// custom: true also offers the typed text itself; it resolves to { custom: true, title: text }.
export function pickSheet({ title, items, placeholder = 'Search', empty = 'Nothing matches.', custom = false }) {
  return new Promise((resolve) => {
    let done = false;
    const list = h('div', { class: 'list' });
    const search = h('input', { class: 'input', type: 'search', placeholder, autocomplete: 'off', autocapitalize: 'off' });
    const draw = () => {
      const q = search.value.trim().toLowerCase();
      clear(list);
      let lastGroup = null, shown = 0;
      const typed = search.value.trim().slice(0, 80);
      if (custom && typed && !items.some((it) => it.title.toLowerCase() === q)) {
        list.append(h('button', { class: 'item', type: 'button', onclick: () => { done = true; sheet.close(); resolve({ custom: true, title: typed }); } },
          h('div', { class: 'grow' }, h('div', { class: 't', text: `Use “${typed}”` }), h('div', { class: 's', text: 'Your own wording' }))));
      }
      for (const it of items) {
        if (q && !(it.title + ' ' + (it.sub || '') + ' ' + (it.group || '')).toLowerCase().includes(q)) continue;
        if (++shown > 250) break;
        if (it.group && it.group !== lastGroup) {
          lastGroup = it.group;
          list.append(h('div', { class: 'label', style: { padding: '12px 4px 4px' }, text: it.group }));
        }
        list.append(h('button', { class: 'item', type: 'button', onclick: () => { done = true; sheet.close(); resolve(it); } },
          h('div', { class: 'grow' }, h('div', { class: 't', text: it.title }), it.sub ? h('div', { class: 's', text: it.sub }) : null),
          it.tag ? h('span', { class: 'chip ' + (it.tagKind || ''), text: it.tag }) : null));
      }
      if (!shown && !(custom && typed)) list.append(h('div', { class: 'empty', text: empty }));
    };
    search.addEventListener('input', draw);
    const sheet = openSheet({ title, body: [search, list], onClose: () => { if (!done) resolve(null); } });
    draw();
  });
}

// Small reusable pieces -------------------------------------------------------
export function switchRow(title, hint, value, onChange) {
  const sw = h('button', { type: 'button', class: 'switch' + (value ? ' on' : ''), 'aria-pressed': String(!!value) });
  sw.addEventListener('click', () => {
    const next = !sw.classList.contains('on');
    sw.classList.toggle('on', next);
    sw.setAttribute('aria-pressed', String(next));
    onChange(next);
  });
  return h('div', { class: 'setting' }, h('div', { class: 'grow' }, h('b', { text: title }), hint ? h('span', { text: hint }) : null), sw);
}
export function meter(label) {
  const val = h('b', { text: '–' });
  const fill = h('i');
  const bar = h('div', { class: 'bar' }, fill);
  const el = h('div', { class: 'meter' }, h('div', { class: 'row' }, h('span', { text: label }), val), bar);
  return {
    el,
    // ratio 0..1; text shown on the right; level: '', 'ok', 'warn', 'bad'
    set(ratio, text, level = '') {
      fill.style.width = (clamp(ratio || 0, 0, 1) * 100).toFixed(1) + '%';
      setText(val, text);
      bar.className = 'bar ' + level;
    },
  };
}
export function subnav(tabs, current, onPick) {
  const el = h('div', { class: 'subnav' });
  const draw = (cur) => {
    clear(el);
    for (const t of tabs) {
      el.append(h('button', { type: 'button', class: t.id === cur ? 'on' : '', text: t.label, onclick: () => { draw(t.id); onPick(t.id); } }));
    }
  };
  draw(current);
  return el;
}

// ---- keep the screen awake ----------------------------------------------------
export async function setAwake(want) {
  const v = document.getElementById('awake');
  try {
    if (want) {
      if (!v.src) v.src = 'awake.mp4';
      v.hidden = false;
      v.style.cssText = 'position:fixed;width:1px;height:1px;opacity:.01;left:0;bottom:0;pointer-events:none';
      await v.play();
      if (navigator.wakeLock) navigator.wakeLock.request('screen').catch(() => {});
    } else {
      v.pause();
      v.hidden = true;
    }
    return true;
  } catch { return false; }
}

