-- TW-022 — GUARDED recovery script for saas_tw022_expiry_reminder_intervals.
--
-- Refuses unless maintenance is confirmed for exactly this recovery:
--   SET tempworks.recovery_confirmed = 'saas_tw022_expiry_reminder_intervals';
-- and no document type carries an override (dropping it would silently
-- revert those types to the global default). The global default row in
-- system_settings is data, not schema, and is left in place. Run without
-- psql's -1 option.
BEGIN;
DO $$
BEGIN
  IF current_setting('tempworks.recovery_confirmed', true) IS DISTINCT FROM 'saas_tw022_expiry_reminder_intervals' THEN
    RAISE EXCEPTION 'TW022_RECOVERY_REFUSED: maintenance not confirmed';
  END IF;
  IF EXISTS (SELECT 1 FROM "document_types" WHERE cardinality("expiryReminderDays") > 0) THEN
    RAISE EXCEPTION 'TW022_RECOVERY_REFUSED: per-type overrides present; roll forward instead';
  END IF;
END $$;
ALTER TABLE "document_types" DROP CONSTRAINT IF EXISTS "document_types_expiry_reminder_days_chk";
ALTER TABLE "document_types" DROP COLUMN IF EXISTS "expiryReminderDays";
COMMIT;
