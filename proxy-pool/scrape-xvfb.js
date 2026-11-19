// Scrape spys.one con Chromium NON-headless sotto Xvfb (Cloudflare managed
// challenge passa molto più spesso con browser headed). Self-contained.
let chromium;
try { chromium = require('playwright').chromium; }
catch (e) { chromium = require('playwright-core').chromium; }

const OUT = '/data/spys-rendered.html';

(async () => {
  const browser = await chromium.launch({ headless: false, args: ['--disable-blink-features=AutomationControlled'] });
  const ctx = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    viewport: { width: 1366, height: 900 },
    locale: 'en-US',
  });
  // nasconde navigator.webdriver
  await ctx.addInitScript(() => Object.defineProperty(navigator, 'webdriver', { get: () => undefined }));
  const page = await ctx.newPage();
  await page.goto('https://spys.one/en/https-ssl-proxy/', { waitUntil: 'domcontentloaded', timeout: 90000 });

  const rowSel = 'tr.spy1x, tr.spy1, tr[class^="spy1"]';
  let ok = false;
  for (let i = 0; i < 6 && !ok; i++) {
    try { await page.waitForSelector(rowSel, { timeout: 30000 }); ok = true; }
    catch (e) { await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {}); }
  }
  if (!ok) {
    require('fs').writeFileSync('/data/spys-debug.html', await page.content());
    console.log('title: ' + (await page.title()));
    throw new Error('proxy table never appeared');
  }

  // righe per pagina al massimo
  try {
    const sel = await page.$('select[name="xpp"]');
    if (sel) {
      const opts = await sel.$$eval('option', os => os.map(o => ({ v: o.value, t: o.textContent.trim() })));
      let best = null;
      for (const o of opts) { const n = parseInt(o.t, 10); if (n && (!best || n > best.n)) best = { v: o.v, n }; }
      if (best) {
        await sel.selectOption(best.v);
        await page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
        await page.waitForSelector(rowSel, { timeout: 60000 });
        console.log('rows per page: ' + best.n);
      }
    }
  } catch (e) { console.log('xpp failed: ' + e.message.split('\n')[0]); }

  await page.waitForTimeout(3000);
  const html = await page.content();
  require('fs').writeFileSync(OUT, html);
  console.log('saved bytes=' + html.length + ' rows=' + (html.match(/spy1/g) || []).length);
  await browser.close();
})().catch(e => { console.error('ERR ' + e.message.split('\n')[0]); process.exit(1); });
