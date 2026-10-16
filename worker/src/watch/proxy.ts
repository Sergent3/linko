/**
 * Proxy residenziale di riserva (RESIDENTIAL_PROXY_URL, es. ProxyEmpire):
 * usato solo quando il sito blocca l'IP del VPS (403/429/451, verifica
 * anti-bot, connessione chiusa). Il traffico è a consumo, quindi la richiesta
 * diretta resta sempre la prima scelta.
 */
import { HttpsProxyAgent } from 'https-proxy-agent';
import { config } from '../config';

const PROXY_MEMORY_MS = 6 * 3_600_000;
const BLOCKED_STATUSES = new Set([403, 429, 451]);
const NETWORK_ERRORS = new Set(['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'ECONNABORTED', 'EPROTO', 'ERR_SOCKET_CONNECTION_TIMEOUT']);

let agent: HttpsProxyAgent<string> | undefined;
// Domini che di recente hanno bloccato l'IP del VPS: si va subito col proxy
const needsProxy = new Map<string, number>();

export function proxyAvailable(): boolean {
  return !!config.RESIDENTIAL_PROXY_URL;
}

export function proxyAgent(): HttpsProxyAgent<string> {
  if (!config.RESIDENTIAL_PROXY_URL) throw new Error('Proxy residenziale non configurato (RESIDENTIAL_PROXY_URL)');
  agent ??= new HttpsProxyAgent(config.RESIDENTIAL_PROXY_URL);
  return agent;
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

export function rememberProxy(host: string): void {
  needsProxy.set(host, Date.now() + PROXY_MEMORY_MS);
}

export function rememberedProxy(host: string): boolean {
  const until = needsProxy.get(host);
  if (!until) return false;
  if (until < Date.now()) { needsProxy.delete(host); return false; }
  return true;
}
