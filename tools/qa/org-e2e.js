// Walks through the Org screens against the demo hub. Usage: node org-e2e.js [base] [tokenFile] [shotDir]
const { chromium } = require('playwright');
const fs = require('fs');
const base = process.argv[2] || 'http://127.0.0.1:8798';
const tok = fs.readFileSync(process.argv[3] || 'token', 'utf8').trim();
const shots = process.argv[4] || 'shots-org';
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
  await p.addInitScript((t) => { localStorage.setItem('vc.token', t); localStorage.setItem('vc.autoSwitch', 'false'); }, tok);
  await p.goto(base);
  await p.waitForSelector('#rail button[data-id="org"]');
  await p.click('#rail button[data-id="org"]');
  const O = p.locator('section.screen[data-id="org"]');
  const shot = (n) => p.screenshot({ path: `${shots}/${n}.png` });
  const btn = (name, root = p) => root.getByRole('button', { name, exact: true }).first();
  const tab = async (name) => { await O.locator('.subnav button', { hasText: name }).first().click(); await p.waitForTimeout(300); };
  const sheet = () => p.locator('.sheet').last();
  const wait = (ms) => p.waitForTimeout(ms);
  const toastText = async () => (await p.locator('#toast').textContent()) || '';

  // 1. before there is an account
  await O.getByText('Orgs live on the hub').waitFor({ timeout: 8000 });
  ok(true, 'without an account the screen points to Social');
  await shot('01-gate');
  const r = await fetch(base + '/api/hub/account', { method: 'POST', headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: JSON.stringify({ handle: 'Night_Owl' }) });
  ok((await r.json()).ok, 'account made');
  await O.locator('.subnav').waitFor({ timeout: 8000 });

  // 2. home
  ok(await O.locator('.so-ph-name', { hasText: 'Meridian Deep Works' }).isVisible(), 'home shows the org');
  await shot('02-home');
  await btn('New', O).click();
  await sheet().locator('input').first().fill('Test announcement');
  await sheet().locator('textarea').fill('Line one\nLine two');
  await btn('Post', sheet()).click();
  await wait(800);
  ok(await O.locator('.og-post', { hasText: 'Test announcement' }).isVisible(), 'announcement posted');
  await O.locator('.og-post', { hasText: 'Test announcement' }).getByRole('button', { name: 'Edit' }).click();
  await sheet().locator('.switch').click();
  await btn('Save', sheet()).click();
  await wait(800);
  ok(await O.locator('.og-post', { hasText: 'Test announcement' }).getByText('Pinned').isVisible(), 'announcement edited and pinned');
  await O.locator('.og-post', { hasText: 'Test announcement' }).getByRole('button', { name: 'Remove' }).click();
  await btn('Remove', sheet()).click();
  await wait(800);
  ok((await O.locator('.og-post', { hasText: 'Test announcement' }).count()) === 0, 'announcement removed');

  // 3. members
  await tab('Members');
  const memberRows = () => O.locator('.so-tab:not([hidden]) .card .so-row').count();
  const m0 = await memberRows();
  ok(m0 === 6, 'six members at the start: ' + m0);
  await shot('03-members');
  await btn('My roles', O).click();
  await sheet().locator('.chip', { hasText: 'Medic' }).click();
  await btn('Save', sheet()).click();
  await wait(800);
  ok(await O.locator('.so-row', { hasText: 'Night_Owl' }).getByText('Medic').isVisible(), 'own roles saved');
  const manage = O.locator('.icon-btn[aria-label^="Manage"]');
  ok((await manage.count()) >= 1, 'an officer can manage lower ranks: ' + (await manage.count()));
  await manage.last().click();
  await btn('Change rank', sheet()).click();
  await sheet().locator('.item', { hasText: 'Veteran' }).click();
  await wait(900);
  ok((await toastText()).includes('is now Veteran'), 'rank changed: ' + (await toastText()));
  await btn('Invite a player', O).click();
  await sheet().locator('input').first().fill('Rook_Marlow');
  await btn('Invite', sheet()).click();
  await wait(5200);
  ok((await memberRows()) === m0 + 1, 'the invited made-up player joined: ' + (await memberRows()));
  await O.locator('input[type="search"]').fill('vex');
  await wait(300);
  ok((await memberRows()) === 1, 'the filter narrows the list: ' + (await memberRows()));
  await O.locator('input[type="search"]').fill('');

  // 4. operations
  await tab('Operations');
  const ops0 = await O.locator('.og-op:not(.past)').count();
  ok(ops0 >= 1, 'operations listed: ' + ops0);
  await O.locator('.og-op:not(.past)').first().locator('.so-choice', { hasText: 'Yes' }).click();
  await sheet().waitFor();
  await sheet().locator('.btn:not([disabled])').first().click();
  await wait(900);
  ok(await O.locator('.og-op:not(.past)').first().locator('.so-choice.on', { hasText: 'Yes' }).isVisible(), 'answered yes with a slot');
  ok(await O.locator('.og-op:not(.past)').first().getByText('Your slot:').isVisible(), 'the chosen slot is shown');
  await shot('04-ops');
  await O.locator('.og-op:not(.past)').first().getByRole('button', { name: 'Who' }).click();
  ok((await sheet().locator('.so-row').count()) >= 2, 'who is coming lists the answers');
  await sheet().getByRole('button', { name: 'Close' }).click();
  await O.locator('.og-op:not(.past)').first().getByRole('button', { name: 'Remind me' }).click();
  await wait(600);
  ok((await toastText()).includes('Reminder set'), 'reminder set: ' + (await toastText()));
  await btn('Plan an operation', O).click();
  await sheet().locator('input').first().fill('Test op');
  await btn('Add a slot', sheet()).click();
  await sheet().locator('.og-slot input').first().fill('Scout');
  await shot('05-op-form');
  await btn('Plan it', sheet()).click();
  await wait(900);
  ok(await O.locator('.og-op', { hasText: 'Test op' }).isVisible(), 'operation planned');
  await wait(5000);
  ok(await O.locator('.og-op', { hasText: 'Test op' }).locator('.so-choice', { hasText: /Yes · [1-9]/ }).isVisible(), 'made-up members answer the new operation');
  await O.locator('.og-op', { hasText: 'Test op' }).getByRole('button', { name: 'Remove' }).click();
  await btn('Remove', sheet()).click();
  await wait(800);
  ok((await O.locator('.og-op', { hasText: 'Test op' }).count()) === 0, 'operation removed');

  // 5. fleet, ledger, diplomacy
  await tab('Fleet');
  ok((await O.locator('.og-fleet-row').count()) >= 3, 'fleet rows: ' + (await O.locator('.og-fleet-row').count()));
  await shot('06-fleet');
  await tab('Ledger');
  const bal0 = await O.locator('.og-balance').textContent();
  await btn('Add a line', O).click();
  await sheet().locator('input[type="number"]').fill('5000');
  await sheet().locator('input[placeholder^="For example: Quant"]').fill('Test sale');
  await btn('Add', sheet()).click();
  await wait(800);
  const bal1 = await O.locator('.og-balance').textContent();
  ok(bal0 !== bal1 && await O.locator('.og-line', { hasText: 'Test sale' }).isVisible(), `ledger line added, balance ${bal0} -> ${bal1}`);
  await shot('07-ledger');
  await O.locator('.og-line', { hasText: 'Test sale' }).locator('.icon-btn').click();
  await btn('Remove', sheet()).click();
  await wait(800);
  ok((await O.locator('.og-balance').textContent()) === bal0, 'line removed, balance back');
  await tab('Diplomacy');
  ok((await O.locator('.so-tab:not([hidden]) .so-row').count()) >= 1, 'diplomacy rows listed');
  await O.locator('.so-tab:not([hidden])').getByRole('button', { name: 'Change' }).first().click();
  await sheet().locator('.so-choice', { hasText: 'Neutral' }).click();
  await btn('Save', sheet()).click();
  await wait(800);
  ok(await O.locator('.chip', { hasText: 'We: Neutral' }).first().isVisible(), 'stance changed');
  await shot('08-diplomacy');

  // 6. manage (as an officer)
  await tab('Manage');
  ok(await O.getByText('My membership').isVisible(), 'membership card shown');
  const acc = O.locator('.so-tab:not([hidden])').getByRole('button', { name: 'Accept' });
  if (await acc.count()) { await acc.first().click(); await wait(800); ok((await toastText()).includes('is in'), 'application accepted: ' + (await toastText())); }
  else ok(false, 'no application to accept');
  await shot('09-manage');

  // 7. find, invite, start an org
  await O.locator('.og-sw-find').click();
  await O.getByText('Find an org').waitFor();
  await wait(700);
  ok((await O.locator('.og-card').count()) >= 3, 'org search lists orgs: ' + (await O.locator('.og-card').count()));
  await shot('10-find');
  await O.locator('.og-card', { hasText: 'Lantern Court' }).click();
  await sheet().getByText('Coming up').or(sheet().getByText('Ranks')).first().waitFor({ timeout: 5000 });
  await shot('11-org-card');
  await btn('Accept invite', sheet()).click();
  await wait(1200);
  ok(await O.locator('.so-ph-name', { hasText: 'Lantern Court' }).isVisible(), 'accepted the invite and landed in the org');
  ok((await O.locator('.og-sw').count()) === 3, 'switcher shows both orgs and Find or start: ' + (await O.locator('.og-sw').count()));
  await O.locator('.og-sw-find').click();
  await btn('Start an org', O).click();
  await sheet().locator('input').first().fill('Test Flight Club');
  await sheet().locator('input').nth(1).fill('tfc');
  await sheet().locator('.so-choice', { hasText: 'Racing' }).click();
  await btn('Start', sheet()).click();
  await wait(1200);
  ok(await O.locator('.so-ph-name', { hasText: 'Test Flight Club' }).isVisible(), 'org founded');
  await tab('Manage');
  await btn('Org settings', O).click();
  await sheet().locator('input[placeholder^="Shown at the top"]').fill('Welcome, pilots');
  await btn('Save', sheet()).click();
  await wait(800);
  await btn('Ranks and permissions', O).click();
  await btn('Add a rank', sheet()).click();
  await sheet().locator('.og-rank').last().locator('input').first().fill('Quartermaster');
  await sheet().locator('.og-rank').last().locator('input').nth(1).fill('60');
  await sheet().locator('.og-rank').last().locator('.so-choice', { hasText: 'Ledger' }).click();
  await shot('12-ranks');
  await btn('Save', sheet()).click();
  await wait(900);
  ok((await toastText()).includes('Ranks saved'), 'ranks saved: ' + (await toastText()));
  await tab('Home');
  ok(await O.getByText('Welcome, pilots').isVisible(), 'settings saved (message for members)');
  await tab('Members');
  ok(await O.locator('.chip', { hasText: 'Quartermaster 0' }).isVisible(), 'the new rank is on the ladder');
  await tab('Manage');
  await btn('Disband the org', O).click();
  await btn('Disband for good', sheet()).click();
  await wait(300);
  ok(await sheet().getByText('to confirm.').isVisible(), 'disbanding asks for the tag');
  await sheet().locator('input').first().fill('TFC');
  await btn('Disband for good', sheet()).click();
  await wait(1200);
  ok((await O.locator('.og-sw').count()) === 3, 'org disbanded, back to two orgs');

  // 8. apply to an org
  await O.locator('.og-sw-find').click();
  await O.locator('input[placeholder^="Name, tag"]').fill('kite');
  await btn('Search', O).click();
  await wait(700);
  await O.locator('.og-card', { hasText: 'Black Kite' }).click();
  await btn('Apply to join', sheet()).click();
  await btn('Apply', sheet()).click();
  await wait(900);
  ok(await sheet().getByText('You applied').isVisible(), 'application sent, card shows it');
  await wait(7000);
  ok(await sheet().getByRole('button', { name: 'Open my org' }).isVisible(), 'the made-up owner accepted, card offers to open it');
  await btn('Open my org', sheet()).click();
  await wait(600);
  ok(await O.locator('.so-ph-name', { hasText: 'Black Kite' }).isVisible(), 'now in a third org');

  // 9. a notice leads here
  await p.click('#rail button[data-id="social"]');
  const S = p.locator('section.screen[data-id="social"]');
  await S.locator('.subnav button', { hasText: 'Notices' }).click();
  await S.locator('button.so-notice', { hasText: 'operation' }).first().click();
  await wait(700);
  ok((await p.locator('#top-title').textContent()) === 'Org' && await O.locator('.subnav button.on', { hasText: 'Operations' }).isVisible(), 'an operation notice opens Org on Operations');

  // portrait pass
  await p.setViewportSize({ width: 820, height: 1180 });
  for (const t of ['Home', 'Members', 'Operations', 'Fleet', 'Ledger', 'Diplomacy', 'Manage']) {
    await tab(t);
    const wide = await p.evaluate(() => { const out = []; for (const el of document.querySelectorAll('section.screen:not([hidden]) *')) { const r = el.getBoundingClientRect(); if (r.width && r.right > innerWidth + 1) out.push(el.className + ' ' + Math.round(r.right)); } return out.slice(0, 4); });
    ok(wide.length === 0, 'portrait ' + t + ' fits the screen ' + wide.join(' | '));
    await shot('p-' + t.toLowerCase());
  }
  console.log('ERRORS', JSON.stringify(errors, null, 1));
  console.log(fails ? `${fails} check(s) FAILED` : 'all checks passed');
  await b.close();
})().catch((e) => { console.error('SCRIPT ERROR', e.message.split('\n').slice(0, 8).join('\n')); process.exit(1); });
