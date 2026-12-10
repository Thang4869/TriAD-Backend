ALTER TABLE "support_tickets"
  ADD COLUMN "resolvedAt" TIMESTAMP(3),
  ADD COLUMN "archivedAt" TIMESTAMP(3);

DROP INDEX IF EXISTS "support_tickets_status_createdAt_idx";

CREATE INDEX "support_tickets_status_archivedAt_createdAt_idx"
  ON "support_tickets"("status", "archivedAt", "createdAt");

CREATE INDEX "support_tickets_resolvedAt_archivedAt_idx"
  ON "support_tickets"("resolvedAt", "archivedAt");

-- Preserve a meaningful resolution age for tickets created before archive tracking.
UPDATE "support_tickets"
SET "resolvedAt" = "updatedAt"
WHERE "status" IN ('RESOLVED', 'CLOSED', 'REJECTED')
  AND "resolvedAt" IS NULL;
