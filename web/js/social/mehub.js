// Me and hub: the player's own profile (everything on it is typed or picked,
// nothing is read from the game), and the hub this helper uses: hosting it for
// friends, joining a friend's hub, and the tools of the player who runs it.
import { h, confirmSheet, pickSheet, openSheet, toast, fmt } from '../core.js';
import { state, conn, hubDo, hubAsk, hubCall, avatar, presence } from '../hub.js';
import { tap, sync, sigOf, head, button, choice, toggleRow, pickRow, field, dialog, playerRow, put, plural, emptyBox } from './ui.js';
import { pickPlace, pickShip, myHangar } from '../pickers.js';

const STATUS = [['online', 'Online'], ['busy', 'Busy'], ['away', 'Away'], ['hidden', 'Hidden']];
const DOING = ['Mining', 'Salvaging', 'Hauling cargo', 'Trading', 'Bounty hunting', 'Mercenary work', 'Exploring', 'Racing', 'Medical and rescue', 'Just flying', 'Looking for a group', 'Away from the keyboard'];

const set = (a, done) => (btn) => tap(btn, () => hubDo('me.set', a), done);

function isHomeAddress(url) {
  const host = String(url || '').replace(/^[a-z]+:\/\//i, '').replace(/[/:].*$/, '').toLowerCase();
  return host === 'localhost' || host.endsWith('.local') || /^(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host);
}

// ---- joining a friend's hub ------------------------------------------------------
export function openJoin() {
  const url = field('Hub address', { max: 200, placeholder: 'For example 192.168.1.20:8766', caps: 'off', plain: true, mode: 'url' });
  const info = h('div', { class: 'so-box', hidden: true });
  const code = field('Join code', { max: 12, caps: 'characters', plain: true, placeholder: 'From the friend who hosts' });
  const handle = field('Your handle on that hub', { max: 24, caps: 'off', plain: true, value: conn().handle || '', hint: '3 to 24 letters, numbers, - or _ (no spaces).' });
  const step2 = h('div', { class: 'stack', hidden: true }, code.el, handle.el);
  let tested = null;
  const dlg = dialog({ title: 'Join a friend’s hub', ok: 'Check address',
    body: [h('p', { class: 'muted', text: 'Ask the friend who hosts for the address and the join code. Both are shown on their Me and hub tab.' }), url.el, info, step2,
      h('p', { class: 'fine', text: 'While you are on a friend’s hub your own hub rests. Your friends, party and orgs there are kept and come back when you leave.' })],
    send: async ({ fail }) => {
      if (!url.value) { fail('Type the hub address first.'); return false; }
      if (!tested || tested.asked !== url.value) {
        const r = await hubCall('test', { url: url.value });
        tested = { ...r, asked: url.value };
        info.hidden = false;
        put(info, h('b', { class: 'so-wrap', text: r.name || 'Hub' }),
          h('div', { class: 'muted', text: `${plural(r.users || 0, 'player')} · version ${r.version || '?'}` }),
          r.motd ? h('div', { class: 'so-wrap', text: r.motd }) : null,
          r.haveAccount ? h('div', { class: 'note', text: 'You have an account there already. No code needed.' }) : null,
          !r.encrypted && !isHomeAddress(r.url) ? h('div', { class: 'note warn', text: 'This connection is not encrypted: others on the way could read what you send. That is fine on a home network. Over the internet, ask your friend to set up HTTPS or a private network (the README explains how).' }) : null);
        if (!r.sameVersion) { fail('That hub runs a different version of Verse Companion. Both sides need the same version.'); return false; }
        if (r.registration === 'closed' && !r.haveAccount) { fail('That hub is not taking new players right now.'); return false; }
        step2.hidden = !!r.haveAccount;
        const ok = dlg.el.querySelector('.sheet-foot .btn.primary');
        if (ok) ok.textContent = 'Join this hub';
        return false;
      }
      if (!tested.haveAccount && (!code.value || !handle.value)) { fail('Type the join code and the handle you want there.'); return false; }
      await hubCall('join', { url: tested.url, code: code.value, handle: handle.value });
      return true;
    }, done: 'Joined. You are on your friend’s hub now.' });
  url.input.addEventListener('input', () => { if (tested && tested.asked !== url.value) { tested = null; info.hidden = true; step2.hidden = true; const ok = dlg.el.querySelector('.sheet-foot .btn.primary'); if (ok) ok.textContent = 'Check address'; } });
}

// ---- the admin's list of players --------------------------------------------------
function openPlayersAdmin() {
  const box = h('div', { class: 'so-live' }, h('p', { class: 'muted', text: 'Loading…' }));
  const draw = async () => {
    let users = [];
    try { users = (await hubAsk('admin.users')).users || []; } catch (e) { put(box, h('p', { class: 'note warn', text: e.message })); return; }
    put(box, h('p', { class: 'muted', text: 'Removing a player deletes their account on this hub with everything on it. To keep them out, also make a new join code.' }),
      h('div', { class: 'so-list' }, users.map((u) => playerRow({ ...u, status: u.online ? 'online' : 'offline' }, {
        sub: [u.admin ? 'Runs this hub' : '', u.online ? 'Online' : (u.seen ? 'Seen ' + fmt.ago(u.seen) : 'Offline'), plural(u.orgs || 0, 'org'), 'since ' + fmt.day(u.created)].filter(Boolean).join(' · '),
        right: u.admin ? null : button('Remove', 'ghost danger', async (b) => {
          if (!(await confirmSheet('Remove ' + u.handle + '?', 'Their account, friendships, party and org memberships on this hub are deleted. This cannot be undone.', 'Remove', true))) return;
          if (await tap(b, () => hubDo('admin.remove', { id: u.id }), `${u.handle} was removed.`)) draw();
        }) }))));
  };
  openSheet({ title: 'Players on this hub', body: box, wide: true });
  draw();
}

export function meTab() {
  const profile = h('div', { class: 'card' });
  const ships = h('div', { class: 'card' });
  const hubBox = h('div', { class: 'card' });
  const hostBox = h('div', { class: 'card' });
  const adminBox = h('div', { class: 'card' });
  const el = h('div', { class: 'so-tab' }, h('div', { class: 'so-cols' }, h('div', { class: 'stack' }, profile, ships), h('div', { class: 'stack' }, hubBox, hostBox, adminBox)));

  // ---- profile forms ----
  function editText(title, key, value, opts) {
    const f = field(title, { value, ...opts });
    dialog({ title, done: 'Saved.', body: [f.el], send: () => hubDo('me.set', { [key]: f.value }) });
  }
  async function pickDoing(btn) {
    const it = await pickSheet({ title: 'What are you doing?', items: DOING.map((t) => ({ id: t, title: t })), placeholder: 'Search, or type your own', custom: true });
    if (it) tap(btn, () => hubDo('me.set', { activity: it.title.slice(0, 60) }));
  }
  async function pickWhere(btn) {
    const v = await pickPlace({ title: 'Where are you?' });
    if (v) tap(btn, () => hubDo('me.set', { place: v.slice(0, 60) }));
  }
  async function pickFlying(btn) {
    const v = await pickShip({ title: 'What are you flying?' });
    if (v) tap(btn, () => hubDo('me.set', { ship: v.slice(0, 40) }));
  }
  function rename() {
    const m = state().me;
    const f = field('New handle', { max: 24, value: m ? m.handle : '', caps: 'off', plain: true, hint: '3 to 24 letters, numbers, - or _ (no spaces). Friends, party and orgs stay as they are.' });
    dialog({ title: 'Change my handle', ok: 'Change', done: 'Handle changed.', body: [f.el], send: () => hubDo('me.rename', { handle: f.value }) });
  }
  async function remove(btn) {
    const c = conn(), s = state();
    const where = s.hub && s.hub.name ? `“${s.hub.name}”` : 'this hub';
    if (!(await confirmSheet('Delete my account on ' + where + '?', 'Your friendships, requests, party, beacons, group posts and org memberships on this hub are deleted. An org you own passes to its highest-ranked member, or is deleted when you are alone in it. This cannot be undone.' + (c.mode === 'demo' ? ' (This is the demo hub: restarting the helper brings it all back.)' : ''), 'Delete my account', true))) return;
    tap(btn, () => hubDo('me.delete', { confirm: true }), 'Account deleted.');
  }
  async function addShip(btn, list) {
    const v = await pickShip({ title: 'Add a ship to your list' });
    if (!v) return;
    if (list.some((x) => x.toLowerCase() === v.toLowerCase())) { toast('That ship is on your list already.'); return; }
    tap(btn, () => hubDo('me.ships', { ships: [...list, v.slice(0, 40)] }), v + ' added.');
  }
  async function fromHangar(btn, list) {
    let mine = [];
    try { mine = await myHangar(); } catch { mine = []; }
    if (!mine.length) { toast('Your hangar list is empty. Fill it under More, Ships.'); return; }
    if (list.length && !(await confirmSheet('Replace your ship list?', `Your list here becomes the ${plural(mine.length, 'ship')} you saved under More, Ships.`, 'Replace'))) return;
    tap(btn, () => hubDo('me.ships', { ships: mine.slice(0, 60) }), 'Ship list updated.');
  }

  // ---- hub forms ----
  function hubSettings() {
    const hb = state().hub || {};
    const name = field('Hub name', { max: 40, value: hb.name });
    const motd = field('Message of the day', { max: 200, value: hb.motd, area: true, rows: 2, placeholder: 'Shown to everyone on this hub' });
    dialog({ title: 'Hub name and message', done: 'Saved.', body: [name.el, motd.el], send: () => hubDo('admin.set', { name: name.value || undefined, motd: motd.value }) });
  }
  async function newCode(btn) {
    if (!(await confirmSheet('Make a new join code?', 'The old code stops working for new players. Players already on your hub are not affected.', 'New code'))) return;
    tap(btn, () => hubDo('admin.code', { regenerate: true }), 'New join code made.');
  }
  function changePort() {
    const c = conn();
    const f = field('Port', { max: 5, value: String(c.hosting.port || 8766), mode: 'numeric', plain: true, hint: 'Between 1024 and 65535, and not the port your tablet uses. The usual one is 8766.' });
    dialog({ title: 'Hub port', done: 'Port changed.', body: [f.el], send: ({ fail }) => {
      const n = Math.round(Number(f.value));
      if (!(n >= 1024 && n <= 65535)) { fail('Pick a port between 1024 and 65535.'); return false; }
      return hubCall('host', { on: true, port: n });
    } });
  }
  async function leaveHub(btn) {
    if (!(await confirmSheet('Leave this hub?', 'You go back to your own hub. Your account here is kept, so you can join again later without a code.', 'Leave'))) return;
    tap(btn, () => hubCall('leave'), 'You are back on your own hub.');
  }

  function refresh() {
    const s = state(), c = conn(), m = s.me, hb = s.hub || {};
    if (!m) return;
    sync(profile, sigOf(m.handle, m.display, m.status, m.activity, m.place, m.ship, m.bio, m.open, m.created), () => [
      head('My profile'),
      h('div', { class: 'so-ph' }, avatar(m.status === 'hidden' ? { ...m, status: 'offline' } : m, 56),
        h('div', { class: 'grow' }, h('div', { class: 'so-ph-name', text: m.display || m.handle }), h('div', { class: 'so-ph-handle sel', text: '@' + m.handle }),
          h('div', { class: 'muted', text: m.status === 'hidden' ? 'Hidden: others see you as offline' : presence(m) }))),
      h('div', { class: 'label so-gap', text: 'Status' }),
      h('div', { class: 'so-choices' }, STATUS.map(([v, l]) => choice(l, m.status === v, set({ status: v })))),
      pickRow('Display name', m.display, 'Not set: others see your handle', () => editText('Display name', 'display', m.display, { max: 40 }), set({ display: '' })),
      pickRow('Doing', m.activity, 'Not set', pickDoing, set({ activity: '' })),
      pickRow('Where', m.place, 'Not set', pickWhere, set({ place: '' })),
      pickRow('Flying', m.ship, 'Not set', pickFlying, set({ ship: '' })),
      pickRow('About me', m.bio, 'Not set', () => editText('About me', 'bio', m.bio, { max: 300, area: true, rows: 4 }), set({ bio: '' })),
      toggleRow('Anyone on this hub may invite me to a party', 'Off: only friends and org-mates can.', m.open, (v) => hubDo('me.set', { open: v })),
      h('p', { class: 'note', text: 'Nothing here is read from the game. Other players only ever see what you type or pick on this tab.' }),
      h('div', { class: 'so-actrow so-low' }, button('Change handle', 'ghost', rename, 'edit'), button('Delete my account', 'ghost danger', remove)),
    ]);
    const list = m.ships || [];
    sync(ships, sigOf(list), () => [
      head('My ships', list.length ? String(list.length) : ''),
      h('p', { class: 'muted', text: 'Friends see this list, and your orgs add it to their fleet. Tap a ship to take it off.' }),
      list.length ? h('div', { class: 'chips so-gap' }, list.map((name) => h('button', { type: 'button', class: 'chip so-chipwrap so-shipchip', 'aria-label': 'Remove ' + name, onclick: (e) => tap(e.currentTarget, () => hubDo('me.ships', { ships: list.filter((x) => x !== name) }), name + ' removed.') }, name, h('span', { class: 'x', text: '✕' }))))
        : emptyBox('', 'No ships listed yet.'),
      h('div', { class: 'so-actrow' }, button('Add a ship', '', (b) => addShip(b, list), 'plus'), button('Use my hangar list', '', (b) => fromHangar(b, list), 'ship')),
    ]);

    const modeText = c.mode === 'demo' ? 'Demo hub' : c.mode === 'remote' ? 'A friend’s hub' : 'Your own hub, on this PC';
    sync(hubBox, sigOf(hb, c.mode, c.url, c.state, c.detail), () => [
      head('This hub'),
      h('div', { class: 'so-ptitle so-wrap', text: hb.name || 'Hub' }),
      h('div', { class: 'chips so-gap' }, h('span', { class: 'chip ' + (c.mode === 'demo' ? 'warn' : 'acc'), text: modeText }),
        hb.admin ? h('span', { class: 'chip', text: 'You run it' }) : null,
        h('span', { class: 'chip', text: `${hb.online ?? 0} online · ${plural(hb.users ?? 0, 'player')}` }),
        hb.registration === 'closed' ? h('span', { class: 'chip off', text: 'Closed to new players' }) : null),
      hb.motd ? h('p', { class: 'so-pre so-gap', text: hb.motd }) : null,
      c.mode === 'remote' ? h('div', { class: 'fine sel so-gap', text: c.url }) : null,
      c.mode === 'demo' ? h('p', { class: 'note warn', text: 'Demo mode: every player, org and post here is made up, they answer by themselves, and nothing is saved. Start the helper without the demo to use your own hub.' }) : null,
      c.mode === 'local' ? h('p', { class: 'muted so-gap', text: 'There is no central server. Every helper has its own hub; to play together, one of you hosts and the others join.' }) : null,
      c.mode === 'remote' ? h('div', { class: 'so-actrow' }, button('Leave this hub', '', leaveHub)) : null,
    ]);

    const hs = c.hosting || {};
    hostBox.hidden = c.mode !== 'local';
    if (c.mode === 'local') sync(hostBox, sigOf(hs), () => [
      head('Play with friends'),
      toggleRow('Let friends use my hub', hs.on ? 'Friends can join while this helper is running.' : 'Off: only you are on it.', hs.on, (v) => hubCall('host', { on: v })),
      hs.error ? h('p', { class: 'note warn', text: hs.error }) : null,
      hs.on ? h('div', { class: 'so-box' },
        h('div', { class: 'label', text: 'Give your friends this address…' }),
        (hs.addresses || []).length ? (hs.addresses || []).map((a) => h('div', { class: 'so-code sel', text: `${hs.https ? 'https' : 'http'}://${a}:${hs.port}` })) : h('div', { class: 'muted', text: 'This PC has no network address right now.' }),
        h('div', { class: 'label so-gap', text: '…and this join code' }),
        h('div', { class: 'so-code big sel', text: hs.code || '········' }),
        h('p', { class: 'fine', text: 'The address works for friends on your home network. For friends elsewhere, see “Playing with other people” in the README: it explains the options and what to watch out for.' + (hs.https ? '' : ' The connection is not encrypted.') }),
        h('div', { class: 'so-actrow' }, button('New join code', '', newCode, 'key'), button('Change port', 'ghost', changePort))) : null,
      h('div', { class: 'so-actrow' }, button('Join a friend’s hub', '', () => { if (hs.on) toast('Stop sharing your own hub first.'); else openJoin(); }, 'link')),
    ]);

    adminBox.hidden = !hb.admin;
    if (hb.admin) sync(adminBox, sigOf(hb.name, hb.motd, hb.registration, c.mode), () => [
      head('Running this hub'),
      toggleRow('New players can join', hb.registration === 'closed' ? 'Closed: nobody new can make an account.' : 'Anyone with the address and the join code can make an account.', hb.registration !== 'closed', (v) => hubDo('admin.set', { registration: v ? 'open' : 'closed' })),
      h('div', { class: 'so-actrow' }, button('Hub name and message', '', hubSettings, 'edit'), button('Players on this hub', '', openPlayersAdmin, 'users')),
      h('p', { class: 'fine', text: 'As the player who runs the hub you can also close any beacon or group post.' }),
    ]);
  }
  return { el, refresh };
}
