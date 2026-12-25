import http from 'http';
import { createHash } from 'crypto';
import * as cheerio from 'cheerio';
import { SocksProxyAgent } from 'socks-proxy-agent';
import { config } from '../../config';
import { redis } from '../../lib/redis';

/**
 * Cerca → dark web: incrocia più motori di ricerca .onion (Ahmia, Tordex, Tor66, OnionLand),
 * ciascuno interrogato attraverso il client Tor interno. Nessuna richiesta esce in chiaro: si usano
 * gli indirizzi .onion dei motori. I risultati vengono uniti e deduplicati; chi è citato da più motori
 * sale in cima. Se un motore è giù o lento, gli altri restano (Promise.allSettled).
 * Lista dei motori ispirata a OnionSearch (github.com/megadose/OnionSearch).
 */

const ENGINES = {
  ahmia: 'http://juhanurmihxlp77nkq76byazcldy2hlmovfu2epvl5ankdibsot4csyd.onion',
  // Tordex v3 (l'indirizzo v2 di OnionSearch è morto: Tor ha rimosso i v2 nel 2021)
  tordex: 'http://tordexu73joywapk2txdr54jed4imqledpcvcuf75qsas2gwdgksvnyd.onion',
  tor66: 'http://tor66sewebgixwhcqfnp5inzp5x5uohhdy3kvtnyfxc2e5mxiuh34iid.onion',
  onionland: 'http://3bbad7fauom4d6sgppalyqddsqbf5u5p56b5k5uk2zxsy3d6ey2jobad.onion',
} as const;

const TIMEOUT_MS = 30_000;
const MAX_BYTES = 1_500_000;
const TTL_S = 3 * 3600;
const UA = 'Mozilla/5.0 (Windows NT 10.0; rv:128.0) Gecko/20100101 Firefox/128.0';

/** Un risultato grezzo di un singolo motore (prima dell'unione). */
interface OnionHit { url: string; title: string; snippet: string; site: string; lastSeen: string | null }
/** Risultato unito: `engines` elenca i motori che lo hanno trovato. */
export interface OnionResult extends OnionHit { engines: string[] }

let agent: SocksProxyAgent | undefined;
function torAgent(): SocksProxyAgent {
  // socks5h: il nome .onion lo risolve Tor
  agent ??= new SocksProxyAgent(`socks5h://${config.TOR_SOCKS_HOST}:${config.TOR_SOCKS_PORT}`, { timeout: TIMEOUT_MS });
  return agent;
}

function torGet(url: string, redirectsLeft = 3): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { agent: torAgent(), timeout: TIMEOUT_MS, headers: { 'User-Agent': UA, Accept: 'text/html' } }, (res) => {
      const code = res.statusCode ?? 0;
      // Alcuni motori (es. OnionLand) rispondono 301/302 alla pagina di ricerca: seguo il redirect
      if (code >= 300 && code < 400 && res.headers.location && redirectsLeft > 0) {
        res.resume();
        let next: string;
        try { next = new URL(res.headers.location, url).href; } catch { return reject(new Error(`HTTP ${code}`)); }
        resolve(torGet(next, redirectsLeft - 1));
        return;
      }
      if (code !== 200) { res.resume(); return reject(new Error(`HTTP ${code}`)); }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (c: Buffer) => { size += c.length; if (size > MAX_BYTES) { req.destroy(); resolve(Buffer.concat(chunks).toString('utf8')); } else chunks.push(c); });
      res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('Tor: tempo scaduto')));
    req.on('error', reject);
  });
}

/** Segue un redirector senza scaricare il corpo: torna l'header Location (o null). */
function torLocation(url: string): Promise<string | null> {
  return new Promise((resolve) => {
    const req = http.get(url, { agent: torAgent(), timeout: TIMEOUT_MS, headers: { 'User-Agent': UA, Accept: 'text/html' } }, (res) => {
      res.resume(); // il corpo non serve
      const loc = res.headers.location;
      resolve(typeof loc === 'string' ? loc : null);
    });
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
  });
}

const decode = (s: string): string => s
  .replace(/<[^>]+>/g, ' ')
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&nbsp;/g, ' ')
  .replace(/\s+/g, ' ').trim();

/** Titoli-spam ("hack linux hack linux …"): si tiene una sola ripetizione. */
function dedupeRepeats(raw: string): string {
  // Via emoji e simboli decorativi (⭐ ✅ …), che oltretutto nascondono la ripetizione
  const t = raw.replace(/[^\p{L}\p{N}\p{P}\s$€£+=<>|~^`]/gu, ' ').replace(/\s+/g, ' ').trim();
  const words = t.split(' ');
  for (let n = 1; n <= 6 && n * 2 <= words.length; n++) {
    if (words.every((w, i) => w === words[i % n]) && words.length >= n * 2) return words.slice(0, n).join(' ');
  }
  return t;
}

/** URL .onion v3 valido e pubblico, altrimenti null. */
function onionHref(raw: string): string | null {
  let u: URL;
  try { u = new URL(decode(raw)); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  if (!/^[a-z2-7]{56}\.onion$/i.test(u.hostname.split('.').slice(-2).join('.'))) return null;
  return u.href;
}

const cleanSnippet = (s: string): string => s.replace(/[\u2705\u2B50\u{1F300}-\u{1FAFF}]/gu, ' ').replace(/\s+/g, ' ').trim();
const titleOf = (text: string, href: string): string => dedupeRepeats(decode(text)).slice(0, 200) || new URL(href).hostname;

// ── Motori ───────────────────────────────────────────────────────────────────

/** Il modulo di ricerca di Ahmia porta un campo nascosto a rotazione, richiesto insieme alla domanda. */
async function ahmiaToken(): Promise<string> {
  const key = 'watch:onion:ahmia-token:v1';
  const cached = await redis.get(key).catch(() => null);
  if (cached !== null) return cached;
  const home = await torGet(`${ENGINES.ahmia}/`);
  const form = /<form[^>]*id="searchForm"[\s\S]*?<\/form>/i.exec(home)?.[0] ?? '';
  const token = [...form.matchAll(/<input[^>]+type="hidden"[^>]*>/gi)]
    .map((m) => [/name="([^"]+)"/.exec(m[0])?.[1], /value="([^"]*)"/.exec(m[0])?.[1]] as const)
    .filter((p): p is readonly [string, string] => !!p[0] && p[1] !== undefined)
    .map(([n, v]) => `${encodeURIComponent(n)}=${encodeURIComponent(v)}`)
    .join('&');
  await redis.set(key, token, 'EX', 600).catch(() => undefined);
  return token;
}

async function searchAhmia(q: string): Promise<OnionHit[]> {
  let html: string;
  try {
    const token = await ahmiaToken();
    html = await torGet(`${ENGINES.ahmia}/search/?q=${encodeURIComponent(q)}${token ? `&${token}` : ''}`);
  } catch (err) {
    await redis.del('watch:onion:ahmia-token:v1').catch(() => undefined);
    throw err;
  }
  const out: OnionHit[] = [];
  for (const m of html.matchAll(/<li class="result"[^>]*>([\s\S]*?)<\/li>/g)) {
    const block = m[1];
    const href = onionHref(/redirect_url=([^"]+)"/.exec(block)?.[1] ?? '');
    if (!href) continue;
    const snippet = cleanSnippet(decode(/<p>([\s\S]*?)<\/p>/.exec(block)?.[1] ?? ''));
    const seenAt = /data-timestamp="([^"]+)"/.exec(block)?.[1];
    const date = seenAt ? new Date(seenAt.replace(/\b(a|p)\.m\./i, (_x, c: string) => `${c.toUpperCase()}M`).replace(/\./g, '')) : null;
    out.push({
      url: href,
      title: titleOf(/<h4>([\s\S]*?)<\/h4>/.exec(block)?.[1] ?? '', href),
      snippet: /^no description provided$/i.test(snippet) ? '' : snippet.slice(0, 320),
      site: new URL(href).hostname,
      lastSeen: date && !Number.isNaN(date.getTime()) ? date.toISOString() : null,
    });
  }
  return out;
}

async function searchTordex(q: string): Promise<OnionHit[]> {
  const $ = cheerio.load(await torGet(`${ENGINES.tordex}/search?query=${encodeURIComponent(q)}&page=1`));
  const out: OnionHit[] = [];
  $('.container h5 a').each((_i, el) => {
    const href = onionHref($(el).attr('href') ?? '');
    if (!href) return;
    const snippet = cleanSnippet(decode($(el).closest('.container').find('p').first().text()));
    out.push({ url: href, title: titleOf($(el).text(), href), snippet: snippet.slice(0, 320), site: new URL(href).hostname, lastSeen: null });
  });
  return out;
}

async function searchTor66(q: string): Promise<OnionHit[]> {
  const $ = cheerio.load(await torGet(`${ENGINES.tor66}/search?q=${encodeURIComponent(q)}&sorttype=rel&page=1`));
  const out: OnionHit[] = [];
  // Tor66 elenca i risultati come <b><a href=".onion">titolo</a></b> dopo un <hr>
  $('b a').each((_i, el) => {
    const href = onionHref($(el).attr('href') ?? '');
    if (!href) return;
    out.push({ url: href, title: titleOf($(el).text(), href), snippet: '', site: new URL(href).hostname, lastSeen: null });
  });
  return out;
}

// OnionLand nasconde l'indirizzo di destinazione dietro un redirect cifrato (/r?s=…): per i primi
// risultati si segue il redirect via Tor e si legge l'header Location. Limitato per non moltiplicare
// troppo le richieste su Tor.
const ONIONLAND_RESOLVE = 18;
async function searchOnionland(q: string): Promise<OnionHit[]> {
  const $ = cheerio.load(await torGet(`${ENGINES.onionland}/search?q=${encodeURIComponent(q)}&page=1`));
  const links: { href: string; text: string }[] = [];
  $('.result-block .title a').each((_i, el) => {
    const h = ($(el).attr('href') ?? '').replace(/&amp;/g, '&');
    if (!h.startsWith('/r?s=')) return; // salta annunci (/ads/) e link interni
    links.push({ href: h, text: $(el).text() });
  });
  const resolved = await Promise.all(links.slice(0, ONIONLAND_RESOLVE).map(async ({ href, text }) => {
    let abs: string;
    try { abs = new URL(href, ENGINES.onionland).href; } catch { return null; }
    const dest = onionHref(await torLocation(abs) ?? '');
    if (!dest) return null;
    const hit: OnionHit = { url: dest, title: dedupeRepeats(decode(text)).slice(0, 200) || new URL(dest).hostname, snippet: '', site: new URL(dest).hostname, lastSeen: null };
    return hit;
  }));
  return resolved.filter((x): x is OnionHit => !!x);
}

const SEARCH_ENGINES: [name: string, fn: (q: string) => Promise<OnionHit[]>][] = [
  ['ahmia', searchAhmia],
  ['tordex', searchTordex],
  ['tor66', searchTor66],
  ['onionland', searchOnionland],
];

/** Chiave di dedup: stesso indirizzo .onion e stesso percorso (ignora query e frammento). */
const dedupKey = (href: string): string => href.replace(/[?#].*$/, '').replace(/\/+$/, '');

/** Servizi .onion sul tema, incrociando più motori; chi è citato da più motori sale in cima. */
export async function searchOnion(query: string, max = 40): Promise<OnionResult[]> {
  const q = query.replace(/\s+/g, ' ').trim().slice(0, 160);
  if (!q) return [];
  const key = `watch:web-onion:v3:${max}:${createHash('sha256').update(q).digest('hex')}`;
  const cached = await redis.get(key).catch(() => null);
  if (cached) return JSON.parse(cached) as OnionResult[];

  const settled = await Promise.allSettled(SEARCH_ENGINES.map(([, fn]) => fn(q)));
  const merged = new Map<string, OnionResult & { pos: number }>();
  let anyOk = false;
  settled.forEach((r, i) => {
    const name = SEARCH_ENGINES[i][0];
    if (r.status !== 'fulfilled') { console.error(`[search] dark web, motore ${name} non disponibile: ${(r.reason as Error).message}`); return; }
    anyOk = true;
    r.value.forEach((hit, idx) => {
      const k = dedupKey(hit.url);
      const ex = merged.get(k);
      if (ex) {
        if (!ex.engines.includes(name)) ex.engines.push(name);
        if (!ex.snippet && hit.snippet) ex.snippet = hit.snippet;
        if (!ex.lastSeen && hit.lastSeen) ex.lastSeen = hit.lastSeen;
        ex.pos = Math.min(ex.pos, idx);
      } else {
        merged.set(k, { ...hit, engines: [name], pos: idx });
      }
    });
  });

  // Tutti i motori giù: errore esplicito (come prima), così la UI lo segnala
  if (!anyOk) throw new Error('Ricerca dark web non disponibile');

  const results = [...merged.values()]
    .sort((a, b) => b.engines.length - a.engines.length || a.pos - b.pos)
    .slice(0, max)
    .map(({ pos: _pos, ...r }) => r);
  if (results.length) await redis.set(key, JSON.stringify(results), 'EX', TTL_S).catch(() => undefined);
  return results;
}
