-- Phase 6 Package E — TW-026 bulk financial transactions (P6-SCHEMA: "bulk
-- financial batch identity", "financial batch traceability", "idempotency
-- for the new features"; BD-39, BD-40, BD-42).
--
-- The existing finance model is kept as it is: every record of a batch is an
-- ordinary financial_records row (same columns, same balance semantics, same
-- per-record audit). Two additive objects only:
--
-- financial_batches — one COMMITTED bulk transaction. It is written in the
-- same database transaction as its records and audit entries, so a row
-- exists only when the whole batch committed. It is also the durable
-- idempotency state: UNIQUE (actorId, idempotencyKey) makes a retried or
-- concurrent identical submission resolve to the one committed batch, and
-- requestHash (SHA-256 of the canonical request: actor, tenant, sorted
-- employee ids, type, date, amount, currency, description) lets the server
-- refuse a reused key with a different request. A batch that rolls back
-- leaves no row, so its key stays usable. Columns:
--   tenantId          the authoritative target tenant (RESTRICT);
--   actorId           the committing user (RESTRICT);
--   transactionType / transactionDate / currency / amountPerEmployee
--                     the material financial facts (existing semantics);
--   employeeCount / totalAmount   exact NUMERIC; total = amount × count;
--   description       the optional text applied to every record.
-- Never updated or deleted.
--
-- financial_records."batchId" — NULL for an individually created record;
-- the batch of a bulk-created record (RESTRICT). Never changed.
--
-- Additive only; idempotent; one transaction; verifies its objects. Never
-- run at start-up. No data is written; existing financial records keep
-- batchId NULL.
BEGIN;

CREATE TABLE IF NOT EXISTS "financial_batches" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "transactionType" TEXT NOT NULL,
    "transactionDate" TIMESTAMP(3) NOT NULL,
    "currency" TEXT NOT NULL,
    "amountPerEmployee" DECIMAL(10,2) NOT NULL,
    "employeeCount" INTEGER NOT NULL,
    "totalAmount" DECIMAL(14,2) NOT NULL,
    "description" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "financial_batches_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "financial_batches_idempotency_key" ON "financial_batches"("actorId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "financial_batches_tenantId_createdAt_idx" ON "financial_batches"("tenantId", "createdAt");

ALTER TABLE "financial_records" ADD COLUMN IF NOT EXISTS "batchId" TEXT;
CREATE INDEX IF NOT EXISTS "financial_records_batchId_idx" ON "financial_records"("batchId");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'financial_batches_chk') THEN
    ALTER TABLE "financial_batches" ADD CONSTRAINT "financial_batches_chk" CHECK (
      length("idempotencyKey") BETWEEN 8 AND 100
      AND "requestHash" ~ '^[0-9a-f]{64}$'
      AND length("transactionType") BETWEEN 1 AND 200
      AND "currency" ~ '^[A-Z]{3}$'
      AND "amountPerEmployee" > 0
      AND "employeeCount" >= 1
      AND "totalAmount" = "amountPerEmployee" * "employeeCount"
      AND ("description" IS NULL OR length("description") <= 500));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'financial_batches_tenantId_fkey') THEN
    ALTER TABLE "financial_batches" ADD CONSTRAINT "financial_batches_tenantId_fkey"
      FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'financial_batches_actorId_fkey') THEN
    ALTER TABLE "financial_batches" ADD CONSTRAINT "financial_batches_actorId_fkey"
      FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'financial_records_batchId_fkey') THEN
    ALTER TABLE "financial_records" ADD CONSTRAINT "financial_records_batchId_fkey"
      FOREIGN KEY ("batchId") REFERENCES "financial_batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
DECLARE n int;
BEGIN
  SELECT count(*) INTO n FROM pg_constraint WHERE contype = 'f' AND confdeltype = 'r' AND conname IN (
    'financial_batches_tenantId_fkey', 'financial_batches_actorId_fkey', 'financial_records_batchId_fkey');
  IF n <> 3 THEN RAISE EXCEPTION 'P6-5: expected 3 ON DELETE RESTRICT foreign keys, found %', n; END IF;
  SELECT count(*) INTO n FROM pg_constraint WHERE contype = 'c' AND conname = 'financial_batches_chk';
  IF n <> 1 THEN RAISE EXCEPTION 'P6-5: expected 1 check constraint, found %', n; END IF;
  SELECT count(*) INTO n FROM pg_indexes WHERE schemaname = current_schema() AND indexname IN (
    'financial_batches_idempotency_key', 'financial_batches_tenantId_createdAt_idx', 'financial_records_batchId_idx');
  IF n <> 3 THEN RAISE EXCEPTION 'P6-5: expected 3 indexes, found %', n; END IF;
  SELECT count(*) INTO n FROM information_schema.columns
   WHERE table_schema = current_schema() AND table_name = 'financial_records' AND column_name = 'batchId' AND data_type = 'text' AND is_nullable = 'YES';
  IF n <> 1 THEN RAISE EXCEPTION 'P6-5: financial_records.batchId missing or not a nullable text column'; END IF;
END $$;

COMMIT;
