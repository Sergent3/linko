import { Prisma } from '@prisma/client';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { prisma } from '../../lib/prisma';
import { ADULT_CATEGORY, watchAdultQueue, watchQueue, watchQueueEvents, watchUserQueue, watchUserQueueEvents } from '../../lib/queue';
import { normalizeAndHash } from '../../utils/url-hash';
import { AppError } from '../../middleware/error.middleware';
import { createBookmark, searchBookmarks } from '../bookmarks/bookmarks.service';
import { config } from '../../config';
import { hiddenSectionNames, hiddenUnlocked } from '../../lib/hidden-sections';

export { hiddenUnlocked };
import { encrypt, loadKey } from '../../utils/secret-box';
import { cleanUserAgent, CookieInputError, domainOf, parseCookieInput, type ParsedCookies } from './cookies';
import { sanitizeContent } from './content';
import { forgetFailures, handedOff } from '../extension/extension.service';
import { anyOf, bestTier, findMatches, hasQuotes, keywords } from './search';
import { expandQuery } from './search-expand';
import { packSummary, plainText, summarize, summarizeBrief, unpackSummary } from './summary';
import { publicImage, rewriteOnionImages } from '../../lib/onion-image';
import { TAG_SELECT, chipSearch, flatTags, listSearchChips } from './item-tags';
import { cleanImageUrl, duplicateKeys, knownImage, pickForMagazine } from './magazine';
import { mergeCategoryOrder, positionsFor } from './category-order';
import { clusterStories, scoreStory, splitOutlet, type StoryReason } from './stories';
import { checkSite, judgeOpposing, judgeSimilar, publicUrl, searchWeb, searchImages, searchPdf, searchVideos, searchSocial, siteOf, suggestSites, translateTitles, type WebImage, type WebResult } from './web-similar';
import { redis } from '../../lib/redis';
import { askProCon, type ProCon } from './procon';
import { answerFromResults } from './web-answer';
import { buildReport, explainSimply, fetchArticleText, type AnalysisReport, type SimpleExplanation } from './web-analyze';
import { searchOnion } from './web-onion';
import { serpUsage } from './web-serp';
import { scoreSimilar } from './similar-score';
import { paperAsHtml, readPaper } from './paper';
import { loadPaperPicks, loadPaperShelf, paperPool, matchPapers, paperSourceCounts, rememberPaperTaste } from './papers.service';
import { cachedPdf, renderPdfPage } from './paper-pdf';
import { signPdfFileTicket } from './pdf-ticket';
import type { CreateDomainMoveDto, CreateSourceDto, ListItemsDto, MagazineDto, SOURCE_TYPES, SummaryDto, SummarizeTextDto, TitleTranslationsDto, PreviewDto, ReadAllDto, SaveCredentialDto, UpdateItemDto, UpdateSourceDto } from './watch.schema';
import { createSourceSchema } from './watch.schema';

const PREVIEW_TIMEOUT_MS = 90_000;
// Job che l'utente aspetta: conservati qualche secondo (se spariscono subito waitUntilFinished
// può perdere l'evento di completamento) e, con lifo,
// davanti ai controlli periodici in coda, che passano uno ogni SCRAPING_DELAY_MS
const USER_JOB = { removeOnComplete: { age: 60 }, removeOnFail: { age: 60 }, attempts: 1, lifo: true };

async function assertSource(id: string, userId: string) {
  const source = await prisma.watchSource.findFirst({ where: { id, userId } });
  if (!source) throw new AppError(404, 'Fonte non trovata');
  return source;
}

async function assertItem(id: string, userId: string) {
  const item = await prisma.watchItem.findFirst({ where: { id, userId } });
  if (!item) throw new AppError(404, 'Elemento non trovato');
  return item;
}

// ─────────────────────────────────────────────────────────────────────────────
// Preview (wizard)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Analizza una pagina tramite il worker: aree suggerite, oppure elementi
 * estratti con il selettore indicato. Il backend non scarica mai pagine esterne.
 */
export async function preview(dto: PreviewDto, userId: string) {
  const job = await watchUserQueue.add(
    'preview',
    { type: 'preview', url: dto.url, selector: dto.selector, userId, page: dto.page },
    USER_JOB,
  );
  try {
    return await job.waitUntilFinished(watchUserQueueEvents, PREVIEW_TIMEOUT_MS);
  } catch (err) {
    const msg = (err as Error).message;
    if (/timed out/i.test(msg)) throw new AppError(504, 'La pagina non ha risposto in tempo');
    throw new AppError(422, msg);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Fonti
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Categoria di una fonte, in ordine: quella data a mano, la cartella del segnalibro collegato,
 * poi quella della fonte "padre" dello stesso sito (es. le discussioni di simpcity.cr seguono
 * la fonte simpcity.cr) o, se manca, del segnalibro più simile dello stesso sito.
 * Si ricava a ogni lettura, così segue gli spostamenti del segnalibro e i cambi di nome della cartella.
 */
const WITH_FOLDER = { bookmark: { select: { deletedAt: true, folder: { select: { name: true } } } } } as const;

type Categorized = { category: string | null; bookmark: { deletedAt: Date | null; folder: { name: string } | null } | null };

function categoryOf(s: Categorized): string | null {
  // Segnalibro nel cestino: la sua cartella non conta più
  return s.category ?? (s.bookmark?.deletedAt ? null : s.bookmark?.folder?.name) ?? null;
}

const CATEGORY_TTL_MS = 45_000;
const MAG_SOURCE_TTL_MS = 20_000;
const MAG_STAT_TTL_MS = 20_000;
const categoryCache = new Map<string, { at: number; map: Map<string, string | null> }>();
const categoryInflight = new Map<string, Promise<Map<string, string | null>>>();
type IndexedBookmark = { host: string; folder: string; segs: Set<string> };
const bookmarkIndexCache = new Map<string, { at: number; byDomain: Map<string, IndexedBookmark[]> }>();
const magStatCache = new Map<string, { at: number; rows: { sourceId: string; vol: number; fresh: number }[] }>();

function magazineSourceRows(userId: string) {
  return prisma.watchSource.findMany({
    where: { userId },
    select: { id: true, name: true, url: true, kind: true, isActive: true, position: true, category: true, createdAt: true, mustRead: true, ...WITH_FOLDER },
  });
}
const magSourceCache = new Map<string, { at: number; rows: Awaited<ReturnType<typeof magazineSourceRows>> }>();

/** Dopo un cambio di fonti o categorie il prossimo elenco rilegge, senza aspettare il TTL. */
function forgetWatchCaches(userId: string) {
  categoryCache.delete(userId);
  categoryInflight.delete(userId);
  bookmarkIndexCache.delete(userId);
  magSourceCache.delete(userId);
  for (const key of magStatCache.keys()) if (key.startsWith(`${userId}|`)) magStatCache.delete(key);
}

/** Stessi punteggi di closestBookmark, ma solo sui segnalibri dello stesso dominio registrato. */
function indexedFolder(url: string, byDomain: Map<string, IndexedBookmark[]>): string | null {
  const host = hostOf(url);
  if (!host) return null;
  const list = byDomain.get(registeredDomain(host));
  if (!list?.length) return null;
  const segs = segmentsOf(url);
  let best: { score: number; folder: string } | null = null;
  for (const b of list) {
    let shared = 0;
    for (const part of b.segs) if (segs.has(part)) shared++;
    const score = (b.host === host ? 1000 : 0) + shared * 10 + (b.segs.size === 0 ? 1 : 0);
    if (!best || score > best.score) best = { score, folder: b.folder };
  }
  return best?.folder ?? null;
}

async function bookmarkIndex(userId: string) {
  const hit = bookmarkIndexCache.get(userId);
  if (hit && Date.now() - hit.at < CATEGORY_TTL_MS) return hit.byDomain;
  const rows = (await prisma.bookmark.findMany({
    where: { userId, deletedAt: null, folderId: { not: null } },
    select: { url: true, folder: { select: { name: true } } },
  })).flatMap((b) => (b.folder ? [{ url: b.url, folder: b.folder.name }] : []));
  const byDomain = new Map<string, IndexedBookmark[]>();
  for (const b of rows) {
    const host = hostOf(b.url);
    if (!host) continue;
    const rec = { host, folder: b.folder, segs: segmentsOf(b.url) };
    const key = registeredDomain(host);
    const list = byDomain.get(key);
    if (list) list.push(rec); else byDomain.set(key, [rec]);
  }
  bookmarkIndexCache.set(userId, { at: Date.now(), byDomain });
  return byDomain;
}

async function computeCategories(userId: string, sources?: (Categorized & { id: string; url: string })[]) {
  const all = sources ?? await prisma.watchSource.findMany({ where: { userId }, select: { id: true, url: true, category: true, ...WITH_FOLDER } });
  // Padre del sito: la fonte con categoria propria e indirizzo più corto (di solito la home)
  const parent = new Map<string, { url: string; category: string }>();
  for (const s of all) {
    const own = categoryOf(s);
    const site = hostOf(s.url);
    if (!own || !site) continue;
    const cur = parent.get(site);
    if (!cur || s.url.length < cur.url.length) parent.set(site, { url: s.url, category: own });
  }
  const byDomain = await bookmarkIndex(userId);
  const map = new Map(all.map((s) => {
    const site = hostOf(s.url);
    return [s.id, categoryOf(s) ?? (site ? parent.get(site)?.category : undefined) ?? indexedFolder(s.url, byDomain) ?? null] as const;
  }));
  categoryCache.set(userId, { at: Date.now(), map });
  return map;
}

/**
 * Categoria di ciascuna fonte dell'utente (id -> categoria), con l'eredità dal padre del sito.
 * Un clic di categoria la chiedeva due o tre volte: la seconda arriva dalla cache, e le chiamate
 * partite insieme condividono lo stesso calcolo.
 */
async function resolveCategories(userId: string, sources?: (Categorized & { id: string; url: string })[]) {
  const hit = categoryCache.get(userId);
  if (hit && Date.now() - hit.at < CATEGORY_TTL_MS) return hit.map;
  if (!sources) {
    const pending = categoryInflight.get(userId);
    if (pending) return pending;
    const run = computeCategories(userId).finally(() => categoryInflight.delete(userId));
    categoryInflight.set(userId, run);
    return run;
  }
  return computeCategories(userId, sources);
}

/** Dominio registrato (ultime due parti): rss.arxiv.org e arxiv.org sono lo stesso sito. */
function registeredDomain(host: string): string {
  return host.split('.').slice(-2).join('.');
}

function segmentsOf(url: string): Set<string> {
  try { return new Set(new URL(url).pathname.toLowerCase().split('/').filter(Boolean)); } catch { return new Set(); }
}

/**
 * Cartella del segnalibro più vicino a un indirizzo, tra quelli dello stesso sito:
 * prima lo stesso host, poi più parti dell'indirizzo in comune, poi la home del sito.
 * Es. openai.com/news/rss.xml -> il segnalibro openai.com/news/.
 */
export function closestBookmarkFolder(url: string, bookmarks: { url: string; folder: string }[]): string | null {
  return closestBookmark(url, bookmarks)?.folder ?? null;
}

/** Segnalibro più vicino a un indirizzo tra quelli dello stesso sito (stessi criteri di closestBookmarkFolder). */
export function closestBookmark<T extends { url: string }>(url: string, bookmarks: T[]): T | null {
  const host = hostOf(url);
  if (!host) return null;
  const segs = segmentsOf(url);
  let best: { score: number; bookmark: T } | null = null;
  for (const b of bookmarks) {
    const bHost = hostOf(b.url);
    if (!bHost || registeredDomain(bHost) !== registeredDomain(host)) continue;
    const bSegs = segmentsOf(b.url);
    const shared = [...bSegs].filter((x) => segs.has(x)).length;
    const score = (bHost === host ? 1000 : 0) + shared * 10 + (bSegs.size === 0 ? 1 : 0);
    if (!best || score > best.score) best = { score, bookmark: b };
  }
  return best?.bookmark ?? null;
}

/** La fonte come la vede il frontend: categoria ricavata, senza il segnalibro incluso per leggerla. */
function withCategory<T extends Categorized & { id: string }>(s: T, categories: Map<string, string | null>) {
  const { bookmark: _bookmark, ...rest } = s;
  return { ...rest, category: categories.get(s.id) ?? categoryOf(s) };
}

/** Tipo della fonte per gli interruttori degli aggiornamenti: i canali YouTube a parte. */
export function sourceType(s: { url: string; kind: string }): (typeof SOURCE_TYPES)[number] {
  if (/^(www\.|m\.)?(youtube\.com|youtu\.be)$/.test(hostOf(s.url))) return 'YOUTUBE';
  return s.kind === 'FORUM' ? 'FORUM' : 'SITE';
}

/** Chiavi spente dall'utente: il tipo ovunque ("FORUM") o in una categoria ("FORUM|Militare"). */
export async function hiddenKinds(userId: string): Promise<Set<string>> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { watchHiddenKinds: true } });
  return new Set(user?.watchHiddenKinds ?? []);
}

export async function setHiddenKinds(kinds: string[], userId: string) {
  const unique = [...new Set(kinds)];
  await prisma.user.update({ where: { id: userId }, data: { watchHiddenKinds: unique } });
  return { kinds: unique };
}

/** La fonte è di un tipo spento, ovunque o nella sua categoria. */
export function isTypeOff(off: Set<string>, type: string, category: string | null): boolean {
  return off.has(type) || (category !== null && off.has(`${type}|${category}`));
}

/** Id delle fonti di un tipo spento: i loro aggiornamenti non si vedono (tranne aprendo la fonte). */
async function offSourceIds(userId: string): Promise<string[]> {
  const off = await hiddenKinds(userId);
  if (off.size === 0) return [];
  const [sources, categories] = await Promise.all([
    prisma.watchSource.findMany({ where: { userId }, select: { id: true, url: true, kind: true } }),
    resolveCategories(userId),
  ]);
  return sources.filter((s) => isTypeOff(off, sourceType(s), categories.get(s.id) ?? null)).map((s) => s.id);
}

export async function listSources(userId: string, revealHidden = false) {
  const sources = await prisma.watchSource.findMany({
    where: { userId },
    include: WITH_FOLDER,
    orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
  });
  const [categories, hidden, off, secret] = await Promise.all([resolveCategories(userId, sources), hiddenCategories(userId), hiddenKinds(userId), hiddenSectionNames(userId)]);
  return sources
    // Fonti di sezioni nascoste: fuori da ovunque finché non si sblocca col PIN
    .filter((s) => revealHidden || !isInHiddenSection(categories.get(s.id), secret))
    .map((s) => {
      const src = withCategory(s, categories);
      const type = sourceType(s);
      return { ...src, unreadCount: s.unreadCount, hiddenFromAll: !!src.category && hidden.has(src.category), hidden: !!src.category && secret.has(src.category), sourceType: type, typeOff: isTypeOff(off, type, src.category) };
    });
}

/** La categoria risolta appartiene a una sezione nascosta? */
function isInHiddenSection(category: string | null | undefined, hiddenNames: Set<string>): boolean {
  return !!category && hiddenNames.has(category);
}

/** Schede per categoria nella rivista intera, dove l'utente le ha scelte. */
async function categoryAllLimits(userId: string): Promise<Map<string, number>> {
  const rows = await prisma.watchCategory.findMany({ where: { userId, allLimit: { not: null } }, select: { name: true, allLimit: true } });
  return new Map(rows.map((r) => [r.name, r.allLimit as number]));
}

/** Quante schede mostra la categoria in «Tutti» (null = quantità predefinita). */
export async function setCategoryAllLimit(name: string, limit: number | null, userId: string) {
  await prisma.watchCategory.upsert({
    where: { userId_name: { userId, name } },
    create: { userId, name, allLimit: limit },
    update: { allLimit: limit },
  });
  return { name, allLimit: limit };
}

/** Categorie escluse dalla vista "Tutti". */
async function hiddenCategories(userId: string): Promise<Set<string>> {
  const rows = await prisma.watchCategory.findMany({ where: { userId, hiddenFromAll: true }, select: { name: true } });
  return new Set(rows.map((r) => r.name));
}

/** Esclude (o riammette) una categoria dalla vista "Tutti": i suoi aggiornamenti restano nella categoria. */
export async function setCategoryHidden(name: string, hidden: boolean, userId: string) {
  await prisma.watchCategory.upsert({
    where: { userId_name: { userId, name } },
    create: { userId, name, hiddenFromAll: hidden },
    update: { hiddenFromAll: hidden },
  });
  return { name, hiddenFromAll: hidden };
}

// ── Sezioni nascoste (protette da PIN) ──────────────────────────────────────────

/** id delle fonti che finiscono in una sezione nascosta (vuoto se sbloccato o nessuna sezione nascosta). */
async function hiddenSourceIds(userId: string, revealHidden: boolean): Promise<string[]> {
  if (revealHidden) return [];
  const names = await hiddenSectionNames(userId);
  if (names.size === 0) return [];
  const categories = await resolveCategories(userId);
  const ids: string[] = [];
  for (const [id, cat] of categories) if (isInHiddenSection(cat, names)) ids.push(id);
  return ids;
}

/** Chip di ricerca, senza quelle delle sezioni nascoste ancora bloccate. */
export async function searchChips(userId: string, revealHidden = false) {
  return listSearchChips(userId, await hiddenSourceIds(userId, revealHidden));
}

/** Marca (o smarca) una categoria come sezione nascosta. Richiede un PIN già impostato. */
export async function setCategoryHiddenSection(name: string, hidden: boolean, userId: string) {
  if (hidden) {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { hiddenPinHash: true } });
    if (!user?.hiddenPinHash) throw new AppError(409, 'Imposta prima un PIN per le sezioni nascoste');
  }
  await prisma.watchCategory.upsert({
    where: { userId_name: { userId, name } },
    create: { userId, name, hidden },
    update: { hidden },
  });
  return { name, hidden };
}

const PIN_UNLOCK_TTL = '8h';

/** Stato per il frontend: se c'è un PIN e se esiste almeno una sezione nascosta. */
export async function hiddenStatus(userId: string) {
  const [user, names] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { hiddenPinHash: true } }),
    hiddenSectionNames(userId),
  ]);
  return { hasPin: !!user?.hiddenPinHash, hiddenCategories: [...names] };
}

/** Imposta o cambia il PIN. Se ne esiste già uno, serve quello attuale. */
export async function setHiddenPin(userId: string, dto: { pin: string; currentPin?: string }) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { hiddenPinHash: true } });
  if (user?.hiddenPinHash) {
    const ok = dto.currentPin ? await bcrypt.compare(dto.currentPin, user.hiddenPinHash) : false;
    if (!ok) throw new AppError(403, 'PIN attuale errato');
  }
  await prisma.user.update({ where: { id: userId }, data: { hiddenPinHash: await bcrypt.hash(dto.pin, 10) } });
  return { ok: true };
}

/** Verifica il PIN e, se giusto, rilascia un token di sblocco per la sessione. */
export async function unlockHidden(userId: string, pin: string) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { hiddenPinHash: true } });
  if (!user?.hiddenPinHash) throw new AppError(409, 'Nessun PIN impostato');
  if (!(await bcrypt.compare(pin, user.hiddenPinHash))) throw new AppError(403, 'PIN errato');
  const token = jwt.sign({ sub: userId, scope: 'hidden' }, config.JWT_SECRET, { expiresIn: PIN_UNLOCK_TTL });
  return { token };
}

export async function createSource(dto: CreateSourceDto, userId: string) {
  if (dto.bookmarkId) {
    const bm = await prisma.bookmark.findFirst({ where: { id: dto.bookmarkId, userId, deletedAt: null } });
    if (!bm) throw new AppError(404, 'Segnalibro non trovato');
  }
  // Le nuove fonti vanno in fondo all'ordine personalizzato
  const last = await prisma.watchSource.aggregate({ where: { userId }, _max: { position: true } });
  const created = await prisma.watchSource.create({
    include: WITH_FOLDER,
    data: {
      userId,
      position: (last._max.position ?? -1) + 1,
      category: dto.category ?? null,
      delivery: dto.delivery,
      fetcher: dto.fetcher,
      name: dto.name,
      url: dto.url,
      kind: dto.kind,
      mode: dto.thread ? 'THREAD' : dto.feedUrl ? 'FEED' : 'AREA',
      selector: dto.selector,
      feedUrl: dto.feedUrl,
      filter: dto.filter,
      intervalMinutes: dto.intervalMinutes,
      currentIntervalMinutes: dto.intervalMinutes,
      bookmarkId: dto.bookmarkId,
    },
  });
  forgetWatchCaches(userId);
  return withCategory(created, await resolveCategories(userId));
}

export async function updateSource(id: string, dto: UpdateSourceDto, userId: string) {
  const source = await assertSource(id, userId);
  const reactivated = dto.isActive === true && !source.isActive;
  const { thread, ...fields } = dto;

  // Nuovo bersaglio (pagina, area, feed o discussione)
  const target = thread
    ? { mode: 'THREAD' as const, selector: null, feedUrl: null }
    : dto.feedUrl
      ? { mode: 'FEED' as const, selector: null, feedUrl: dto.feedUrl }
      : dto.selector
        ? { mode: 'AREA' as const, selector: dto.selector, feedUrl: null }
        : null;
  const retargeted =
    (dto.url !== undefined && dto.url !== source.url) ||
    (target !== null && (target.mode !== source.mode || target.selector !== source.selector || target.feedUrl !== source.feedUrl));
  // Cambiare bersaglio o filtro equivale a ripartire: si ricontrolla subito
  const reconfigured = retargeted
    || (dto.filter !== undefined && dto.filter !== source.filter)
    || (dto.fetcher !== undefined && dto.fetcher !== source.fetcher);

  const updated = await prisma.watchSource.update({
    where: { id },
    include: WITH_FOLDER,
    data: {
      ...fields,
      ...target,
      ...(dto.intervalMinutes !== undefined && { currentIntervalMinutes: dto.intervalMinutes }),
      // Con un bersaglio nuovo il prossimo controllo fa da punto di partenza: ciò che c'è già non è una novità
      ...(retargeted && { lastCheckedAt: null, status: 'PENDING' as const }),
      ...((reactivated || reconfigured) && { failCount: 0, lastError: null, nextCheckAt: new Date() }),
    },
  });
  forgetWatchCaches(userId);
  return withCategory(updated, await resolveCategories(userId));
}

/** Salva l'ordine personalizzato: gli id non elencati finiscono in coda, nel loro ordine attuale. */
export async function reorderSources(ids: string[], userId: string) {
  const sources = await prisma.watchSource.findMany({
    where: { userId },
    select: { id: true },
    orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
  });
  const own = new Set(sources.map((s) => s.id));
  const listed = [...new Set(ids.filter((id) => own.has(id)))];
  const rest = sources.map((s) => s.id).filter((id) => !listed.includes(id));
  const order = [...listed, ...rest];
  await prisma.$transaction(order.map((id, position) => prisma.watchSource.update({ where: { id }, data: { position } })));
  forgetWatchCaches(userId);
  return listSources(userId);
}

/**
 * Ordine delle categorie scelto dall'utente. Non ha una tabella sua: riscrive le posizioni delle
 * fonti (come il trascinamento nella colonna Fonti), così Lista, Rivista e Panoramica restano allineate.
 * Le categorie non elencate (sezioni nascoste ancora bloccate) restano dove sono.
 */
export async function reorderCategories(names: string[], userId: string) {
  const sources = await prisma.watchSource.findMany({
    where: { userId },
    include: WITH_FOLDER,
    orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
  });
  const categories = await resolveCategories(userId, sources);
  const categoryOf = (s: { id: string }) => categories.get(s.id) ?? null;
  const current = [...new Set(sources.map(categoryOf).filter((c): c is string => c !== null))];
  const order = mergeCategoryOrder(current, names);
  const ids = positionsFor(sources, categoryOf, order);
  if (ids.length > 0) {
    await prisma.$executeRaw`
      UPDATE "WatchSource" AS s SET position = (o.pos - 1)::int
      FROM unnest(${ids}::text[]) WITH ORDINALITY AS o(id, pos)
      WHERE s.id = o.id AND s."userId" = ${userId} AND s.position <> (o.pos - 1)::int`;
  }
  forgetWatchCaches(userId);
  return { categories: order };
}

/** Rinomina una categoria su tutte le fonti dell'utente; con "to" null la toglie. */
export async function renameCategory(from: string, to: string | null, userId: string) {
  const { count } = await prisma.watchSource.updateMany({ where: { userId, category: from }, data: { category: to } });
  // Fonti nella categoria per la cartella del segnalibro: il nuovo nome lo ricevono a mano
  // (togliere la categoria non basta: tornerebbero nella cartella)
  const fromFolder = to === null ? { count: 0 } : await prisma.watchSource.updateMany({
    where: { userId, category: null, bookmark: { deletedAt: null, folder: { name: from } } },
    data: { category: to },
  });
  // Le preferenze seguono il nome: unendo due categorie, basta che una sia esclusa da "Tutti"
  const pref = await prisma.watchCategory.findUnique({ where: { userId_name: { userId, name: from } } });
  if (pref) {
    await prisma.watchCategory.delete({ where: { userId_name: { userId, name: from } } });
    if (to !== null && pref.hiddenFromAll) await setCategoryHidden(to, true, userId);
    if (to !== null && pref.allLimit !== null) await setCategoryAllLimit(to, pref.allLimit, userId);
  }
  forgetWatchCaches(userId);
  return { updated: count + fromFolder.count };
}

export async function deleteSource(id: string, userId: string) {
  await assertSource(id, userId);
  await prisma.watchSource.delete({ where: { id } });
  forgetWatchCaches(userId);
}

/** Elimina del tutto una categoria: cancella le fonti che vi appartengono — sia per
 *  categoria esplicita, sia derivate dal nome della cartella del segnalibro (come
 *  categoryOf) — e con esse, a cascata, i loro aggiornamenti. Rimuove anche le
 *  preferenze della categoria. */
export async function deleteCategory(name: string, userId: string) {
  const sources = await prisma.watchSource.findMany({
    where: {
      userId,
      OR: [
        { category: name },
        { category: null, bookmark: { deletedAt: null, folder: { name } } },
      ],
    },
    select: { id: true },
  });
  const ids = sources.map((s) => s.id);
  const deletedSources = await prisma.$transaction(async (tx) => {
    const del = ids.length
      ? await tx.watchSource.deleteMany({ where: { id: { in: ids }, userId } })
      : { count: 0 };
    await tx.watchCategory.deleteMany({ where: { userId, name } });
    return del.count;
  });
  forgetWatchCaches(userId);
  return { deletedSources };
}

/** Chiede un controllo al prossimo tick (entro un minuto). */
export async function checkNow(id: string, userId: string) {
  await assertSource(id, userId);
  return prisma.watchSource.update({ where: { id }, data: { nextCheckAt: new Date() } });
}

/**
 * Sincronizza ora tutte le fonti attive: quelle del server vanno subito in coda al worker
 * (stesso jobId del tick, che così non le ripete), quelle dell'estensione tornano
 * disponibili ai browser collegati, che le prendono alla prossima richiesta (entro un minuto).
 */
export async function syncAll(userId: string) {
  const now = new Date();
  const sources = await prisma.watchSource.findMany({
    where: { userId, isActive: true },
    select: { id: true, fetcher: true, currentIntervalMinutes: true, category: true },
  });
  // Anche le fonti che il server ha passato al browser (verifica anti-bot): le controlla l'estensione
  const handed = new Set(await handedOff());
  const byBrowser = (s: { id: string; fetcher: string }) => s.fetcher === 'EXTENSION' || handed.has(s.id);
  const server = sources.filter((s) => !byBrowser(s));
  const browser = sources.filter(byBrowser);
  await prisma.$transaction([
    ...server.map((s) =>
      prisma.watchSource.update({ where: { id: s.id }, data: { nextCheckAt: new Date(now.getTime() + s.currentIntervalMinutes * 60_000) } }),
    ),
    ...(browser.length ? [prisma.watchSource.updateMany({ where: { id: { in: browser.map((s) => s.id) } }, data: { nextCheckAt: now } })] : []),
  ]);
  const slot = Math.floor(now.getTime() / 60_000);
  const toJob = (s: { id: string }) => ({
    name: 'check',
    data: { type: 'check' as const, sourceId: s.id },
    opts: { jobId: `check-${s.id}-${slot}`, removeOnComplete: true, removeOnFail: 100 },
  });
  // Le fonti SERVER della sezione adulti vanno sulla corsia dedicata, le altre su quella principale
  const adultServer = server.filter((s) => s.category === ADULT_CATEGORY);
  const mainServer = server.filter((s) => s.category !== ADULT_CATEGORY);
  if (mainServer.length) await watchQueue.addBulk(mainServer.map(toJob));
  if (adultServer.length) await watchAdultQueue.addBulk(adultServer.map(toJob));
  // Ogni browser collegato riprova anche le fonti dove aveva trovato la verifica anti-bot
  forgetFailures(browser.map((s) => s.id));
  return { server: server.length, browser: browser.length };
}

export async function listChecks(id: string, userId: string) {
  await assertSource(id, userId);
  return prisma.watchCheck.findMany({ where: { sourceId: id }, orderBy: { startedAt: 'desc' }, take: 20 });
}

// ─────────────────────────────────────────────────────────────────────────────
// Elementi
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Fonti selezionate da un filtro di elenco: una fonte, un sito o una categoria ("-" = senza categoria).
 * Senza filtro valgono tutte, tranne quelle delle categorie escluse da "Tutti".
 */
async function scopeFor(userId: string, f: { sourceId?: string; domain?: string; category?: string }, revealHidden = false): Promise<Prisma.WatchItemWhereInput> {
  const secret = await hiddenSourceIds(userId, revealHidden);
  // Una fonte aperta si vede sempre, anche se il suo tipo è spento; ma non se è in una sezione nascosta non sbloccata
  if (f.sourceId) return secret.includes(f.sourceId) ? { id: { in: [] } } : { sourceId: f.sourceId };
  const [scope, off] = await Promise.all([listScope(userId, f), offSourceIds(userId)]);
  const exclude = secret.length ? [...new Set([...off, ...secret])] : off;
  return exclude.length === 0 ? scope : { AND: [scope, { sourceId: { notIn: exclude } }] };
}

async function listScope(userId: string, f: { domain?: string; category?: string }): Promise<Prisma.WatchItemWhereInput> {
  if (f.domain) return { sourceId: { in: await sourceIdsForDomain(userId, f.domain) } };
  if (f.category) {
    const categories = await resolveCategories(userId);
    const wanted = f.category === '-' ? null : f.category;
    return { sourceId: { in: [...categories].filter(([, c]) => c === wanted).map(([id]) => id) } };
  }
  // "Tutti": senza le categorie escluse
  const hidden = await hiddenCategories(userId);
  if (hidden.size === 0) return {};
  const categories = await resolveCategories(userId);
  return { sourceId: { notIn: [...categories].filter(([, c]) => c !== null && hidden.has(c)).map(([id]) => id) } };
}

/** Id delle fonti dell'utente che appartengono al sito (host senza www). */
async function sourceIdsForDomain(userId: string, domain: string): Promise<string[]> {
  const target = domain.toLowerCase().replace(/^www\./, '');
  const sources = await prisma.watchSource.findMany({ where: { userId }, select: { id: true, url: true } });
  return sources.filter((s) => hostOf(s.url) === target).map((s) => s.id);
}

function hostOf(url: string): string {
  try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; }
}

const listCountCache = new Map<string, { at: number; total: number }>();
const LIST_COUNT_TTL_MS = 20_000;

/** Conteggio della lista senza ricerca: si ripete a ogni clic e a ogni minuto. */
function listCountKey(userId: string, dto: ListItemsDto, revealHidden: boolean): string | null {
  // Ricerca, chip e filtro stella: il totale si ricalcola (la stella cambia quando si vuole)
  if (dto.q || dto.tagId || dto.mustRead) return null;
  return [userId, dto.sourceId ?? '', dto.domain ?? '', dto.category ?? '', dto.unread === undefined ? '' : dto.unread ? '1' : '0', revealHidden ? '1' : '0'].join('|');
}

export async function listItems(dto: ListItemsDto, userId: string, revealHidden = false) {
  const base = {
    userId,
    isHidden: false,
    // La ricerca resta dentro la fonte, il sito o la categoria selezionata
    ...(await scopeFor(userId, dto, revealHidden)),
    ...(dto.unread !== undefined && { isRead: !dto.unread }),
    ...(dto.mustRead && { source: { mustRead: true } }),
  };
  let where: Prisma.WatchItemWhereInput = base;
  let search: { complete: boolean; terms: string[][]; concepts: string[][] } | undefined;
  // Chip: si cerca la parola del tag e si aggiungono gli articoli taggati a mano
  const chip = dto.tagId ? await chipSearch(dto.tagId, userId) : undefined;
  const q = dto.q ?? chip?.name;
  if (q) {
    // Tra virgolette vale solo il testo scritto. I concetti comprendono già la traduzione inglese
    const exact = hasQuotes(q);
    const concepts = exact || dto.expand === false ? null : await expandQuery(q);
    const match = await findMatches(prisma, userId, q, exact || concepts ? undefined : dto.qAlt, concepts ?? undefined);
    const inScope = match.ids.size === 0 ? [] : (await prisma.watchItem.findMany({
      where: { ...base, id: { in: [...match.ids.keys()] } },
      select: { id: true },
    })).map((r) => r.id);
    const tier = bestTier(match.ids, inScope);
    // Chip: gli articoli che corrispondono al tag (anche parziali, es. tag di più parole dove nessun
    // titolo le ha tutte) più quelli taggati a mano. Senza il fallback una chip multi-parola non
    // trovava nulla a parte gli articoli già taggati.
    const ids = chip ? [...new Set([...tier.ids, ...chip.tagged])] : tier.ids;
    where = { ...base, id: { in: ids } };
    search = { complete: tier.complete || !!chip, terms: match.terms, concepts: concepts ?? [] };
  }
  const countKey = listCountKey(userId, dto, revealHidden);
  const hit = countKey ? listCountCache.get(countKey) : undefined;
  const countPromise = hit && Date.now() - hit.at < LIST_COUNT_TTL_MS
    ? Promise.resolve(hit.total)
    : prisma.watchItem.count({ where }).then((n) => {
        if (countKey) listCountCache.set(countKey, { at: Date.now(), total: n });
        return n;
      });
  const [rows, total] = await Promise.all([
    prisma.watchItem.findMany({
      where,
      orderBy: [{ listedAt: 'desc' }, { id: 'desc' }],
      skip: (dto.page - 1) * dto.limit,
      take: dto.limit,
      include: { source: { select: { id: true, name: true, kind: true, mode: true, delivery: true } }, ...TAG_SELECT },
    }),
    countPromise,
  ]);
  const data = rows.map(flatTags);
  return { data, meta: { page: dto.page, limit: dto.limit, total, totalPages: Math.ceil(total / dto.limit), ...(search && { search }) } };
}

// ─────────────────────────────────────────────────────────────────────────────
// Rivista
// ─────────────────────────────────────────────────────────────────────────────

const IMAGE_TIMEOUT_MS = 45_000;
const ITEM_SOURCE = { source: { select: { id: true, name: true, kind: true, mode: true, delivery: true } }, ...TAG_SELECT } as const;

interface MagazineRow { id: string; sourceId: string; key: string; title: string; listedAt: Date; vol: number; fresh: number }

/**
 * Volume degli ultimi 7 giorni e non letti del periodo, per fonte.
 * Il volume usa WatchItem_source_listed_idx (una pagina per fonte). I non letti usano
 * l'indice parziale per data. Insieme stanno sotto i 100 ms; l'aggregato sulla tabella intera no.
 */
async function magazineStats(
  userId: string,
  days: number,
  sourceIds: string[],
): Promise<{ sourceId: string; vol: number; fresh: number }[]> {
  if (sourceIds.length === 0) return [];
  const [vols, fresh] = await Promise.all([
    prisma.$queryRaw<{ sourceId: string; vol: number }[]>(Prisma.sql`
      SELECT s.id AS "sourceId", c.vol
      FROM unnest(${sourceIds}::text[]) AS s(id)
      JOIN LATERAL (
        SELECT count(*)::int AS vol
        FROM "WatchItem"
        WHERE "sourceId" = s.id
          AND NOT "isHidden"
          AND "listedAt" > now() - interval '7 days'
          AND "listedAt" <= now()
      ) c ON true
      WHERE c.vol > 0`),
    prisma.$queryRaw<{ sourceId: string; fresh: number }[]>(Prisma.sql`
      SELECT "sourceId", count(*)::int AS fresh
      FROM "WatchItem"
      WHERE "userId" = ${userId}
        AND NOT "isRead" AND NOT "isHidden"
        AND "listedAt" >= now() - make_interval(days => ${days}::int)
        AND "listedAt" <= now()
        AND "sourceId" = ANY(${sourceIds}::text[])
      GROUP BY "sourceId"`),
  ]);
  const byId = new Map<string, { sourceId: string; vol: number; fresh: number }>();
  for (const v of vols) byId.set(v.sourceId, { sourceId: v.sourceId, vol: Number(v.vol), fresh: 0 });
  for (const f of fresh) {
    const n = Number(f.fresh);
    const row = byId.get(f.sourceId);
    if (row) row.fresh = n;
    else byId.set(f.sourceId, { sourceId: f.sourceId, vol: 0, fresh: n });
  }
  return [...byId.values()];
}

/**
 * Rivista: gli aggiornamenti non letti del periodo, pochi per fonte e divisi per categoria.
 * Restano fuori le fonti spente, le categorie escluse da "Tutti" e i tipi di fonte spenti.
 * Con una ricerca (q) al posto dei non letti ci sono gli elementi trovati del periodo, letti
 * compresi, e i conteggi (sezioni, argomenti, fonti) sono dei risultati.
 */
// ── Da non perdere ───────────────────────────────────────────────────────────
// La Rivista dice quali fonti hanno la stella; con mustRead=true mostra solo quelle (filtro).

/** Id delle fonti "da non perdere" (stella), per Rivista, Paper e Lista. */
export async function mustReadSourceIds(userId: string): Promise<string[]> {
  return (await prisma.watchSource.findMany({ where: { userId, mustRead: true }, select: { id: true } })).map((s) => s.id);
}

export async function magazine(dto: MagazineDto, userId: string, revealHidden = false) {
  const [res, mustReadSources] = await Promise.all([magazineCore(dto, userId, revealHidden), mustReadSourceIds(userId)]);
  return { ...res, mustReadSources };
}

async function magazineCore(dto: MagazineDto, userId: string, revealHidden = false) {
  const cachedSources = magSourceCache.get(userId);
  const [all, hidden, off, secret] = await Promise.all([
    cachedSources && Date.now() - cachedSources.at < MAG_SOURCE_TTL_MS
      ? Promise.resolve(cachedSources.rows)
      : magazineSourceRows(userId).then((rows) => {
          magSourceCache.set(userId, { at: Date.now(), rows });
          return rows;
        }),
    hiddenCategories(userId),
    hiddenKinds(userId),
    hiddenSectionNames(userId),
  ]);
  const [categories, allLimits] = await Promise.all([resolveCategories(userId, all), categoryAllLimits(userId)]);
  const wanted = dto.category === undefined ? undefined : dto.category === '-' ? null : dto.category;
  // Tutte le fonti accese; fuori le sezioni nascoste finché non si sblocca col PIN
  const visible = all.filter((s) => s.isActive
    && !isTypeOff(off, sourceType(s), categories.get(s.id) ?? null)
    && (revealHidden || !isInHiddenSection(categories.get(s.id), secret)));
  // Filtro stella: articoli solo dalle fonti da non perdere; le categorie restano tutte (da visible)
  const eligible = dto.mustRead ? visible.filter((s) => s.mustRead) : visible;
  const empty = { days: dto.days, topics: [] as never[], sections: [] as never[] };
  if (visible.length === 0) return empty;

  // picks: i più recenti non letti del periodo, uno spicchio di indice per fonte
  // (WatchItem_source_unread_listed_idx). La finestra su tutti i non letti ordinava
  // ~165k righe e le scriveva su disco. In ricerca l'insieme è già ristretto agli id trovati.
  // counts: volume 7 giorni e non letti del periodo, per ordinare le fonti e i totali.
  const sourceIds = eligible.map((s) => s.id);
  // Una categoria aperta non rilegge gli articoli di tutte le altre
  const pickIds = wanted === undefined
    ? sourceIds
    : eligible.filter((s) => (categories.get(s.id) ?? null) === wanted).map((s) => s.id);
  const periodOf = (ids: string[]) => Prisma.sql`"userId" = ${userId} AND NOT "isHidden"
    AND "listedAt" >= now() - make_interval(days => ${dto.days}::int) AND "listedAt" <= now()
    AND "sourceId" = ANY(${ids}::text[])`;
  const inPeriod = periodOf(sourceIds);
  const pickPeriod = periodOf(pickIds);

  // Ricerca: gli elementi trovati, ristretti alle fonti visibili e al periodo; se qualcuno ha
  // tutte le parole restano solo quelli (come nella lista degli aggiornamenti)
  let search: { complete: boolean; terms: string[][]; concepts: string[][]; ids: string[]; hits: Map<string, number> } | undefined;
  const chip = dto.tagId ? await chipSearch(dto.tagId, userId) : undefined;
  const q = dto.q ?? chip?.name;
  if (q) {
    const exact = hasQuotes(q);
    const concepts = exact ? null : await expandQuery(q);
    const match = await findMatches(prisma, userId, q, exact || concepts ? undefined : dto.qAlt, concepts ?? undefined);
    // Con una chip contano anche gli articoli taggati a mano, pure senza la parola nel titolo
    const candidates = [...new Set([...match.ids.keys(), ...(chip?.tagged ?? [])])];
    const found = candidates.length === 0 ? [] : await prisma.$queryRaw<{ id: string; sourceId: string }[]>(Prisma.sql`
      SELECT id, "sourceId" FROM "WatchItem" WHERE ${inPeriod} AND id = ANY(${candidates}::text[])`);
    const tagged = new Set(chip?.tagged ?? []);
    const tier = bestTier(match.ids, found.map((r) => r.id).filter((id) => match.ids.has(id)));
    // Chip: gli articoli che corrispondono al tag (anche parziali) più i taggati a mano; vedi listItems.
    const kept = new Set([...tier.ids, ...found.map((r) => r.id).filter((id) => tagged.has(id))]);
    // Risultati per fonte: diventano i conteggi della rivista al posto dei non letti
    const hits = new Map<string, number>();
    for (const r of found) if (kept.has(r.id)) hits.set(r.sourceId, (hits.get(r.sourceId) ?? 0) + 1);
    search = { complete: tier.complete || !!chip, terms: match.terms, concepts: concepts ?? [], ids: [...kept], hits };
  }
  // In evidenza: le storie (stesso fatto da più fonti) ordinate per importanza; non con la ricerca
  const stories = dto.order === 'stories' && !search;
  const statKey = `${userId}|${dto.days}|${revealHidden ? 1 : 0}|${sourceIds.length}|${sourceIds[0] ?? ''}|${sourceIds[sourceIds.length - 1] ?? ''}`;
  const statHit = magStatCache.get(statKey);
  const [picks, counts] = await Promise.all([
    pickIds.length === 0 ? Promise.resolve([]) : search
      ? prisma.$queryRaw<Omit<MagazineRow, 'vol' | 'fresh'>[]>(Prisma.sql`
        SELECT id, "sourceId", key, title, "listedAt" FROM (
          SELECT id, "sourceId", key, title, "listedAt",
            row_number() OVER (PARTITION BY "sourceId" ORDER BY "listedAt" DESC, id DESC) AS rn
          FROM "WatchItem"
          WHERE ${pickPeriod} AND id = ANY(${search.ids}::text[])
        ) t WHERE rn <= ${dto.perSource}::int`)
      : prisma.$queryRaw<Omit<MagazineRow, 'vol' | 'fresh'>[]>(Prisma.sql`
        SELECT w.id, s.id AS "sourceId", w.key, w.title, w."listedAt"${stories ? Prisma.sql`, w.url, w."titleIt"` : Prisma.empty}
        FROM unnest(${pickIds}::text[]) AS s(id)
        JOIN LATERAL (
          SELECT id, key, title, "listedAt"${stories ? Prisma.sql`, url, "titleIt"` : Prisma.empty}
          FROM "WatchItem"
          WHERE "sourceId" = s.id
            AND "userId" = ${userId}
            AND NOT "isHidden" AND NOT "isRead"
            AND "listedAt" >= now() - make_interval(days => ${dto.days}::int)
            AND "listedAt" <= now()
          ORDER BY "listedAt" DESC, id DESC
          LIMIT ${dto.perSource}::int
        ) w ON true`),
    statHit && Date.now() - statHit.at < MAG_STAT_TTL_MS
      ? Promise.resolve(statHit.rows)
      : magazineStats(userId, dto.days, sourceIds).then((rows) => {
          magStatCache.set(statKey, { at: Date.now(), rows });
          return rows;
        }),
  ]);
  const bySource = new Map(counts.map((c) => [c.sourceId, c]));
  // fresh: i non letti del periodo della fonte, o con la ricerca i suoi risultati
  const freshOf = (sourceId: string) => (search ? search.hits.get(sourceId) ?? 0 : bySource.get(sourceId)?.fresh ?? 0);
  const rows: MagazineRow[] = picks.map((p) => ({ ...p, vol: bySource.get(p.sourceId)?.vol ?? 0, fresh: freshOf(p.sourceId) }));

  // Sezioni nell'ordine della colonna Fonti (prima posizione tra le fonti della categoria), "senza categoria" in fondo
  const order = new Map<string | null, number>();
  for (const s of visible) {
    const cat = categories.get(s.id) ?? null;
    order.set(cat, Math.min(order.get(cat) ?? Infinity, s.position));
  }
  const byCategory = new Map<string | null, MagazineRow[]>();
  for (const r of rows) {
    const cat = categories.get(r.sourceId) ?? null;
    const list = byCategory.get(cat);
    if (list) list.push(r); else byCategory.set(cat, [r]);
  }
  const inOrder = (a: string | null, b: string | null) => (a === null ? 1 : 0) - (b === null ? 1 : 0)
    || (order.get(a) ?? 0) - (order.get(b) ?? 0)
    || (a ?? '').localeCompare(b ?? '', 'it');
  const totalOf = (list: MagazineRow[]) => [...new Map(list.map((r) => [r.sourceId, r.fresh])).values()].reduce((a, b) => a + b, 0);
  // Argomenti: tutte le categorie con fonti accese, anche senza novità nel periodo o escluse da "Tutti"
  // Totali da tutte le fonti (non dagli articoli letti): aprendo una categoria si leggono solo i suoi,
  // e le altre pillole risultavano vuote, "spente"
  const totalByCategory = new Map<string | null, number>();
  for (const src of eligible) {
    const cat = categories.get(src.id) ?? null;
    totalByCategory.set(cat, (totalByCategory.get(cat) ?? 0) + freshOf(src.id));
  }
  const topics = [...order.keys()].sort(inOrder).map((category) => ({
    category,
    total: totalByCategory.get(category) ?? 0,
    hiddenFromAll: category !== null && hidden.has(category),
    allLimit: category !== null ? allLimits.get(category) ?? null : null,
  }));
  // Rivista intera: ogni categoria può avere la sua quantità di schede
  const limitOf = (category: string | null) => (wanted === undefined && category !== null ? allLimits.get(category) ?? dto.limit : dto.limit);
  if (stories) {
    return magazineStories({
      dto, userId, topics, inOrder, totalOf, eligible, limitOf, across: wanted === undefined,
      lists: [...byCategory].filter(([category]) => (wanted === undefined ? !(category !== null && hidden.has(category)) : category === wanted)),
    });
  }
  const drafts = [...byCategory]
    // Una sezione chiesta per nome si vede anche se esclusa da "Tutti"
    .filter(([category]) => (wanted === undefined ? !(category !== null && hidden.has(category)) : category === wanted))
    .map(([category, list]) => ({
      category,
      total: totalOf(list),
      sources: new Set(list.map((r) => r.sourceId)).size,
      picked: pickForMagazine(list, limitOf(category), duplicateKeys, dto.order === 'stories' ? 'recent' : dto.order),
    }))
    .sort((a, b) => inOrder(a.category, b.category));

  const picked = drafts.flatMap((d) => d.picked);
  const items = new Map((picked.length === 0 ? [] : await prisma.watchItem.findMany({
    where: { userId, id: { in: picked.map((r) => r.id) } },
    include: ITEM_SOURCE,
  })).map((i) => [i.id, i]));
  // Le copertine della prima schermata partono ora: quando il browser le chiede, il download è già avanti
  const cold = [...items.values()]
    .filter((item) => !item.imageCheckedAt && !item.image && !knownImage(item.url) && !readPaper(item.paper))
    .sort((a, b) => b.listedAt.getTime() - a.listedAt.getTime())
    .slice(0, 12);
  for (const item of cold) void enqueueCover(item.id, item.url, userId);
  return {
    days: dto.days,
    topics,
    ...(search && { search: { complete: search.complete, terms: search.terms, concepts: search.concepts } }),
    sections: drafts.map(({ picked: rowsOf, ...section }) => ({
      ...section,
      items: rowsOf.flatMap((r) => {
        const item = items.get(r.id);
        if (!item) return [];
        const known = item.image ?? knownImage(item.url);
        // weekVolume: quanti elementi ha dato la fonte in 7 giorni; sourceFresh: i suoi non letti del periodo
        return [{ ...flatTags(item), image: publicImage(known), imageCheckedAt: item.imageCheckedAt ?? (known ? item.firstSeenAt : null), weekVolume: r.vol, sourceFresh: r.fresh }];
      }),
    })),
  };
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

// ── In evidenza: storie ────────────────────────────────────────────────────────

type StoryRow = MagazineRow & { url: string; titleIt: string | null; outlet: string };
const affinityCache = new Map<string, { at: number; bySource: Map<string, number> }>();
const AFFINITY_TTL_MS = 10 * 60_000;

/** Quanto conta per te una fonte: articoli salvati (180 giorni) e taggati a mano. */
async function sourceAffinity(userId: string): Promise<Map<string, number>> {
  const hit = affinityCache.get(userId);
  if (hit && Date.now() - hit.at < AFFINITY_TTL_MS) return hit.bySource;
  const rows = await prisma.$queryRaw<{ sourceId: string; n: number }[]>(Prisma.sql`
    SELECT "sourceId", count(*)::int AS n FROM "WatchItem"
    WHERE "userId" = ${userId} AND "savedBookmarkId" IS NOT NULL AND "listedAt" > now() - interval '180 days'
    GROUP BY 1
    UNION ALL
    SELECT w."sourceId", count(*)::int FROM "WatchItemTag" t JOIN "WatchItem" w ON w.id = t."itemId"
    WHERE w."userId" = ${userId}
    GROUP BY 1`);
  const bySource = new Map<string, number>();
  for (const r of rows) bySource.set(r.sourceId, (bySource.get(r.sourceId) ?? 0) + Number(r.n));
  affinityCache.set(userId, { at: Date.now(), bySource });
  return bySource;
}

const STORY_MEMBERS = 12;
const STORY_MEMBER_IDS = 300;

/**
 * Rivista "In evidenza": dentro ogni sezione gli articoli che parlano dello stesso fatto diventano
 * una storia; le storie si ordinano per testate che le riprendono, interesse per le fonti, rarità
 * e freschezza. items = il capo di ogni storia (come le schede normali), stories = i dettagli.
 */
async function magazineStories(ctx: {
  dto: MagazineDto;
  userId: string;
  topics: { category: string | null; total: number; hiddenFromAll: boolean }[];
  inOrder: (a: string | null, b: string | null) => number;
  totalOf: (list: MagazineRow[]) => number;
  eligible: { id: string; name: string; createdAt: Date }[];
  lists: [string | null, MagazineRow[]][];
  limitOf: (category: string | null) => number;
  /** Rivista intera: le storie si formano tra tutte le categorie, e ognuna compare una volta sola. */
  across: boolean;
}) {
  const { dto, userId } = ctx;
  const now = Date.now();
  const affinity = await sourceAffinity(userId);
  const meta = new Map(ctx.eligible.map((s) => [s.id, s]));
  const signals = {
    halfLifeH: 8 * dto.days,
    now,
    affinity: (id: string) => affinity.get(id) ?? 0,
    rare: (id: string) => false,
    isNew: (id: string) => { const s = meta.get(id); return !!s && now - s.createdAt.getTime() < WEEK_MS; },
  };
  type Row = StoryRow & { category: string | null };
  const vol = new Map<string, number>();
  const toRows = (category: string | null, list: MagazineRow[]): Row[] => (list as StoryRow[]).map((r) => {
    vol.set(r.sourceId, r.vol);
    const host = hostOf(r.url);
    return { ...r, category, outlet: (host.startsWith('news.google.') ? splitOutlet(r.title).outlet : null) || host || r.sourceId };
  });
  const rowsBy = ctx.lists.map(([category, list]) => [category, toRows(category, list)] as const);
  // Con across, una storia va nella categoria dove ha più articoli (a parità, quella che viene prima)
  const clustered = ctx.across
    ? clusterStories(rowsBy.flatMap(([, rows]) => rows))
    : rowsBy.flatMap(([, rows]) => clusterStories(rows));
  const home = (members: Row[]) => {
    const n = new Map<string | null, number>();
    for (const m of members) n.set(m.category, (n.get(m.category) ?? 0) + 1);
    return [...n].sort((a, b) => b[1] - a[1] || ctx.inOrder(a[0], b[0]))[0][0];
  };
  const storiesBy = new Map<string | null, typeof clustered>();
  for (const st of clustered) {
    const cat = home(st.members);
    const list = storiesBy.get(cat);
    if (list) list.push(st); else storiesBy.set(cat, [st]);
  }
  const drafts = ctx.lists.map(([category, list]) => {
    const scored = (storiesBy.get(category) ?? [])
      .map((story) => ({ story, ...scoreStory(story, { ...signals, rare: (id) => (vol.get(id) ?? 99) <= 3 }) }))
      .sort((a, b) => b.score - a.score);
    // Varietà: una fonte non riempie la sezione di storie di una sola testata
    const perLead = new Map<string, number>();
    const picked = scored.filter(({ story }) => {
      if (story.outlets >= 2) return true;
      const n = perLead.get(story.lead.sourceId) ?? 0;
      perLead.set(story.lead.sourceId, n + 1);
      return n < 2;
    }).slice(0, ctx.limitOf(category));
    return { category, total: ctx.totalOf(list), sources: new Set(list.map((r) => r.sourceId)).size, storyCount: scored.length, picked };
  }).sort((a, b) => ctx.inOrder(a.category, b.category));

  const leadIds = drafts.flatMap((d) => d.picked.map((p) => p.story.lead.id));
  const items = new Map((leadIds.length === 0 ? [] : await prisma.watchItem.findMany({
    where: { userId, id: { in: leadIds } },
    include: ITEM_SOURCE,
  })).map((i) => [i.id, i]));
  const cold = [...items.values()]
    .filter((item) => !item.imageCheckedAt && !item.image && !knownImage(item.url) && !readPaper(item.paper))
    .slice(0, 12);
  for (const item of cold) void enqueueCover(item.id, item.url, userId);
  return {
    days: dto.days,
    topics: ctx.topics,
    sections: drafts.map(({ picked, ...section }) => {
      const kept = picked.filter((p) => items.has(p.story.lead.id));
      return {
        ...section,
        items: kept.map(({ story }) => {
          const item = items.get(story.lead.id)!;
          const known = item.image ?? knownImage(item.url);
          return { ...flatTags(item), image: publicImage(known), imageCheckedAt: item.imageCheckedAt ?? (known ? item.firstSeenAt : null), weekVolume: story.lead.vol, sourceFresh: story.lead.fresh };
        }),
        stories: kept.map(({ story, score, reasons }) => {
          // Una voce per testata (Google News ripete lo stesso articolo da più ricerche)
          const seen = new Set<string>([story.lead.outlet.toLowerCase()]);
          const others = story.members.filter((m) => {
            const k = m.outlet.toLowerCase();
            if (seen.has(k)) return false;
            seen.add(k);
            return true;
          });
          return {
            leadId: story.lead.id,
            score: Math.round(score * 100) / 100,
            outlets: story.outlets,
            size: story.members.length,
            reasons: reasons as StoryReason[],
            newest: story.newest.toISOString(),
            members: others.slice(0, STORY_MEMBERS).map((m) => ({
              id: m.id,
              title: m.title,
              titleIt: m.titleIt,
              url: m.url,
              outlet: m.outlet,
              source: meta.get(m.sourceId)?.name ?? '',
              listedAt: m.listedAt.toISOString(),
            })),
            memberIds: story.members.slice(0, STORY_MEMBER_IDS).map((m) => m.id),
          };
        }),
      };
    }),
  };
}

/**
 * Articoli della fonte usciti negli ultimi 7 giorni, letti compresi.
 * Conta la data di pubblicazione; se manca, quella in cui Linko li ha visti.
 */
export async function sourceWeek(sourceId: string, userId: string) {
  await assertSource(sourceId, userId);
  const since = new Date(Date.now() - WEEK_MS);
  const rows = await prisma.watchItem.findMany({
    where: {
      sourceId,
      userId,
      isHidden: false,
      OR: [
        { publishedAt: { gte: since } },
        { AND: [{ publishedAt: null }, { listedAt: { gte: since } }] },
      ],
    },
    take: 200,
    include: ITEM_SOURCE,
  });
  rows.sort((a, b) => ((b.publishedAt ?? b.listedAt).getTime()) - ((a.publishedAt ?? a.listedAt).getTime()));
  return { since: since.toISOString(), data: rows.map((row) => flatTags(row)) };
}

/** Una pagina del PDF del paper, come immagine. Il file si scarica solo qui, su richiesta. */
export async function itemPdf(id: string, userId: string, page: number) {
  const item = await assertItem(id, userId);
  const paper = readPaper(item.paper);
  if (!paper?.pdfUrl) throw new AppError(404, 'Questo elemento non ha un PDF');
  return renderPdfPage(paper.pdfUrl, page);
}

const PDF_LINK_TTL_MS = 2 * 60 * 1000;

/** Nome file sicuro: solo lettere, numeri, punto e trattino. */
function pdfFileName(paperId: string | undefined, title: string): string {
  const raw = (paperId || title || 'paper')
    .normalize('NFKD')
    .replace(/[^\w.-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[_.-]+|[_.-]+$/g, '')
    .slice(0, 80);
  const base = raw || 'paper';
  return base.toLowerCase().endsWith('.pdf') ? base : `${base}.pdf`;
}

/** Permesso di un paio di minuti. Non scarica il file: lo fa la rotta pubblica. */
export async function itemPdfLink(id: string, userId: string) {
  const item = await assertItem(id, userId);
  const paper = readPaper(item.paper);
  if (!paper?.pdfUrl) throw new AppError(404, 'Questo elemento non ha un PDF');
  const token = signPdfFileTicket(config.JWT_SECRET, {
    userId,
    itemId: id,
    exp: Date.now() + PDF_LINK_TTL_MS,
  });
  return { url: `/api/v1/watch/items/${encodeURIComponent(id)}/pdf/file?t=${encodeURIComponent(token)}` };
}

/** Byte del PDF e nome file. Stessa cache dell'anteprima a pagine. */
export async function itemPdfFile(id: string, userId: string) {
  const item = await assertItem(id, userId);
  const paper = readPaper(item.paper);
  if (!paper?.pdfUrl) throw new AppError(404, 'Questo elemento non ha un PDF');
  const bytes = await cachedPdf(paper.pdfUrl);
  return { bytes, name: pdfFileName(paper.id, item.title) };
}

/**
 * Copertina dell'elemento (og:image della pagina): il worker la cerca la prima volta,
 * poi resta salvata. Anche "non trovata" si ricorda, per non riprovare a ogni apertura.
 */
/** Una sola ricerca per elemento: la rivista e la richiesta della scheda condividono lo stesso job. */
async function enqueueCover(id: string, url: string, userId: string) {
  const jobId = `cover:${id}`;
  const existing = await watchUserQueue.getJob(jobId);
  if (existing) {
    const state = await existing.getState();
    if (state !== 'failed') return existing;
    await existing.remove().catch(() => undefined);
  }
  try {
    return await watchUserQueue.add('cover', { type: 'cover', url, userId }, { ...USER_JOB, jobId });
  } catch {
    return watchUserQueue.getJob(jobId);
  }
}

export async function itemImage(id: string, userId: string) {
  const item = await assertItem(id, userId);
  if (item.imageCheckedAt) return { image: publicImage(item.image) };
  let image = knownImage(item.url);
  if (!image) {
    try {
      const job = await enqueueCover(id, item.url, userId);
      if (job) {
        const raw: { url: string; image?: string } = await job.waitUntilFinished(watchUserQueueEvents, IMAGE_TIMEOUT_MS);
        image = cleanImageUrl(raw.image, raw.url);
      }
    } catch { /* pagina non raggiungibile: resta senza copertina */ }
  }
  await prisma.watchItem.update({ where: { id }, data: { image, imageCheckedAt: new Date() } });
  return { image: publicImage(image) };
}

/** Salva le traduzioni italiane dei titoli (fatte dal browser): così si possono cercare. */
export async function saveTitleTranslations(userId: string, pairs: TitleTranslationsDto['pairs']) {
  // Una sola query: title non è indicizzato, una per coppia rileggerebbe ogni volta tutta la tabella
  const updated = await prisma.$executeRaw`
    UPDATE "WatchItem" AS w SET "titleIt" = p.it
    FROM unnest(${pairs.map((p) => p.title)}::text[], ${pairs.map((p) => p.it)}::text[]) AS p(title, it)
    WHERE w."userId" = ${userId} AND w.title = p.title AND w."titleIt" IS NULL`;
  return { updated };
}

/** Un elemento dell'utente (per il viewer remoto, che apre il suo indirizzo). */
export async function getItem(id: string, userId: string) {
  await assertItem(id, userId);
  // L'aggiornamento completo (fonte e tag): serve all'anteprima aperta dall'indirizzo
  const item = await prisma.watchItem.findUniqueOrThrow({ where: { id }, include: ITEM_SOURCE });
  return flatTags(item);
}

/**
 * "Cerca simili": gli altri aggiornamenti che trattano lo stesso tema di questo articolo.
 * Un articolo non ha un titolo in comune con un altro, ma ha dei soggetti: dai concetti del
 * titolo (DeepSeek), si cercano gli articoli che ne condividono di più e si ordinano per quanti
 * ne condividono. Cercare un solo soggetto era troppo largo (un concetto generico pesca tutto)
 * o troppo stretto (una forma rara pesca zero): qui conta la sovrapposizione.
 */
/** Elementi in archivio (stima di Postgres, per il peso delle parole rare); in memoria un'ora. */
let itemCountCache: { n: number; at: number } | null = null;
async function itemCount(): Promise<number> {
  if (itemCountCache && Date.now() - itemCountCache.at < 3600_000) return itemCountCache.n;
  const [r] = await prisma.$queryRaw<{ n: number }[]>`SELECT reltuples::float8 AS n FROM pg_class WHERE relname = 'WatchItem'`;
  const n = Math.max(1000, Number(r?.n) || 0);
  itemCountCache = { n, at: Date.now() };
  return n;
}

export async function similarItems(
  id: string,
  dto: { page: number; limit: number },
  userId: string,
  revealHidden = false,
) {
  const item = await assertItem(id, userId);
  const text = [item.title, item.titleIt].filter(Boolean).join(' . ');
  let concepts = await expandQuery(text);
  // Senza il modello: ogni parola chiave del titolo vale come un concetto a sé
  if (!concepts?.length) concepts = keywords(text, 4).map((k) => [k]);
  const meta = {
    page: dto.page,
    limit: dto.limit,
    total: 0,
    totalPages: 0,
    similar: { title: item.title, subjects: concepts.map((c) => c[0]) },
  };
  if (!concepts.length) return { data: [], meta };

  // Per ogni concetto: 2 = nel titolo (o nella traduzione), 1 = solo in URL/abstract/autori, 0 = assente.
  // hay è la stessa espressione dell'indice trgm e di findMatches.
  const hay = Prisma.sql`(i.title || ' ' || coalesce(i."titleIt", '') || ' ' || i.url || ' ' || coalesce(i.paper->>'abstract', '') || ' ' || coalesce(i.paper->>'authorsLine', ''))`;
  const head = Prisma.sql`(i.title || ' ' || coalesce(i."titleIt", ''))`;
  const hits = Prisma.join(concepts.map((forms) => Prisma.sql`(CASE WHEN ${head} ~* ${anyOf(forms)} THEN 2 WHEN ${hay} ~* ${anyOf(forms)} THEN 1 ELSE 0 END)`), ', ');
  const anyPattern = concepts.map(anyOf).join('|');
  const rows = await prisma.$queryRaw<{ id: string; hits: number[] }[]>(Prisma.sql`
    SELECT i.id, ARRAY[${hits}]::int[] AS hits
    FROM "WatchItem" i
    WHERE i."userId" = ${userId} AND i."isHidden" = false AND i.id <> ${item.id}
      AND ${hay} ~* ${anyPattern}
    ORDER BY i."listedAt" DESC
    LIMIT 20000`);

  const scored = scoreSimilar(rows.map((r) => ({ id: String(r.id), hits: r.hits.map(Number) })), concepts.length, await itemCount());
  if (scored.length === 0) return { data: [], meta };

  // Solo gli aggiornamenti visibili (fonti spente, categorie escluse e sezioni nascoste fuori)
  const base: Prisma.WatchItemWhereInput = { userId, isHidden: false, ...(await scopeFor(userId, {}, revealHidden)) };
  const visible = new Set(
    (await prisma.watchItem.findMany({ where: { ...base, id: { in: scored.map((s) => s.id) } }, select: { id: true } })).map((r) => r.id),
  );
  // Ordine: punteggio (concetti rari, nel titolo); a parità il più recente (sort stabile)
  const ordered = scored.filter((s) => visible.has(s.id));
  // Via i doppioni: la stessa notizia arriva da più fonti/locali (Google News) con titolo identico
  const titleById = new Map(
    (await prisma.watchItem.findMany({ where: { id: { in: ordered.map((s) => s.id) } }, select: { id: true, title: true } }))
      .map((r) => [r.id, splitOutlet(r.title).text.toLowerCase().replace(/\s+/g, ' ').trim()]),
  );
  const seenTitle = new Set<string>([splitOutlet(item.title).text.toLowerCase().replace(/\s+/g, ' ').trim()]);
  const kept = ordered.filter((s) => {
    const t = titleById.get(s.id);
    if (!t) return true;
    if (seenTitle.has(t)) return false;
    seenTitle.add(t);
    return true;
  });
  const total = kept.length;
  const pageIds = kept.slice((dto.page - 1) * dto.limit, (dto.page - 1) * dto.limit + dto.limit);
  const rowsFull = await prisma.watchItem.findMany({ where: { id: { in: pageIds.map((p) => p.id) } }, include: ITEM_SOURCE });
  const byId = new Map(rowsFull.map((r) => [r.id, r]));
  const data = pageIds.flatMap((p) => { const r = byId.get(p.id); return r ? [{ ...flatTags(r), shared: p.shared }] : []; });
  return { data, meta: { ...meta, total, totalPages: Math.ceil(total / dto.limit) } };
}

export async function updateItem(id: string, dto: UpdateItemDto, userId: string) {
  await assertItem(id, userId);
  return prisma.watchItem.update({ where: { id }, data: dto });
}

/** Segna letti (o non letti) gli elementi indicati, solo quelli dell'utente. */
export async function markItemsRead(ids: string[], isRead: boolean, userId: string) {
  const { count } = await prisma.watchItem.updateMany({ where: { userId, id: { in: ids }, isRead: !isRead }, data: { isRead } });
  return { updated: count };
}

export async function markAllRead(userId: string, filter: ReadAllDto = {}, revealHidden = false) {
  const scope = await scopeFor(userId, filter, revealHidden);
  const { count } = await prisma.watchItem.updateMany({
    where: { userId, isRead: false, ...scope },
    data: { isRead: true },
  });
  return { updated: count };
}

/**
 * Contenuto dell'elemento da leggere senza lasciare Linko: il worker scarica la
 * pagina (con i cookie del sito) ed estrae il post o l'articolo; qui viene
 * ripulito prima di arrivare al browser.
 */
export async function itemContent(id: string, userId: string) {
  const item = await assertItem(id, userId);
  const job = await watchUserQueue.add(
    'content',
    { type: 'content', url: item.url, userId },
    USER_JOB,
  );
  let raw: { url: string; title: string; author?: string; publishedAt?: string; image?: string; html: string };
  try {
    raw = await job.waitUntilFinished(watchUserQueueEvents, PREVIEW_TIMEOUT_MS);
  } catch (err) {
    const msg = (err as Error).message;
    if (/timed out/i.test(msg)) throw new AppError(504, 'La pagina non ha risposto in tempo');
    throw new AppError(422, msg);
  }
  if (!item.imageCheckedAt) {
    await prisma.watchItem.update({ where: { id }, data: { image: cleanImageUrl(raw.image, raw.url), imageCheckedAt: new Date() } }).catch(() => {});
  }
  // Testo preso dal feed senza immagine: nell'anteprima resta la copertina già nota dell'elemento
  return { ...raw, image: publicImage(raw.image ?? item.image ?? undefined), html: rewriteOnionImages(sanitizeContent(raw.html, raw.url)) };
}

/** Riassunto a punti dell'elemento: si fa una volta sola e resta salvato. */
export async function itemSummary(id: string, userId: string, dto: SummaryDto) {
  const item = await assertItem(id, userId);
  if (item.summary.length > 0 && !dto.force) return { ...unpackSummary(item.summary), cached: true };
  const paper = readPaper(item.paper);
  const html = dto.html ?? (paper ? paperAsHtml(paper.abstract) : (await itemContent(id, userId)).html);
  const summary = await summarize(item.title, plainText(html));
  await prisma.watchItem.update({ where: { id }, data: { summary: packSummary(summary) } });
  return { ...summary, cached: false };
}

/** Riassunto brevissimo "di cosa tratta" (1-2 frasi): su richiesta, poi resta salvato. */
export async function itemBrief(id: string, userId: string, dto: SummaryDto) {
  const item = await assertItem(id, userId);
  if (item.summaryBrief && !dto.force) return { brief: item.summaryBrief, cached: true };
  const paper = readPaper(item.paper);
  const html = dto.html ?? (paper ? paperAsHtml(paper.abstract) : (await itemContent(id, userId)).html);
  const brief = await summarizeBrief(item.title, plainText(html));
  await prisma.watchItem.update({ where: { id }, data: { summaryBrief: brief } });
  return { brief, cached: false };
}

/**
 * Riassunto a punti di un testo già estratto (es. la pagina viva del viewer), senza
 * un WatchItem: non si salva, si rigenera a ogni richiesta. Stessa logica degli Aggiornamenti.
 */
export async function summarizeText(_userId: string, dto: SummarizeTextDto) {
  const summary = await summarize(dto.title ?? '', dto.text);
  return { ...summary, cached: false };
}

/**
 * Dove va un elemento salvato: il segnalibro "padre" (quello della fonte o, se manca, il più
 * vicino dello stesso sito) e la cartella dei segnalibri con il nome della categoria della fonte,
 * creata se non c'è; senza categoria, la cartella del padre.
 */
async function savePlacement(sourceId: string, userId: string) {
  const source = await prisma.watchSource.findUniqueOrThrow({
    where: { id: sourceId },
    select: { url: true, bookmark: { select: { id: true, deletedAt: true, folderId: true } } },
  });
  let parent: { id: string; folderId: string | null } | null = source.bookmark && !source.bookmark.deletedAt ? source.bookmark : null;
  if (!parent) {
    const sameSite = await prisma.bookmark.findMany({
      where: { userId, deletedAt: null, url: { contains: registeredDomain(hostOf(source.url)), mode: 'insensitive' } },
      select: { id: true, url: true, folderId: true },
    });
    parent = closestBookmark(source.url, sameSite);
  }
  const category = (await resolveCategories(userId)).get(sourceId) ?? null;
  let folderId = parent?.folderId ?? null;
  if (category) {
    // A parità di nome vale la cartella principale
    const folder = await prisma.folder.findFirst({ where: { userId, name: category }, orderBy: [{ parentId: { sort: 'asc', nulls: 'first' } }, { createdAt: 'asc' }] })
      ?? await prisma.folder.create({ data: { userId, name: category } });
    folderId = folder.id;
  }
  return { parentId: parent?.id ?? null, folderId };
}

/**
 * Salva l'elemento come segnalibro, nella cartella della categoria della fonte e figlio del
 * segnalibro del sito; se l'URL è già tra i segnalibri lo collega, completando solo cartella e padre mancanti.
 */
const PAPER_SECTION = 12;
const PAPER_TOPIC = 300;

/**
 * Pagina Paper come la Rivista: una sezione per categoria, nell'ordine scelto dall'utente, con i
 * paper non letti (uno per id arXiv). In ogni sezione prima quelli "Per te", poi i più recenti.
 * Nella pagina intera ogni categoria mostra le schede scelte in «Configura» (allLimit).
 */
export async function paperSections(days: number, userId: string, revealHidden = false, category?: string) {
  const cachedSources = magSourceCache.get(userId);
  const [all, hidden, off, secret] = await Promise.all([
    cachedSources && Date.now() - cachedSources.at < MAG_SOURCE_TTL_MS
      ? Promise.resolve(cachedSources.rows)
      : magazineSourceRows(userId).then((rows) => {
          magSourceCache.set(userId, { at: Date.now(), rows });
          return rows;
        }),
    hiddenCategories(userId),
    hiddenKinds(userId),
    hiddenSectionNames(userId),
  ]);
  const [categories, allLimits] = await Promise.all([resolveCategories(userId, all), categoryAllLimits(userId)]);
  const eligible = all.filter((s) => s.isActive
    && !isTypeOff(off, sourceType(s), categories.get(s.id) ?? null)
    && (revealHidden || !isInHiddenSection(categories.get(s.id), secret)));
  const eligibleIds = new Set(eligible.map((s) => s.id));
  const excluded = all.filter((s) => !eligibleIds.has(s.id)).map((s) => s.id).sort();
  const pool = await paperPool(userId, days, excluded, revealHidden ? [] : [...secret], revealHidden);
  // Il pool resta in memoria qualche minuto: lo stato "letto" si rilegge ogni volta
  const memberIds = pool.papers.flatMap((p) => p.memberIds);
  const readNow = new Set(memberIds.length === 0 ? [] : (await prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT id FROM "WatchItem" WHERE id = ANY(${memberIds}::text[]) AND "isRead"`)).map((r) => r.id));
  const papers = pool.papers.filter((p) => eligibleIds.has(p.sourceId));
  const unread = papers.filter((p) => !p.memberIds.some((id) => readNow.has(id)));

  const catOf = (sourceId: string) => categories.get(sourceId) ?? null;
  const order = new Map<string | null, number>();
  for (const s of eligible) {
    const cat = categories.get(s.id) ?? null;
    order.set(cat, Math.min(order.get(cat) ?? Infinity, s.position));
  }
  const inOrder = (a: string | null, b: string | null) => (a === null ? 1 : 0) - (b === null ? 1 : 0)
    || (order.get(a) ?? 0) - (order.get(b) ?? 0)
    || (a ?? '').localeCompare(b ?? '', 'it');
  const byCat = new Map<string | null, typeof unread>();
  for (const p of unread) {
    const c = catOf(p.sourceId);
    const list = byCat.get(c);
    if (list) list.push(p); else byCat.set(c, [p]);
  }
  // Argomenti: le categorie che hanno paper nel periodo (anche già letti)
  const withPapers = new Set(papers.map((p) => catOf(p.sourceId)));
  const topics = [...withPapers].sort(inOrder).map((c) => ({
    category: c,
    total: byCat.get(c)?.length ?? 0,
    hiddenFromAll: c !== null && hidden.has(c),
    allLimit: c !== null ? allLimits.get(c) ?? null : null,
  }));
  const wanted = category === undefined ? undefined : category === '-' ? null : category;
  const drafts = [...byCat]
    .filter(([c]) => (wanted === undefined ? !(c !== null && hidden.has(c)) : c === wanted))
    .sort((a, b) => inOrder(a[0], b[0]))
    .map(([c, list]) => {
      const sorted = [...list].sort((a, b) => (b.score > 0 ? 1 : 0) - (a.score > 0 ? 1 : 0) || b.score - a.score || b.listedAt.getTime() - a.listedAt.getTime());
      const limit = wanted === undefined ? (c !== null ? allLimits.get(c) ?? PAPER_SECTION : PAPER_SECTION) : PAPER_TOPIC;
      return { category: c, total: list.length, picks: list.filter((p) => p.score > 0).length, shown: sorted.slice(0, limit) };
    });
  const ids = drafts.flatMap((d) => d.shown.map((p) => p.id));
  const sourceName = new Map(all.map((s) => [s.id, s.name]));
  const rows = ids.length === 0 ? [] : await prisma.watchItem.findMany({
    where: { userId, id: { in: ids } },
    select: { id: true, url: true, title: true, titleIt: true, listedAt: true, isRead: true, savedBookmarkId: true, paper: true, source: { select: { id: true, name: true } } },
  });
  const full = new Map(rows.map((r) => [r.id, r]));
  // Fonti con paper da leggere (nella categoria aperta, o in tutte), per le pillole delle fonti
  const perSource = new Map<string, number>();
  for (const p of unread) if (wanted === undefined || catOf(p.sourceId) === wanted) perSource.set(p.sourceId, (perSource.get(p.sourceId) ?? 0) + 1);
  return {
    days,
    profile: pool.profile,
    topics,
    sources: [...perSource].map(([id, count]) => ({ id, name: sourceName.get(id) ?? '', category: catOf(id), count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'it')),
    sections: drafts.map((d) => ({
      category: d.category,
      total: d.total,
      picks: d.picks,
      items: d.shown.flatMap((p) => {
        const r = full.get(p.id);
        const paper = r ? readPaper(r.paper) : null;
        if (!r || !paper) return [];
        return [{
          id: r.id,
          url: r.url,
          title: r.title,
          titleIt: r.titleIt,
          listedAt: r.listedAt.toISOString(),
          isRead: false,
          savedBookmarkId: r.savedBookmarkId,
          source: r.source,
          category: d.category,
          paper: {
            source: paper.source,
            ...(paper.id ? { id: paper.id } : {}),
            authors: paper.authors,
            categories: paper.categories,
            abstract: paper.abstract,
            ...(paper.pdfUrl ? { pdfUrl: paper.pdfUrl } : {}),
          },
          score: p.score,
          terms: p.terms,
          refs: p.refs,
          lists: p.memberSources.map((id) => sourceName.get(id) ?? '').filter(Boolean),
          memberIds: p.memberIds,
        }];
      }),
    })),
  };
}

// ── Cerca simili sul web ──────────────────────────────────────────────────────

/** Siti già seguiti (fonti) e già nei preferiti, per dominio registrato. */
async function knownSites(userId: string) {
  const [sources, bookmarks] = await Promise.all([
    prisma.watchSource.findMany({ where: { userId }, select: { url: true, feedUrl: true } }),
    prisma.bookmark.findMany({ where: { userId, deletedAt: null }, select: { url: true } }),
  ]);
  const followed = new Set(sources.flatMap((s) => [s.url, s.feedUrl ?? '']).map((u) => registeredDomain(siteOf(u))).filter(Boolean));
  const saved = new Set(bookmarks.map((b) => registeredDomain(siteOf(b.url))).filter(Boolean));
  return (url: string): 'source' | 'bookmark' | null => {
    const d = registeredDomain(siteOf(url));
    return followed.has(d) ? 'source' : saved.has(d) ? 'bookmark' : null;
  };
}

/** Siti da seguire sull'argomento dell'articolo, suggeriti da DeepSeek. */
export async function webSimilarSites(id: string, userId: string) {
  const item = await assertItem(id, userId);
  const category = (await resolveCategories(userId)).get(item.sourceId) ?? null;
  const paper = readPaper(item.paper);
  let sites;
  try {
    sites = await suggestSites({ title: item.title, titleIt: item.titleIt, text: paper?.abstract ?? item.summaryBrief, category });
  } catch (err) {
    console.error(`[web-similar] siti non disponibili: ${(err as Error).message}`);
    throw new AppError(502, 'DeepSeek non ha risposto: riprova tra poco');
  }
  const known = await knownSites(userId);
  const own = registeredDomain(siteOf(item.url));
  return {
    category,
    data: sites
      .filter((s) => registeredDomain(siteOf(s.url)) !== own || known(s.url) === null)
      .map((s) => ({ ...s, site: siteOf(s.url), known: known(s.url) }))
      .sort((a, b) => (a.known ? 1 : 0) - (b.known ? 1 : 0)),
  };
}

/** Articoli recenti sul web sullo stesso fatto (SearXNG), cercando il titolo senza la testata. */
export async function webSimilarArticles(id: string, userId: string) {
  const item = await assertItem(id, userId);
  const query = splitOutlet(item.title).text;
  let results;
  try {
    results = await searchWeb(query);
  } catch (err) {
    console.error(`[web-similar] ricerca non riuscita: ${(err as Error).message}`);
    throw new AppError(502, 'Ricerca sul web non disponibile');
  }
  const known = await knownSites(userId);
  const self = item.url.replace(/[?#].*$/, '').replace(/\/$/, '');
  const ownTitle = query.toLowerCase();
  const found = results
    .filter((r) => r.url.replace(/[?#].*$/, '').replace(/\/$/, '') !== self)
    .slice(0, 25);
  // Il motore restituisce anche pagine che hanno solo qualche parola in comune: DeepSeek tiene
  // quelle sullo stesso fatto o sullo stesso tema specifico. Se non risponde, restano tutte.
  const paper = readPaper(item.paper);
  const judged = await judgeSimilar(
    { title: query, titleIt: item.titleIt, text: paper?.abstract ?? item.summaryBrief },
    found.map((r) => `${r.title}${r.snippet ? ` — ${r.snippet.slice(0, 160)}` : ''}`),
  );
  const kept = found
    .map((r, i) => ({ ...r, relation: judged ? judged.get(i) ?? null : null, i }))
    .filter((r) => !judged || r.relation)
    // Prima lo stesso fatto, poi lo stesso tema; a parità l'ordine del motore
    .sort((a, b) => (a.relation === b.relation ? a.i - b.i : a.relation === 'fatto' ? -1 : b.relation === 'fatto' ? 1 : 0))
    .slice(0, 15);
  const titlesIt = await translateTitles(kept.map((r) => r.title));
  return {
    query,
    judged: !!judged,
    data: kept.map(({ i: _i, ...r }, k) => ({
      ...r,
      titleIt: titlesIt[k] && titlesIt[k]!.toLowerCase() !== ownTitle ? titlesIt[k] : null,
      known: known(r.url),
    })),
  };
}

/** Il sito risponde e ha un feed? (per sapere se si può seguire con un clic) */
export async function webSiteCheck(url: string) {
  if (!publicUrl(url)) throw new AppError(400, 'Indirizzo non valido');
  const check = await checkSite(url);
  const it = await translateTitles(check.latest.map((a) => a.title));
  return { ...check, latest: check.latest.map((a, i) => ({ ...a, titleIt: it[i] })) };
}

/**
 * Segui un sito trovato: il sito va nei preferiti (cartella della categoria dell'articolo di
 * partenza), la pagina trovata come suo figlio, e diventa una fonte degli aggiornamenti.
 * La fonte usa il feed del sito; senza feed, il worker cerca un feed o un'area da seguire.
 */
export async function webFollow(dto: { itemId?: string; url: string; name?: string; pageTitle?: string; feedUrl?: string }, userId: string) {
  const item = dto.itemId ? await assertItem(dto.itemId, userId) : null;
  const target = publicUrl(dto.url);
  if (!target) throw new AppError(400, 'Indirizzo non valido');
  // Una sezione (es. /category/naval-news/) resta tale; un articolo porta alla home del sito
  const isArticle = !!dto.pageTitle;
  const siteUrl = isArticle ? `${target.origin}/` : target.href;
  const name = (dto.name?.trim() || siteOf(siteUrl)).slice(0, 200);
  // Dalla Cerca non c'è un articolo di partenza: nessuna categoria (preferito senza cartella)
  const category = item ? (await resolveCategories(userId)).get(item.sourceId) ?? null : null;
  const folder = category
    ? await prisma.folder.findFirst({ where: { userId, name: category }, orderBy: [{ parentId: { sort: 'asc', nulls: 'first' } }, { createdAt: 'asc' }] })
      ?? await prisma.folder.create({ data: { userId, name: category } })
    : null;

  const saveBookmark = async (url: string, title: string) => {
    try {
      return await createBookmark({ url, title, tags: [], ...(folder && { folderId: folder.id }) }, userId);
    } catch (err) {
      if (!(err instanceof AppError) || err.statusCode !== 409) throw err;
      const existing = await prisma.bookmark.findUnique({ where: { urlHash_userId: { urlHash: normalizeAndHash(url).hash, userId } } });
      if (!existing) throw err;
      if (existing.deletedAt) return prisma.bookmark.update({ where: { id: existing.id }, data: { deletedAt: null, ...(folder && { folderId: folder.id }) } });
      return existing;
    }
  };
  const siteBookmark = await saveBookmark(siteUrl, name);
  if (isArticle && dto.pageTitle) {
    const page = await saveBookmark(target.href, dto.pageTitle.slice(0, 500));
    if (page.id !== siteBookmark.id && !page.parentId) await prisma.bookmark.update({ where: { id: page.id }, data: { parentId: siteBookmark.id } });
  }

  // Già una fonte per questo indirizzo o questo feed: basta il preferito
  const existing = await prisma.watchSource.findFirst({
    where: { userId, OR: [{ url: siteUrl }, ...(dto.feedUrl ? [{ feedUrl: dto.feedUrl }] : [])] },
    select: { id: true, name: true },
  });
  if (existing) return { source: existing, created: false, bookmarkId: siteBookmark.id, folder: folder?.name ?? null };

  let feedUrl = dto.feedUrl && publicUrl(dto.feedUrl) ? dto.feedUrl : (await checkSite(siteUrl)).feedUrl;
  let selector: string | undefined;
  if (!feedUrl) {
    // Il worker apre la pagina come un browser: trova feed nascosti o un'area di articoli
    const found = await preview({ url: siteUrl } as PreviewDto, userId).catch(() => null) as { feeds?: { url: string }[]; areas?: { selector: string; isNavigation: boolean; itemCount: number }[] } | null;
    feedUrl = found?.feeds?.[0]?.url ?? null;
    if (!feedUrl) selector = found?.areas?.find((a) => !a.isNavigation && a.itemCount >= 3)?.selector;
  }
  if (!feedUrl && !selector) {
    throw new AppError(422, `${name} è nei preferiti, ma non trovo un feed o un elenco di articoli da seguire: aggiungi la fonte dalla Lista`);
  }
  const source = await createSource(createSourceSchema.parse({
    name,
    url: siteUrl,
    ...(feedUrl ? { feedUrl } : { selector }),
    bookmarkId: siteBookmark.id,
  }), userId);
  return { source: { id: source.id, name: source.name }, created: true, bookmarkId: siteBookmark.id, folder: folder?.name ?? null };
}

// ── Cerca: ricerca unificata (web + archivio personale) con risposta AI ──────

export interface SearchResultOut {
  ref: number;
  kind: 'web' | 'bookmark' | 'item';
  url: string;
  title: string;
  titleIt: string | null;
  snippet: string;
  site: string;
  image: string | null;
  known: 'source' | 'bookmark' | null;
  bookmarkId?: string;
  folder?: string | null;
  itemId?: string;
  sourceName?: string | null;
  listedAt?: string | null;
}

/**
 * Come un motore di ricerca: la domanda va a SearXNG (web) e, in parallelo, ai segnalibri e
 * agli aggiornamenti dell'utente; DeepSeek capisce la domanda (concetti), sceglie e riordina i
 * risultati e scrive una risposta sintetica con citazioni [n] (ref di ogni risultato). Se DeepSeek
 * non risponde, restano tutti i risultati senza sintesi; se SearXNG tace, resta l'archivio.
 */
export async function searchAll(dto: { q: string }, userId: string, revealHidden = false) {
  const q = dto.q.trim();
  void recordSearch(userId, q);
  const WEB_MAX = 30;
  const OWN_MAX = 12;
  const [concepts, web, bms, itemsRes, known, images] = await Promise.all([
    expandQuery(q).catch(() => null),
    searchWeb(q, { deep: true }).catch((err) => { console.error(`[search] web non disponibile: ${(err as Error).message}`); return []; }),
    searchBookmarks(userId, { q, limit: OWN_MAX }, revealHidden).catch(() => []),
    listItems({ page: 1, limit: OWN_MAX, q } as ListItemsDto, userId, revealHidden).catch(() => ({ data: [] as never[] })),
    knownSites(userId),
    searchImages(q).catch(() => [] as WebImage[]),
  ]);

  const results: SearchResultOut[] = [];
  let ref = 0;
  for (const r of web.slice(0, WEB_MAX)) {
    results.push({ ref: ++ref, kind: 'web', url: r.url, title: r.title, titleIt: null, snippet: r.snippet, site: r.site, image: r.image, known: known(r.url) });
  }
  for (const it of itemsRes.data) {
    results.push({
      ref: ++ref, kind: 'item', url: it.url, title: it.title, titleIt: it.titleIt ?? null,
      snippet: (it.summaryBrief ?? '').replace(/\n- /g, ' ').slice(0, 280), site: siteOf(it.url),
      image: it.image ? publicImage(it.image) : null, known: 'source',
      itemId: it.id, sourceName: it.source?.name ?? null,
      listedAt: it.listedAt instanceof Date ? it.listedAt.toISOString() : (it.listedAt ?? null),
    });
  }
  for (const b of bms) {
    if (!b) continue;
    results.push({
      ref: ++ref, kind: 'bookmark', url: b.url, title: b.title || siteOf(b.url), titleIt: null,
      snippet: (b.description ?? '').slice(0, 280), site: siteOf(b.url), image: b.imageUrl ?? null, known: 'bookmark',
      bookmarkId: b.id, folder: b.folder?.name ?? null,
    });
  }

  // Titoli dei risultati web tradotti in italiano (fra parentesi nella UX); null se già in italiano
  const webResults = results.filter((r) => r.kind === 'web');
  if (webResults.length > 0) {
    const titlesIt = await translateTitles(webResults.map((r) => r.title)).catch(() => webResults.map(() => null));
    webResults.forEach((r, i) => { r.titleIt = titlesIt[i] ?? null; });
  }

  const answer = await answerFromResults(
    q,
    results.map((r) => ({ ref: r.ref, title: r.titleIt || r.title, snippet: r.snippet, origin: r.kind })),
  ).catch(() => null);

  // Con il giudizio di DeepSeek: prima i risultati tenuti (nel suo ordine), poi gli altri
  let ordered = results;
  let kept = results.length;
  if (answer && answer.keep.length > 0) {
    const pos = new Map(answer.keep.map((n, i) => [n, i]));
    const inKeep = results.filter((r) => pos.has(r.ref)).sort((a, b) => pos.get(a.ref)! - pos.get(b.ref)!);
    const rest = results.filter((r) => !pos.has(r.ref));
    ordered = [...inKeep, ...rest];
    kept = inKeep.length;
  }

  return {
    query: q,
    answered: !!answer,
    answer: answer?.answer ?? null,
    concepts: concepts ?? [],
    kept,
    results: ordered,
    images,
  };
}

export interface AnalysisFollowup {
  question: string;
  report: AnalysisReport | null;
  sources: SearchResultOut[];
  images: WebImage[];
  createdAt: string;
}

/**
 * Approfondisci: una domanda genera una NUOVA analisi completa (report strutturato con fonti e
 * immagini), tenuta accanto alla precedente. Per restare in tema la ricerca combina l'argomento
 * dell'analisi di partenza con la domanda (se la domanda non lo contiene già).
 */
export async function followUpAnalysis(
  input: { question: string; query: string; reportTitle?: string; reportAbstract?: string },
  userId: string,
  revealHidden = false,
): Promise<{ question: string; report: AnalysisReport | null; sources: SearchResultOut[]; images: WebImage[] }> {
  const question = input.question.trim().slice(0, 300);
  const topic = (input.reportTitle || input.query).trim();
  const q = (topic && !question.toLowerCase().includes(topic.toLowerCase()) ? `${topic} ${question}` : question).slice(0, 200);
  const res = await analyze({ q }, userId, revealHidden);
  return { question, report: res.report, sources: res.sources, images: res.images };
}

/**
 * Analisi completa: cerca in profondità (web + archivio), scarica il testo delle prime pagine web
 * e, con DeepSeek, produce un report strutturato con citazioni [n] alle fonti. Raccoglie anche le
 * immagini sul tema. Su richiesta (è più lenta e costosa della Cerca), con cache di 24 ore.
 */
export async function analyze(dto: { q: string }, userId: string, revealHidden = false) {
  const q = dto.q.trim();
  const FETCH_TOP = 16;
  const [concepts, web, bms, itemsRes, images] = await Promise.all([
    expandQuery(q).catch(() => null),
    searchWeb(q, { deep: true, max: 40 }).catch((err) => { console.error(`[search] web non disponibile: ${(err as Error).message}`); return []; }),
    searchBookmarks(userId, { q, limit: 10 }, revealHidden).catch(() => []),
    listItems({ page: 1, limit: 10, q } as ListItemsDto, userId, revealHidden).catch(() => ({ data: [] as never[] })),
    searchImages(q).catch(() => [] as WebImage[]),
  ]);

  const sources: (SearchResultOut & { text: string })[] = [];
  let ref = 0;
  for (const r of web.slice(0, 20)) {
    sources.push({ ref: ++ref, kind: 'web', url: r.url, title: r.title, titleIt: null, snippet: r.snippet, site: r.site, image: r.image, known: null, text: r.snippet });
  }
  for (const it of itemsRes.data) {
    sources.push({
      ref: ++ref, kind: 'item', url: it.url, title: it.title, titleIt: it.titleIt ?? null,
      snippet: (it.summaryBrief ?? '').replace(/\n- /g, ' ').slice(0, 280), site: siteOf(it.url), image: it.image ? publicImage(it.image) : null,
      known: 'source', itemId: it.id, sourceName: it.source?.name ?? null, text: it.summaryBrief ?? it.title,
    });
  }
  for (const b of bms) {
    if (!b) continue;
    sources.push({
      ref: ++ref, kind: 'bookmark', url: b.url, title: b.title || siteOf(b.url), titleIt: null,
      snippet: (b.description ?? '').slice(0, 280), site: siteOf(b.url), image: b.imageUrl ?? null,
      known: 'bookmark', bookmarkId: b.id, folder: b.folder?.name ?? null, text: b.description ?? b.title ?? '',
    });
  }

  // Scarica il testo delle prime pagine web (il resto resta col solo estratto): più materiale per l'analisi
  await Promise.all(
    sources.filter((s) => s.kind === 'web').slice(0, FETCH_TOP).map(async (s) => {
      const { text, image } = await fetchArticleText(s.url);
      if (text) s.text = text;
      if (!s.image && image) s.image = image;
    }),
  );

  const report = await buildReport(q, sources.map((s) => ({ ref: s.ref, title: s.title, url: s.url, site: s.site, text: s.text }))).catch(() => null);

  return {
    query: q,
    analyzed: !!report,
    report,
    concepts: concepts ?? [],
    // Le fonti senza il testo grezzo (solo i metadati per la UI)
    sources: sources.map(({ text: _t, ...s }) => s),
    images,
  };
}

// ── Cronologia della Cerca ───────────────────────────────────────────────────

/** Registra (o aggiorna la data di) una query nella cronologia; non blocca la ricerca se fallisce. */
export async function recordSearch(userId: string, query: string): Promise<void> {
  const q = query.trim().slice(0, 200);
  if (!q) return;
  await prisma.searchHistory
    .upsert({
      where: { userId_query: { userId, query: q } },
      create: { userId, query: q },
      update: { updatedAt: new Date() },
    })
    .catch(() => undefined);
}

/** Ultime query cercate, più recenti prima. */
export async function searchHistory(userId: string, limit = 30) {
  return prisma.searchHistory.findMany({
    where: { userId },
    orderBy: { updatedAt: 'desc' },
    take: Math.min(Math.max(limit, 1), 100),
    select: { id: true, query: true, updatedAt: true },
  });
}

/** Cancella tutta la cronologia (id assente) o una singola voce. */
export async function deleteSearchHistory(userId: string, id?: string): Promise<{ deleted: number }> {
  const res = id
    ? await prisma.searchHistory.deleteMany({ where: { id, userId } })
    : await prisma.searchHistory.deleteMany({ where: { userId } });
  return { deleted: res.count };
}

// ── Cerca: ricerca immagini e ricerca PDF dedicate ───────────────────────────

/** Solo immagini sul tema (SearXNG, categoria images). */
export async function searchImagesOnly(dto: { q: string }, userId: string) {
  const q = dto.q.trim();
  void recordSearch(userId, q);
  const images = await searchImages(q, 40).catch(() => [] as WebImage[]);
  return { query: q, images };
}

/** Solo video sul tema (SearXNG, categoria videos). */
export async function searchVideosOnly(dto: { q: string }, userId: string) {
  const q = dto.q.trim();
  void recordSearch(userId, q);
  return { query: q, videos: await searchVideos(q, 40) };
}

/** Solo post e discussioni dai social. */
export async function searchSocialOnly(dto: { q: string }, userId: string) {
  const q = dto.q.trim();
  void recordSearch(userId, q);
  const posts = await searchSocial(q, 48);
  // Stato dell'API di ricerca a pagamento: la pagina avvisa quando la quota del mese è finita
  return { query: q, posts, api: await serpUsage() };
}

/** Solo servizi .onion sul tema (Ahmia attraverso Tor). */
export async function searchOnionOnly(dto: { q: string }, userId: string) {
  const q = dto.q.trim();
  void recordSearch(userId, q);
  return { query: q, results: await searchOnion(q, 40) };
}

/** Solo documenti PDF sul tema. */
export async function searchPdfDocs(dto: { q: string }, userId: string) {
  const q = dto.q.trim();
  void recordSearch(userId, q);
  const known = await knownSites(userId);
  let pdfs: WebResult[] = [];
  try { pdfs = await searchPdf(q, 30); } catch { pdfs = []; }
  const titlesIt = pdfs.length ? await translateTitles(pdfs.map((r) => r.title)).catch(() => pdfs.map(() => null)) : [];
  return {
    query: q,
    results: pdfs.map((r, i): SearchResultOut => ({
      ref: i + 1, kind: 'web', url: r.url, title: r.title, titleIt: titlesIt[i] ?? null,
      snippet: r.snippet, site: r.site, image: r.image, known: known(r.url),
    })),
  };
}

// ── Cerca: analisi salvate sull'account ──────────────────────────────────────

export type SaveAnalysisInput = {
  query: string;
  report: AnalysisReport;
  sources: unknown[];
  images: unknown[];
  explanation?: SimpleExplanation | null;
  followups?: unknown[] | null;
};

/** Salva un'analisi approfondita per recuperarla in seguito. */
export async function saveAnalysis(userId: string, input: SaveAnalysisInput) {
  const query = input.query.trim().slice(0, 200);
  const title = (input.report.title?.trim() || query).slice(0, 300);
  return prisma.savedAnalysis.create({
    data: {
      userId,
      query,
      title,
      report: input.report as unknown as Prisma.InputJsonValue,
      sources: input.sources as unknown as Prisma.InputJsonValue,
      images: input.images as unknown as Prisma.InputJsonValue,
      ...(input.explanation ? { explanation: input.explanation as unknown as Prisma.InputJsonValue } : {}),
      ...(input.followups && input.followups.length ? { followups: input.followups as unknown as Prisma.InputJsonValue } : {}),
    },
    select: { id: true, query: true, title: true, createdAt: true },
  });
}

/** Elenco delle analisi salvate (senza i blob pesanti), più recenti prima. */
export async function savedAnalyses(userId: string, limit = 50) {
  return prisma.savedAnalysis.findMany({
    where: { userId },
    orderBy: { createdAt: 'desc' },
    take: Math.min(Math.max(limit, 1), 100),
    select: { id: true, query: true, title: true, createdAt: true },
  });
}

/** Un'analisi salvata completa, nel formato della risposta di analyze. */
export async function getSavedAnalysis(userId: string, id: string) {
  const row = await prisma.savedAnalysis.findFirst({ where: { id, userId } });
  if (!row) throw new AppError(404, 'Analisi non trovata');
  return {
    id: row.id,
    query: row.query,
    analyzed: true,
    report: row.report as unknown as AnalysisReport,
    concepts: [] as string[],
    sources: row.sources as unknown as SearchResultOut[],
    images: row.images as unknown as WebImage[],
    explanation: (row.explanation ?? null) as unknown as SimpleExplanation | null,
    followups: (row.followups ?? []) as unknown as AnalysisFollowup[],
    savedAt: row.createdAt,
  };
}

/** Aggiorna la spiegazione «in parole semplici» di un'analisi già salvata. */
export async function updateSavedExplanation(userId: string, id: string, explanation: SimpleExplanation): Promise<{ updated: number }> {
  const res = await prisma.savedAnalysis.updateMany({
    where: { id, userId },
    data: { explanation: explanation as unknown as Prisma.InputJsonValue },
  });
  return { updated: res.count };
}

/** Sostituisce il thread di approfondimenti di un'analisi già salvata. */
export async function updateSavedFollowups(userId: string, id: string, followups: unknown[]): Promise<{ updated: number }> {
  const res = await prisma.savedAnalysis.updateMany({
    where: { id, userId },
    data: { followups: followups as unknown as Prisma.InputJsonValue },
  });
  return { updated: res.count };
}

/** Cancella un'analisi salvata. */
export async function deleteSavedAnalysis(userId: string, id: string): Promise<{ deleted: number }> {
  const res = await prisma.savedAnalysis.deleteMany({ where: { id, userId } });
  return { deleted: res.count };
}

/** «Spiega in parole semplici»: riscrive un report in modo chiaro e senza gergo. */
export async function explainAnalysis(report: AnalysisReport) {
  return { explanation: await explainSimply(report).catch(() => null) };
}

// ── Pro e contro (DeepSeek, su richiesta) ───────────────────────────────────

const PROCON_TTL_S = 30 * 24 * 3600;

export async function itemProCon(id: string, userId: string, dto: SummaryDto): Promise<ProCon & { cached: boolean }> {
  const item = await assertItem(id, userId);
  const key = `watch:procon:v1:${id}`;
  if (!dto.force) {
    const cached = await redis.get(key).catch(() => null);
    if (cached) return { ...(JSON.parse(cached) as ProCon), cached: true };
  }
  const paper = readPaper(item.paper);
  const html = dto.html ?? (paper ? paperAsHtml(paper.abstract) : (await itemContent(id, userId)).html);
  const text = plainText(html);
  if (text.length < 80) throw new AppError(422, 'Testo troppo breve per un\'analisi');
  let out: ProCon;
  try {
    out = await askProCon(item.title, text);
  } catch (err) {
    console.error(`[procon] ${(err as Error).message}`);
    throw new AppError(502, 'DeepSeek non ha risposto: riprova tra poco');
  }
  await redis.set(key, JSON.stringify(out), 'EX', PROCON_TTL_S).catch(() => undefined);
  return { ...out, cached: false };
}

/** Articoli sul web con la posizione opposta: la ricerca suggerita da DeepSeek, poi il suo filtro. */
export async function itemProConWeb(id: string, userId: string) {
  const item = await assertItem(id, userId);
  const cached = await redis.get(`watch:procon:v1:${id}`).catch(() => null);
  if (!cached) throw new AppError(409, 'Prima chiedi i pro e contro');
  const pc = JSON.parse(cached) as ProCon;
  const query = pc.counterQuery || splitOutlet(item.title).text;
  let results;
  try {
    results = (await searchWeb(query)).slice(0, 25);
  } catch {
    throw new AppError(502, 'Ricerca sul web non disponibile');
  }
  const judged = await judgeOpposing(
    { title: item.title, thesis: pc.thesis },
    results.map((r) => `${r.title}${r.snippet ? ` — ${r.snippet.slice(0, 180)}` : ''}`),
  );
  const kept = results
    .map((r, i) => ({ ...r, stance: judged ? judged.get(i) ?? null : null }))
    .filter((r) => !judged || r.stance)
    .slice(0, 10);
  const it = await translateTitles(kept.map((r) => r.title));
  return { query, judged: !!judged, data: kept.map((r, i) => ({ ...r, titleIt: it[i] })) };
}

/** Paper "Per te": vicini ai tuoi interessi o segnalati da altre fonti. Nessun modello. */
export async function papersPicks(days: number, userId: string, revealHidden = false) {
  const [hidden, names] = await Promise.all([hiddenSourceIds(userId, revealHidden), revealHidden ? Promise.resolve(new Set<string>()) : hiddenSectionNames(userId)]);
  return loadPaperPicks(userId, days, hidden, [...names], revealHidden);
}

export async function papersShelf(days: number, userId: string, revealHidden = false, category?: string, sourceId?: string, q?: string, qAlt?: string) {
  const [hidden, categories] = await Promise.all([
    hiddenSourceIds(userId, revealHidden),
    resolveCategories(userId),
  ]);
  const hiddenSet = new Set(hidden);
  const filtering = category !== undefined;
  const wanted = category === '-' ? null : category;
  let sourceIds: string[] | null = filtering
    ? [...categories.entries()].flatMap(([id, name]) => (!hiddenSet.has(id) && name === wanted ? [id] : []))
    : null;
  if (sourceId) {
    const inCategory = sourceIds === null || sourceIds.includes(sourceId);
    sourceIds = inCategory && !hiddenSet.has(sourceId) ? [sourceId] : [];
  }
  const key = `${filtering ? category ?? '' : ''}|${sourceId ?? ''}|${q ?? ''}|${qAlt ?? ''}`;
  let counts: { sourceId: string; count: number }[];
  let shelf: Awaited<ReturnType<typeof loadPaperShelf>>;
  if (q) {
    const hits = await matchPapers(userId, days, hidden, revealHidden, q, qAlt);
    const scope = sourceIds ? new Set(sourceIds) : null;
    const inScope = scope ? hits.filter((hit) => scope.has(hit.sourceId)) : hits;
    const tallyHits = new Map<string, number>();
    for (const hit of hits) tallyHits.set(hit.sourceId, (tallyHits.get(hit.sourceId) ?? 0) + 1);
    counts = [...tallyHits.entries()].map(([id, count]) => ({ sourceId: id, count }));
    const ids = [...inScope]
      .sort((a, b) => b.listedAt.getTime() - a.listedAt.getTime() || b.id.localeCompare(a.id))
      .slice(0, 300)
      .map((hit) => hit.id);
    const loaded = await loadPaperShelf(userId, days, hidden, revealHidden, key, null, ids);
    shelf = { ...loaded, capped: inScope.length >= 300 };
  } else {
    [shelf, counts] = await Promise.all([
      loadPaperShelf(userId, days, hidden, revealHidden, key, sourceIds),
      paperSourceCounts(userId, days, String(hidden.length), revealHidden),
    ]);
  }
  const tally = new Map<string | null, number>();
  for (const row of counts) {
    if (hiddenSet.has(row.sourceId)) continue;
    const name = categories.get(row.sourceId) ?? null;
    tally.set(name, (tally.get(name) ?? 0) + row.count);
  }
  const facets = [...tally.entries()]
    .filter(([, count]) => count > 0)
    .map(([name, count]) => ({ category: name, count }))
    .sort((a, b) => b.count - a.count || (a.category ?? '').localeCompare(b.category ?? '', 'it'));
  const visible = counts.filter((row) => !hiddenSet.has(row.sourceId) && row.count > 0);
  const nameRows = visible.length === 0 ? [] : await prisma.watchSource.findMany({
    where: { userId, id: { in: visible.map((row) => row.sourceId) } },
    select: { id: true, name: true },
  });
  const nameOf = new Map(nameRows.map((row) => [row.id, row.name]));
  const sources = visible.flatMap((row) => {
    const name = nameOf.get(row.sourceId);
    if (!name) return [];
    return [{ id: row.sourceId, name, category: categories.get(row.sourceId) ?? null, count: row.count }];
  }).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'it'));
  return {
    ...shelf,
    categories: facets,
    sources,
    data: shelf.data.map((item) => ({
      ...item,
      category: categories.get(item.source.id) ?? null,
    })),
  };
}

export async function saveAsBookmark(id: string, userId: string) {
  const item = await assertItem(id, userId);
  const { parentId, folderId } = await savePlacement(item.sourceId, userId);
  let bookmark: { id: string; folderId: string | null; parentId: string | null };
  try {
    bookmark = await createBookmark({ url: item.url, title: item.title, tags: [], ...(folderId && { folderId }) }, userId);
  } catch (err) {
    if (!(err instanceof AppError) || err.statusCode !== 409) throw err;
    const { hash } = normalizeAndHash(item.url);
    const existing = await prisma.bookmark.findUnique({ where: { urlHash_userId: { urlHash: hash, userId } } });
    if (!existing) throw err;
    bookmark = existing;
  }
  const data = {
    ...(!bookmark.folderId && folderId && { folderId }),
    // Un segnalibro non è padre di sé stesso (es. si salva la home della fonte)
    ...(!bookmark.parentId && parentId && parentId !== bookmark.id && { parentId }),
  };
  const saved = await prisma.bookmark.update({
    where: { id: bookmark.id },
    data,
    select: { folder: { select: { id: true, name: true } }, parent: { select: { id: true, title: true } } },
  });
  const updated = await prisma.watchItem.update({ where: { id }, data: { savedBookmarkId: bookmark.id, isRead: true } });
  await rememberPaperTaste(userId, item.paper);
  return { ...updated, savedFolder: saved.folder, savedParent: saved.parent };
}

// ─────────────────────────────────────────────────────────────────────────────
// Accessi ai siti (cookie di sessione cifrati)
// ─────────────────────────────────────────────────────────────────────────────

const secretKey = loadKey(config.WATCH_SECRET_KEY);

/** Campi mostrabili: il cookie non esce mai dal server. */
const credentialSelect = {
  id: true, domain: true, cookieNames: true, userAgent: true, status: true, lastError: true,
  lastUsedAt: true, lastStatus: true, expiredAt: true, createdAt: true, updatedAt: true,
} as const;

export async function listCredentials(userId: string) {
  const creds = await prisma.siteCredential.findMany({ where: { userId }, select: credentialSelect, orderBy: { domain: 'asc' } });
  // Fonti che usano ciascun accesso (stesso dominio o sottodominio)
  const sources = await prisma.watchSource.findMany({ where: { userId }, select: { url: true, feedUrl: true } });
  return creds.map((c) => ({
    ...c,
    hasUserAgent: !!c.userAgent,
    userAgent: undefined,
    sourceCount: sources.filter((s) => [s.url, s.feedUrl].some((u) => u && hostMatches(u, c.domain))).length,
  }));
}

function hostMatches(url: string, domain: string): boolean {
  try {
    const h = new URL(url).hostname.toLowerCase();
    return h === domain || h.endsWith(`.${domain}`);
  } catch {
    return false;
  }
}

/** Le fonti del dominio ferme per accesso scaduto ripartono subito. */
async function resumeSources(userId: string, domain: string) {
  const sources = await prisma.watchSource.findMany({ where: { userId }, select: { id: true, url: true, feedUrl: true } });
  const ids = sources.filter((s) => [s.url, s.feedUrl].some((u) => u && hostMatches(u, domain))).map((s) => s.id);
  if (ids.length === 0) return;
  await prisma.watchSource.updateMany({
    where: { id: { in: ids } },
    data: { isActive: true, status: 'PENDING', lastError: null, failCount: 0, nextCheckAt: new Date() },
  });
}

export async function saveCredential(dto: SaveCredentialDto, userId: string) {
  let domain: string;
  let parsed: ParsedCookies;
  let userAgent: string | null;
  try {
    domain = domainOf(dto.site);
    parsed = parseCookieInput(dto.cookie, domain);
    // Il campo User-Agent, se compilato, vale più di quello del comando curl
    userAgent = cleanUserAgent(dto.userAgent) ?? cleanUserAgent(parsed.userAgent);
  } catch (err) {
    if (err instanceof CookieInputError) throw new AppError(400, err.message);
    throw err;
  }
  const data = {
    cookieEnc: encrypt(parsed.header, secretKey),
    cookieNames: parsed.names,
    userAgent,
    status: 'UNVERIFIED' as const,
    lastError: null,
    lastStatus: null,
    expiredAt: null,
  };
  const cred = await prisma.siteCredential.upsert({
    where: { userId_domain: { userId, domain } },
    create: { userId, domain, ...data },
    update: data,
    select: { id: true },
  });
  // Prima la verifica: le fonti riavviate occuperebbero il worker e la farebbero scadere
  const verification = await verifyCredential(cred.id, userId, dto.testUrl);
  await resumeSources(userId, domain);
  return { credential: (await listCredentials(userId)).find((c) => c.id === cred.id), verification };
}

export async function verifyCredential(id: string, userId: string, testUrl?: string) {
  const cred = await prisma.siteCredential.findFirst({ where: { id, userId }, select: { id: true, domain: true } });
  if (!cred) throw new AppError(404, 'Accesso non trovato');
  const url = testUrl && hostMatches(testUrl, cred.domain) ? testUrl : `https://${cred.domain}/`;
  const job = await watchUserQueue.add(
    'verify',
    { type: 'verify', userId, credentialId: cred.id, url },
    USER_JOB,
  );
  try {
    return await job.waitUntilFinished(watchUserQueueEvents, PREVIEW_TIMEOUT_MS);
  } catch (err) {
    const msg = (err as Error).message;
    return { ok: false, message: /timed out/i.test(msg) ? 'Il sito non ha risposto in tempo' : msg };
  }
}

export async function deleteCredential(id: string, userId: string) {
  const cred = await prisma.siteCredential.findFirst({ where: { id, userId } });
  if (!cred) throw new AppError(404, 'Accesso non trovato');
  await prisma.siteCredential.delete({ where: { id } });
}

// ─────────────────────────────────────────────────────────────────────────────
// Cambi di dominio (il worker li rileva da redirect o domini spariti)
// ─────────────────────────────────────────────────────────────────────────────

const DOMAIN_MOVE_TIMEOUT_MS = 180_000;

function hostOrNull(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
}

function hostInput(input: string): string {
  try {
    return domainOf(input);
  } catch {
    throw new AppError(400, `Indirizzo non valido: ${input}`);
  }
}

/** Fonti e segnalibri dell'utente sul dominio indicato. */
async function onHost(userId: string, host: string) {
  const like = `%${host}%`;
  const [sources, bookmarks] = await Promise.all([
    prisma.watchSource.findMany({
      where: { userId, OR: [{ url: { contains: host } }, { feedUrl: { contains: host } }] },
      select: { id: true, name: true, url: true, feedUrl: true },
    }),
    prisma.$queryRaw<Array<{ id: string; url: string }>>`
      SELECT id, url FROM "Bookmark" WHERE "userId" = ${userId} AND "deletedAt" IS NULL AND url LIKE ${like}`,
  ]);
  return {
    sources: sources.filter((s) => hostOrNull(s.url) === host || hostOrNull(s.feedUrl) === host),
    bookmarks: bookmarks.filter((b) => hostOrNull(b.url) === host),
  };
}

/** Proposte in attesa, con quante fonti e segnalibri toccano. */
export async function listDomainMoves(userId: string) {
  const moves = await prisma.domainMove.findMany({ where: { userId, status: 'PENDING' }, orderBy: { createdAt: 'desc' } });
  return Promise.all(moves.map(async (m) => {
    const { sources, bookmarks } = await onHost(userId, m.oldHost);
    return { ...m, sources: sources.map((s) => ({ id: s.id, name: s.name })), bookmarkCount: bookmarks.length };
  }));
}

/** Cambio di dominio indicato dall'utente (es. "eurekaddl.living" → "eurekaddl.beer"). */
export async function createDomainMove(dto: CreateDomainMoveDto, userId: string) {
  const oldHost = hostInput(dto.from);
  const newHost = hostInput(dto.to);
  if (oldHost === newHost) throw new AppError(400, 'Il nuovo dominio è uguale a quello vecchio');
  const { sources, bookmarks } = await onHost(userId, oldHost);
  if (sources.length === 0 && bookmarks.length === 0) throw new AppError(404, `Nessuna fonte o segnalibro su ${oldHost}`);
  return prisma.domainMove.upsert({
    where: { userId_oldHost_newHost: { userId, oldHost, newHost } },
    create: { userId, oldHost, newHost, reason: 'MANUAL' },
    update: { status: 'PENDING', resolvedAt: null },
  });
}

/**
 * Applica il cambio: fonti ed elementi li sposta il worker (deve riscaricare le
 * fonti per riallineare le chiavi), i segnalibri il backend (hash dell'URL).
 */
export async function applyDomainMove(id: string, userId: string) {
  const move = await prisma.domainMove.findFirst({ where: { id, userId } });
  if (!move) throw new AppError(404, 'Proposta non trovata');
  if (move.status === 'APPLIED') throw new AppError(409, 'Cambio già applicato');

  const job = await watchQueue.add(
    'domainMove',
    { type: 'domainMove', userId, moveId: id },
    // lifo: l'utente aspetta, passa davanti ai controlli periodici in coda
    { removeOnComplete: { age: 300 }, removeOnFail: { age: 300 }, attempts: 1, lifo: true },
  );
  let result: { sources: number; items: number; realigned: number };
  try {
    result = await job.waitUntilFinished(watchQueueEvents, DOMAIN_MOVE_TIMEOUT_MS);
  } catch (err) {
    throw new AppError(422, (err as Error).message);
  }

  // Segnalibri: nuovo URL e nuovo hash; se il nuovo indirizzo è già salvato si lascia com'è
  const { bookmarks } = await onHost(userId, move.oldHost);
  let movedBookmarks = 0;
  for (const b of bookmarks) {
    const u = new URL(b.url);
    u.hostname = move.newHost;
    const { normalized, hash } = normalizeAndHash(u.toString());
    const clash = await prisma.bookmark.findFirst({ where: { userId, urlHash: hash, id: { not: b.id } }, select: { id: true } });
    if (clash) continue;
    await prisma.bookmark.update({ where: { id: b.id }, data: { url: normalized, urlHash: hash } });
    movedBookmarks++;
  }
  return { ...result, bookmarks: movedBookmarks, oldHost: move.oldHost, newHost: move.newHost };
}

export async function dismissDomainMove(id: string, userId: string) {
  const { count } = await prisma.domainMove.updateMany({
    where: { id, userId, status: 'PENDING' },
    data: { status: 'DISMISSED', resolvedAt: new Date() },
  });
  if (!count) throw new AppError(404, 'Proposta non trovata');
}
