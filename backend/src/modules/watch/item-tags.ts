// Tag sugli aggiornamenti: si mettono selezionando una parola e diventano anche chip di ricerca.
// Sono gli stessi tag dei segnalibri (nomi minuscoli, unici per utente).
import { prisma } from '../../lib/prisma';
import { AppError } from '../../middleware/error.middleware';

export const TAG_SELECT = { tags: { select: { tag: { select: { id: true, name: true } } }, orderBy: { createdAt: 'asc' } } } as const;

/** Nome del tag da una selezione: spazi compattati, punteggiatura ai bordi tolta, minuscolo. */
export function tagName(raw: string): string {
  return raw
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[\s"'«»“”‘’.,;:!?()[\]{}#…–—-]+|[\s"'«»“”‘’.,;:!?()[\]{}…–—-]+$/gu, '')
    .toLowerCase()
    .slice(0, 60);
}

async function ownItem(itemId: string, userId: string) {
  const item = await prisma.watchItem.findFirst({ where: { id: itemId, userId }, select: { id: true } });
  if (!item) throw new AppError(404, 'Aggiornamento non trovato');
}

/** Mette il tag sull'articolo e lo rende chip di ricerca. */
export async function addItemTag(itemId: string, word: string, userId: string) {
  const name = tagName(word);
  if (name.length < 2) throw new AppError(400, 'Seleziona almeno due lettere');
  await ownItem(itemId, userId);
  const tag = await prisma.tag.upsert({
    where: { name_userId: { name, userId } },
    create: { name, userId, source: 'MANUAL', searchChip: true },
    update: { searchChip: true },
    select: { id: true, name: true },
  });
  await prisma.watchItemTag.upsert({
    where: { itemId_tagId: { itemId, tagId: tag.id } },
    create: { itemId, tagId: tag.id },
    update: {},
  });
  return tag;
}

export async function removeItemTag(itemId: string, tagId: string, userId: string) {
  await ownItem(itemId, userId);
  await prisma.watchItemTag.deleteMany({ where: { itemId, tagId, tag: { userId } } });
}

/**
 * Chip di ricerca, con quanti articoli hanno il tag messo a mano. hiddenSources: fonti delle
 * sezioni nascoste ancora bloccate; i loro articoli non contano e un tag usato solo lì non compare.
 */
export async function listSearchChips(userId: string, hiddenSources: string[] = []) {
  const visible = hiddenSources.length ? { item: { sourceId: { notIn: hiddenSources } } } : {};
  const tags = await prisma.tag.findMany({
    where: { userId, searchChip: true },
    select: {
      id: true,
      name: true,
      _count: { select: { watchItems: true } },
      watchItems: { where: visible, select: { itemId: true } },
    },
    orderBy: { name: 'asc' },
  });
  return tags
    .filter((t) => t._count.watchItems === 0 || t.watchItems.length > 0)
    .map((t) => ({ id: t.id, name: t.name, tagged: t.watchItems.length }));
}

/** Toglie la chip; i tag già messi sugli articoli restano. */
export async function removeSearchChip(tagId: string, userId: string) {
  const { count } = await prisma.tag.updateMany({ where: { id: tagId, userId }, data: { searchChip: false } });
  if (count === 0) throw new AppError(404, 'Tag non trovato');
}

/** Per la ricerca da chip: il nome da cercare e gli articoli col tag messo a mano. */
export async function chipSearch(tagId: string, userId: string): Promise<{ name: string; tagged: string[] }> {
  const tag = await prisma.tag.findFirst({
    where: { id: tagId, userId },
    select: { name: true, watchItems: { select: { itemId: true } } },
  });
  if (!tag) throw new AppError(404, 'Tag non trovato');
  return { name: tag.name, tagged: tag.watchItems.map((w) => w.itemId) };
}

/** Elementi in forma piatta per il browser: tags = [{ id, name }]. */
export function flatTags<T extends { tags?: { tag: { id: string; name: string } }[] }>(item: T) {
  const { tags, ...rest } = item;
  return { ...rest, tags: (tags ?? []).map((t) => t.tag) };
}
