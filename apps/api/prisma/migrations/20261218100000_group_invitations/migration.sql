-- AlterTable
ALTER TABLE "Invitation" ADD COLUMN "conversationId" TEXT;

-- CreateIndex
CREATE INDEX "Invitation_conversationId_idx" ON "Invitation"("conversationId");

-- AddForeignKey
ALTER TABLE "Invitation" ADD CONSTRAINT "Invitation_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
