// Where to buy: which shops sell a ship or a ship component, and the price.
// The game does not report this, so the helper fetches it from UEX
// (uexcorp.space), a price list kept up by players, when you ask it to, and
// keeps the answer on the PC. Shared by the Ships and Best components tools.
import { h, api, fmt, toast } from '../core.js';

let doc = null, loading = null;
const bars = new Set();

const norm = (s) => String(s || '').toLowerCase().split(/\s+/).filter(Boolean).join(' ');

export function loadShops() {
  if (!loading) loading = api('/api/shops').then((d) => { doc = d; paintBars(); return d; }).catch(() => { loading = null; return null; });
  return loading;
}
export const haveShops = () => !!(doc && doc.have);

// offers('items' | 'ships', name) -> null when no price list has been fetched,
// else [{ shop, where, system, price }], cheapest first (empty: not sold).
// Our ship names start with the maker; UEX leaves it off.
export function offers(kind, name) {
  if (!haveShops()) return null;
  const table = doc[kind] || {};
  const words = norm(name).split(' ');
  let list = null;
  for (let i = 0; i < (kind === 'ships' ? Math.min(3, words.length) : 1) && !list; i++) list = table[words.slice(i).join(' ')];
  return (list || []).map(([id, price]) => {
    const p = (doc.places || {})[String(id)] || ['Unknown shop', '', ''];
    return { shop: p[0], where: p[1], system: p[2], price };
  });
}
export function cheapest(kind, name) {
  const o = offers(kind, name);
  return o === null ? null : o.length ? o[0].price : 0;
}

// The "where to buy" block for a detail sheet.
export function offersBlock(kind, name) {
  const o = offers(kind, name);
  const box = h('div', null, h('h4', { text: 'Where to buy' }));
  if (o === null) {
    box.append(h('p', { class: 'muted', text: 'No shop prices on this PC yet. Use “Get shop prices” on this tool’s main page.' }));
  } else if (!o.length) {
    box.append(h('p', { class: 'muted', text: kind === 'ships'
      ? 'No shop is listed as selling this for aUEC. It may be pledge-only, a reward, or not for sale in the game yet.'
      : 'No shop is listed as selling this. It may only come fitted to a ship, as loot, or from a blueprint.' }));
  } else {
    const rows = h('div', { class: 'mo-rows' });
    for (const x of o) {
      rows.append(h('div', { class: 'mo-row' },
        h('div', { class: 'grow' }, h('div', { class: 't', text: x.shop }), h('div', { class: 's', text: [x.where, x.system].filter(Boolean).join(' · ') })),
        h('div', { class: 'num' }, fmt.int(x.price), h('small', { text: 'aUEC' }))));
    }
    box.append(rows, h('p', { class: 'fine', text: `Prices reported by players to UEX, fetched ${age()}. Stock and prices in your game may differ.` }));
  }
  return box;
}

function age() {
  if (!haveShops()) return '';
  const hours = (Date.now() - doc.at) / 3600000;
  return hours < 1 ? 'less than an hour ago' : hours < 36 ? Math.round(hours) + ' hours ago' : Math.round(hours / 24) + ' days ago';
}

function paintBars() { for (const b of bars) b(); }

// A strip for the top of a tool: says whether shop prices are on the PC and
// fetches them. onChange runs after a fetch so the tool can redraw.
export function shopsBar(onChange) {
  const text = h('span', { class: 'grow muted' });
  const btn = h('button', { type: 'button', class: 'btn small' });
  const el = h('div', { class: 'card mo-filter sh-bar' }, text, btn);
  const paint = () => {
    text.textContent = haveShops() ? `Shop prices from UEX, fetched ${age()}.`
      : 'Shop prices are not on this PC yet. Fetching asks uexcorp.space, a player-run price list, for its public list; nothing about you or your game is sent.';
    if (!btn.disabled) btn.textContent = haveShops() ? 'Refresh' : 'Get shop prices';
  };
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    btn.textContent = 'Fetching…';
    try {
      doc = await api('/api/shops/refresh', { method: 'POST', body: {} });
      loading = Promise.resolve(doc);
      toast('Shop prices updated', 'ok');
    } catch (e) {
      toast(e.message, 'bad');
    }
    btn.disabled = false;
    paintBars();
    if (onChange) onChange();
  });
  bars.add(paint);
  paint();
  loadShops().then(() => { if (onChange && haveShops()) onChange(); });
  return el;
}
