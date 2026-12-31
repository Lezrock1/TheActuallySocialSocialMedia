-- AlterTable
ALTER TABLE "EncryptionKey" ADD COLUMN "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- Existing keys have only their registration time to go by.
UPDATE "EncryptionKey" SET "lastSeenAt" = "createdAt";
