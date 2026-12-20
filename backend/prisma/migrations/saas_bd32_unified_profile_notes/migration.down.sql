-- BD-32 — GUARDED recovery script for saas_bd32_unified_profile_notes.
--
-- Phase 5 (REV-064): this script can no longer remove note privacy or
-- provenance. It refuses (RAISE, whole transaction rolled back, nothing
-- dropped) unless BOTH hold:
--
--   1. the operator confirmed maintenance mode for exactly this recovery in
--      the same session:
--        SET tempworks.recovery_confirmed = 'saas_bd32_unified_profile_notes';
--   2. the BD-32 columns carry NO information yet — every note is
--      isPrivate = false, sourceType = 'PROFILE', with no stage provenance,
--      no original owner, no deletedById, and no attachment is soft-deleted.
--      That is the state right after the forward migration, before any
--      Phase 4 code or the backfill wrote a value.
--
-- When (2) does not hold the ONLY supported recovery is roll-forward: keep
-- the schema, fix the application in a new release. Dropping the columns
-- would make private notes visible to every reader, lose stage and
-- original-owner provenance, resurrect soft-deleted attachments and make
-- carried stage notes duplicate the legacy table in the union view.
-- Likewise an application rollback to a release before Phase 4 is NOT safe
-- once (2) fails (that code ignores isPrivate); check with the read-only
-- scripts/saas/notes/bd32-recovery-preflight.sql first (doc 59 §4).
--
-- The forward migration (migration.sql) is unchanged; only this manual
-- recovery script is guarded. Run without psql's -1 option: this file has
-- its own transaction. No note row is deleted by this script.
BEGIN;
DO $$
DECLARE
  confirmed text := current_setting('tempworks.recovery_confirmed', true);
  r record;
BEGIN
  IF confirmed IS DISTINCT FROM 'saas_bd32_unified_profile_notes' THEN
    RAISE EXCEPTION 'BD32_RECOVERY_REFUSED: maintenance not confirmed (SET tempworks.recovery_confirmed = ''saas_bd32_unified_profile_notes'')';
  END IF;
  SELECT
    count(*) FILTER (WHERE "isPrivate")::int AS private_notes,
    count(*) FILTER (WHERE "sourceType" <> 'PROFILE' OR "sourceStageNoteId" IS NOT NULL
                       OR "workflowAssignmentId" IS NOT NULL OR "workflowProgressId" IS NOT NULL
                       OR "workflowStageId" IS NOT NULL OR "workflowStageName" IS NOT NULL)::int AS stage_provenance,
    count(*) FILTER (WHERE "originalOwnerType" IS NOT NULL OR "originalOwnerId" IS NOT NULL)::int AS original_owner,
    count(*) FILTER (WHERE "deletedById" IS NOT NULL)::int AS deleted_by
    INTO r FROM "profile_notes";
  IF r.private_notes + r.stage_provenance + r.original_owner + r.deleted_by > 0 THEN
    RAISE EXCEPTION 'BD32_RECOVERY_REFUSED: BD-32 data present (private=%, stage_provenance=%, original_owner=%, deleted_by=%); roll forward instead',
      r.private_notes, r.stage_provenance, r.original_owner, r.deleted_by;
  END IF;
  IF EXISTS (SELECT 1 FROM "profile_note_attachments" WHERE "deletedAt" IS NOT NULL OR "deletedById" IS NOT NULL) THEN
    RAISE EXCEPTION 'BD32_RECOVERY_REFUSED: soft-deleted attachments present; roll forward instead';
  END IF;
  -- Block concurrent note writers until COMMIT (maintenance mode is still required).
  LOCK TABLE "profile_notes", "profile_note_attachments" IN ACCESS EXCLUSIVE MODE;
END $$;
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
