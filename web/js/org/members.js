// Org members: the roster by rank, and what a member with the right rank can
// do about the members below them.
import { h, openSheet, confirmSheet, pickSheet, fmt } from '../core.js';
import { state, hubDo, nameOf } from '../hub.js';
import { tap, sync, sigOf, head, emptyBox, button, playerRow, doing, field, dialog, plural } from '../social/ui.js';
import { openPlayer } from '../social/player.js';

const ROLE_IDEAS = ['Pilot', 'Gunner', 'Miner', 'Scout', 'Medic', 'Engineer', 'Hauler', 'Trader', 'Escort', 'Salvager', 'Recruiter', 'Trainer'];

// The dialog for a member's roles and note (their own, or by someone with the members permission).
export function rolesDialog(org, m, self) {
  const roles = [0, 1, 2, 3].map((i) => field('', { max: 24, value: (m.roles || [])[i] || '', placeholder: i ? 'Another role' : 'For example: Scout' }));
  const ideas = h('div', { class: 'chips' }, ROLE_IDEAS.map((r) => h('button', { type: 'button', class: 'chip', text: r, onclick: () => {
    const free = roles.find((f) => !f.value);
    if (free && !roles.some((f) => f.value.toLowerCase() === r.toLowerCase())) free.input.value = r;
  } })));
  const note = field('Note', { max: 120, value: m.note, placeholder: self ? 'For example: weekends only' : 'A note about this member' });
  dialog({ title: self ? 'My roles in ' + org.name : 'Roles of ' + m.handle, done: 'Saved.', body: [h('div', { class: 'label', text: 'Roles (up to four)' }), h('div', { class: 'og-roles' }, roles.map((f) => f.el)), ideas, note.el],
    send: () => hubDo('org.member', { orgId: org.id, ...(self ? {} : { userId: m.id }), roles: roles.map((f) => f.value).filter(Boolean), note: note.value }) });
}

export function membersTab(env) {
  const search = h('input', { class: 'input', type: 'search', placeholder: 'Filter by name, rank or role', autocomplete: 'off', autocapitalize: 'off' });
  const summary = h('div', { class: 'chips' });
  const list = h('div', { class: 'card' });
  const bar = h('div', { class: 'so-bar' });
  const el = h('div', { class: 'so-tab' }, bar, h('div', { class: 'og-filter' }, search), summary, list);
  let last = null;
  search.addEventListener('input', () => { if (last) { list._sig = ''; refresh(last); } });

  function invite(org) {
    const s = state();
    const inOrg = new Set((org.members || []).map((m) => m.id));
    const friends = (s.friends || []).filter((f) => !inOrg.has(f.id));
    const handle = field('Handle', { max: 24, caps: 'off', plain: true, placeholder: 'Their handle on this hub' });
    const quick = friends.length ? h('div', null, h('div', { class: 'label', text: 'Or pick a friend' }), h('div', { class: 'chips so-gap' }, friends.slice(0, 30).map((f) => h('button', { type: 'button', class: 'chip', text: f.handle, onclick: () => { handle.input.value = f.handle; } })))) : null;
    dialog({ title: 'Invite to ' + org.name, ok: 'Invite', done: 'Invite sent.', body: [handle.el, quick, h('p', { class: 'fine', text: 'They get a notice and can accept under Org. A player can be in up to three orgs.' })],
      send: ({ fail }) => { if (!handle.value) { fail('Type a handle first.'); return false; } return hubDo('org.invite', { orgId: org.id, handle: handle.value }); } });
  }
  async function setRank(org, m) {
    const my = org.my;
    const ranks = (org.ranks || []).filter((r) => r.level < my.level);
    const it = await pickSheet({ title: 'Rank for ' + m.handle, items: ranks.map((r) => ({ id: r.id, title: r.name, sub: Object.keys(r.perms).filter((k) => r.perms[k]).join(', ') || 'No special permissions', tag: r.id === m.rank ? 'Now' : '' })), placeholder: 'Search ranks' });
    if (it && it.id !== m.rank) tap(null, () => hubDo('org.rank', { orgId: org.id, userId: m.id, rankId: it.id }), `${m.handle} is now ${it.title}.`);
  }
  function manage(org, m) {
    const my = org.my;
    const sh = openSheet({ title: nameOf(m), body: h('div', { class: 'so-menu' },
      h('p', { class: 'muted', text: `${m.rankName}${(m.roles || []).length ? ' · ' + m.roles.join(', ') : ''} · joined ${fmt.day(m.joined)}` }),
      button('Change rank', '', () => { sh.close(); setRank(org, m); }, 'crown'),
      button('Roles and note', '', () => { sh.close(); rolesDialog(org, m, false); }, 'edit'),
      my.owner ? button('Hand the org over to them', '', async () => {
        if (!(await confirmSheet('Hand over ' + org.name + '?', `${m.handle} becomes the owner with the top rank. You drop to the second-highest rank. Only they can undo this.`, 'Hand over', true))) return;
        sh.close();
        tap(null, () => hubDo('org.transfer', { orgId: org.id, userId: m.id }), `${m.handle} now owns the org.`);
      }, 'key') : null,
      button('Remove from the org', 'danger', async () => {
        if (!(await confirmSheet('Remove ' + m.handle + '?', 'They are told that they were removed. They can apply or be invited again.', 'Remove', true))) return;
        sh.close();
        tap(null, () => hubDo('org.kick', { orgId: org.id, userId: m.id }), `${m.handle} was removed.`);
      }, 'close'),
      button('Ban from the org', 'danger', () => {
        sh.close();
        const reason = field('Reason (optional, members with the right rank see it)', { max: 120 });
        dialog({ title: 'Ban ' + m.handle + '?', ok: 'Ban', kind: 'danger', done: `${m.handle} is banned.`, body: [h('p', { class: 'muted', text: 'They are removed and can neither apply nor be invited until the ban is lifted under Manage.' }), reason.el],
          send: () => hubDo('org.ban', { orgId: org.id, userId: m.id, on: true, reason: reason.value }) });
      }, 'block')) });
  }

  function refresh(org) {
    last = org;
    const my = org.my || { perms: {}, level: 0 };
    const ms = org.members || [];
    sync(bar, sigOf(org.id, ms.length, my.perms.members), () => [
      h('div', { class: 'grow' }, h('b', { text: plural(ms.length, 'member') }), h('div', { class: 'muted', text: `${ms.filter((m) => m.online).length} online now` })),
      my.perms.members ? button('Invite a player', 'primary', () => invite(org), 'plus') : null]);
    sync(summary, sigOf(org.id, org.ranks), () => (org.ranks || []).map((r) => h('span', { class: 'chip', text: `${r.name} ${r.members}` })));
    const q = search.value.trim().toLowerCase();
    const shown = q ? ms.filter((m) => [m.handle, m.display, m.rankName, ...(m.roles || [])].join(' ').toLowerCase().includes(q)) : ms;
    sync(list, sigOf(org.id, shown, my.level, my.perms.members, my.owner, q, Math.floor(Date.now() / 60000)), () => shown.length ? h('div', { class: 'so-list' }, shown.map((m) => {
      const mine = state().me && state().me.id === m.id;
      const right = [h('span', { class: 'chip ' + (m.owner ? 'acc' : ''), text: m.rankName })];
      if (mine) right.push(button('My roles', '', () => rolesDialog(org, m, true), 'edit'));
      else if (my.perms.members && m.level < my.level) right.push(h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Manage ' + m.handle, onclick: () => manage(org, m) }, '⋯'));
      return playerRow(m, { sub: [(m.roles || []).join(', '), m.note, m.online ? doing(m) : ''].filter(Boolean).join(' · ') || (m.online ? 'Online' : m.seen ? 'Seen ' + fmt.ago(m.seen) : 'Offline'), onOpen: openPlayer, right, cls: m.online ? '' : 'so-off', ref: m.id });
    })) : emptyBox('', 'Nobody matches that filter.'));
  }
  return { el, refresh };
}
