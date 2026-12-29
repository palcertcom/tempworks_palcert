-- AO-1 revision 2, synthetic qualification candidate. Run atomically by the lab.
-- Deliberately no fallback when an object already exists.
CREATE TABLE release_migration_history (
  id text PRIMARY KEY, "releaseId" text NOT NULL, "migrationName" text NOT NULL UNIQUE,
  "sqlSha256" text NOT NULL, "specSha256" text NOT NULL, "gateEvidenceSha256" text NOT NULL,
  "executedBy" text NOT NULL, "startedAt" timestamptz(6) NOT NULL, "finishedAt" timestamptz(6),
  status text NOT NULL CHECK (status IN ('APPLIED','FAILED')), "statementCount" integer NOT NULL
);
CREATE TABLE release_compatibility_epochs (
  epoch text PRIMARY KEY, "schemaReleaseId" text NOT NULL, "approvedBuildRevisions" text[] NOT NULL,
  "buildKinds" text[] NOT NULL, "manifestSha256" text NOT NULL, "approvedAt" timestamptz(6) NOT NULL,
  "approvedBy" text NOT NULL
);
CREATE TABLE release_control_events (
  id text PRIMARY KEY, epoch text NOT NULL, action text NOT NULL, actor text NOT NULL,
  "at" timestamptz(6) NOT NULL, "evidenceSha256" text, detail jsonb,
  FOREIGN KEY (epoch) REFERENCES release_compatibility_epochs(epoch) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE TABLE application_instances (
  "instanceId" uuid PRIMARY KEY, epoch text NOT NULL, "buildRevision" text NOT NULL,
  "buildKind" text NOT NULL CHECK ("buildKind" IN ('NEW','CRB')), "applicationName" text NOT NULL,
  "startedAt" timestamptz(6) NOT NULL, "lastSeenAt" timestamptz(6) NOT NULL, "stoppedAt" timestamptz(6),
  FOREIGN KEY (epoch) REFERENCES release_compatibility_epochs(epoch) ON DELETE RESTRICT ON UPDATE RESTRICT
);

-- The old reader must never see a private note or a deferred message.
CREATE TABLE private_profile_notes (
  id text PRIMARY KEY, "tenantId" text NOT NULL,
  "ownerType" text NOT NULL CHECK ("ownerType" IN ('EMPLOYEE','APPLICANT','CANDIDATE')),
  "ownerId" text NOT NULL, "authorId" text NOT NULL,
  visibility text NOT NULL CHECK (visibility IN ('AUTHOR','AUTHOR_AND_TENANT_ADMINS')),
  "text" text NOT NULL, category text, priority text, status text,
  "sourceType" text NOT NULL CHECK ("sourceType" IN ('PROFILE','WORKFLOW_STAGE')),
  "workflowProgressId" text, "workflowStageId" text, "workflowStageName" text, "sourceStageNoteId" text,
  "createdAt" timestamptz(6) NOT NULL, "updatedAt" timestamptz(6) NOT NULL,
  "deletedAt" timestamptz(6), "deletedById" text, UNIQUE (id, "tenantId")
);
CREATE TABLE private_profile_note_attachments (
  id text PRIMARY KEY, "noteId" text NOT NULL, "tenantId" text NOT NULL,
  "storageKey" text NOT NULL, "fileName" text NOT NULL, "mimeType" text NOT NULL,
  size integer NOT NULL, sha256 text NOT NULL, "createdAt" timestamptz(6) NOT NULL,
  "createdById" text NOT NULL, "deletedAt" timestamptz(6), "deletedById" text,
  FOREIGN KEY ("noteId","tenantId") REFERENCES private_profile_notes(id,"tenantId") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE TABLE private_profile_note_events (
  id text PRIMARY KEY, "noteId" text NOT NULL, "tenantId" text NOT NULL, action text NOT NULL,
  "actorId" text NOT NULL, "at" timestamptz(6) NOT NULL, "publishedProfileNoteId" text,
  FOREIGN KEY ("noteId","tenantId") REFERENCES private_profile_notes(id,"tenantId") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE TABLE employment_contract_termination_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), "contractId" uuid NOT NULL, "documentId" text NOT NULL,
  "tenantId" text NOT NULL, "linkedById" text NOT NULL, "linkedAt" timestamptz(6) NOT NULL,
  "unlinkedAt" timestamptz(6), "unlinkedById" text, "documentTypeNameSnapshot" text,
  "documentSha256Snapshot" text, "documentCreatedAtSnapshot" timestamptz(6)
);
CREATE UNIQUE INDEX termination_active_contract ON employment_contract_termination_links ("contractId") WHERE "unlinkedAt" IS NULL;
CREATE UNIQUE INDEX termination_active_document ON employment_contract_termination_links ("documentId") WHERE "unlinkedAt" IS NULL;

CREATE TABLE notification_email_deferrals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), "tenantId" text, "userId" text NOT NULL,
  email text NOT NULL, name text, locale text, "eventType" text NOT NULL, "eventClass" text,
  title text NOT NULL, message text NOT NULL, params jsonb, "relatedEntity" text, "relatedEntityId" text,
  "documentId" text, "notBefore" timestamptz(6) NOT NULL, reason text NOT NULL,
  "createdAt" timestamptz(6) NOT NULL, "releasedAt" timestamptz(6), "outboxId" uuid, "cancelledAt" timestamptz(6)
);
CREATE INDEX deferrals_due ON notification_email_deferrals ("notBefore") WHERE "releasedAt" IS NULL AND "cancelledAt" IS NULL;
CREATE TABLE vehicle_notifications (
  id text PRIMARY KEY, "tenantId" text NOT NULL, "vehicleId" text NOT NULL, "recipientUserId" text NOT NULL,
  "eventCode" text NOT NULL, title text NOT NULL, message text NOT NULL, priority integer,
  "dedupeKey" text NOT NULL UNIQUE, "readAt" timestamptz(6), "createdAt" timestamptz(6) NOT NULL
);

-- Storage only. No application activation or conversion of existing locks.
CREATE TABLE attendance_period_locks (
  id text PRIMARY KEY, scope text NOT NULL CHECK (scope IN ('TENANT','EMPLOYEE')),
  "tenantId" text NOT NULL, "employeeId" text, year integer NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  month integer NOT NULL CHECK (month BETWEEN 1 AND 12), "lockedById" text, "lockedAt" timestamptz(6) NOT NULL,
  reason text, "releasedAt" timestamptz(6), "releasedById" text, "createdAt" timestamptz(6) NOT NULL,
  CHECK ((scope='EMPLOYEE') = ("employeeId" IS NOT NULL))
);
CREATE UNIQUE INDEX active_lock_tenant ON attendance_period_locks ("tenantId",year,month) WHERE scope='TENANT' AND "releasedAt" IS NULL;
CREATE UNIQUE INDEX active_lock_employee ON attendance_period_locks ("employeeId",year,month) WHERE scope='EMPLOYEE' AND "releasedAt" IS NULL;
CREATE INDEX active_lock_month ON attendance_period_locks (year,month) WHERE "releasedAt" IS NULL;
CREATE TABLE attendance_period_lock_events (
  id text PRIMARY KEY, "lockId" text NOT NULL, action text NOT NULL CHECK (action IN ('LOCK','RELEASE')),
  "actorId" text, "at" timestamptz(6) NOT NULL, reason text,
  FOREIGN KEY ("lockId") REFERENCES attendance_period_locks(id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE TYPE "DocumentProcurementStatus" AS ENUM ('REQUESTED','APPLIED','IN_PROGRESS','RECEIVED','CANCELLED');

-- Reissue the hand-written feature tables only, with the revision 2 changes.

CREATE TABLE "role_permission_changes" (
    "id" TEXT NOT NULL,
    "roleId" TEXT NOT NULL,
    "roleName" TEXT NOT NULL,
    "permissionId" TEXT NOT NULL,
    "permissionName" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "previousState" TEXT NOT NULL,
    "newState" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "actorId" TEXT,
    "approvalRef" TEXT,
    "changeSetId" TEXT,
    "changeSetChecksum" TEXT,
    "releaseSha" TEXT,
    "scope" TEXT NOT NULL DEFAULT 'GLOBAL_ROLE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "role_permission_changes_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "role_permission_changes_role_permission_idx" ON "role_permission_changes"("roleId", "permissionId", "createdAt");
CREATE INDEX "role_permission_changes_changeSetId_idx" ON "role_permission_changes"("changeSetId");
ALTER TABLE "role_permission_changes" ADD CONSTRAINT "role_permission_changes_chk" CHECK (
      (("operation" = 'GRANT' AND "previousState" = 'ABSENT' AND "newState" = 'GRANTED')
        OR ("operation" = 'REVOKE' AND "previousState" = 'GRANTED' AND "newState" = 'ABSENT'))
      AND "source" IN ('FRESH_INSTALL', 'ROLE_INIT', 'ROLE_CREATE', 'ROLES_UI', 'CHANGE_SET', 'ROLE_HARD_DELETE')
      AND "scope" = 'GLOBAL_ROLE'
      AND length("roleName") BETWEEN 1 AND 200
      AND length("permissionName") BETWEEN 1 AND 200
      AND ("source" <> 'CHANGE_SET' OR ("approvalRef" IS NOT NULL AND "changeSetId" IS NOT NULL
           AND "changeSetChecksum" ~ '^[0-9a-f]{64}$' AND "releaseSha" ~ '^[0-9a-f]{40}$'))
      AND ("approvalRef" IS NULL OR length("approvalRef") BETWEEN 1 AND 200)
      AND ("changeSetId" IS NULL OR length("changeSetId") BETWEEN 1 AND 200));

CREATE TABLE "document_procurements" (
  "id"             TEXT NOT NULL,
  "tenantId"       TEXT NOT NULL,
  "ownerType"      "EntityType" NOT NULL,
  "ownerId"        TEXT NOT NULL,
  "documentTypeId" TEXT NOT NULL,
  "status"         "DocumentProcurementStatus" NOT NULL,
  "note"           TEXT,
  "createdById"    TEXT NOT NULL,
  "updatedById"    TEXT,
  "createdAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"      TIMESTAMP(3) NOT NULL,
  "documentTypeNameSnapshot" text,
  CONSTRAINT "document_procurements_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "document_procurements_ownerType_ownerId_documentTypeId_key"
  ON "document_procurements"("ownerType", "ownerId", "documentTypeId");
CREATE INDEX "document_procurements_tenantId_idx" ON "document_procurements"("tenantId");
ALTER TABLE "document_procurements" ADD CONSTRAINT "document_procurements_owner_type_chk"
      CHECK ("ownerType" IN ('APPLICANT'::"EntityType", 'EMPLOYEE'::"EntityType"));

CREATE TABLE "notification_dedup_ledger" (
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
CREATE UNIQUE INDEX "notification_dedup_ledger_key" ON "notification_dedup_ledger"("tenantKey", "recipientUserId", "documentId", "expiryLifecycle", "eventType", "intervalDays", "channel");
CREATE INDEX "notification_dedup_ledger_documentId_idx" ON "notification_dedup_ledger"("documentId");
ALTER TABLE "notification_dedup_ledger" ADD CONSTRAINT "notification_dedup_ledger_channel_chk" CHECK ("channel" IN ('IN_APP', 'EMAIL'));

CREATE TABLE "notification_digest_runs" (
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

CREATE TABLE "notification_digest_items" (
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

CREATE TABLE "notification_subject_ledger" (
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
CREATE UNIQUE INDEX "notification_digest_runs_slotKey_key" ON "notification_digest_runs"("slotKey");
CREATE INDEX "notification_digest_runs_status_eligibleAt_idx" ON "notification_digest_runs"("status", "eligibleAt");
CREATE UNIQUE INDEX "notification_digest_runs_one_running" ON "notification_digest_runs"("status") WHERE "status" = 'RUNNING';
CREATE UNIQUE INDEX "notification_digest_items_ledgerId_key" ON "notification_digest_items"("ledgerId");
CREATE INDEX "notification_digest_items_status_recipientUserId_idx" ON "notification_digest_items"("status", "recipientUserId");
CREATE INDEX "notification_digest_items_outboxId_idx" ON "notification_digest_items"("outboxId");
CREATE INDEX "notification_digest_items_runId_idx" ON "notification_digest_items"("runId");
CREATE UNIQUE INDEX "notification_subject_ledger_key" ON "notification_subject_ledger"("tenantKey", "recipientUserId", "subjectType", "subjectId", "lifecycle", "eventType", "interval", "channel");
CREATE INDEX "notification_subject_ledger_subjectType_subjectId_idx" ON "notification_subject_ledger"("subjectType", "subjectId");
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
ALTER TABLE "notification_digest_items" ADD CONSTRAINT "notification_digest_items_state_chk" CHECK (
      "status" IN ('PENDING', 'QUEUED', 'SENT', 'CANCELLED', 'FAILED')
      AND "eventType" IN ('DOCUMENT_EXPIRING_SOON', 'DOCUMENT_EXPIRED', 'DOCUMENT_REJECTED')
      AND "intervalDays" >= 0
      AND ("status" NOT IN ('QUEUED', 'SENT') OR "outboxId" IS NOT NULL)
      AND (("status" IN ('SENT', 'CANCELLED', 'FAILED')) = ("settledAt" IS NOT NULL))
      AND ("status" <> 'CANCELLED' OR "cancelReason" IS NOT NULL));
ALTER TABLE "notification_subject_ledger" ADD CONSTRAINT "notification_subject_ledger_chk" CHECK (
      "channel" IN ('IN_APP', 'EMAIL')
      AND "subjectType" IN ('CONTRACT', 'WORKFLOW_PROGRESS', 'NOTE_REMINDER', 'APPOINTMENT_REMINDER')
      AND "interval" >= 0
      AND length("subjectId") > 0 AND length("lifecycle") > 0
      AND ("outboxId" IS NULL OR "channel" = 'EMAIL'));

CREATE TABLE "document_requirement_refs" (
    "id" TEXT NOT NULL,
    "sourceKind" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "jobTypeId" TEXT,
    "jobAdId" TEXT,
    "stageTemplateId" TEXT,
    "documentTypeId" TEXT,
    "resolution" TEXT NOT NULL,
    "unresolvedKey" TEXT,
    "legacyValue" TEXT,
    "origin" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    "documentTypeNameSnapshot" text,
    CONSTRAINT "document_requirement_refs_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "document_requirement_refs_source_type_key" ON "document_requirement_refs"("sourceKind", "sourceId", "documentTypeId");
CREATE UNIQUE INDEX "document_requirement_refs_source_unresolved_key" ON "document_requirement_refs"("sourceKind", "sourceId", "unresolvedKey");
CREATE INDEX "document_requirement_refs_documentTypeId_idx" ON "document_requirement_refs"("documentTypeId");
ALTER TABLE "document_requirement_refs" ADD CONSTRAINT "document_requirement_refs_chk" CHECK (
      "sourceKind" IN ('JOB_TYPE', 'JOB_AD', 'STAGE_TEMPLATE')
      AND num_nonnulls("jobTypeId", "jobAdId", "stageTemplateId") = 1
      AND (("sourceKind" = 'JOB_TYPE') = ("jobTypeId" IS NOT NULL))
      AND (("sourceKind" = 'JOB_AD') = ("jobAdId" IS NOT NULL))
      AND (("sourceKind" = 'STAGE_TEMPLATE') = ("stageTemplateId" IS NOT NULL))
      AND "sourceId" = COALESCE("jobTypeId", "jobAdId", "stageTemplateId")
      AND "resolution" IN ('RESOLVED', 'TYPE_DELETED', 'UNRESOLVED', 'AMBIGUOUS', 'MALFORMED')
      AND (("resolution" IN ('RESOLVED', 'TYPE_DELETED')) = ("documentTypeId" IS NOT NULL))
      AND (("documentTypeId" IS NULL) = ("unresolvedKey" IS NOT NULL))
      AND ("unresolvedKey" IS NULL OR length("unresolvedKey") > 0)
      AND "origin" IN ('RECONCILIATION', 'CONFIGURATION')
      AND ("origin" = 'RECONCILIATION' OR ("resolution" = 'RESOLVED' AND "legacyValue" IS NULL))
      AND ("origin" = 'CONFIGURATION' OR "legacyValue" IS NOT NULL)
      AND "position" >= 0);

CREATE TABLE "profile_note_reminders" (
    "id" TEXT NOT NULL,
    "noteId" TEXT,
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

    "privateNoteId" text,
    CONSTRAINT "profile_note_reminders_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "profile_note_reminder_events" (
    "id" TEXT NOT NULL,
    "reminderId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actorId" TEXT,
    "version" INTEGER NOT NULL,
    "details" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "profile_note_reminder_events_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "profile_note_reminders_status_remindAt_idx" ON "profile_note_reminders"("status", "remindAt");
CREATE INDEX "profile_note_reminders_noteId_idx" ON "profile_note_reminders"("noteId");
CREATE INDEX "profile_note_reminders_assigneeId_status_idx" ON "profile_note_reminders"("assigneeId", "status");
CREATE INDEX "profile_note_reminders_tenantId_idx" ON "profile_note_reminders"("tenantId");
CREATE INDEX "profile_note_reminder_events_reminderId_createdAt_idx" ON "profile_note_reminder_events"("reminderId", "createdAt");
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
ALTER TABLE "profile_note_reminder_events" ADD CONSTRAINT "profile_note_reminder_events_chk" CHECK (
      "action" IN ('CREATED', 'RESCHEDULED', 'REASSIGNED', 'COMPLETED', 'CANCELLED', 'DISPATCHED', 'SUPPRESSED')
      AND "version" >= 1);

CREATE TABLE "appointments" (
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

    "subjectRefSnapshot" text,
    CONSTRAINT "appointments_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "appointment_events" (
    "id" TEXT NOT NULL,
    "appointmentId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actorId" TEXT,
    "version" INTEGER NOT NULL,
    "details" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "appointment_events_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "appointments_tenantId_startsAt_idx" ON "appointments"("tenantId", "startsAt");
CREATE INDEX "appointments_applicantId_idx" ON "appointments"("applicantId");
CREATE INDEX "appointments_employeeId_idx" ON "appointments"("employeeId");
CREATE INDEX "appointments_responsibleUserId_status_idx" ON "appointments"("responsibleUserId", "status");
CREATE INDEX "appointments_status_reminderAt_idx" ON "appointments"("status", "reminderAt");
CREATE UNIQUE INDEX "appointments_idempotency_key" ON "appointments"("tenantId", "createdById", "idempotencyKey") WHERE "idempotencyKey" IS NOT NULL;
CREATE INDEX "appointment_events_appointmentId_createdAt_idx" ON "appointment_events"("appointmentId", "createdAt");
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
ALTER TABLE "appointment_events" ADD CONSTRAINT "appointment_events_chk" CHECK (
      "action" IN ('CREATED', 'UPDATED', 'RESCHEDULED', 'REASSIGNED', 'COMPLETED', 'CANCELLED', 'CONVERTED', 'REMINDER_DISPATCHED', 'REMINDER_SUPPRESSED')
      AND "version" >= 1);

CREATE TABLE "financial_batches" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "transactionType" TEXT NOT NULL,
    "transactionDate" TIMESTAMP(3) NOT NULL,
    "currency" TEXT NOT NULL,
    "amountPerEmployee" DECIMAL(10,2) NOT NULL,
    "employeeCount" INTEGER NOT NULL,
    "totalAmount" DECIMAL(14,2) NOT NULL,
    "description" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "financial_batches_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "financial_batches_idempotency_key" ON "financial_batches"("actorId", "idempotencyKey");
CREATE INDEX "financial_batches_tenantId_createdAt_idx" ON "financial_batches"("tenantId", "createdAt");
ALTER TABLE "financial_batches" ADD CONSTRAINT "financial_batches_chk" CHECK (
      length("idempotencyKey") BETWEEN 8 AND 100
      AND "requestHash" ~ '^[0-9a-f]{64}$'
      AND length("transactionType") BETWEEN 1 AND 200
      AND "currency" ~ '^[A-Z]{3}$'
      AND "amountPerEmployee" > 0
      AND "employeeCount" >= 1
      AND "totalAmount" = "amountPerEmployee" * "employeeCount"
      AND ("description" IS NULL OR length("description") <= 500));

ALTER TABLE "profile_note_reminders" ADD CONSTRAINT reminder_exactly_one_note
  CHECK (num_nonnulls("noteId","privateNoteId") = 1);
ALTER TABLE "profile_note_reminders" ADD CONSTRAINT "profile_note_reminders_privateNoteId_fkey"
  FOREIGN KEY ("privateNoteId","tenantId") REFERENCES private_profile_notes(id,"tenantId") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "profile_note_reminder_events" ADD CONSTRAINT "profile_note_reminder_events_reminderId_fkey"
  FOREIGN KEY ("reminderId") REFERENCES profile_note_reminders(id) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "appointment_events" ADD CONSTRAINT "appointment_events_appointmentId_fkey"
  FOREIGN KEY ("appointmentId") REFERENCES appointments(id) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "notification_digest_items" ADD CONSTRAINT "notification_digest_items_ledgerId_fkey"
  FOREIGN KEY ("ledgerId") REFERENCES notification_dedup_ledger(id) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "notification_digest_items" ADD CONSTRAINT "notification_digest_items_runId_fkey"
  FOREIGN KEY ("runId") REFERENCES notification_digest_runs(id) ON DELETE RESTRICT ON UPDATE RESTRICT;
