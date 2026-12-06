ALTER TABLE "outbox_handler_log"
  ADD COLUMN "executionOwner" TEXT,
  ADD COLUMN "executionLeaseUntil" TIMESTAMP(3);

CREATE INDEX "outbox_handler_log_execution_lease_idx"
  ON "outbox_handler_log" ("status", "executionLeaseUntil");
