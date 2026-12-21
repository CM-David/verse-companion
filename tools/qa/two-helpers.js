// Two helpers side by side, driven through the real screens: A hosts its hub, B joins it.
// usage: node two-helpers.js <helper binary> <work dir> <shot dir>
// Starts both helpers itself (ports 8791-8794) and stops them at the end.
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const bin = process.argv[2];
const work = process.argv[3];
const shots = process.argv[4];
fs.rmSync(work, { recursive: true, force: true });
fs.mkdirSync(shots, { recursive: true });
let fails = 0;
const ok = (cond, what) => { console.log((cond ? 'ok   ' : 'FAIL ') + what); if (!cond) fails++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const procs = {};
function start(name, port, hubPort, pin) {
  const dir = path.join(work, name);
  fs.mkdirSync(dir, { recursive: true });
  const cfg = path.join(dir, 'config.json');
  if (!fs.existsSync(cfg)) fs.writeFileSync(cfg, JSON.stringify({ port, pin, hubPort }));
  const out = fs.openSync(path.join(dir, 'out.log'), 'a');
  const c = spawn(bin, ['-config', 'config.json'], { cwd: dir, stdio: ['ignore', out, out] });
  procs[name] = c;
  return c;
}
async function stop(name) { const c = procs[name]; if (!c) return; c.kill('SIGTERM'); await sleep(700); delete procs[name]; }
async function pair(base, pin) {
  for (let i = 0; i < 30; i++) {
    try {
      const r = await fetch(base + '/api/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin, name: 'test tablet' }) });
      const j = await r.json();
      if (j.token) return j.token;
    } catch (e) { /* not up yet */ }
    await sleep(300);
  }
  throw new Error('could not pair with ' + base);
}
async function open(b, base, tok, errors, tag) {
  const ctx = await b.newContext({ viewport: { width: 1180, height: 820 }, hasTouch: true, deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  p.on('console', (m) => { if (m.type() === 'error') errors.push(tag + ': ' + m.text()); });
  p.on('pageerror', (e) => errors.push(tag + ': PAGEERROR ' + e.message));
  await p.addInitScript((t) => { localStorage.setItem('vc.token', t); localStorage.setItem('vc.autoSwitch', 'false'); }, tok);
  await p.goto(base);
  await p.waitForSelector('#rail button[data-id="social"]');
  return p;
}
const ui = (p) => {
  const S = p.locator('section.screen[data-id="social"]');
  const O = p.locator('section.screen[data-id="org"]');
  return {
    p, S, O,
    btn: (name, root = p) => root.getByRole('button', { name, exact: true }).first(),
    sheet: () => p.locator('.sheet').last(),
    go: async (id) => { await p.click(`#rail button[data-id="${id}"]`); await p.waitForTimeout(350); },
    tab: async (root, name) => { await root.locator('.subnav button', { hasText: name }).first().click(); await p.waitForTimeout(300); },
    toast: async () => (await p.locator('#toast').textContent()) || '',
    shot: (n) => p.screenshot({ path: `${shots}/${n}.png` }),
  };
};
const until = async (fn, ms = 9000, step = 250) => { const end = Date.now() + ms; for (;;) { try { if (await fn()) return true; } catch (e) { /* keep trying */ } if (Date.now() > end) return false; await sleep(step); } };

(async () => {
  start('a', 8791, 8792, '111111');
  start('b', 8793, 8794, '222222');
  const A0 = 'http://127.0.0.1:8791', B0 = 'http://127.0.0.1:8793';
  const tokA = await pair(A0, '111111'), tokB = await pair(B0, '222222');
  const b = await chromium.launch();
  const errors = [];
  const a = ui(await open(b, A0, tokA, errors, 'A'));
  const bb = ui(await open(b, B0, tokB, errors, 'B'));

  // ---- 1. A: first run on an empty hub of its own ----
  await a.go('social');
  await a.S.getByText('Choose your handle').waitFor({ timeout: 8000 });
  await a.S.locator('input').first().fill('Alpha_One');
  await a.btn('Create my account', a.S).click();
  await a.S.locator('.subnav').waitFor({ timeout: 8000 });
  ok(true, 'A made an account on its own hub');
  for (const t of ['People', 'Party', 'Beacons', 'Groups', 'Notices', 'Me and hub']) { await a.tab(a.S, t); }
  await a.shot('01-a-own-hub');
  ok(await a.S.getByText('Your own hub, on this PC').isVisible(), 'A: hub card says it is the own hub');
  ok(await a.S.getByText('Running this hub').isVisible(), 'A runs its own hub (admin card shown)');
  await a.go('org');
  await a.p.waitForTimeout(600);
  ok(await a.O.getByText('Find an org').isVisible().catch(() => false) || await a.O.getByRole('button', { name: 'Start an org' }).isVisible().catch(() => false), 'A: Org opens on find-or-start when in no org');
  await a.shot('02-a-org-empty');

  // ---- 2. A hosts ----
  await a.go('social');
  await a.tab(a.S, 'Me and hub');
  await a.S.locator('.so-toggle', { hasText: 'Let friends use my hub' }).click();
  const hosting = await until(async () => (await a.S.locator('.so-code.big').count()) > 0, 8000);
  ok(hosting, 'A: hosting switched on, join code shown');
  const code = hosting ? ((await a.S.locator('.so-code.big').textContent()) || '').trim() : '';
  const addrs = await a.S.locator('.so-code:not(.big)').allTextContents();
  console.log('     addresses shown:', JSON.stringify(addrs), 'code length', code.length);
  ok(/^[A-Z0-9]{8}$/.test(code), 'join code is 8 characters');
  ok(addrs.length >= 1 && addrs.every((x) => /^http:\/\/[^ ]+:8792$/.test(x)), 'address lines carry the hub port');
  await a.shot('03-a-hosting');

  // ---- 3. B: own account, then joins A ----
  await bb.go('social');
  await bb.S.getByText('Choose your handle').waitFor({ timeout: 8000 });
  await bb.S.locator('input').first().fill('Bravo_Two');
  await bb.btn('Create my account', bb.S).click();
  await bb.S.locator('.subnav').waitFor({ timeout: 8000 });
  await bb.tab(bb.S, 'Me and hub');
  await bb.btn('Join a friend’s hub', bb.S).click();
  await bb.sheet().waitFor();
  // wrong code first
  await bb.sheet().locator('input').first().fill('127.0.0.1:8792');
  await bb.btn('Check address', bb.sheet()).click();
  const tested = await until(async () => await bb.sheet().getByRole('button', { name: 'Join this hub' }).isVisible(), 8000);
  ok(tested, 'B: address checked, hub answered');
  console.log('     hub info:', ((await bb.sheet().locator('.so-box').first().textContent()) || '').slice(0, 120));
  await bb.shot('04-b-join-check');
  const inputs = bb.sheet().locator('.stack:not([hidden]) input');
  await inputs.nth(0).fill('WRONG123');
  ok(((await inputs.nth(1).inputValue()) || '') === 'Bravo_Two', 'B: handle is pre-filled with the own handle');
  await bb.btn('Join this hub', bb.sheet()).click();
  await bb.p.waitForTimeout(1200);
  const refusal = ((await bb.sheet().textContent().catch(() => '')) || '');
  ok(/code/i.test(refusal) && await bb.sheet().isVisible(), 'B: a wrong join code is refused and the dialog stays open');
  await inputs.nth(0).fill(code);
  await bb.btn('Join this hub', bb.sheet()).click();
  const joined = await until(async () => await bb.S.getByText('A friend’s hub').isVisible(), 10000);
  ok(joined, 'B joined A’s hub');
  ok(await until(async () => /2 players/.test((await bb.S.locator('.so-tab:not([hidden])').textContent()) || ''), 6000), 'B sees two players on the hub');
  ok(!(await bb.S.getByText('Running this hub').isVisible().catch(() => false)), 'B does not get the admin card on A’s hub');
  await bb.shot('05-b-joined');

  // ---- 4. friends, both ways live ----
  await bb.tab(bb.S, 'People');
  await bb.S.locator('input[placeholder^="Start of"]').fill('alp');
  await bb.btn('Search', bb.S).click();
  await bb.S.getByText('Alpha_One').first().waitFor({ timeout: 6000 });
  await bb.btn('Add friend', bb.S).click();
  await a.tab(a.S, 'People');
  ok(await until(async () => await a.S.getByRole('button', { name: 'Accept', exact: true }).first().isVisible(), 9000), 'A sees B’s friend request without reloading');
  await a.btn('Accept', a.S).click();
  const friendRows = (u) => u.S.locator('.so-cols > .stack').first().locator('.so-row').count();
  ok(await until(async () => (await friendRows(a)) === 1, 6000), 'A has one friend');
  ok(await until(async () => (await friendRows(bb)) === 1, 9000), 'B sees the friendship without reloading');
  await a.shot('06-a-people');

  // ---- 5. party ----
  await a.tab(a.S, 'Party');
  await a.btn('Start a party', a.S).click();
  await a.sheet().locator('input').first().fill('Two helper run');
  await a.btn('Start', a.sheet()).click();
  await a.S.getByText('You lead this party').waitFor({ timeout: 6000 });
  await a.btn('Invite', a.S).click();
  await a.sheet().waitFor();
  await a.sheet().getByRole('button', { name: 'Invite', exact: true }).first().click();
  await a.p.waitForTimeout(500);
  await a.sheet().getByRole('button', { name: 'Close' }).click();
  await bb.tab(bb.S, 'Party');
  ok(await until(async () => await bb.S.getByText('Party invites').isVisible(), 9000), 'B gets the party invite');
  await bb.btn('Join', bb.S).click();
  await bb.S.getByText('Party chat').waitFor({ timeout: 8000 });
  const memberRows = (u) => u.S.locator('.so-party .stack').first().locator('.card').last().locator('.so-row').count();
  ok(await until(async () => (await memberRows(a)) === 2, 9000), 'A sees B in the party');
  await a.S.locator('input[placeholder="Message your party"]').fill('Hello Bravo');
  await a.btn('Send', a.S).click();
  ok(await until(async () => await bb.S.locator('.so-cl', { hasText: 'Hello Bravo' }).isVisible(), 9000), 'B receives A’s chat line');
  await bb.S.locator('.so-call', { hasText: 'On my way' }).click();
  ok(await until(async () => await a.S.locator('.so-cl', { hasText: 'On my way' }).isVisible(), 9000), 'A receives B’s quick call');
  await a.btn('Ready check', a.S).click();
  ok(await until(async () => await bb.S.getByRole('button', { name: 'I am ready', exact: true }).isVisible(), 9000), 'B is asked by the ready check');
  await bb.btn('I am ready', bb.S).click();
  await bb.p.waitForTimeout(1500);
  console.log('     A ready box:', ((await a.S.locator('.so-ready').textContent().catch(() => '')) || '').replace(/\s+/g, ' ').slice(0, 160));
  await a.shot('07-a-party');
  await bb.shot('08-b-party');

  // ---- 6. beacon ----
  await bb.tab(bb.S, 'Beacons');
  await bb.btn('Light a beacon', bb.S).click();
  await bb.sheet().locator('.so-kinds .so-choice').first().click();
  await bb.sheet().locator('input[placeholder^="For example: downed"]').fill('Two helper beacon');
  await bb.btn('Light it', bb.sheet()).click();
  await a.tab(a.S, 'Beacons');
  ok(await until(async () => (await a.S.locator('.so-beacon:not(.mine)').count()) === 1, 9000), 'A sees B’s beacon');
  await a.S.locator('.so-beacon:not(.mine)').first().getByRole('button', { name: 'I am coming' }).click();
  ok(await until(async () => await bb.S.locator('.so-beacon.mine .chip.ok').first().isVisible(), 9000), 'B sees that A is coming');
  await bb.shot('09-b-beacon');

  // ---- 7. org ----
  await a.go('org');
  await a.btn('Start an org', a.O).click();
  await a.sheet().locator('input').first().fill('Test Wing');
  await a.sheet().locator('input').nth(1).fill('twg');
  await a.sheet().locator('.so-choice').first().click();
  await a.btn('Start', a.sheet()).click();
  ok(await until(async () => await a.O.locator('.so-ph-name', { hasText: 'Test Wing' }).isVisible(), 8000), 'A founded an org');
  await a.tab(a.O, 'Members');
  await a.btn('Invite a player', a.O).click();
  await a.sheet().locator('input').first().fill('Bravo_Two');
  await a.btn('Invite', a.sheet()).click();
  await a.p.waitForTimeout(800);
  ok(await until(async () => await bb.p.locator('#rail button[data-id="org"] .dot').isVisible(), 9000), 'B’s Org icon shows a dot for the invite');
  await bb.go('org');
  await bb.p.waitForTimeout(800);
  await bb.shot('10-b-org-invite');
  const card = bb.O.locator('.og-card', { hasText: 'Test Wing' }).first();
  ok(await until(async () => await card.isVisible(), 8000), 'B finds the org');
  await card.click();
  await bb.sheet().waitFor();
  await bb.btn('Accept invite', bb.sheet()).click();
  ok(await until(async () => await bb.O.locator('.so-ph-name', { hasText: 'Test Wing' }).isVisible(), 8000), 'B accepted and landed in the org');
  const orgRows = () => a.O.locator('.so-tab:not([hidden]) .so-row').count();
  ok(await until(async () => (await orgRows()) === 2, 9000), 'A sees two members');
  await a.tab(a.O, 'Operations');
  await a.btn('Plan an operation', a.O).click();
  await a.sheet().locator('input').first().fill('Joint op');
  await a.btn('Plan it', a.sheet()).click();
  await bb.tab(bb.O, 'Operations');
  ok(await until(async () => await bb.O.locator('.og-op', { hasText: 'Joint op' }).isVisible(), 9000), 'B sees the planned operation');
  await bb.O.locator('.og-op', { hasText: 'Joint op' }).locator('.so-choice', { hasText: 'Yes' }).click();
  ok(await until(async () => await a.O.locator('.og-op', { hasText: 'Joint op' }).locator('.so-choice', { hasText: /Yes · 1/ }).isVisible(), 9000), 'A sees B’s answer');
  await a.shot('11-a-org-ops');

  // ---- 8. leave and come back ----
  await bb.go('social');
  await bb.tab(bb.S, 'Me and hub');
  await bb.btn('Leave this hub', bb.S).click();
  await bb.btn('Leave', bb.sheet()).click();
  ok(await until(async () => await bb.S.getByText('Your own hub, on this PC').isVisible(), 9000), 'B left and is back on its own hub');
  await bb.tab(bb.S, 'People');
  ok((await friendRows(bb)) === 0, 'B’s own hub has none of A’s friends');
  await bb.tab(bb.S, 'Me and hub');
  await bb.btn('Join a friend’s hub', bb.S).click();
  await bb.sheet().locator('input').first().fill('http://127.0.0.1:8792');
  await bb.btn('Check address', bb.sheet()).click();
  ok(await until(async () => await bb.sheet().getByText('You have an account there already').isVisible(), 8000), 'B: the hub remembers the account, no code needed');
  await bb.btn('Join this hub', bb.sheet()).click();
  ok(await until(async () => await bb.S.getByText('A friend’s hub').isVisible(), 10000), 'B is back on A’s hub');
  await bb.tab(bb.S, 'People');
  ok(await until(async () => (await friendRows(bb)) === 1, 8000), 'B’s friend on A’s hub is still there');

  // ---- 9. host stops, host restarts ----
  await a.go('social');
  await a.tab(a.S, 'Me and hub');
  await a.S.locator('.so-toggle', { hasText: 'Let friends use my hub' }).click();
  ok(await until(async () => (await a.S.locator('.so-code.big').count()) === 0, 8000), 'A switched hosting off');
  const offline = await until(async () => /offline|cannot reach|not reach|no answer/i.test((await bb.S.textContent()) || ''), 40000, 500);
  ok(offline, 'B is told the hub is offline');
  await bb.shot('12-b-offline');
  console.log('     B banner:', ((await bb.S.locator('.banner, .note, .so-banner').first().textContent().catch(() => '')) || '').slice(0, 160));
  await a.S.locator('.so-toggle', { hasText: 'Let friends use my hub' }).click();
  ok(await until(async () => (await a.S.locator('.so-code.big').count()) > 0, 8000), 'A hosts again');
  const code2 = ((await a.S.locator('.so-code.big').textContent()) || '').trim();
  ok(code2 === code, 'the join code is the same after hosting again');
  const back = await until(async () => { await bb.tab(bb.S, 'People'); return (await friendRows(bb)) === 1 && !/offline/i.test((await bb.S.locator('.so-tab:not([hidden])').textContent()) || ''); }, 45000, 1500);
  ok(back, 'B reconnects by itself when the hub is back');

  // restart helper A: everything on the hub must still be there
  await a.p.close();
  await stop('a');
  start('a', 8791, 8792, '111111');
  await sleep(1500);
  const a2 = ui(await open(b, A0, tokA, errors, 'A2'));
  await a2.go('social');
  ok(await until(async () => await a2.S.locator('.subnav').isVisible(), 9000), 'after a restart A is still signed in (pairing and account kept)');
  await a2.tab(a2.S, 'People');
  ok(await until(async () => (await a2.S.locator('.so-cols > .stack').first().locator('.so-row').count()) === 1, 6000), 'after a restart the friend is still there');
  await a2.tab(a2.S, 'Me and hub');
  ok(await until(async () => (await a2.S.locator('.so-code.big').count()) > 0, 6000), 'after a restart A is still hosting');
  await a2.go('org');
  ok(await until(async () => await a2.O.locator('.so-ph-name', { hasText: 'Test Wing' }).isVisible(), 8000), 'after a restart the org is still there');
  await a2.shot('13-a-after-restart');

  console.log('ERRORS', JSON.stringify(errors, null, 1));
  console.log(fails ? `${fails} check(s) FAILED` : 'all checks passed');
  await b.close();
  await stop('a'); await stop('b');
})().catch(async (e) => { console.error('SCRIPT ERROR', e.message.split('\n').slice(0, 8).join('\n')); for (const n of Object.keys(procs)) await stop(n); process.exit(1); });
