// Org manage: the player's own membership, and (by rank) applications,
// invites, bans, settings, ranks, handing the org over and disbanding it.
import { h, confirmSheet, pickSheet, fmt, toast } from '../core.js';
import { state, hubDo } from '../hub.js';
import { tap, sync, sigOf, head, emptyBox, button, choice, field, dialog, playerRow, plural, agoText } from '../social/ui.js';
import { openPlayer } from '../social/player.js';
import { rolesDialog } from './members.js';
import { openSettings, PERMS } from './ui.js';

function ranksDialog(org) {
  const my = org.my;
  const ranks = org.ranks || [];
  const top = ranks.reduce((n, r) => Math.max(n, r.level), 0);
  const rows = [];
  const box = h('div', { class: 'og-ranks' });
  const addRow = (r, isNew) => {
    if (rows.length >= 12) { toast('An org has at most 12 ranks.'); return; }
    const isTop = !isNew && r.level === top;
    const locked = !isNew && !my.owner && r.level >= my.level;
    const row = { id: isNew ? undefined : r.id, perms: {} };
    row.name = h('input', { class: 'input', type: 'text', maxlength: 24, value: r.name || '', placeholder: 'Rank name', autocomplete: 'off', disabled: locked });
    row.level = h('input', { class: 'input', type: 'number', inputmode: 'numeric', min: 1, max: 100, value: String(r.level || ''), 'aria-label': 'Level', disabled: locked });
    const flags = PERMS.map(([k, label]) => {
      row.perms[k] = isTop || !!(r.perms && r.perms[k]);
      const fixed = locked || isTop || !my.perms[k];
      const b = choice(label, row.perms[k], () => { row.perms[k] = !row.perms[k]; b.classList.toggle('on', row.perms[k]); b.setAttribute('aria-pressed', String(row.perms[k])); });
      if (fixed) b.disabled = true;
      return b;
    });
    const rm = h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Remove this rank', disabled: locked || isTop || r.members > 0, onclick: () => { rows.splice(rows.indexOf(row), 1); row.el.remove(); } }, '✕');
    row.el = h('div', { class: 'og-rank' }, h('div', { class: 'og-rank-top' }, row.name, row.level, rm), h('div', { class: 'so-choices' }, flags),
      h('div', { class: 'fine', text: isTop ? 'The owner’s rank: always on top, always with every permission.' : isNew ? 'New rank' : plural(r.members || 0, 'member') + (r.members > 0 ? ' · move them before removing it' : '') + (locked ? ' · at or above your own rank' : '') }));
    rows.push(row);
    box.append(row.el);
  };
  for (const r of ranks) addRow(r, false);
  const lowest = ranks.reduce((n, r) => Math.min(n, r.level), 100);
  dialog({ title: 'Ranks and permissions', done: 'Ranks saved.', wide: true,
    body: [h('p', { class: 'muted', text: 'Name, then level (1 to 100: higher outranks lower). A member can only act on members ranked below them, and only hand out ranks below their own.' }),
      h('p', { class: 'fine', text: PERMS.map(([, label, what]) => `${label}: ${what.toLowerCase()}`).join(' · ') }), box,
      h('div', null, button('Add a rank', 'small', () => addRow({ name: '', level: Math.max(1, lowest - 5), perms: {} }, true), 'plus'))],
    send: ({ fail }) => {
      const out = rows.map((r) => ({ ...(r.id ? { id: r.id } : {}), name: r.name.value.trim(), level: Math.round(Number(r.level.value)), perms: r.perms }));
      if (out.some((r) => !r.name)) { fail('Every rank needs a name.'); return false; }
      if (out.some((r) => !(r.level >= 1 && r.level <= 100))) { fail('A rank’s level is a number from 1 to 100.'); return false; }
      return hubDo('org.ranks', { orgId: org.id, ranks: out });
    } });
}

export function manageTab(env) {
  const mineBox = h('div', { class: 'card' }), appsBox = h('div', { class: 'card' }), invBox = h('div', { class: 'card' }), banBox = h('div', { class: 'card' });
  const adminBox = h('div', { class: 'card' }), ownerBox = h('div', { class: 'card' });
  const el = h('div', { class: 'so-tab' }, h('div', { class: 'so-cols' }, h('div', { class: 'stack' }, mineBox, adminBox, ownerBox), h('div', { class: 'stack' }, appsBox, invBox, banBox)));

  async function leave(btn, org) {
    const my = org.my, others = (org.memberCount || 1) - 1;
    if (my.owner && others > 0) { toast('You own this org. Hand it to another member first, or disband it.', 'bad'); return; }
    if (!(await confirmSheet('Leave ' + org.name + '?', my.owner ? 'You are the last member, so the org is disbanded.' : 'You lose your rank. You can apply or be invited again later.', 'Leave', true))) return;
    tap(btn, async () => { await hubDo('org.leave', { orgId: org.id }); env.open(''); }, 'You left ' + org.name + '.');
  }
  async function handOver(org) {
    const me = state().me;
    const items = (org.members || []).filter((m) => !me || m.id !== me.id).map((m) => ({ id: m.id, title: m.handle, sub: m.rankName }));
    const it = await pickSheet({ title: 'Who takes over?', items, placeholder: 'Search members', empty: 'There is nobody else in the org.' });
    if (!it) return;
    if (!(await confirmSheet('Hand over ' + org.name + '?', `${it.title} becomes the owner with the top rank. You drop to the second-highest rank. Only they can undo this.`, 'Hand over', true))) return;
    tap(null, () => hubDo('org.transfer', { orgId: org.id, userId: it.id }), `${it.title} now owns the org.`);
  }
  function disband(org) {
    const tag = field(`Type the tag ${org.tag} to confirm`, { max: 6, caps: 'characters', plain: true });
    dialog({ title: 'Disband ' + org.name + '?', ok: 'Disband for good', kind: 'danger', done: org.name + ' was disbanded.',
      body: [h('p', { class: 'note warn', text: 'Every member is removed and told. Announcements, operations, the ledger and the fleet list are deleted. This cannot be undone.' }), tag.el],
      send: async ({ fail }) => {
        if (tag.value.toUpperCase() !== org.tag) { fail(`Type the org’s tag (${org.tag}) to confirm.`); return false; }
        await hubDo('org.disband', { orgId: org.id, confirmTag: tag.value });
        env.open('');
        return true;
      } });
  }

  function refresh(org) {
    const my = org.my || { perms: {} };
    const minute = Math.floor(Date.now() / 60000);
    const meRow = (org.members || []).find((m) => state().me && m.id === state().me.id) || { roles: my.roles, note: my.note, handle: '' };
    sync(mineBox, sigOf(org.id, my, org.memberCount), () => [
      head('My membership'),
      h('div', { class: 'chips' }, h('span', { class: 'chip acc', text: my.rankName || '?' }), my.owner ? h('span', { class: 'chip', text: 'Owner' }) : null, h('span', { class: 'chip', text: 'Joined ' + fmt.day(my.joined) })),
      h('div', { class: 'so-kv' }, h('span', { class: 'label', text: 'My roles' }), (my.roles || []).length ? h('div', { class: 'chips' }, my.roles.map((r) => h('span', { class: 'chip', text: r }))) : h('div', { class: 'muted', text: 'None yet.' })),
      my.note ? h('div', { class: 'so-kv' }, h('span', { class: 'label', text: 'My note' }), h('div', { class: 'so-wrap', text: my.note })) : null,
      h('div', { class: 'so-kv' }, h('span', { class: 'label', text: 'What my rank may do' }),
        h('div', { class: 'muted', text: PERMS.filter(([k]) => my.perms[k]).map(([, label]) => label).join(', ') || 'Read everything, answer operations, set own roles.' })),
      h('div', { class: 'so-actrow' }, button('My roles and note', '', () => rolesDialog(org, meRow, true), 'edit'), button('Leave this org', 'ghost danger', (b) => leave(b, org))),
    ]);

    adminBox.hidden = !my.perms.manage;
    if (my.perms.manage) sync(adminBox, sigOf(org.id, 'admin'), () => [head('Running the org'),
      h('div', { class: 'so-actrow' }, button('Org settings', '', () => openSettings(env.org()), 'edit'), button('Ranks and permissions', '', () => ranksDialog(env.org()), 'crown')),
      h('p', { class: 'fine', text: 'Settings: name, colour, focus, who can join, description and the message for members.' })]);

    ownerBox.hidden = !my.owner;
    if (my.owner) sync(ownerBox, sigOf(org.id, 'owner'), () => [head('Owner only'),
      h('div', { class: 'so-actrow' }, button('Hand the org over', '', () => handOver(env.org()), 'key'), button('Disband the org', 'ghost danger', () => disband(env.org()))),
    ]);

    const can = !!my.perms.members;
    appsBox.hidden = invBox.hidden = banBox.hidden = !can;
    if (!can) return;
    const apps = org.applications || [], inv = org.invites || [], bans = org.bans || [];
    sync(appsBox, sigOf(org.id, apps, minute), () => [head('Applications', apps.length ? String(apps.length) : ''),
      apps.length ? h('div', { class: 'so-list' }, apps.map((a) => playerRow(a, { sub: (a.note || 'No message') + ' · ' + agoText(a.at), onOpen: openPlayer, ref: a.id, right: [
        button('Accept', 'primary', (b) => tap(b, () => hubDo('org.application', { orgId: org.id, userId: a.id, accept: true }), `${a.handle} is in.`), 'check'),
        button('Decline', '', (b) => tap(b, () => hubDo('org.application', { orgId: org.id, userId: a.id, accept: false }), 'Application declined.'))] })))
        : emptyBox('', org.recruiting === 'apply' ? 'No open applications.' : 'This org does not take applications right now (see Org settings).')]);
    sync(invBox, sigOf(org.id, inv, minute), () => [head('Open invites', inv.length ? String(inv.length) : ''),
      inv.length ? h('div', { class: 'so-list' }, inv.map((i) => playerRow(i, { sub: `Invited by ${i.by} · ${agoText(i.at)}`, onOpen: openPlayer, right:
        button('Take back', '', (b) => tap(b, () => hubDo('org.uninvite', { orgId: org.id, userId: i.id }), 'Invite taken back.')) })))
        : emptyBox('', 'No open invites. Invite players from the Members tab.')]);
    banBox.hidden = !bans.length;
    if (bans.length) sync(banBox, sigOf(org.id, bans, minute), () => [head('Banned', String(bans.length)),
      h('div', { class: 'so-list' }, bans.map((b0) => playerRow({ id: b0.id, handle: b0.handle, display: '' }, { sub: [b0.reason, `by ${b0.by} ${agoText(b0.at)}`].filter(Boolean).join(' · '), right:
        button('Lift ban', '', (b) => tap(b, () => hubDo('org.ban', { orgId: org.id, userId: b0.id, on: false }), `${b0.handle} may apply again.`)) })))]);
  }
  return { el, refresh };
}
