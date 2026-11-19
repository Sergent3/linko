import { z } from 'zod';

export const createBookmarkSchema = z.object({
  url: z.string().url('URL non valido'),
  title: z.string().min(1).max(500),
  description: z.string().max(2_000).optional(),
  folderId: z.string().cuid().optional(),
  tags: z.array(z.string().min(1).max(100)).default([]),
});

export const updateBookmarkSchema = z.object({
  title: z.string().min(1).max(500).optional(),
  description: z.string().max(2_000).nullable().optional(),
  folderId: z.string().cuid().nullable().optional(),
  tags: z.array(z.string().min(1).max(100)).optional(),
  isRead: z.boolean().optional(),
});

export const bulkUpdateBookmarksSchema = z
  .object({
    ids: z.array(z.string().min(1).max(64)).min(1).max(1000),
    folderId: z.string().cuid().nullable().optional(),
    isRead: z.boolean().optional(),
  })
  .refine((d) => d.folderId !== undefined || d.isRead !== undefined, 'Nessuna modifica richiesta');

export const listBookmarksSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(2000).default(20),
  // Paginazione a cursore: 'start' = prima pagina, poi l'id dell'ultimo
  // elemento ricevuto (meta.nextCursor). Stabile mentre arrivano nuovi record.
  cursor: z.union([z.literal('start'), z.string().cuid()]).optional(),
  folderId: z.string().cuid().optional(),
  tagId: z.string().cuid().optional(),
  search: z.string().max(200).optional(),
  enrichStatus: z.enum(['PENDING', 'PROCESSING', 'DONE', 'FAILED']).optional(),
  isRead: z.coerce.boolean().optional(),
});

export const searchBookmarksSchema = z.object({
  q: z.string().trim().min(1).max(200),
  limit: z.coerce.number().int().min(1).max(500).default(300),
});

export type CreateBookmarkDto = z.infer<typeof createBookmarkSchema>;
export type UpdateBookmarkDto = z.infer<typeof updateBookmarkSchema>;
export type ListBookmarksDto = z.infer<typeof listBookmarksSchema>;
export type SearchBookmarksDto = z.infer<typeof searchBookmarksSchema>;
export type BulkUpdateBookmarksDto = z.infer<typeof bulkUpdateBookmarksSchema>;
