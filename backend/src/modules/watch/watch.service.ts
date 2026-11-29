import { Prisma } from '@prisma/client';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { prisma } from '../../lib/prisma';
import { ADULT_CATEGORY, watchAdultQueue, watchQueue, watchQueueEvents, watchUserQueue, watchUserQueueEvents } from '../../lib/queue';
import { normalizeAndHash } from '../../utils/url-hash';
import { AppError } from '../../middleware/error.middleware';
import { createBookmark } from '../bookmarks/bookmarks.service';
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
import { paperAsHtml, readPaper } from './paper';
import { renderPdfPage } from './paper-pdf';
import type { CreateDomainMoveDto, CreateSourceDto, ListItemsDto, MagazineDto, SOURCE_TYPES, SummaryDto, SummarizeTextDto, TitleTranslationsDto, PreviewDto, ReadAllDto, SaveCredentialDto, UpdateItemDto, UpdateSourceDto } from './watch.schema';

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

/** Categoria di ciascuna fonte dell'utente (id -> categoria), con l'eredità dal padre del sito. */
async function resolveCategories(userId: string, sources?: (Categorized & { id: string; url: string })[]) {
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
  // Nessuna fonte padre: vale la cartella del segnalibro più simile dello stesso sito
  const bookmarks = (await prisma.bookmark.findMany({
    where: { userId, deletedAt: null, folderId: { not: null } },
    select: { url: true, folder: { select: { name: true } } },
  })).flatMap((b) => (b.folder ? [{ url: b.url, folder: b.folder.name }] : []));
  return new Map(all.map((s) => {
    const site = hostOf(s.url);
    return [s.id, categoryOf(s) ?? (site ? parent.get(site)?.category : undefined) ?? closestBookmarkFolder(s.url, bookmarks)];
  }));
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
  const unread = await prisma.watchItem.groupBy({
    by: ['sourceId'],
    where: { userId, isRead: false, isHidden: false },
    _count: { _all: true },
  });
  const counts = new Map(unread.map((u) => [u.sourceId, u._count._all]));
  const [categories, hidden, off, secret] = await Promise.all([resolveCategories(userId, sources), hiddenCategories(userId), hiddenKinds(userId), hiddenSectionNames(userId)]);
  return sources
    // Fonti di sezioni nascoste: fuori da ovunque finché non si sblocca col PIN
    .filter((s) => revealHidden || !isInHiddenSection(categories.get(s.id), secret))
    .map((s) => {
      const src = withCategory(s, categories);
      const type = sourceType(s);
      return { ...src, unreadCount: counts.get(s.id) ?? 0, hiddenFromAll: !!src.category && hidden.has(src.category), hidden: !!src.category && secret.has(src.category), sourceType: type, typeOff: isTypeOff(off, type, src.category) };
    });
}

/** La categoria risolta appartiene a una sezione nascosta? */
function isInHiddenSection(category: string | null | undefined, hiddenNames: Set<string>): boolean {
  return !!category && hiddenNames.has(category);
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
  return listSources(userId);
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
  }
  return { updated: count + fromFolder.count };
}

export async function deleteSource(id: string, userId: string) {
  await assertSource(id, userId);
  await prisma.watchSource.delete({ where: { id } });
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

export async function listItems(dto: ListItemsDto, userId: string, revealHidden = false) {
  const base = {
    userId,
    isHidden: false,
    // La ricerca resta dentro la fonte, il sito o la categoria selezionata
    ...(await scopeFor(userId, dto, revealHidden)),
    ...(dto.unread !== undefined && { isRead: !dto.unread }),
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
  const [rows, total] = await Promise.all([
    prisma.watchItem.findMany({
      where,
      orderBy: [{ listedAt: 'desc' }, { id: 'desc' }],
      skip: (dto.page - 1) * dto.limit,
      take: dto.limit,
      include: { source: { select: { id: true, name: true, kind: true, mode: true, delivery: true } }, ...TAG_SELECT },
    }),
    prisma.watchItem.count({ where }),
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
 * Rivista: gli aggiornamenti non letti del periodo, pochi per fonte e divisi per categoria.
 * Restano fuori le fonti spente, le categorie escluse da "Tutti" e i tipi di fonte spenti.
 * Con una ricerca (q) al posto dei non letti ci sono gli elementi trovati del periodo, letti
 * compresi, e i conteggi (sezioni, argomenti, fonti) sono dei risultati.
 */
export async function magazine(dto: MagazineDto, userId: string, revealHidden = false) {
  const [all, hidden, off, secret] = await Promise.all([
    prisma.watchSource.findMany({
      where: { userId },
      select: { id: true, url: true, kind: true, isActive: true, position: true, category: true, ...WITH_FOLDER },
    }),
    hiddenCategories(userId),
    hiddenKinds(userId),
    hiddenSectionNames(userId),
  ]);
  const categories = await resolveCategories(userId, all);
  const wanted = dto.category === undefined ? undefined : dto.category === '-' ? null : dto.category;
  // Tutte le fonti accese; fuori le sezioni nascoste finché non si sblocca col PIN
  const eligible = all.filter((s) => s.isActive
    && !isTypeOff(off, sourceType(s), categories.get(s.id) ?? null)
    && (revealHidden || !isInHiddenSection(categories.get(s.id), secret)));
  const empty = { days: dto.days, topics: [] as never[], sections: [] as never[] };
  if (eligible.length === 0) return empty;

  // Due query leggere invece di una sola che ordina tutti i 7 giorni:
  //  - picks: i più recenti non letti del periodo per fonte. Filtrando prima il periodo, usa
  //    l'indice (userId, listedAt) e ordina in memoria poche migliaia di righe, non ~200k.
  //  - counts: volume della fonte (7 giorni) e non letti del periodo, come aggregato per fonte.
  const sourceIds = eligible.map((s) => s.id);
  const inPeriod = Prisma.sql`"userId" = ${userId} AND NOT "isHidden"
    AND "listedAt" >= now() - make_interval(days => ${dto.days}::int) AND "listedAt" <= now()
    AND "sourceId" = ANY(${sourceIds}::text[])`;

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
  const [picks, counts] = await Promise.all([
    prisma.$queryRaw<Omit<MagazineRow, 'vol' | 'fresh'>[]>(Prisma.sql`
      SELECT id, "sourceId", key, title, "listedAt" FROM (
        SELECT id, "sourceId", key, title, "listedAt",
          row_number() OVER (PARTITION BY "sourceId" ORDER BY "listedAt" DESC, id DESC) AS rn
        FROM "WatchItem"
        WHERE ${inPeriod} AND ${search ? Prisma.sql`id = ANY(${search.ids}::text[])` : Prisma.sql`NOT "isRead"`}
      ) t WHERE rn <= ${dto.perSource}::int`),
    prisma.$queryRaw<{ sourceId: string; vol: number; fresh: number }[]>(Prisma.sql`
      SELECT "sourceId", count(*)::int AS vol,
        count(*) FILTER (WHERE NOT "isRead" AND "listedAt" >= now() - make_interval(days => ${dto.days}::int))::int AS fresh
      FROM "WatchItem"
      WHERE "userId" = ${userId} AND NOT "isHidden"
        AND "listedAt" > now() - interval '7 days' AND "listedAt" <= now()
        AND "sourceId" = ANY(${sourceIds}::text[])
      GROUP BY "sourceId"`),
  ]);
  const bySource = new Map(counts.map((c) => [c.sourceId, c]));
  // fresh: i non letti del periodo della fonte, o con la ricerca i suoi risultati
  const freshOf = (sourceId: string) => (search ? search.hits.get(sourceId) ?? 0 : bySource.get(sourceId)?.fresh ?? 0);
  const rows: MagazineRow[] = picks.map((p) => ({ ...p, vol: bySource.get(p.sourceId)?.vol ?? 0, fresh: freshOf(p.sourceId) }));

  // Sezioni nell'ordine della colonna Fonti (prima posizione tra le fonti della categoria), "senza categoria" in fondo
  const order = new Map<string | null, number>();
  for (const s of eligible) {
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
  const topics = [...order.keys()].sort(inOrder).map((category) => ({
    category,
    total: totalOf(byCategory.get(category) ?? []),
    hiddenFromAll: category !== null && hidden.has(category),
  }));
  const drafts = [...byCategory]
    // Una sezione chiesta per nome si vede anche se esclusa da "Tutti"
    .filter(([category]) => (wanted === undefined ? !(category !== null && hidden.has(category)) : category === wanted))
    .map(([category, list]) => ({
      category,
      total: totalOf(list),
      sources: new Set(list.map((r) => r.sourceId)).size,
      picked: pickForMagazine(list, dto.limit, duplicateKeys, dto.order),
    }))
    .sort((a, b) => inOrder(a.category, b.category));

  const picked = drafts.flatMap((d) => d.picked);
  const items = new Map((await prisma.watchItem.findMany({
    where: { userId, id: { in: picked.map((r) => r.id) } },
    include: ITEM_SOURCE,
  })).map((i) => [i.id, i]));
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

/**
 * Copertina dell'elemento (og:image della pagina): il worker la cerca la prima volta,
 * poi resta salvata. Anche "non trovata" si ricorda, per non riprovare a ogni apertura.
 */
export async function itemImage(id: string, userId: string) {
  const item = await assertItem(id, userId);
  if (item.imageCheckedAt) return { image: publicImage(item.image) };
  let image = knownImage(item.url);
  if (!image) {
    const job = await watchUserQueue.add('content', { type: 'content', url: item.url, userId }, USER_JOB);
    try {
      const raw: { url: string; image?: string } = await job.waitUntilFinished(watchUserQueueEvents, IMAGE_TIMEOUT_MS);
      image = cleanImageUrl(raw.image, raw.url);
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
  const item = await assertItem(id, userId);
  return { id: item.id, url: item.url, title: item.title, sourceId: item.sourceId };
}

/**
 * "Cerca simili": gli altri aggiornamenti che trattano lo stesso tema di questo articolo.
 * Un articolo non ha un titolo in comune con un altro, ma ha dei soggetti: dai concetti del
 * titolo (DeepSeek), si cercano gli articoli che ne condividono di più e si ordinano per quanti
 * ne condividono. Cercare un solo soggetto era troppo largo (un concetto generico pesca tutto)
 * o troppo stretto (una forma rara pesca zero): qui conta la sovrapposizione.
 */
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

  // Quanti concetti dell'articolo compaiono in ciascun altro aggiornamento (titolo, traduzione,
  // URL, abstract e autori dei paper). Stessa espressione dell'indice trgm e di findMatches.
  const hay = Prisma.sql`(i.title || ' ' || coalesce(i."titleIt", '') || ' ' || i.url || ' ' || coalesce(i.paper->>'abstract', '') || ' ' || coalesce(i.paper->>'authorsLine', ''))`;
  const perConcept = concepts.map((forms) => Prisma.sql`(CASE WHEN ${hay} ~* ${anyOf(forms)} THEN 1 ELSE 0 END)`);
  const shared = Prisma.join(perConcept, ' + ');
  const anyPattern = concepts.map(anyOf).join('|');
  const rows = await prisma.$queryRaw<{ id: string; shared: number }[]>(Prisma.sql`
    SELECT i.id, (${shared}) AS shared
    FROM "WatchItem" i
    WHERE i."userId" = ${userId} AND i."isHidden" = false AND i.id <> ${item.id}
      AND ${hay} ~* ${anyPattern}
    ORDER BY i."listedAt" DESC
    LIMIT 5000`);

  // Simile = condivide il tema, non una sola parola: con due o più concetti ne servono almeno due
  const floor = concepts.length >= 2 ? 2 : 1;
  const scored = rows
    .map((r) => ({ id: String(r.id), shared: Number(r.shared) }))
    .filter((r) => r.shared >= floor);
  if (scored.length === 0) return { data: [], meta };

  // Solo gli aggiornamenti visibili (fonti spente, categorie escluse e sezioni nascoste fuori)
  const base: Prisma.WatchItemWhereInput = { userId, isHidden: false, ...(await scopeFor(userId, {}, revealHidden)) };
  const visible = new Set(
    (await prisma.watchItem.findMany({ where: { ...base, id: { in: scored.map((s) => s.id) } }, select: { id: true } })).map((r) => r.id),
  );
  // Ordine: più concetti condivisi prima; a parità resta il più recente (SQL già per listedAt desc, sort stabile)
  const ordered = scored.filter((s) => visible.has(s.id)).sort((a, b) => b.shared - a.shared);
  // Via i doppioni: la stessa notizia arriva da più fonti/locali (Google News) con titolo identico
  const titleById = new Map(
    (await prisma.watchItem.findMany({ where: { id: { in: ordered.map((s) => s.id) } }, select: { id: true, title: true } }))
      .map((r) => [r.id, r.title.toLowerCase().replace(/\s+/g, ' ').trim()]),
  );
  const seenTitle = new Set<string>();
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
  return { ...raw, image: publicImage(raw.image), html: rewriteOnionImages(sanitizeContent(raw.html, raw.url)) };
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
