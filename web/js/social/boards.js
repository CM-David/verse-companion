// Beacons (calls for help) and the group finder. Both are short-lived posts
// with an audience: friends, the party, an org, or everyone on the hub.
//
// Nothing here is read from the game: the place on a beacon is what the player
// types or picks, never the ship's position.
import { h, confirmSheet } from '../core.js';
import { state, hubDo, nameOf, avatar } from '../hub.js';
import { tap, sync, sigOf, head, emptyBox, button, choice, playerRow, field, dialog, icon, fact, audiences, audienceText, leftText, agoText, plural } from './ui.js';
import { openPlayer } from './player.js';
import { pickPlace } from '../pickers.js';

export const BEACON_KINDS = [
  ['medical', 'Medical', 'Medical help needed'], ['rescue', 'Pickup', 'Pickup needed'], ['refuel', 'Fuel', 'Fuel needed'],
  ['repair', 'Repairs', 'Repairs needed'], ['escort', 'Escort', 'Escort wanted'], ['combat', 'Combat', 'Combat support needed'],
  ['transport', 'A lift', 'A lift needed'], ['crew', 'Crew', 'Crew wanted'], ['other', 'Other', 'Help needed'],
];
export const ACTIVITIES = [
  ['mining', 'Mining'], ['salvage', 'Salvage'], ['bounty', 'Bounty hunting'], ['mercenary', 'Mercenary work'], ['cargo', 'Cargo hauling'],
  ['trading', 'Trading'], ['racing', 'Racing'], ['ground', 'Ground combat'], ['exploration', 'Exploration'], ['medical', 'Medical and rescue'],
  ['events', 'Events'], ['piracy', 'Piracy'], ['roleplay', 'Roleplay'], ['social', 'Social'], ['other', 'Something else'],
];
const actName = (id) => (ACTIVITIES.find((a) => a[0] === id) || [id, id])[1];
const beaconTitle = (k) => (BEACON_KINDS.find((b) => b[0] === k) || BEACON_KINDS[8])[2];

// A row of choices where exactly one is on. Returns { el, get value }.
export function oneOf(options, start, cls = '') {
  let value = start;
  const el = h('div', { class: 'so-choices ' + cls });
  const draw = () => el.replaceChildren(...options.map((o) => choice(o.label, o.value === value, () => { value = o.value; draw(); }, o.ico)));
  draw();
  return { el, get value() { return value; } };
}
function placeField(label, value, hint) {
  const f = field(label, { max: 60, value, placeholder: 'Type it, or pick a place', hint });
  const pick = button('Pick', '', async () => { const v = await pickPlace({ title: label }); if (v) f.input.value = v.slice(0, 60); }, 'pin');
  return { el: h('div', { class: 'so-inline' }, f.el, pick), get value() { return f.value; } };
}
function byLine(x) {
  return h('button', { type: 'button', class: 'so-by', onclick: () => openPlayer(x.by) }, avatar(x.by, 26), h('span', { text: x.mine ? 'You' : nameOf(x.by) }));
}

// ---- beacons ---------------------------------------------------------------------
export function openBeaconForm(preset = {}) {
  const kind = oneOf(BEACON_KINDS.map(([value, label]) => ({ value, label, ico: value })), preset.kind || '', 'so-kinds');
  const place = placeField('Where', '', 'The app never sends your position in the game. Say where you are yourself.');
  const note = field('Details', { max: 200, placeholder: 'For example: downed in the mine, one bleed' });
  const who = oneOf(audiences(true), preset.scope || 'friends', 'so-col');
  const mins = oneOf([{ value: 15, label: '15 min' }, { value: 30, label: '30 min' }, { value: 60, label: '1 hour' }, { value: 120, label: '2 hours' }], 30);
  dialog({ title: 'Light a beacon', ok: 'Light it', done: 'Beacon lit.', wide: true,
    body: [h('div', { class: 'label', text: 'What do you need?' }), kind.el, place.el, note.el,
      h('div', { class: 'label so-gap', text: 'Who should see it?' }), who.el,
      h('div', { class: 'label so-gap', text: 'Goes out by itself after' }), mins.el],
    send: ({ fail }) => {
      if (!kind.value) { fail('Choose what kind of help you need.'); return false; }
      return hubDo('beacon.post', { kind: kind.value, scope: who.value, place: place.value, note: note.value, minutes: mins.value });
    } });
}

export function beaconsTab() {
  const list = h('div', { class: 'so-cards' });
  const el = h('div', { class: 'so-tab' },
    h('div', { class: 'so-bar' },
      h('div', { class: 'grow' }, h('b', { text: 'Beacons' }), h('div', { class: 'muted', text: 'Calls for help. Light one when you need a medic, a pickup, fuel or backup; answer the ones you can reach.' })),
      button('Light a beacon', 'primary', () => openBeaconForm(), 'plus')),
    list);

  function card(b, s) {
    const admin = !!(s.hub && s.hub.admin);
    const coming = (b.replies || []).filter((r) => r.state === 'coming'), cant = (b.replies || []).filter((r) => r.state === 'cant');
    const respond = (st) => (btn) => tap(btn, () => hubDo('beacon.respond', { id: b.id, state: b.myState === st ? 'none' : st }));
    const close = async (btn) => {
      if (!b.mine && !(await confirmSheet('Close this beacon?', 'You run this hub, so you can close anyone’s beacon.', 'Close it', true))) return;
      tap(btn, () => hubDo('beacon.close', { id: b.id }), 'Beacon closed.');
    };
    return h('div', { class: 'card so-post so-beacon k-' + b.kind + (b.mine ? ' mine' : ''), dataset: { ref: b.id } },
      h('div', { class: 'so-post-head' }, h('span', { class: 'so-bigico warn' }, icon(b.kind)),
        h('div', { class: 'grow' }, h('div', { class: 'so-post-title', text: beaconTitle(b.kind) }), byLine(b)),
        h('span', { class: 'chip', text: leftText(b.until) })),
      b.place || b.note ? h('div', { class: 'so-post-body' }, b.place ? fact('pin', b.place) : null, b.note ? h('p', { class: 'so-wrap sel', text: b.note }) : null) : null,
      h('div', { class: 'fine', text: `Seen by: ${audienceText(b)} · lit ${agoText(b.at)}` }),
      coming.length || cant.length ? h('div', { class: 'chips' },
        coming.map((r) => h('span', { class: 'chip ok', text: nameOf(r) + ' is coming' })),
        cant.map((r) => h('span', { class: 'chip off', text: nameOf(r) + ' cannot help' }))) : (b.mine ? h('div', { class: 'muted', text: 'Nobody has answered yet.' }) : null),
      h('div', { class: 'so-actrow' },
        b.mine ? button('Close beacon', '', close, 'check') : [
          choice('I am coming', b.myState === 'coming', respond('coming'), 'check'),
          choice('Cannot help', b.myState === 'cant', respond('cant'), 'close'),
          admin ? button('Close as hub admin', 'ghost', close) : null]));
  }

  function refresh() {
    const s = state(), bs = s.beacons || [];
    sync(list, sigOf(bs, s.hub && s.hub.admin, Math.floor(Date.now() / 30000)), () => bs.length ? bs.map((b) => card(b, s))
      : emptyBox('No beacons right now', 'When a friend, a party member or an org-mate lights one, it shows up here and in your notices.'));
  }
  return { el, refresh };
}

// ---- group finder -----------------------------------------------------------------
export function openGroupForm(preset = {}) {
  const act = h('select', { class: 'select' }, h('option', { value: '', text: 'Choose…' }), ACTIVITIES.map(([v, l]) => h('option', { value: v, text: l, selected: v === preset.activity })));
  const title = field('Title', { max: 60, placeholder: 'For example: Quantanium run, need a scout' });
  const slots = h('input', { class: 'input', type: 'number', inputmode: 'numeric', min: 1, max: 50, value: '1' });
  const place = placeField('Where (optional)', '');
  const note = field('Details (optional)', { max: 300, area: true, rows: 2, placeholder: 'What you plan, what to bring' });
  let voice = false;
  const sw = h('button', { type: 'button', class: 'switch', 'aria-label': 'Voice chat expected', onclick: () => { voice = !voice; sw.classList.toggle('on', voice); } });
  const who = oneOf(audiences(false), preset.scope || 'hub', 'so-col');
  const mins = oneOf([{ value: 60, label: '1 hour' }, { value: 120, label: '2 hours' }, { value: 240, label: '4 hours' }, { value: 480, label: '8 hours' }], 120);
  dialog({ title: 'Post a group', ok: 'Post', done: 'Posted.', wide: true,
    body: [h('div', { class: 'so-two' }, h('label', { class: 'field' }, h('span', { text: 'Activity' }), act), h('label', { class: 'field' }, h('span', { text: 'Players wanted' }), slots)),
      title.el, place.el, note.el,
      h('div', { class: 'setting' }, h('div', { class: 'grow' }, h('b', { text: 'Voice chat expected' })), sw),
      h('div', { class: 'label so-gap', text: 'Who should see it?' }), who.el,
      h('div', { class: 'label so-gap', text: 'Keep it up for' }), mins.el],
    send: ({ fail }) => {
      const n = Math.round(Number(slots.value));
      if (!act.value) { fail('Choose what the group will be doing.'); return false; }
      if (!title.value) { fail('Give the post a short title.'); return false; }
      if (!(n >= 1 && n <= 50)) { fail('Say how many players you are looking for (1 to 50).'); return false; }
      return hubDo('lfg.post', { activity: act.value, title: title.value, slots: n, scope: who.value, note: note.value, place: place.value, voice, minutes: mins.value });
    } });
}

export function groupsTab(env) {
  const list = h('div', { class: 'so-cards' });
  const el = h('div', { class: 'so-tab' },
    h('div', { class: 'so-bar' },
      h('div', { class: 'grow' }, h('b', { text: 'Group finder' }), h('div', { class: 'muted', text: 'Looking for a crew, or for something to do? Post what you are planning, or ask to join a post.' })),
      button('Post a group', 'primary', () => openGroupForm(), 'plus')),
    list);

  function askForm(g) {
    const note = field('Message (optional)', { max: 200, placeholder: 'For example: I can bring a Prospector' });
    dialog({ title: 'Ask to join “' + g.title + '”', ok: 'Ask', done: 'Asked. You get a notice when they answer.', body: [note.el], send: () => hubDo('lfg.ask', { id: g.id, note: note.value }) });
  }
  function card(g, s) {
    const admin = !!(s.hub && s.hub.admin);
    const full = g.accepted >= g.slots;
    const close = async (btn) => {
      if (!(await confirmSheet('Close this post?', g.mine ? 'It disappears from the group finder. Players you already accepted keep their party invites.' : 'You run this hub, so you can close anyone’s post.', 'Close it', true))) return;
      tap(btn, () => hubDo('lfg.close', { id: g.id }), 'Post closed.');
    };
    const acts = [];
    let status = null;
    if (g.mine) {
      acts.push(button('Close post', '', close, 'check'));
    } else {
      if (!g.asked) acts.push(full ? h('span', { class: 'chip off', text: 'Full' }) : button('Ask to join', 'primary', () => askForm(g), 'plus'));
      else if (g.myAnswer === 'yes') { status = h('p', { class: 'note', text: 'You were accepted. Join from your party invites.' }); acts.push(button('Open party invites', 'primary', () => env.tab('party'), 'flag')); }
      else if (g.myAnswer === 'no') status = h('p', { class: 'muted', text: 'They had no room for you this time.' });
      else acts.push(h('span', { class: 'chip info', text: 'You asked · waiting for an answer' }));
      if (admin) acts.push(button('Close as hub admin', 'ghost', close));
    }
    const asks = g.mine ? (g.asks || []) : [];
    return h('div', { class: 'card so-post' + (g.mine ? ' mine' : ''), dataset: { ref: g.id } },
      h('div', { class: 'so-post-head' },
        h('div', { class: 'grow' }, h('div', { class: 'chips' }, h('span', { class: 'chip acc', text: actName(g.activity) }), g.voice ? h('span', { class: 'chip', text: 'Voice' }) : null,
          h('span', { class: 'chip ' + (full ? 'off' : 'ok'), text: `${g.accepted} of ${g.slots} filled` })),
          h('div', { class: 'so-post-title so-wrap', text: g.title }), byLine(g)),
        h('span', { class: 'chip', text: leftText(g.until) })),
      g.place || g.note ? h('div', { class: 'so-post-body' }, g.place ? fact('pin', g.place) : null, g.note ? h('p', { class: 'so-wrap sel', text: g.note }) : null) : null,
      h('div', { class: 'fine', text: `Seen by: ${audienceText(g)} · posted ${agoText(g.at)}` }),
      asks.length ? h('div', null, h('div', { class: 'label so-gap', text: plural(asks.length, 'player') + ' asked to join' }),
        h('div', { class: 'so-list' }, asks.map((a) => playerRow(a, { sub: a.note || 'No message', onOpen: openPlayer,
          right: a.answer === 'yes' ? h('span', { class: 'chip ok', text: 'Accepted' }) : a.answer === 'no' ? h('span', { class: 'chip off', text: 'Declined' }) : [
            button('Accept', 'primary', (b) => tap(b, () => hubDo('lfg.answer', { id: g.id, userId: a.id, accept: true }), `${a.handle} gets a party invite.`), 'check'),
            button('Decline', '', (b) => tap(b, () => hubDo('lfg.answer', { id: g.id, userId: a.id, accept: false })))] }))))
        : (g.mine ? h('div', { class: 'muted', text: 'Nobody has asked to join yet.' }) : null),
      status,
      acts.length ? h('div', { class: 'so-actrow' }, acts) : null);
  }

  function refresh() {
    const s = state(), gs = s.lfg || [];
    sync(list, sigOf(gs, s.hub && s.hub.admin, Math.floor(Date.now() / 30000)), () => gs.length ? gs.map((g) => card(g, s))
      : emptyBox('No groups posted right now', 'Be the first: post what you are planning and who you are looking for.'));
  }
  return { el, refresh };
}
