-- Phase 4 — TW-006-SCHEMA (BD-21): structured link from an employment
-- contract to its independent termination document.
--
-- Authorized scope (product owner, 2026-12-05): one optional relation,
-- its foreign key and supporting index. Additive only:
--   * no existing column, row or constraint is changed or removed;
--   * the original contract link "documentId" is untouched;
--   * historical contracts keep terminationDocumentId = NULL. Nothing is
--     linked automatically (no filename, note, timestamp or audit
--     matching). See scripts/saas/tw006/termination-link-report.sql for the
--     read-only list prepared for a later, reviewed remediation.
--
-- Idempotent and safe on both bases the repository produces:
--   * a migrate-built database (column absent), and
--   * a `prisma db push` database (column, unique index and FK already
--     created from schema.prisma under the same names).
-- One transaction: any failure rolls everything back.

BEGIN;

-- 1. Column (nullable, no default: existing rows stay NULL).
ALTER TABLE "employment_contracts" ADD COLUMN IF NOT EXISTS "terminationDocumentId" TEXT;

-- 2. One termination document belongs to at most one contract.
--    (PostgreSQL unique indexes treat NULLs as distinct, so every
--    historical NULL row is allowed.) Name = Prisma's @unique name.
CREATE UNIQUE INDEX IF NOT EXISTS "employment_contracts_terminationDocumentId_key"
  ON "employment_contracts"("terminationDocumentId");

-- 3. Foreign key to documents. Documents are soft-deleted in this
--    application; a hard delete of the document row (recycle-bin purge of an
--    already soft-deleted document) clears the link instead of failing or
--    deleting the contract. Name = Prisma's relation FK name.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conname = 'employment_contracts_terminationDocumentId_fkey'
                   AND conrelid = '"employment_contracts"'::regclass) THEN
    ALTER TABLE "employment_contracts"
      ADD CONSTRAINT "employment_contracts_terminationDocumentId_fkey"
      FOREIGN KEY ("terminationDocumentId") REFERENCES "documents"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- 4. The termination document is never the contract's own document.
--    (Prisma cannot express CHECK constraints; documented in schema.prisma.)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conname = 'employment_contracts_termination_not_contract_doc_chk'
                   AND conrelid = '"employment_contracts"'::regclass) THEN
    ALTER TABLE "employment_contracts"
      ADD CONSTRAINT "employment_contracts_termination_not_contract_doc_chk"
      CHECK ("terminationDocumentId" IS NULL OR "documentId" IS NULL OR "terminationDocumentId" <> "documentId");
  END IF;
END $$;

-- 5. Verification against the catalog; any mismatch rolls back.
DO $$
DECLARE def TEXT;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_name = 'employment_contracts' AND column_name = 'terminationDocumentId'
                   AND is_nullable = 'YES' AND data_type = 'text') THEN
    RAISE EXCEPTION 'TW-006 migration verification failed: column terminationDocumentId missing or not nullable text';
  END IF;
  SELECT indexdef INTO def FROM pg_indexes
   WHERE tablename = 'employment_contracts' AND indexname = 'employment_contracts_terminationDocumentId_key';
  IF def IS NULL OR def NOT LIKE 'CREATE UNIQUE INDEX%' OR regexp_replace(def, '^.* USING btree ', '') <> '("terminationDocumentId")' THEN
    RAISE EXCEPTION 'TW-006 migration verification failed: unexpected definition for employment_contracts_terminationDocumentId_key: %', def;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c
                 WHERE c.conname = 'employment_contracts_terminationDocumentId_fkey' AND c.contype = 'f'
                   AND c.confrelid = '"documents"'::regclass AND c.confdeltype = 'n') THEN
    RAISE EXCEPTION 'TW-006 migration verification failed: foreign key missing or not ON DELETE SET NULL';
  END IF;
END $$;

COMMIT;
