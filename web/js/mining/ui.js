// Small pieces the mining screens share: the on-screen number pad, tier and
// family chips, share bars and plain-word summaries of what gear does.
import { h, clear, fmt, openSheet, toast } from '../core.js';
import { TIER_LABEL, FAMILY } from './data.js';
import { miningPowerFactor, extractionPowerFactor } from './model.js';

export function tierChip(tier) {
  if (!tier) return null;
  return h('span', { class: 'chip mn-tier mn-t-' + tier, text: TIER_LABEL[tier] || tier });
}
export function tierDot(tier) { return h('i', { class: 'mn-dot mn-t-' + (tier || 'none') }); }
export function familyChip(family) { return h('span', { class: 'chip', text: (FAMILY[family] || {}).label || family }); }

// 0.123 -> "12%", 0.0123 -> "1.2%", 0.00123 -> "0.1%"
export function sharePct(r) {
  if (r === null || r === undefined || isNaN(r)) return '–';
  const p = r * 100;
  if (p >= 10) return Math.round(p) + '%';
  if (p >= 0.95) return p.toFixed(1).replace(/\.0$/, '') + '%';
  if (p > 0 && p < 0.1) return 'under 0.1%';
  return p.toFixed(1) + '%';
}
// 25 -> "+25%", -15.5 -> "−15.5%"
export function signed(p, digits = 1) {
  const v = Math.round(p * 10 ** digits) / 10 ** digits;
  return (v > 0 ? '+' : v < 0 ? '−' : '') + String(Math.abs(v)) + '%';
}
// factor 0.7 -> "−30%"
export function factorText(f) { return signed((f - 1) * 100); }
export function kg(n) { return fmt.int(n) + ' kg'; }
export function scuText(n) {
  if (n === null || n === undefined || isNaN(n)) return '–';
  const v = Math.round(n * 100) / 100;
  return v.toLocaleString('en-US', { maximumFractionDigits: 2 }) + ' SCU';
}

// A row with a label, a bar and a percentage. Tappable when onClick is given.
export function shareRow(label, ratio, opts = {}) {
  const fill = h('i');
  fill.style.width = Math.max(1.5, Math.min(100, (ratio || 0) * 100 * (opts.scale || 1))).toFixed(1) + '%';
  const kids = [
    h('div', { class: 'mn-share-top' }, opts.dot || null, h('span', { class: 'grow ell', text: label }), opts.tag || null, h('b', { text: opts.text || sharePct(ratio) })),
    h('div', { class: 'bar' + (opts.level ? ' ' + opts.level : '') }, fill),
    opts.sub ? h('div', { class: 'fine', text: opts.sub }) : null,
  ];
  return opts.onClick ? h('button', { type: 'button', class: 'mn-share', onclick: opts.onClick }, kids) : h('div', { class: 'mn-share' }, kids);
}

// A row of choices where one is picked. Wraps onto more lines when it has to.
export function opts(options, current, onPick) {
  const el = h('div', { class: 'mn-opts' });
  const draw = (cur) => {
    clear(el);
    for (const o of options) {
      el.append(h('button', { type: 'button', class: o.id === cur ? 'on' : '', text: o.label, dataset: { opt: String(o.id) }, onclick: () => { draw(o.id); onPick(o.id); } }));
    }
  };
  draw(current);
  return { el, set: draw };
}
// 20.45 -> "20.45", 1000 -> "1,000"
export function plain(n) {
  if (n === null || n === undefined || isNaN(n)) return '–';
  return Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
}

// ---- number pad ---------------------------------------------------------------
// keys: digits, '.', 'back', 'clear'. onKey gets one of those.
export function numpad(onKey, opts = {}) {
  const el = h('div', { class: 'mn-pad' + (opts.compact ? ' compact' : '') });
  const keys = ['7', '8', '9', '4', '5', '6', '1', '2', '3', opts.dot ? '.' : 'clear', '0', 'back'];
  const words = { back: '⌫', clear: 'Clear' };
  for (const k of keys) {
    el.append(h('button', {
      type: 'button', class: 'mn-key' + (k === 'clear' ? ' word' : ''), text: words[k] || k,
      'aria-label': k === 'back' ? 'Delete' : k === 'clear' ? 'Clear' : k, dataset: { key: k }, onclick: () => onKey(k),
    }));
  }
  return el;
}
// Applies one pad key to a string of digits.
export function typeKey(text, key, opts = {}) {
  const max = opts.max || 9;
  if (key === 'clear') return '';
  if (key === 'back') return text.slice(0, -1);
  if (key === '.') return !opts.decimals || text.includes('.') ? text : (text || '0') + '.';
  if (!/^\d$/.test(key)) return text;
  if (text === '0') text = '';
  const dot = text.indexOf('.');
  if (dot >= 0 && text.length - dot - 1 >= (opts.decimals || 0)) return text;
  if (text.replace('.', '').length >= max) return text;
  return text + key;
}
export function groupDigits(text) {
  if (!text) return '';
  const [a, b] = text.split('.');
  const g = a.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return b === undefined ? g : g + '.' + b;
}

// numberSheet asks for one number with the on-screen pad.
// Resolves to a number, or null when cancelled. An empty entry gives 0 if
// allowEmpty is set.
export function numberSheet({ title, label, value, unit = '', decimals = 0, max = 9, hint, okLabel = 'Done', allowEmpty = false }) {
  return new Promise((resolve) => {
    let text = value === null || value === undefined || value === '' || Number(value) === 0 ? '' : String(Math.round(Number(value) * 10 ** decimals) / 10 ** decimals);
    let fresh = true, done = false;
    const out = h('div', { class: 'mn-display' });
    const draw = () => {
      clear(out);
      out.append(h('span', { class: text ? '' : 'dim', text: text ? groupDigits(text) : '0' }), unit ? h('small', { text: unit }) : null);
    };
    const pad = numpad((k) => {
      if (fresh && /^\d$/.test(k)) text = '';
      fresh = false;
      text = typeKey(text, k, { decimals, max });
      draw();
    }, { dot: decimals > 0 });
    const body = [label ? h('div', { class: 'label', text: label }) : null, out, pad, hint ? h('p', { class: 'fine', text: hint }) : null];
    openSheet({
      title, body,
      actions: [
        { label: 'Cancel', kind: 'ghost' },
        { label: okLabel, kind: 'primary', onClick: () => {
          if (!text && !allowEmpty) { toast('Type a number first.', 'bad'); return false; }
          done = true; resolve(Number(text) || 0);
        } },
      ],
      onClose: () => { if (!done) resolve(null); },
    });
    draw();
  });
}

// ---- what a piece of gear does, in words ----------------------------------------
// item: a laser, module or gadget record. Returns short phrases.
export function effects(item, kind) {
  const m = (item && item.mods) || {};
  const out = [];
  if (kind !== 'laser') {
    const pf = miningPowerFactor(item);
    if (pf !== 1) out.push('Laser power ' + factorText(pf));
    const ef = extractionPowerFactor(item);
    if (ef !== 1) out.push('Extraction power ' + factorText(ef));
  }
  if (m.res) out.push('Resistance ' + signed(m.res));
  if (m.inst) out.push('Instability ' + signed(m.inst));
  if (m.win) out.push('Charge window ' + signed(m.win));
  if (m.rate) out.push('Charge rate ' + signed(m.rate));
  if (m.over) out.push('Overcharge ' + signed(m.over));
  if (m.shatter) out.push('Shatter damage ' + signed(m.shatter));
  if (m.cluster) out.push('Cluster ' + signed(m.cluster));
  // For modules the game files give the share of inert material that is filtered out (FLTR: 20), so it reads as −20%.
  if (kind !== 'laser' && m.inert) out.push('Inert material ' + signed(-m.inert));
  if (item && item.active) out.push(`${item.uses || '?'} uses, ${item.secs || '?'} s each`);
  return out;
}
export function effectText(item, kind) { return effects(item, kind).join(' · '); }
