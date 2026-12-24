// Settings: the game connection, this tablet's options, helper options, and
// what the app is and is not.
import { h, clear, api, state, prefs, toast, openSheet, confirmSheet, switchRow, subnav, fmt, setText, setAwake } from '../core.js';
import { linkHelp, LINK_TEXT } from '../widgets.js';
import { ALERTS, speak } from '../alerts.js';

export default {
  id: 'settings',
  title: 'Settings',
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="3.2"/><path d="M12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21M5.6 5.6l1.8 1.8M16.6 16.6l1.8 1.8M5.6 18.4l1.8-1.8M16.6 7.4l1.8-1.8"/></svg>',

  mount(root, ctx) {
    let tab = 'connection';
    const body = h('div', { class: 'stack' });
    const nav = h('div');
    root.append(nav, body);
    let helper = null;      // settings stored on the PC
    let help = null;
    let statusEls = null;

    const drawNav = () => { clear(nav).append(subnav([{ id: 'connection', label: 'Game connection' }, { id: 'tablet', label: 'This tablet' }, { id: 'helper', label: 'Helper on the PC' }, { id: 'about', label: 'About' }], tab, (t) => { tab = t; draw(); })); };

    async function saveHelper(patch, quiet) {
      try {
        helper = await api('/api/settings', { method: 'PUT', body: patch });
        if (!quiet) toast('Saved', 'ok');
      } catch (e) { toast(e.message, 'bad'); }
    }

    function connection() {
      help = linkHelp(ctx.go);
      const chip = h('span', { class: 'chip' });
      const facts = h('dl', { class: 'kv' });
      statusEls = { chip, facts };
      const pass = h('input', { class: 'input', type: 'text', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', placeholder: helper && helper.passphraseSet ? 'A passphrase is saved. Paste a new one to replace it.' : 'Paste the passphrase from the game' });
      const dir = h('input', { class: 'input', type: 'text', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', placeholder: 'For example D:\\Games\\StarCitizen', value: (helper && helper.gameDir) || '' });
      const addr = h('input', { class: 'input', type: 'text', autocomplete: 'off', autocapitalize: 'off', placeholder: '127.0.0.1:2942 (leave empty for the standard one)', value: (helper && helper.telemetryAddr) || '' });
      body.append(
        h('div', { class: 'card stack' }, h('h3', { style: { marginBottom: 0 } }, 'Status', h('span', { class: 'right' }, chip)), facts,
          h('div', { class: 'row wrap' },
            h('button', { class: 'btn', type: 'button', text: 'Try again now', onclick: () => api('/api/retry', { method: 'POST' }).then(() => toast('Trying again…')).catch((e) => toast(e.message, 'bad')) }),
            h('button', { class: 'btn ghost', type: 'button', text: 'Diagnostics', onclick: diagnostics }))),
        help.el,
        h('div', { class: 'card stack' }, h('h3', { text: 'Passphrase' }),
          h('p', { class: 'muted', text: 'Normally the helper reads this from your own game profile by itself. If it cannot, press the “Game Telemetry Passphrase” button in the game options (it copies the passphrase), then paste it here.' }),
          pass,
          h('div', { class: 'row wrap' },
            h('button', { class: 'btn primary', type: 'button', text: 'Save passphrase', onclick: async () => { if (!pass.value.trim()) return toast('Paste the passphrase first.', 'bad'); await saveHelper({ passphrase: pass.value.trim() }); pass.value = ''; draw(); } }),
            helper && helper.passphraseSet ? h('button', { class: 'btn ghost', type: 'button', text: 'Forget saved passphrase', onclick: async () => { await saveHelper({ passphrase: '' }); draw(); } }) : null)),
        h('div', { class: 'card stack' }, h('h3', { text: 'Where the game is installed' }),
          h('p', { class: 'muted', text: 'Only needed if the helper cannot find the game. Enter the folder that contains LIVE (and PTU).' }),
          dir, h('div', null, h('button', { class: 'btn', type: 'button', text: 'Save folder', onclick: () => saveHelper({ gameDir: dir.value.trim() }) })),
          h('label', { class: 'field' }, h('span', { text: 'Telemetry address (advanced)' }), addr),
          h('div', null, h('button', { class: 'btn', type: 'button', text: 'Save address', onclick: () => saveHelper({ telemetryAddr: addr.value.trim() }) }))));
      drawStatus();
    }

    function drawStatus() {
      if (!statusEls || tab !== 'connection') return;
      const link = state.status && state.status.link;
      const [text, kind] = !state.online ? ['Helper offline', 'bad'] : link ? (LINK_TEXT[link.state] || [link.state, 'warn']) : ['Connecting…', 'warn'];
      setText(statusEls.chip, text);
      statusEls.chip.className = 'chip ' + kind;
      const rows = [];
      if (link) {
        rows.push(['Address', link.addr || '–'], ['Passphrase from', link.passFrom || 'not found'],
          ['Update rate from game', link.hz ? fmt.num(link.hz, 0) + ' per second' : '–'], ['Frames received', fmt.int(link.frames)],
          ['Buttons the game accepts', link.actions ? String(link.actions) : link.state === 'live' ? 'none (set Game Telemetry Actions to Yes)' : '–'],
          ['Game.log', link.logFound ? 'found' : link.demo ? 'not used in demo' : 'not found or switched off']);
      }
      const sig = JSON.stringify(rows);
      if (statusEls.facts._sig !== sig) {
        statusEls.facts._sig = sig;
        clear(statusEls.facts);
        for (const [k, v] of rows) statusEls.facts.append(h('dt', { text: k }), h('dd', { text: v }));
      }
      if (help) help.update();
    }

    async function diagnostics() {
      try {
        const d = await api('/api/diagnostics');
        const lines = [
          `Verse Companion ${d.version} on ${d.os}${d.demo ? ' (demo mode)' : ''}`,
          `Helper started: ${fmt.dayTime(d.started)}`,
          `Addresses: ${(d.addresses || []).map((a) => a + ':' + d.port).join(', ') || 'none found'}`,
          `Paired devices: ${d.paired}   ·   updates to tablets: ${d.pushHz} per second`,
          '', `Link: ${d.link.state}${d.link.detail ? ' — ' + d.link.detail : ''}`,
          `Telemetry address: ${d.link.addr || '–'}   ·   passphrase from: ${d.link.passFrom || 'none'}`,
          `Frames: ${d.link.frames}   ·   actions: ${d.link.actions}`,
          `Last error: ${d.telemetry.lastError || 'none'}`,
          `Passphrases found in: ${(d.telemetry.candidates || []).join(', ') || 'nowhere'}   ·   refused: ${d.telemetry.refused}`,
          `Game folders found: ${(d.telemetry.found || []).join(', ') || 'none'}`,
          `Folders checked: ${(d.telemetry.checked || []).length}`,
          `Game.log: ${d.gameLog || 'not found'}`,
          '', `Settings file: ${d.configPath}`, `Saved data: ${d.dataDir}`,
          `Hub: ${JSON.stringify(d.hub || {})}`,
          '', `This tablet: ${navigator.userAgent}`, `Screen: ${innerWidth} x ${innerHeight}, pixel ratio ${devicePixelRatio}`,
        ];
        openSheet({ title: 'Diagnostics', wide: true, body: h('pre', { class: 'sel', style: { whiteSpace: 'pre-wrap', margin: 0, fontSize: '13px', lineHeight: 1.5 }, text: lines.join('\n') }),
          actions: [{ label: 'Close', kind: 'primary' }] });
      } catch (e) { toast(e.message, 'bad'); }
    }

    function tablet() {
      const alerts = h('div');
      for (const a of ALERTS) alerts.append(switchRow(a.label, '', prefs.get('alert.' + a.id, true), (v) => prefs.set('alert.' + a.id, v)));
      body.append(
        h('div', { class: 'card' }, h('h3', { text: 'Screens' }),
          switchRow('Switch between Flight, Ground and On Foot by itself', 'Follows whether you are at the controls of a ship, driving a ground vehicle or walking.', prefs.get('autoSwitch', true), (v) => prefs.set('autoSwitch', v)),
          switchRow('Open the matching button pad by itself', 'For example the Mining pad when you switch the seat to mining mode.', prefs.get('autoPad', true), (v) => prefs.set('autoPad', v)),
          switchRow('Show speed in km/h', 'Off shows metres per second, like the ship HUD.', prefs.get('kmh', false), (v) => prefs.set('kmh', v)),
          switchRow('Keep the screen awake', 'Plays an invisible silent video so the tablet does not sleep. If it still dims, set Auto-Lock to Never in the iPad settings while you play.', prefs.get('awake', false), async (v) => { prefs.set('awake', v); const ok = await setAwake(v); if (v && !ok) toast('The browser did not allow it.', 'bad'); })),
        h('div', { class: 'card' }, h('h3', { text: 'Warnings' }),
          h('p', { class: 'muted', style: { marginBottom: '6px' }, text: 'Warnings show as a banner at the top. They only tell you things: they never press anything in the game.' }),
          switchRow('Speak warnings aloud', 'Uses the tablet’s own voice.', prefs.get('voice', false), (v) => { prefs.set('voice', v); if (v) speak('Voice warnings on', true); }),
          h('div', { class: 'setting' }, h('div', { class: 'grow' }, h('b', { text: 'Test the voice' }), h('span', { text: 'If you hear nothing, check the mute switch and volume.' })),
            h('button', { class: 'btn small', type: 'button', text: 'Speak', onclick: () => speak('Shields low. Missile.', true) })),
          alerts));
    }

    function helperTab() {
      if (!helper) { body.append(h('div', { class: 'empty', text: 'Could not load the helper settings.' })); return; }
      const rate = h('div', { class: 'seg' }, [5, 10, 20].map((n) => h('button', { type: 'button', class: helper.pushHz === n ? 'on' : '', text: n + ' / s', onclick: async () => { await saveHelper({ pushHz: n }); draw(); toast('Saved. Applies when the page reloads.', 'ok'); } })));
      body.append(
        h('div', { class: 'card' }, h('h3', { text: 'Helper on the PC' }),
          h('div', { class: 'setting' }, h('div', { class: 'grow' }, h('b', { text: 'Updates sent to tablets' }), h('span', { text: 'Higher is smoother; lower is easier on old tablets.' })), rate),
          switchRow('Read Game.log too', 'Adds contract results, blueprints you receive and shop purchases to the session log. Only lines about your own session are used.', helper.useGameLog, (v) => saveHelper({ useGameLog: v }, true)),
          helper.autoReadSupported ? switchRow('Auto-read the mining scan', 'Reads the scan numbers off the game’s own picture on the PC with the text reader built into Windows, and fills them in on Mining. It only looks while your seat is in mining or scanning mode and the game window is in front. The picture is never saved and never leaves the PC. Off unless you switch it on.' + (helper.autoRead && helper.autoReadState ? ' Now: ' + helper.autoReadState + '.' : ''), helper.autoRead, async (v) => { await saveHelper({ autoRead: v }, true); setTimeout(async () => { try { helper = await api('/api/settings'); draw(); } catch { /* keep what is shown */ } }, 2500); }) : null,
          helper.keysSupported ? switchRow('Allow keyboard buttons', 'Lets a button press one key combination on the PC, for things the game’s action list does not cover.', helper.allowKeys, async (v) => { await saveHelper({ allowKeys: v }, true); state.info = await api('/api/info'); }) : h('div', { class: 'setting' }, h('div', { class: 'grow' }, h('b', { text: 'Keyboard buttons' }), h('span', { text: 'Only available when the helper runs on Windows.' }))),
          helper.keysSupported ? switchRow('Only press keys while the game window is in front', 'Stops keys landing in another program.', helper.requireGameFocus, (v) => saveHelper({ requireGameFocus: v }, true)) : null),
        h('div', { class: 'card stack' }, h('h3', { text: 'This tablet’s pairing' }),
          h('p', { class: 'muted', text: 'Unpairing makes this tablet forget the helper. You will need the PIN from the helper window to pair again.' }),
          h('div', null, h('button', { class: 'btn danger', type: 'button', text: 'Unpair this tablet', onclick: async () => {
            if (!(await confirmSheet('Unpair', 'Unpair this tablet from the helper?', 'Unpair', true))) return;
            try { await api('/api/unpair', { method: 'POST' }); } catch { /* already gone */ }
            localStorage.removeItem('vc.token'); location.reload();
          } }))));
    }

    function about() {
      const p = (t) => h('p', { text: t });
      body.append(
        h('div', { class: 'card stack' }, h('h3', { text: 'What this is' }),
          p('Verse Companion is a second screen for Star Citizen. A small helper program on your gaming PC reads the game’s own local telemetry service and serves this app to tablets on your home network.'),
          p('It shows your ship and character live, lets you tap buttons for actions the game allows companion tools to trigger, and adds mining and blueprint tools plus a shelf of extras: trip planner, system map, ship reference, timers, checklists, crew payouts, logbook and a performance monitor.'),
          h('p', { class: 'fine', text: `Version ${(state.info && state.info.version) || ''}` })),
        h('div', { class: 'card stack' }, h('h3', { text: 'Unofficial' }),
          p('This is an unofficial, fan-made tool. It is not endorsed by or affiliated with Cloud Imperium Games or Roberts Space Industries. Star Citizen is a trademark of its owners. The app uses no game artwork or logos. It is free and must stay free.')),
        h('div', { class: 'card stack' }, h('h3', { text: 'Your data' }),
          p('Telemetry from your game stays on your PC and the devices you pair with it on your own network. The helper does not send it to the internet or to anyone else.'),
          state.info && state.info.social ? p('The Social and Org screens only ever share what you type or pick there yourself. Nothing from the game feed is put into them automatically.') : null,
          p('Buttons only act when you tap them. Nothing in the app presses a button for you, and warnings never trigger game actions.')),
        h('div', { class: 'card stack' }, h('h3', { text: 'Limits' }),
          p('The game decides what it reports and which actions it accepts. It does not report ammunition, exact position, or other players, and it does not let tools fire weapons or lock targets, so the app cannot either.'),
          p('Mining, blueprint, ship and star-map numbers come from community-extracted game data and can lag behind a patch. The break estimate and trip times are models, not guarantees.')),
        h('div', { class: 'card stack' }, h('h3', { text: 'Rules for companion tools' }),
          p('Tools that connect to the game fall under the Star Citizen Developer Terms and Licence published by Roberts Space Industries with the game’s SDK. In short: tools must be free, clearly unofficial, use only the official interface, act only on deliberate player input, and keep telemetry on the player’s own devices. A copy of the terms ships with the helper in the third_party folder. Whoever builds or shares this app should read and accept them.')),
        h('div', { class: 'card stack' }, h('h3', { text: 'Credits' }),
          p('Telemetry protocol definitions: Star Citizen SDK by Cloud Imperium Games, used under the Developer Terms and Licence.'),
          p('Game data for mining, blueprints, ships and the star map: scunpacked-data by the Star Citizen Wiki community.'),
          p('The rock-breaking estimate follows the formula used by the community BreakabilityChart project (MIT licence), checked against the game data.'),
          p('Built with Go, gRPC and Protocol Buffers.')));
    }

    function draw() {
      drawNav();
      clear(body);
      statusEls = null; help = null;
      if (tab === 'connection') connection();
      else if (tab === 'tablet') tablet();
      else if (tab === 'helper') helperTab();
      else about();
    }

    this.show = async (arg) => {
      if (arg) tab = arg;
      try { helper = await api('/api/settings'); } catch { helper = null; }
      draw();
    };
    this.onStatus = drawStatus;
    draw();
  },
};
