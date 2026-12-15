BEGIN;

ALTER TABLE "User" ADD COLUMN "joinedByInvitation" BOOLEAN NOT NULL DEFAULT false;

-- Invite-only registration did not record the invitee ID. Backfill the accounts
-- created after that mode was installed, excluding accounts from earlier releases.
UPDATE "User"
SET "joinedByInvitation" = true
WHERE "createdAt" >= (
    SELECT MIN("finished_at") AT TIME ZONE 'UTC'
    FROM "_prisma_migrations"
    WHERE "migration_name" = '20261003155134_invite_only_registration'
      AND "rolled_back_at" IS NULL
);

COMMIT;
