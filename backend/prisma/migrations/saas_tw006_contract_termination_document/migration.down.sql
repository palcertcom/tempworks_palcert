-- Recovery for saas_tw006_contract_termination_document (local / separately
-- authorized operations only). Removes the constraints and the column.
--
-- WARNING: dropping the column discards every contract -> termination
-- document link recorded since the migration. The termination documents
-- themselves (rows and files) are NOT touched and stay reachable from the
-- employee's documents. Export the links first:
--   SELECT "id", "terminationDocumentId" FROM "employment_contracts"
--    WHERE "terminationDocumentId" IS NOT NULL;
-- Do not run while the Phase 4 application is serving requests: it selects
-- the column and would fail. Roll the application back first.
BEGIN;
ALTER TABLE "employment_contracts" DROP CONSTRAINT IF EXISTS "employment_contracts_termination_not_contract_doc_chk";
ALTER TABLE "employment_contracts" DROP CONSTRAINT IF EXISTS "employment_contracts_terminationDocumentId_fkey";
DROP INDEX IF EXISTS "employment_contracts_terminationDocumentId_key";
ALTER TABLE "employment_contracts" DROP COLUMN IF EXISTS "terminationDocumentId";
COMMIT;
