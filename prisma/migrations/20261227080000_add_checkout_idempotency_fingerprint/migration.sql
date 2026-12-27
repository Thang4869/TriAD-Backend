-- Existing orders cannot prove the original checkout request; legacy keys fail closed.
ALTER TABLE "orders" ADD COLUMN "idempotencyFingerprint" CHAR(64);
