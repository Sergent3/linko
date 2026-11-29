-- Scheda dei paper (autori, abstract, PDF) e ricerca anche su abstract e autori.
-- L'espressione dell'indice deve restare identica a findMatches in search.ts.
ALTER TABLE "WatchItem" ADD COLUMN IF NOT EXISTS "paper" JSONB;

DROP INDEX IF EXISTS "WatchItem_search_trgm_idx";
CREATE INDEX "WatchItem_search_trgm_idx" ON "WatchItem"
  USING gin ((title || ' ' || coalesce("titleIt", '') || ' ' || url || ' ' || coalesce(paper->>'abstract', '') || ' ' || coalesce(paper->>'authorsLine', '')) gin_trgm_ops);
