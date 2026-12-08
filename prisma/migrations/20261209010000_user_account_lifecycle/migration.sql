ALTER TABLE "users"
  ADD COLUMN "isSuspended" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "deletedAt" TIMESTAMP(3),
  ADD COLUMN "tokenVersion" INTEGER NOT NULL DEFAULT 0;

CREATE INDEX "users_isSuspended_deletedAt_createdAt_idx"
  ON "users"("isSuspended", "deletedAt", "createdAt");
