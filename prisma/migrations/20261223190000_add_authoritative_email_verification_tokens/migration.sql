ALTER TABLE "users"
  ADD COLUMN "emailVerificationTokenHash" VARCHAR(64),
  ADD COLUMN "emailVerificationTokenExpiresAt" TIMESTAMP(3);

-- Index token digests for efficient current-token lookup.
CREATE INDEX "users_emailVerificationTokenHash_idx"
  ON "users"("emailVerificationTokenHash");
