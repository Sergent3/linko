/**
 * Recupero delle pagine perse di una discussione. Si legge solo l'ultima pagina:
 * se tra due controlli i nuovi post l'hanno riempita (es. estensione ferma col PC
 * spento), nessuno di quelli visti è già noto e mancano quelli delle pagine prima.
 * Il server le scarica subito; quando la pagina la porta l'estensione, la precedente
 * si chiede a lei al giro successivo, tramite questa richiesta in Redis.
 *
 * Redis hash CATCHUP_KEY: campo = id fonte, valore = { url, left, until }.
 * Lo legge anche il backend (modules/extension) per scegliere la pagina da aprire.
 */
import { redis } from '../lib/redis';

export const CATCHUP_KEY = 'linko-catchup';
/** Pagine al massimo da recuperare per controllo (server) o per catena (estensione). */
export const MAX_CATCHUP_PAGES = 5;
const CATCHUP_TTL_MS = 6 * 3_600_000;

export interface CatchUp { url: string; left: number; until: number }

export async function requestCatchUp(sourceId: string, url: string, left: number): Promise<void> {
  const value: CatchUp = { url, left, until: Date.now() + CATCHUP_TTL_MS };
  await redis.hset(CATCHUP_KEY, sourceId, JSON.stringify(value));
}

/** Richiesta in corso per la fonte (e la cancella): la pagina arrivata è quella chiesta. */
export async function takeCatchUp(sourceId: string): Promise<CatchUp | null> {
  const raw = await redis.hget(CATCHUP_KEY, sourceId);
  if (!raw) return null;
  await redis.hdel(CATCHUP_KEY, sourceId);
  try {
    const c = JSON.parse(raw) as CatchUp;
    return c.until > Date.now() ? c : null;
  } catch {
    return null;
  }
}
