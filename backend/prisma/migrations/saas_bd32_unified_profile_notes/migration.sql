-- Phase 4 — BD-32 / BD-30 / BD-33: unified profile notes store.
--
-- Authorized scope (product owner, 2026-12-05): "the minimal additive
-- fields, relations and constraints needed for the unified ProfileNote
-- model". Additive only:
--   * no existing column, row or constraint is changed or removed;
--   * existing notes keep their content, author, timestamps, tenant,
--     category, priority and status; they get isPrivate = false and
--     sourceType = 'PROFILE' (what they are today);
--   * candidate_stage_notes is NOT changed and NOT copied here. Copying the
--     historical stage notes is a separate, reviewed, idempotent step
--     (scripts/saas/notes/stage-notes-backfill.sql), never run on start-up
--     and not authorized for production.
--
-- Fields and why:
--   profile_notes."isPrivate"            BD-30 private notes (author + tenant admins only)
--   profile_notes."sourceType"           PROFILE | WORKFLOW_STAGE — where the note was written
--   profile_notes."sourceStageNoteId"    provenance of a note carried over from candidate_stage_notes;
--                                        UNIQUE so a stage note can never be copied twice (BD-32 "no duplicates")
--   profile_notes."workflowAssignmentId" / "workflowProgressId" / "workflowStageId"
--                                        workflow stage and progress source (BD-32, BD-33)
--   profile_notes."workflowStageName"    stage name when the note was written (stages can be renamed/removed)
--   profile_notes."originalOwnerType" / "originalOwnerId"
--                                        owner before a lifecycle conversion (BD-33)
--   profile_notes."deletedById"          who soft-deleted the note (no physical deletes)
--   profile_note_attachments."deletedAt" / "deletedById"
--                                        attachments are soft-deleted from now on (BD-32)
-- The provenance ids carry no foreign key on purpose: a note must survive
-- the removal of the workflow objects it came from.
--
-- Idempotent on a migrate-built database and on a `prisma db push` base
-- (same names as schema.prisma). One transaction.

BEGIN;

ALTER TABLE "profile_notes" ADD COLUMN IF NOT EXISTS "deletedById" TEXT;
ALTER TABLE "profile_notes" ADD COLUMN IF NOT EXISTS "isPrivate" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "profile_notes" ADD COLUMN IF NOT EXISTS "sourceType" TEXT NOT NULL DEFAULT 'PROFILE';
ALTER TABLE "profile_notes" ADD COLUMN IF NOT EXISTS "sourceStageNoteId" TEXT;
ALTER TABLE "profile_notes" ADD COLUMN IF NOT EXISTS "workflowAssignmentId" TEXT;
ALTER TABLE "profile_notes" ADD COLUMN IF NOT EXISTS "workflowProgressId" TEXT;
ALTER TABLE "profile_notes" ADD COLUMN IF NOT EXISTS "workflowStageId" TEXT;
ALTER TABLE "profile_notes" ADD COLUMN IF NOT EXISTS "workflowStageName" TEXT;
ALTER TABLE "profile_notes" ADD COLUMN IF NOT EXISTS "originalOwnerType" "ProfileNoteOwner";
ALTER TABLE "profile_notes" ADD COLUMN IF NOT EXISTS "originalOwnerId" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "profile_notes_sourceStageNoteId_key" ON "profile_notes"("sourceStageNoteId");
CREATE INDEX IF NOT EXISTS "profile_notes_workflowProgressId_idx" ON "profile_notes"("workflowProgressId");
CREATE INDEX IF NOT EXISTS "profile_notes_originalOwnerType_originalOwnerId_idx" ON "profile_notes"("originalOwnerType", "originalOwnerId");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profile_notes_source_type_chk') THEN
    ALTER TABLE "profile_notes" ADD CONSTRAINT "profile_notes_source_type_chk"
      CHECK ("sourceType" IN ('PROFILE', 'WORKFLOW_STAGE'));
  END IF;
  -- A stage note always names the progress it was written on.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profile_notes_stage_source_chk') THEN
    ALTER TABLE "profile_notes" ADD CONSTRAINT "profile_notes_stage_source_chk"
      CHECK ("sourceType" <> 'WORKFLOW_STAGE' OR "workflowProgressId" IS NOT NULL);
  END IF;
  -- Original owner fields are set together or not at all.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profile_notes_original_owner_chk') THEN
    ALTER TABLE "profile_notes" ADD CONSTRAINT "profile_notes_original_owner_chk"
      CHECK (("originalOwnerType" IS NULL) = ("originalOwnerId" IS NULL));
  END IF;
END $$;

ALTER TABLE "profile_note_attachments" ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMP(3);
ALTER TABLE "profile_note_attachments" ADD COLUMN IF NOT EXISTS "deletedById" TEXT;

-- Verification: fail (and roll back) when an object with an expected name
-- has another shape (for example a pre-existing column of another type).
DO $$
DECLARE bad text;
BEGIN
  SELECT string_agg(column_name || ':' || data_type, ', ') INTO bad
    FROM information_schema.columns
   WHERE table_name = 'profile_notes'
     AND ((column_name = 'isPrivate' AND (data_type <> 'boolean' OR is_nullable <> 'NO'))
       OR (column_name = 'sourceType' AND (data_type <> 'text' OR is_nullable <> 'NO'))
       OR (column_name IN ('sourceStageNoteId','workflowAssignmentId','workflowProgressId','workflowStageId','workflowStageName','originalOwnerId','deletedById')
           AND (data_type <> 'text' OR is_nullable <> 'YES')));
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'BD-32 migration verification failed: unexpected column shape %', bad USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE tablename = 'profile_notes' AND indexname = 'profile_notes_sourceStageNoteId_key'
                 AND indexdef LIKE 'CREATE UNIQUE INDEX%' AND indexdef LIKE '%("sourceStageNoteId")') THEN
    RAISE EXCEPTION 'BD-32 migration verification failed: profile_notes_sourceStageNoteId_key is not UNIQUE ("sourceStageNoteId")' USING ERRCODE = 'P0001';
  END IF;
END $$;

COMMIT;
