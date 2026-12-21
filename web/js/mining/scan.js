// Scan: type the number the scanner shows and see what the deposit is.
import { h, clear, fmt, prefs } from '../core.js';
import { FAMILY, FAMILY_ORDER, placeNames, spawnsAt } from './data.js';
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

  let near = null;         // the place the game says you are at, if it has spawn tables
  let readSeq = Number(prefs.get('mn.scanRead', 0)) || 0; // the last auto-read this tablet used
  let readAt = 0;          // when the number on show was read from the game's picture
  let lastNames = null;

  const display = h('div', { class: 'mn-display' });
  const results = h('div', { class: 'stack' });
  const hereBox = h('div', { hidden: true });
  const readNote = h('p', { class: 'fine acc-t', hidden: true, dataset: { role: 'auto-read' } });
  const sigLabel = (e) => (e.family === 'ship' ? e.name : e.family === 'vehicle' || e.family === 'hand' ? e.members.join(', ') : e.family === 'salvage' ? e.name.replace(/, or loose wreckage$/, ' / wreckage') : 'Plants, cave finds');
  const pad = numpad(onKey);

  function onKey(k) {
    text = typeKey(text, k, { max: 7 });
    prefs.set('mn.scan', text);
    readAt = 0;
    draw();
  }
  function setValue(v, at) { text = String(v); prefs.set('mn.scan', text); readAt = at || 0; draw(); }
  // Scrolls back up to the answer, whichever box does the scrolling.
  function reveal() { for (let n = results.parentElement; n && n !== document.body; n = n.parentElement) if (n.scrollTop) n.scrollTop = 0; }

  function matchCard(m, value) {
    const e = m.entry;
    const head = h('div', { class: 'mn-match-head' },
      h('div', { class: 'mn-count' }, h('b', { text: String(m.count) }), h('span', { text: '×' })),
      h('div', { class: 'grow' },
        h('div', { class: 'mid', text: e.name }),
        h('div', { class: 'muted', text: `${fmt.int(e.sig)} each` + (m.count > 1 ? ` · ${m.count} × ${fmt.int(e.sig)} = ${fmt.int(value)}` : '') })),
      h('div', { class: 'chips' },
        near ? h('span', { class: 'chip ' + (m.here ? 'ok' : 'off'), dataset: { here: m.here ? '1' : '0' }, text: m.here ? 'Found here' : 'Not listed here' }) : null,
        tierChip(e.tier), familyChip(e.family)));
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
    readNote.hidden = !readAt;
    if (readAt) readNote.textContent = 'Read from the game’s screen at ' + fmt.clock(readAt) + '. Check it against your scanner.';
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
      // What spawns where you are goes first; the order is otherwise kept.
      const list = r.exact.map((m) => ({ ...m, here: spawnsAt(near, m.entry) }));
      const anyHere = list.some((m) => m.here);
      if (anyHere) list.sort((a, b) => Number(b.here) - Number(a.here));
      results.append(h('div', { class: 'label', text: list.length === 1 ? 'This is' : anyHere ? `${list.length} things fit this number. What is found at ${near.name} comes first` : `${list.length} things fit this number, fewest first` }));
      for (const m of list) results.append(matchCard(m, value));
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

  const sigButton = (e) => h('button', { type: 'button', class: 'mn-sig', title: e.name, onclick: () => { setValue(e.sig); reveal(); } },
    e.family === 'ship' ? tierDot(e.tier) : null, h('b', { text: fmt.int(e.sig) }), h('span', { class: 'ell', text: sigLabel(e) }));

  // The signatures of what spawns where you are, from the live location.
  function drawHere() {
    clear(hereBox);
    hereBox.hidden = !near;
    if (!near) return;
    const card = h('div', { class: 'card stack', dataset: { role: 'here' } },
      h('div', { class: 'row wrap' }, h('h3', { class: 'grow', style: { marginBottom: 0 }, text: 'At ' + near.name }),
        h('div', { class: 'chips' }, h('span', { class: 'chip acc', text: 'You are here' }))));
    let any = false;
    for (const fam of FAMILY_ORDER) {
      const entries = D.sigTable.filter((e) => e.family === fam && spawnsAt(near, e));
      if (!entries.length) continue;
      any = true;
      card.append(h('div', { class: 'label', text: FAMILY[fam].plural }), h('div', { class: 'mn-sigs' }, entries.map(sigButton)));
    }
    if (!any) card.append(h('p', { class: 'muted', text: 'The game data lists nothing to mine here.' }));
    card.append(h('div', { class: 'row between wrap' },
      h('span', { class: 'fine', text: 'Your location comes from the game. What spawns here comes from the game data, so treat it as a guide.' }),
      h('button', { class: 'btn mn-sm ghost', type: 'button', text: 'How much of each', onclick: () => env.go('where', { place: near.id }) })));
    hereBox.append(card);
  }

  // The always-visible table of base signatures.
  const ref = h('div', { class: 'card stack' }, h('h3', { text: 'Base signatures' }));
  for (const fam of FAMILY_ORDER) {
    const entries = D.sigTable.filter((e) => e.family === fam);
    if (!entries.length) continue;
    ref.append(h('div', { class: 'label', text: FAMILY[fam].plural }), h('div', { class: 'mn-sigs' }, entries.map(sigButton)));
  }
  ref.append(h('p', { class: 'fine', text: `From game data ${D.meta.patch || ''}. Tap a number to see what is inside.` }));

  const entry = h('div', { class: 'card mn-entry' },
    h('div', { class: 'stack' }, h('h3', { style: { marginBottom: 0 }, text: 'Scan signature' }), display,
      h('p', { class: 'fine', text: 'Type the number from your scanner.' }), readNote),
    pad);
  const el = h('div', { class: 'mn-split' }, h('div', { class: 'stack' }, entry), h('div', { class: 'stack' }, results, hereBox, ref));
  draw();

  return {
    el,
    show(arg) { if (arg && arg.value) { setValue(arg.value); reveal(); } },
    // An auto-read scan (Settings > Helper) fills the number in, once. Of the
    // numbers seen next to "RS", the first that is a real signature is used.
    onStatus(s) {
      const r = s && s.scan;
      if (!r || !r.at || r.at === readSeq) return;
      const sig = (r.sigs || []).find((n) => decodeSignature(n, D.sigTable).exact.length);
      readSeq = r.at;
      prefs.set('mn.scanRead', readSeq);
      if (sig && String(sig) !== text) { setValue(sig, Date.now()); reveal(); }
    },
    // The live location only sorts and labels what is shown here.
    onFrame(f) {
      const names = placeNames(f);
      const key = names.join('|');
      if (key === lastNames) return;
      lastNames = key;
      const hit = names.length ? D.findPlace(names) : null;
      if (hit === near) return;
      near = hit;
      drawHere();
      draw();
    },
    key(e) {
      if (/^\d$/.test(e.key)) onKey(e.key);
      else if (e.key === 'Backspace') onKey('back');
      else if (e.key === 'Escape' || e.key === 'Delete') onKey('clear');
      else return false;
      return true;
    },
  };
}
