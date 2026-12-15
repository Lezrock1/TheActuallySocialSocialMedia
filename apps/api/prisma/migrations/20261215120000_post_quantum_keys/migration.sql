ALTER TABLE "EncryptionKey" ADD COLUMN "format" TEXT NOT NULL DEFAULT 'rsa-oaep';
CREATE INDEX "EncryptionKey_userId_format_idx" ON "EncryptionKey"("userId", "format");
CREATE UNIQUE INDEX "EncryptionKey_post_quantum_key_unique"
  ON "EncryptionKey"("fingerprint") WHERE "format" = 'hpke-xwing-v1';
