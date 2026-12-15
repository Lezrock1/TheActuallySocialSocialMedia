ALTER TABLE "ExternalFollow"
  ADD COLUMN "newsMinutes" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[],
  ADD COLUMN "newsTimeZone" TEXT NOT NULL DEFAULT 'UTC',
  ADD COLUMN "newsOnly" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "newsEnabledAt" TIMESTAMP(3),
  ADD COLUMN "newsSyncedAt" TIMESTAMP(3),
  ADD COLUMN "newsNextAt" TIMESTAMP(3);

CREATE INDEX "ExternalFollow_newsNextAt_idx" ON "ExternalFollow"("newsNextAt");

CREATE TABLE "NewsEdition" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "scheduledAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "nextPushAt" TIMESTAMP(3),
  CONSTRAINT "NewsEdition_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "NewsEdition_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "NewsEdition_userId_scheduledAt_key" ON "NewsEdition"("userId", "scheduledAt");
CREATE INDEX "NewsEdition_nextPushAt_idx" ON "NewsEdition"("nextPushAt");

CREATE TABLE "NewsEditionItem" (
  "id" TEXT NOT NULL,
  "editionId" TEXT NOT NULL,
  "externalPostId" TEXT,
  "source" TEXT NOT NULL,
  "url" TEXT NOT NULL,
  "excerpt" TEXT,
  "publishedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "NewsEditionItem_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "NewsEditionItem_editionId_fkey" FOREIGN KEY ("editionId") REFERENCES "NewsEdition"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "NewsEditionItem_externalPostId_fkey" FOREIGN KEY ("externalPostId") REFERENCES "ExternalPost"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "NewsEditionItem_externalPostId_key" ON "NewsEditionItem"("externalPostId");
CREATE INDEX "NewsEditionItem_editionId_publishedAt_idx" ON "NewsEditionItem"("editionId", "publishedAt");
