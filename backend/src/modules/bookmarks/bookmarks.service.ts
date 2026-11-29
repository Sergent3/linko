import { prisma } from '../../lib/prisma';
import { enrichQueue, healthCheckQueue, tagQueue } from '../../lib/queue';
import { normalizeAndHash } from '../../utils/url-hash';
import { getTagsByDomain, mergeTags } from '../../utils/tag-engine';
import { parseSearchQuery, escapeIlike } from '../../utils/search-query';
import { AppError } from '../../middleware/error.middleware';
import { hiddenFolderIds, outsideFolders } from '../../lib/hidden-sections';
import type { BulkUpdateBookmarksDto, CreateBookmarkDto, UpdateBookmarkDto, ListBookmarksDto, SearchBookmarksDto } from './bookmarks.schema';

// ─────────────────────────────────────────────────────────────────────────────
// Helper interni
// ─────────────────────────────────────────────────────────────────────────────

async function assertExists(id: string, userId: string) {
  const bm = await prisma.bookmark.findFirst({
    where: { id, userId, deletedAt: null },
  });
  if (!bm) throw new AppError(404, 'Bookmark non trovato');
  return bm;
}

/** La cartella di destinazione deve essere dell'utente: l'id arriva dal client. */
async function assertFolder(folderId: string | null | undefined, userId: string) {
  if (!folderId) return;
  const folder = await prisma.folder.findFirst({ where: { id: folderId, userId }, select: { id: true } });
  if (!folder) throw new AppError(404, 'Cartella non trovata');
}

async function upsertTags(
  tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0],
  bookmarkId: string,
  userId: string,
  tagNames: string[],
  source: 'MANUAL' | 'REGEX' | 'AI',
) {
  for (const name of tagNames) {
    const tag = await tx.tag.upsert({
      where: { name_userId: { name: name.toLowerCase(), userId } },
      create: { name: name.toLowerCase(), userId, source },
      update: {},
    });
    await tx.bookmarkTag.upsert({
      where: { bookmarkId_tagId: { bookmarkId, tagId: tag.id } },
      create: { bookmarkId, tagId: tag.id, source },
      update: {},
    });
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// CRUD
// ─────────────────────────────────────────────────────────────────────────────

export async function createBookmark(dto: CreateBookmarkDto, userId: string) {
  const { normalized, hash } = normalizeAndHash(dto.url);

  // De-duplicazione
  const existing = await prisma.bookmark.findUnique({
    where: { urlHash_userId: { urlHash: hash, userId } },
  });

  if (existing) {
    if (existing.deletedAt) {
      // Ripristina un bookmark eliminato con soft-delete
      return prisma.bookmark.update({
        where: { id: existing.id },
        data: { deletedAt: null, enrichStatus: 'PENDING' },
      });
    }
    throw new AppError(409, 'Bookmark già esistente');
  }

  // Tag ibridi: regex (gratuiti) + manuali
  const domainTags = getTagsByDomain(normalized);
  const allTagNames = mergeTags(dto.tags, domainTags);

  const bookmark = await prisma.$transaction(async (tx) => {
    const bm = await tx.bookmark.create({
      data: {
        url: normalized,
        urlHash: hash,
        title: dto.title,
        description: dto.description,
        folderId: dto.folderId,
        userId,
        enrichStatus: 'PENDING',
      },
    });

    // Tag manuali
    if (dto.tags.length > 0) {
      await upsertTags(tx, bm.id, userId, dto.tags, 'MANUAL');
    }
    // Tag da regex (escludiamo quelli già inseriti come manuali)
    const regexOnly = domainTags.filter((t) => !dto.tags.includes(t));
    if (regexOnly.length > 0) {
      await upsertTags(tx, bm.id, userId, regexOnly, 'REGEX');
    }

    return tx.bookmark.findFirstOrThrow({
      where: { id: bm.id },
      include: {
        folder: { select: { id: true, name: true } },
        tags: { include: { tag: { select: { id: true, name: true, source: true } } } },
      },
    });
  });

  // Dispatch job asincroni (bulk per efficienza)
  await enrichQueue.addBulk([
    { name: 'enrich', data: { bookmarkId: bookmark.id, url: normalized } },
  ]);
  await healthCheckQueue.addBulk([
    { name: 'health-check', data: { bookmarkId: bookmark.id, url: normalized } },
  ]);
  await tagQueue.addBulk([
    {
      name: 'tag',
      data: {
        bookmarkId: bookmark.id,
        userId,
        url: normalized,
        title: dto.title,
        description: dto.description,
      },
    },
  ]);

  return bookmark;
}

// Colonne restituite dalle liste di segnalibri (condivise tra lista e ricerca)
const LIST_SELECT = {
  id: true,
  url: true,
  title: true,
  description: true,
  favicon: true,
  imageUrl: true,
  httpStatus: true,
  enrichStatus: true,
  folderId: true,
  parentId: true,
  deletedAt: true,
  createdAt: true,
  isRead: true,
  folder: { select: { id: true, name: true } },
  tags: { include: { tag: { select: { id: true, name: true, source: true } } } },
} as const;

export async function listBookmarks(dto: ListBookmarksDto, userId: string, revealHidden = false) {
  const { page, limit, cursor, folderId, tagId, search, enrichStatus, isRead } = dto;
  // Sezioni nascoste: le loro cartelle (e sottocartelle) restano fuori finché non si sblocca col PIN
  const secret = await hiddenFolderIds(userId, revealHidden);

  const where = {
    userId,
    deletedAt: null,
    AND: [outsideFolders(secret)],
    ...(folderId && { folderId }),
    ...(enrichStatus && { enrichStatus }),
    ...(isRead !== undefined && { isRead }),
    ...(tagId && { tags: { some: { tagId } } }),
    ...(search && {
      OR: [
        { title: { contains: search, mode: 'insensitive' as const } },
        { url: { contains: search, mode: 'insensitive' as const } },
        { description: { contains: search, mode: 'insensitive' as const } },
        { tags: { some: { tag: { name: { contains: search, mode: 'insensitive' as const } } } } },
      ],
    }),
  };

  // Paginazione a cursore: niente skip che si ripete né pagine che si spostano
  // mentre arrivano nuovi segnalibri; total non è calcolato (-1) perché il
  // client che la usa (listAll) segue solo nextCursor.
  if (cursor !== undefined) {
    const data = await prisma.bookmark.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      ...(cursor !== 'start' ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: limit,
      select: LIST_SELECT,
    });
    const nextCursor = data.length === limit ? data[data.length - 1].id : null;
    return { data, meta: { page: 1, limit, total: -1, totalPages: -1, nextCursor } };
  }

  const skip = (page - 1) * limit;
  const [data, total] = await Promise.all([
    prisma.bookmark.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip,
      take: limit,
      select: LIST_SELECT,
    }),
    prisma.bookmark.count({ where }),
  ]);

  return { data, meta: { page, limit, total, totalPages: Math.ceil(total / limit), nextCursor: null } };
}

/**
 * Ricerca server-side: stessa sintassi del client ("parole #tag"), filtrata in
 * SQL con unaccent (così "perche" trova "perché"), poi idratata via Prisma.
 * L'ordinamento per rilevanza resta al client (scoreBookmark), che già lo fa.
 */
export async function searchBookmarks(userId: string, dto: SearchBookmarksDto, revealHidden = false) {
  const { terms, tags } = parseSearchQuery(dto.q);
  if (terms.length === 0 && tags.length === 0) return [];

  // $1 = userId, $2 = limit; poi una condizione per parola
  const params: unknown[] = [userId, dto.limit];
  const conditions: string[] = [];
  // Sezioni nascoste: fuori anche dalla ricerca
  const secret = await hiddenFolderIds(userId, revealHidden);
  if (secret.length > 0) {
    params.push(secret);
    conditions.push(`(b."folderId" IS NULL OR NOT (b."folderId" = ANY($${params.length}::text[])))`);
  }
  const tagExists = (p: number) => `EXISTS (
      SELECT 1 FROM "BookmarkTag" bt JOIN "Tag" tg ON tg.id = bt."tagId"
      WHERE bt."bookmarkId" = b.id AND unaccent(tg.name) ILIKE '%' || unaccent($${p}) || '%' ESCAPE '\\'
    )`;
  for (const term of terms) {
    params.push(escapeIlike(term));
    const p = params.length;
    conditions.push(`(
      unaccent(b.title) ILIKE '%' || unaccent($${p}) || '%' ESCAPE '\\'
      OR unaccent(b.url) ILIKE '%' || unaccent($${p}) || '%' ESCAPE '\\'
      OR unaccent(COALESCE(b.description, '')) ILIKE '%' || unaccent($${p}) || '%' ESCAPE '\\'
      OR ${tagExists(p)}
    )`);
  }
  for (const tag of tags) {
    params.push(escapeIlike(tag));
    conditions.push(tagExists(params.length));
  }

  const rows = await prisma.$queryRawUnsafe<{ id: string }[]>(
    `SELECT b.id FROM "Bookmark" b
     WHERE b."userId" = $1 AND b."deletedAt" IS NULL
       AND ${conditions.join('\n       AND ')}
     ORDER BY b."createdAt" DESC, b.id DESC
     LIMIT $2`,
    ...params,
  );
  if (rows.length === 0) return [];

  const ids = rows.map((r) => r.id);
  const found = await prisma.bookmark.findMany({ where: { id: { in: ids } }, select: LIST_SELECT });
  const byId = new Map(found.map((b) => [b.id, b]));
  return ids.map((id) => byId.get(id)).filter(Boolean);
}

export async function getBookmarkById(id: string, userId: string, revealHidden = false) {
  const secret = await hiddenFolderIds(userId, revealHidden);
  const bm = await prisma.bookmark.findFirst({
    where: { id, userId, deletedAt: null, ...outsideFolders(secret) },
    include: {
      folder: true,
      tags: { include: { tag: true } },
    },
  });
  if (!bm) throw new AppError(404, 'Bookmark non trovato');
  return bm;
}

export async function updateBookmark(id: string, dto: UpdateBookmarkDto, userId: string) {
  await assertExists(id, userId);
  await assertFolder(dto.folderId, userId);

  return prisma.$transaction(async (tx) => {
    const bm = await tx.bookmark.update({
      where: { id },
      data: {
        ...(dto.title !== undefined && { title: dto.title }),
        ...(dto.description !== undefined && { description: dto.description }),
        ...(dto.folderId !== undefined && { folderId: dto.folderId }),
        ...(dto.isRead !== undefined && { isRead: dto.isRead }),
      },
    });

    if (dto.tags !== undefined) {
      // Rimuove solo i tag MANUAL — preserva REGEX e AI
      await tx.bookmarkTag.deleteMany({ where: { bookmarkId: id, source: 'MANUAL' } });
      await upsertTags(tx, id, userId, dto.tags, 'MANUAL');
    }

    return tx.bookmark.findFirst({
      where: { id },
      include: {
        folder: { select: { id: true, name: true } },
        tags: { include: { tag: { select: { id: true, name: true, source: true } } } },
      },
    });
  });
}

/** Sposta o archivia più segnalibri in una volta; gli id di altri utenti vengono ignorati. */
export async function bulkUpdateBookmarks(dto: BulkUpdateBookmarksDto, userId: string) {
  await assertFolder(dto.folderId, userId);
  const { count } = await prisma.bookmark.updateMany({
    where: { id: { in: dto.ids }, userId, deletedAt: null },
    data: {
      ...(dto.folderId !== undefined && { folderId: dto.folderId }),
      ...(dto.isRead !== undefined && { isRead: dto.isRead }),
    },
  });
  return { count };
}

/** Soft delete: setta deletedAt, il record rimane nel DB.
 *  Elimina anche le fonti di monitoraggio nate da questo segnalibro e, a cascata,
 *  i loro Aggiornamenti (WatchItem/WatchItemTag/WatchCheck via onDelete: Cascade). */
export async function softDeleteBookmark(id: string, userId: string) {
  await assertExists(id, userId);
  return prisma.$transaction(async (tx) => {
    await tx.watchSource.deleteMany({ where: { bookmarkId: id, userId } });
    return tx.bookmark.update({ where: { id }, data: { deletedAt: new Date() } });
  });
}

/** Hard delete: rimozione definitiva (usato da admin o su richiesta esplicita).
 *  Rimuove anche le fonti del segnalibro e i relativi Aggiornamenti (cascata). */
export async function hardDeleteBookmark(id: string, userId: string) {
  await assertExists(id, userId);
  return prisma.$transaction(async (tx) => {
    await tx.watchSource.deleteMany({ where: { bookmarkId: id, userId } });
    return tx.bookmark.delete({ where: { id } });
  });
}

/** Lista i bookmark nel cestino (deletedAt != null). */
export async function listTrashedBookmarks(userId: string, revealHidden = false) {
  const secret = await hiddenFolderIds(userId, revealHidden);
  return prisma.bookmark.findMany({
    where: { userId, deletedAt: { not: null }, ...outsideFolders(secret) },
    include: {
      folder: { select: { id: true, name: true } },
      tags:   { include: { tag: { select: { id: true, name: true, source: true } } } },
    },
    orderBy: { deletedAt: 'desc' },
  });
}

/** Ripristina un bookmark dal cestino. */
export async function restoreBookmark(id: string, userId: string) {
  const bm = await prisma.bookmark.findFirst({ where: { id, userId } });
  if (!bm) throw new AppError(404, 'Bookmark non trovato');
  return prisma.bookmark.update({ where: { id }, data: { deletedAt: null } });
}

/** Svuota il cestino: elimina permanentemente tutti i bookmark cancellati. */
export async function emptyTrash(userId: string, revealHidden = false) {
  // Bloccato: si svuota solo quello che si vede, i cestinati delle sezioni nascoste restano
  const secret = await hiddenFolderIds(userId, revealHidden);
  return prisma.bookmark.deleteMany({ where: { userId, deletedAt: { not: null }, ...outsideFolders(secret) } });
}
