// "My list": your collection, the wish list with its combined materials, and
// blueprints the game says you received this session.
import { h, clear, fmt, saved, toast, openSheet } from '../core.js';
import { db, bpFacts, sourceText, materialsFor, amountText, howText, oreInfo, matchReceived, norm, loadMining } from './data.js';
import { isOwned, wantQty, setOwned, setWanted, sendTargets } from './store.js';
import { icon, marks, progress, stepper, isNarrow } from './ui.js';
import { openBlueprint, trackSheet, untrackSheet } from './detail.js';

// ---- received this session ---------------------------------------------------------
// Names come from the helper, which reads the game's "Received Blueprint"
// notifications out of Game.log. Nothing is marked as owned without a tap.
const got = { start: 0, names: new Map(), skipped: new Set(), first: true };   // names: normalised -> as written

// Takes the session part of a status message. Returns names that are new since last time.
export function noteReceived(session) {
  if (!session) return [];
  if (session.start && session.start !== got.start) { got.start = session.start; got.names.clear(); got.skipped.clear(); }
  const fresh = [];
  for (const name of session.blueprints || []) {
    const k = norm(name);
    if (!k || got.names.has(k)) continue;
    got.names.set(k, String(name));
    if (!got.first) fresh.push(String(name));
  }
  got.first = false;
  return fresh;
}
// Sorts the received names into: waiting for your tap, already marked, and not recognised.
export function receivedLists() {
  const waiting = [], done = [], unknown = [];
  if (!db) return { waiting, done, unknown };
  for (const [k, name] of got.names) {
    const hits = matchReceived(name);
    if (!hits.length) { unknown.push(name); continue; }
    const open = hits.filter((b) => !isOwned(b));
    if (!open.length) { done.push({ name, bps: hits }); continue; }
    if (got.skipped.has(k)) continue;
    waiting.push({ key: k, name, bps: open, sure: hits.length === 1 });
  }
  return { waiting, done, unknown };
}
export function hasReceivedNames() { return got.names.size > 0; }

// These two tabs are redrawn whole when something changes; keep the place the
// reader had scrolled to (the tab itself scrolls in landscape, the screen in portrait).
function keepScroll(el) {
  const scroller = isNarrow() ? el.closest('.screen') : el;
  const top = scroller ? scroller.scrollTop : 0;
  return () => { if (scroller && top && scroller.scrollTop !== top) scroller.scrollTop = top; };
}

export function receivedTab(env) {
  const el = h('div', { class: 'bp-pane bp-single' });
  const draw = () => {
    const { waiting, done, unknown } = receivedLists();
    const keep = keepScroll(el);
    clear(el);
    const card = h('div', { class: 'card stack' }, h('h3', { style: { marginBottom: 0 } }, 'Received this session'),
      h('p', { class: 'muted', text: 'When the game shows “Received Blueprint”, the helper on the PC picks the name out of the game’s log file and it turns up here. Nothing is marked as owned until you tap.' }));
    if (!waiting.length && !done.length && !unknown.length) {
      card.append(h('div', { class: 'empty' }, h('b', { text: 'Nothing received yet' }),
        env.demo() ? 'The demo flight does not hand out blueprints. In a real session they appear here as you earn them.' : 'Blueprints you earn while the helper is running appear here.'));
    }
    if (waiting.length) {
      const sure = waiting.filter((w) => w.sure);
      if (sure.length > 1) {
        card.append(h('button', { class: 'btn primary', type: 'button', onclick: () => { setOwned(sure.map((w) => w.bps[0].id), true); toast(`Marked ${sure.length} blueprints as owned`, 'ok'); } },
          icon('check'), `Mark all ${sure.length} as owned`));
      }
      const list = h('div', { class: 'list' });
      for (const w of waiting) {
        if (!w.sure) list.append(h('div', { class: 'fine', style: { padding: '10px 4px 0' }, text: `“${w.name}” fits more than one blueprint. Mark the right one:` }));
        for (const b of w.bps) {
          list.append(h('div', { class: 'item bp-got' },
            h('button', { class: 'grow bp-plain', type: 'button', onclick: () => openBlueprint(b, env) },
              h('div', { class: 't', text: b.n + (b.variant ? ' · ' + b.variant : '') }), h('div', { class: 's', text: bpFacts(b) })),
            h('button', { class: 'btn small primary', type: 'button', onclick: () => { setOwned([b.id], true); toast('Marked as owned', 'ok'); } }, icon('check'), 'Mark owned'),
            w.sure || b === w.bps[w.bps.length - 1] ? h('button', { class: 'btn small ghost', type: 'button', text: 'Not this', onclick: () => { got.skipped.add(w.key); env.changed(); } }) : null));
        }
      }
      card.append(list);
    }
    if (done.length) {
      const list = h('div', { class: 'list' });
      for (const d of done) {
        for (const b of d.bps) {
          list.append(h('button', { class: 'item bp-row', type: 'button', onclick: () => openBlueprint(b, env) },
            h('div', { class: 'grow' }, h('div', { class: 't ell', text: b.n }), h('div', { class: 's ell', text: 'Already in your collection' })), marks(b)));
        }
      }
      card.append(h('div', { class: 'label', text: 'Already marked' }), list);
    }
    if (unknown.length) {
      const list = h('div', { class: 'list' });
      for (const name of unknown) {
        list.append(h('div', { class: 'item' }, h('div', { class: 'grow' }, h('div', { class: 't', text: name }), h('div', { class: 's', text: 'No blueprint with this name in the data' })),
          h('button', { class: 'btn small', type: 'button', text: 'Search', onclick: () => env.browse({ q: name }) })));
      }
      card.append(h('div', { class: 'label', text: 'Not recognised' }), list);
    }
    el.append(card);
    keep();
  };
  draw();
  return { el, refresh: draw, layout() {} };
}

// ---- my list ----------------------------------------------------------------------------
export function myListTab(env) {
  const el = h('div', { class: 'bp-pane bp-single' });
  let sent = 0;            // how many of our materials are on the Mining targets list
  let stopWatch = null;

  const draw = () => {
    const keep = keepScroll(el);
    clear(el);
    const all = db.bps;
    const ownedTotal = all.reduce((n, b) => n + (isOwned(b) ? 1 : 0), 0);

    // collection
    const cats = h('div', { class: 'list' });
    for (const c of db.cats) {
      const list = all.filter((b) => b.c === c.name), own = list.reduce((n, b) => n + (isOwned(b) ? 1 : 0), 0);
      cats.append(h('button', { class: 'item bp-cat', type: 'button', onclick: () => env.browse({ cat: c.name }) },
        h('div', { class: 'grow' }, h('div', { class: 'row between' }, h('span', { class: 't', text: c.name }), h('span', { class: 's nowrap', text: `${own} of ${list.length}` })), progress(own, list.length)),
        icon('next', 'dim')));
    }
    const collection = h('div', { class: 'card stack' }, h('h3', { style: { marginBottom: 0 } }, 'Your collection'),
      h('div', { class: 'big' }, fmt.int(ownedTotal), h('small', { text: `of ${fmt.int(all.length)} blueprints` })),
      progress(ownedTotal, all.length), cats);

    // wish list
    const wanted = all.filter((b) => wantQty(b) > 0).sort((a, b) => a.rank - b.rank);
    const wish = h('div', { class: 'card stack' }, h('h3', { style: { marginBottom: 0 } }, 'Wish list', wanted.length ? h('span', { class: 'right', text: String(wanted.length) }) : null));
    if (!wanted.length) {
      wish.append(h('div', { class: 'empty' }, h('b', { text: 'Nothing on your wish list' }), 'Open a blueprint and tap “Add to wish list”. The materials for everything on the list are added up here.'),
        h('button', { class: 'btn', type: 'button', text: 'Browse blueprints', onclick: () => env.browse({}) }));
    } else {
      const list = h('div', { class: 'list' });
      for (const b of wanted) {
        const own = isOwned(b);
        list.append(h('div', { class: 'item bp-wish' },
          h('button', { class: 'grow bp-plain', type: 'button', onclick: () => openBlueprint(b, env) },
            h('div', { class: 't', text: b.n + (b.variant ? ' · ' + b.variant : '') }),
            h('div', { class: 's' }, own ? h('span', { class: 'ok-t', text: 'You have the blueprint' }) : h('span', { class: 'warn-t', text: 'Blueprint still needed' }),
              ' · ', own ? bpFacts(b) : (sourceText(b) || 'no source listed'))),
          stepper(wantQty(b), (v) => { setWanted(b.id, v); if (!v) toast('Taken off the wish list: ' + b.n); })));
      }
      wish.append(list);
    }

    // materials
    const mats = h('div', { class: 'card stack' }, h('h3', { style: { marginBottom: 0 } }, 'Materials for the wish list'));
    const { rows, choices } = materialsFor(wanted.map((b) => [b, wantQty(b)]));
    if (!rows.length) {
      mats.append(h('p', { class: 'muted', text: 'Add blueprints to the wish list to see what to mine.' }));
    } else {
      const list = h('div', { class: 'list' });
      for (const r of rows) {
        const forText = r.uses.slice(0, 3).map((u) => u.bp.n + (u.qty > 1 ? ' ×' + u.qty : '')).join(', ') + (r.uses.length > 3 ? ` and ${r.uses.length - 3} more` : '');
        list.append(h('div', { class: 'item bp-mat' },
          h('div', { class: 'grow' },
            h('div', { class: 't', text: r.name }),
            h('div', { class: 's', text: [howText(r.name), r.mq ? `quality ${r.mq} or better` : ''].filter(Boolean).join(' · ') }),
            h('div', { class: 's dim', text: 'For ' + forText })),
          h('b', { class: 'nowrap', text: amountText(r.amount, r.unit) }),
          oreInfo(r.name) ? h('button', { class: 'btn small ghost', type: 'button', 'aria-label': 'Show ' + r.name + ' in Mining', onclick: () => env.go('mining', { ore: r.sendName }) }, 'Mining', icon('next')) : null));
      }
      const send = async () => {
        const out = rows.map((r) => ({
          name: r.sendName, amount: r.amount, unit: r.unit,
          note: [r.sendName !== r.name ? 'as ' + r.name : '', r.mq ? `quality ${r.mq}+` : '',
            'for ' + r.uses.slice(0, 3).map((u) => u.bp.n + (u.qty > 1 ? ' ×' + u.qty : '')).join(', ') + (r.uses.length > 3 ? ` +${r.uses.length - 3} more` : '')].filter(Boolean).join(' · '),
        }));
        try {
          await sendTargets(out);
          const sheet = trackSheet(openSheet({
            title: 'Sent to Mining',
            body: h('p', { text: `${out.length === 1 ? 'One material is' : out.length + ' materials are'} now on your Mining targets list. Entries you added there yourself were left alone.` }),
            actions: [{ label: 'Stay here', kind: 'ghost' }, { label: 'Open Mining targets', kind: 'primary', onClick: () => env.go('mining', { tab: 'targets' }) }],
            onClose: () => untrackSheet(sheet),
          }));
        } catch (e) { toast('Could not send: ' + e.message, 'bad'); }
      };
      mats.append(list,
        h('p', { class: 'fine', text: 'Exact recipe amounts for one craft of each, times the number you want. Ore amounts are refined material; raw ore gives less than its volume after refining, so mine extra.' + (choices ? ' Where a recipe lets you choose between parts, the smallest ones are counted.' : '') }),
        h('button', { class: 'btn primary', type: 'button', onclick: send }, 'Send materials to Mining targets', icon('next')));
    }
    if (sent && !rows.length) {
      mats.append(h('button', { class: 'btn ghost', type: 'button', text: `Remove the ${sent} I sent to Mining before`, onclick: async () => { try { await sendTargets([]); toast('Removed from Mining targets', 'ok'); } catch (e) { toast(e.message, 'bad'); } } }));
    } else if (sent && rows.length) {
      mats.append(h('p', { class: 'fine', text: `${sent} of your Mining targets came from this list. Sending again replaces just those.` }));
    }

    el.append(h('div', { class: 'cols' }, h('div', { class: 'c5 stack' }, collection), h('div', { class: 'c7 stack' }, wish, mats)));
    keep();
  };

  draw();
  loadMining().then((ok) => { if (ok) draw(); });
  stopWatch = saved.watch('mine_targets', { v: 1, list: [] }, (doc) => {
    const n = ((doc && Array.isArray(doc.list) && doc.list) || []).filter((e) => e && e.src === 'blueprints').length;
    if (n !== sent) { sent = n; draw(); }
  });
  return { el, refresh: draw, layout() {}, stop() { if (stopWatch) stopWatch(); } };
}
