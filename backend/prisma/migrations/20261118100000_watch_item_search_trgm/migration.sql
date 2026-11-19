-- Ricerca negli aggiornamenti veloce: indice a trigrammi sullo stesso testo che cerca
-- findMatches (src/modules/watch/search.ts). L'espressione deve restare IDENTICA a quella
-- della query, altrimenti Postgres non usa l'indice. Prisma non sa descrivere un indice su
-- espressione: se `prisma migrate dev` propone DROP INDEX "WatchItem_search_trgm_idx",
-- togliere quella riga dalla migrazione generata.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX IF NOT EXISTS "WatchItem_search_trgm_idx" ON "WatchItem"
  USING gin ((title || ' ' || coalesce("titleIt", '') || ' ' || url) gin_trgm_ops);
