-- CreateIndex
CREATE INDEX "WatchItem_userId_firstSeenAt_idx" ON "WatchItem"("userId", "firstSeenAt" DESC);
