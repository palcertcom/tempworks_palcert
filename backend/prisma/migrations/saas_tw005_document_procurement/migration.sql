-- Phase 4 — TW-005-SCHEMA (BD-20): document procurement persistence.
--
-- Authorized scope (product owner, 2026-12-05): a narrowly scoped,
-- SEPARATE table for tracking the procurement of required documents.
-- Additive only:
--   * DocumentStatus is NOT changed (procurement states are not document
--     states; a procurement state never verifies a document or satisfies a
--     requirement);
--   * no existing table, column, row or constraint is changed;
--   * no data is written (no backfill).
-- Columns:
--   tenantId        owning tenant (the owner's authoritative tenant) — tenant isolation
--   ownerType/Id    the applicant / candidate (APPLICANT) or employee (EMPLOYEE)
--   documentTypeId  the required document type being procured (FK, RESTRICT)
--   status          REQUESTED | APPLIED | IN_PROGRESS | RECEIVED | CANCELLED (BD-20)
--   note            optional free text entered with a change
--   createdById / updatedById / createdAt / updatedAt  attribution
-- Unique (ownerType, ownerId, documentTypeId): one tracking row per owner and
-- document type; the change history is the audit log.
--
-- Idempotent and safe on a migrate-built database (objects absent) and on a
-- `prisma db push` database (table, enum, unique index, index and FK already
-- created from schema.prisma under the same names). One transaction.

BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'DocumentProcurementStatus') THEN
    CREATE TYPE "DocumentProcurementStatus" AS ENUM ('REQUESTED', 'APPLIED', 'IN_PROGRESS', 'RECEIVED', 'CANCELLED');
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "document_procurements" (
  "id"             TEXT NOT NULL,
  "tenantId"       TEXT NOT NULL,
  "ownerType"      "EntityType" NOT NULL,
  "ownerId"        TEXT NOT NULL,
  "documentTypeId" TEXT NOT NULL,
  "status"         "DocumentProcurementStatus" NOT NULL,
  "note"           TEXT,
  "createdById"    TEXT NOT NULL,
  "updatedById"    TEXT,
  "createdAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"      TIMESTAMP(3) NOT NULL,
  CONSTRAINT "document_procurements_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "document_procurements_ownerType_ownerId_documentTypeId_key"
  ON "document_procurements"("ownerType", "ownerId", "documentTypeId");
CREATE INDEX IF NOT EXISTS "document_procurements_tenantId_idx" ON "document_procurements"("tenantId");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'document_procurements_documentTypeId_fkey'
                   AND conrelid = '"document_procurements"'::regclass) THEN
    ALTER TABLE "document_procurements" ADD CONSTRAINT "document_procurements_documentTypeId_fkey"
      FOREIGN KEY ("documentTypeId") REFERENCES "document_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  -- Only people own procurement rows (Prisma cannot express CHECK constraints).
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'document_procurements_owner_type_chk'
                   AND conrelid = '"document_procurements"'::regclass) THEN
    ALTER TABLE "document_procurements" ADD CONSTRAINT "document_procurements_owner_type_chk"
      CHECK ("ownerType" IN ('APPLICANT'::"EntityType", 'EMPLOYEE'::"EntityType"));
  END IF;
END $$;

-- Verification against the catalog; any mismatch rolls back.
DO $$
DECLARE n int;
BEGIN
  SELECT count(*) INTO n FROM information_schema.columns WHERE table_name = 'document_procurements'
    AND column_name IN ('id','tenantId','ownerType','ownerId','documentTypeId','status','note','createdById','updatedById','createdAt','updatedAt');
  IF n <> 11 THEN RAISE EXCEPTION 'document_procurements: expected 11 columns, found %', n; END IF;
  SELECT count(*) INTO n FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = 'DocumentProcurementStatus';
  IF n <> 5 THEN RAISE EXCEPTION 'DocumentProcurementStatus: expected 5 values, found %', n; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE tablename = 'document_procurements'
                   AND indexname = 'document_procurements_ownerType_ownerId_documentTypeId_key' AND indexdef LIKE 'CREATE UNIQUE INDEX%') THEN
    RAISE EXCEPTION 'document_procurements: unique owner/type index missing';
  END IF;
  SELECT count(*) INTO n FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = 'DocumentStatus';
  IF n <> 5 THEN RAISE EXCEPTION 'DocumentStatus changed (% values): procurement states must not be added to it', n; END IF;
END $$;

COMMIT;
