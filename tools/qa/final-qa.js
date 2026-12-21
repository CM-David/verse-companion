// Crawl every section and every sub-tab in landscape and portrait.
// Reports console errors, elements that stick out of the screen, and small touch targets.
// usage: node final-qa.js [baseUrl] [tokenFile] [shotDir]
const { chromium } = require('playwright');
const fs = require('fs');
const base = process.argv[2] || 'http://127.0.0.1:8765';
const tokFile = process.argv[3] || 'token';
const shotDir = process.argv[4] || 'shots-final';
fs.mkdirSync(shotDir, { recursive: true });
const audit = () => {
  const scr = document.querySelector('.screen:not([hidden])');
  if (!scr) return { out: ['no visible screen'], small: [] };
  const box = scr.getBoundingClientRect();
  const out = [], small = [];
  const scrollsX = (el) => { for (let p = el.parentElement; p && p !== scr.parentElement; p = p.parentElement) { const o = getComputedStyle(p).overflowX; if ((o === 'auto' || o === 'scroll' || o === 'hidden') && p !== scr) return true; } return false; };
  for (const el of scr.querySelectorAll('*')) {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none') continue;
    if (r.right > box.right + 2 && !scrollsX(el)) out.push(`${el.tagName.toLowerCase()}.${String(el.className).split(' ').join('.')} +${Math.round(r.right - box.right)}px "${(el.textContent || '').trim().slice(0, 40)}"`);
    if ((el.tagName === 'BUTTON' || el.tagName === 'SELECT' || (el.tagName === 'INPUT' && el.type !== 'range' && el.type !== 'checkbox')) && r.height < 34 && r.top < innerHeight && r.bottom > 0) small.push(`${el.tagName.toLowerCase()}.${String(el.className).split(' ').join('.')} ${Math.round(r.width)}x${Math.round(r.height)} "${(el.textContent || el.placeholder || '').trim().slice(0, 30)}"`);
  }
  // iPad Safari zooms the page when a focused text box has a font smaller than 16px.
  for (const el of scr.querySelectorAll('input, select, textarea')) {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    if (el.tagName === 'INPUT' && ['range', 'checkbox', 'radio', 'button', 'color', 'file'].includes(el.type)) continue;
    const fs = parseFloat(getComputedStyle(el).fontSize);
    if (fs < 16) small.push(`ZOOM ${el.tagName.toLowerCase()}.${String(el.className).split(' ').join('.')} font ${fs}px "${(el.placeholder || el.value || '').slice(0, 24)}"`);
  }
  return { out: out.slice(0, 6), small: [...new Set(small)].slice(0, 8), pageX: document.documentElement.scrollWidth - innerWidth };
};
(async () => {
  const b = await chromium.launch();
  const tok = fs.readFileSync(tokFile, 'utf8').trim();
  let totalErr = 0, totalOut = 0, views = 0;
  const only = (process.env.QA_MODES || '').split(',').filter(Boolean);
  for (const [mode, w, hgt] of [['land', 1180, 820], ['port', 820, 1180], ['small', 1024, 768]]) {
    if (only.length && !only.includes(mode)) continue;
    const ctx = await b.newContext({ viewport: { width: w, height: hgt }, hasTouch: true, deviceScaleFactor: 1 });
    const p = await ctx.newPage();
    const errors = [];
    p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    p.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message));
    await p.addInitScript((t) => { localStorage.setItem('vc.token', t); localStorage.setItem('vc.autoSwitch', 'false'); }, tok);
    await p.goto(base);
    await p.waitForSelector('#app:not([hidden])', { timeout: 10000 });
    // Social and Org need a hub account; make one (harmless if it is there already).
    const hubPost = (route, body) => p.evaluate(async ([r, bd, t]) => { const x = await fetch(r, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t }, body: JSON.stringify(bd) }); return x.json().catch(() => ({})); }, [route, body, tok]);
    const acc = await hubPost('/api/hub/account', { handle: 'QaPilot' });
    if (mode === 'land') console.log('hub account:', JSON.stringify(acc).slice(0, 120));
    await p.waitForTimeout(600);
    const report = (name, a) => {
      views++;
      const bad = a.out.length || a.pageX > 2 || errors.length;
      if (bad || a.small.length) console.log(`${name}: ${a.pageX > 2 ? 'PAGE OVERFLOW ' + a.pageX + 'px; ' : ''}${a.out.length ? 'STICKS OUT: ' + a.out.join(' | ') + '; ' : ''}${a.small.length ? 'small: ' + a.small.join(' | ') + '; ' : ''}${errors.length ? 'ERRORS: ' + errors.join(' || ') : ''}`);
      totalErr += errors.length; totalOut += a.out.length + (a.pageX > 2 ? 1 : 0);
      errors.length = 0;
    };
    const ids = await p.$$eval('#rail button[data-id]', (els) => els.map((e) => e.dataset.id));
    for (const id of ids) {
      await p.click(`#rail button[data-id="${id}"]`);
      await p.waitForTimeout(900);
      const S = `.screen[data-id="${id}"]`;
      const tabs = await p.$$eval(`${S} .subnav button`, (els) => els.map((e) => e.textContent.trim())).catch(() => []);
      const list = tabs.length ? tabs : [''];
      for (let i = 0; i < list.length; i++) {
        if (tabs.length) { await p.locator(`${S} .subnav button`).nth(i).click(); await p.waitForTimeout(700); }
        const a = await p.evaluate(audit);
        views++;
        const name = `${mode}-${id}${list[i] ? '-' + list[i].toLowerCase().replace(/[^a-z0-9]+/g, '') : ''}`;
        if (mode !== 'small') await p.screenshot({ path: `${shotDir}/${name}.png` });
        const bad = a.out.length || a.pageX > 2 || errors.length;
        if (bad || a.small.length) console.log(`${name}: ${a.pageX > 2 ? 'PAGE OVERFLOW ' + a.pageX + 'px; ' : ''}${a.out.length ? 'STICKS OUT: ' + a.out.join(' | ') + '; ' : ''}${a.small.length ? 'small: ' + a.small.join(' | ') + '; ' : ''}${errors.length ? 'ERRORS: ' + errors.join(' || ') : ''}`);
        totalErr += errors.length; totalOut += a.out.length + (a.pageX > 2 ? 1 : 0);
        errors.length = 0;
      }
      if (id === 'social' && tabs.length) {
        // The party tab again, this time inside a party with a chat line.
        await hubPost('/api/hub/do', { op: 'party.create', a: { name: 'QA party' } });
        await hubPost('/api/hub/do', { op: 'party.say', a: { text: 'Radio check.' } });
        await p.locator(`${S} .subnav button`).nth(1).click();
        await p.waitForTimeout(1200);
        const a = await p.evaluate(audit);
        if (mode !== 'small') await p.screenshot({ path: `${shotDir}/${mode}-social-party-in.png` });
        report(`${mode}-social-party-in`, a);
        await hubPost('/api/hub/do', { op: 'party.leave', a: {} });
        await p.waitForTimeout(500);
      }
      if (id === 'org' && tabs.length) {
        const find = p.locator(`${S} button:has-text("Find or start")`);
        if (await find.count()) {
          await find.first().click();
          await p.waitForTimeout(1200);
          const a = await p.evaluate(audit);
          if (mode !== 'small') await p.screenshot({ path: `${shotDir}/${mode}-org-find.png` });
          report(`${mode}-org-find`, a);
        } else console.log(`${mode}-org: no "Find or start" button found`);
      }
      if (id === 'more') {
        const back = p.locator(`${S} button:has-text("All tools")`);
        if (await back.isVisible().catch(() => false)) { await back.click(); await p.waitForTimeout(300); }
        const n = await p.locator(`${S} .mo-tile`).count();
        for (let i = 0; i < n; i++) {
          const title = (await p.locator(`${S} .mo-tile b, ${S} .mo-tile .t`).nth(i).textContent().catch(() => 'tool' + i)) || 'tool' + i;
          await p.locator(`${S} .mo-tile`).nth(i).click();
          await p.waitForTimeout(800);
          const a = await p.evaluate(audit);
          views++;
          const name = `${mode}-more-${title.toLowerCase().replace(/[^a-z0-9]+/g, '')}`;
          if (mode !== 'small') await p.screenshot({ path: `${shotDir}/${name}.png` });
          if (a.out.length || a.pageX > 2 || errors.length || a.small.length) console.log(`${name}: ${a.pageX > 2 ? 'PAGE OVERFLOW ' + a.pageX + 'px; ' : ''}${a.out.length ? 'STICKS OUT: ' + a.out.join(' | ') + '; ' : ''}${a.small.length ? 'small: ' + a.small.join(' | ') + '; ' : ''}${errors.length ? 'ERRORS: ' + errors.join(' || ') : ''}`);
          totalErr += errors.length; totalOut += a.out.length + (a.pageX > 2 ? 1 : 0);
          errors.length = 0;
          await p.locator(`${S} button:has-text("All tools")`).click();
          await p.waitForTimeout(300);
        }
      }
    }
    await ctx.close();
  }
  console.log(`views ${views}, console errors ${totalErr}, overflow findings ${totalOut}`);
  await b.close();
})().catch((e) => { console.error('FAILED', e); process.exit(1); });
