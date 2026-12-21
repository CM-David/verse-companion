// Notices: what happened that concerns the player. Tapping one opens the
// thing it is about.
import { h, confirmSheet, fmt } from '../core.js';
import { state, hubDo, signedIn } from '../hub.js';
import { tap, sync, sigOf, emptyBox, button, icon } from './ui.js';

const ICON = { 'friend-request': 'users', friend: 'users', 'party-invite': 'flag', party: 'flag', beacon: 'rescue', 'lfg-ask': 'search', 'lfg-answer': 'search' };

export function noticesTab(env) {
  const list = h('div', { class: 'card' });
  const el = h('div', { class: 'so-tab so-narrow' }, list);
  let mark = null;      // the read mark when the tab was opened: newer notices stay lit during the visit
  let timer = 0;

  function open(n) {
    const r = n.ref;
    if (!r) return;
    if (r.type === 'friend') env.tab('people', r.id);
    else if (r.type === 'party') env.tab('party', r.id);
    else if (r.type === 'beacon') env.tab('beacons', r.id);
    else if (r.type === 'lfg') env.tab('groups', r.id);
    else if (r.type === 'org') env.go('org', { orgId: r.id });
    else if (r.type === 'op') env.go('org', { orgId: r.org, tab: 'ops', opId: r.id });
  }
  async function clearAll(btn) {
    if (!(await confirmSheet('Clear all notices?', 'The list is emptied. Nothing else changes.', 'Clear', true))) return;
    tap(btn, () => hubDo('notice.clear'));
  }
  // Notices count as read once they have been on screen for a moment.
  function markSoon() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const n = state().notices;
      if (env.showing('notices') && signedIn() && n && n.unread > 0) hubDo('notice.read').catch(() => {});
    }, 1500);
  }

  function refresh() {
    const n = state().notices || { items: [], read: 0, unread: 0 };
    if (mark === null) mark = n.read || 0;
    const items = n.items || [];
    sync(list, sigOf(items, mark, Math.floor(Date.now() / 60000)), () => [
      h('h3', null, 'Notices', items.length ? h('span', { class: 'right' }, button('Clear all', 'ghost small', clearAll)) : null),
      items.length ? h('div', { class: 'so-list' }, items.map((it) => {
        const inner = [h('span', { class: 'so-bigico' + (it.id > mark ? ' new' : '') }, icon(ICON[it.kind] || (String(it.kind).startsWith('org') ? 'escort' : 'bell'))),
          h('span', { class: 'grow so-who' }, h('span', { class: 'so-wrap', text: it.text }), h('span', { class: 's', text: fmt.ago(it.at) })),
          it.id > mark ? h('span', { class: 'chip acc', text: 'New' }) : null,
          it.ref ? icon('next', 'so-next') : null];
        return it.ref ? h('button', { type: 'button', class: 'so-row so-notice' + (it.id > mark ? ' new' : ''), onclick: () => open(it) }, inner)
          : h('div', { class: 'so-row so-notice' + (it.id > mark ? ' new' : '') }, inner);
      })) : emptyBox('Nothing new', 'Friend requests, invites, answers to your beacons and news from your orgs arrive here.'),
    ]);
    if (n.unread > 0) markSoon();
  }
  return { el, refresh, shown() { markSoon(); }, hidden() { mark = null; clearTimeout(timer); } };
}
