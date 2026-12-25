/**
 * Watch Processor — monitoraggio fonti ("Aggiornamenti").
 *
 * Job sulla coda linko-watch:
 *   tick     ogni minuto: accoda un "check" per ogni fonte scaduta
 *   check    scarica la fonte, estrae gli elementi, applica il filtro, salva i nuovi;
 *            per le fonti controllate dall'estensione del browser la pagina arriva
 *            già scaricata nel job (page) e il server non contatta il sito
 *   preview  analizza una pagina per il wizard (aree suggerite / elementi di un selettore)
 *   verify   prova il cookie di un sito (Accessi ai siti) e dice se il login è valido
 *   cleanup  ogni giorno: elimina elementi letti vecchi e registro controlli
 *   domainMove  applica il trasloco di un sito su un nuovo dominio (fonti ed elementi)
 *
 * Frequenza adattiva: se a un controllo tutti gli elementi trovati sono nuovi,
 * la lista scorre più velocemente dei controlli e si rischia di perdere elementi:
 * l'intervallo corrente si dimezza (minimo 10 min). Se non c'è nulla di nuovo
 * torna gradualmente verso l'intervallo scelto dall'utente.
 */

import { createHash } from 'crypto';
import { Prisma } from '@prisma/client';
import { Job, Queue } from 'bullmq';
import { prisma } from '../lib/prisma';
import { fetchCover, fetchPage, httpErrorMessage, type FetchedPage, type SiteAuth } from '../watch/http';
import { assessAuth, AuthExpiredError, expiredAuthFor, expiredMessage, loadAuths, type AuthOutcome } from '../watch/credentials';
import { extractItems, stableKeyUrl, suggestAreas, type ExtractedItem, type SuggestedArea } from '../watch/extract';
import { applyFilter, parseFilter } from '../watch/filter';
import { feedCandidates, feedEntryContent, looksLikeFeed, parseFeed } from '../watch/feed';
import type { Paper } from '../watch/paper';
import { detectForum } from '../watch/platform';
import { latestUrl, parseThread, previousPageUrl, threadBase } from '../watch/thread';
import { MAX_CATCHUP_PAGES, requestCatchUp, takeCatchUp } from '../watch/catchup';
import { extractContent, type ItemContent } from '../watch/content';
import { notifyNew, runDigests } from '../watch/notify';
import { botUsername, findPrivateChat, sendMessage, TelegramError } from '../watch/telegram';
import { decrypt, loadKey } from '../lib/secret-box';
import { config } from '../config';
import { acquireDomainSlot, releaseDomainSlot } from '../watch/domain-limit';
import { handedOff, handOff } from '../watch/handoff';
import { sendPush } from '../watch/push';
import { bareHost, hostOf, isDomainMove, probeFor, recordMove, searchMovedDomain, shouldSearch } from '../watch/domain-move';

export const WATCH_QUEUE = 'linko-watch';
// Corsia dedicata alla sezione adulti (SimpCity + categoria 🔞 Adulti): limiter proprio,
// così i controlli di quella sezione non restano dietro a tutte le altre fonti.
export const WATCH_ADULT_QUEUE = 'linko-watch-adult';

/** Filtro Prisma per la partizione: solo la sezione adulti, oppure tutto tranne quella. */
export function partitionWhere(partition: 'main' | 'adult', adult: string = config.ADULT_CATEGORY) {
  return partition === 'adult'
    ? { category: adult }
    // In SQL `category <> X` scarta le righe con category NULL: le fonti senza categoria vanno incluse a parte
    : { OR: [{ category: null }, { category: { not: adult } }] };
}

/**
 * Rende una stringa “well-formed”: alcuni siti servono emoji con surrogate isolati
 * (anche troncando un titolo a metà coppia) e Postgres/Prisma rifiutano l'intero insert.
 */
function wellFormed(s: string): string {
  return Array.from(s, (c) => {
    const cp = c.codePointAt(0)!;
    return cp >= 0xd800 && cp <= 0xdfff ? '�' : c;
  }).join('');
}

/** Paper pronto per Postgres: niente surrogate isolati, abstract entro un limite. */
function storedPaper(p: Paper) {
  const authors = p.authors.map(wellFormed).map((s) => s.trim()).filter(Boolean).slice(0, 40);
  const abstract = wellFormed(p.abstract).replace(/\s+/g, ' ').trim().slice(0, 4000);
  if (abstract.length < 80) return null;
  return {
    source: p.source,
    ...(p.id ? { id: wellFormed(p.id).slice(0, 80) } : {}),
    authors,
    authorsLine: authors.join(' ').slice(0, 500),
    categories: p.categories.map(wellFormed).map((s) => s.trim()).filter(Boolean).slice(0, 12),
    abstract,
    ...(p.pdfUrl ? { pdfUrl: wellFormed(p.pdfUrl).slice(0, 500) } : {}),
  };
}

const TICK_BATCH = 100;
// Minimo della frequenza adattiva: abbastanza per i forum veloci, senza martellare i siti
const MIN_INTERVAL = 10;
const MAX_FAILS = 5;
const CHECK_RETENTION_DAYS = 30;
// I non letti più vecchi di una settimana diventano letti.
const UNREAD_RETENTION_DAYS = 7;
// Dominio al completo: la fonte riprova tra 2-4 minuti, in momenti diversi
const DOMAIN_BUSY_MIN_MS = 2 * 60_000;
const DOMAIN_BUSY_SPREAD_MS = 2 * 60_000;
// Tempo massimo per il controllo di una fonte: oltre, il posto nella coda si libera
// (un controllo rimasto appeso aveva bloccato per giorni tutta la coda principale)
export const CHECK_DEADLINE_MS = 3 * 60_000;

export class CheckTimeout extends Error {}

/** Rifiuta se work non finisce entro ms (work continua in sottofondo, ma il job si chiude). */
export function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new CheckTimeout(`Controllo interrotto dopo ${Math.round(ms / 1000)} s: il sito non ha risposto in tempo`)), ms);
  });
  return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
}

/** Controllo scaduto: errore sulla fonte e prossimo tentativo al suo intervallo normale. */
async function markTimedOut(sourceId: string, message: string): Promise<void> {
  const src = await prisma.watchSource.findUnique({ where: { id: sourceId }, select: { currentIntervalMinutes: true } });
  const minutes = Math.max(15, src?.currentIntervalMinutes ?? 60);
  await prisma.watchSource.update({
    where: { id: sourceId },
    data: { status: 'ERROR', lastError: message, lastCheckedAt: new Date(), nextCheckAt: new Date(Date.now() + minutes * 60_000) },
  }).catch(() => undefined);
  console.warn(`[watch] ${sourceId}: ${message}`);
}

export type WatchJobData =
  | { type: 'tick'; partition?: 'main' | 'adult' }
  | { type: 'check'; sourceId: string; page?: FetchedPage }
  | { type: 'preview'; url: string; selector?: string; userId?: string; page?: FetchedPage }
  | { type: 'verify'; userId: string; credentialId: string; url: string }
  | { type: 'content'; userId: string; url: string }
  | { type: 'cover'; userId: string; url: string }
  | { type: 'telegram'; action: 'verify'; token: string }
  | { type: 'telegram'; action: 'link' | 'test'; userId: string }
  | { type: 'push'; userId: string; payload: Record<string, string> }
  | { type: 'domainMove'; userId: string; moveId: string }
  | { type: 'cleanup' };

export interface FoundFeed {
  url: string;
  title: string;
  itemCount: number;
  sample: ExtractedItem[];
}

export interface PreviewResult {
  finalUrl: string;
  status: number;
  /** true se l'URL indicato è già un feed. */
  isFeed: boolean;
  feeds: FoundFeed[];
  areas: SuggestedArea[];
  items: ExtractedItem[];
  /** Presente se per il dominio c'è un accesso salvato: esito del login */
  auth?: AuthOutcome;
  /** Software del forum riconosciuto (XenForo, phpBB…), null per i siti normali */
  forum?: string | null;
  /** L'URL è una discussione di un forum: se ne possono seguire le nuove risposte */
  thread?: { url: string; title: string; postCount: number; sample: ExtractedItem[] };
}

export interface VerifyResult {
  ok: boolean;
  state?: 'in' | 'out' | 'unknown';
  status?: number;
  finalUrl?: string;
  message?: string;
}

/** Elemento candidato, comune a pagine (area) e feed. */
interface Candidate {
  key: string;
  /** Testo da cui nasce la chiave (guid o URL): serve a riallineare le chiavi dopo un cambio di dominio */
  rawKey: string;
  url: string;
  title: string;
  publishedAt?: string;
  tags: string[];
  /** Copertina assoluta: dal feed, oppure dal primo allegato di un post. */
  image?: string;
  /** Scheda paper, se il feed portava abstract e (quando serve) il PDF. */
  paper?: Paper;
}

// Tempo massimo dedicato alla ricerca dei feed durante il preview del wizard
const FEED_DISCOVERY_BUDGET_MS = 15_000;

function itemKey(url: string): string {
  return createHash('sha256').update(url).digest('hex');
}

type Fetcher = (url: string) => Promise<FetchedPage>;

/**
 * Pagina scaricata dall'estensione del browser: è l'unica disponibile, il server
 * non deve contattare il sito (lo bloccherebbe). Le richieste successive
 * (feed candidati, ultima pagina di un thread) falliscono con un messaggio chiaro.
 */
export function providedPage(page: FetchedPage): Fetcher {
  let used = false;
  return async () => {
    if (used) throw new Error('Pagina non disponibile: questa fonte è controllata dall\'estensione del browser');
    used = true;
    return page;
  };
}

function addMinutes(d: Date, m: number): Date {
  return new Date(d.getTime() + m * 60_000);
}

/** Nuovo intervallo corrente in base all'esito del controllo. */
export function nextInterval(base: number, current: number, found: number, fresh: number, firstCheck: boolean): number {
  if (firstCheck || found === 0) return current;
  if (fresh >= found) return Math.max(MIN_INTERVAL, Math.floor(current / 2));
  if (fresh === 0) return Math.min(base, Math.ceil(current * 1.5));
  // Novità a ogni controllo: la lista si muove più in fretta dell'intervallo, si accorcia un po'
  return Math.max(MIN_INTERVAL, Math.floor(current * 0.75));
}

// ── tick ──────────────────────────────────────────────────────────────────────

async function tick(queue: Queue, partition: 'main' | 'adult' = 'main'): Promise<number> {
  const now = new Date();
  // Riepiloghi giornalieri arrivati all'ora scelta: li manda solo il worker principale,
  // così con due corsie attive non partono due volte
  if (partition === 'main') {
    await runDigests(now).catch((err) => console.warn(`[notify] riepiloghi: ${(err as Error).message}`));
  }
  // Le fonti dell'estensione le scarica il browser dell'utente (vedi backend modules/extension)
  // e quelle passate a lei per una verifica anti-bot che il server non supera (watch/handoff)
  const skipped = await handedOff();
  const due = await prisma.watchSource.findMany({
    where: { isActive: true, fetcher: 'SERVER', nextCheckAt: { lte: now }, id: { notIn: skipped }, ...partitionWhere(partition) },
    select: { id: true, currentIntervalMinutes: true },
    orderBy: { nextCheckAt: 'asc' },
    take: TICK_BATCH,
  });
  if (due.length === 0) return 0;

  // Sposta subito nextCheckAt: il prossimo tick non deve riaccodarle
  await prisma.$transaction(
    due.map((s) =>
      prisma.watchSource.update({ where: { id: s.id }, data: { nextCheckAt: addMinutes(now, s.currentIntervalMinutes) } }),
    ),
  );
  const slot = Math.floor(now.getTime() / 60_000);
  await queue.addBulk(
    due.map((s) => ({
      name: 'check',
      data: { type: 'check' as const, sourceId: s.id },
      opts: { jobId: `check-${s.id}-${slot}`, removeOnComplete: true, removeOnFail: 100 },
    })),
  );
  return due.length;
}

/**
 * Sincronizza SUBITO tutta la sezione adulti (SimpCity + categoria 🔞 Adulti).
 * Chiamata all'avvio del worker dedicato. Mette `nextCheckAt=now` su tutte le fonti
 * attive della sezione: le SERVER vanno subito in coda sulla corsia dedicata; le
 * EXTENSION (quasi tutta SimpCity) diventano scadute e le riprende il browser al
 * prossimo poll dell'estensione (entro ~1 minuto, serve Chrome/Brave collegato).
 * Non riattiva le fonti disattivate: le riattiva l'utente.
 */
export async function syncAdultNow(queue: Queue): Promise<{ server: number; extension: number }> {
  const now = new Date();
  const sources = await prisma.watchSource.findMany({
    where: { isActive: true, category: config.ADULT_CATEGORY },
    select: { id: true, fetcher: true },
  });
  if (sources.length === 0) return { server: 0, extension: 0 };

  await prisma.watchSource.updateMany({ where: { id: { in: sources.map((s) => s.id) } }, data: { nextCheckAt: now } });

  // Solo le SERVER le controlla il worker: le EXTENSION ora scadute le prende l'estensione
  const server = sources.filter((s) => s.fetcher === 'SERVER');
  const extension = sources.length - server.length;
  if (server.length > 0) {
    const slot = Math.floor(now.getTime() / 60_000);
    await queue.addBulk(
      server.map((s) => ({
        name: 'check',
        data: { type: 'check' as const, sourceId: s.id },
        opts: { jobId: `check-${s.id}-${slot}`, removeOnComplete: true, removeOnFail: 100 },
      })),
    );
  }
  console.log(`[watch:adult] sync immediato sezione adulti: ${server.length} SERVER in coda, ${extension} EXTENSION riprese dal browser`);
  return { server: server.length, extension };
}

// ── check ─────────────────────────────────────────────────────────────────────

/**
 * Controllo con il limite per dominio. Se il dominio è al completo il job finisce subito e la
 * fonte torna al tick successivo: attese in coda o job rimandati bloccherebbero gli altri siti
 * e si accumulerebbero a ogni tick. Le pagine dell'estensione non toccano il sito dal server.
 */
async function limitedCheck(job: Job<WatchJobData>, sourceId: string, provided?: FetchedPage): Promise<void> {
  try {
    await withDeadline(domainCheck(job, sourceId, provided), CHECK_DEADLINE_MS);
  } catch (err) {
    if (err instanceof CheckTimeout) return markTimedOut(sourceId, err.message);
    throw err;
  }
}

async function domainCheck(job: Job<WatchJobData>, sourceId: string, provided?: FetchedPage): Promise<void> {
  if (provided) return check(sourceId, provided);
  const source = await prisma.watchSource.findUnique({ where: { id: sourceId }, select: { url: true } });
  const host = source ? hostOf(source.url) : null;
  if (!host) return check(sourceId);

  const holder = job.id ?? sourceId;
  if (!(await acquireDomainSlot(host, holder))) {
    const retryAt = new Date(Date.now() + DOMAIN_BUSY_MIN_MS + Math.random() * DOMAIN_BUSY_SPREAD_MS);
    await prisma.watchSource.update({ where: { id: sourceId }, data: { nextCheckAt: retryAt } });
    return;
  }
  try {
    await check(sourceId);
  } finally {
    await releaseDomainSlot(host, holder);
  }
}

/**
 * Recupero delle pagine precedenti di una discussione (vedi watch/catchup.ts).
 * known: almeno uno di questi post è già salvato; remote: la pagina viene
 * dall'estensione, la precedente si chiede a lei con ask.
 */
interface CatchUpOptions {
  known: (keys: string[]) => Promise<boolean>;
  pages: number;
  remote: boolean;
  ask: (url: string) => void;
}

/** Scarica la fonte e restituisce gli elementi candidati, prima del filtro. */
async function collect(
  source: { mode: string; url: string; selector: string | null; feedUrl: string | null },
  auths: Awaited<ReturnType<typeof loadAuths>>,
  fetch: Fetcher,
  catchUp?: CatchUpOptions,
): Promise<Candidate[]> {
  if (source.mode === 'FEED') {
    if (!source.feedUrl) throw new Error('Fonte feed senza URL del feed');
    const res = await fetch(source.feedUrl);
    await assessAuth(res, auths);
    if (res.status >= 400) throw new Error(httpErrorMessage(res.status, 'Il feed'));
    const feed = parseFeed(res.html, res.url);
    if (!feed) throw new Error('L\'indirizzo non restituisce più un feed RSS/Atom');
    // Chiave dal guid/id del feed: resta stabile anche se cambia l'URL dell'articolo
    return feed.items.map((i) => ({ ...i, rawKey: i.key, key: itemKey(i.key) }));
  }

  if (source.mode === 'THREAD') {
    const base = threadBase(source.url);
    if (!base) throw new Error('L\'indirizzo non è più quello di una discussione');
    const page = await fetch(latestUrl(base));
    await assessAuth(page, auths);
    if (page.status >= 400) throw new Error(httpErrorMessage(page.status, 'La discussione'));
    const thread = parseThread(page.html, page.url);
    if (!thread) throw new Error('Nessun post leggibile nella discussione: potrebbe servire il login o il thread è stato spostato');
    let posts = thread.posts;
    // Nessun post della pagina più vecchia letta è già noto: ce ne sono altri nelle pagine prima
    let oldest = { url: page.url, posts: thread.posts };
    for (let i = 0; catchUp && i < catchUp.pages; i++) {
      const prev = previousPageUrl(oldest.url);
      if (!prev || oldest.posts.length === 0 || await catchUp.known(oldest.posts.map((p) => itemKey(p.url)))) break;
      if (catchUp.remote) { catchUp.ask(prev); break; }
      const more = await fetch(prev);
      const older = more.status < 400 ? parseThread(more.html, more.url) : null;
      if (!older) break;
      posts = [...older.posts, ...posts];
      oldest = { url: more.url, posts: older.posts };
    }
    return posts.map((i) => ({ ...i, rawKey: i.url, key: itemKey(i.url), tags: [] }));
  }

  if (!source.selector) throw new Error('Fonte senza area selezionata');
  const page = await fetch(source.url);
  await assessAuth(page, auths);
  if (page.status >= 400) throw new Error(httpErrorMessage(page.status));
  const found = extractItems(page.html, page.url, source.selector);
  if (found.length === 0) throw new Error('Nessun elemento trovato nell\'area: la pagina potrebbe essere cambiata');
  return found.map((i) => ({ ...i, rawKey: stableKeyUrl(i.url), key: itemKey(stableKeyUrl(i.url)), tags: [] }));
}

async function check(sourceId: string, provided?: FetchedPage): Promise<void> {
  const source = await prisma.watchSource.findUnique({ where: { id: sourceId } });
  if (!source || !source.isActive) return;

  const started = Date.now();
  // Primo controllo riuscito (non solo il primo tentativo): una fonte nuova che all'inizio
  // dà errore parte comunque da ciò che trova, invece di segnarlo tutto come novità
  const firstCheck = source.lastCheckedAt === null
    || !(await prisma.watchCheck.findFirst({ where: { sourceId, ok: true }, select: { id: true } }));
  const auths = await loadAuths(source.userId);

  // Accesso già scaduto: inutile interrogare il sito, si segnala finché l'utente non aggiorna il cookie
  const expired = expiredAuthFor(source.feedUrl ?? source.url, auths);
  if (expired) {
    await markAuthError(source.id, expiredMessage(expired.domain), started);
    return;
  }

  // Redirect seguiti durante il controllo: rivelano un sito che ha cambiato dominio
  const hops: Array<{ from: string; to: string }> = [];
  const fetcher: Fetcher = provided
    ? providedPage(provided)
    : async (u) => {
      const page = await fetchPage(u, auths);
      hops.push({ from: u, to: page.url });
      return page;
    };

  // Pagina portata dall'estensione: se era una pagina persa chiesta da noi, la catena continua da lì
  const pending = provided ? await takeCatchUp(sourceId) : null;
  let askPage: string | null = null;
  const catchUp: CatchUpOptions | undefined = source.mode === 'THREAD' && !firstCheck
    ? {
      known: async (keys) => (await prisma.watchItem.count({ where: { sourceId, key: { in: keys } } })) > 0,
      pages: pending ? pending.left : MAX_CATCHUP_PAGES,
      remote: !!provided,
      ask: (url) => { askPage = url; },
    }
    : undefined;

  try {
    const found = await collect(source, auths, fetcher, catchUp);

    const terms = parseFilter(source.filter);
    const matching = found
      .map((item) => ({ item, result: applyFilter(terms, { title: item.title, tags: item.tags }) }))
      .filter((x) => x.result.matched);

    const keys = matching.map((x) => x.item.key);
    const existingRows = keys.length === 0 ? [] : await prisma.watchItem.findMany({
      where: { sourceId, key: { in: keys } },
      select: { key: true, paper: true },
    });
    const existing = new Map(existingRows.map((i) => [i.key, i.paper]));
    const fresh = matching.filter((x) => !existing.has(x.item.key));
    // Voci già viste senza scheda: si riempiono al giro successivo, senza riscaricare il PDF
    const backfill = matching.filter((x) => existing.has(x.item.key) && existing.get(x.item.key) == null && x.item.paper);
    const now = new Date();
    // Al primo controllo ciò che c'è già è lo stato di partenza, non una novità;
    // per un forum con filtro, invece, i thread trovati sono proprio quelli cercati
    const baseline = firstCheck && (source.kind === 'SITE' || !source.filter.trim());

    await prisma.$transaction([
      prisma.watchItem.createMany({
        data: fresh.map(({ item, result }) => {
          const paper = item.paper ? storedPaper(item.paper) : null;
          return {
            sourceId,
            userId: source.userId,
            key: wellFormed(item.key),
            url: wellFormed(item.url),
            title: wellFormed(item.title),
            publishedAt: item.publishedAt ? new Date(item.publishedAt) : null,
            matchedTerms: result.matchedTerms.map((t) => wellFormed(t)),
            isRead: baseline,
            // Copertina già nel feed: niente download a richiesta dopo (imageCheckedAt = ora).
            // Un paper non ha una copertina: si segna comunque la ricerca come fatta.
            ...(item.image ? { image: wellFormed(item.image), imageCheckedAt: now } : paper ? { imageCheckedAt: now } : {}),
            ...(paper ? { paper } : {}),
          };
        }),
        skipDuplicates: true,
      }),
      ...backfill.flatMap(({ item }) => {
        const paper = item.paper ? storedPaper(item.paper) : null;
        if (!paper) return [];
        return [prisma.watchItem.updateMany({
          where: { sourceId, key: item.key, paper: { equals: Prisma.DbNull } },
          data: { paper, imageCheckedAt: now },
        })];
      }),
      // Niente più "timbro" di lastSeenAt su tutti gli item a ogni check: il campo non viene mai
      // letto (l'handoff usa ExtensionToken.lastSeenAt) ed era il driver principale delle scritture
      // su un disco lento. Se un giorno servirà per potare gli item spariti dal feed, si rivaluta.
      prisma.watchSource.update({
        where: { id: sourceId },
        data: {
          status: 'OK',
          lastError: null,
          failCount: 0,
          lastCheckedAt: now,
          currentIntervalMinutes: nextInterval(
            source.intervalMinutes, source.currentIntervalMinutes, matching.length, fresh.length, firstCheck,
          ),
        },
      }),
      prisma.watchCheck.create({
        data: { sourceId, durationMs: Date.now() - started, ok: true, itemsFound: found.length, newItems: fresh.length },
      }),
    ]);
    if (!baseline) await notifyNew(source, fresh.map(({ item }) => ({ title: item.title, url: item.url })));
    if (askPage) {
      // L'estensione apre la pagina precedente al prossimo giro (entro un minuto)
      await requestCatchUp(sourceId, askPage, (pending ? pending.left : MAX_CATCHUP_PAGES) - 1);
      await prisma.watchSource.update({ where: { id: sourceId }, data: { nextCheckAt: new Date() } });
      console.log(`[watch] ${source.url}: post persi tra due controlli, chiedo all'estensione ${askPage}`);
    }
    const moved = hops.find((h) => isDomainMove(h.from, h.to));
    if (moved) {
      await recordMove(source.userId, hostOf(moved.from)!, hostOf(moved.to)!, 'REDIRECT', `${moved.from} → ${moved.to}`)
        .catch((e) => console.warn(`[watch] trasloco: ${(e as Error).message}`));
    }
  } catch (err) {
    const message = shortError(err);
    // La scadenza del cookie non è un guasto del sito: non conta per la sospensione automatica
    if (err instanceof AuthExpiredError) {
      await markAuthError(source.id, message, started);
      return;
    }
    // Verifica anti-bot irrisolta dal server: controlla il browser dell'utente, anche se ora è chiuso
    const browser = !provided && (err as Error).name === 'ChallengeError' ? await handOff(source).catch(() => null) : null;
    if (browser) {
      console.log(`[watch] ${source.url}: verifica anti-bot irrisolta, controllo passato all'estensione (${browser})`);
      await prisma.watchSource.update({
        where: { id: sourceId },
        data: browser === 'online'
          // Già controllata con successo dall'estensione: lo stato resta quello
          ? source.status !== 'OK' ? {
              status: 'PENDING',
              lastError: 'Il server non supera la verifica anti-bot del sito: per qualche ora la controlla l\'estensione del tuo browser',
              nextCheckAt: new Date(),
            } : { nextCheckAt: new Date() }
          // Browser chiuso: non conta per la sospensione, la fonte aspetta che torni
          : {
              status: 'ERROR',
              lastError: 'Il server non supera la verifica anti-bot del sito e l\'estensione non è collegata: apri Chrome o Brave sul computer e la controllerà lei',
              lastCheckedAt: new Date(),
              nextCheckAt: new Date(),
            },
      });
      return;
    }
    const failCount = source.failCount + 1;
    await prisma.$transaction([
      prisma.watchSource.update({
        where: { id: sourceId },
        data: {
          status: 'ERROR',
          lastError: message,
          failCount,
          lastCheckedAt: new Date(),
          // Dopo troppi errori consecutivi la fonte si sospende: la riattiva l'utente
          ...(failCount >= MAX_FAILS && { isActive: false }),
        },
      }),
      prisma.watchCheck.create({ data: { sourceId, durationMs: Date.now() - started, ok: false, error: message } }),
    ]);
    // Dominio sparito: forse il sito si è spostato su un'altra estensione
    const host = hostOf(source.feedUrl ?? source.url);
    if (!provided && host && isDnsFailure(err) && shouldSearch(host)) {
      await searchMovedDomain(host, probeFor(source))
        .then((m) => m && recordMove(source.userId, host, m.newHost, 'DNS', m.evidence))
        .catch((e) => console.warn(`[watch] ricerca nuovo dominio di ${host}: ${(e as Error).message}`));
    }
  }
}

/**
 * Messaggio d'errore entro 500 caratteri. Prisma elenca prima tutti i dati inviati e solo
 * in fondo la causa: di quei messaggi si tiene l'ultima riga, che è quella utile.
 */
export function shortError(err: unknown): string {
  const raw = String((err as Error)?.message ?? err).trim();
  if (/^Invalid `prisma\./.test(raw)) {
    const cause = raw.split('\n').map((l) => l.trim()).filter(Boolean).pop() ?? raw;
    return `Errore del database: ${cause}`.slice(0, 500);
  }
  return raw.slice(0, 500);
}

/** Il nome del dominio non esiste (NXDOMAIN). */
function isDnsFailure(err: unknown): boolean {
  const code = (err as { code?: string }).code;
  return code === 'ENOTFOUND' || /\bENOTFOUND\b/.test((err as Error).message ?? '');
}

async function markAuthError(sourceId: string, message: string, started: number): Promise<void> {
  await prisma.$transaction([
    prisma.watchSource.update({
      where: { id: sourceId },
      data: { status: 'ERROR', lastError: message, lastCheckedAt: new Date() },
    }),
    prisma.watchCheck.create({ data: { sourceId, durationMs: Date.now() - started, ok: false, error: message } }),
  ]);
}

// ── preview ───────────────────────────────────────────────────────────────────

async function preview(url: string, selector?: string, userId?: string, provided?: FetchedPage): Promise<PreviewResult> {
  const auths = userId ? await loadAuths(userId) : [];
  const page = provided ?? await fetchPage(url, auths);
  const auth = provided ? undefined : await assessAuth(page, auths);
  if (page.status >= 400) throw new Error(httpErrorMessage(page.status));

  // Discussione di un forum: si propongono le nuove risposte, lette dall'ultima pagina
  // (con la pagina dell'estensione non si possono scaricare altre pagine)
  const base = threadBase(page.url) ?? threadBase(url);
  if (base && !selector && !provided) {
    const last = await fetchPage(latestUrl(base), auths);
    const thread = last.status < 400 ? parseThread(last.html, last.url) : null;
    if (thread) {
      return {
        finalUrl: `${base}/`, status: page.status, isFeed: false, feeds: [], areas: [], items: [], auth,
        forum: detectForum(page.html) ?? 'XenForo',
        thread: { url: `${base}/`, title: thread.title, postCount: thread.posts.length, sample: thread.posts.slice(-5).reverse() },
      };
    }
  }

  // L'utente ha incollato direttamente un feed
  const direct = parseFeed(page.html, page.url);
  if (direct) {
    return {
      finalUrl: page.url, status: page.status, isFeed: true, areas: [], items: [], auth,
      feeds: [{ url: page.url, title: direct.title, itemCount: direct.items.length, sample: direct.items.slice(0, 5) }],
    };
  }

  if (selector) {
    return {
      finalUrl: page.url, status: page.status, isFeed: false, feeds: [], areas: [], auth,
      items: extractItems(page.html, page.url, selector).slice(0, 50),
    };
  }

  return {
    finalUrl: page.url,
    status: page.status,
    isFeed: false,
    feeds: provided ? [] : await discoverFeeds(page.html, page.url, auths),
    areas: suggestAreas(page.html, page.url),
    items: [],
    auth,
    forum: detectForum(page.html),
  };
}

/** Prova i feed dichiarati e i percorsi comuni, entro un tempo massimo. */
async function discoverFeeds(html: string, pageUrl: string, auths: SiteAuth[]): Promise<FoundFeed[]> {
  const deadline = Date.now() + FEED_DISCOVERY_BUDGET_MS;
  const found: FoundFeed[] = [];
  for (const candidate of feedCandidates(html, pageUrl)) {
    if (Date.now() > deadline || found.length >= 3) break;
    try {
      const res = await fetchPage(candidate, auths);
      if (res.status >= 400 || !looksLikeFeed(res.html)) continue;
      const feed = parseFeed(res.html, res.url);
      if (!feed || feed.items.length === 0 || found.some((f) => f.url === res.url)) continue;
      found.push({ url: res.url, title: feed.title, itemCount: feed.items.length, sample: feed.items.slice(0, 5) });
    } catch {
      // Candidato non raggiungibile: si passa al successivo
    }
  }
  return found;
}

// ── verify ────────────────────────────────────────────────────────────────────

/** Prova il cookie appena salvato su una pagina del sito. */
async function verify(userId: string, credentialId: string, url: string): Promise<VerifyResult> {
  const auths = await loadAuths(userId, credentialId);
  if (auths.length === 0) return { ok: false, message: 'Accesso non trovato o non leggibile' };
  try {
    const page = await fetchPage(url, auths);
    if (!page.authId) return { ok: false, message: 'L\'indirizzo non appartiene al dominio di questo accesso' };
    const outcome = await assessAuth(page, auths);
    if (page.status >= 400) return { ok: false, status: page.status, finalUrl: page.url, message: httpErrorMessage(page.status) };
    return { ok: true, state: outcome?.state, status: page.status, finalUrl: page.url };
  } catch (err) {
    return { ok: false, message: (err as Error).message };
  }
}

// ── cleanup ───────────────────────────────────────────────────────────────────

// Feed già scaricati per il reader: sfogliare più articoli della stessa fonte non lo riscarica ogni volta
const FEED_BODY_TTL_MS = 120_000;
const FEED_BODY_TIMEOUT_MS = 20_000;
const feedBodies = new Map<string, { at: number; xml: string; url: string }>();

/**
 * Testo dell'articolo preso dal feed della sua fonte, senza toccare la pagina. Serve per i siti
 * che bloccano il server sulle pagine ma lasciano leggere il feed (spesso con l'articolo intero).
 * null = niente da usare (non è una voce di un feed, il feed porta solo un estratto, errore di rete):
 * il chiamante ripiega sulla pagina.
 */
async function contentFromFeed(url: string, userId: string): Promise<ItemContent | null> {
  const item = await prisma.watchItem.findFirst({
    where: { url, userId, source: { mode: 'FEED', fetcher: 'SERVER', feedUrl: { not: null } } },
    select: { source: { select: { feedUrl: true } } },
  });
  const feedUrl = item?.source.feedUrl;
  if (!feedUrl) return null;

  let cached = feedBodies.get(feedUrl);
  if (!cached || Date.now() - cached.at > FEED_BODY_TTL_MS) {
    const auths = await loadAuths(userId);
    const page = await Promise.race([
      fetchPage(feedUrl, auths),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('feed lento')), FEED_BODY_TIMEOUT_MS)),
    ]);
    if (page.status >= 400) return null;
    cached = { at: Date.now(), xml: page.html, url: page.url };
    feedBodies.set(feedUrl, cached);
    if (feedBodies.size > 50) feedBodies.delete(feedBodies.keys().next().value as string);
  }
  const entry = feedEntryContent(cached.xml, cached.url, url);
  return entry ? { url, ...entry } : null;
}

/** Post o articolo da leggere nell'anteprima, scaricato con i cookie dell'utente. */
async function content(url: string, userId: string): Promise<ItemContent> {
  // Prima il feed: è più veloce e funziona anche dove il sito blocca le pagine al server
  const fromFeed = await contentFromFeed(url, userId).catch(() => null);
  if (fromFeed) return fromFeed;
  return pageContent(url, userId);
}

/** Post o articolo letto dalla pagina (non dal feed). */
async function pageContent(url: string, userId: string): Promise<ItemContent> {
  const auths = await loadAuths(userId);
  const page = await fetchPage(url, auths);
  await assessAuth(page, auths);
  if (page.status >= 400) throw new Error(httpErrorMessage(page.status, 'La pagina'));
  return extractContent(page.html, page.url, url);
}

/** og:image (o twitter:image) nei meta, senza parsare tutto l'articolo. */
function ogImage(html: string): string | undefined {
  const tags = html.match(/<meta\b[^>]*>/gi) ?? [];
  for (const key of ['og:image', 'og:image:url', 'twitter:image', 'twitter:image:src']) {
    for (const tag of tags) {
      if (!new RegExp(`(?:property|name)\\s*=\\s*["']${key}["']`, 'i').test(tag)) continue;
      const content = tag.match(/content\s*=\s*["']([^"']+)["']/i)?.[1];
      if (content) return content;
    }
  }
  return undefined;
}

/** Copertina: per un articolo i meta in testa; per un post l'allegato nel corpo. */
async function cover(url: string, userId: string): Promise<{ url: string; image?: string }> {
  const auths = await loadAuths(userId);
  const page = await fetchCover(url, auths);
  // Un post ha spesso l'og:image del logo del forum. La copertina è l'allegato nel corpo;
  // se il prefisso della pagina non lo contiene, si scarica la pagina intera.
  const post = /\/post-\d+(?:[/?#]|$)/.test(url);
  if (!post) {
    const quick = page.status < 400 ? ogImage(page.html) : undefined;
    if (quick) return { url: page.url, image: quick };
  }
  // Pagina corta e leggibile: l'immagine, se c'è, è nel corpo. Altrimenti si scarica tutta
  // (anche il browser di riserva, se il prefisso è stato bloccato).
  if (page.status < 400 && !page.truncated) {
    const image = extractContent(page.html, page.url, url).image;
    if (image || !post) return { url: page.url, image };
  }
  // Dalla pagina intera, non dal feed: la voce del feed porta il testo ma spesso nessuna
  // immagine, e la copertina (og:image oltre il prefisso, es. latribune.fr) andava persa.
  // Il feed resta l'ultima riserva, se la pagina non si legge o non ha immagini.
  const full = await pageContent(url, userId).catch(() => null);
  if (full?.image) return { url: full.url, image: full.image };
  const fromFeed = await contentFromFeed(url, userId).catch(() => null);
  return { url: full?.url ?? url, image: fromFeed?.image };
}

// ── Telegram (configurazione dalle impostazioni) ───────────────────────────────

let tgKey: Buffer | undefined;
const tgSecret = () => (tgKey ??= loadKey(config.WATCH_SECRET_KEY));

async function telegramJob(data: Extract<WatchJobData, { type: 'telegram' }>): Promise<unknown> {
  try {
    if (data.action === 'verify') return { bot: await botUsername(data.token) };
    const s = await prisma.notificationSettings.findUnique({ where: { userId: data.userId } });
    if (!s?.telegramTokenEnc) throw new TelegramError('Prima inserisci il token del bot');
    const token = decrypt(s.telegramTokenEnc, tgSecret());
    if (data.action === 'link') {
      const chat = await findPrivateChat(token);
      if (!chat) throw new TelegramError(`Apri il bot @${s.telegramBot} su Telegram, premi Avvia (o scrivigli un messaggio), poi riprova`);
      return chat;
    }
    if (!s.telegramChatId) throw new TelegramError('Collega prima la chat di Telegram');
    await sendMessage(token, s.telegramChatId, '✅ <b>Linko</b>: le notifiche funzionano. Qui riceverai le novità delle fonti scelte e il riepilogo giornaliero.');
    return { ok: true };
  } catch (err) {
    // Messaggio leggibile per l'utente; gli errori di rete diventano un testo generico
    if (err instanceof TelegramError) throw err;
    throw new Error(`Telegram non raggiungibile: ${(err as Error).message}`);
  }
}

// ── domainMove ────────────────────────────────────────────────────────────────

/** Sostituisce il dominio in un URL se è quello vecchio (con o senza www). */
export function swapHost(url: string, oldHost: string, newHost: string): string {
  try {
    const u = new URL(url);
    if (bareHost(u.hostname) !== oldHost) return url;
    u.hostname = newHost;
    return u.toString();
  } catch {
    return url;
  }
}

/** Sostituisce il dominio dentro un testo qualsiasi (guid dei feed, nomi delle fonti). */
export function swapInText(text: string, from: string, to: string): string {
  return text.split(`www.${from}`).join(to).split(from).join(to);
}

/**
 * Sposta sul nuovo dominio le fonti dell'utente che usano quello vecchio:
 * indirizzi, nomi, link degli elementi. Le chiavi degli elementi nascono da guid
 * o URL che contengono il dominio: si scarica la fonte dal nuovo dominio e, per
 * ogni elemento, si ricalcola la chiave che aveva col vecchio, così gli elementi
 * già visti non tornano come nuovi. Le fonti sospese per errori si riattivano.
 */
async function applyDomainMove(userId: string, moveId: string) {
  const move = await prisma.domainMove.findFirst({ where: { id: moveId, userId } });
  if (!move) throw new Error('Proposta non trovata');
  if (move.status === 'APPLIED') throw new Error('Già applicato');
  const { oldHost, newHost } = move;

  const sources = (await prisma.watchSource.findMany({ where: { userId } }))
    .filter((s) => hostOf(s.url) === oldHost || (s.feedUrl && hostOf(s.feedUrl) === oldHost));
  const auths = await loadAuths(userId);
  let realigned = 0;
  let items = 0;

  for (const source of sources) {
    const moved = {
      url: swapHost(source.url, oldHost, newHost),
      feedUrl: source.feedUrl ? swapHost(source.feedUrl, oldHost, newHost) : null,
      name: swapInText(source.name, oldHost, newHost),
    };

    // Coppie chiave vecchia → nuova per gli elementi ancora presenti sulla fonte
    let pairs: Array<{ from: string; to: string }> = [];
    if (source.fetcher === 'SERVER') {
      try {
        const found = await collect({ ...source, ...moved }, auths, (u) => fetchPage(u, auths));
        pairs = found
          .map((c) => ({ from: itemKey(swapInText(c.rawKey, newHost, oldHost)), to: c.key }))
          .filter((p) => p.from !== p.to);
      } catch (err) {
        console.warn(`[watch] trasloco ${source.name}: chiavi non riallineate (${(err as Error).message})`);
      }
    }
    const taken = new Set(
      (await prisma.watchItem.findMany({ where: { sourceId: source.id, key: { in: pairs.map((p) => p.to) } }, select: { key: true } }))
        .map((i) => i.key),
    );
    pairs = pairs.filter((p) => !taken.has(p.to));

    const results = await prisma.$transaction([
      ...pairs.map((p) => prisma.watchItem.updateMany({ where: { sourceId: source.id, key: p.from }, data: { key: p.to } })),
      prisma.$executeRaw`
        UPDATE "WatchItem"
           SET url = replace(replace(url, ${'//www.' + oldHost}, ${'//' + newHost}), ${'//' + oldHost}, ${'//' + newHost})
         WHERE "sourceId" = ${source.id} AND url LIKE ${'%//%' + oldHost + '%'}`,
      prisma.watchSource.update({
        where: { id: source.id },
        data: {
          ...moved,
          status: 'PENDING',
          lastError: null,
          failCount: 0,
          nextCheckAt: new Date(),
          // Riattiva solo le fonti sospese per errori, non quelle messe in pausa dall'utente
          ...(!source.isActive && source.status === 'ERROR' && { isActive: true }),
        },
      }),
    ]);
    realigned += results.slice(0, pairs.length).reduce<number>((n, r) => n + (r as { count: number }).count, 0);
    items += results[pairs.length] as number;
  }

  await prisma.domainMove.update({ where: { id: move.id }, data: { status: 'APPLIED', resolvedAt: new Date() } });
  // Altre proposte aperte per lo stesso vecchio dominio non servono più
  await prisma.domainMove.updateMany({ where: { userId, oldHost, status: 'PENDING' }, data: { status: 'DISMISSED', resolvedAt: new Date() } });
  return { sources: sources.length, items, realigned };
}

async function cleanup(): Promise<void> {
  // I controlli vecchi si cancellano. Gli elementi restano, ma i non letti oltre la
  // finestra diventano letti: il conteggio sulle fonti e la lista non rileggono tutta la coda.
  const now = Date.now();
  await prisma.watchCheck.deleteMany({
    where: { startedAt: { lt: new Date(now - CHECK_RETENTION_DAYS * 86_400_000) } },
  });
  // A piccoli lotti: un aggiornamento di centinaia di migliaia di righe satura il disco.
  const cutoff = new Date(now - UNREAD_RETENTION_DAYS * 86_400_000);
  for (let batch = 0; batch < 60; batch++) {
    const old = await prisma.watchItem.findMany({
      where: { isRead: false, isHidden: false, listedAt: { lt: cutoff } },
      select: { id: true },
      take: 500,
    });
    if (old.length === 0) break;
    await prisma.watchItem.updateMany({
      where: { id: { in: old.map((row) => row.id) } },
      data: { isRead: true },
    });
  }
}

// ── entry point ───────────────────────────────────────────────────────────────

export function createWatchProcessor(queue: Queue) {
  return async function watchProcessor(job: Job<WatchJobData>): Promise<unknown> {
    switch (job.data.type) {
      case 'tick':
        return tick(queue, job.data.partition ?? 'main');
      case 'check':
        return limitedCheck(job, job.data.sourceId, job.data.page);
      case 'preview':
        return preview(job.data.url, job.data.selector, job.data.userId, job.data.page);
      case 'verify':
        return verify(job.data.userId, job.data.credentialId, job.data.url);
      case 'content':
        return content(job.data.url, job.data.userId);
      case 'cover':
        return cover(job.data.url, job.data.userId);
      case 'telegram':
        return telegramJob(job.data);
      case 'push':
        return sendPush(job.data.userId, job.data.payload);
      case 'domainMove':
        return applyDomainMove(job.data.userId, job.data.moveId);
      case 'cleanup':
        return cleanup();
    }
  };
}
