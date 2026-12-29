-- TW-021 — GUARDED recovery script for saas_tw021_notification_delivery_controls.
--
-- Refuses unless maintenance is confirmed for exactly this recovery:
--   SET tempworks.recovery_confirmed = 'saas_tw021_notification_delivery_controls';
-- and nothing depends on the new objects:
--   * no outbox row is deferred / not yet due, or claimed (dropping notBefore
--     would deliver weekend-deferred e-mails at once; dropping documentId
--     would skip the mute / archive re-check at delivery);
--   * the de-duplication ledger is empty (dropping it would re-send every
--     reminder already sent).
-- Roll forward instead. The outbox TABLE itself is never dropped (it is
-- owned by the application's boot DDL). Run without psql's -1 option.
BEGIN;
DO $$
BEGIN
  IF current_setting('tempworks.recovery_confirmed', true) IS DISTINCT FROM 'saas_tw021_notification_delivery_controls' THEN
    RAISE EXCEPTION 'TW021_RECOVERY_REFUSED: maintenance not confirmed';
  END IF;
  IF EXISTS (SELECT 1 FROM "notification_email_outbox"
              WHERE "status" IN ('PENDING', 'SENDING')
                AND ("notBefore" IS NOT NULL OR "documentId" IS NOT NULL OR "claimToken" IS NOT NULL)) THEN
    RAISE EXCEPTION 'TW021_RECOVERY_REFUSED: deferred, document-bound or claimed outbox rows pending; roll forward instead';
  END IF;
  IF EXISTS (SELECT 1 FROM "notification_dedup_ledger") THEN
    RAISE EXCEPTION 'TW021_RECOVERY_REFUSED: de-duplication ledger not empty; roll forward instead';
  END IF;
END $$;
DROP TABLE IF EXISTS "notification_dedup_ledger";
ALTER TABLE "notification_email_outbox" DROP CONSTRAINT IF EXISTS "notification_email_outbox_deferral_chk";
DROP INDEX IF EXISTS "notification_email_outbox_status_notBefore_idx";
ALTER TABLE "notification_email_outbox" DROP COLUMN IF EXISTS "claimToken";
ALTER TABLE "notification_email_outbox" DROP COLUMN IF EXISTS "claimedAt";
ALTER TABLE "notification_email_outbox" DROP COLUMN IF EXISTS "documentId";
ALTER TABLE "notification_email_outbox" DROP COLUMN IF EXISTS "eventClass";
ALTER TABLE "notification_email_outbox" DROP COLUMN IF EXISTS "deferredReason";
ALTER TABLE "notification_email_outbox" DROP COLUMN IF EXISTS "notBefore";
COMMIT;
