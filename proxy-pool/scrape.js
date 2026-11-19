// Scrape spys.one HTTPS proxy list via Linko browser service.
// Fresh context only — never touch the default viewer profile (real logins inside).
const path = require('path');
let chromium;
try { chromium = require('playwright').chromium; }
catch (e) { chromium = require('playwright-core').chromium; }

const WS = process.env.BROWSER_WS_URL || 'ws://browser:3000/';
const OUT = '/data/spys-rendered.html';

(async () => {
  const browser = await chromium.connect(WS);
  const ctx = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    viewport: { width: 1366, height: 900 },
    locale: 'en-US',
  });
  const page = await ctx.newPage();
  console.log('goto...');
  await page.goto('https://spys.one/en/https-ssl-proxy/', { waitUntil: 'domcontentloaded', timeout: 90000 });

  const rowSel = 'tr.spy1x, tr.spy1, tr[class^="spy1"]';
  let ok = false;
  for (let i = 0; i < 8 && !ok; i++) {
    try {
      await page.waitForSelector(rowSel, { timeout: 25000 });
      ok = true;
    } catch (e) {
      console.log('waiting for table (attempt ' + (i + 1) + '): ' + e.message.split('\n')[0]);
      await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
    }
  }
  if (!ok) {
    const dbg = await page.content();
    require('fs').writeFileSync('/data/spys-debug.html', dbg);
    await page.screenshot({ path: '/data/spys-debug.png', fullPage: true }).catch(() => {});
    console.log('title: ' + (await page.title()));
    console.log('body snippet: ' + dbg.replace(/\s+/g, ' ').slice(0, 600));
    throw new Error('proxy table never appeared (challenge?)');
  }

  // try to raise rows-per-page
  try {
    const sel = await page.$('select[name="xpp"]');
    if (sel) {
      const opts = await sel.$$eval('option', os => os.map(o => ({ v: o.value, t: o.textContent.trim() })));
      console.log('xpp options: ' + JSON.stringify(opts));
      let best = null;
      for (const o of opts) { const n = parseInt(o.t, 10); if (n && (!best || n > best.n)) best = { v: o.v, n }; }
      if (best) {
        await sel.selectOption(best.v);
        await page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
        await page.waitForSelector(rowSel, { timeout: 60000 });
        console.log('rows per page set to ' + best.n);
      }
    } else {
      console.log('no xpp select found');
    }
  } catch (e) {
    console.log('xpp step failed: ' + e.message.split('\n')[0]);
  }

  await page.waitForTimeout(3000);
  const html = await page.content();
  require('fs').writeFileSync(OUT, html);
  const rows = (html.match(/<tr class="?spy1x?"?/g) || []).length;
  console.log('saved ' + OUT + ' bytes=' + html.length + ' rows=' + rows);
  await browser.close();
})().catch(e => { console.error('ERR ' + e.message); process.exit(1); });
