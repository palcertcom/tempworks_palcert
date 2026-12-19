-- Phase 5 (REV-064) — READ-ONLY check before any BD-32 recovery or before
-- rolling the APPLICATION back to a release older than Phase 4.
--
--   psql "<loopback url>" -X -v ON_ERROR_STOP=1 -f scripts/saas/notes/bd32-recovery-preflight.sql
--
-- Prints counts only (no note content, no ids). safe_to_drop = true only when
-- the BD-32 columns carry no information; otherwise the only supported
-- recovery is roll-forward (doc 59 §4), and an application rollback below
-- Phase 4 would expose private notes and must not be done.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT
  count(*)::int                                                       AS notes,
  count(*) FILTER (WHERE "isPrivate")::int                            AS private_notes,
  count(*) FILTER (WHERE "sourceType" <> 'PROFILE' OR "sourceStageNoteId" IS NOT NULL
                     OR "workflowAssignmentId" IS NOT NULL OR "workflowProgressId" IS NOT NULL
                     OR "workflowStageId" IS NOT NULL OR "workflowStageName" IS NOT NULL)::int AS stage_provenance,
  count(*) FILTER (WHERE "originalOwnerType" IS NOT NULL)::int        AS original_owner,
  count(*) FILTER (WHERE "deletedById" IS NOT NULL)::int              AS deleted_by,
  (SELECT count(*)::int FROM "profile_note_attachments" WHERE "deletedAt" IS NOT NULL OR "deletedById" IS NOT NULL) AS soft_deleted_attachments,
  (count(*) FILTER (WHERE "isPrivate" OR "sourceType" <> 'PROFILE' OR "sourceStageNoteId" IS NOT NULL
                     OR "workflowAssignmentId" IS NOT NULL OR "workflowProgressId" IS NOT NULL
                     OR "workflowStageId" IS NOT NULL OR "workflowStageName" IS NOT NULL
                     OR "originalOwnerType" IS NOT NULL OR "originalOwnerId" IS NOT NULL OR "deletedById" IS NOT NULL) = 0
   AND NOT EXISTS (SELECT 1 FROM "profile_note_attachments" WHERE "deletedAt" IS NOT NULL OR "deletedById" IS NOT NULL)) AS safe_to_drop
FROM "profile_notes";
ROLLBACK;
