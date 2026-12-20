-- Phase 6 — GUARDED recovery script for saas_twp6_5_financial_batches.
--
-- Refuses unless maintenance is confirmed for exactly this recovery:
--   SET tempworks.recovery_confirmed = 'saas_twp6_5_financial_batches';
-- and no financial batch exists and no financial record carries a batch:
-- committed batch identities and the traceability of bulk-created financial
-- records must never be removed by a recovery. Roll forward instead.
-- Financial records themselves are never deleted or changed. Run without
-- psql's -1 option.
BEGIN;
DO $$
BEGIN
  IF current_setting('tempworks.recovery_confirmed', true) IS DISTINCT FROM 'saas_twp6_5_financial_batches' THEN
    RAISE EXCEPTION 'P6_5_RECOVERY_REFUSED: maintenance not confirmed';
  END IF;
  IF (to_regclass('financial_batches') IS NOT NULL AND EXISTS (SELECT 1 FROM "financial_batches"))
     OR (EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'financial_records' AND column_name = 'batchId')
         AND EXISTS (SELECT 1 FROM "financial_records" WHERE "batchId" IS NOT NULL)) THEN
    RAISE EXCEPTION 'P6_5_RECOVERY_REFUSED: financial batches present; roll forward instead';
  END IF;
END $$;
ALTER TABLE "financial_records" DROP CONSTRAINT IF EXISTS "financial_records_batchId_fkey";
DROP INDEX IF EXISTS "financial_records_batchId_idx";
ALTER TABLE "financial_records" DROP COLUMN IF EXISTS "batchId";
DROP TABLE IF EXISTS "financial_batches";
COMMIT;
