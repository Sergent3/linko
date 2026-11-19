/*
 * Giro di prova dell'interfaccia di Linko, da e2e/run.sh (gira dentro linko-browser-1).
 * Ogni controllo stampa ✓ o ✗; se uno fallisce il processo esce con codice 1.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { chromium, devices } = require(process.env.PW);

const BASE = process.env.LINKO_URL || 'http://frontend:3000';
const WORK = process.env.WORK;
const reg = JSON.parse(fs.readFileSync(path.join(WORK, 'auth.json'), 'utf8'));

// Screenshot dei controlli falliti (cartella fuori da WORK, che run.sh cancella)
const SHOTS = '/tmp/linko-e2e-shots';
let failed = 0;
let current = null; // pagina in uso, per lo screenshot in caso di errore
async function check(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    console.log(`✓ ${name} (${Date.now() - t0} ms)`);
  } catch (err) {
    failed++;
    console.log(`✗ ${name}: ${err.message.split('\n')[0]}`);
    if (current) {
      fs.mkdirSync(SHOTS, { recursive: true });
      const file = path.join(SHOTS, `${failed}.png`);
      await current.screenshot({ path: file, fullPage: true }).then(() => console.log(`  screenshot: ${file}`)).catch(() => {});
    }
  }
}
function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

/** Pagina già autenticata con l'utente di prova. */
async function login(page) {
  await page.goto(`${BASE}/login`);
  await page.evaluate(([a, r, u]) => {
    localStorage.setItem('linko_access', a);
    localStorage.setItem('linko_refresh', r);
    localStorage.setItem('linko_user', u);
  }, [reg.accessToken, reg.refreshToken, JSON.stringify(reg.user)]);
}

(async () => {
  const browser = await chromium.launch({ args: ['--no-sandbox'] });

  // ── Computer ──────────────────────────────────────────────────────────────
  const desk = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await desk.newPage();
  current = page;
  await login(page);

  await check('Aggiornamenti: la fonte compare e il worker porta gli elementi', async () => {
    await page.goto(`${BASE}/updates`);
    await page.locator('[data-source-btn]').first().waitFor({ timeout: 20000 });
    assert(await page.locator('[data-source-btn]').count() === 1, 'fonte non trovata');
    // Il primo controllo della fonte avviene entro un minuto: si aspetta l'API, poi si guarda la pagina
    let first = null;
    for (let i = 0; i < 18 && !first; i++) {
      const res = await page.request.get(`${BASE}/api/v1/watch/items?limit=1`, { headers: { Authorization: `Bearer ${reg.accessToken}` } });
      first = (await res.json()).data?.[0] ?? null;
      if (!first) await page.waitForTimeout(5000);
    }
    assert(first, 'nessun elemento dal feed dopo 90 s');
    await page.reload();
    // Non esatto: nella riga ci sono anche «Non letto:» e la traduzione del titolo
    await page.getByText(first.title).first().waitFor({ timeout: 15000 });
  });

  await check('Clic sul nome filtra senza aprire schede; l\'icona apre il sito', async () => {
    const before = desk.pages().length;
    await page.locator('[data-source-btn]').first().click();
    await page.waitForTimeout(800);
    assert(desk.pages().length === before, 'il clic sul nome ha aperto una scheda');
    const popup = desk.waitForEvent('page', { timeout: 5000 });
    await page.getByRole('link', { name: /nel browser/ }).first().click();
    const p = await popup;
    assert(p.url().includes('warontherocks.com'), `aperto ${p.url()}`);
    await p.close();
  });

  await check('Apri tramite sito proxy: modulo inviato al proxy in una nuova scheda', async () => {
    // Il proxy non viene contattato davvero: si guarda solo la richiesta della nuova scheda
    let sent = null;
    await desk.route('https://cdn.proxyium.com/**', (route) => { sent = route.request(); return route.fulfill({ status: 200, body: 'ok' }); });
    const header = page.locator('section.timeline-pane');
    await header.getByRole('button', { name: 'Apri tramite sito proxy' }).first().click();
    const popup = desk.waitForEvent('page', { timeout: 5000 });
    await page.getByRole('menuitem', { name: /Proxyium/ }).click();
    const p = await popup;
    await p.waitForLoadState().catch(() => {});
    await desk.unroute('https://cdn.proxyium.com/**');
    assert(sent, `nessuna richiesta al proxy (scheda: ${p.url()})`);
    assert(sent.method() === 'POST', `metodo ${sent.method()}`);
    const body = new URLSearchParams(sent.postData() ?? '');
    assert(body.get('url') === 'https://warontherocks.com/', `url inviato: ${body.get('url')}`);
    await p.close();
  });

  await check('Aggiornamento automatico: un elemento nuovo compare senza ricaricare', async () => {
    // L'API risponde con un elemento in più in cima, come se il worker l'avesse appena trovato
    const title = `Elemento arrivato ora ${Date.now()}`;
    let calls = 0;
    const ITEMS = /\/api\/v1\/watch\/items\?/;
    await page.route(ITEMS, async (route) => {
      calls++;
      const res = await route.fetch();
      const json = await res.json();
      if (json.data?.length) json.data.unshift({ ...json.data[0], id: `e2e${Date.now()}`, title, firstSeenAt: new Date().toISOString(), listedAt: new Date().toISOString(), isRead: false });
      return route.fulfill({ response: res, json });
    });
    const loads = [];
    page.on('framenavigated', (f) => { if (f === page.mainFrame()) loads.push(f.url()); });
    // Ritorno sulla scheda: aggiornamento immediato (altrimenti ogni minuto)
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    // Non esatto: nella riga il titolo è preceduto da «Non letto:» per i lettori di schermo
    await page.getByText(title).first().waitFor({ timeout: 10000 }).catch((e) => { throw new Error(`${e.message.split('\n')[0]} (richieste alla lista: ${calls})`); });
    await page.unroute(ITEMS);
    assert(loads.length === 0, `la pagina è stata ricaricata (${loads.join(', ')})`);
  });

  await check('Cambio fonte: una risposta lenta della lista di prima non entra in quella nuova', async () => {
    // La lista di tutte le fonti risponde solo dopo quella della fonte scelta, con un elemento altrui
    // Risposte simulate: il controllo non dipende dai tempi del worker
    const res = await page.request.get(`${BASE}/api/v1/watch/sources`, { headers: { Authorization: `Bearer ${reg.accessToken}` } });
    const list = await res.json();
    const src = (list.data ?? list)[0];
    const item = (id, title, firstSeenAt) => ({
      id, sourceId: src.id, userId: reg.user.id, url: `https://warontherocks.com/${id}`, title, titleIt: null, summary: [],
      publishedAt: firstSeenAt, kind: 'NEW', matchedTerms: [], isRead: true, isHidden: false, savedBookmarkId: null, firstSeenAt, listedAt: firstSeenAt, lastSeenAt: firstSeenAt,
      source: { id: src.id, name: src.name, kind: src.kind, mode: src.mode, delivery: src.delivery },
    });
    const reply = (route, data) => route.fulfill({ json: { data, meta: { page: 1, limit: data.length, total: data.length, totalPages: 1 } } });
    const title = `Elemento di un'altra fonte ${Date.now()}`;
    const own = `Elemento della fonte ${Date.now()}`;
    const ITEMS = /\/api\/v1\/watch\/items\?/;
    let release;
    const released = new Promise((r) => { release = r; });
    await page.route(ITEMS, async (route) => {
      if (route.request().url().includes('sourceId=')) return reply(route, [item('e2eown', own, new Date(Date.now() - 2 * 86_400_000).toISOString())]);
      await released;
      return reply(route, [item('e2eother', title, new Date().toISOString())]);
    });
    try {
      await page.goto(`${BASE}/updates`);
      await page.locator('[data-source-btn]').first().click();
      await page.getByText(own).first().waitFor({ timeout: 10000 });
      release();
      await page.waitForTimeout(800);
      assert(await page.getByText(title).count() === 0, 'elemento di un\'altra fonte nella lista');
      assert(await page.getByText(own).count() > 0, 'la lista della fonte è sparita');
    } finally {
      release();
      await page.unroute(ITEMS);
    }
  });

  await check('Traduzione dei titoli: salvata anche nei giorni passati, le altre si chiedono e si riprovano dopo un errore', async () => {
    // Lista e traduttore simulati: il controllo non dipende dal worker né da Google
    const res = await page.request.get(`${BASE}/api/v1/watch/sources`, { headers: { Authorization: `Bearer ${reg.accessToken}` } });
    const list = await res.json();
    const src = (list.data ?? list)[0];
    const old = new Date(Date.now() - 3 * 86_400_000).toISOString();
    const item = (id, title, titleIt) => ({
      id, sourceId: src.id, userId: reg.user.id, url: `https://example.invalid/${id}`, title, titleIt, summary: [],
      publishedAt: old, kind: 'NEW', matchedTerms: [], isRead: true, isHidden: false, savedBookmarkId: null, firstSeenAt: old, listedAt: old, lastSeenAt: old,
      source: { id: src.id, name: src.name, kind: src.kind, mode: src.mode, delivery: src.delivery },
    });
    const stamp = Date.now();
    const saved = `Saved title ${stamp}`;
    const fresh = `Fresh title ${stamp}`;
    const data = [item('e2etrsaved', saved, `Titolo salvato ${stamp}`), item('e2etrfresh', fresh, null)];
    const ITEMS = /\/api\/v1\/watch\/items\?/;
    const GOOGLE = /translate\.googleapis\.com/;
    const asked = [];
    let puts = 0;
    await page.route(ITEMS, (route) => route.fulfill({ json: { data, meta: { page: 1, limit: 50, total: 2, totalPages: 1 } } }));
    await page.route('**/api/v1/watch/items/title-translations', (route) => { puts++; return route.fulfill({ json: { updated: 1 } }); });
    await page.route(GOOGLE, async (route) => {
      const texts = new URLSearchParams(route.request().postData()).getAll('q');
      asked.push(texts);
      // Prima richiesta in errore: la seconda arriva al primo aggiornamento della lista
      if (asked.length === 1) return route.fulfill({ status: 503, body: '' });
      return route.fulfill({ json: texts.map((t) => [`Tradotto: ${t}`, 'en']) });
    });
    try {
      await page.goto(`${BASE}/updates`);
      await page.getByText(`(Titolo salvato ${stamp})`).first().waitFor({ timeout: 10000 });
      await page.waitForTimeout(500);
      assert(asked.length === 1, `richieste al traduttore: ${asked.length}`);
      assert(!asked[0].includes(saved), 'tradotto di nuovo un titolo già salvato');
      assert(asked[0].includes(fresh), 'titolo senza traduzione non richiesto');
      assert(await page.getByText(`(Tradotto: ${fresh})`).count() === 0, 'traduzione comparsa dopo un errore');
      await page.locator('[data-source-btn]').first().click();
      await page.getByText(`(Tradotto: ${fresh})`).first().waitFor({ timeout: 10000 });
      assert(puts === 1, `salvataggi della traduzione: ${puts}`);
    } finally {
      await page.unroute(ITEMS);
      await page.unroute('**/api/v1/watch/items/title-translations');
      await page.unroute(GOOGLE);
    }
  });

  await check('Filtro per cartella: il menu dice se la colonna Fonti è filtrata davvero', async () => {
    const headers = { Authorization: `Bearer ${reg.accessToken}` };
    const res = await page.request.post(`${BASE}/api/v1/watch/sources`, {
      headers, data: { name: 'Fonte di un\'altra cartella', url: 'https://example.org/', feedUrl: 'https://example.org/feed', category: 'Altro' },
    });
    assert(res.ok(), `creazione fonte: HTTP ${res.status()}`);
    const { id } = await res.json();
    try {
      await page.goto(`${BASE}/updates`);
      const column = page.locator('[data-source-btn]');
      await column.filter({ hasText: 'War on the Rocks' }).first().click();
      await page.waitForTimeout(500);
      const menu = page.locator('#category-filter');
      assert(await column.filter({ hasText: 'altra cartella' }).count() === 1, 'la colonna doveva restare completa');
      assert(await menu.inputValue() === '', `il menu dice «${await menu.inputValue()}» ma la colonna non è filtrata`);
      await menu.selectOption('Notizie');
      await page.waitForTimeout(500);
      assert(await column.filter({ hasText: 'altra cartella' }).count() === 0, 'fonte di un\'altra cartella ancora in colonna');
    } finally {
      await page.request.delete(`${BASE}/api/v1/watch/sources/${id}`, { headers });
    }
  });

  await check('Segnalibri: sottocartelle sotto la cartella madre', async () => {
    await page.goto(`${BASE}/bookmarks`);
    const tree = page.getByRole('navigation', { name: 'Filtra per cartella' });
    await tree.getByRole('button', { name: /^Difesa\s*\d+$/ }).waitFor({ timeout: 15000 });
    await tree.getByRole('button', { name: /^Militare\s*\d+$/ }).waitFor({ timeout: 5000 });
    await tree.getByRole('button', { name: 'Chiudi tutte le cartelle' }).click();
    assert(await tree.getByRole('button', { name: /^Militare/ }).count() === 0, 'sottocartella visibile con la madre chiusa');
    await tree.getByRole('button', { name: 'Apri tutte le cartelle' }).click();
    const grid = page.locator('.bookmarks-grid');
    await grid.getByRole('region', { name: 'Militare' }).waitFor({ timeout: 5000 });
    await tree.getByRole('button', { name: /^Difesa\s*\d+$/ }).click();
    await tree.getByRole('button', { name: /^Militare\s*\d+$/ }).click();
    await page.getByRole('heading', { name: 'Difesa › Militare' }).waitFor({ timeout: 5000 });
  });

  await check('Segnalibri: sposta in cartella, anche fuori dalle cartelle, e Annulla', async () => {
    const auth = { Authorization: `Bearer ${reg.accessToken}` };
    const list = async () => (await (await page.request.get(`${BASE}/api/v1/bookmarks?limit=5`, { headers: auth })).json()).data[0];
    const box = page.locator('.bm-card').first();
    const start = (await list()).folderId;
    await box.hover();
    await box.getByRole('button', { name: /^Azioni per/ }).click();
    await page.getByRole('menuitem', { name: 'Sposta in cartella…' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('searchbox').fill('senza');
    await dialog.getByRole('option', { name: 'Senza categoria' }).click();
    await page.getByText('Spostato in “Senza categoria”').waitFor({ timeout: 5000 });
    assert((await list()).folderId === null, 'non spostato in Senza categoria');
    await page.getByRole('button', { name: 'Annulla' }).click();
    for (let i = 0; i < 20 && (await list()).folderId !== start; i++) await page.waitForTimeout(100);
    assert((await list()).folderId === start, 'Annulla non ha riportato il segnalibro nella cartella');
  });

  await check('Segnalibri: la ricerca mostra i risultati in lista, anche quelli oltre la prima pagina', async () => {
    // Il backend risponde a pagine: la seconda contiene un segnalibro che sta solo lì
    await page.route(/\/api\/v1\/bookmarks\?/, async (route) => {
      const page2 = new URL(route.request().url()).searchParams.get('page') === '2';
      const res = await route.fetch();
      const json = await res.json();
      json.meta.totalPages = 2;
      if (page2) json.data = [{ ...json.data[0], id: 'pagina2', title: 'Perché DeepSeek', url: 'https://example.com/ds' }];
      await route.fulfill({ response: res, json });
    });
    await page.goto(`${BASE}/bookmarks`);
    const box = page.getByRole('searchbox', { name: 'Cerca nei segnalibri' });
    const results = page.getByRole('region', { name: 'Risultati della ricerca' });

    await box.fill('rocks war');
    // Il titolo può cambiare con l'arricchimento: si riconosce dal dominio
    await results.locator('.result-host', { hasText: 'warontherocks.com' }).waitFor({ timeout: 15000 });
    await results.getByText('Difesa › Militare').waitFor();
    await results.locator('mark', { hasText: 'rocks' }).first().waitFor();
    assert(await page.locator('.bookmarks-grid').count() === 0, 'griglia delle cartelle ancora visibile');

    await box.fill('perche deepseek');
    await results.locator('mark', { hasText: 'Perché' }).waitFor({ timeout: 5000 });

    await box.fill('#deepseek');
    await results.getByText('Nessun segnalibro per “#deepseek”').waitFor({ timeout: 5000 });

    await box.fill('');
    await page.locator('.bookmarks-grid').waitFor({ timeout: 5000 });
    await page.unroute(/\/api\/v1\/bookmarks\?/);
  });

  await check('Aggiornamenti: ricerca per frase, frase esatta e sola punteggiatura', async () => {
    const auth = { Authorization: `Bearer ${reg.accessToken}` };
    const { data } = await (await page.request.get(`${BASE}/api/v1/watch/items?limit=1`, { headers: auth })).json();
    const title = data[0].title;
    const word = title.split(/[^\p{L}]+/u).find((w) => w.length >= 6);
    assert(word, `nessuna parola utile nel titolo: ${title}`);

    // Senza DeepSeek la riga «Cercato» non comparirebbe: il controllo non dipende dalla rete
    let live = null;
    const urls = [];
    await page.route(/\/api\/v1\/watch\/items\?/, async (route) => {
      const url = new URL(route.request().url());
      urls.push(url);
      const res = await route.fetch();
      const json = await res.json();
      const q = url.searchParams.get('q');
      if (q && !q.includes('"') && json.meta.search) {
        if (live === null || json.meta.search.concepts.length > 0) live = json.meta.search.concepts;
        if (json.meta.search.concepts.length === 0) json.meta.search.concepts = [[word.toLowerCase(), 'simulato']];
      }
      await route.fulfill({ response: res, json });
    });

    await page.goto(`${BASE}/updates`);
    const box = page.locator('#item-search');
    const status = page.locator('p[role="status"]', { hasText: 'risultat' });

    const phrase = `voglio le notizie su ${word}`;
    await box.fill(phrase);
    await status.filter({ hasText: `«${phrase}»` }).waitFor({ timeout: 15000 });
    assert(!(await status.innerText()).includes('Nessun risultato'), 'frase senza risultati');
    await status.getByText(/^Cercato: /).waitFor();
    // Il titolo può essere spezzato dall'evidenziazione: si guarda il testo della riga
    await page.locator('[data-row]', { hasText: title }).first().waitFor({ timeout: 5000 });
    console.log(`  concetti ${live?.length ? `dal modello: ${JSON.stringify(live)}` : 'simulati: DeepSeek non ha risposto'}`);

    const exact = `"${word}"`;
    await box.fill(exact);
    await status.filter({ hasText: `«${exact}»` }).waitFor({ timeout: 15000 });
    assert(!(await status.innerText()).includes('Nessun risultato'), 'frase esatta senza risultati');
    assert(await status.getByText(/^Cercato: /).count() === 0, 'sinonimi anche con le virgolette');
    assert(!urls.at(-1).searchParams.has('qAlt'), 'traduzione inviata con le virgolette');

    await box.fill('?!');
    await status.filter({ hasText: 'Nessun risultato' }).waitFor({ timeout: 15000 });

    await box.fill('');
    await page.unroute(/\/api\/v1\/watch\/items\?/);
  });

  await check('Accessi: il comando curl viene letto con cookie e User-Agent', async () => {
    const cookie = `curl 'https://example.com/' \\\n  -H 'accept: text/html' \\\n  -b 'prova=1; altro=2' \\\n  -H 'user-agent: Test/1'`;
    const headers = { Authorization: `Bearer ${reg.accessToken}` };
    const res = await page.request.put(`${BASE}/api/v1/watch/credentials`, { headers, data: { site: 'example.com', cookie }, timeout: 120000 });
    assert(res.ok(), `HTTP ${res.status()}`);
    const { credential } = await res.json();
    try {
      assert(credential.cookieNames.join() === 'prova,altro', `cookie letti: ${credential.cookieNames}`);
      assert(credential.hasUserAgent, 'User-Agent del comando non salvato');
    } finally {
      await page.request.delete(`${BASE}/api/v1/watch/credentials/${credential.id}`, { headers });
    }
  });

  await check('Download dell\'estensione: zip con manifest e indirizzo di Linko', async () => {
    const res = await page.request.get(`${BASE}/downloads/linko-extension.zip?origin=${encodeURIComponent(BASE)}`);
    assert(res.status() === 200, `HTTP ${res.status()}`);
    const zip = await res.body();
    fs.writeFileSync(path.join(WORK, 'ext.zip'), zip);
    execFileSync('python3', ['-m', 'zipfile', '-e', path.join(WORK, 'ext.zip'), WORK]);
    const manifest = JSON.parse(fs.readFileSync(path.join(WORK, 'linko-extension/manifest.json'), 'utf8'));
    assert(manifest.content_scripts[0].matches[0].startsWith(BASE.replace(/:\d+$/, '')), 'match del manifest errato');
    assert(fs.readFileSync(path.join(WORK, 'linko-extension/config.js'), 'utf8').includes(BASE), 'config.js senza indirizzo');
  });
  await desk.close();

  // ── Estensione caricata nel browser ───────────────────────────────────────
  await check('Estensione: rilevata e collegata all\'account', async () => {
    const ext = path.join(WORK, 'linko-extension');
    const ctx = await chromium.launchPersistentContext(path.join(WORK, `profile-${Date.now()}`), {
      headless: false,
      args: ['--headless=new', `--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--no-sandbox'],
    });
    try {
      const p = await ctx.newPage();
      await login(p);
      await p.goto(`${BASE}/extension`);
      await p.getByText('Installata · versione').waitFor({ timeout: 30000 });
      await p.getByRole('button', { name: 'Collega questo browser' }).click();
      await p.getByText(/Collegata ·/).waitFor({ timeout: 30000 });
    } finally {
      await ctx.close();
    }
  });

  await check('Pagine: i giorni dopo compaiono solo dall\'ultima pagina di quello prima', async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const pg = await ctx.newPage();
    current = pg;
    await login(pg);
    const DAY = 86_400_000;
    await pg.route(/\/api\/v1\/watch\/items\?/, async (route) => {
      const now = Date.now();
      const mk = (n, at) => ({
        id: `giorno${n}`, sourceId: 's1', url: `https://example.com/g${n}`, title: `Notizia numero ${n} ${'x'.repeat(n % 7)} ${n * 37}`,
        publishedAt: null, kind: 'NEW', matchedTerms: [], isRead: true, isHidden: false, savedBookmarkId: null,
        firstSeenAt: new Date(at).toISOString(), listedAt: new Date(at).toISOString(), lastSeenAt: new Date(at).toISOString(),
        source: { id: 's1', name: 'Fonte', kind: 'SITE', mode: 'FEED', delivery: 'INSTANT' },
      });
      // Ore a partire da adesso, senza scavalcare la mezzanotte
      const today = new Date(); today.setHours(0, 0, 1, 0);
      const data = [
        ...Array.from({ length: 45 }, (_, i) => mk(i, Math.max(now - i * 1000, today.getTime()))),
        ...Array.from({ length: 5 }, (_, i) => mk(45 + i, today.getTime() - DAY / 2 - i * 1000)),
      ];
      await route.fulfill({ json: { data, meta: { page: 1, limit: 50, total: 50, totalPages: 1 } } });
    });
    await pg.evaluate(() => sessionStorage.clear());
    await pg.goto(`${BASE}/updates`);
    await pg.locator('[data-day="Oggi"]').waitFor({ timeout: 15000 });
    await pg.locator('.day-pager-info', { hasText: 'pagina 1 di 3' }).waitFor({ timeout: 5000 });
    assert(await pg.locator('[data-day="Ieri"]').count() === 0, '«Ieri» visibile sotto la prima pagina di «Oggi»');
    await pg.getByRole('button', { name: 'Pagina successiva' }).click();
    await pg.locator('.day-pager-info', { hasText: 'pagina 2 di 3' }).waitFor({ timeout: 5000 });
    assert(await pg.locator('[data-day="Ieri"]').count() === 0, '«Ieri» visibile sotto la seconda pagina');
    await pg.getByRole('button', { name: 'Pagina successiva' }).click();
    await pg.locator('.day-pager-info', { hasText: 'pagina 3 di 3' }).waitFor({ timeout: 5000 });
    await pg.locator('[data-day="Ieri"]').waitFor({ timeout: 5000 });
    // Tornando indietro il giorno dopo sparisce di nuovo
    await pg.getByRole('button', { name: 'Pagina precedente' }).click();
    await pg.locator('.day-pager-info', { hasText: 'pagina 2 di 3' }).waitFor({ timeout: 5000 });
    assert(await pg.locator('[data-day="Ieri"]').count() === 0, '«Ieri» resta tornando alla seconda pagina');
    await ctx.close();
  });

  // ── Telefono ──────────────────────────────────────────────────────────────
  const phone = await browser.newContext({ ...devices['iPhone 13'] });
  const mob = await phone.newPage();
  current = mob;
  await login(mob);
  for (const route of ['/updates', '/bookmarks', '/extension', '/access']) {
    await check(`Telefono ${route}: niente scorrimento orizzontale`, async () => {
      await mob.goto(BASE + route);
      await mob.waitForLoadState('networkidle');
      const { w, sw } = await mob.evaluate(() => ({ w: document.documentElement.clientWidth, sw: document.documentElement.scrollWidth }));
      assert(sw <= w, `larghezza contenuto ${sw}px > schermo ${w}px`);
    });
  }
  /** Lista lunga simulata (tante righe di un giorno solo, come "Oggi") e scorrimento col dito vero. */
  async function touchCheck(name, device, { closeSources = false, pager = false } = {}) {
    await check(name, async () => {
      const ctx = await browser.newContext({ ...device });
      const p = await ctx.newPage();
      current = p;
      await login(p);
      await p.route(/\/api\/v1\/watch\/items\?/, async (route) => {
        const n0 = (Number(new URL(route.request().url()).searchParams.get('page') ?? 1) - 1) * 50;
        const res = await route.fetch();
        const json = await res.json();
        const now = Date.now();
        json.data = Array.from({ length: 50 }, (_, i) => ({
          id: `riga${n0 + i}`, sourceId: 's1', url: `https://example.com/${n0 + i}`,
          title: `Riga di prova numero ${n0 + i} con un titolo abbastanza lungo da andare a capo sul telefono`,
          publishedAt: null, kind: 'NEW', matchedTerms: [], isRead: false, isHidden: false, savedBookmarkId: null,
          firstSeenAt: new Date(now - (n0 + i) * 1000).toISOString(), listedAt: new Date(now - (n0 + i) * 1000).toISOString(), lastSeenAt: new Date(now).toISOString(),
          source: { id: 's1', name: 'Fonte', kind: 'SITE', mode: 'FEED', delivery: 'INSTANT' },
        }));
        json.meta = { ...json.meta, page: n0 / 50 + 1, total: 300, totalPages: 6 };
        await route.fulfill({ response: res, json });
      });
      await p.goto(`${BASE}/updates`);
      await p.locator('[data-row]').first().waitFor({ timeout: 15000 });
      if (closeSources) await p.getByRole('button', { name: 'Nascondi le fonti' }).first().click();

      const cdp = await ctx.newCDPSession(p);
      // Il dito resta su una riga: è lì che si appoggia chi scorre la lista
      const swipe = async (dy) => {
        const vp = p.viewportSize();
        const box = await p.locator('.timeline-pane').boundingBox();
        const list = await p.locator('.timeline-list').first().boundingBox();
        const x = Math.round(box.x + box.width / 2);
        const y = Math.round(Math.min(box.y + box.height, list.y + list.height, vp.height) - 20);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
        for (let i = 1; i <= 12; i++) {
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + (Math.max(dy, 20 - y) * i) / 12 }] });
          await p.waitForTimeout(16);
        }
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await p.waitForTimeout(120);
      };

      if (pager) {
        const inView = () => p.evaluate(() => {
          const r = document.querySelector('.day-pager')?.getBoundingClientRect();
          return !!r && r.bottom <= window.innerHeight && r.top >= 0;
        });
        for (let i = 0; i < 40 && !await inView(); i++) await swipe(-220);
        assert(await inView(), 'il dito non arriva ai pulsanti delle pagine');
        await p.getByRole('button', { name: 'Pagina successiva' }).tap();
        await p.locator('.day-pager-info', { hasText: 'pagina 2 di' }).waitFor({ timeout: 5000 });
      } else {
        const rows = () => p.locator('[data-row]').count();
        for (let i = 0; i < 80 && await rows() < 100; i++) await swipe(-220);
        assert(await rows() >= 100, `scorrendo restano ${await rows()} righe`);
      }
      await ctx.close();
      current = mob;
    });
  }
  await touchCheck('Telefono, Fonti aperte: col dito la lista carica altre righe', devices['iPhone 13']);
  await touchCheck('Telefono, Fonti chiuse: col dito la lista carica altre righe', devices['iPhone 13'], { closeSources: true });
  // Telefono grande in orizzontale: oltre i 768 px ha i pulsanti di pagina come il tablet
  await touchCheck('Telefono grande in orizzontale: col dito si arriva alle pagine', { ...devices['iPhone 13 landscape'], viewport: { width: 926, height: 428 } }, { pager: true });
  await touchCheck('Tablet: col dito si arriva alle pagine', devices['iPad Mini'], { pager: true });

  await check('Telefono: avviso che l\'estensione si installa dal computer', async () => {
    await mob.goto(`${BASE}/extension`);
    await mob.getByText('Su telefono e tablet').waitFor({ timeout: 10000 });
  });

  await browser.close();
  console.log(failed ? `\n${failed} controlli falliti` : '\nTutti i controlli passati');
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error('ERRORE', err);
  process.exit(1);
});
