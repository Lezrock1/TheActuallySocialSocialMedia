ALTER TABLE "User"
    ADD COLUMN "isModerator" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "communityRulesVersion" TEXT,
    ADD COLUMN "communityRulesAcceptedAt" TIMESTAMP(3);
ALTER TABLE "Report"
    ADD COLUMN "subjectId" TEXT,
    ADD COLUMN "reviewerId" TEXT,
    ADD COLUMN "decision" TEXT,
    ADD COLUMN "decisionReason" TEXT,
    ADD COLUMN "reviewedAt" TIMESTAMP(3);

UPDATE "Report" AS report SET "subjectId" = subject.id
FROM "User" AS subject
WHERE report."targetType" = 'user' AND report."targetId" = subject.id;

UPDATE "Report" AS report SET "subjectId" = post."authorId"
FROM "Post" AS post
WHERE report."targetType" = 'post' AND report."targetId" = post.id;

ALTER TABLE "Report"
    ADD CONSTRAINT "Report_subjectId_fkey" FOREIGN KEY ("subjectId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    ADD CONSTRAINT "Report_reviewerId_fkey" FOREIGN KEY ("reviewerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "Report_reviewedAt_createdAt_idx" ON "Report"("reviewedAt", "createdAt");
CREATE INDEX "Report_reporterId_createdAt_idx" ON "Report"("reporterId", "createdAt");
CREATE INDEX "Report_subjectId_reviewedAt_idx" ON "Report"("subjectId", "reviewedAt");
