-- Fonti "da non perdere": i loro non letti in cima alla Rivista
ALTER TABLE "WatchSource" ADD COLUMN IF NOT EXISTS "mustRead" BOOLEAN NOT NULL DEFAULT false;
