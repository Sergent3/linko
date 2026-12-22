ALTER TABLE "WatchSource" ADD COLUMN IF NOT EXISTS "unreadCount" integer NOT NULL DEFAULT 0;

UPDATE "WatchSource" s
   SET "unreadCount" = COALESCE(c.n, 0)
  FROM (
    SELECT "sourceId", count(*)::int AS n
      FROM "WatchItem"
     WHERE NOT "isRead" AND NOT "isHidden"
     GROUP BY "sourceId"
  ) c
 WHERE s.id = c."sourceId";

UPDATE "WatchSource" s
   SET "unreadCount" = 0
 WHERE NOT EXISTS (
   SELECT 1 FROM "WatchItem" i
    WHERE i."sourceId" = s.id AND NOT i."isRead" AND NOT i."isHidden"
 );

CREATE OR REPLACE FUNCTION watch_item_unread_count() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT NEW."isRead" AND NOT NEW."isHidden" THEN
      UPDATE "WatchSource"
         SET "unreadCount" = "unreadCount" + 1
       WHERE id = NEW."sourceId";
    END IF;
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    IF NOT OLD."isRead" AND NOT OLD."isHidden" THEN
      UPDATE "WatchSource"
         SET "unreadCount" = GREATEST("unreadCount" - 1, 0)
       WHERE id = OLD."sourceId";
    END IF;
    RETURN OLD;
  ELSIF TG_OP = 'UPDATE' THEN
    IF (NOT OLD."isRead" AND NOT OLD."isHidden") IS DISTINCT FROM (NOT NEW."isRead" AND NOT NEW."isHidden")
       OR OLD."sourceId" IS DISTINCT FROM NEW."sourceId" THEN
      IF NOT OLD."isRead" AND NOT OLD."isHidden" THEN
        UPDATE "WatchSource"
           SET "unreadCount" = GREATEST("unreadCount" - 1, 0)
         WHERE id = OLD."sourceId";
      END IF;
      IF NOT NEW."isRead" AND NOT NEW."isHidden" THEN
        UPDATE "WatchSource"
           SET "unreadCount" = "unreadCount" + 1
         WHERE id = NEW."sourceId";
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS watch_item_unread_count ON "WatchItem";
CREATE TRIGGER watch_item_unread_count
AFTER INSERT OR DELETE OR UPDATE OF "isRead", "isHidden", "sourceId"
ON "WatchItem"
FOR EACH ROW
EXECUTE FUNCTION watch_item_unread_count();

CREATE INDEX CONCURRENTLY IF NOT EXISTS "WatchItem_unread_listed_idx"
  ON "WatchItem" ("userId", "listedAt" DESC, "id" DESC)
  WHERE NOT "isRead" AND NOT "isHidden";
