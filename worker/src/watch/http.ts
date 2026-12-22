/**
 * Download pagine per il monitoraggio fonti.
 *
 * Protezione SSRF: gli URL sono scelti dall'utente, quindi ogni hop (anche i
 * redirect) viene risolto via DNS e rifiutato se punta a indirizzi interni:
 * loopback, reti private, link-local, rete Docker, metadata cloud.
 */

import dns from 'dns/promises';
import net from 'net';
import axios from 'axios';
import { config } from '../config';
import {
  isBlockedError, isBlockedStatus, isProxyFailure, markProxyDown, proxyAgent, proxyAvailable,
  rememberedProxy, rememberedTor, rememberProxy, rememberTor, torAgent,
} from './proxy';

export const SCRAPING_HEADERS = {
  'User-Agent':
    // Versione recente: molti siti chiudono la connessione ai Chrome vecchi di anni (bot)
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'it-IT,it;q=0.9,en;q=0.8',
};

// Alcuni siti (Ghost, WordPress…) fanno content-negotiation: con Accept text/html
// servono la pagina invece del feed, anche su /rss/. Per gli URL da feed chiediamo XML.
const FEED_PATH = /(?:\/(?:rss|feed|atom)(?:\/|$)|\.(?:rss|xml|atom)(?:$|\?)|[?&](?:feed|rss)=)/i;
const FEED_ACCEPT = 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*';

const MAX_REDIRECTS = 5;
// Alcuni feed riportano il testo completo di ogni articolo (Elastic Security Labs: ~8 MB)
const MAX_BYTES = 16 * 1024 * 1024;
// Tor è lento: i circuiti nuovi richiedono spesso 15-30 s
const TOR_TIMEOUT_MS = 45_000;

/** Messaggio comprensibile per un codice HTTP di errore (mostrato nel wizard e nella fonte). */
export function httpErrorMessage(status: number, what = 'La pagina'): string {
  if (status === 401 || status === 403) {
    return `${what} blocca l'accesso automatico (HTTP ${status}): di solito è una protezione anti-bot o serve il login`;
  }
  if (status === 404 || status === 410) return `${what} non esiste (HTTP ${status}): controlla l'indirizzo`;
  if (status === 429) return `Il sito sta limitando le richieste (HTTP 429): riprova tra qualche minuto`;
  if (status >= 500) return `Il sito ha un problema temporaneo (HTTP ${status}): riprova più tardi`;
  return `${what} risponde HTTP ${status}`;
}

export class BlockedUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BlockedUrlError';
  }
}

/** true se l'indirizzo IP non deve essere raggiungibile dal worker. */
export function isPrivateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) || // CGNAT
      (a === 169 && b === 254) ||           // link-local, metadata cloud
      (a === 172 && b >= 16 && b <= 31) ||  // privata, include le reti Docker
      (a === 192 && b === 168) ||
      a >= 224                              // multicast e riservati
    );
  }
  if (net.isIPv6(ip)) {
    const v = ip.toLowerCase();
    if (v === '::' || v === '::1') return true;
    const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateAddress(mapped[1]);
    return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(v); // ULA, link-local, multicast
  }
  return true; // formato sconosciuto: meglio bloccare
}

export function isOnion(host: string): boolean {
  return host.endsWith('.onion');
}

/**
 * Verifica che l'URL sia http(s) e che tutti gli IP risolti siano pubblici.
 * allowOnion: i .onion esistono solo dentro Tor (nessun DNS, nessun indirizzo interno
 * raggiungibile), si accettano dove poi si scarica solo attraverso Tor.
 */
export async function assertPublicUrl(raw: string, { allowOnion = false } = {}): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new BlockedUrlError('URL non valido');
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new BlockedUrlError('Solo http e https');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isOnion(host)) {
    if (allowOnion) return url;
    throw new BlockedUrlError('Siti .onion non supportati');
  }

  const addresses = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true })).map((r) => r.address);
  const blocked = (ip: string) => isPrivateAddress(ip) || config.WATCH_BLOCKED_IPS.includes(ip);
  if (addresses.length === 0 || addresses.some(blocked)) {
    throw new BlockedUrlError(`Indirizzo non consentito: ${host}`);
  }
  return url;
}

export interface FetchedPage {
  url: string;    // URL finale dopo i redirect
  status: number;
  html: string;
  /** Accesso (cookie) usato per l'ultima richiesta, se il dominio ne aveva uno */
  authId?: string;
}

/** Cookie di sessione di un sito, già decifrato. */
export interface SiteAuth {
  id: string;
  domain: string;
  cookie: string;
  userAgent: string | null;
}

/** Il cookie di "esempio.it" vale per esempio.it e i suoi sottodomini, mai per altri siti. */
export function authFor(host: string, auths: SiteAuth[]): SiteAuth | undefined {
  const h = host.toLowerCase().replace(/\.$/, '');
  return auths.find((a) => h === a.domain || h.endsWith(`.${a.domain}`));
}

function parseCookieHeader(header: string): Map<string, string> {
  const jar = new Map<string, string>();
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) jar.set(part.slice(0, i).trim(), part.slice(i + 1).trim());
  }
  return jar;
}

/** Charset dichiarato: header Content-Type, poi prologo XML o <meta> nei primi 2 KB. */
export function detectCharset(body: Buffer, contentType: string): string {
  const fromHeader = contentType.match(/charset=["']?([\w-]+)/i)?.[1];
  if (fromHeader) return fromHeader.toLowerCase();
  const head = body.subarray(0, 2048).toString('latin1');
  const declared = head.match(/<\?xml[^>]*encoding=["']([\w-]+)/i)?.[1]
    ?? head.match(/<meta[^>]+charset=["']?([\w-]+)/i)?.[1];
  return (declared ?? 'utf-8').toLowerCase();
}

/** Testo della risposta nella codifica giusta (es. windows-1251 dei siti russi); utf-8 se sconosciuta. */
export function decodeBody(body: Buffer, contentType: string): string {
  try {
    return new TextDecoder(detectCharset(body, contentType)).decode(body);
  } catch {
    return new TextDecoder('utf-8').decode(body);
  }
}

// Domini che di recente hanno chiesto la verifica anti-bot: si va subito col browser
const BROWSER_MEMORY_MS = 6 * 3_600_000;
const needsBrowser = new Map<string, number>();

function rememberedBrowser(host: string): boolean {
  const until = needsBrowser.get(host);
  if (!until) return false;
  if (until < Date.now()) { needsBrowser.delete(host); return false; }
  return true;
}

type Route = 'direct' | 'proxy' | 'tor';
const ROUTE_NAMES: Record<Route, string> = { direct: 'diretta', proxy: 'proxy residenziale', tor: 'Tor' };

const COVER_BYTES = 96 * 1024;

function bodyBuffer(data: ArrayBuffer | Buffer | undefined): Buffer {
  if (!data) return Buffer.alloc(0);
  if (Buffer.isBuffer(data)) return data;
  return Buffer.from(new Uint8Array(data));
}

function getVia(url: URL, headers: Record<string, string>, via: Route, prefixBytes?: number) {
  const agent = via === 'proxy' ? proxyAgent() : via === 'tor' ? torAgent() : undefined;
  const timeout = via === 'tor' ? Math.max(config.SCRAPING_TIMEOUT_MS, TOR_TIMEOUT_MS) : config.SCRAPING_TIMEOUT_MS;
  const base = {
    headers,
    timeout,
    maxRedirects: 0,
    maxContentLength: MAX_BYTES,
    validateStatus: () => true,
    ...(agent && { httpAgent: agent, httpsAgent: agent, proxy: false as const }),
  };
  if (!prefixBytes) {
    return axios.get<ArrayBuffer>(url.toString(), { ...base, responseType: 'arraybuffer' as const });
  }
  // La copertina sta nel <head>: non serve il resto della pagina
  return axios.get(url.toString(), { ...base, responseType: 'stream' as const }).then(async (res) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const stream = res.data as NodeJS.ReadableStream & { destroy: () => void };
    await new Promise<void>((resolve, reject) => {
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      const fail = (err: Error) => { if (!done) { done = true; reject(err); } };
      stream.on('data', (chunk: Buffer | string) => {
        if (done || size >= prefixBytes) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        const room = prefixBytes - size;
        const slice = buf.length > room ? buf.subarray(0, room) : buf;
        chunks.push(slice);
        size += slice.length;
        if (size >= prefixBytes) {
          stream.destroy();
          finish();
        }
      });
      stream.on('end', finish);
      stream.on('error', (err: Error) => { if (size > 0) finish(); else fail(err); });
    });
    return { status: res.status, headers: res.headers, data: Buffer.concat(chunks) };
  });
}

/**
 * GET di un singolo hop: diretta, poi proxy residenziale, poi Tor quando il sito
 * blocca il VPS; un dominio passato da un'uscita di riserva riparte da quella.
 * Proxy e Tor solo su https (o senza cookie): in chiaro leggerebbero la sessione.
 */
async function getWithFallback(url: URL, headers: Record<string, string>, withCookie: boolean, prefixBytes?: number) {
  // .onion: solo Tor, cifrato da un capo all'altro anche in http (nessuna uscita in chiaro)
  if (isOnion(url.hostname)) return getVia(url, headers, 'tor', prefixBytes);
  const relayOk = url.protocol === 'https:' || !withCookie;
  const routes: Route[] = ['direct'];
  if (relayOk && proxyAvailable()) routes.push('proxy');
  if (relayOk) routes.push('tor');
  // Prima l'uscita che ha funzionato di recente per questo dominio
  const preferred: Route = routes.includes('proxy') && rememberedProxy(url.hostname)
    ? 'proxy'
    : relayOk && rememberedTor(url.hostname) ? 'tor' : 'direct';
  const order = [preferred, ...routes.filter((r) => r !== preferred)];

  const get = (via: Route) => getVia(url, headers, via, prefixBytes);

  // Prima risposta "bloccata" ricevuta: se nessuna uscita passa, è quella che si restituisce
  // (la pagina di verifica della diretta serve a decidere se aprire il browser)
  let first: Awaited<ReturnType<typeof get>> | undefined;
  let firstErr: unknown;
  let reason: string | undefined;
  for (const via of order) {
    if (via === 'proxy' && !proxyAvailable()) continue;
    let res;
    try {
      res = await get(via);
    } catch (err) {
      if (via === 'proxy' && isProxyFailure(err)) markProxyDown((err as Error).message);
      // Errori non legati al blocco (es. DNS del sito) dalla diretta: inutile insistere
      else if (via === 'direct' && !isBlockedError(err)) throw err;
      firstErr ??= err;
      reason ??= (err as { code?: string }).code ?? 'errore di rete';
      continue;
    }
    if (via === 'proxy' && isProxyFailure(res.status)) {
      markProxyDown(`HTTP ${res.status}`);
      reason ??= 'proxy HTTP 407';
      continue;
    }
    // 503: anche la verifica di Cloudflare risponde così
    const blocked = isBlockedStatus(res.status) || res.status === 503;
    if (via === 'direct' ? !blocked : res.status < 400) {
      if (via !== preferred) {
        console.log(`[watch] ${url.hostname}: ${ROUTE_NAMES[preferred]} non passa (${reason}), uso ${ROUTE_NAMES[via]}`);
        if (via === 'proxy') rememberProxy(url.hostname);
        if (via === 'tor') rememberTor(url.hostname);
        if (via !== 'direct') needsBrowser.delete(url.hostname);
      }
      return res;
    }
    reason ??= `HTTP ${res.status}`;
    // Anche se la diretta non è stata provata per prima (un 502 del proxy non deve nascondere la verifica)
    if (via === 'direct' || !first) first = res;
  }
  if (first) return first;
  throw firstErr;
}

/**
 * GET con redirect seguiti a mano, controllando ogni hop.
 * Se il dominio di un hop ha un accesso salvato, invia il suo cookie (e User-Agent);
 * i cookie ricevuti durante la catena di redirect valgono per gli hop successivi.
 * Se il sito risponde con una verifica anti-bot, la pagina viene aperta nel
 * browser di riserva (browser.ts), quando è configurato.
 */
export async function fetchPage(rawUrl: string, auths: SiteAuth[] = []): Promise<FetchedPage> {
  const jars = new Map<string, Map<string, string>>();
  let current = rawUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const url = await assertPublicUrl(current, { allowOnion: true });
    // Il browser automatico non passa da Tor: per i .onion solo il download diretto via Tor
    const onion = isOnion(url.hostname);
    // Dominio passato bene dal proxy residenziale: prima di nuovo col proxy, il browser
    // automatico viene riconosciuto dagli anti-bot (DDoS-Guard) anche da IP residenziale
    if (!onion && rememberedBrowser(url.hostname) && !(proxyAvailable() && rememberedProxy(url.hostname))) {
      const { browserAvailable, fetchWithBrowser } = await import('./browser');
      if (browserAvailable()) return fetchWithBrowser(url.toString(), auths);
    }
    const auth = authFor(url.hostname, auths);
    let jar: Map<string, string> | undefined;
    if (auth) {
      jar = jars.get(auth.id) ?? parseCookieHeader(auth.cookie);
      jars.set(auth.id, jar);
    }
    const headers: Record<string, string> = { ...SCRAPING_HEADERS };
    if (FEED_PATH.test(url.pathname + url.search)) headers.Accept = FEED_ACCEPT;
    if (auth && jar) {
      headers.Cookie = [...jar].map(([n, v]) => `${n}=${v}`).join('; ');
      if (auth.userAgent) headers['User-Agent'] = auth.userAgent;
    }
    const res = await getWithFallback(url, headers, !!auth);
    const setCookie = res.headers['set-cookie'];
    if (jar && Array.isArray(setCookie)) {
      for (const c of setCookie) {
        const first = c.split(';')[0];
        const i = first.indexOf('=');
        if (i > 0) jar.set(first.slice(0, i).trim(), first.slice(i + 1).trim());
      }
    }
    if (res.status >= 300 && res.status < 400 && res.headers.location) {
      current = new URL(res.headers.location, url).toString();
      continue;
    }
    const html = decodeBody(bodyBuffer(res.data as ArrayBuffer | Buffer | undefined), String(res.headers['content-type'] ?? ''));
    if (res.status >= 400 && !onion) {
      const { browserAvailable, fetchWithBrowser, isChallenge } = await import('./browser');
      if (browserAvailable() && isChallenge(res.status, res.headers as Record<string, unknown>, html)) {
        needsBrowser.set(url.hostname, Date.now() + BROWSER_MEMORY_MS);
        return fetchWithBrowser(url.toString(), auths);
      }
    }
    return { url: url.toString(), status: res.status, html, authId: auth?.id };
  }
  throw new Error(`Troppi redirect (>${MAX_REDIRECTS})`);
}

/**
 * Come fetchPage, ma si ferma ai primi 96 KB: abbastanza per l'og:image e molto meno
 * da scaricare. truncated = il body continuava. I siti già passati dal browser restano
 * sulla pagina intera, perché il prefisso non supera la verifica anti-bot.
 */
export async function fetchCover(rawUrl: string, auths: SiteAuth[] = []): Promise<FetchedPage & { truncated: boolean }> {
  if (!isOnion(new URL(rawUrl).hostname) && rememberedBrowser(new URL(rawUrl).hostname)) {
    const page = await fetchPage(rawUrl, auths);
    return { ...page, truncated: false };
  }
  const jars = new Map<string, Map<string, string>>();
  let current = rawUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const url = await assertPublicUrl(current, { allowOnion: true });
    const auth = authFor(url.hostname, auths);
    let jar: Map<string, string> | undefined;
    if (auth) {
      jar = jars.get(auth.id) ?? parseCookieHeader(auth.cookie);
      jars.set(auth.id, jar);
    }
    const headers: Record<string, string> = { ...SCRAPING_HEADERS };
    if (auth && jar) {
      headers.Cookie = [...jar].map(([n, v]) => `${n}=${v}`).join('; ');
      if (auth.userAgent) headers['User-Agent'] = auth.userAgent;
    }
    const res = await getWithFallback(url, headers, !!auth, COVER_BYTES);
    const setCookie = res.headers['set-cookie'];
    if (jar && Array.isArray(setCookie)) {
      for (const c of setCookie) {
        const first = c.split(';')[0];
        const i = first.indexOf('=');
        if (i > 0) jar.set(first.slice(0, i).trim(), first.slice(i + 1).trim());
      }
    }
    if (res.status >= 300 && res.status < 400 && res.headers.location) {
      current = new URL(res.headers.location, url).toString();
      continue;
    }
    const body = bodyBuffer(res.data as ArrayBuffer | Buffer | undefined);
    const html = decodeBody(body, String(res.headers['content-type'] ?? ''));
    return { url: url.toString(), status: res.status, html, authId: auth?.id, truncated: body.length >= COVER_BYTES };
  }
  throw new Error(`Troppi redirect (>${MAX_REDIRECTS})`);
}
