-- Older browser subscriptions receive a generic alert until they enroll.
ALTER TABLE "WebPushSubscription" ADD COLUMN "pushPublicKey" TEXT;
