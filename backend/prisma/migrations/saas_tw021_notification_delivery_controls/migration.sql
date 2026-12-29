-- Phase 5 — TW-021 / BD-36 / BD-37 / REV-059: deferred delivery, claim
-- recovery and durable de-duplication of notifications.
--
-- Authorized scope (P5-NOTIFICATION-SCHEMA): "deferring delivery and
-- preventing duplicates where needed, after reusing existing fields and
-- tables as much as possible. Local testing only."
--
-- 1. notification_email_outbox (existing; created by the application's
--    pre-existing boot DDL, outside the Prisma model). If it does not exist
--    yet it is created here with EXACTLY the boot shape, so the boot DDL is
--    a no-op afterwards. Reused columns: status (state), attemptCount
--    (attempts), lastAttemptAt, lastError, sentAt. New columns:
--      "notBefore"      earliest delivery time (NULL = now). BD-36 weekend
--                       deferral writes Monday 08:00 Europe/Bratislava.
--      "deferredReason" 'WEEKEND' when deferred (NULL otherwise)
--      "eventClass"     SECURITY | TRANSACTIONAL | SCHEDULED | EXPIRY |
--                       INFORMATIONAL (classification table, doc 56)
--      "documentId"     the document an expiry e-mail is about, so delivery
--                       can re-check mute / archive / deletion / tenant
--      "claimedAt" / "claimToken"
--                       the CLAIM, separate from state and attempts: a
--                       SENDING row whose claim is older than the lease is
--                       recovered by the worker (no row stays SENDING).
--    CHECK notification_email_outbox_deferral_chk; INDEX (status, notBefore).
-- 2. notification_dedup_ledger (new, same shape as schema.prisma): one row
--    per (tenantKey, recipient, document, expiry lifecycle, event,
--    interval, channel), UNIQUE; CHECK channel IN ('IN_APP', 'EMAIL').
--
-- Additive only: no existing row, column or constraint is changed; every
-- existing outbox row keeps its state (new columns NULL = deliver as before).
-- Idempotent; one transaction; verifies its objects. Never run at start-up.
BEGIN;

CREATE TABLE IF NOT EXISTS "notification_email_outbox" (
  "id"               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenantId"         TEXT,
  "userId"           TEXT NOT NULL,
  "email"            TEXT NOT NULL,
  "name"             TEXT,
  "eventType"        TEXT NOT NULL,
  "title"            TEXT NOT NULL,
  "message"          TEXT NOT NULL,
  "locale"           TEXT,
  "relatedEntity"    TEXT,
  "relatedEntityId"  TEXT,
  "params"           JSONB,
  "status"           TEXT NOT NULL DEFAULT 'PENDING',
  "attemptCount"     INT  NOT NULL DEFAULT 0,
  "lastAttemptAt"    TIMESTAMP(3),
  "lastError"        TEXT,
  "sentAt"           TIMESTAMP(3),
  "createdAt"        TIMESTAMP(3) NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS "notification_email_outbox_status_createdAt_idx" ON "notification_email_outbox"("status", "createdAt");
CREATE INDEX IF NOT EXISTS "notification_email_outbox_tenantId_idx" ON "notification_email_outbox"("tenantId");

ALTER TABLE "notification_email_outbox" ADD COLUMN IF NOT EXISTS "notBefore" TIMESTAMP(3);
ALTER TABLE "notification_email_outbox" ADD COLUMN IF NOT EXISTS "deferredReason" TEXT;
ALTER TABLE "notification_email_outbox" ADD COLUMN IF NOT EXISTS "eventClass" TEXT;
ALTER TABLE "notification_email_outbox" ADD COLUMN IF NOT EXISTS "documentId" TEXT;
ALTER TABLE "notification_email_outbox" ADD COLUMN IF NOT EXISTS "claimedAt" TIMESTAMP(3);
ALTER TABLE "notification_email_outbox" ADD COLUMN IF NOT EXISTS "claimToken" TEXT;
CREATE INDEX IF NOT EXISTS "notification_email_outbox_status_notBefore_idx" ON "notification_email_outbox"("status", "notBefore");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notification_email_outbox_deferral_chk') THEN
    ALTER TABLE "notification_email_outbox" ADD CONSTRAINT "notification_email_outbox_deferral_chk" CHECK (
      ("deferredReason" IS NULL OR ("deferredReason" = 'WEEKEND' AND "notBefore" IS NOT NULL))
      AND ("eventClass" IS NULL OR "eventClass" IN ('SECURITY', 'TRANSACTIONAL', 'SCHEDULED', 'EXPIRY', 'INFORMATIONAL'))
      AND (("claimedAt" IS NULL) = ("claimToken" IS NULL)));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "notification_dedup_ledger" (
    "id" TEXT NOT NULL,
    "tenantKey" TEXT NOT NULL,
    "recipientUserId" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "expiryLifecycle" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "intervalDays" INTEGER NOT NULL,
    "channel" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_dedup_ledger_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "notification_dedup_ledger_key" ON "notification_dedup_ledger"("tenantKey", "recipientUserId", "documentId", "expiryLifecycle", "eventType", "intervalDays", "channel");
CREATE INDEX IF NOT EXISTS "notification_dedup_ledger_documentId_idx" ON "notification_dedup_ledger"("documentId");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notification_dedup_ledger_channel_chk') THEN
    ALTER TABLE "notification_dedup_ledger" ADD CONSTRAINT "notification_dedup_ledger_channel_chk" CHECK ("channel" IN ('IN_APP', 'EMAIL'));
  END IF;
END $$;

DO $$
DECLARE bad text; def text;
BEGIN
  SELECT string_agg(column_name || ':' || data_type, ', ') INTO bad
    FROM information_schema.columns
   WHERE table_schema = current_schema() AND table_name = 'notification_email_outbox'
     AND ((column_name IN ('notBefore', 'claimedAt') AND (data_type <> 'timestamp without time zone' OR is_nullable <> 'YES'))
       OR (column_name IN ('deferredReason', 'eventClass', 'documentId', 'claimToken') AND (data_type <> 'text' OR is_nullable <> 'YES')));
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'TW-021: outbox column with unexpected shape: %', bad; END IF;
  SELECT indexdef INTO def FROM pg_indexes WHERE schemaname = current_schema() AND indexname = 'notification_dedup_ledger_key';
  IF def IS NULL OR def NOT LIKE 'CREATE UNIQUE INDEX%' OR regexp_replace(def, '^.* USING btree ', '') <> '("tenantKey", "recipientUserId", "documentId", "expiryLifecycle", "eventType", "intervalDays", channel)' THEN
    RAISE EXCEPTION 'TW-021: notification_dedup_ledger_key has another definition: %', def;
  END IF;
  SELECT string_agg(column_name, ', ') INTO bad FROM information_schema.columns
   WHERE table_schema = current_schema() AND table_name = 'notification_dedup_ledger'
     AND column_name NOT IN ('id', 'tenantKey', 'recipientUserId', 'documentId', 'expiryLifecycle', 'eventType', 'intervalDays', 'channel', 'createdAt');
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'TW-021: notification_dedup_ledger has unexpected columns: %', bad; END IF;
END $$;

COMMIT;
