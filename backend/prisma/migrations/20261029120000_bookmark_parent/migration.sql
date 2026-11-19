-- Segnalibro salvato dagli aggiornamenti: riferimento al segnalibro del sito/fonte da cui viene
ALTER TABLE "Bookmark" ADD COLUMN "parentId" TEXT;

CREATE INDEX "Bookmark_parentId_idx" ON "Bookmark"("parentId");

ALTER TABLE "Bookmark" ADD CONSTRAINT "Bookmark_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "Bookmark"("id") ON DELETE SET NULL ON UPDATE CASCADE;
