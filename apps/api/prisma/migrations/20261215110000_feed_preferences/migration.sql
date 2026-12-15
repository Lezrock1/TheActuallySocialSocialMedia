CREATE TYPE "FeedMode" AS ENUM ('classic', 'reading', 'entertainment');

ALTER TABLE "User"
  ADD COLUMN "feedMode" "FeedMode" NOT NULL DEFAULT 'classic',
  ADD COLUMN "filterFeedByMode" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "showShorts" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "suggestionsEnabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "suggestionRevision" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "suggestionFeedback" JSONB NOT NULL DEFAULT '[]';

ALTER TABLE "ExternalRepost" ADD COLUMN "isShort" BOOLEAN NOT NULL DEFAULT false;

UPDATE "ExternalRepost" AS repost
SET "isShort" = true
WHERE "platform" = 'youtube'
  AND ("url" LIKE 'https://www.youtube.com/shorts/%' OR "url" LIKE 'https://youtube.com/shorts/%'
    OR EXISTS (SELECT 1 FROM "ExternalPost" AS post
      WHERE post."platform" = 'youtube' AND post."externalId" = repost."externalId" AND post."isShort"));
