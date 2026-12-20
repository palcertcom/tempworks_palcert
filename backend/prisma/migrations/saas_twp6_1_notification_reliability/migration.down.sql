-- Phase 6 — GUARDED recovery script for saas_twp6_1_notification_reliability.
--
-- Refuses unless maintenance is confirmed for exactly this recovery:
--   SET tempworks.recovery_confirmed = 'saas_twp6_1_notification_reliability';
-- and nothing depends on the new objects:
--   * no digest run exists (dropping them would lose a pending weekend
--     deferral or the progress of a run, and the next instance would
--     schedule it again);
--   * no digest item exists (dropping them would lose which e-mail
--     reminders were sent, queued or cancelled);
--   * the subject ledger is empty (dropping it would re-send every contract
--     / workflow / note / appointment reminder already sent).
-- Roll forward instead. The Phase 5 outbox and document ledger are not
-- touched. Run without psql's -1 option.
BEGIN;
DO $$
BEGIN
  IF current_setting('tempworks.recovery_confirmed', true) IS DISTINCT FROM 'saas_twp6_1_notification_reliability' THEN
    RAISE EXCEPTION 'P6_1_RECOVERY_REFUSED: maintenance not confirmed';
  END IF;
  IF to_regclass('notification_digest_runs') IS NOT NULL AND EXISTS (SELECT 1 FROM "notification_digest_runs") THEN
    RAISE EXCEPTION 'P6_1_RECOVERY_REFUSED: digest runs recorded; roll forward instead';
  END IF;
  IF to_regclass('notification_digest_items') IS NOT NULL AND EXISTS (SELECT 1 FROM "notification_digest_items") THEN
    RAISE EXCEPTION 'P6_1_RECOVERY_REFUSED: digest delivery state recorded; roll forward instead';
  END IF;
  IF to_regclass('notification_subject_ledger') IS NOT NULL AND EXISTS (SELECT 1 FROM "notification_subject_ledger") THEN
    RAISE EXCEPTION 'P6_1_RECOVERY_REFUSED: subject ledger not empty; roll forward instead';
  END IF;
END $$;
DROP TABLE IF EXISTS "notification_digest_items";
DROP TABLE IF EXISTS "notification_digest_runs";
DROP TABLE IF EXISTS "notification_subject_ledger";
COMMIT;
