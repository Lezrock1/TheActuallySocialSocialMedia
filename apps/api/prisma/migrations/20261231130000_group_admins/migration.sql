-- AlterTable
ALTER TABLE "ConversationMember" ADD COLUMN "isAdmin" BOOLEAN NOT NULL DEFAULT false;

-- Existing groups keep a manager: their longest-standing member becomes the admin.
UPDATE "ConversationMember" SET "isAdmin" = true
WHERE "id" IN (
  SELECT DISTINCT ON (m."conversationId") m."id"
  FROM "ConversationMember" m
  JOIN "Conversation" c ON c."id" = m."conversationId"
  WHERE c."name" IS NOT NULL
    OR (SELECT COUNT(*) FROM "ConversationMember" x WHERE x."conversationId" = m."conversationId") > 2
  ORDER BY m."conversationId", m."joinedAt", m."id"
);
