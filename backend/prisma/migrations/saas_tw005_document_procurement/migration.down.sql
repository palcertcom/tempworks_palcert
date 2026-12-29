-- Recovery for saas_tw005_document_procurement (LOCAL / ISOLATED databases).
--
-- WARNING. Dropping the table destroys procurement tracking rows. Before
-- running this anywhere that holds real data:
--   1. put the application into maintenance mode (no writes);
--   2. roll the application back to a build without the procurement module;
--   3. export the table (COPY "document_procurements" TO ... / pg_dump -t);
--   4. never use `prisma migrate resolve` / `-1` shortcuts — run this file
--      explicitly and then mark the migration rolled back.
-- The audit log keeps the change history either way.

BEGIN;
DROP TABLE IF EXISTS "document_procurements";
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_type WHERE typname = 'DocumentProcurementStatus') THEN
    DROP TYPE "DocumentProcurementStatus";
  END IF;
END $$;
COMMIT;
