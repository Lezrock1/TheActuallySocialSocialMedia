ALTER TABLE "Story" ADD COLUMN "clientRequestId" TEXT;
ALTER TABLE "Snap" ADD COLUMN "clientRequestId" TEXT;

CREATE UNIQUE INDEX "Story_authorId_clientRequestId_key" ON "Story"("authorId", "clientRequestId");
CREATE UNIQUE INDEX "Snap_senderId_clientRequestId_key" ON "Snap"("senderId", "clientRequestId");

CREATE TABLE "QualityMetricBucket" (
    "day" DATE NOT NULL,
    "release" TEXT NOT NULL,
    "route" TEXT NOT NULL,
    "metric" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "bucket" INTEGER NOT NULL,
    "count" INTEGER NOT NULL,
    "total" DOUBLE PRECISION NOT NULL,
    CONSTRAINT "QualityMetricBucket_pkey" PRIMARY KEY ("day", "release", "route", "metric", "outcome", "bucket")
);
