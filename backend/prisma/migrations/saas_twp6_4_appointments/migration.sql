-- Phase 6 Package D — TW-020 appointments (P6-SCHEMA: "appointments and
-- their reminders", "idempotency for the new features"; BD-35).
--
-- No appointment structure exists (only visas.appointmentDate, which is kept
-- untouched and is never synchronized). One new table for the appointment,
-- one append-only history table:
--
-- appointments — one appointment of ONE person (applicant / candidate or
-- employee; no separate person identity):
--   * ownerType      APPLICANT | EMPLOYEE (a candidate is an applicant tier);
--     applicantId    the applicant / candidate (RESTRICT); kept after a
--                    conversion as the original lifecycle provenance;
--     employeeId     the employee (RESTRICT), set at creation for an
--                    employee or by the atomic candidate → employee
--                    conversion (convertedAt);
--   * tenantId       the authoritative tenant (the person's tenant; RESTRICT);
--   * type / typeDetail   the appointment type (a code from the application's
--                    list; the catalog is a pending business decision, so the
--                    database only bounds its shape) and an optional detail;
--   * startsAt       the unambiguous instant (UTC); localDate / localTime /
--                    timeZone what the user entered (Europe/Bratislava);
--   * location, notes, responsibleUserId (RESTRICT);
--   * status         SCHEDULED | COMPLETED | CANCELLED (no recurrence, no
--                    reopening);
--   * version        optimistic concurrency, +1 on every change;
--   * reminder*      ONE optional, explicitly entered reminder (no automatic
--                    offset): its instant and entered local values, its
--                    delivery version (raised whenever the reminder time, the
--                    appointment time or the responsible user changes, so a
--                    delivery queued for an older schedule is never sent) and
--                    the delivery state of that version;
--   * idempotencyKey the client's submission key: a retried or concurrent
--                    duplicate submission of one user in one tenant creates
--                    ONE appointment (partial unique index);
--   * created / updated / completed / cancelled attribution.
-- Rows are never deleted (cancellation is a state).
--
-- appointment_events — append-only history (created, updated, rescheduled,
-- reassigned, completed, cancelled, converted, reminder dispatched /
-- suppressed) with actor, version and safe details.
--
-- Additive only; idempotent; one transaction; verifies its objects. Never
-- run at start-up. No data is written.
BEGIN;

CREATE TABLE IF NOT EXISTS "appointments" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "ownerType" TEXT NOT NULL,
    "applicantId" TEXT,
    "employeeId" TEXT,
    "type" TEXT NOT NULL,
    "typeDetail" TEXT,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "localDate" TEXT NOT NULL,
    "localTime" TEXT NOT NULL,
    "timeZone" TEXT NOT NULL DEFAULT 'Europe/Bratislava',
    "location" TEXT,
    "notes" TEXT,
    "responsibleUserId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'SCHEDULED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "reminderAt" TIMESTAMP(3),
    "reminderLocalDate" TEXT,
    "reminderLocalTime" TEXT,
    "reminderVersion" INTEGER NOT NULL DEFAULT 1,
    "reminderDispatchedVersion" INTEGER,
    "reminderDeliveredAt" TIMESTAMP(3),
    "reminderSuppressedAt" TIMESTAMP(3),
    "reminderSuppressedReason" TEXT,
    "idempotencyKey" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedById" TEXT,
    "completedAt" TIMESTAMP(3),
    "cancelledById" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "cancelReason" TEXT,
    "convertedAt" TIMESTAMP(3),

    CONSTRAINT "appointments_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "appointments_tenantId_startsAt_idx" ON "appointments"("tenantId", "startsAt");
CREATE INDEX IF NOT EXISTS "appointments_applicantId_idx" ON "appointments"("applicantId");
CREATE INDEX IF NOT EXISTS "appointments_employeeId_idx" ON "appointments"("employeeId");
CREATE INDEX IF NOT EXISTS "appointments_responsibleUserId_status_idx" ON "appointments"("responsibleUserId", "status");
CREATE INDEX IF NOT EXISTS "appointments_status_reminderAt_idx" ON "appointments"("status", "reminderAt");
CREATE UNIQUE INDEX IF NOT EXISTS "appointments_idempotency_key" ON "appointments"("tenantId", "createdById", "idempotencyKey") WHERE "idempotencyKey" IS NOT NULL;

CREATE TABLE IF NOT EXISTS "appointment_events" (
    "id" TEXT NOT NULL,
    "appointmentId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actorId" TEXT,
    "version" INTEGER NOT NULL,
    "details" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "appointment_events_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "appointment_events_appointmentId_createdAt_idx" ON "appointment_events"("appointmentId", "createdAt");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'appointments_chk') THEN
    ALTER TABLE "appointments" ADD CONSTRAINT "appointments_chk" CHECK (
      (("ownerType" = 'APPLICANT' AND "applicantId" IS NOT NULL AND "employeeId" IS NULL AND "convertedAt" IS NULL)
        OR ("ownerType" = 'EMPLOYEE' AND "employeeId" IS NOT NULL AND ("convertedAt" IS NULL OR "applicantId" IS NOT NULL)))
      AND "type" ~ '^[A-Z][A-Z_]{1,39}$'
      AND ("typeDetail" IS NULL OR length("typeDetail") <= 120)
      AND ("location" IS NULL OR length("location") <= 200)
      AND ("notes" IS NULL OR length("notes") <= 2000)
      AND "status" IN ('SCHEDULED', 'COMPLETED', 'CANCELLED')
      AND "version" >= 1
      AND (("status" = 'COMPLETED') = ("completedAt" IS NOT NULL AND "completedById" IS NOT NULL))
      AND (("status" = 'CANCELLED') = ("cancelledAt" IS NOT NULL AND "cancelledById" IS NOT NULL))
      AND ("status" = 'CANCELLED' OR "cancelReason" IS NULL)
      AND ("cancelReason" IS NULL OR length("cancelReason") <= 500)
      AND "localDate" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      AND "localTime" ~ '^[0-9]{2}:[0-9]{2}$'
      AND "timeZone" = 'Europe/Bratislava'
      AND (("reminderAt" IS NULL) = ("reminderLocalDate" IS NULL) AND ("reminderAt" IS NULL) = ("reminderLocalTime" IS NULL))
      AND ("reminderLocalDate" IS NULL OR "reminderLocalDate" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
      AND ("reminderLocalTime" IS NULL OR "reminderLocalTime" ~ '^[0-9]{2}:[0-9]{2}$')
      AND ("reminderAt" IS NULL OR "reminderAt" <= "startsAt")
      AND "reminderVersion" >= 1
      AND ("reminderDispatchedVersion" IS NULL OR ("reminderDispatchedVersion" >= 1 AND "reminderDispatchedVersion" <= "reminderVersion"))
      AND (("reminderSuppressedAt" IS NULL) = ("reminderSuppressedReason" IS NULL))
      AND ("idempotencyKey" IS NULL OR length("idempotencyKey") BETWEEN 8 AND 100));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'appointment_events_chk') THEN
    ALTER TABLE "appointment_events" ADD CONSTRAINT "appointment_events_chk" CHECK (
      "action" IN ('CREATED', 'UPDATED', 'RESCHEDULED', 'REASSIGNED', 'COMPLETED', 'CANCELLED', 'CONVERTED', 'REMINDER_DISPATCHED', 'REMINDER_SUPPRESSED')
      AND "version" >= 1);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'appointments_tenantId_fkey') THEN
    ALTER TABLE "appointments" ADD CONSTRAINT "appointments_tenantId_fkey"
      FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'appointments_applicantId_fkey') THEN
    ALTER TABLE "appointments" ADD CONSTRAINT "appointments_applicantId_fkey"
      FOREIGN KEY ("applicantId") REFERENCES "applicants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'appointments_employeeId_fkey') THEN
    ALTER TABLE "appointments" ADD CONSTRAINT "appointments_employeeId_fkey"
      FOREIGN KEY ("employeeId") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'appointments_responsibleUserId_fkey') THEN
    ALTER TABLE "appointments" ADD CONSTRAINT "appointments_responsibleUserId_fkey"
      FOREIGN KEY ("responsibleUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'appointments_createdById_fkey') THEN
    ALTER TABLE "appointments" ADD CONSTRAINT "appointments_createdById_fkey"
      FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'appointment_events_appointmentId_fkey') THEN
    ALTER TABLE "appointment_events" ADD CONSTRAINT "appointment_events_appointmentId_fkey"
      FOREIGN KEY ("appointmentId") REFERENCES "appointments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
DECLARE n int;
BEGIN
  SELECT count(*) INTO n FROM pg_constraint WHERE contype = 'f' AND confdeltype = 'r' AND conname IN (
    'appointments_tenantId_fkey', 'appointments_applicantId_fkey', 'appointments_employeeId_fkey',
    'appointments_responsibleUserId_fkey', 'appointments_createdById_fkey', 'appointment_events_appointmentId_fkey');
  IF n <> 6 THEN RAISE EXCEPTION 'P6-4: expected 6 ON DELETE RESTRICT foreign keys, found %', n; END IF;
  SELECT count(*) INTO n FROM pg_constraint WHERE contype = 'c' AND conname IN ('appointments_chk', 'appointment_events_chk');
  IF n <> 2 THEN RAISE EXCEPTION 'P6-4: expected 2 check constraints, found %', n; END IF;
  SELECT count(*) INTO n FROM pg_indexes WHERE schemaname = current_schema() AND indexname IN (
    'appointments_tenantId_startsAt_idx', 'appointments_applicantId_idx', 'appointments_employeeId_idx',
    'appointments_responsibleUserId_status_idx', 'appointments_status_reminderAt_idx', 'appointments_idempotency_key',
    'appointment_events_appointmentId_createdAt_idx');
  IF n <> 7 THEN RAISE EXCEPTION 'P6-4: expected 7 indexes, found %', n; END IF;
END $$;

COMMIT;
