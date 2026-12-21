// The player sheet: tap a player anywhere in Social or Org and this opens.
// Contract (the Org screen relies on it): openPlayer(p) takes any object with
// at least { id, handle } (a brief, a friend, a party member or an org member).
//
// The sheet shows what the hub lets this player see of the other one, and
// offers what makes sense right now: add / answer / remove as a friend, invite
// to the party, block or unblock. It works that out from the hub state and
// draws itself again when the state changes while it is open.
import { h, confirmSheet, fmt, toast } from '../core.js';
import { avatar, presence, nameOf, emblem, state, hubDo } from '../hub.js';
import { tap, liveSheet, relation, button, fact } from './ui.js';

let nav = null; // set by the Social screen: nav('party') opens one of its tabs
export function setPlayerNav(fn) { nav = typeof fn === 'function' ? fn : null; }

const PROFILE = ['id', 'handle', 'display', 'online', 'status', 'seen', 'activity', 'place', 'ship', 'bio', 'open'];

// Everything the state knows about one player right now. What was passed in
// is only the starting point: a fresher copy from the state wins.
function gather(base) {
  const s = state(), id = base.id;
  const g = { p: {}, friend: null, member: null, orgs: [], invited: false, known: false, me: false };
  const take = (x, full) => {
    for (const k of PROFILE) if (x[k] !== undefined) g.p[k] = x[k];
    if (Array.isArray(x.ships)) g.p.ships = x.ships;
    if (full) g.known = true;
  };
  take(base, false);
  const rq = s.requests || {};
  for (const b of [...(rq.in || []), ...(rq.out || []), ...(s.blocked || [])]) if (b.id === id) take(b, false);
  for (const o of s.orgs || []) {
    const m = (o.members || []).find((x) => x.id === id);
    if (m) { g.orgs.push({ org: o, m }); take(m, true); }
  }
  const pm = s.party ? (s.party.members || []).find((x) => x.id === id) : null;
  if (pm) { g.member = pm; take(pm, true); }
  const f = (s.friends || []).find((x) => x.id === id);
  if (f) { g.friend = f; take(f, true); }
  g.invited = !!(s.party && (s.party.invited || []).some((x) => x.id === id));
  if (s.me && s.me.id === id) { g.me = true; take(s.me, true); }
  return g;
}

function statusLine(g) {
  const p = g.p;
  if (g.me) return p.status === 'hidden' ? 'Hidden: others see you as offline' : presence(p);
  return p.status ? presence(p) : '';
}

function body(base, close, setTitle) {
  const s = state();
  const g = gather(base);
  const p = g.p, id = p.id;
  const rel = relation(id);
  const who = p.handle;
  const out = [];
  setTitle(nameOf(p));

  const line = statusLine(g);
  out.push(h('div', { class: 'so-ph' }, avatar(g.me && p.status === 'hidden' ? { ...p, status: 'offline' } : p, 64),
    h('div', { class: 'grow' },
      h('div', { class: 'so-ph-name', text: p.display || p.handle }),
      h('div', { class: 'so-ph-handle sel', text: '@' + p.handle }),
      line ? h('div', { class: 'muted', text: line }) : null)));

  const chips = [];
  if (g.me) chips.push(h('span', { class: 'chip acc', text: 'This is you' }));
  if (rel === 'friend') chips.push(h('span', { class: 'chip ok', text: g.friend && g.friend.since ? 'Friends since ' + fmt.day(g.friend.since) : 'Friend' }));
  if (rel === 'asked') chips.push(h('span', { class: 'chip info', text: 'You asked to be friends' }));
  if (rel === 'asksMe') chips.push(h('span', { class: 'chip info', text: 'Wants to be your friend' }));
  if (rel === 'blocked') chips.push(h('span', { class: 'chip bad', text: 'Blocked by you' }));
  if (g.member && !g.me) chips.push(h('span', { class: 'chip acc', text: g.member.leader ? 'Leads your party' : 'In your party' }));
  if (g.invited) chips.push(h('span', { class: 'chip', text: 'Invited to your party' }));
  if (chips.length) out.push(h('div', { class: 'chips' }, chips));

  const facts = [p.activity ? fact('flag', p.activity) : null, p.place ? fact('pin', p.place) : null, p.ship ? fact('ship', p.ship) : null].filter(Boolean);
  if (facts.length) out.push(h('div', { class: 'so-facts' }, facts));
  if (p.bio) out.push(h('p', { class: 'so-pre', text: p.bio }));

  if (g.member && (g.member.role || g.member.squad || g.member.note)) {
    out.push(h('div', { class: 'so-box' }, h('div', { class: 'label', text: 'In your party' }),
      h('div', { text: [g.member.role ? 'Role: ' + g.member.role : '', g.member.squad ? 'Squad: ' + g.member.squad : ''].filter(Boolean).join(' · ') || 'No role yet' }),
      g.member.note ? h('div', { class: 'muted', text: g.member.note }) : null));
  }

  const fp = g.friend && g.friend.party;
  if (fp && !fp.mine) {
    const canJoin = fp.open && !s.party;
    out.push(h('div', { class: 'so-box so-box-row' },
      h('div', { class: 'grow' }, h('div', { class: 'label', text: 'Their party' }),
        h('div', { class: 'so-wrap', text: `“${fp.name}” · ${fp.size} ${fp.size === 1 ? 'player' : 'players'} · ${fp.open ? 'open to friends' : 'invite only'}` }),
        fp.open && s.party ? h('div', { class: 'fine', text: 'Leave your own party first if you want to join this one.' }) : null),
      canJoin ? button('Join', 'primary', (b) => tap(b, async () => { await hubDo('party.join', { partyId: fp.id }); close(); if (nav) nav('party'); }, `You joined “${fp.name}”.`)) : null));
  }

  if (p.ships && p.ships.length) {
    out.push(h('div', null, h('div', { class: 'label so-gap', text: 'Listed ships' }), h('div', { class: 'chips' }, p.ships.map((x) => h('span', { class: 'chip so-chipwrap', text: x })))));
  }

  if (g.orgs.length) {
    out.push(h('div', null, h('div', { class: 'label so-gap', text: g.me ? 'Your orgs' : 'Orgs you share' }),
      g.orgs.map(({ org, m }) => h('div', { class: 'so-orgline' }, emblem(org, 34),
        h('div', { class: 'grow' }, h('div', { class: 'so-wrap', text: `[${org.tag}] ${org.name}` }),
          h('div', { class: 's', text: [m.rankName, ...(m.roles || [])].filter(Boolean).join(' · ') }))))));
  }

  if (rel === 'gone') {
    out.push(h('p', { class: 'note', text: 'This player’s account is gone.' }));
    return out;
  }
  if (g.me) {
    out.push(h('p', { class: 'note', text: 'This is how friends, party members and org-mates see you. Everything on it is what you typed or picked yourself.' }));
    if (nav) out.push(h('div', { class: 'so-actrow' }, button('Edit my profile', '', () => { close(); nav('hub'); }, 'edit')));
    return out;
  }
  if (!g.known && rel !== 'blocked') out.push(h('p', { class: 'note', text: 'You see what a player is doing, and their ships, once you are friends, in a party together or in the same org.' }));

  // ---- what can be done ----
  const acts = [];
  if (rel === 'blocked') {
    out.push(h('p', { class: 'note warn', text: 'You blocked this player. You do not find each other, cannot send each other requests or invites, and do not see each other’s beacons and group posts.' }));
    acts.push(button('Unblock', '', (b) => tap(b, () => hubDo('block.set', { id, on: false }), `${who} is unblocked.`), 'check'));
    out.push(h('div', { class: 'so-actrow' }, acts));
    return out;
  }
  if (rel === 'asksMe') {
    acts.push(button('Accept as friend', 'primary', (b) => tap(b, () => hubDo('friend.answer', { id, accept: true }), `You and ${who} are friends now.`), 'check'));
    acts.push(button('Decline', '', (b) => tap(b, () => hubDo('friend.answer', { id, accept: false }), 'Request declined.')));
  } else if (rel === 'none') {
    acts.push(button('Add friend', 'primary', (b) => tap(b, async () => {
      const r = await hubDo('friend.add', { id });
      toast(r.friends ? `You and ${who} are friends now.` : `Friend request sent to ${who}.`, 'ok');
    }), 'plus'));
  } else if (rel === 'asked') {
    acts.push(button('Take back request', '', (b) => tap(b, () => hubDo('friend.remove', { id }), 'Request taken back.')));
  }
  if (!g.member) {
    if (g.invited) {
      if (s.party && s.party.iLead) acts.push(button('Take back party invite', '', (b) => tap(b, () => hubDo('party.kick', { id }), 'Invite taken back.')));
    } else {
      acts.push(button(s.party ? 'Invite to party' : 'Invite to a party', rel === 'friend' ? 'primary' : '', (b) => tap(b, () => hubDo('party.invite', { id }), `Party invite sent to ${who}.`), 'flag'));
    }
  }
  out.push(h('div', { class: 'so-actrow' }, acts));
  if (!s.party && !g.member && !g.invited) out.push(h('p', { class: 'fine', text: 'You are not in a party: inviting someone starts one, with you as its leader.' }));

  const low = [];
  if (rel === 'friend') {
    low.push(button('Remove friend', 'ghost', async (b) => {
      if (!(await confirmSheet('Remove friend', `Remove ${who} from your friends? They are not told.`, 'Remove', true))) return;
      tap(b, () => hubDo('friend.remove', { id }), `${who} is no longer on your friends list.`);
    }));
  }
  low.push(button('Block', 'ghost danger', async (b) => {
    const text = `${who} is not told. You stop being friends, open requests and party invites between you are dropped, and you no longer find each other or see each other’s beacons and group posts.`;
    if (!(await confirmSheet('Block ' + who + '?', text, 'Block', true))) return;
    tap(b, () => hubDo('block.set', { id, on: true }), `${who} is blocked.`);
  }, 'block'));
  out.push(h('div', { class: 'so-actrow so-low' }, low));
  return out;
}

export function openPlayer(p) {
  if (!p || !p.handle) return;
  if (!p.id) { toast('This player’s account is gone.'); return; }
  const base = { ...p };
  let sheet = null, title = nameOf(p);
  const setTitle = (t) => { if (t !== title) { title = t; if (sheet) sheet.setTitle(t); } };
  sheet = liveSheet({ title, draw: (close) => body(base, close, setTitle) });
  sheet.setTitle(title);
}
