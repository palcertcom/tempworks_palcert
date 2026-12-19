-- Phase 6 Package C — TW-019 note reminders (P6-SCHEMA: "note reminders",
-- "idempotency for the new features"; BD-34).
--
-- profile_note_reminders (new) — one reminder of ONE unified profile note
-- (profile_notes) for ONE responsible assignee at ONE scheduled instant:
--   * noteId        the parent note (RESTRICT: notes are only ever
--                   soft-deleted; a reminder never outlives its note row);
--   * tenantId      the authoritative tenant (the note owner's tenant when
--                   the reminder was created; RESTRICT);
--   * assigneeId    the responsible user (RESTRICT);
--   * remindAt      the unambiguous scheduled instant (UTC);
--     localDate / localTime / timeZone  what the user entered
--                   (Europe/Bratislava), for display and audit;
--   * status        SCHEDULED | COMPLETED | CANCELLED (no recurrence, no
--                   reopening, no escalation);
--   * version       incremented by every reschedule / reassignment: the
--                   delivery identity is (reminder, version), so a delivery
--                   queued for an older version is never sent;
--   * dispatchedVersion / deliveredAt / suppressedAt / suppressedReason
--                   the delivery state of the current version: dispatched
--                   once to the notification engine, or suppressed with the
--                   reason (assignee lost access, note deleted, …);
--   * created / updated / completed / cancelled attribution.
-- Rows are never deleted.
--
-- profile_note_reminder_events (new) — append-only history of a reminder
-- (created, rescheduled, reassigned, completed, cancelled, dispatched,
-- suppressed) with the actor, the version and safe details (no note text).
--
-- Duplicate prevention of deliveries uses the existing
-- notification_subject_ledger (subject NOTE_REMINDER, lifecycle "v<version>").
--
-- Additive only; idempotent; one transaction; verifies its objects. Never
-- run at start-up. No data is written.
BEGIN;

CREATE TABLE IF NOT EXISTS "profile_note_reminders" (
    "id" TEXT NOT NULL,
    "noteId" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "assigneeId" TEXT NOT NULL,
    "remindAt" TIMESTAMP(3) NOT NULL,
    "localDate" TEXT NOT NULL,
    "localTime" TEXT NOT NULL,
    "timeZone" TEXT NOT NULL DEFAULT 'Europe/Bratislava',
    "status" TEXT NOT NULL DEFAULT 'SCHEDULED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "dispatchedVersion" INTEGER,
    "deliveredAt" TIMESTAMP(3),
    "suppressedAt" TIMESTAMP(3),
    "suppressedReason" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedById" TEXT,
    "completedAt" TIMESTAMP(3),
    "cancelledById" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "cancelReason" TEXT,

    CONSTRAINT "profile_note_reminders_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "profile_note_reminders_status_remindAt_idx" ON "profile_note_reminders"("status", "remindAt");
CREATE INDEX IF NOT EXISTS "profile_note_reminders_noteId_idx" ON "profile_note_reminders"("noteId");
CREATE INDEX IF NOT EXISTS "profile_note_reminders_assigneeId_status_idx" ON "profile_note_reminders"("assigneeId", "status");
CREATE INDEX IF NOT EXISTS "profile_note_reminders_tenantId_idx" ON "profile_note_reminders"("tenantId");

CREATE TABLE IF NOT EXISTS "profile_note_reminder_events" (
    "id" TEXT NOT NULL,
    "reminderId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actorId" TEXT,
    "version" INTEGER NOT NULL,
    "details" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "profile_note_reminder_events_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "profile_note_reminder_events_reminderId_createdAt_idx" ON "profile_note_reminder_events"("reminderId", "createdAt");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profile_note_reminders_chk') THEN
    ALTER TABLE "profile_note_reminders" ADD CONSTRAINT "profile_note_reminders_chk" CHECK (
      "status" IN ('SCHEDULED', 'COMPLETED', 'CANCELLED')
      AND "version" >= 1
      AND ("dispatchedVersion" IS NULL OR ("dispatchedVersion" >= 1 AND "dispatchedVersion" <= "version"))
      AND (("status" = 'COMPLETED') = ("completedAt" IS NOT NULL AND "completedById" IS NOT NULL))
      AND (("status" = 'CANCELLED') = ("cancelledAt" IS NOT NULL AND "cancelledById" IS NOT NULL))
      AND ("status" = 'CANCELLED' OR "cancelReason" IS NULL)
      AND ("cancelReason" IS NULL OR length("cancelReason") <= 500)
      AND (("suppressedAt" IS NULL) = ("suppressedReason" IS NULL))
      AND "localDate" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      AND "localTime" ~ '^[0-9]{2}:[0-9]{2}$'
      AND "timeZone" = 'Europe/Bratislava');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profile_note_reminder_events_chk') THEN
    ALTER TABLE "profile_note_reminder_events" ADD CONSTRAINT "profile_note_reminder_events_chk" CHECK (
      "action" IN ('CREATED', 'RESCHEDULED', 'REASSIGNED', 'COMPLETED', 'CANCELLED', 'DISPATCHED', 'SUPPRESSED')
      AND "version" >= 1);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profile_note_reminders_noteId_fkey') THEN
    ALTER TABLE "profile_note_reminders" ADD CONSTRAINT "profile_note_reminders_noteId_fkey"
      FOREIGN KEY ("noteId") REFERENCES "profile_notes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profile_note_reminders_tenantId_fkey') THEN
    ALTER TABLE "profile_note_reminders" ADD CONSTRAINT "profile_note_reminders_tenantId_fkey"
      FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profile_note_reminders_assigneeId_fkey') THEN
    ALTER TABLE "profile_note_reminders" ADD CONSTRAINT "profile_note_reminders_assigneeId_fkey"
      FOREIGN KEY ("assigneeId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profile_note_reminders_createdById_fkey') THEN
    ALTER TABLE "profile_note_reminders" ADD CONSTRAINT "profile_note_reminders_createdById_fkey"
      FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profile_note_reminder_events_reminderId_fkey') THEN
    ALTER TABLE "profile_note_reminder_events" ADD CONSTRAINT "profile_note_reminder_events_reminderId_fkey"
      FOREIGN KEY ("reminderId") REFERENCES "profile_note_reminders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
DECLARE n int;
BEGIN
  SELECT count(*) INTO n FROM pg_constraint WHERE contype = 'f' AND confdeltype = 'r' AND conname IN (
    'profile_note_reminders_noteId_fkey', 'profile_note_reminders_tenantId_fkey', 'profile_note_reminders_assigneeId_fkey',
    'profile_note_reminders_createdById_fkey', 'profile_note_reminder_events_reminderId_fkey');
  IF n <> 5 THEN RAISE EXCEPTION 'P6-3: expected 5 ON DELETE RESTRICT foreign keys, found %', n; END IF;
  SELECT count(*) INTO n FROM pg_constraint WHERE contype = 'c' AND conname IN ('profile_note_reminders_chk', 'profile_note_reminder_events_chk');
  IF n <> 2 THEN RAISE EXCEPTION 'P6-3: expected 2 check constraints, found %', n; END IF;
  SELECT count(*) INTO n FROM pg_indexes WHERE schemaname = current_schema() AND indexname IN (
    'profile_note_reminders_status_remindAt_idx', 'profile_note_reminders_noteId_idx', 'profile_note_reminders_assigneeId_status_idx',
    'profile_note_reminders_tenantId_idx', 'profile_note_reminder_events_reminderId_createdAt_idx');
  IF n <> 5 THEN RAISE EXCEPTION 'P6-3: expected 5 indexes, found %', n; END IF;
END $$;

COMMIT;
