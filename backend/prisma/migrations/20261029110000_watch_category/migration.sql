-- Preferenze per categoria delle fonti: esclusione dalla vista "Tutti"
CREATE TABLE "WatchCategory" (
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "hiddenFromAll" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WatchCategory_pkey" PRIMARY KEY ("userId","name")
);

ALTER TABLE "WatchCategory" ADD CONSTRAINT "WatchCategory_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
