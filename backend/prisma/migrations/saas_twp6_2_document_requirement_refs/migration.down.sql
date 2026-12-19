-- Phase 6 — GUARDED recovery script for saas_twp6_2_document_requirement_refs.
--
-- Refuses unless maintenance is confirmed for exactly this recovery:
--   SET tempworks.recovery_confirmed = 'saas_twp6_2_document_requirement_refs';
-- and no requirement reference exists. Dropping references would lose the
-- stable identity of configured requirements (a later rename of a document
-- type would then break them) and the reconciliation provenance (which
-- legacy name was resolved, ambiguous or unknown). Roll forward instead.
-- The historical name lists (job_types.requiredDocuments,
-- job_ads.requiredDocuments, stage_templates.requirementsDocuments) are never
-- touched. Run without psql's -1 option.
BEGIN;
DO $$
BEGIN
  IF current_setting('tempworks.recovery_confirmed', true) IS DISTINCT FROM 'saas_twp6_2_document_requirement_refs' THEN
    RAISE EXCEPTION 'P6_2_RECOVERY_REFUSED: maintenance not confirmed';
  END IF;
  IF to_regclass('document_requirement_refs') IS NOT NULL AND EXISTS (SELECT 1 FROM "document_requirement_refs") THEN
    RAISE EXCEPTION 'P6_2_RECOVERY_REFUSED: document requirement references present; roll forward instead';
  END IF;
END $$;
DROP TABLE IF EXISTS "document_requirement_refs";
COMMIT;
