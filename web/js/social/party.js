// Party: the group for one session. A shared objective and meeting point,
// roles and squads, a ready check and a chat.
import { h, openSheet, confirmSheet, fmt, toast, setText } from '../core.js';
import { state, hubDo, nameOf, avatar, presence } from '../hub.js';
import { tap, sync, sigOf, head, emptyBox, button, choice, playerRow, doing, field, onEnter, dialog, liveSheet, icon, fact, agoText, plural } from './ui.js';
import { openPlayer } from './player.js';
import { pickPlace } from '../pickers.js';

const ROLES = ['Pilot', 'Co-pilot', 'Gunner', 'Mining laser', 'Scout', 'Medic', 'Engineer', 'Cargo', 'Escort', 'Ground team'];
const CALLS = ['On my way', 'Ready', 'Wait for me', 'Need a pickup', 'Hold here', 'Contact', 'Heading back', 'Thanks'];

function iconButton(ico, label, onClick) {
  return h('button', { type: 'button', class: 'icon-btn', 'aria-label': label, onclick: onClick }, icon(ico));
}
function titleRow(ico, title, sub, right, ref) {
  const row = h('div', { class: 'so-row' },
    h('div', { class: 'so-main' }, ico, h('span', { class: 'grow so-who' }, h('span', { class: 'so-name' }, h('b', { text: title })), sub ? h('span', { class: 's', text: sub }) : null)),
    right ? h('div', { class: 'so-acts' }, right) : null);
  if (ref) row.dataset.ref = ref;
  return row;
}

export function partyTab(env) {
  // ---- pieces that hold typing are built once ----
  const invitesBox = h('div', { class: 'card', hidden: true });
  const openBox = h('div', { class: 'card' });
  const code = field('Join with a party code', { max: 6, placeholder: 'ABC123', caps: 'characters', plain: true, enter: 'go' });
  const codeBtn = button('Join', '', (b) => joinCode(b));
  onEnter(code.input, () => joinCode(codeBtn));
  const startBox = h('div', { class: 'card' }, head('Start or join a party'),
    h('p', { class: 'muted', text: 'A party is your group for one session: an objective, a meeting point, roles and squads, a ready check and a chat. You can be in one party at a time.' }),
    h('div', { class: 'so-actrow' }, button('Start a party', 'primary', () => startParty(), 'plus')),
    h('div', { class: 'so-inline' }, code.el, codeBtn));
  const none = h('div', { class: 'so-cols' }, h('div', { class: 'stack' }, startBox), h('div', { class: 'stack' }, openBox));

  const headBox = h('div', { class: 'card' });
  const readyBox = h('div', { class: 'card so-ready', hidden: true });
  const membersBox = h('div', { class: 'card' });
  const chatLines = h('div', { class: 'so-chat-lines', role: 'log' });
  const say = h('input', { class: 'input', type: 'text', maxlength: 300, placeholder: 'Message your party', autocomplete: 'off', enterkeyhint: 'send' });
  const sayBtn = button('Send', 'primary', (b) => send(b), 'send');
  onEnter(say, () => send(sayBtn));
  // Quick calls: one tap sends one short line, for when both hands are busy.
  const calls = h('div', { class: 'so-calls' }, CALLS.map((t) => h('button', { type: 'button', class: 'so-call', text: t,
    onclick: (e) => tap(e.currentTarget, () => hubDo('party.say', { text: t })) })));
  const chatBox = h('div', { class: 'card so-chat' }, head('Party chat'), chatLines, calls, h('div', { class: 'so-inline' }, h('div', { class: 'grow' }, say), sayBtn));
  const inP = h('div', { class: 'so-cols so-party', hidden: true }, h('div', { class: 'stack' }, headBox, readyBox, membersBox), h('div', { class: 'stack so-chatcol' }, chatBox));

  const el = h('div', { class: 'so-tab' }, invitesBox, none, inP);

  let chatParty = '', chatLast = 0, leftEl = null;
  setInterval(() => {
    const p = state().party;
    if (!leftEl || !leftEl.isConnected || !p || !p.ready || !p.ready.open) return;
    const left = Math.max(0, Math.round((p.ready.until - Date.now()) / 1000));
    setText(leftEl, left ? `about ${left} s left` : 'closing');
  }, 1000);

  // ---- actions ----
  function send(btn) {
    const text = say.value.trim();
    if (!text) return;
    tap(btn, async () => { await hubDo('party.say', { text }); say.value = ''; });
  }
  function joinCode(btn) {
    const c = code.value.toUpperCase();
    if (c.length < 4) { toast('Type the party code first.', 'bad'); return; }
    tap(btn, async () => { await hubDo('party.join', { code: c }); code.input.value = ''; }, 'You joined the party.');
  }
  function startParty() {
    const name = field('Party name (optional)', { max: 40, placeholder: 'For example: Friday mining' });
    dialog({ title: 'Start a party', ok: 'Start', done: 'Party started. You lead it.',
      body: [name.el, h('p', { class: 'fine', text: 'Afterwards you can invite friends and set an objective and a meeting point.' })],
      send: () => hubDo('party.create', name.value ? { name: name.value } : {}) });
  }
  async function leave(btn) {
    const p = state().party;
    if (!p) return;
    const last = (p.members || []).length <= 1;
    const text = last ? 'You are the last member, so the party ends.' : p.iLead ? 'The member who has been here longest takes over as leader.' : 'You can come back with an invite' + (p.open ? ' or the party code.' : '.');
    if (!(await confirmSheet('Leave “' + p.name + '”?', text, 'Leave', true))) return;
    tap(btn, () => hubDo('party.leave'), 'You left the party.');
  }
  function editParty() {
    const p = state().party;
    if (!p) return;
    const name = field('Name', { max: 40, value: p.name });
    const objective = field('Objective', { max: 200, value: p.objective, area: true, rows: 2, placeholder: 'What are we doing?' });
    const rally = field('Meeting point', { max: 60, value: p.rally, placeholder: 'Type it, or pick a place' });
    const pick = button('Pick', '', async () => { const v = await pickPlace({ title: 'Meeting point' }); if (v) rally.input.value = v.slice(0, 60); }, 'pin');
    const voice = field('Voice chat', { max: 80, value: p.voice, placeholder: 'For example: in-game party channel' });
    let open = !!p.open;
    const sw = h('button', { type: 'button', class: 'switch' + (open ? ' on' : ''), 'aria-label': 'Open party', onclick: () => { open = !open; sw.classList.toggle('on', open); } });
    dialog({ title: 'Party settings', done: 'Party updated.',
      body: [name.el, objective.el, h('div', { class: 'so-inline' }, rally.el, pick), voice.el,
        h('div', { class: 'setting' }, h('div', { class: 'grow' }, h('b', { text: 'Open party' }), h('span', { text: 'Friends of members can join without an invite, and anyone on this hub can join with the party code.' })), sw)],
      send: () => hubDo('party.set', { name: name.value || undefined, objective: objective.value, rally: rally.value, voice: voice.value, open }) });
  }
  function roleDialog(title, m, sendFn, withNote) {
    const role = field('Role', { max: 24, value: m.role, placeholder: 'For example: Pilot' });
    const quick = h('div', { class: 'chips' }, ROLES.map((r) => h('button', { type: 'button', class: 'chip', text: r, onclick: () => { role.input.value = r; } })));
    const squad = field('Squad', { max: 24, value: m.squad, placeholder: 'For example: Alpha' });
    const note = withNote ? field('Note for the party', { max: 120, value: m.note, placeholder: 'For example: back in ten minutes' }) : null;
    dialog({ title, done: 'Saved.', body: [role.el, quick, squad.el, note ? note.el : null],
      send: () => sendFn({ role: role.value, squad: squad.value, ...(note ? { note: note.value } : {}) }) });
  }
  function myRole() {
    const p = state().party, mine = p && (p.members || []).find((m) => m.me);
    if (mine) roleDialog('My role in this party', mine, (a) => hubDo('party.me', a), true);
  }
  function manage(m) {
    const sh = openSheet({ title: nameOf(m), body: h('div', { class: 'so-menu' },
      button('Set role and squad', '', () => { sh.close(); roleDialog('Role of ' + m.handle, m, (a) => hubDo('party.member', { id: m.id, ...a }), false); }, 'edit'),
      button('Make leader', '', async () => {
        if (!(await confirmSheet('Hand over the lead?', `${m.handle} will lead the party. You stay in it as a member.`, 'Make leader'))) return;
        sh.close();
        tap(null, () => hubDo('party.lead', { id: m.id }), `${m.handle} now leads the party.`);
      }, 'crown'),
      button('Remove from party', 'danger', async () => {
        if (!(await confirmSheet('Remove ' + m.handle + '?', 'They are told that they were removed.', 'Remove', true))) return;
        sh.close();
        tap(null, () => hubDo('party.kick', { id: m.id }), `${m.handle} was removed.`);
      }, 'close')) });
  }
  function inviteSheet() {
    liveSheet({ title: 'Invite to the party', draw: () => {
      const s = state(), p = s.party;
      if (!p) return null;
      const inIds = new Set((p.members || []).map((m) => m.id)), invIds = new Set((p.invited || []).map((m) => m.id));
      const friends = (s.friends || []).filter((f) => !inIds.has(f.id));
      return [
        friends.length ? h('div', { class: 'so-list' }, friends.map((f) => playerRow(f, {
          sub: [f.online ? (doing(f) || 'Online') : presence(f), f.party ? `in “${f.party.name}”` : ''].filter(Boolean).join(' · '), cls: f.online ? '' : 'so-off',
          right: invIds.has(f.id) ? h('span', { class: 'chip', text: 'Invited' })
            : button('Invite', '', (b) => tap(b, () => hubDo('party.invite', { id: f.id }), `Invite sent to ${f.handle}.`), 'plus') })))
          : emptyBox('No friends to invite', 'Everyone on your friends list is already here.'),
        p.open ? h('p', { class: 'note', text: `Anyone on this hub can also join with the party code ${p.code}.` }) : null,
        h('p', { class: 'fine', text: 'To invite someone who is not a friend, find them under People and open their card.' }),
      ];
    } });
  }

  // ---- drawing ----
  function drawChat(p, s) {
    const lines = p.chat || [];
    if (chatParty !== p.id) { chatParty = p.id; chatLast = 0; chatLines.replaceChildren(); }
    const nearEnd = chatLines.scrollHeight - chatLines.scrollTop - chatLines.clientHeight < 80;
    let added = false, mineAdded = false;
    for (const c of lines) {
      if (c.id <= chatLast) continue;
      chatLast = c.id;
      added = true;
      const mine = !!(s.me && c.from === s.me.id);
      if (mine) mineAdded = true;
      chatLines.append(c.kind === 'sys' ? h('div', { class: 'so-cl sys', text: c.text })
        : h('div', { class: 'so-cl' + (mine ? ' me' : '') }, h('b', { text: c.handle || '(gone)' }), h('span', { class: 'sel', text: c.text }), h('time', { text: fmt.clock(c.at) })));
    }
    while (chatLines.childElementCount > 100) chatLines.firstElementChild.remove();
    if (!chatLines.childElementCount) chatLines.append(h('div', { class: 'so-cl sys so-chat-empty', text: 'Nothing said yet.' }));
    else { const e = chatLines.querySelector('.so-chat-empty'); if (e && chatLines.childElementCount > 1) e.remove(); }
    if (added && (nearEnd || mineAdded)) chatLines.scrollTop = chatLines.scrollHeight;
  }

  function drawParty(p, s) {
    const ms = p.members || [];
    const r = p.ready;
    const ans = (r && r.answers) || {};
    sync(headBox, sigOf(p.id, p.name, p.code, p.open, p.objective, p.rally, p.voice, p.iLead, p.leader, ms.length, !!(r && r.open)), () => {
      const leader = ms.find((m) => m.leader);
      return [
        h('div', { class: 'so-ptitle so-wrap', text: p.name }),
        h('div', { class: 'muted', text: (p.iLead ? 'You lead this party' : 'Led by ' + nameOf(leader)) + ' · ' + plural(ms.length, 'player') }),
        h('div', { class: 'chips so-gap' },
          h('span', { class: 'chip ' + (p.open ? 'ok' : ''), text: p.open ? 'Open to friends' : 'Invite only' }),
          p.open ? h('span', { class: 'chip info sel', text: 'Code ' + p.code }) : null),
        p.objective ? h('div', { class: 'so-kv' }, h('span', { class: 'label', text: 'Objective' }), h('div', { class: 'so-wrap', text: p.objective })) : null,
        p.rally || p.voice ? h('div', { class: 'so-facts' }, p.rally ? fact('pin', 'Meet at ' + p.rally) : null, p.voice ? fact('mic', p.voice) : null) : null,
        !p.objective && !p.rally && !p.voice ? h('p', { class: 'muted so-gap', text: p.iLead ? 'Set an objective and a meeting point so everyone knows the plan.' : 'The leader has not set an objective yet.' }) : null,
        h('div', { class: 'so-actrow' },
          button('Invite', 'primary', () => inviteSheet(), 'plus'),
          p.iLead ? button('Edit', '', () => editParty(), 'edit') : null,
          p.iLead && !(r && r.open) ? button('Ready check', '', (b) => tap(b, () => hubDo('party.ready', { start: true }), 'Ready check started.'), 'check') : null,
          button('My role', '', () => myRole(), 'users'),
          button('Leave', 'ghost danger', (b) => leave(b))),
      ];
    });

    readyBox.hidden = !r;
    if (r) {
      const yes = ms.filter((m) => ans[m.id] === true).length, no = ms.filter((m) => ans[m.id] === false).length;
      const mineAns = s.me ? ans[s.me.id] : undefined;
      sync(readyBox, sigOf(r.at, r.open, yes, no, ms.length, mineAns, r.open ? 0 : Math.floor(Date.now() / 60000)), () => {
        if (!r.open) {
          leftEl = null;
          return [head('Last ready check', agoText(r.at)), h('p', { class: 'muted', text: `${yes} ready, ${no} not ready, ${ms.length - yes - no} did not answer.` })];
        }
        leftEl = h('span', { class: 'right', text: 'about ' + Math.max(0, Math.round((r.until - Date.now()) / 1000)) + ' s left' });
        return [h('h3', null, 'Ready check', leftEl),
          h('p', { text: `${yes} ready, ${no} not ready, ${ms.length - yes - no} still to answer.` }),
          h('div', { class: 'so-actrow' },
            choice('I am ready', mineAns === true, (b) => tap(b, () => hubDo('party.ready', { answer: true })), 'check'),
            choice('Not ready', mineAns === false, (b) => tap(b, () => hubDo('party.ready', { answer: false })), 'close'))];
      });
    } else { readyBox._sig = ''; leftEl = null; }

    sync(membersBox, sigOf(ms, p.invited, p.iLead, r && [r.open, ans], Math.floor(Date.now() / 60000)), () => {
      const squads = [...new Set(ms.map((m) => m.squad || ''))].sort((a, b) => (a === '') - (b === '') || a.localeCompare(b));
      const grouped = squads.length > 1 || squads[0] !== '';
      const row = (m) => {
        const right = [];
        if (r) {
          const a = ans[m.id];
          right.push(h('span', { class: 'so-rdy ' + (a === true ? 'yes' : a === false ? 'no' : 'wait'), role: 'img', 'aria-label': a === true ? 'Ready' : a === false ? 'Not ready' : 'No answer' }, icon(a === true ? 'check' : a === false ? 'close' : 'clock')));
        }
        if (m.leader) right.push(h('span', { class: 'chip acc', text: 'Leader' }));
        if (p.iLead && !m.me) right.push(iconButton('more', 'Manage ' + m.handle, () => manage(m)));
        return playerRow(m, { sub: [m.role, m.note].filter(Boolean).join(' · ') || doing(m) || 'No role yet', onOpen: openPlayer, right, cls: m.online ? '' : 'so-off' });
      };
      const out = [head('Members', String(ms.length))];
      for (const sq of squads) {
        if (grouped) out.push(h('div', { class: 'label so-gap', text: sq || 'No squad' }));
        out.push(h('div', { class: 'so-list' }, ms.filter((m) => (m.squad || '') === sq).map(row)));
      }
      const inv = p.invited || [];
      if (inv.length) {
        out.push(h('div', { class: 'label so-gap', text: 'Invited' }));
        out.push(h('div', { class: 'so-list' }, inv.map((x) => playerRow(x, { sub: 'Invited ' + agoText(x.at), onOpen: openPlayer,
          right: p.iLead ? button('Take back', '', (b) => tap(b, () => hubDo('party.kick', { id: x.id }), 'Invite taken back.')) : null }))));
      }
      return out;
    });
    drawChat(p, s);
  }

  function refresh() {
    const s = state(), p = s.party || null;
    const minute = Math.floor(Date.now() / 60000);
    const invs = s.partyInvites || [];
    sync(invitesBox, sigOf(invs, !!p, minute), () => {
      invitesBox.hidden = !invs.length;
      return [head('Party invites', String(invs.length)),
        h('div', { class: 'so-list' }, invs.map((i) => titleRow(avatar(i.from, 44), `“${i.name}”`, `${nameOf(i.from)} invited you · ${plural(i.size, 'player')} · ${agoText(i.at)}`, [
          button('Join', 'primary', (b) => tap(b, () => hubDo('party.join', { partyId: i.partyId }), `You joined “${i.name}”.`), 'check'),
          button('Decline', '', (b) => tap(b, () => hubDo('party.decline', { partyId: i.partyId }))),
        ], i.partyId))),
        p ? h('p', { class: 'fine', text: 'You are in a party already: leave it before you join another one.' }) : null];
    });
    none.hidden = !!p;
    inP.hidden = !p;
    if (p) { drawParty(p, s); return; }
    chatParty = '';
    const seen = new Map();
    for (const f of s.friends || []) {
      if (!f.party || !f.party.open || f.party.mine) continue;
      const e = seen.get(f.party.id) || { party: f.party, who: [] };
      e.who.push(nameOf(f));
      seen.set(f.party.id, e);
    }
    const list = [...seen.values()];
    sync(openBox, sigOf(list), () => [head('Friends’ open parties'),
      list.length ? h('div', { class: 'so-list' }, list.map((e) => titleRow(h('span', { class: 'so-bigico' }, icon('flag')), `“${e.party.name}”`, `${plural(e.party.size, 'player')} · with ${e.who.join(', ')}`,
        button('Join', '', (b) => tap(b, () => hubDo('party.join', { partyId: e.party.id }), `You joined “${e.party.name}”.`)))))
        : emptyBox('', 'When a friend is in a party that is open to friends, it shows up here.')]);
  }
  return { el, refresh };
}
