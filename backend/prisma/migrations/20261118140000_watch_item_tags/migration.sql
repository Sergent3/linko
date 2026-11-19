-- Tag messi a mano sugli aggiornamenti e chip di ricerca
ALTER TABLE "Tag" ADD COLUMN "searchChip" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "WatchItemTag" (
    "itemId" TEXT NOT NULL,
    "tagId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WatchItemTag_pkey" PRIMARY KEY ("itemId","tagId")
);

CREATE INDEX "WatchItemTag_tagId_idx" ON "WatchItemTag"("tagId");

ALTER TABLE "WatchItemTag" ADD CONSTRAINT "WatchItemTag_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "WatchItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "WatchItemTag" ADD CONSTRAINT "WatchItemTag_tagId_fkey" FOREIGN KEY ("tagId") REFERENCES "Tag"("id") ON DELETE CASCADE ON UPDATE CASCADE;
