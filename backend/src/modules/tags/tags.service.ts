import { prisma } from '../../lib/prisma';
import { AppError } from '../../middleware/error.middleware';
import { hiddenFolderIds, outsideFolders } from '../../lib/hidden-sections';

// Tag nati negli aggiornamenti (parola selezionata) e senza segnalibri: non sono tag dei segnalibri
const NOT_UPDATES_ONLY = {
  NOT: { bookmarks: { none: {} }, OR: [{ searchChip: true }, { watchItems: { some: {} } }] },
};

export async function listTags(userId: string, revealHidden = false) {
  // Sezioni nascoste: i loro segnalibri non contano (e i tag usati solo lì non compaiono)
  const secret = await hiddenFolderIds(userId, revealHidden);
  if (secret.length === 0) {
    return prisma.tag.findMany({
      where: { userId, ...NOT_UPDATES_ONLY },
      include: { _count: { select: { bookmarks: true } } },
      orderBy: { name: 'asc' },
    });
  }
  const inSecret = { bookmark: { folderId: { in: secret } } };
  const visible = { bookmark: outsideFolders(secret) };
  return prisma.tag.findMany({
    where: { userId, ...NOT_UPDATES_ONLY, OR: [{ bookmarks: { none: inSecret } }, { bookmarks: { some: visible } }] },
    include: { _count: { select: { bookmarks: { where: visible } } } },
    orderBy: { name: 'asc' },
  });
}

export async function deleteTag(id: string, userId: string) {
  const tag = await prisma.tag.findFirst({ where: { id, userId } });
  if (!tag) throw new AppError(404, 'Tag non trovato');
  // BookmarkTag viene eliminato in cascade grazie allo schema Prisma
  return prisma.tag.delete({ where: { id } });
}
