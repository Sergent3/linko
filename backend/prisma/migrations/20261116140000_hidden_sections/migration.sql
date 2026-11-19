-- Sezioni nascoste: categorie che spariscono ovunque finche non si sblocca col PIN.
ALTER TABLE "WatchCategory" ADD COLUMN "hidden" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "User" ADD COLUMN "hiddenPinHash" TEXT;
