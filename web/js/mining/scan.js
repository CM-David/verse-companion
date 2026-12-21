// Scan: type the number the scanner shows and see what the deposit is.
import { h, clear, fmt, prefs } from '../core.js';
import { FAMILY, FAMILY_ORDER } from './data.js';
import { decodeSignature } from './model.js';
import { numpad, typeKey, groupDigits, tierChip, tierDot, familyChip } from './ui.js';

const ENV_WORDS = { asteroid: 'asteroids', surface: 'rocks on the ground' };

export function partsTable(D, type) {
  const showChance = type.parts.some((p) => p.p < 1);
  const body = h('tbody');
  for (const p of type.parts) {
    const ore = D.findOre(p.ore);
    body.append(h('tr', null,
      h('td', null, h('span', { class: 'mn-inline' }, tierDot(ore ? ore.tierX : ''), p.ore)),
      h('td', { class: 'num', text: `${p.min}–${p.max}%` }),
      h('td', { class: 'num', text: `${p.q[0]}–${p.q[1]}` }),
      showChance ? h('td', { class: 'num', text: Math.round(p.p * 100) + '%' }) : null));
  }
  return h('table', { class: 'table mn-parts' },
    h('thead', null, h('tr', null, h('th', { text: 'Inside' }), h('th', { class: 'num', text: 'Share of the rock' }), h('th', { class: 'num', text: 'Quality' }), showChance ? h('th', { class: 'num', text: 'Chance' }) : null)),
    body);
}

export function createScan(env) {
  const { D } = env;
  let text = String(prefs.get('mn.scan', '') || '');

  const display = h('div', { class: 'mn-display' });
  const results = h('div', { class: 'stack' });
  const pad = numpad(onKey);

  function onKey(k) {
    text = typeKey(text, k, { max: 7 });
    prefs.set('mn.scan', text);
    draw();
  }
  function setValue(v) { text = String(v); prefs.set('mn.scan', text); draw(); }
  // Scrolls back up to the answer, whichever box does the scrolling.
  function reveal() { for (let n = results.parentElement; n && n !== document.body; n = n.parentElement) if (n.scrollTop) n.scrollTop = 0; }

  function matchCard(m, value) {
    const e = m.entry;
    const head = h('div', { class: 'mn-match-head' },
      h('div', { class: 'mn-count' }, h('b', { text: String(m.count) }), h('span', { text: '×' })),
      h('div', { class: 'grow' },
        h('div', { class: 'mid', text: e.name }),
        h('div', { class: 'muted', text: `${fmt.int(e.sig)} each` + (m.count > 1 ? ` · ${m.count} × ${fmt.int(e.sig)} = ${fmt.int(value)}` : '') })),
      h('div', { class: 'chips' }, tierChip(e.tier), familyChip(e.family)));
    const card = h('div', { class: 'card flat stack mn-match' }, head);
    if (e.family === 'ship') {
      const t = e.type;
      card.append(
        h('div', { class: 'muted', text: 'Found as ' + t.envs.map((x) => ENV_WORDS[x] || x).join(' and ') + '. The rest of each rock is worthless inert material.' }),
        h('div', { class: 'scroll-x' }, partsTable(D, t)),
        h('div', { class: 'row wrap' },
          h('button', { class: 'btn mn-sm', type: 'button', text: 'Where it spawns', onclick: () => env.go('ores', { ore: t.name }) }),
          h('button', { class: 'btn mn-sm ghost', type: 'button', text: 'Add to targets', onclick: () => env.addTarget(t.name) })));
    } else if (e.family === 'vehicle' || e.family === 'hand') {
      card.append(
        h('p', { class: 'muted', text: e.family === 'vehicle' ? 'Small gem deposits for a ground mining vehicle. All of them share this signature, so it is one of:' : 'Small gem deposits for the hand mining tool. All of them share this signature, so it is one of:' }),
        h('div', { class: 'chips' }, e.members.map((n) => h('button', { class: 'chip acc mn-tap', type: 'button', text: n, onclick: () => env.go('ores', { ore: n }) }))),
        h('p', { class: 'fine', text: 'Each deposit is 50–100% gem, quality 201–1000.' }));
    } else {
      card.append(h('p', { class: 'muted', text: e.family === 'salvage' ? 'Not a rock: this is something for a salvage ship.' : 'Not a rock: these are things you pick by hand. One of:' }));
      if (e.family === 'harvest') card.append(h('div', { class: 'chips' }, e.members.map((n) => h('span', { class: 'chip', text: n }))));
    }
    return card;
  }

  function draw() {
    clear(display).append(h('span', { class: text ? '' : 'dim', text: text ? groupDigits(text) : '0' }));
    clear(results);
    const value = Number(text) || 0;
    if (!value) {
      results.append(h('div', { class: 'card stack' },
        h('h3', { text: 'How it works' }),
        h('p', { text: 'Type the signature number your scanner shows for a contact (the RS value).' }),
        h('p', { class: 'muted', text: 'Every kind of deposit has its own base number, and a group of the same kind adds up. Four Quantainium rocks read 4 × 3,170 = 12,680.' })));
      return;
    }
    const r = decodeSignature(value, D.sigTable);
    if (r.exact.length) {
      results.append(h('div', { class: 'label', text: r.exact.length === 1 ? 'This is' : `${r.exact.length} things fit this number, fewest first` }));
      for (const m of r.exact) results.append(matchCard(m, value));
      return;
    }
    const box = h('div', { class: 'card stack' }, h('h3', { text: 'No match' }),
      h('p', { text: `Nothing in the game data reads exactly ${fmt.int(value)}.` }),
      h('p', { class: 'muted', text: text.length < 4 ? 'Signatures have at least four digits. Keep typing.' : 'Check the digits. Signatures are whole multiples of the base numbers in the table.' }));
    if (r.near.length && text.length >= 4) {
      box.append(h('div', { class: 'label', text: 'Closest' }));
      const list = h('div', { class: 'list' });
      for (const n of r.near) {
        const v = n.count * n.entry.sig;
        list.append(h('button', { class: 'item', type: 'button', onclick: () => setValue(v) },
          h('div', { class: 'grow' }, h('div', { class: 't', text: `${n.count} × ${n.entry.name}` }), h('div', { class: 's', text: `${fmt.int(v)} · ${Math.abs(n.diff)} ${n.diff > 0 ? 'less' : 'more'} than you typed` })),
          h('span', { class: 'chip', text: 'Use' })));
      }
      box.append(list);
    }
    results.append(box);
  }

  // The always-visible table of base signatures.
  const ref = h('div', { class: 'card stack' }, h('h3', { text: 'Base signatures' }));
  for (const fam of FAMILY_ORDER) {
    const entries = D.sigTable.filter((e) => e.family === fam);
    if (!entries.length) continue;
    const grid = h('div', { class: 'mn-sigs' });
    for (const e of entries) {
      const label = fam === 'ship' ? e.name : fam === 'vehicle' || fam === 'hand' ? e.members.join(', ') : fam === 'salvage' ? e.name.replace(/, or loose wreckage$/, ' / wreckage') : 'Plants, cave finds';
      grid.append(h('button', { type: 'button', class: 'mn-sig', title: e.name, onclick: () => { setValue(e.sig); reveal(); } },
        fam === 'ship' ? tierDot(e.tier) : null, h('b', { text: fmt.int(e.sig) }), h('span', { class: 'ell', text: label })));
    }
    ref.append(h('div', { class: 'label', text: FAMILY[fam].plural }), grid);
  }
  ref.append(h('p', { class: 'fine', text: `From game data ${D.meta.patch || ''}. Tap a number to see what is inside.` }));

  const entry = h('div', { class: 'card mn-entry' },
    h('div', { class: 'stack' }, h('h3', { style: { marginBottom: 0 }, text: 'Scan signature' }), display,
      h('p', { class: 'fine', text: 'Type the number from your scanner.' })),
    pad);
  const el = h('div', { class: 'mn-split' }, h('div', { class: 'stack' }, entry), h('div', { class: 'stack' }, results, ref));
  draw();

  return {
    el,
    show(arg) { if (arg && arg.value) { setValue(arg.value); reveal(); } },
    key(e) {
      if (/^\d$/.test(e.key)) onKey(e.key);
      else if (e.key === 'Backspace') onKey('back');
      else if (e.key === 'Escape' || e.key === 'Delete') onKey('clear');
      else return false;
      return true;
    },
  };
}
