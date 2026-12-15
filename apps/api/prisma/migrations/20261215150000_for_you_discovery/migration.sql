ALTER TABLE "User"
  ADD COLUMN "forYouDiscoveryPlatforms" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "forYouDailyMinutes" INTEGER NOT NULL DEFAULT 10,
  ADD CONSTRAINT "User_forYouDailyMinutes_check" CHECK ("forYouDailyMinutes" BETWEEN 1 AND 60);

CREATE TABLE "ForYouUsage" (
  "userId" TEXT NOT NULL,
  "dayStart" TIMESTAMP(3) NOT NULL,
  "usedMs" INTEGER NOT NULL DEFAULT 0,
  "sessionId" TEXT,
  "activeSince" TIMESTAMP(3),
  "activeUntil" TIMESTAMP(3),
  CONSTRAINT "ForYouUsage_pkey" PRIMARY KEY ("userId"),
  CONSTRAINT "ForYouUsage_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
