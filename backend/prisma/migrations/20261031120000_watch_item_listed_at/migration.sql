-- Data con cui un elemento sta nella lista: pubblicazione, se nota e non nel futuro, altrimenti scoperta.
-- La calcola il database (trigger), così vale per ogni scrittura del worker.
ALTER TABLE "WatchItem" ADD COLUMN "listedAt" TIMESTAMP(3);

UPDATE "WatchItem" SET "listedAt" = LEAST(COALESCE("publishedAt", "firstSeenAt"), "firstSeenAt");

ALTER TABLE "WatchItem"
  ALTER COLUMN "listedAt" SET NOT NULL,
  ALTER COLUMN "listedAt" SET DEFAULT CURRENT_TIMESTAMP;

CREATE FUNCTION watch_item_listed_at() RETURNS trigger AS $$
BEGIN
  NEW."listedAt" := LEAST(COALESCE(NEW."publishedAt", NEW."firstSeenAt"), NEW."firstSeenAt");
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER watch_item_listed_at
  BEFORE INSERT OR UPDATE OF "publishedAt", "firstSeenAt" ON "WatchItem"
  FOR EACH ROW EXECUTE FUNCTION watch_item_listed_at();

-- CreateIndex
CREATE INDEX "WatchItem_userId_listedAt_idx" ON "WatchItem"("userId", "listedAt" DESC);
