-- Phase 6 Package B — stable required-document references
-- (P6-DOCUMENT-TYPE-SCHEMA; completes P4-DOCUMENT-TYPE-ID).
--
-- Authorized scope: "allow a data-model change to support documentTypeId as
-- a permanent reference in the mandatory-document settings, preserving the
-- historical values and reporting conflicts and unknown names. Migration and
-- testing on local synthetic data only."
--
-- Workflow stages already reference document types by id
-- (workflow_stage_required_docs). Three sources still store NAMES:
--   job_types.requiredDocuments        (text[])
--   job_ads.requiredDocuments          (JSON text)
--   stage_templates.requirementsDocuments (text[], legacy pipeline)
-- They are NOT altered: their historical values stay as they are, readable
-- for reconciliation and for the screens that show names.
--
-- document_requirement_refs (new) — one row per configured requirement of
-- one of those sources:
--   * sourceKind + exactly one of jobTypeId / jobAdId / stageTemplateId
--     (foreign keys, CASCADE with the source row); sourceId repeats it so the
--     uniqueness keys are plain;
--   * documentTypeId (foreign key, RESTRICT: a referenced document type
--     cannot be hard-deleted; soft deletion is detected when resolving);
--   * resolution: RESOLVED (by id), or — for reconciled legacy entries that
--     could not be resolved — UNRESOLVED (no type), AMBIGUOUS (several types
--     match case-insensitively), TYPE_DELETED (only a deleted type matches;
--     the id is kept), MALFORMED (a job ad value that is not a JSON list of
--     strings). An unresolved row has no documentTypeId but an
--     unresolvedKey, so it stays visible and FAILS CLOSED;
--   * legacyValue: the original configured entry (provenance), NULL for a
--     requirement configured by id;
--   * origin: RECONCILIATION (local reconciliation procedure) or
--     CONFIGURATION (written by the configuration screens, always by id).
-- UNIQUE (sourceKind, sourceId, documentTypeId) and
-- UNIQUE (sourceKind, sourceId, unresolvedKey) prevent duplicate
-- requirements and make the reconciliation idempotent.
--
-- No data is written here. The read-only report and the idempotent local
-- reconciliation are scripts/saas/document-type-refs/reconcile.mjs; no
-- production backfill is authorized.
--
-- Additive only; idempotent; one transaction; verifies its objects. Never
-- run at start-up.
BEGIN;

CREATE TABLE IF NOT EXISTS "document_requirement_refs" (
    "id" TEXT NOT NULL,
    "sourceKind" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "jobTypeId" TEXT,
    "jobAdId" TEXT,
    "stageTemplateId" TEXT,
    "documentTypeId" TEXT,
    "resolution" TEXT NOT NULL,
    "unresolvedKey" TEXT,
    "legacyValue" TEXT,
    "origin" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "document_requirement_refs_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "document_requirement_refs_source_type_key" ON "document_requirement_refs"("sourceKind", "sourceId", "documentTypeId");
CREATE UNIQUE INDEX IF NOT EXISTS "document_requirement_refs_source_unresolved_key" ON "document_requirement_refs"("sourceKind", "sourceId", "unresolvedKey");
CREATE INDEX IF NOT EXISTS "document_requirement_refs_documentTypeId_idx" ON "document_requirement_refs"("documentTypeId");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'document_requirement_refs_chk') THEN
    ALTER TABLE "document_requirement_refs" ADD CONSTRAINT "document_requirement_refs_chk" CHECK (
      "sourceKind" IN ('JOB_TYPE', 'JOB_AD', 'STAGE_TEMPLATE')
      AND num_nonnulls("jobTypeId", "jobAdId", "stageTemplateId") = 1
      AND (("sourceKind" = 'JOB_TYPE') = ("jobTypeId" IS NOT NULL))
      AND (("sourceKind" = 'JOB_AD') = ("jobAdId" IS NOT NULL))
      AND (("sourceKind" = 'STAGE_TEMPLATE') = ("stageTemplateId" IS NOT NULL))
      AND "sourceId" = COALESCE("jobTypeId", "jobAdId", "stageTemplateId")
      AND "resolution" IN ('RESOLVED', 'TYPE_DELETED', 'UNRESOLVED', 'AMBIGUOUS', 'MALFORMED')
      AND (("resolution" IN ('RESOLVED', 'TYPE_DELETED')) = ("documentTypeId" IS NOT NULL))
      AND (("documentTypeId" IS NULL) = ("unresolvedKey" IS NOT NULL))
      AND ("unresolvedKey" IS NULL OR length("unresolvedKey") > 0)
      AND "origin" IN ('RECONCILIATION', 'CONFIGURATION')
      AND ("origin" = 'RECONCILIATION' OR ("resolution" = 'RESOLVED' AND "legacyValue" IS NULL))
      AND ("origin" = 'CONFIGURATION' OR "legacyValue" IS NOT NULL)
      AND "position" >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'document_requirement_refs_jobTypeId_fkey') THEN
    ALTER TABLE "document_requirement_refs" ADD CONSTRAINT "document_requirement_refs_jobTypeId_fkey"
      FOREIGN KEY ("jobTypeId") REFERENCES "job_types"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'document_requirement_refs_jobAdId_fkey') THEN
    ALTER TABLE "document_requirement_refs" ADD CONSTRAINT "document_requirement_refs_jobAdId_fkey"
      FOREIGN KEY ("jobAdId") REFERENCES "job_ads"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'document_requirement_refs_stageTemplateId_fkey') THEN
    ALTER TABLE "document_requirement_refs" ADD CONSTRAINT "document_requirement_refs_stageTemplateId_fkey"
      FOREIGN KEY ("stageTemplateId") REFERENCES "stage_templates"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'document_requirement_refs_documentTypeId_fkey') THEN
    ALTER TABLE "document_requirement_refs" ADD CONSTRAINT "document_requirement_refs_documentTypeId_fkey"
      FOREIGN KEY ("documentTypeId") REFERENCES "document_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
DECLARE def text; n int;
BEGIN
  SELECT indexdef INTO def FROM pg_indexes WHERE schemaname = current_schema() AND indexname = 'document_requirement_refs_source_type_key';
  IF def IS NULL OR def NOT LIKE 'CREATE UNIQUE INDEX%' OR regexp_replace(def, '^.* USING btree ', '') <> '("sourceKind", "sourceId", "documentTypeId")' THEN
    RAISE EXCEPTION 'P6-2: document_requirement_refs_source_type_key has another definition: %', def;
  END IF;
  SELECT indexdef INTO def FROM pg_indexes WHERE schemaname = current_schema() AND indexname = 'document_requirement_refs_source_unresolved_key';
  IF def IS NULL OR def NOT LIKE 'CREATE UNIQUE INDEX%' OR regexp_replace(def, '^.* USING btree ', '') <> '("sourceKind", "sourceId", "unresolvedKey")' THEN
    RAISE EXCEPTION 'P6-2: document_requirement_refs_source_unresolved_key has another definition: %', def;
  END IF;
  SELECT count(*) INTO n FROM pg_constraint WHERE conrelid = 'document_requirement_refs'::regclass AND contype = 'f'
     AND conname IN ('document_requirement_refs_jobTypeId_fkey', 'document_requirement_refs_jobAdId_fkey', 'document_requirement_refs_stageTemplateId_fkey', 'document_requirement_refs_documentTypeId_fkey');
  IF n <> 4 THEN RAISE EXCEPTION 'P6-2: expected 4 foreign keys on document_requirement_refs, found %', n; END IF;
  SELECT count(*) INTO n FROM pg_constraint WHERE conname = 'document_requirement_refs_documentTypeId_fkey' AND confdeltype = 'r';
  IF n <> 1 THEN RAISE EXCEPTION 'P6-2: document_requirement_refs_documentTypeId_fkey must be ON DELETE RESTRICT'; END IF;
END $$;

COMMIT;
