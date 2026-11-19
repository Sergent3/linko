// Copertine dei siti .onion: il browser non raggiunge Tor, quindi l'immagine passa dal backend.
// L'indirizzo è firmato: si scaricano solo le copertine che il backend stesso ha messo negli
// elementi, non un .onion qualsiasi (niente proxy Tor aperto, la rotta non richiede login
// perché <img> non manda il token).
import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { SocksProxyAgent } from 'socks-proxy-agent';
import { config } from '../config';

export const ONION_IMAGE_PATH = '/api/v1/onion-image';
const MAX_BYTES = 3 * 1024 * 1024;
const TIMEOUT_MS = 45_000;
// Niente SVG: può contenere script
const ALLOWED = /^image\/(jpeg|png|gif|webp|avif)$/;
const CACHE_MAX_BYTES = 40 * 1024 * 1024;
const MAX_PARALLEL = 4;

function isOnionUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return /^https?:$/.test(u.protocol) && u.hostname.endsWith('.onion');
  } catch { return false; }
}

function sign(url: string): string {
  return crypto.createHmac('sha256', config.JWT_SECRET).update(`onion-image:${url}`).digest('base64url').slice(0, 32);
}

export function validSignature(url: string, sig: string): boolean {
  const want = Buffer.from(sign(url));
  const got = Buffer.from(sig);
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

/** Copertina pronta per il browser: quelle .onion diventano un indirizzo firmato del backend. */
export function publicImage<T extends string | null | undefined>(url: T): T | string {
  if (!url || !isOnionUrl(url)) return url;
  return `${ONION_IMAGE_PATH}?u=${encodeURIComponent(url)}&s=${sign(url)}`;
}

export interface FetchedImage { type: string; body: Buffer }

export class OnionImageError extends Error {}

// Piccola cache in memoria (le copertine della Rivista si rivedono spesso) e download in corso condivisi
const cache = new Map<string, FetchedImage>();
let cacheBytes = 0;
const inflight = new Map<string, Promise<FetchedImage>>();
let running = 0;
const waiting: Array<() => void> = [];

// Tor è lento: al massimo MAX_PARALLEL download insieme, gli altri aspettano il turno
async function slot(): Promise<void> {
  if (running < MAX_PARALLEL) { running++; return; }
  await new Promise<void>((r) => waiting.push(r));
}
function release() {
  const next = waiting.shift();
  if (next) next(); else running--;
}

function remember(url: string, img: FetchedImage) {
  if (img.body.length > CACHE_MAX_BYTES / 4) return;
  cache.set(url, img);
  cacheBytes += img.body.length;
  for (const [k, v] of cache) {
    if (cacheBytes <= CACHE_MAX_BYTES) break;
    cache.delete(k);
    cacheBytes -= v.body.length;
  }
}

let agent: SocksProxyAgent | undefined;
function torAgent(): SocksProxyAgent {
  // socks5h: il nome .onion lo risolve Tor
  agent ??= new SocksProxyAgent(`socks5h://${config.TOR_SOCKS_HOST}:${config.TOR_SOCKS_PORT}`, { timeout: TIMEOUT_MS });
  return agent;
}

function download(url: string, hops = 3): Promise<FetchedImage> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const mod = u.protocol === 'https:' ? https : http;
    // I certificati dei .onion sono spesso autofirmati: l'indirizzo stesso autentica il sito
    const req = mod.get(u, { agent: torAgent(), timeout: TIMEOUT_MS, rejectUnauthorized: false, headers: { accept: 'image/*' } }, (res) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        const next = new URL(res.headers.location, u).href;
        // I redirect restano dentro Tor e sui .onion
        if (!hops || !isOnionUrl(next)) return reject(new OnionImageError('redirect non ammesso'));
        return resolve(download(next, hops - 1));
      }
      const type = String(res.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
      if (status !== 200 || !ALLOWED.test(type)) {
        res.resume();
        return reject(new OnionImageError(`risposta non valida (${status} ${type})`));
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (c: Buffer) => {
        size += c.length;
        if (size > MAX_BYTES) { req.destroy(new OnionImageError('immagine troppo grande')); return; }
        chunks.push(c);
      });
      res.on('end', () => resolve({ type, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new OnionImageError('tempo scaduto')));
    req.on('error', reject);
  });
}

/** Scarica (o prende dalla cache) una copertina .onion già verificata dalla firma. */
export async function fetchOnionImage(url: string): Promise<FetchedImage> {
  if (!isOnionUrl(url)) throw new OnionImageError('non è un indirizzo .onion');
  const hit = cache.get(url);
  if (hit) return hit;
  const pending = inflight.get(url);
  if (pending) return pending;
  if (waiting.length > 50) throw new OnionImageError('troppe richieste');
  const p = slot()
    .then(() => download(url).finally(release))
    .then((img) => { remember(url, img); return img; })
    .finally(() => inflight.delete(url));
  inflight.set(url, p);
  return p;
}

const decodeAttr = (v: string) => v.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const encodeAttr = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

/** Nell'HTML già ripulito: le immagini .onion passano dall'indirizzo firmato, i srcset .onion si tolgono. */
export function rewriteOnionImages(html: string): string {
  if (!html.includes('.onion')) return html;
  return html.replace(/<img\b[^>]*>/gi, (tag) => tag
    .replace(/\ssrcset="[^"]*\.onion[^"]*"/gi, '')
    .replace(/(\ssrc=")([^"]*)(")/i, (_m, a: string, v: string, b: string) => a + encodeAttr(String(publicImage(decodeAttr(v)))) + b));
}
