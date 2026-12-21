// People: friends with what they are doing, friend requests, finding players
// on the hub, and the block list.
import { h } from '../core.js';
import { state, hubDo, hubAsk, presence } from '../hub.js';
import { tap, sync, sigOf, head, emptyBox, button, playerRow, doing, field, onEnter, put, relation, agoText, plural } from './ui.js';
import { openPlayer } from './player.js';

const REL_TEXT = { friend: 'Friend', asked: 'You asked', asksMe: 'Asked you', blocked: 'Blocked' };

export function peopleTab(env) {
  const hubLine = h('div', { class: 'so-hubline' });
  const friendsBox = h('div', { class: 'card' });
  const reqBox = h('div', { class: 'card' });
  const blockBox = h('div', { class: 'card' });

  // ---- find a player (built once, so typing is never interrupted) ----
  const q = field('Find a player on this hub', { max: 24, placeholder: 'Start of a handle or name', caps: 'off', plain: true, enter: 'search' });
  const results = h('div', { class: 'so-list' });
  let found = null, foundFor = '';
  const drawFound = () => {
    if (found === null) { put(results); return; }
    if (!found.length) { put(results, h('p', { class: 'muted so-pad', text: `Nobody on this hub has a handle or name starting with “${foundFor}”.` })); return; }
    put(results, found.map((u) => {
      const rel = relation(u.id);
      const right = rel === 'none'
        ? button('Add friend', '', (b) => tap(b, async () => { const r = await hubDo('friend.add', { id: u.id }); return r; }, `Friend request sent to ${u.handle}.`), 'plus')
        : h('span', { class: 'chip ' + (rel === 'friend' ? 'ok' : rel === 'blocked' ? 'bad' : 'info'), text: REL_TEXT[rel] || '' });
      return playerRow(u, { onOpen: openPlayer, right });
    }));
  };
  const search = (btn) => {
    const text = q.value;
    if (text.length < 2) { found = null; put(results, h('p', { class: 'muted so-pad', text: 'Type at least two letters.' })); return; }
    tap(btn, async () => { const r = await hubAsk('user.find', { q: text }); found = r.users || []; foundFor = text; drawFound(); });
  };
  const findBtn = button('Search', '', (b) => search(b), 'search');
  onEnter(q.input, () => search(findBtn));
  const findBox = h('div', { class: 'card' }, head('Find a player'),
    h('div', { class: 'so-inline' }, q.el, findBtn), results,
    h('p', { class: 'fine', text: 'Only players on the same hub can be found. To play with someone on another hub, one of you joins the other’s hub (Me and hub).' }));

  const el = h('div', { class: 'so-tab' }, hubLine, h('div', { class: 'so-cols' },
    h('div', { class: 'stack' }, friendsBox),
    h('div', { class: 'stack' }, reqBox, findBox, blockBox)));

  function friendRow(f, s) {
    const right = [];
    const inMine = !!(f.party && f.party.mine);
    if (f.party && !inMine) {
      right.push(h('span', { class: 'chip so-chipwrap', text: `In “${f.party.name}”` }));
      if (f.party.open && !s.party) right.push(button('Join', '', (b) => tap(b, async () => { await hubDo('party.join', { partyId: f.party.id }); env.tab('party'); }, `You joined “${f.party.name}”.`)));
    } else if (inMine) {
      right.push(h('span', { class: 'chip acc', text: 'In your party' }));
    } else if (f.online) {
      const invited = !!(s.party && (s.party.invited || []).some((x) => x.id === f.id));
      right.push(invited ? h('span', { class: 'chip', text: 'Invited' })
        : button('Invite', '', (b) => tap(b, () => hubDo('party.invite', { id: f.id }), `Party invite sent to ${f.handle}.`), 'flag'));
    }
    return playerRow(f, { sub: f.online ? (doing(f) || presence(f)) : presence(f), onOpen: openPlayer, right, ref: f.id, cls: f.online ? '' : 'so-off' });
  }

  function refresh() {
    const s = state();
    const hb = s.hub || {};
    sync(hubLine, sigOf(hb.name, hb.demo, hb.online, hb.users, hb.motd), () => [
      h('span', { class: 'chip ' + (hb.demo ? 'warn' : 'acc'), text: hb.demo ? 'Demo hub: everyone here is made up' : (hb.name || 'Hub') }),
      h('span', { class: 'muted', text: `${hb.online ?? 0} online · ${plural(hb.users ?? 0, 'player')}` }),
      hb.motd && !hb.demo ? h('span', { class: 'muted so-motd', text: hb.motd }) : null,
    ]);
    const friends = s.friends || [];
    const on = friends.filter((f) => f.online).length;
    sync(friendsBox, sigOf(friends, s.party && [s.party.id, s.party.invited], Math.floor(Date.now() / 60000)), () => [
      head('Friends', friends.length ? `${on} online of ${friends.length}` : ''),
      friends.length ? h('div', { class: 'so-list' }, friends.map((f) => friendRow(f, s)))
        : emptyBox('No friends yet', 'Find a player on this hub and add them. They see your request under People.'),
    ]);
    const rq = s.requests || {}, rin = rq.in || [], rout = rq.out || [];
    sync(reqBox, sigOf(rin, rout, Math.floor(Date.now() / 60000)), () => {
      reqBox.hidden = !rin.length && !rout.length;
      return [head('Friend requests', rin.length ? plural(rin.length, 'new request') : ''),
        h('div', { class: 'so-list' },
          rin.map((r) => playerRow(r, { sub: 'Wants to be your friend · ' + agoText(r.at), onOpen: openPlayer, ref: r.id, right: [
            button('Accept', 'primary', (b) => tap(b, () => hubDo('friend.answer', { id: r.id, accept: true }), `You and ${r.handle} are friends now.`), 'check'),
            button('Decline', '', (b) => tap(b, () => hubDo('friend.answer', { id: r.id, accept: false }), 'Request declined.')),
          ] })),
          rout.map((r) => playerRow(r, { sub: 'You asked · ' + agoText(r.at), onOpen: openPlayer, ref: r.id, right:
            button('Take back', '', (b) => tap(b, () => hubDo('friend.remove', { id: r.id }), 'Request taken back.')) })))];
    });
    const blocked = s.blocked || [];
    sync(blockBox, sigOf(blocked), () => {
      blockBox.hidden = !blocked.length;
      return [head('Blocked', String(blocked.length)),
        h('div', { class: 'so-list' }, blocked.map((b0) => playerRow(b0, { sub: 'Blocked ' + agoText(b0.at), onOpen: openPlayer, right:
          button('Unblock', '', (b) => tap(b, () => hubDo('block.set', { id: b0.id, on: false }), `${b0.handle} is unblocked.`)) })))];
    });
    if (found) drawFound();
  }
  return { el, refresh };
}
