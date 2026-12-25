import { config } from '../../config';
import { redis } from '../../lib/redis';

/**
 * Ricerca a pagamento (QuanticData SERP API) per ciò che SearXNG da questo server non raggiunge:
 * DuckDuckGo/Google bloccano l'IP del VPS, l'API no. Ogni chiamata riuscita costa una frazione di
 * centesimo e viene scalata prima dalla quota gratuita mensile dell'account; qui un tetto mensile
 * di chiamate evita comunque di andare oltre. Senza chiave, o a tetto raggiunto, restituisce null
 * e chi chiama ripiega su SearXNG.
 */

const ENDPOINT = 'https://api.quanticdata.io/v1/scraper/serp';
const TIMEOUT_MS = 20_000;

export interface SerpResult { url: string; title: string; content: string; publishedDate: string | null }

const monthKey = (): string => `watch:serp:calls:${new Date().toISOString().slice(0, 7)}`;
const PAUSE_KEY = 'watch:serp:paused';

export interface SerpUsage {
  enabled: boolean;
  used: number;
  limit: number;
  /** Perché l'API non viene usata ora: quota del mese finita (tetto locale o credito del fornitore) o chiave rifiutata. */
  blocked: 'quota' | 'key' | null;
}

/** Chiamate fatte nel mese, tetto configurato e se l'API è al momento ferma (per avvisare l'utente). */
export async function serpUsage(): Promise<SerpUsage> {
  const enabled = !!config.QUANTICDATA_API_KEY;
  const [usedRaw, pause] = await Promise.all([redis.get(monthKey()).catch(() => null), redis.get(PAUSE_KEY).catch(() => null)]);
  const used = Number(usedRaw) || 0;
  const limit = config.QUANTICDATA_MONTHLY_CALLS;
  const blocked = !enabled ? null : pause === '401' || pause === '403' ? 'key' : pause === '402' || used >= limit ? 'quota' : null;
  return { enabled, used, limit, blocked };
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
// Le chiamate vanno una alla volta: partendo insieme il fornitore ne rifiuta la maggior parte (429)
let queue: Promise<unknown> = Promise.resolve();

/** Risultati organici per la domanda; null se il servizio non è utilizzabile (si ripiega altrove). */
export function serpSearch(query: string, opts: { engine?: 'duckduckgo' | 'google' | 'bing'; num?: number } = {}): Promise<SerpResult[] | null> {
  if (!config.QUANTICDATA_API_KEY) return Promise.resolve(null);
  const run = queue.then(() => serpCall(query, opts));
  queue = run.then(() => sleep(250), () => undefined);
  return run;
}

async function serpCall(query: string, opts: { engine?: 'duckduckgo' | 'google' | 'bing'; num?: number }, attempt = 0): Promise<SerpResult[] | null> {
  if (await redis.get(PAUSE_KEY).catch(() => null)) return null;
  const key = monthKey();
  const used = await redis.incr(key).catch(() => 0);
  if (used === 1) await redis.expire(key, 40 * 86400).catch(() => undefined);
  if (used > config.QUANTICDATA_MONTHLY_CALLS) {
    await redis.decr(key).catch(() => undefined);
    return null;
  }
  try {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.QUANTICDATA_API_KEY}` },
      body: JSON.stringify({ query, engine: opts.engine ?? 'duckduckgo', num: opts.num ?? 10, safe: 'off' }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      // Le chiamate fallite non sono fatturate: non contano nel tetto
      await redis.decr(key).catch(() => undefined);
      // 402 = quota gratuita e saldo finiti; 401/403 = chiave non valida: inutile riprovare subito
      if (res.status === 402 || res.status === 401 || res.status === 403) await redis.set(PAUSE_KEY, String(res.status), 'EX', 6 * 3600).catch(() => undefined);
      // Troppo ravvicinate: una pausa e un solo nuovo tentativo
      else if (res.status === 429 && attempt === 0) { await sleep(2500); return serpCall(query, opts, 1); }
      console.error(`[search] SERP API ${res.status}`);
      return null;
    }
    const body = (await res.json()) as { payload?: { organic?: { title?: string; link?: string; description?: string; date?: string | null }[] } };
    return (body.payload?.organic ?? [])
      .filter((o) => typeof o.link === 'string' && typeof o.title === 'string')
      .map((o) => ({ url: o.link as string, title: o.title as string, content: o.description ?? '', publishedDate: o.date ?? null }));
  } catch (err) {
    await redis.decr(key).catch(() => undefined);
    console.error(`[search] SERP API non disponibile: ${(err as Error).message}`);
    return null;
  }
}
