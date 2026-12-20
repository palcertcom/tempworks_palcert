-- Phase 5 — TW-023 / BD-38: per-document notification mute.
--
-- Authorized scope (P5-NOTIFICATION-SCHEMA, product owner, 2026-12-05):
-- "migrations to mute document notifications ... after reusing existing
-- fields and tables as much as possible. Local testing only."
--
-- Additive only. No existing column, row, constraint or enum value is
-- changed; DocumentStatus is NOT touched (a mute is not a status). Every
-- existing document stays unmuted (three NULLs).
--
--   documents."notificationsMutedAt"     when the mute was set
--   documents."notificationsMutedById"   who set it (audited separately)
--   documents."notificationsMuteReason"  mandatory reason (1–500 chars, not blank)
--   CHECK documents_notification_mute_chk: all three set together or all NULL
--   INDEX documents_notificationsMutedAt_idx (same name as schema.prisma)
--
-- Idempotent on a migrate-built and on a `prisma db push` base. One
-- transaction; verifies its own objects and rolls back on a foreign shape.
-- Never run by the application at start-up.
BEGIN;

ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "notificationsMutedAt" TIMESTAMP(3);
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "notificationsMutedById" TEXT;
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "notificationsMuteReason" TEXT;

CREATE INDEX IF NOT EXISTS "documents_notificationsMutedAt_idx" ON "documents"("notificationsMutedAt");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'documents_notification_mute_chk') THEN
    ALTER TABLE "documents" ADD CONSTRAINT "documents_notification_mute_chk" CHECK (
      ("notificationsMutedAt" IS NULL AND "notificationsMutedById" IS NULL AND "notificationsMuteReason" IS NULL)
      OR ("notificationsMutedAt" IS NOT NULL AND "notificationsMutedById" IS NOT NULL AND "notificationsMuteReason" IS NOT NULL
          AND char_length(btrim("notificationsMuteReason")) BETWEEN 1 AND 500));
  END IF;
END $$;

DO $$
DECLARE bad text;
BEGIN
  SELECT string_agg(column_name || ':' || data_type || ':' || is_nullable, ', ') INTO bad
    FROM information_schema.columns
   WHERE table_schema = current_schema() AND table_name = 'documents'
     AND ((column_name = 'notificationsMutedAt' AND (data_type <> 'timestamp without time zone' OR is_nullable <> 'YES'))
       OR (column_name IN ('notificationsMutedById', 'notificationsMuteReason') AND (data_type <> 'text' OR is_nullable <> 'YES')));
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'TW-023: column with unexpected shape: %', bad; END IF;
  IF (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'documents_notification_mute_chk' AND conrelid = '"documents"'::regclass) NOT LIKE '%char_length(btrim(%' THEN
    RAISE EXCEPTION 'TW-023: documents_notification_mute_chk has another definition';
  END IF;
END $$;

COMMIT;
