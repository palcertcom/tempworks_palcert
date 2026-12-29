-- Phase 6 Package A — notification reliability (REV-066 .. REV-070, R-3, R-4).
--
-- Authorized scope (P6-NOTIFICATION-SCHEMA): "the limited changes needed to
-- persist the state of the daily e-mail run and prevent its duplication,
-- apply the de-duplication ledger to contract reminders and Workflow
-- deadlines, and manage recovery after a worker stops. Local testing only."
--
-- Nothing existing is altered: the Phase 5 outbox and document ledger
-- (saas_tw021_notification_delivery_controls) are reused as they are.
--
-- 1. notification_digest_runs (new) — one DURABLE row per scheduled digest
--    (slotKey 'SCHEDULED:<Bratislava date>', UNIQUE: two instances whose
--    cron fires together create one run). scheduledFor is the evaluation
--    instant (the original schedule, kept across a weekend deferral);
--    eligibleAt is the earliest execution (Monday 08:00 Europe/Bratislava
--    for a weekend run). The run is CLAIMED (claimToken / claimedAt /
--    leaseUntil) — at most one RUNNING run at a time (partial UNIQUE index)
--    — and its progress is persisted (phase SCAN → FLUSH → DONE, scanCursor,
--    flushCursor, counters), so a crashed run resumes where it stopped and a
--    worker whose lease was recovered can no longer write to it.
-- 2. notification_digest_items (new) — the DELIVERY STATE of one logical
--    e-mail reminder (one EMAIL key of notification_dedup_ledger, UNIQUE
--    ledgerId): PENDING (created) → QUEUED (in an outbox message) → SENT /
--    CANCELLED (with reason) / FAILED. A reminder is SENT only when the
--    transport accepted the message that carried it.
-- 3. notification_subject_ledger (new) — the same durable de-duplication as
--    notification_dedup_ledger for reminders whose subject is not a
--    document: CONTRACT (employee contract end date), WORKFLOW_PROGRESS
--    (stage deadline), NOTE_REMINDER and APPOINTMENT_REMINDER (TW-019 /
--    TW-020; their identity is authorized by P6-SCHEMA item 4 and lives in
--    this shared ledger). No document id is ever invented for them.
--
-- Additive only; idempotent; one transaction; verifies its objects. Never
-- run at start-up.
BEGIN;

CREATE TABLE IF NOT EXISTS "notification_digest_runs" (
    "id" TEXT NOT NULL,
    "slotKey" TEXT NOT NULL,
    "scheduledFor" TIMESTAMP(3) NOT NULL,
    "eligibleAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "phase" TEXT NOT NULL DEFAULT 'SCAN',
    "scanCursor" TEXT,
    "flushCursor" TEXT,
    "claimToken" TEXT,
    "claimedAt" TIMESTAMP(3),
    "leaseUntil" TIMESTAMP(3),
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "counters" JSONB NOT NULL DEFAULT '{}',
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "notification_digest_runs_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "notification_digest_runs_slotKey_key" ON "notification_digest_runs"("slotKey");
CREATE INDEX IF NOT EXISTS "notification_digest_runs_status_eligibleAt_idx" ON "notification_digest_runs"("status", "eligibleAt");
CREATE UNIQUE INDEX IF NOT EXISTS "notification_digest_runs_one_running" ON "notification_digest_runs"("status") WHERE "status" = 'RUNNING';

CREATE TABLE IF NOT EXISTS "notification_digest_items" (
    "id" TEXT NOT NULL,
    "ledgerId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "recipientUserId" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "intervalDays" INTEGER NOT NULL,
    "expiryLifecycle" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "outboxId" TEXT,
    "cancelReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "settledAt" TIMESTAMP(3),

    CONSTRAINT "notification_digest_items_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "notification_digest_items_ledgerId_key" ON "notification_digest_items"("ledgerId");
CREATE INDEX IF NOT EXISTS "notification_digest_items_status_recipientUserId_idx" ON "notification_digest_items"("status", "recipientUserId");
CREATE INDEX IF NOT EXISTS "notification_digest_items_outboxId_idx" ON "notification_digest_items"("outboxId");
CREATE INDEX IF NOT EXISTS "notification_digest_items_runId_idx" ON "notification_digest_items"("runId");

CREATE TABLE IF NOT EXISTS "notification_subject_ledger" (
    "id" TEXT NOT NULL,
    "tenantKey" TEXT NOT NULL,
    "recipientUserId" TEXT NOT NULL,
    "subjectType" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "lifecycle" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "interval" INTEGER NOT NULL,
    "channel" TEXT NOT NULL,
    "outboxId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_subject_ledger_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "notification_subject_ledger_key" ON "notification_subject_ledger"("tenantKey", "recipientUserId", "subjectType", "subjectId", "lifecycle", "eventType", "interval", "channel");
CREATE INDEX IF NOT EXISTS "notification_subject_ledger_subjectType_subjectId_idx" ON "notification_subject_ledger"("subjectType", "subjectId");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notification_digest_runs_state_chk') THEN
    ALTER TABLE "notification_digest_runs" ADD CONSTRAINT "notification_digest_runs_state_chk" CHECK (
      "status" IN ('PENDING', 'RUNNING', 'COMPLETED', 'FAILED')
      AND "phase" IN ('SCAN', 'FLUSH', 'DONE')
      AND "slotKey" ~ '^SCHEDULED:[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      AND "eligibleAt" >= "scheduledFor"
      AND "attemptCount" >= 0
      AND (("status" = 'RUNNING') = ("claimToken" IS NOT NULL))
      AND (("claimToken" IS NULL) = ("claimedAt" IS NULL))
      AND (("claimToken" IS NULL) = ("leaseUntil" IS NULL))
      AND (("status" = 'COMPLETED') = ("phase" = 'DONE' AND "completedAt" IS NOT NULL)));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notification_digest_items_state_chk') THEN
    ALTER TABLE "notification_digest_items" ADD CONSTRAINT "notification_digest_items_state_chk" CHECK (
      "status" IN ('PENDING', 'QUEUED', 'SENT', 'CANCELLED', 'FAILED')
      AND "eventType" IN ('DOCUMENT_EXPIRING_SOON', 'DOCUMENT_EXPIRED', 'DOCUMENT_REJECTED')
      AND "intervalDays" >= 0
      AND ("status" NOT IN ('QUEUED', 'SENT') OR "outboxId" IS NOT NULL)
      AND (("status" IN ('SENT', 'CANCELLED', 'FAILED')) = ("settledAt" IS NOT NULL))
      AND ("status" <> 'CANCELLED' OR "cancelReason" IS NOT NULL));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notification_digest_items_ledgerId_fkey') THEN
    ALTER TABLE "notification_digest_items" ADD CONSTRAINT "notification_digest_items_ledgerId_fkey"
      FOREIGN KEY ("ledgerId") REFERENCES "notification_dedup_ledger"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notification_digest_items_runId_fkey') THEN
    ALTER TABLE "notification_digest_items" ADD CONSTRAINT "notification_digest_items_runId_fkey"
      FOREIGN KEY ("runId") REFERENCES "notification_digest_runs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notification_subject_ledger_chk') THEN
    ALTER TABLE "notification_subject_ledger" ADD CONSTRAINT "notification_subject_ledger_chk" CHECK (
      "channel" IN ('IN_APP', 'EMAIL')
      AND "subjectType" IN ('CONTRACT', 'WORKFLOW_PROGRESS', 'NOTE_REMINDER', 'APPOINTMENT_REMINDER')
      AND "interval" >= 0
      AND length("subjectId") > 0 AND length("lifecycle") > 0
      AND ("outboxId" IS NULL OR "channel" = 'EMAIL'));
  END IF;
END $$;

DO $$
DECLARE bad text; def text;
BEGIN
  SELECT indexdef INTO def FROM pg_indexes WHERE schemaname = current_schema() AND indexname = 'notification_digest_runs_one_running';
  IF def IS NULL OR def NOT LIKE 'CREATE UNIQUE INDEX%' OR def NOT LIKE '%WHERE (status = ''RUNNING''::text)%' THEN
    RAISE EXCEPTION 'P6-1: notification_digest_runs_one_running has another definition: %', def;
  END IF;
  SELECT indexdef INTO def FROM pg_indexes WHERE schemaname = current_schema() AND indexname = 'notification_subject_ledger_key';
  IF def IS NULL OR def NOT LIKE 'CREATE UNIQUE INDEX%' OR regexp_replace(def, '^.* USING btree ', '') <> '("tenantKey", "recipientUserId", "subjectType", "subjectId", lifecycle, "eventType", "interval", channel)' THEN
    RAISE EXCEPTION 'P6-1: notification_subject_ledger_key has another definition: %', def;
  END IF;
  SELECT indexdef INTO def FROM pg_indexes WHERE schemaname = current_schema() AND indexname = 'notification_digest_items_ledgerId_key';
  IF def IS NULL OR def NOT LIKE 'CREATE UNIQUE INDEX%' THEN
    RAISE EXCEPTION 'P6-1: notification_digest_items_ledgerId_key missing or not unique: %', def;
  END IF;
  SELECT string_agg(table_name || '.' || column_name, ', ') INTO bad FROM information_schema.columns
   WHERE table_schema = current_schema()
     AND ((table_name = 'notification_digest_runs' AND column_name NOT IN ('id', 'slotKey', 'scheduledFor', 'eligibleAt', 'status', 'phase', 'scanCursor', 'flushCursor', 'claimToken', 'claimedAt', 'leaseUntil', 'attemptCount', 'counters', 'lastError', 'createdAt', 'startedAt', 'completedAt'))
       OR (table_name = 'notification_digest_items' AND column_name NOT IN ('id', 'ledgerId', 'runId', 'tenantId', 'recipientUserId', 'documentId', 'eventType', 'intervalDays', 'expiryLifecycle', 'status', 'outboxId', 'cancelReason', 'createdAt', 'settledAt'))
       OR (table_name = 'notification_subject_ledger' AND column_name NOT IN ('id', 'tenantKey', 'recipientUserId', 'subjectType', 'subjectId', 'lifecycle', 'eventType', 'interval', 'channel', 'outboxId', 'createdAt')));
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'P6-1: unexpected columns: %', bad; END IF;
END $$;

COMMIT;
