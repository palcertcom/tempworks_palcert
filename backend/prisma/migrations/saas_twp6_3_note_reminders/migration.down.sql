-- Phase 6 — GUARDED recovery script for saas_twp6_3_note_reminders.
--
-- Refuses unless maintenance is confirmed for exactly this recovery:
--   SET tempworks.recovery_confirmed = 'saas_twp6_3_note_reminders';
-- and no reminder (or reminder history) exists: reminder identities and
-- their audit history must never be removed by a recovery. Roll forward
-- instead. Notes are never touched. Run without psql's -1 option.
BEGIN;
DO $$
BEGIN
  IF current_setting('tempworks.recovery_confirmed', true) IS DISTINCT FROM 'saas_twp6_3_note_reminders' THEN
    RAISE EXCEPTION 'P6_3_RECOVERY_REFUSED: maintenance not confirmed';
  END IF;
  IF (to_regclass('profile_note_reminders') IS NOT NULL AND EXISTS (SELECT 1 FROM "profile_note_reminders"))
     OR (to_regclass('profile_note_reminder_events') IS NOT NULL AND EXISTS (SELECT 1 FROM "profile_note_reminder_events")) THEN
    RAISE EXCEPTION 'P6_3_RECOVERY_REFUSED: note reminders present; roll forward instead';
  END IF;
END $$;
DROP TABLE IF EXISTS "profile_note_reminder_events";
DROP TABLE IF EXISTS "profile_note_reminders";
COMMIT;
