/**
 * Paper di un periodo, ordinati mettendo in cima autore o tema già salvati.
 * Nessuna chiamata a un modello: il testo è l'abstract del feed.
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { readPaper } from './paper';
import { compareShelf, mergeTaste, paperBoost, parseStoredTaste, personNames, tasteFrom, type PaperBoost } from './paper-shelf';
import { bestTier, matchScore, searchTerms, termPattern } from './search';
import { buildProfile, paperBaseId, rankPapers } from './paper-rank';

const TTL_MS = 20_000;
const TAKE = 300;
const MIN_SCORE = 0.5;

export interface PaperShelfItem {
  id: string;
  url: string;
  title: string;
  titleIt: string | null;
  listedAt: string;
  isRead: boolean;
  savedBookmarkId: string | null;
  source: { id: string; name: string };
  paper: {
    source: string;
    id?: string;
    authors: string[];
    categories: string[];
    abstract: string;
    pdfUrl?: string;
  };
  boost: PaperBoost;
}

export interface PaperShelf {
  days: number;
  capped: boolean;
  taste: { authors: number; topics: number };
  data: PaperShelfItem[];
}

const cache = new Map<string, { at: number; body: PaperShelf }>();
const facetCache = new Map<string, { at: number; rows: { sourceId: string; count: number }[] }>();
const searchCache = new Map<string, { at: number; rows: PaperHit[] }>();

export interface PaperHit {
  id: string;
  sourceId: string;
  listedAt: Date;
  score: number;
}

export function dropPaperShelfCache(userId: string) {
  for (const key of cache.keys()) if (key.startsWith(`${userId}|`)) cache.delete(key);
  for (const key of facetCache.keys()) if (key.startsWith(`${userId}|`)) facetCache.delete(key);
  for (const key of searchCache.keys()) if (key.startsWith(`${userId}|`)) searchCache.delete(key);
  for (const key of picksCache.keys()) if (key.startsWith(`${userId}|`)) picksCache.delete(key);
  for (const key of profileCache.keys()) if (key.startsWith(`${userId}|`)) profileCache.delete(key);
  for (const key of poolCache.keys()) if (key.startsWith(`${userId}|`)) poolCache.delete(key);
}

export async function rememberPaperTaste(userId: string, paperValue: unknown) {
  const paper = readPaper(paperValue);
  if (!paper) return;
  const rows = await prisma.$queryRaw<{ paperTaste: unknown }[]>`
    SELECT "paperTaste" FROM "User" WHERE id = ${userId}`;
  const next = mergeTaste(parseStoredTaste(rows[0]?.paperTaste), paper);
  await prisma.$executeRaw`
    UPDATE "User" SET "paperTaste" = ${JSON.stringify(next)}::jsonb WHERE id = ${userId}`;
  dropPaperShelfCache(userId);
}

/** Paper per fonte nel periodo. Parte dall'indice per data, non da una scansione della tabella. */
export async function paperSourceCounts(userId: string, days: number, hiddenMark: string, revealHidden: boolean) {
  const key = `${userId}|${days}|${revealHidden ? 1 : 0}|${hiddenMark}`;
  const hit = facetCache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.rows;
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const now = new Date();
  const rows = await prisma.$queryRaw<{ sourceId: string; count: number }[]>`
    WITH recent AS MATERIALIZED (
      SELECT "sourceId"
      FROM "WatchItem"
      WHERE "userId" = ${userId}
        AND "listedAt" >= ${since}
        AND "listedAt" <= ${now}
        AND NOT "isHidden"
        AND paper IS NOT NULL
    )
    SELECT "sourceId", count(*)::int AS count
    FROM recent
    GROUP BY 1
  `;
  const body = rows.map((row) => ({ sourceId: row.sourceId, count: Number(row.count) }));
  facetCache.set(key, { at: Date.now(), rows: body });
  return body;
}

/** Stesse parole della ricerca di Linko, solo sui paper del periodo. Nessun modello. */
export async function matchPapers(
  userId: string,
  days: number,
  hiddenSourceIds: string[],
  revealHidden: boolean,
  q: string,
  qAlt?: string,
): Promise<PaperHit[]> {
  const key = `${userId}|${days}|${revealHidden ? 1 : 0}|${hiddenSourceIds.length}|${q}|${qAlt ?? ''}`;
  const hit = searchCache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.rows;
  const terms = [searchTerms(q)];
  if (qAlt) {
    const alt = searchTerms(qAlt);
    if (alt.length > 0 && alt.join(' ') !== terms[0].join(' ')) terms.push(alt);
  }
  const sets = terms.map((part) => part.map(termPattern)).filter((part) => part.length > 0);
  if (sets.length === 0) {
    searchCache.set(key, { at: Date.now(), rows: [] });
    return [];
  }
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const now = new Date();
  const hay = Prisma.sql`(i.title || ' ' || coalesce(i."titleIt", '') || ' ' || i.url || ' ' || coalesce(i.paper->>'abstract', '') || ' ' || coalesce(i.paper->>'authorsLine', ''))`;
  const pattern = [...new Set(sets.flat())].join('|');
  const cols = sets.map((part, i) => Prisma.sql`${Prisma.join(part.map((p) => Prisma.sql`(CASE WHEN ${hay} ~* ${p} THEN 1 ELSE 0 END)`), ' + ')}::int AS ${Prisma.raw(`s${i}`)}`);
  const hiddenSql = hiddenSourceIds.length
    ? Prisma.sql`AND i."sourceId" NOT IN (${Prisma.join(hiddenSourceIds)})`
    : Prisma.empty;
  const rows = await prisma.$queryRaw<Array<Record<string, unknown>>>(Prisma.sql`
    WITH recent AS MATERIALIZED (
      SELECT i.id, i."sourceId", i."listedAt", i.title, i."titleIt", i.url, i.paper
      FROM "WatchItem" i
      WHERE i."userId" = ${userId}
        AND i."listedAt" >= ${since}
        AND i."listedAt" <= ${now}
        AND NOT i."isHidden"
        AND i.paper IS NOT NULL
        ${hiddenSql}
    )
    SELECT i.id, i."sourceId", i."listedAt", ${Prisma.join(cols, ', ')}
    FROM recent i
    WHERE ${hay} ~* ${pattern}
  `);
  const sizes = sets.map((part) => part.length);
  const scores = new Map<string, number>();
  const byId = new Map<string, PaperHit>();
  for (const row of rows) {
    const score = matchScore(sets.map((_, i) => Number(row[`s${i}`] ?? 0)), sizes);
    if (score < MIN_SCORE) continue;
    const id = String(row.id);
    const listedAt = row.listedAt instanceof Date ? row.listedAt : new Date(String(row.listedAt));
    scores.set(id, score);
    byId.set(id, { id, sourceId: String(row.sourceId), listedAt, score });
  }
  const tier = bestTier(scores, [...scores.keys()]);
  const body = tier.ids.flatMap((id) => {
    const row = byId.get(id);
    return row ? [row] : [];
  });
  searchCache.set(key, { at: Date.now(), rows: body });
  return body;
}

export async function loadPaperShelf(
  userId: string,
  days: number,
  hiddenSourceIds: string[],
  revealHidden: boolean,
  categoryKey = '',
  sourceIds: string[] | null = null,
  onlyIds: string[] | null = null,
): Promise<PaperShelf> {
  const key = `${userId}|${days}|${revealHidden ? 1 : 0}|${hiddenSourceIds.length}|${categoryKey}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.body;

  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const skip = (onlyIds !== null && onlyIds.length === 0)
    || (onlyIds === null && !!sourceIds && sourceIds.length === 0);
  const select = {
    id: true,
    url: true,
    title: true,
    titleIt: true,
    listedAt: true,
    isRead: true,
    savedBookmarkId: true,
    paper: true,
    source: { select: { id: true, name: true } },
  } as const;
  const [tasteRows, items] = await Promise.all([
    prisma.$queryRaw<{ paperTaste: unknown }[]>`SELECT "paperTaste" FROM "User" WHERE id = ${userId}`,
    skip ? null : onlyIds
      ? prisma.watchItem.findMany({
        where: { userId, id: { in: onlyIds }, isHidden: false, paper: { not: Prisma.DbNull } },
        select,
      })
      : prisma.watchItem.findMany({
        where: {
          userId,
          isHidden: false,
          paper: { not: Prisma.DbNull },
          listedAt: { gte: since, lte: new Date() },
          ...(sourceIds
            ? { sourceId: { in: sourceIds } }
            : hiddenSourceIds.length ? { sourceId: { notIn: hiddenSourceIds } } : {}),
        },
        orderBy: [{ listedAt: 'desc' }, { id: 'desc' }],
        take: TAKE,
        select,
      }),
  ]);
  const found = items ?? [];
  const stored = parseStoredTaste(tasteRows[0]?.paperTaste);
  const taste = tasteFrom(stored);
  const data = found.flatMap((item) => {
    const paper = readPaper(item.paper);
    if (!paper) return [];
    const authors = personNames(paper.authors);
    return [{
      id: item.id,
      url: item.url,
      title: item.title,
      titleIt: item.titleIt,
      listedAt: item.listedAt.toISOString(),
      isRead: item.isRead,
      savedBookmarkId: item.savedBookmarkId,
      source: item.source,
      paper: {
        source: paper.source,
        ...(paper.id ? { id: paper.id } : {}),
        authors,
        categories: paper.categories,
        abstract: paper.abstract,
        ...(paper.pdfUrl ? { pdfUrl: paper.pdfUrl } : {}),
      },
      boost: paperBoost({ authors, categories: paper.categories }, taste),
    }];
  }).sort(compareShelf);

  const body: PaperShelf = {
    days,
    capped: found.length >= TAKE,
    taste: { authors: stored.authors.length, topics: stored.categories.length },
    data,
  };
  cache.set(key, { at: Date.now(), body });
  return body;
}

// ── Per te: i paper più vicini ai tuoi interessi, e quelli segnalati da altre fonti ──

export interface PaperRef { source: string; url: string }
export interface PaperPick extends PaperShelfItem {
  score: number;
  terms: string[];
  refs: PaperRef[];
}

const PICKS_TTL_MS = 5 * 60_000;
const REFS_TTL_MS = 30 * 60_000;
const picksCache = new Map<string, { at: number; body: { data: PaperPick[]; profile: number } }>();
const refsCache = new Map<string, { at: number; byId: Map<string, PaperRef[]> }>();
const profileCache = new Map<string, { at: number; profile: Map<string, number> }>();

/**
 * Paper citati fuori dai feed di arXiv (Hacker News, Hugging Face, blog…): elementi degli ultimi
 * 30 giorni il cui indirizzo porta a un id arXiv. Indice per id senza versione.
 */
async function paperRefs(userId: string): Promise<Map<string, PaperRef[]>> {
  const hit = refsCache.get(userId);
  if (hit && Date.now() - hit.at < REFS_TTL_MS) return hit.byId;
  const rows = await prisma.$queryRaw<{ aid: string; source: string; url: string }[]>`
    SELECT substring(w.url from '(\d{4}\.\d{4,5})') AS aid, s.name AS source, w.url
    FROM "WatchItem" w JOIN "WatchSource" s ON s.id = w."sourceId"
    WHERE w."userId" = ${userId}
      AND w."listedAt" > now() - interval '30 days'
      AND NOT w."isHidden"
      AND w.paper IS NULL
      AND w.url ~ '(arxiv\.org/(abs|pdf|html)/|huggingface\.co/papers/|alphaxiv\.org/(abs/)?|paperswithcode\.com/paper/)\d{4}\.\d{4,5}'
      AND s.url !~* 'arxiv\.org'`;
  const byId = new Map<string, PaperRef[]>();
  for (const r of rows) {
    const list = byId.get(r.aid) ?? [];
    if (!list.some((x) => x.source === r.source)) list.push({ source: r.source, url: r.url });
    byId.set(r.aid, list);
  }
  refsCache.set(userId, { at: Date.now(), byId });
  return byId;
}

/** Profilo dei tuoi interessi: chip di ricerca, paper salvati, articoli taggati, segnalibri (fuori dalle sezioni nascoste). */
async function interestProfile(userId: string, hiddenNames: string[]): Promise<Map<string, number>> {
  const key = `${userId}|${hiddenNames.join(',')}`;
  const hit = profileCache.get(key);
  if (hit && Date.now() - hit.at < PICKS_TTL_MS) return hit.profile;
  const [chips, saved, tagged, bookmarks] = await Promise.all([
    prisma.tag.findMany({ where: { userId, searchChip: true }, select: { name: true } }),
    prisma.watchItem.findMany({
      where: { userId, savedBookmarkId: { not: null }, paper: { not: Prisma.DbNull } },
      select: { title: true },
      take: 500,
      orderBy: { listedAt: 'desc' },
    }),
    prisma.watchItemTag.findMany({ where: { tag: { userId } }, select: { item: { select: { title: true } }, tag: { select: { name: true } } }, take: 500 }),
    prisma.bookmark.findMany({
      where: { userId, deletedAt: null, ...(hiddenNames.length ? { NOT: { folder: { name: { in: hiddenNames } } } } : {}) },
      select: { title: true, description: true },
      take: 5000,
    }),
  ]);
  const profile = buildProfile([
    ...chips.map((c) => ({ text: c.name, weight: 6 })),
    ...saved.map((s) => ({ text: s.title, weight: 3 })),
    ...tagged.flatMap((t) => [{ text: t.tag.name, weight: 4 }, { text: t.item.title, weight: 1 }]),
    ...bookmarks.map((b) => ({ text: `${b.title} ${b.description ?? ''}`, weight: 0.5, bulk: true })),
  ]);
  profileCache.set(key, { at: Date.now(), profile });
  return profile;
}

/** Un paper del periodo (uno per id arXiv), con il suo punteggio "Per te". */
export interface PoolPaper {
  id: string;
  sourceId: string;
  baseId: string | null;
  listedAt: Date;
  /** Letto se una qualunque delle sue copie (liste arXiv diverse) è stata letta. */
  isRead: boolean;
  /** Tutte le copie, per segnarle lette insieme, e le fonti (liste) da cui arriva. */
  memberIds: string[];
  memberSources: string[];
  score: number;
  terms: string[];
  refs: PaperRef[];
}

const poolCache = new Map<string, { at: number; body: { papers: PoolPaper[]; profile: number } }>();

/**
 * Tutti i paper del periodo, uno per id arXiv, con il punteggio "Per te" (interessi, segnalazioni,
 * autori e temi dei salvati). Base comune di "Per te" e delle sezioni della pagina Paper.
 */
export async function paperPool(userId: string, days: number, hiddenSourceIds: string[], hiddenNames: string[], revealHidden: boolean) {
  const key = `${userId}|${days}|${revealHidden ? 1 : 0}|${hiddenSourceIds.length}|${hiddenSourceIds[0] ?? ''}`;
  const hit = poolCache.get(key);
  if (hit && Date.now() - hit.at < PICKS_TTL_MS) return hit.body;
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const hiddenSql = hiddenSourceIds.length ? Prisma.sql`AND "sourceId" NOT IN (${Prisma.join(hiddenSourceIds)})` : Prisma.empty;
  const [rows, profile, refs, tasteRows] = await Promise.all([
    prisma.$queryRaw<{ id: string; sourceId: string; isRead: boolean; title: string; abstract: string | null; pid: string | null; listedAt: Date; authors: unknown; categories: unknown }[]>(Prisma.sql`
      SELECT id, "sourceId", "isRead", title, paper->>'abstract' AS abstract, paper->>'id' AS pid, "listedAt", paper->'authors' AS authors, paper->'categories' AS categories
      FROM "WatchItem"
      WHERE "userId" = ${userId} AND NOT "isHidden" AND paper IS NOT NULL
        AND "listedAt" >= ${since} AND "listedAt" <= now()
        ${hiddenSql}`),
    interestProfile(userId, hiddenNames),
    paperRefs(userId),
    prisma.$queryRaw<{ paperTaste: unknown }[]>`SELECT "paperTaste" FROM "User" WHERE id = ${userId}`,
  ]);
  const taste = tasteFrom(parseStoredTaste(tasteRows[0]?.paperTaste));
  const BOOST = { both: 2, author: 1.5, topic: 0.5 } as const;
  // Copie dello stesso paper (cs.AI e cs.LG, v1 e v2): una sola, la più recente
  const groups = new Map<string, typeof rows>();
  for (const r of rows) {
    const k = paperBaseId(r.pid) ?? r.id;
    const list = groups.get(k);
    if (list) list.push(r); else groups.set(k, [r]);
  }
  const reps = [...groups.values()].map((list) => {
    list.sort((a, b) => b.listedAt.getTime() - a.listedAt.getTime());
    const r = list[0];
    return {
      id: r.id,
      sourceId: r.sourceId,
      baseId: paperBaseId(r.pid),
      title: r.title,
      abstract: r.abstract ?? '',
      listedAt: r.listedAt,
      isRead: list.some((x) => x.isRead),
      memberIds: list.map((x) => x.id),
      memberSources: [...new Set(list.map((x) => x.sourceId))],
      authors: Array.isArray(r.authors) ? (r.authors as unknown[]).filter((a): a is string => typeof a === 'string') : [],
      categories: [...new Set(list.flatMap((x) => (Array.isArray(x.categories) ? (x.categories as unknown[]).filter((c): c is string => typeof c === 'string') : [])))],
    };
  });
  const ranked = new Map(rankPapers(
    reps,
    profile,
    (p) => (p.baseId ? refs.get(p.baseId)?.length ?? 0 : 0),
    (p) => { const b = paperBoost({ authors: personNames(p.authors), categories: p.categories }, taste); return b ? BOOST[b] : 0; },
    Number.POSITIVE_INFINITY,
  ).map((r) => [r.paper.id, r]));
  const papers: PoolPaper[] = reps.map((p) => {
    const r = ranked.get(p.id);
    return {
      id: p.id,
      sourceId: p.sourceId,
      baseId: p.baseId,
      listedAt: p.listedAt,
      isRead: p.isRead,
      memberIds: p.memberIds,
      memberSources: p.memberSources,
      score: r ? Math.round(r.score * 100) / 100 : 0,
      terms: r?.terms ?? [],
      refs: p.baseId ? refs.get(p.baseId) ?? [] : [],
    };
  });
  const body = { papers, profile: profile.size };
  poolCache.set(key, { at: Date.now(), body });
  return body;
}

/** I paper "Per te" del periodo (un paper per id arXiv). */
export async function loadPaperPicks(userId: string, days: number, hiddenSourceIds: string[], hiddenNames: string[], revealHidden: boolean, limit = 10) {
  const key = `${userId}|${days}|${revealHidden ? 1 : 0}|${hiddenSourceIds.length}`;
  const hit = picksCache.get(key);
  if (hit && Date.now() - hit.at < PICKS_TTL_MS) return hit.body;
  const pool = await paperPool(userId, days, hiddenSourceIds, hiddenNames, revealHidden);
  const ranked = pool.papers.filter((p) => p.score > 0).sort((a, b) => b.score - a.score).slice(0, limit);
  const full = ranked.length === 0 ? { data: [] as PaperShelfItem[] } : await loadPaperShelf(userId, days, hiddenSourceIds, revealHidden, `picks|${ranked.map((r) => r.id).join(',')}`, null, ranked.map((r) => r.id));
  const byId = new Map(full.data.map((d) => [d.id, d]));
  const data = ranked.flatMap((r) => {
    const item = byId.get(r.id);
    return item ? [{ ...item, score: r.score, terms: r.terms, refs: r.refs }] : [];
  });
  const body = { data, profile: pool.profile };
  picksCache.set(key, { at: Date.now(), body });
  return body;
}
