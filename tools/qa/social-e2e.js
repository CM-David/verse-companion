// Walks through the Social screens against the demo hub. Usage: node social-e2e.js [base] [tokenFile] [shotDir]
const { chromium } = require('playwright');
const fs = require('fs');
const base = process.argv[2] || 'http://127.0.0.1:8798';
const tok = fs.readFileSync(process.argv[3] || 'token', 'utf8').trim();
const shots = process.argv[4] || 'shots-social';
fs.mkdirSync(shots, { recursive: true });
let fails = 0;
const ok = (cond, what) => { console.log((cond ? 'ok   ' : 'FAIL ') + what); if (!cond) fails++; };
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1180, height: 820 }, hasTouch: true, deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  const errors = [];
  p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  p.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message));
  await p.addInitScript((t) => { localStorage.setItem('vc.token', t); localStorage.setItem('vc.autoSwitch', 'false'); localStorage.setItem('vc.screen', '"social"'); }, tok);
  await p.goto(base);
  await p.waitForSelector('#rail button[data-id="social"]');
  await p.click('#rail button[data-id="social"]');
  const S = p.locator('section.screen[data-id="social"]');
  const shot = (n) => p.screenshot({ path: `${shots}/${n}.png` });
  const btn = (name, root = p) => root.getByRole('button', { name, exact: true }).first();
  const tab = async (name) => { await S.locator('.subnav button', { hasText: name }).first().click(); await p.waitForTimeout(250); };
  const toastText = async () => (await p.locator('#toast').textContent()) || '';
  const sheet = () => p.locator('.sheet').last();

  // 1. first run
  await S.getByText('Choose your handle').waitFor({ timeout: 8000 });
  await shot('01-gate');
  await S.locator('input').first().fill('x');
  await btn('Create my account', S).click();
  await p.waitForTimeout(600);
  ok((await toastText()).includes('3 to 24'), 'bad handle is refused with the hub sentence: ' + (await toastText()));
  await S.locator('input').first().fill('Night_Owl');
  await btn('Create my account', S).click();
  await S.locator('.subnav').waitFor({ timeout: 8000 });
  ok(true, 'account made, tabs shown');

  // 2. people
  await tab('People');
  const friendRows = () => S.locator('.so-cols > .stack').first().locator('.so-row').count();
  ok((await friendRows()) === 5, 'five friends at the start: ' + (await friendRows()));
  ok(await S.getByText('Friend requests').isVisible(), 'a friend request is waiting');
  await shot('02-people');
  await btn('Accept', S).click();
  await p.waitForTimeout(700);
  ok((await friendRows()) === 6, 'accepting adds a friend: ' + (await friendRows()));
  await S.locator('input[placeholder^="Start of"]').fill('ju');
  await btn('Search', S).click();
  await S.getByText('Juno').first().waitFor({ timeout: 5000 });
  await btn('Add friend', S).click();
  await p.waitForTimeout(700);
  ok(await S.getByText('You asked').first().isVisible(), 'request shows as sent');
  await p.waitForTimeout(4200);
  ok((await friendRows()) === 7, 'the made-up player accepts after a moment: ' + (await friendRows()));
  // player sheet
  await S.locator('button.so-main').first().click();
  await sheet().waitFor();
  ok(await sheet().getByText('Friends since').isVisible().catch(() => false) || await sheet().locator('.chip.ok').first().isVisible(), 'player sheet opens with the friendship shown');
  await shot('03-player');
  await sheet().getByRole('button', { name: 'Close' }).click();

  // 3. party: join the invite
  await tab('Party');
  await S.getByText('Party invites').waitFor();
  await shot('04-party-none');
  await btn('Join', S).click();
  await S.getByText('Party chat').waitFor({ timeout: 6000 });
  ok(await S.locator('.so-ptitle', { hasText: 'Halo run' }).isVisible(), 'joined the invited party');
  await S.locator('input[placeholder="Message your party"]').fill('Hello from the test');
  await btn('Send', S).click();
  await p.waitForTimeout(800);
  ok(await S.locator('.so-cl.me', { hasText: 'Hello from the test' }).isVisible(), 'own chat line shows');
  await S.locator('.so-call', { hasText: 'On my way' }).click();
  await p.waitForTimeout(900);
  ok(await S.locator('.so-cl.me', { hasText: 'On my way' }).isVisible(), 'quick call sends a chat line');
  ok(await S.locator('.so-call').count() === 8, 'eight quick calls shown');
  await btn('My role', S).click();
  await sheet().locator('input').first().fill('Scout');
  await btn('Save', sheet()).click();
  await p.waitForTimeout(700);
  ok(await S.getByText('Scout').first().isVisible(), 'role saved and shown');
  await btn('I am ready', S).waitFor({ timeout: 16000 });
  await btn('I am ready', S).click();
  await p.waitForTimeout(800);
  ok(await S.locator('.so-choice.on', { hasText: 'I am ready' }).isVisible(), 'ready answer is marked');
  await shot('05-party-in');
  // leave
  await btn('Leave', S).click();
  await btn('Leave', sheet()).click();
  await S.getByText('Start or join a party').waitFor({ timeout: 6000 });
  ok(true, 'left the party');

  // 4. own party
  await btn('Start a party', S).click();
  await sheet().locator('input').first().fill('Test night');
  await btn('Start', sheet()).click();
  await S.getByText('You lead this party').waitFor({ timeout: 6000 });
  await btn('Invite', S).click();
  await sheet().waitFor();
  await sheet().getByRole('button', { name: 'Invite', exact: true }).first().click();
  await p.waitForTimeout(600);
  ok(await sheet().getByText('Invited').first().isVisible(), 'invite sheet marks the friend as invited');
  await sheet().getByRole('button', { name: 'Close' }).click();
  await p.waitForTimeout(4200);
  const members = await S.locator('.so-party .stack').first().locator('.card').last().locator('.so-row').count();
  ok(members >= 2, 'the invited made-up player joined: rows ' + members);
  await btn('Edit', S).click();
  await sheet().locator('textarea').first().fill('Fill the hold twice');
  await sheet().locator('input[placeholder^="Type it"]').fill('ARC-L1');
  await btn('Save', sheet()).click();
  await p.waitForTimeout(700);
  ok(await S.getByText('Fill the hold twice').isVisible() && await S.getByText('Meet at ARC-L1').isVisible(), 'objective and meeting point saved');
  await btn('Ready check', S).click();
  await p.waitForTimeout(900);
  ok(await S.getByText('still to answer').isVisible(), 'leader started a ready check');
  const more = S.locator('.icon-btn[aria-label^="Manage"]').first();
  if (await more.count()) {
    await more.click();
    await btn('Set role and squad', sheet()).click();
    await sheet().locator('input').first().fill('Gunner');
    await sheet().locator('input').nth(1).fill('Alpha');
    await btn('Save', sheet()).click();
    await p.waitForTimeout(700);
    ok(await S.getByText('Alpha').first().isVisible(), 'leader set a member role and squad');
  } else ok(false, 'no manage button for the leader');
  await shot('06-party-lead');

  // 5. beacons
  await tab('Beacons');
  const before = await S.locator('.so-beacon').count();
  await btn('Light a beacon', S).click();
  await btn('Light it', sheet()).click();
  await p.waitForTimeout(300);
  ok(await sheet().getByText('Choose what kind of help you need.').isVisible(), 'the form asks for a kind');
  await sheet().locator('.so-kinds .so-choice').first().click();
  await sheet().locator('input[placeholder^="For example: downed"]').fill('Test beacon, ignore');
  await shot('07-beacon-form');
  await btn('Light it', sheet()).click();
  await p.waitForTimeout(900);
  ok((await S.locator('.so-beacon').count()) === before + 1, 'beacon posted: ' + before + ' -> ' + (await S.locator('.so-beacon').count()));
  const other = S.locator('.so-beacon:not(.mine)').first();
  if (await other.count()) {
    await other.getByRole('button', { name: 'I am coming' }).click();
    await p.waitForTimeout(700);
    ok(await S.locator('.so-beacon:not(.mine) .so-choice.on').first().isVisible(), 'answered someone else’s beacon');
  } else console.log('note: no beacon from others in the demo');
  await p.waitForTimeout(5000);
  ok(await S.locator('.so-beacon.mine .chip.ok').first().isVisible().catch(() => false), 'a made-up player answers the beacon');
  await shot('08-beacons');
  await S.locator('.so-beacon.mine').first().getByRole('button', { name: 'Close beacon' }).click();
  await p.waitForTimeout(800);
  ok((await S.locator('.so-beacon.mine').count()) === 0, 'own beacon closed');

  // 6. groups
  await tab('Groups');
  await btn('Post a group', S).click();
  await sheet().locator('select').selectOption('mining');
  await sheet().locator('input[placeholder^="For example: Quant"]').fill('Test group, ignore');
  await btn('Post', sheet()).click();
  await p.waitForTimeout(900);
  ok(await S.locator('.so-post.mine', { hasText: 'Test group, ignore' }).isVisible(), 'group posted');
  console.log('posts from others:', await S.locator('.so-post:not(.mine)').count(), '| with Ask:', await S.locator('.so-post:not(.mine)').getByRole('button', { name: 'Ask to join' }).count());
  const theirs = S.locator('.so-post:not(.mine)').getByRole('button', { name: 'Ask to join' }).first();
  if (await theirs.count()) {
    await theirs.click();
    await btn('Ask', sheet()).click();
    await p.waitForTimeout(700);
    ok(await S.getByText('You asked').first().isVisible(), 'asked to join a post');
  } else console.log('note: no post from others');
  await p.waitForTimeout(7000);
  ok(await S.locator('.so-post.mine').getByRole('button', { name: 'Accept' }).first().isVisible().catch(() => false), 'a made-up player asked to join my post');
  await shot('09-groups');
  if (await S.locator('.so-post.mine').getByRole('button', { name: 'Accept' }).count()) {
    await S.locator('.so-post.mine').getByRole('button', { name: 'Accept' }).first().click();
    await p.waitForTimeout(800);
    ok(await S.locator('.so-post.mine .chip.ok', { hasText: 'Accepted' }).isVisible(), 'accepted an ask');
  }

  // 7. notices
  const dot = p.locator('#rail button[data-id="social"] .dot');
  ok(await dot.isVisible(), 'rail shows unread notices');
  await tab('Notices');
  const rows = await S.locator('.so-notice').count();
  ok(rows >= 5, 'notices listed: ' + rows);
  await shot('10-notices');
  await p.waitForTimeout(2500);
  ok(!(await dot.isVisible()), 'notices are marked read after a moment');
  const withRef = S.locator('button.so-notice').first();
  await withRef.click();
  await p.waitForTimeout(500);
  ok(true, 'tapped a notice, now on: ' + (await p.locator('#top-title').textContent()) + ' / ' + (await p.locator('section.screen:not([hidden]) .subnav button.on').first().textContent().catch(() => '?')));
  await p.click('#rail button[data-id="social"]');

  // 8. me and hub
  await tab('Me and hub');
  await S.getByText('My profile').waitFor();
  await btn('Busy', S).click();
  await p.waitForTimeout(700);
  ok(await S.locator('.so-choice.on', { hasText: 'Busy' }).isVisible(), 'status set to busy');
  await S.locator('.so-pick-main', { hasText: 'Display name' }).click();
  await sheet().locator('input').first().fill('Owl');
  await btn('Save', sheet()).click();
  await p.waitForTimeout(700);
  ok(await S.locator('.so-ph-name', { hasText: 'Owl' }).isVisible(), 'display name saved');
  await S.locator('.so-pick-main', { hasText: 'Doing' }).click();
  await sheet().locator('.item').first().click();
  await p.waitForTimeout(700);
  await S.locator('.so-pick-main', { hasText: 'Where' }).click();
  await sheet().locator('input[type="search"]').fill('Lorville');
  await sheet().locator('.item').first().click();
  await p.waitForTimeout(700);
  ok(await S.locator('.so-pick-main', { hasText: 'Where' }).getByText('Lorville').isVisible(), 'place picked');
  await btn('Add a ship', S).click();
  await sheet().locator('input[type="search"]').fill('prospector');
  await sheet().locator('.item').first().click();
  await p.waitForTimeout(800);
  ok((await S.locator('.so-shipchip').count()) >= 1, 'ship added to the list');
  await btn('Hub name and message', S).click();
  await sheet().locator('textarea').fill('Test message of the day');
  await btn('Save', sheet()).click();
  await p.waitForTimeout(700);
  ok(await S.getByText('Test message of the day').first().isVisible(), 'admin changed the message of the day');
  await btn('Players on this hub', S).click();
  await sheet().locator('.so-row').first().waitFor({ timeout: 5000 });
  ok((await sheet().locator('.so-row').count()) >= 10, 'admin sees the player list: ' + (await sheet().locator('.so-row').count()));
  await shot('11-admin-players');
  await sheet().getByRole('button', { name: 'Close' }).click();
  await shot('12-me-hub');

  // portrait pass over every tab
  await p.setViewportSize({ width: 820, height: 1180 });
  for (const t of ['People', 'Party', 'Beacons', 'Groups', 'Notices', 'Me and hub']) {
    await tab(t);
    const wide = await p.evaluate(() => { const out = []; for (const el of document.querySelectorAll('section.screen:not([hidden]) *')) { const r = el.getBoundingClientRect(); if (r.width && r.right > innerWidth + 1) out.push(el.className + ' ' + Math.round(r.right)); } return out.slice(0, 4); });
    ok(wide.length === 0, 'portrait ' + t + ' fits the screen ' + wide.join(' | '));
    await shot('p-' + t.toLowerCase().replace(/ /g, '-'));
  }
  console.log('ERRORS', JSON.stringify(errors, null, 1));
  console.log(fails ? `${fails} check(s) FAILED` : 'all checks passed');
  await b.close();
})().catch((e) => { console.error('SCRIPT ERROR', e.message.split('\n').slice(0, 6).join('\n')); process.exit(1); });
