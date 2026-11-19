/**
 * Limite di controlli in parallelo per dominio.
 *
 * Un sito lento (verifica anti-bot, proxy, browser) tiene occupato un posto del worker per
 * minuti: senza limite le sue fonti riempiono tutti i posti e fermano ogni altro job.
 * I posti stanno su Redis, così valgono anche con più repliche del worker; hanno una
 * scadenza perché il posto di un worker terminato di colpo si liberi da solo.
 */

import { redis } from '../lib/redis';
import { config } from '../config';

const SLOT_TTL_MS = 5 * 60_000;

const keyOf = (host: string) => `linko:watch:domain:${host}`;

// Toglie i posti scaduti e ne prende uno se c'è spazio: tutto in un passo, i job girano in parallelo
const ACQUIRE = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[1])
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[2]) then return 0 end
redis.call('ZADD', KEYS[1], ARGV[3], ARGV[4])
redis.call('PEXPIRE', KEYS[1], ARGV[5])
return 1
`;

export async function acquireDomainSlot(host: string, holder: string): Promise<boolean> {
  const now = Date.now();
  const taken = await redis.eval(
    ACQUIRE, 1, keyOf(host), now, config.WATCH_DOMAIN_CONCURRENCY, now + SLOT_TTL_MS, holder, SLOT_TTL_MS,
  );
  return taken === 1;
}

export async function releaseDomainSlot(host: string, holder: string): Promise<void> {
  await redis.zrem(keyOf(host), holder);
}
