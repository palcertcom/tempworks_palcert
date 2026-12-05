-- BD-32 — recovery script for saas_bd32_unified_profile_notes.
--
-- WARNING. Run only in maintenance mode (no note writes, no other writer of
-- profile_notes / profile_note_attachments), after rolling the application
-- back to a release that does not use these columns. Run without psql's -1
-- option: this file has its own transaction.
--
-- Dropping the columns LOSES: note privacy (private notes would become
-- visible to every reader), stage provenance, original-owner provenance, and
-- the soft-delete marks of attachments (soft-deleted attachments would
-- reappear). Notes copied from candidate_stage_notes by the backfill script
-- would then be indistinguishable from profile notes and would duplicate the
-- stage notes in any union view. Therefore, BEFORE running this script,
-- export the affected rows (see docs/software2-improvements/52 §B) and
-- decide with the product owner. No note row is deleted by this script.
BEGIN;
ALTER TABLE "profile_notes" DROP CONSTRAINT IF EXISTS "profile_notes_original_owner_chk";
ALTER TABLE "profile_notes" DROP CONSTRAINT IF EXISTS "profile_notes_stage_source_chk";
ALTER TABLE "profile_notes" DROP CONSTRAINT IF EXISTS "profile_notes_source_type_chk";
DROP INDEX IF EXISTS "profile_notes_originalOwnerType_originalOwnerId_idx";
DROP INDEX IF EXISTS "profile_notes_workflowProgressId_idx";
DROP INDEX IF EXISTS "profile_notes_sourceStageNoteId_key";
ALTER TABLE "profile_note_attachments" DROP COLUMN IF EXISTS "deletedById";
ALTER TABLE "profile_note_attachments" DROP COLUMN IF EXISTS "deletedAt";
ALTER TABLE "profile_notes" DROP COLUMN IF EXISTS "originalOwnerId";
ALTER TABLE "profile_notes" DROP COLUMN IF EXISTS "originalOwnerType";
ALTER TABLE "profile_notes" DROP COLUMN IF EXISTS "workflowStageName";
ALTER TABLE "profile_notes" DROP COLUMN IF EXISTS "workflowStageId";
ALTER TABLE "profile_notes" DROP COLUMN IF EXISTS "workflowProgressId";
ALTER TABLE "profile_notes" DROP COLUMN IF EXISTS "workflowAssignmentId";
ALTER TABLE "profile_notes" DROP COLUMN IF EXISTS "sourceStageNoteId";
ALTER TABLE "profile_notes" DROP COLUMN IF EXISTS "sourceType";
ALTER TABLE "profile_notes" DROP COLUMN IF EXISTS "isPrivate";
ALTER TABLE "profile_notes" DROP COLUMN IF EXISTS "deletedById";
COMMIT;
