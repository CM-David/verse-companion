// Shared pieces of the Org screens: names and choices, the org form, the
// public card of an org, and the "find or start an org" view.
//
// Like Social, nothing here reads the game: every field is typed or picked.
import { h, toast, fmt } from '../core.js';
import { hub, state, hubDo, hubAsk, emblem, nameOf } from '../hub.js';
import { tap, button, choice, field, dialog, liveSheet, put, plural, emptyBox, head, onEnter, agoText } from '../social/ui.js';
import { oneOf } from '../social/boards.js';

export const FOCUS = ['mining', 'salvage', 'trading', 'cargo', 'bounty', 'mercenary', 'security', 'exploration', 'medical', 'rescue', 'racing', 'piracy', 'industry', 'logistics', 'science', 'social', 'roleplay', 'pvp', 'pve', 'events'];
export const focusName = (f) => (f === 'pvp' ? 'PvP' : f === 'pve' ? 'PvE' : f.charAt(0).toUpperCase() + f.slice(1));
export const RECRUIT = { open: ['Open to all', 'ok'], apply: ['Apply to join', 'info'], closed: ['Invite only', 'off'] };
export const STANCE = { ally: ['Ally', 'ok'], friendly: ['Friendly', 'acc'], neutral: ['Neutral', ''], unfriendly: ['Unfriendly', 'warn'], hostile: ['Hostile', 'bad'] };
export const PERMS = [['members', 'Members', 'Accept, invite, remove, set ranks'], ['announce', 'Announcements', 'Post and remove'], ['ops', 'Operations', 'Plan and change'], ['diplomacy', 'Diplomacy', 'Set stances'], ['ledger', 'Ledger', 'Add and remove lines'], ['manage', 'Manage', 'Org settings and ranks']];
const COLORS = ['#35d0c0', '#5aa9ff', '#a78bfa', '#f87171', '#fbbf24', '#4ade80', '#f472b6', '#94a3b8'];
export const orgTitle = (o) => `[${o.tag}] ${o.name}`;
export const recruitChip = (r) => { const x = RECRUIT[r] || RECRUIT.closed; return h('span', { class: 'chip ' + x[1], text: x[0] }); };
export const stanceChip = (s, prefix = '') => { const x = STANCE[s] || ['None', 'off']; return h('span', { class: 'chip ' + x[1], text: prefix + x[0] }); };

// A row of choices where several can be on, up to max.
export function manyOf(options, start, max) {
  const on = new Set(start || []);
  const el = h('div', { class: 'so-choices' });
  const draw = () => el.replaceChildren(...options.map((o) => choice(o.label, on.has(o.value), () => {
    if (on.has(o.value)) on.delete(o.value);
    else if (on.size < max) on.add(o.value);
    else { toast(`Pick up to ${max}.`); return; }
    draw();
  })));
  draw();
  return { el, get value() { return options.map((o) => o.value).filter((v) => on.has(v)); } };
}
function colorPick(start) {
  let value = /^#[0-9a-f]{6}$/i.test(start || '') ? start.toLowerCase() : COLORS[0];
  const list = COLORS.includes(value) ? COLORS : [value, ...COLORS];
  const el = h('div', { class: 'og-swatches' });
  const draw = () => el.replaceChildren(...list.map((c) => h('button', { type: 'button', class: 'og-swatch' + (c === value ? ' on' : ''), 'aria-label': 'Colour ' + c, 'aria-pressed': String(c === value), style: { background: c }, onclick: () => { value = c; draw(); } })));
  draw();
  return { el, get value() { return value; } };
}

// The form used to start an org and to change its settings.
function orgForm(o, isNew) {
  const name = field('Name', { max: 40, value: o.name, placeholder: 'For example: Meridian Deep Works' });
  const tag = isNew ? field('Tag', { max: 6, caps: 'characters', plain: true, placeholder: 'MDW', hint: '2 to 6 letters or numbers. It cannot be changed later.' }) : null;
  const color = colorPick(o.color);
  const focus = manyOf(FOCUS.map((f) => ({ value: f, label: focusName(f) })), o.focus, 3);
  const recruiting = oneOf([{ value: 'open', label: 'Open: anyone joins' }, { value: 'apply', label: 'Players apply' }, { value: 'closed', label: 'Invite only' }], o.recruiting || 'apply');
  const about = field('About', { max: 1000, area: true, rows: 4, value: o.about, placeholder: 'What the org does, when you play, who should join' });
  const motd = isNew ? null : field('Message for members', { max: 200, value: o.motd, placeholder: 'Shown at the top of the org’s home tab' });
  return {
    nodes: [tag ? h('div', { class: 'so-two' }, name.el, tag.el) : name.el,
      h('div', { class: 'label', text: 'Colour' }), color.el,
      h('div', { class: 'label', text: 'Focus (up to three)' }), focus.el,
      h('div', { class: 'label', text: 'Who can join' }), recruiting.el,
      about.el, motd ? motd.el : null],
    read: () => ({ name: name.value, ...(tag ? { tag: tag.value.toUpperCase() } : {}), color: color.value, focus: focus.value, recruiting: recruiting.value, about: about.value, ...(motd ? { motd: motd.value } : {}) }),
  };
}
export function openCreate(onDone) {
  const f = orgForm({}, true);
  dialog({ title: 'Start an org', ok: 'Start', done: 'Org founded. You own it.', wide: true, body: f.nodes,
    send: async ({ fail }) => {
      const a = f.read();
      if (a.name.length < 3) { fail('An org name is 3 to 40 characters.'); return false; }
      if (!/^[A-Z0-9]{2,6}$/.test(a.tag)) { fail('A tag is 2 to 6 letters or numbers, such as MDW.'); return false; }
      const r = await hubDo('org.create', a);
      if (onDone) onDone(r.orgId);
      return true;
    } });
}
export function openSettings(org) {
  const f = orgForm(org, false);
  dialog({ title: 'Org settings', done: 'Saved.', wide: true, body: f.nodes, send: () => hubDo('org.set', { orgId: org.id, ...f.read() }) });
}

// ---- the public card of an org ------------------------------------------------------
function cardBits(c) {
  return h('div', { class: 'chips' },
    h('span', { class: 'chip', text: plural(c.members ?? c.memberCount ?? 0, 'member') }), recruitChip(c.recruiting),
    (c.focus || []).map((f) => h('span', { class: 'chip acc', text: focusName(f) })));
}
export function orgCardButton(c, onOpen) {
  return h('button', { type: 'button', class: 'card og-card', onclick: () => onOpen(c) }, emblem(c, 52),
    h('div', { class: 'grow' }, h('div', { class: 'og-card-name so-wrap', text: c.name }),
      h('div', { class: 'muted', text: `[${c.tag}]` + (c.mine ? ' · you are a member' : c.invited ? ' · you are invited' : c.applied ? ' · you applied' : '') }),
      cardBits(c), c.about ? h('div', { class: 'og-clamp muted', text: c.about }) : null));
}
// openOrgCard shows what anyone on the hub may see of an org, with the way in.
export function openOrgCard(orgId, env) {
  let card = null, err = '', loadedRev = -1, sheet = null;
  const load = () => {
    const rev = hub.view ? hub.view.rev : 0;
    if (rev === loadedRev) return;
    loadedRev = rev;
    hubAsk('org.view', { orgId }).then((r) => { card = r.org || null; err = card ? '' : 'That org is gone.'; }, (e) => { err = e.message; })
      .then(() => { if (sheet) { if (card) sheet.setTitle(orgTitle(card)); sheet.redraw(); } });
  };
  // An application is not part of the player's own state, so the hub sends no
  // change for it: fetch the card again by hand.
  const again = () => { loadedRev = -1; if (env.poke) env.poke(); if (sheet) sheet.redraw(); };
  const apply = () => {
    const note = field('A few words for the org (optional)', { max: 300, area: true, rows: 3, placeholder: 'What you fly, when you play' });
    dialog({ title: 'Apply to ' + card.name, ok: 'Apply', done: 'Application sent.', body: [note.el], send: async () => { await hubDo('org.apply', { orgId, note: note.value }); again(); } });
  };
  sheet = liveSheet({ title: 'Org', draw: (close) => {
    load();
    if (err) return [h('p', { class: 'note warn', text: err })];
    if (!card) return [h('p', { class: 'muted', text: 'Loading…' })];
    const c = card;
    const acts = [];
    if (c.mine) acts.push(button('Open my org', 'primary', () => { close(); env.open(c.id, 'home'); }));
    else if (c.invited) acts.push(button('Accept invite', 'primary', (b) => tap(b, async () => { await hubDo('org.inviteAnswer', { orgId, accept: true }); close(); env.open(orgId, 'home'); }, `Welcome to ${c.name}.`), 'check'),
      button('Decline', '', (b) => tap(b, async () => { await hubDo('org.inviteAnswer', { orgId, accept: false }); again(); })));
    else if (c.applied) acts.push(h('span', { class: 'chip info', text: 'You applied · waiting for an answer' }), button('Take back my application', '', (b) => tap(b, async () => { await hubDo('org.application', { orgId, withdraw: true }); again(); }, 'Application taken back.')));
    else if (c.recruiting === 'open') acts.push(button('Join', 'primary', (b) => tap(b, async () => { await hubDo('org.apply', { orgId }); close(); env.open(orgId, 'home'); }, `Welcome to ${c.name}.`), 'check'));
    else if (c.recruiting === 'apply') acts.push(button('Apply to join', 'primary', apply, 'plus'));
    else acts.push(h('span', { class: 'muted', text: 'Invite only: ask a member for an invite.' }));
    const ops = c.upcomingOps || [];
    return [
      h('div', { class: 'so-ph' }, emblem(c, 64), h('div', { class: 'grow' }, h('div', { class: 'so-ph-name', text: c.name }),
        h('div', { class: 'muted', text: `[${c.tag}]` + (c.owner ? ' · led by ' + c.owner : '') + ' · since ' + fmt.day(c.created) }))),
      cardBits(c),
      c.about ? h('p', { class: 'so-pre', text: c.about }) : null,
      (c.ranks || []).length ? h('div', null, h('div', { class: 'label', text: 'Ranks' }), h('div', { class: 'muted', text: c.ranks.join(' · ') })) : null,
      ops.length ? h('div', null, h('div', { class: 'label', text: 'Coming up' }), ops.slice(0, 4).map((o) => h('div', { class: 'so-wrap', text: `${fmt.dayTime(o.start)} · ${o.title}` }))) : null,
      h('div', { class: 'so-actrow' }, acts),
    ];
  } });
}

// ---- find or start an org -------------------------------------------------------------
export function findView(env) {
  const invites = h('div', { class: 'card', hidden: true });
  const q = field('Search', { max: 40, placeholder: 'Name, tag or a word from the description', enter: 'search' });
  const focus = h('select', { class: 'select', 'aria-label': 'Focus' }, h('option', { value: '', text: 'Any focus' }), FOCUS.map((f) => h('option', { value: f, text: focusName(f) })));
  const recruiting = h('select', { class: 'select', 'aria-label': 'Recruiting' }, h('option', { value: '', text: 'Any' }), h('option', { value: 'open', text: 'Open to all' }), h('option', { value: 'apply', text: 'Apply to join' }), h('option', { value: 'closed', text: 'Invite only' }));
  const results = h('div', { class: 'og-cards' });
  const intro = h('div', { class: 'so-bar' });
  let found = null, total = 0, searchedRev = -1;
  const search = (btn) => tap(btn, async () => {
    const a = {};
    if (q.value) a.q = q.value;
    if (focus.value) a.focus = focus.value;
    if (recruiting.value) a.recruiting = recruiting.value;
    const r = await hubAsk('org.search', a);
    found = r.orgs || [];
    total = r.total || found.length;
    searchedRev = hub.view ? hub.view.rev : 0;
    drawFound();
  });
  const drawFound = () => put(results, !found ? null : found.length ? found.map((c) => orgCardButton(c, (x) => openOrgCard(x.id, env)))
    : emptyBox('No org matches', 'Try fewer words, or start your own.'),
  found && total > found.length ? h('p', { class: 'muted', text: `Showing ${found.length} of ${total}. Narrow the search to see the rest.` }) : null);
  const btn = button('Search', '', (b) => search(b), 'search');
  onEnter(q.input, () => search(btn));
  focus.addEventListener('change', () => search(btn));
  recruiting.addEventListener('change', () => search(btn));
  const el = h('div', { class: 'so-tab' }, intro, invites,
    h('div', { class: 'card' }, head('Find an org'),
      h('div', { class: 'og-search' }, q.el, h('label', { class: 'field' }, h('span', { text: 'Focus' }), focus), h('label', { class: 'field' }, h('span', { text: 'Recruiting' }), recruiting), btn)),
    results);

  function refresh() {
    const s = state(), mine = s.orgs || [], inv = s.orgInvites || [];
    put(intro, h('div', { class: 'grow' }, h('b', { text: mine.length ? 'Find or start another org' : 'You are not in an org yet' }),
      h('div', { class: 'muted', text: mine.length >= 3 ? 'You are in three orgs, the most a player can be in. Leave one to join or start another.' : 'An org is a lasting group on this hub: ranks, announcements, an operations calendar, a shared fleet list, a ledger and diplomacy. You can be in up to three.' })),
    mine.length ? button('Back to ' + (mine.length === 1 ? `[${mine[0].tag}]` : 'my orgs'), '', () => env.open('')) : null,
    mine.length < 3 ? button('Start an org', 'primary', () => openCreate((id) => env.open(id, 'home')), 'plus') : null);
    invites.hidden = !inv.length;
    if (inv.length) put(invites, head('Invites', String(inv.length)), h('div', { class: 'so-list' }, inv.map((i) => h('div', { class: 'so-row', dataset: { ref: i.orgId } },
      h('button', { type: 'button', class: 'so-main', onclick: () => openOrgCard(i.orgId, env) }, emblem(i, 44), h('span', { class: 'grow so-who' }, h('span', { class: 'so-name' }, h('b', { text: orgTitle(i) })),
        h('span', { class: 's', text: `${nameOf(i.from)} invited you · ${plural(i.members, 'member')} · ${agoText(i.at)}` }))),
      h('div', { class: 'so-acts' },
        button('Accept', 'primary', (b) => tap(b, async () => { await hubDo('org.inviteAnswer', { orgId: i.orgId, accept: true }); env.open(i.orgId, 'home'); }, `Welcome to ${i.name}.`), 'check'),
        button('Decline', '', (b) => tap(b, () => hubDo('org.inviteAnswer', { orgId: i.orgId, accept: false }))))))));
    // The list is fetched once, then again when something on the hub changed.
    const rev = hub.view ? hub.view.rev : 0;
    if (found === null || rev !== searchedRev) { searchedRev = rev; search(null); }
  }
  return { el, refresh, reset() { searchedRev = -1; } };
}
