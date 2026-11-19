/**
 * Uscite di riserva per i siti che bloccano l'IP del VPS (403/429/451,
 * verifica anti-bot, connessione chiusa), in ordine:
 *  1. proxy residenziale (RESIDENTIAL_PROXY_URL, es. ProxyEmpire): a consumo,
 *     quindi la richiesta diretta resta sempre la prima scelta;
 *  2. Tor (TOR_SOCKS_HOST): gratuito ma lento e spesso bloccato, ultima spiaggia.
 *
 * Se il proxy rifiuta le credenziali (HTTP 407: piano scaduto, traffico finito,
 * password cambiata) o non risponde, viene messo da parte per PROXY_DOWN_MS e
 * le richieste ripartono in diretta o via Tor invece di fallire tutte con 407.
 */
import { HttpsProxyAgent } from 'https-proxy-agent';
import { SocksProxyAgent } from 'socks-proxy-agent';
import axios from 'axios';
import { config } from '../config';

const PROXY_MEMORY_MS = 6 * 3_600_000;
const PROXY_DOWN_MS = 15 * 60_000;
const PROXY_PROBE_OK_MS = 10 * 60_000;
const PROBE_URL = 'https://www.gstatic.com/generate_204';
const BLOCKED_STATUSES = new Set([403, 429, 451]);
const NETWORK_ERRORS = new Set(['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'ECONNABORTED', 'EPROTO', 'ERR_SOCKET_CONNECTION_TIMEOUT']);

let agent: HttpsProxyAgent<string> | undefined;
let tor: SocksProxyAgent | undefined;
// Domini che di recente hanno bloccato l'IP del VPS: si va subito col proxy (o con Tor)
const needsProxy = new Map<string, number>();
const needsTor = new Map<string, number>();
// Proxy fuori uso fino a questo istante; ultima verifica andata bene
let proxyDownUntil = 0;
let proxyOkAt = 0;
let probing: Promise<boolean> | null = null;

export function proxyAvailable(): boolean {
  return !!config.RESIDENTIAL_PROXY_URL && proxyDownUntil < Date.now();
}

export function proxyAgent(): HttpsProxyAgent<string> {
  if (!config.RESIDENTIAL_PROXY_URL) throw new Error('Proxy residenziale non configurato (RESIDENTIAL_PROXY_URL)');
  agent ??= new HttpsProxyAgent(config.RESIDENTIAL_PROXY_URL);
  return agent;
}

/** Il proxy ha rifiutato o non ha servito la richiesta (non è il sito a rispondere). */
export function isProxyFailure(statusOrErr: number | unknown): boolean {
  if (typeof statusOrErr === 'number') return statusOrErr === 407;
  const e = statusOrErr as { code?: string; hostname?: string; port?: number; response?: { status?: number } } | null;
  if (e?.response?.status === 407) return true;
  if (!config.RESIDENTIAL_PROXY_URL || !e?.code) return false;
  const u = new URL(config.RESIDENTIAL_PROXY_URL);
  // Errori sul socket verso il proxy stesso (DNS del proxy, porta chiusa)
  return e.hostname === u.hostname || (e.code === 'ECONNREFUSED' && String(e.port) === (u.port || '80'));
}

export function markProxyDown(reason: string): void {
  if (proxyDownUntil < Date.now()) {
    console.warn(`[proxy] proxy residenziale non disponibile (${reason}): uso diretta/Tor per ${PROXY_DOWN_MS / 60_000} min`);
  }
  proxyDownUntil = Date.now() + PROXY_DOWN_MS;
  proxyOkAt = 0;
}

/**
 * Verifica (con cache) che il proxy accetti le credenziali. Serve al browser:
 * con un 407 Chromium non dà errore ma resta appeso fino al timeout.
 */
export async function proxyUsable(): Promise<boolean> {
  if (!proxyAvailable()) return false;
  if (Date.now() - proxyOkAt < PROXY_PROBE_OK_MS) return true;
  probing ??= axios
    .get(PROBE_URL, { httpAgent: proxyAgent(), httpsAgent: proxyAgent(), proxy: false, timeout: 15_000, validateStatus: () => true })
    .then((r) => {
      if (isProxyFailure(r.status)) { markProxyDown(`HTTP ${r.status}`); return false; }
      proxyOkAt = Date.now();
      return true;
    })
    .catch((err) => { markProxyDown((err as Error).message); return false; })
    .finally(() => { probing = null; });
  return probing;
}

export function torAgent(): SocksProxyAgent {
  // socks5h: anche il DNS passa da Tor
  tor ??= new SocksProxyAgent(`socks5h://${config.TOR_SOCKS_HOST}:${config.TOR_SOCKS_PORT}`);
  return tor;
}

/** Opzioni proxy per un contesto Playwright. */
export function browserProxy(): { server: string; username?: string; password?: string } {
  const u = new URL(config.RESIDENTIAL_PROXY_URL!);
  return {
    server: `${u.protocol}//${u.host}`,
    username: decodeURIComponent(u.username) || undefined,
    password: decodeURIComponent(u.password) || undefined,
  };
}

/** Risposta che indica un blocco dell'IP (vale la pena riprovare da un altro IP). */
export function isBlockedStatus(status: number): boolean {
  return BLOCKED_STATUSES.has(status);
}

/** Errore di rete tipico di un IP bloccato o filtrato. */
export function isBlockedError(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code;
  return !!code && NETWORK_ERRORS.has(code);
}

function remembered(map: Map<string, number>, host: string): boolean {
  const until = map.get(host);
  if (!until) return false;
  if (until < Date.now()) { map.delete(host); return false; }
  return true;
}

export function rememberProxy(host: string): void {
  needsProxy.set(host, Date.now() + PROXY_MEMORY_MS);
  needsTor.delete(host);
}

export function rememberedProxy(host: string): boolean {
  return remembered(needsProxy, host);
}

export function rememberTor(host: string): void {
  needsTor.set(host, Date.now() + PROXY_MEMORY_MS);
}

export function rememberedTor(host: string): boolean {
  return remembered(needsTor, host);
}
