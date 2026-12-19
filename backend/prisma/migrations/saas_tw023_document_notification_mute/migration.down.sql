-- TW-023 — GUARDED recovery script for saas_tw023_document_notification_mute.
--
-- Refuses (nothing dropped) unless the operator confirmed maintenance for
-- exactly this recovery in the same session:
--   SET tempworks.recovery_confirmed = 'saas_tw023_document_notification_mute';
-- and no document is muted (dropping the columns would silently UNMUTE
-- documents and lose who muted them and why — the audit log keeps the
-- history, but reminders would resume). Roll forward instead when any
-- document is muted. Run without psql's -1 option.
BEGIN;
DO $$
BEGIN
  IF current_setting('tempworks.recovery_confirmed', true) IS DISTINCT FROM 'saas_tw023_document_notification_mute' THEN
    RAISE EXCEPTION 'TW023_RECOVERY_REFUSED: maintenance not confirmed';
  END IF;
  IF EXISTS (SELECT 1 FROM "documents" WHERE "notificationsMutedAt" IS NOT NULL OR "notificationsMutedById" IS NOT NULL OR "notificationsMuteReason" IS NOT NULL) THEN
    RAISE EXCEPTION 'TW023_RECOVERY_REFUSED: muted documents present; roll forward instead';
  END IF;
END $$;
ALTER TABLE "documents" DROP CONSTRAINT IF EXISTS "documents_notification_mute_chk";
DROP INDEX IF EXISTS "documents_notificationsMutedAt_idx";
ALTER TABLE "documents" DROP COLUMN IF EXISTS "notificationsMuteReason";
ALTER TABLE "documents" DROP COLUMN IF EXISTS "notificationsMutedById";
ALTER TABLE "documents" DROP COLUMN IF EXISTS "notificationsMutedAt";
COMMIT;
