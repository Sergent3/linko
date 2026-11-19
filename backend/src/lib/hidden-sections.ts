// Sezioni nascoste (protette da PIN): valgono per gli aggiornamenti e per i segnalibri.
// Una sezione è una categoria, cioè il nome di una cartella dei segnalibri: nasconderla
// toglie dalla vista quella cartella, le sue sottocartelle e i loro segnalibri.
import jwt from 'jsonwebtoken';
import { prisma } from './prisma';
import { config } from '../config';
import { foldersUnder } from './hidden-folders';

export { foldersUnder, outsideFolders } from './hidden-folders';

/** Il token dell'header X-Hidden-Unlock sblocca le sezioni nascoste di questo utente? */
export function hiddenUnlocked(token: string | undefined, userId: string): boolean {
  if (!token) return false;
  try {
    const p = jwt.verify(token, config.JWT_SECRET) as jwt.JwtPayload;
    return p.sub === userId && p.scope === 'hidden';
  } catch {
    return false;
  }
}

/** Sblocco dalla richiesta (header X-Hidden-Unlock). */
export const revealFrom = (req: { user: { id: string }; header: (n: string) => string | undefined }) =>
  hiddenUnlocked(req.header('X-Hidden-Unlock'), req.user.id);

/** Nomi delle categorie marcate come sezione nascosta. */
export async function hiddenSectionNames(userId: string): Promise<Set<string>> {
  const rows = await prisma.watchCategory.findMany({ where: { userId, hidden: true }, select: { name: true } });
  return new Set(rows.map((r) => r.name));
}

/** Cartelle da tenere fuori vista (vuoto se sbloccato o se non ci sono sezioni nascoste). */
export async function hiddenFolderIds(userId: string, revealHidden: boolean): Promise<string[]> {
  if (revealHidden) return [];
  const names = await hiddenSectionNames(userId);
  if (names.size === 0) return [];
  const folders = await prisma.folder.findMany({ where: { userId }, select: { id: true, name: true, parentId: true } });
  return foldersUnder(folders, names);
}
