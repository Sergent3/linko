/**
 * Browser di riserva per i siti protetti da verifiche anti-bot (Cloudflare
 * "Just a moment…", DDoS-Guard): quando una richiesta normale riceve la
 * pagina di verifica, la pagina viene aperta in un Chromium vero (servizio
 * "browser" di docker-compose, raggiunto via BROWSER_WS_URL).
 *
 * Sicurezza: ogni richiesta del browser (redirect, script, iframe…) passa da
 * assertPublicUrl, quindi il browser non può raggiungere servizi interni.
 * Immagini, video e font non vengono scaricati.
 */
import { chromium, type Browser, type Page, type Response } from 'playwright-core';
import { config } from '../config';
import { assertPublicUrl, authFor, SCRAPING_HEADERS, type FetchedPage, type SiteAuth } from './http';
import { browserProxy, proxyUsable, rememberedProxy, rememberProxy } from './proxy';

const NAV_TIMEOUT_MS = 30_000;
const CHALLENGE_WAIT_MS = 20_000;
const MAX_PARALLEL = 2;
const SKIPPED_RESOURCES = new Set(['image', 'media', 'font']);

/** La risposta è la pagina di verifica di un sistema anti-bot? */
export function isChallenge(status: number, headers: Record<string, unknown>, html: string): boolean {
  if (status !== 403 && status !== 503 && status !== 429) return false;
  const server = String(headers['server'] ?? '').toLowerCase();
  if (headers['cf-mitigated'] === 'challenge') return true;
  if (server.includes('ddos-guard')) return true;
  return /<title>(Just a moment|Attention Required|Ci siamo quasi|DDoS-Guard)/i.test(html)
    || /challenge-platform|cf-browser-verification|__cf_chl_/i.test(html);
}

function stillChallenged(title: string, html: string): boolean {
  return /just a moment|ci siamo quasi|attention required|ddos-guard/i.test(title) || /challenge-platform\/h\/[bg]\/orchestrate/i.test(html);
}

let browserPromise: Promise<Browser> | null = null;
let active = 0;
const waiting: Array<() => void> = [];

async function getBrowser(): Promise<Browser> {
  if (!config.BROWSER_WS_URL) throw new Error('Browser non configurato (BROWSER_WS_URL)');
  if (!browserPromise) {
    browserPromise = chromium.connect(config.BROWSER_WS_URL, { timeout: 15_000 }).then((b) => {
      b.on('disconnected', () => { browserPromise = null; });
      return b;
    });
    browserPromise.catch(() => { browserPromise = null; });
  }
  return browserPromise;
}

async function withSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (active >= MAX_PARALLEL) await new Promise<void>((resolve) => waiting.push(resolve));
  active++;
  try {
    return await fn();
  } finally {
    active--;
    waiting.shift()?.();
  }
}

export function browserAvailable(): boolean {
  return !!config.BROWSER_WS_URL;
}

/** HTML della pagina; se la verifica la sta ricaricando proprio ora, riprova dopo poco. */
async function contentOf(page: Page): Promise<string> {
  for (let i = 0; ; i++) {
    try {
      return await page.content();
    } catch (err) {
      if (i >= 4 || !/navigating|changing the content/i.test((err as Error).message)) throw err;
      await page.waitForLoadState('domcontentloaded').catch(() => {});
      await page.waitForTimeout(500);
    }
  }
}

export class ChallengeError extends Error {
  name = 'ChallengeError';
}

/**
 * Apre la pagina nel browser e restituisce l'HTML finale, dopo l'eventuale verifica.
 * Se la verifica non si risolve dall'IP del VPS, riprova attraverso il proxy residenziale.
 */
export async function fetchWithBrowser(rawUrl: string, auths: SiteAuth[] = []): Promise<FetchedPage> {
  const start = await assertPublicUrl(rawUrl);
  const auth = authFor(start.hostname, auths);
  // Proxy solo su https (o senza cookie): in chiaro il proxy leggerebbe la sessione.
  // Verificato prima: se rifiuta le credenziali Chromium resta appeso fino al timeout
  const proxyOk = (start.protocol === 'https:' || !auth) && await proxyUsable();
  if (proxyOk && rememberedProxy(start.hostname)) return openViaProxy(start, auth);
  try {
    return await openInBrowser(start, auth, false);
  } catch (err) {
    if (!(err instanceof ChallengeError) || !proxyOk) throw err;
    console.log(`[watch] ${start.hostname}: verifica anti-bot irrisolta dal VPS, riprovo col proxy residenziale`);
    return openViaProxy(start, auth);
  }
}

/**
 * Tentativo col proxy, che si usa solo se il sito blocca il VPS: se il proxy non
 * regge (timeout, tunnel caduto, 5xx) il blocco resta, e il chiamante deve
 * saperlo per passare la fonte all'estensione invece di contare un guasto del sito.
 */
async function openViaProxy(start: URL, auth: SiteAuth | undefined): Promise<FetchedPage> {
  let page: FetchedPage;
  try {
    page = await openInBrowser(start, auth, true);
  } catch (err) {
    if (err instanceof ChallengeError) throw err;
    throw new ChallengeError(`La verifica anti-bot del sito non si è risolta e il proxy non ha risposto: ${(err as Error).message.split('\n')[0]}`);
  }
  if (page.status >= 500) throw new ChallengeError(`La verifica anti-bot del sito non si è risolta e il proxy ha risposto HTTP ${page.status}`);
  rememberProxy(start.hostname);
  return page;
}

function openInBrowser(start: URL, auth: SiteAuth | undefined, viaProxy: boolean): Promise<FetchedPage> {
  return withSlot(async () => {
    const browser = await getBrowser();
    const context = await browser.newContext({
      ...(viaProxy && { proxy: browserProxy() }),
      // Versione reale del Chromium remoto: un User-Agent diverso dai suoi client hints (sec-ch-ua) insospettisce gli anti-bot
      userAgent: auth?.userAgent ?? SCRAPING_HEADERS['User-Agent'].replace(/Chrome\/[\d.]+/, `Chrome/${browser.version().split('.')[0]}.0.0.0`),
      locale: 'it-IT',
      extraHTTPHeaders: { 'Accept-Language': SCRAPING_HEADERS['Accept-Language'] },
      javaScriptEnabled: true,
    });
    try {
      if (auth) {
        await context.addCookies(
          auth.cookie.split(';').map((p) => p.trim()).filter((p) => p.includes('=')).map((p) => {
            const i = p.indexOf('=');
            return { name: p.slice(0, i), value: p.slice(i + 1), domain: `.${auth.domain}`, path: '/', secure: true };
          }),
        );
      }

      // Ogni richiesta del browser deve andare verso indirizzi pubblici
      await context.route('**/*', async (route) => {
        const req = route.request();
        if (SKIPPED_RESOURCES.has(req.resourceType())) return route.abort();
        try {
          await assertPublicUrl(req.url());
          return route.continue();
        } catch {
          return route.abort('blockedbyclient');
        }
      });

      const page = await context.newPage();
      // Ultima risposta del documento principale (dopo la verifica la pagina si ricarica)
      let lastNav: Response | null = null;
      page.on('response', (r) => {
        if (r.request().isNavigationRequest() && r.frame() === page.mainFrame()) lastNav = r;
      });
      const response = await page.goto(start.toString(), { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });


      // La verifica anti-bot si risolve da sola in qualche secondo e ricarica la pagina
      const deadline = Date.now() + CHALLENGE_WAIT_MS;
      let html = await contentOf(page);
      while (stillChallenged(await page.title(), html) && Date.now() < deadline) {
        await page.waitForTimeout(1_000);
        html = await contentOf(page);
      }
      if (stillChallenged(await page.title(), html)) {
        throw new ChallengeError('La verifica anti-bot del sito non si è risolta: il sito potrebbe richiedere un intervento manuale (captcha)');
      }
      // Dopo la verifica la pagina si ricarica: conta lo status dell'ultima risposta reale
      const final: Response | null = lastNav ?? response;
      const status = final?.status() ?? 0;

      // Feed RSS/Atom: serve il testo originale, non il DOM disegnato dal browser
      if (final && /xml|rss|atom/i.test(final.headers()['content-type'] ?? '')) {
        html = await final.text().catch(() => html);
      }

      return { url: page.url(), status, html, authId: auth?.id };
    } finally {
      await context.close().catch(() => {});
    }
  });
}
