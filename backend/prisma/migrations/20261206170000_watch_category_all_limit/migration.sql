-- Schede di una categoria nella rivista intera («Tutti»); NULL = quantità predefinita
ALTER TABLE "WatchCategory" ADD COLUMN IF NOT EXISTS "allLimit" INTEGER;
