-- Immagine di copertina dell'elemento (og:image), cercata solo per quelli mostrati nella rivista.
-- imageCheckedAt: quando è stata cercata, anche senza trovarla (non si riprova a ogni apertura).
ALTER TABLE "WatchItem"
  ADD COLUMN "image" TEXT,
  ADD COLUMN "imageCheckedAt" TIMESTAMP(3);
