/**
 * Passaggio temporaneo al browser dell'utente: una fonte del server bloccata da
 * una verifica anti-bot che il server non risolve (es. DDoS-Guard con il proxy
 * residenziale fuori uso) viene controllata dall'estensione, se ce n'è una
 * collegata. Dopo HANDOFF_MS torna al server, che riprova da solo.
 *
 * Redis sorted set HANDOFF_KEY: membro = id fonte, punteggio = scadenza (ms).
 * Lo legge anche il backend (modules/extension) per consegnare le fonti.
 */
import { prisma } from '../lib/prisma';
import { redis } from '../lib/redis';

export const HANDOFF_KEY = 'linko-handoff';
const HANDOFF_MS = 6 * 3_600_000;
// Stessa soglia del backend: un collegamento che ha chiesto le fonti negli ultimi minuti è "attivo"
const ALIVE_MS = 5 * 60_000;

/**
 * Passa la fonte all'estensione se l'utente ne ha una fuori dal VPS (l'agente del
 * viewer esce dallo stesso IP del server: inutile). 'online' se ha chiesto le fonti
 * negli ultimi minuti, 'offline' se il browser è chiuso: la fonte la aspetta e
 * viene controllata appena torna. null se l'utente non ha mai collegato un'estensione.
 */
export async function handOff(source: { id: string; userId: string }): Promise<'online' | 'offline' | null> {
  const agent = await prisma.extensionToken.findFirst({
    where: { userId: source.userId, lastSeenAt: { not: null }, NOT: { version: { startsWith: 'viewer-' } } },
    orderBy: { lastSeenAt: 'desc' },
    select: { lastSeenAt: true },
  });
  if (!agent) return null;
  await redis.zadd(HANDOFF_KEY, Date.now() + HANDOFF_MS, source.id);
  return Date.now() - agent.lastSeenAt!.getTime() < ALIVE_MS ? 'online' : 'offline';
}

/** Fonti del server oggi controllate dall'estensione. */
export async function handedOff(): Promise<string[]> {
  await redis.zremrangebyscore(HANDOFF_KEY, '-inf', Date.now());
  return redis.zrange(HANDOFF_KEY, 0, -1);
}
