-- Phase 5 — TW-022 / BD-37: configurable expiry reminder intervals.
--
-- Authorized scope (P5-NOTIFICATION-SCHEMA): store the configurable
-- intervals, reusing existing tables where possible:
--   * the GLOBAL default reuses system_settings (key
--     'notifications.expiryReminderDays', JSON array) — no schema change;
--     this migration does not insert it (absent = built-in 60,30,14,7);
--   * the per-document-type OVERRIDE needs one column:
--       document_types."expiryReminderDays" INTEGER[]  (NULL / empty = inherit)
--     renewalPeriodDays is NOT repurposed (it is the compliance alert lead time).
--   CHECK document_types_expiry_reminder_days_chk (BD-37): NULL, empty, or
--     1–6 integers, each 1–365, no NULL element, one dimension, stored
--     STRICTLY DESCENDING (which also makes them distinct).
--
-- Additive only; every existing document type inherits (NULL). Idempotent
-- on a migrate-built and on a `prisma db push` base; one transaction;
-- verifies its own objects. Never run by the application at start-up.
BEGIN;

ALTER TABLE "document_types" ADD COLUMN IF NOT EXISTS "expiryReminderDays" INTEGER[];

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'document_types_expiry_reminder_days_chk') THEN
    ALTER TABLE "document_types" ADD CONSTRAINT "document_types_expiry_reminder_days_chk" CHECK (
      "expiryReminderDays" IS NULL
      OR cardinality("expiryReminderDays") = 0
      OR (array_ndims("expiryReminderDays") = 1
          AND array_lower("expiryReminderDays", 1) = 1
          AND cardinality("expiryReminderDays") <= 6
          AND array_position("expiryReminderDays", NULL) IS NULL
          AND 1 <= ALL ("expiryReminderDays") AND 365 >= ALL ("expiryReminderDays")
          AND (cardinality("expiryReminderDays") < 2 OR "expiryReminderDays"[1] > "expiryReminderDays"[2])
          AND (cardinality("expiryReminderDays") < 3 OR "expiryReminderDays"[2] > "expiryReminderDays"[3])
          AND (cardinality("expiryReminderDays") < 4 OR "expiryReminderDays"[3] > "expiryReminderDays"[4])
          AND (cardinality("expiryReminderDays") < 5 OR "expiryReminderDays"[4] > "expiryReminderDays"[5])
          AND (cardinality("expiryReminderDays") < 6 OR "expiryReminderDays"[5] > "expiryReminderDays"[6])));
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = current_schema() AND table_name = 'document_types' AND column_name = 'expiryReminderDays'
                    AND data_type = 'ARRAY' AND udt_name = '_int4' AND is_nullable = 'YES') THEN
    RAISE EXCEPTION 'TW-022: document_types.expiryReminderDays has an unexpected shape';
  END IF;
  IF (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'document_types_expiry_reminder_days_chk' AND conrelid = '"document_types"'::regclass) NOT LIKE '%array_position(%' THEN
    RAISE EXCEPTION 'TW-022: document_types_expiry_reminder_days_chk has another definition';
  END IF;
END $$;

COMMIT;
