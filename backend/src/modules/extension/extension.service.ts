/**
 * Estensione del browser: controlla dal computer dell'utente le fonti che il
 * server non può scaricare (verifiche anti-bot come Cloudflare Turnstile).
 *
 *   1. l'utente collega l'estensione da Linko: riceve un token (qui solo l'hash)
 *   2. ogni minuto l'estensione chiede le fonti scadute (jobs) e le "prenota"
 *   3. apre le pagine nel browser e manda l'HTML (results)
 *   4. il worker le elabora come i controlli normali (job check con page)
 */
import { createHash, randomBytes } from 'crypto';
import { prisma } from '../../lib/prisma';
import { ADULT_CATEGORY, watchAdultQueue, watchQueue } from '../../lib/queue';
import { redis } from '../../lib/redis';
import { AppError } from '../../middleware/error.middleware';
import type { AgentResultDto } from './extension.schema';

const TOKEN_PREFIX = 'lkx_';
// Fonti consegnate a ogni richiesta: l'estensione le apre una alla volta
const JOBS_PER_POLL = 5;
// Ogni quanto l'estensione torna a chiedere (secondi)
export const POLL_SECONDS = 60;
// Un collegamento che ha chiesto le fonti negli ultimi minuti è "attivo"
const ALIVE_MS = 5 * 60_000;
// Fonti candidate lette a ogni richiesta, prima di escludere quelle fallite in questo browser
const CANDIDATES = 50;

/**
 * Più browser collegati (estensione nel PC, agente del viewer sul VPS): se uno trova
 * la verifica anti-bot o un errore, la fonte passa subito agli altri, e per un intervallo
 * non gli viene ridata. Fonte -> collegamento -> fino a quando è escluso.
 * In memoria: dopo un riavvio del backend si riprova al massimo una volta in più.
 */
const failedOn = new Map<string, Map<string, number>>();

function isExcluded(sourceId: string, tokenId: string, now: number): boolean {
  const until = failedOn.get(sourceId)?.get(tokenId);
  return until !== undefined && until > now;
}

// Fonti del server passate temporaneamente al browser: verifica anti-bot che il
// server non supera (scritte dal worker, vedi worker/src/watch/handoff.ts)
const HANDOFF_KEY = 'linko-handoff';

// Pagine perse di una discussione da recuperare (scritte dal worker, vedi worker/src/watch/catchup.ts)
const CATCHUP_KEY = 'linko-catchup';

/** Pagina da aprire per ogni fonte con un recupero in corso, al posto dell'ultima. */
async function catchUpUrls(ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const raw = await redis.hmget(CATCHUP_KEY, ...ids);
  const out = new Map<string, string>();
  raw.forEach((v, i) => {
    if (!v) return;
    try {
      const c = JSON.parse(v) as { url: string; until: number };
      if (c.until > Date.now()) out.set(ids[i], c.url);
    } catch { /* valore non valido: si apre l'ultima pagina */ }
  });
  return out;
}

export async function handedOff(): Promise<string[]> {
  await redis.zremrangebyscore(HANDOFF_KEY, '-inf', Date.now());
  return redis.zrange(HANDOFF_KEY, 0, -1);
}

/**
 * Fonti che il browser deve controllare: quelle dell'estensione e quelle passate dal server.
 * Queste ultime non vanno all'agente del viewer: esce dall'IP del VPS, bloccato come il server.
 */
async function browserSources(tokenId?: string) {
  if (tokenId) {
    const token = await prisma.extensionToken.findUnique({ where: { id: tokenId }, select: { version: true } });
    if (token?.version?.startsWith('viewer-')) return { fetcher: 'EXTENSION' as const };
  }
  const ids = await handedOff();
  return { OR: [{ fetcher: 'EXTENSION' as const }, ...(ids.length > 0 ? [{ id: { in: ids } }] : [])] };
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

// Stessa regola di worker/src/watch/thread.ts: per un thread si scarica l'ultima pagina
const THREAD_RE = /^(https?:\/\/[^?#]+?\/threads\/(?:[^/?#]*\.)?\d+)(?:[/?#]|$)/i;

/** Pagina che l'estensione deve aprire per controllare la fonte. */
export function targetUrl(source: { mode: string; url: string; feedUrl: string | null }): string {
  if (source.mode === 'FEED' && source.feedUrl) return source.feedUrl;
  if (source.mode === 'THREAD') {
    const base = source.url.match(THREAD_RE)?.[1];
    if (base) return `${base}/latest`;
  }
  return source.url;
}

/** Host (senza www) delle pagine da aprire: l'estensione chiede il permesso per questi siti. */
function originOf(url: string): string | null {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.hostname}`;
  } catch {
    return null;
  }
}

/** Dimentica i fallimenti delle fonti (sincronizzazione manuale): tutti i browser riprovano. */
export function forgetFailures(sourceIds: string[]) {
  for (const id of sourceIds) failedOn.delete(id);
}

// ── Collegamento ─────────────────────────────────────────────────────────────

export async function createToken(userId: string) {
  const token = `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
  const row = await prisma.extensionToken.create({ data: { userId, tokenHash: hashToken(token) } });
  return { id: row.id, token };
}

export async function status(userId: string) {
  const [tokens, sources] = await Promise.all([
    prisma.extensionToken.findMany({
      where: { userId },
      select: { id: true, browser: true, version: true, createdAt: true, lastSeenAt: true },
      orderBy: { createdAt: 'desc' },
    }),
    prisma.watchSource.findMany({
      where: { userId, fetcher: 'EXTENSION' },
      select: { id: true, name: true, url: true, isActive: true, status: true, lastError: true, lastCheckedAt: true },
      orderBy: { name: 'asc' },
    }),
  ]);
  return { tokens, sources, pollSeconds: POLL_SECONDS };
}

export async function revokeToken(id: string, userId: string) {
  const { count } = await prisma.extensionToken.deleteMany({ where: { id, userId } });
  if (count === 0) throw new AppError(404, 'Collegamento non trovato');
}

/** Utente del token dell'estensione, aggiornando l'ultimo contatto. */
export async function authenticate(token: string, info: { version?: string; browser?: string }) {
  if (!token.startsWith(TOKEN_PREFIX)) return null;
  const row = await prisma.extensionToken.findUnique({ where: { tokenHash: hashToken(token) } });
  if (!row) return null;
  await prisma.extensionToken.update({
    where: { id: row.id },
    data: {
      lastSeenAt: new Date(),
      ...(info.version && { version: info.version.slice(0, 20) }),
      ...(info.browser && { browser: info.browser.slice(0, 80) }),
    },
  });
  return { userId: row.userId, tokenId: row.id };
}

// ── Lavoro dell'estensione ───────────────────────────────────────────────────

/**
 * Fonti da controllare adesso. Vengono prenotate spostando nextCheckAt avanti di
 * un intervallo: se il browser si chiude a metà, tornano disponibili da sole.
 */
export async function jobs(userId: string, tokenId: string) {
  const now = new Date();
  const mine = await browserSources(tokenId);
  const candidates = await prisma.watchSource.findMany({
    where: { userId, ...mine, isActive: true, nextCheckAt: { lte: now } },
    select: { id: true, name: true, mode: true, url: true, feedUrl: true, currentIntervalMinutes: true },
    orderBy: { nextCheckAt: 'asc' },
    take: CANDIDATES,
  });
  const due = candidates.filter((s) => !isExcluded(s.id, tokenId, now.getTime())).slice(0, JOBS_PER_POLL);
  if (due.length > 0) {
    await prisma.$transaction(
      due.map((s) =>
        prisma.watchSource.update({
          where: { id: s.id },
          data: { nextCheckAt: new Date(now.getTime() + s.currentIntervalMinutes * 60_000) },
        }),
      ),
    );
  }
  // Tutti i siti delle fonti dell'estensione: servono i permessi anche per quelli non ancora scaduti
  const all = await prisma.watchSource.findMany({
    where: { userId, ...mine, isActive: true },
    select: { mode: true, url: true, feedUrl: true },
  });
  const catchUps = await catchUpUrls(due.map((s) => s.id));
  const origins = [...new Set(all.map((s) => originOf(targetUrl(s))).filter((o): o is string => !!o))];
  return {
    pollSeconds: POLL_SECONDS,
    origins,
    jobs: due.map((s) => ({ sourceId: s.id, name: s.name, url: catchUps.get(s.id) ?? targetUrl(s) })),
  };
}

const ERROR_MESSAGES: Record<NonNullable<AgentResultDto['error']>, string> = {
  challenge: 'Il sito chiede la verifica anti-bot anche nel tuo browser: apri il sito, supera la verifica e l\'estensione riprenderà da sola',
  permission: 'L\'estensione non ha il permesso di aprire questo sito: apri l\'estensione e premi «Consenti»',
  network: 'L\'estensione non è riuscita ad aprire la pagina',
};

export async function result(userId: string, tokenId: string, dto: AgentResultDto) {
  const source = await prisma.watchSource.findFirst({ where: { id: dto.sourceId, userId, ...(await browserSources()) } });
  if (!source) throw new AppError(404, 'Fonte non trovata');

  if (dto.page) {
    failedOn.delete(source.id);
    // Il worker la elabora come un controllo normale, senza contattare il sito.
    // Le fonti della sezione adulti (SimpCity e categoria 🔞 Adulti) vanno sulla corsia
    // dedicata, così non restano in fila dietro i controlli di tutte le altre fonti.
    const queue = source.category === ADULT_CATEGORY ? watchAdultQueue : watchQueue;
    await queue.add(
      'check',
      { type: 'check', sourceId: source.id, page: dto.page },
      { removeOnComplete: true, removeOnFail: 20 },
    );
    return { queued: true };
  }

  // Fallita in questo browser: se un altro collegamento attivo può ancora provarci, passa a lui subito
  const now = Date.now();
  console.log(`[extension] ${source.url}: ${dto.error}${dto.message ? ` (${dto.message})` : ''} dal collegamento ${tokenId}`);
  const failed = failedOn.get(source.id) ?? new Map<string, number>();
  failed.set(tokenId, now + source.currentIntervalMinutes * 60_000);
  failedOn.set(source.id, failed);
  const others = await prisma.extensionToken.findMany({
    where: {
      userId,
      id: { not: tokenId },
      lastSeenAt: { gte: new Date(now - ALIVE_MS) },
      // Le fonti passate dal server l'agente del viewer non le riceve (vedi browserSources)
      ...(source.fetcher !== 'EXTENSION' && { NOT: { version: { startsWith: 'viewer-' } } }),
    },
    select: { id: true },
  });
  if (others.some((t) => !isExcluded(source.id, t.id, now))) {
    await prisma.watchSource.update({ where: { id: source.id }, data: { nextCheckAt: new Date(now) } });
    return { queued: false, retryElsewhere: true };
  }

  // Errore in tutti i browser: non conta per la sospensione automatica, serve l'utente
  const base = ERROR_MESSAGES[dto.error!];
  const message = dto.error === 'network' && dto.message ? `${base}: ${dto.message}` : base;
  await prisma.$transaction([
    prisma.watchSource.update({
      where: { id: source.id },
      data: { status: 'ERROR', lastError: message.slice(0, 500), lastCheckedAt: new Date() },
    }),
    prisma.watchCheck.create({ data: { sourceId: source.id, durationMs: 0, ok: false, error: message.slice(0, 500) } }),
  ]);
  return { queued: false };
}
