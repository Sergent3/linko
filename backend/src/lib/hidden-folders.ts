// Sezioni nascoste nei segnalibri: funzioni pure (niente database), usate da hidden-sections.ts
import type { Prisma } from '@prisma/client';

/** Id delle cartelle col nome di una sezione nascosta, più tutte le loro discendenti. */
export function foldersUnder(folders: { id: string; name: string; parentId: string | null }[], names: Set<string>): string[] {
  const children = new Map<string, string[]>();
  for (const f of folders) {
    if (!f.parentId) continue;
    const list = children.get(f.parentId);
    if (list) list.push(f.id); else children.set(f.parentId, [f.id]);
  }
  const out = new Set<string>();
  const stack = folders.filter((f) => names.has(f.name)).map((f) => f.id);
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (out.has(id)) continue;
    out.add(id);
    stack.push(...(children.get(id) ?? []));
  }
  return [...out];
}

/** Filtro Prisma: segnalibri fuori dalle cartelle date (quelli senza cartella restano). */
export function outsideFolders(ids: string[]): Prisma.BookmarkWhereInput {
  return ids.length === 0 ? {} : { OR: [{ folderId: null }, { folderId: { notIn: ids } }] };
}
