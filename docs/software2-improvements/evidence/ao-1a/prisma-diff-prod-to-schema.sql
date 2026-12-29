-- CreateEnum
CREATE TYPE "DocumentProcurementStatus" AS ENUM ('REQUESTED', 'APPLIED', 'IN_PROGRESS', 'RECEIVED', 'CANCELLED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "NotificationType" ADD VALUE 'VEHICLE_MOT_EXPIRING';
ALTER TYPE "NotificationType" ADD VALUE 'VEHICLE_TAX_EXPIRING';
ALTER TYPE "NotificationType" ADD VALUE 'VEHICLE_INSURANCE_EXPIRING';
ALTER TYPE "NotificationType" ADD VALUE 'VEHICLE_REGISTRATION_EXPIRING';
ALTER TYPE "NotificationType" ADD VALUE 'VEHICLE_TACHOGRAPH_EXPIRING';
ALTER TYPE "NotificationType" ADD VALUE 'VEHICLE_ATP_EXPIRING';
ALTER TYPE "NotificationType" ADD VALUE 'VEHICLE_PRESSURE_TEST_DUE';
ALTER TYPE "NotificationType" ADD VALUE 'VEHICLE_SERVICE_DUE';
ALTER TYPE "NotificationType" ADD VALUE 'VEHICLE_SERVICE_OVERDUE';

-- DropForeignKey
ALTER TABLE "activation_tokens" DROP CONSTRAINT "activation_tokens_userId_fkey";

-- DropForeignKey
ALTER TABLE "agency_permission_overrides" DROP CONSTRAINT "agency_permission_overrides_agencyId_fkey";

-- DropForeignKey
ALTER TABLE "agency_user_permissions" DROP CONSTRAINT "agency_user_permissions_userId_fkey";

-- DropForeignKey
ALTER TABLE "applicants" DROP CONSTRAINT "applicants_createdById_fkey";

-- DropForeignKey
ALTER TABLE "application_drafts" DROP CONSTRAINT "application_drafts_createdbyid_fkey";

-- DropForeignKey
ALTER TABLE "attendance_locked_periods" DROP CONSTRAINT "attendance_locked_periods_lockedById_fkey";

-- DropForeignKey
ALTER TABLE "candidate_delete_requests" DROP CONSTRAINT "candidate_delete_requests_candidateId_fkey";

-- DropForeignKey
ALTER TABLE "candidate_delete_requests" DROP CONSTRAINT "candidate_delete_requests_requestedById_fkey";

-- DropForeignKey
ALTER TABLE "candidate_delete_requests" DROP CONSTRAINT "candidate_delete_requests_reviewedById_fkey";

-- DropForeignKey
ALTER TABLE "employee_agency_access" DROP CONSTRAINT "employee_agency_access_agencyId_fkey";

-- DropForeignKey
ALTER TABLE "employee_agency_access" DROP CONSTRAINT "employee_agency_access_employeeId_fkey";

-- DropForeignKey
ALTER TABLE "employee_agency_access" DROP CONSTRAINT "employee_agency_access_grantedById_fkey";

-- DropForeignKey
ALTER TABLE "employee_work_history" DROP CONSTRAINT "employee_work_history_approvedById_fkey";

-- DropForeignKey
ALTER TABLE "employee_work_history" DROP CONSTRAINT "employee_work_history_createdById_fkey";

-- DropForeignKey
ALTER TABLE "employee_work_history" DROP CONSTRAINT "employee_work_history_employeeId_fkey";

-- DropForeignKey
ALTER TABLE "employee_work_history_attachments" DROP CONSTRAINT "employee_work_history_attachments_uploadedById_fkey";

-- DropForeignKey
ALTER TABLE "employee_work_history_attachments" DROP CONSTRAINT "employee_work_history_attachments_workHistoryId_fkey";

-- DropForeignKey
ALTER TABLE "employees" DROP CONSTRAINT "employees_createdById_fkey";

-- DropForeignKey
ALTER TABLE "employees" DROP CONSTRAINT "employees_jobTypeId_fkey";

-- DropForeignKey
ALTER TABLE "financial_record_deductions" DROP CONSTRAINT "financial_record_deductions_financialRecordId_fkey";

-- DropForeignKey
ALTER TABLE "maintenance_record_attachments" DROP CONSTRAINT "maintenance_record_attachments_maintenanceRecordId_fkey";

-- DropForeignKey
ALTER TABLE "maintenance_record_attachments" DROP CONSTRAINT "maintenance_record_attachments_uploadedById_fkey";

-- DropForeignKey
ALTER TABLE "maintenance_record_spare_parts" DROP CONSTRAINT "maintenance_spare_parts_record_fkey";

-- DropForeignKey
ALTER TABLE "maintenance_records" DROP CONSTRAINT "maintenance_records_approvedById_fkey";

-- DropForeignKey
ALTER TABLE "maintenance_records" DROP CONSTRAINT "maintenance_records_createdBy_fkey";

-- DropForeignKey
ALTER TABLE "maintenance_records" DROP CONSTRAINT "maintenance_records_driverId_fkey";

-- DropForeignKey
ALTER TABLE "maintenance_records" DROP CONSTRAINT "maintenance_records_dropOffDriverId_fkey";

-- DropForeignKey
ALTER TABLE "maintenance_records" DROP CONSTRAINT "maintenance_records_pickUpDriverId_fkey";

-- DropForeignKey
ALTER TABLE "maintenance_records" DROP CONSTRAINT "maintenance_records_type_fkey";

-- DropForeignKey
ALTER TABLE "maintenance_records" DROP CONSTRAINT "maintenance_records_updatedBy_fkey";

-- DropForeignKey
ALTER TABLE "maintenance_records" DROP CONSTRAINT "maintenance_records_vehicle_fkey";

-- DropForeignKey
ALTER TABLE "maintenance_records" DROP CONSTRAINT "maintenance_records_workshop_fkey";

-- DropForeignKey
ALTER TABLE "notification_preferences" DROP CONSTRAINT "notification_preferences_userId_fkey";

-- DropForeignKey
ALTER TABLE "password_reset_tokens" DROP CONSTRAINT "password_reset_tokens_userId_fkey";

-- DropForeignKey
ALTER TABLE "profile_note_attachments" DROP CONSTRAINT "profile_note_attachments_noteId_fkey";

-- DropForeignKey
ALTER TABLE "profile_notes" DROP CONSTRAINT "profile_notes_createdById_fkey";

-- DropForeignKey
ALTER TABLE "profile_notes" DROP CONSTRAINT "profile_notes_updatedById_fkey";

-- DropForeignKey
ALTER TABLE "report_shares" DROP CONSTRAINT "report_shares_reportId_fkey";

-- DropForeignKey
ALTER TABLE "two_factor_challenges" DROP CONSTRAINT "two_factor_challenges_userId_fkey";

-- DropForeignKey
ALTER TABLE "vehicle_documents" DROP CONSTRAINT "vehicle_documents_uploader_fkey";

-- DropForeignKey
ALTER TABLE "vehicle_documents" DROP CONSTRAINT "vehicle_documents_vehicle_fkey";

-- DropForeignKey
ALTER TABLE "vehicle_driver_assignments" DROP CONSTRAINT "vehicle_driver_assignments_employee_fkey";

-- DropForeignKey
ALTER TABLE "vehicle_driver_assignments" DROP CONSTRAINT "vehicle_driver_assignments_vehicle_fkey";

-- DropForeignKey
ALTER TABLE "vehicles" DROP CONSTRAINT "vehicles_agencyId_fkey";

-- DropForeignKey
ALTER TABLE "vehicles" DROP CONSTRAINT "vehicles_createdById_fkey";

-- DropForeignKey
ALTER TABLE "vehicles" DROP CONSTRAINT "vehicles_updatedById_fkey";

-- DropIndex
DROP INDEX "applicants_ownerUserId_idx";

-- DropIndex
DROP INDEX "idx_applicants_approval_status";

-- DropIndex
DROP INDEX "attendance_locked_periods_tenant_year_month_key";

-- DropIndex
DROP INDEX "attendance_locked_periods_year_month_key";

-- DropIndex
DROP INDEX "employees_jobTypeId_idx";

-- DropIndex
DROP INDEX "maintenance_records_approvedById_idx";

-- DropIndex
DROP INDEX "maintenance_records_completedDate_idx";

-- DropIndex
DROP INDEX "maintenance_records_deletedAt_idx";

-- DropIndex
DROP INDEX "maintenance_records_driverId_idx";

-- DropIndex
DROP INDEX "maintenance_records_dropOffDriverId_idx";

-- DropIndex
DROP INDEX "maintenance_records_pickUpDriverId_idx";

-- DropIndex
DROP INDEX "maintenance_types_deletedAt_idx";

-- DropIndex
DROP INDEX "notification_preferences_userId_idx";

-- DropIndex
DROP INDEX "notifications_priority_createdAt_idx";

-- DropIndex
DROP INDEX "platform_audit_logs_tenantId_idx";

-- DropIndex
DROP INDEX "saas_phase1_seq_snapshot_tenantId_idx";

-- DropIndex
DROP INDEX "idx_users_approval_status";

-- DropIndex
DROP INDEX "vehicle_documents_deletedAt_idx";

-- DropIndex
DROP INDEX "workflow_stages_tenantId_idx";

-- DropIndex
DROP INDEX "workshops_businessRegistrationNumber_idx";

-- DropIndex
DROP INDEX "workshops_companyName_idx";

-- DropIndex
DROP INDEX "workshops_deletedAt_idx";

-- DropIndex
DROP INDEX "workshops_email_idx";

-- DropIndex
DROP INDEX "workshops_status_idx";

-- DropIndex
DROP INDEX "workshops_vatNumber_idx";

-- AlterTable
ALTER TABLE "agency_permission_overrides" ALTER COLUMN "createdAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "updatedAt" DROP DEFAULT,
ALTER COLUMN "updatedAt" SET DATA TYPE TIMESTAMP(3);

-- AlterTable
ALTER TABLE "agency_user_permissions" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "applicants" ALTER COLUMN "approvedAt" SET DATA TYPE TIMESTAMP(3);

-- AlterTable
ALTER TABLE "application_drafts" ALTER COLUMN "createdAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "updatedAt" DROP DEFAULT,
ALTER COLUMN "updatedAt" SET DATA TYPE TIMESTAMP(3);

-- AlterTable
ALTER TABLE "attendance_locked_periods" ALTER COLUMN "lockedAt" SET DATA TYPE TIMESTAMP(3);

-- AlterTable
ALTER TABLE "candidate_delete_requests" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "candidate_workflow_assignments" ALTER COLUMN "assignedAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "completedAt" SET DATA TYPE TIMESTAMP(3);
ALTER TABLE "candidate_workflow_assignments" RENAME CONSTRAINT "candidate_pipeline_assignments_pkey" TO "candidate_workflow_assignments_pkey";

-- AlterTable
ALTER TABLE "company_export_profiles" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "document_types" ADD COLUMN     "expiryReminderDays" INTEGER[];

-- AlterTable
ALTER TABLE "documents" ADD COLUMN     "notificationsMuteReason" TEXT,
ADD COLUMN     "notificationsMutedAt" TIMESTAMP(3),
ADD COLUMN     "notificationsMutedById" TEXT;

-- AlterTable
ALTER TABLE "employee_agency_access" ALTER COLUMN "grantedAt" SET DATA TYPE TIMESTAMP(3);

-- AlterTable
ALTER TABLE "employee_work_history" ALTER COLUMN "createdAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "updatedAt" DROP DEFAULT,
ALTER COLUMN "updatedAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "deletedAt" SET DATA TYPE TIMESTAMP(3);

-- AlterTable
ALTER TABLE "employee_work_history_attachments" ALTER COLUMN "createdAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "deletedAt" SET DATA TYPE TIMESTAMP(3);

-- AlterTable
ALTER TABLE "employee_workflow_assignments" DROP COLUMN "status",
ADD COLUMN     "status" "WorkflowAssignmentStatus" NOT NULL DEFAULT 'ACTIVE',
ALTER COLUMN "assignedAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "completedAt" SET DATA TYPE TIMESTAMP(3);

-- AlterTable
ALTER TABLE "employment_contracts" DROP CONSTRAINT "employment_contracts_pkey",
ADD COLUMN     "terminationDocumentId" TEXT,
ALTER COLUMN "id" DROP DEFAULT,
ALTER COLUMN "id" SET DATA TYPE TEXT,
ALTER COLUMN "updatedAt" DROP DEFAULT,
ADD CONSTRAINT "employment_contracts_pkey" PRIMARY KEY ("id");

-- AlterTable
ALTER TABLE "finance_transaction_types" ALTER COLUMN "createdAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "updatedAt" DROP DEFAULT,
ALTER COLUMN "updatedAt" SET DATA TYPE TIMESTAMP(3);

-- AlterTable
ALTER TABLE "financial_record_deductions" ALTER COLUMN "deductionDate" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "createdAt" SET DATA TYPE TIMESTAMP(3);

-- AlterTable
ALTER TABLE "financial_records" ADD COLUMN     "batchId" TEXT;

-- AlterTable
ALTER TABLE "maintenance_records" DROP COLUMN "approvedAt",
DROP COLUMN "approvedById",
DROP COLUMN "driverId",
DROP COLUMN "driverNameOverride",
DROP COLUMN "dropOffDateTime",
DROP COLUMN "dropOffDriverId",
DROP COLUMN "dropOffDriverNameOverride",
DROP COLUMN "pickUpDateTime",
DROP COLUMN "pickUpDriverId",
DROP COLUMN "pickUpDriverNameOverride",
DROP COLUMN "workDescription",
ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "maintenance_types" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "notification_preferences" DROP COLUMN "preferences",
ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "notifications" DROP COLUMN "digestedAt",
ALTER COLUMN "severity" DROP DEFAULT;

-- AlterTable
ALTER TABLE "platform_admins" ALTER COLUMN "grantedAt" SET DATA TYPE TIMESTAMP(3);

-- AlterTable
ALTER TABLE "platform_audit_logs" ALTER COLUMN "createdAt" SET DATA TYPE TIMESTAMP(3);

-- AlterTable
ALTER TABLE "profile_note_attachments" ADD COLUMN     "deletedAt" TIMESTAMP(3),
ADD COLUMN     "deletedById" TEXT;

-- AlterTable
ALTER TABLE "profile_notes" ADD COLUMN     "deletedById" TEXT,
ADD COLUMN     "isPrivate" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "originalOwnerId" TEXT,
ADD COLUMN     "originalOwnerType" "ProfileNoteOwner",
ADD COLUMN     "sourceStageNoteId" TEXT,
ADD COLUMN     "sourceType" TEXT NOT NULL DEFAULT 'PROFILE',
ADD COLUMN     "workflowAssignmentId" TEXT,
ADD COLUMN     "workflowProgressId" TEXT,
ADD COLUMN     "workflowStageId" TEXT,
ADD COLUMN     "workflowStageName" TEXT;

-- AlterTable
ALTER TABLE "roles" DROP COLUMN "notificationDefaults";

-- AlterTable
ALTER TABLE "saas_phase1_seq_snapshot" DROP COLUMN "tenantId",
ALTER COLUMN "computed_at" SET DATA TYPE TIMESTAMP(3);

-- AlterTable
ALTER TABLE "saas_reconciliation_queue" ALTER COLUMN "decided_at" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "createdAt" SET DATA TYPE TIMESTAMP(3);

-- AlterTable
ALTER TABLE "tenant_domains" ALTER COLUMN "verifiedAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "createdAt" SET DATA TYPE TIMESTAMP(3);

-- AlterTable
ALTER TABLE "tenant_memberships" ALTER COLUMN "invitedAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "joinedAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "createdAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "updatedAt" DROP DEFAULT,
ALTER COLUMN "updatedAt" SET DATA TYPE TIMESTAMP(3);

-- AlterTable
ALTER TABLE "tenants" ALTER COLUMN "createdAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "updatedAt" DROP DEFAULT,
ALTER COLUMN "updatedAt" SET DATA TYPE TIMESTAMP(3);

-- AlterTable
ALTER TABLE "users" ALTER COLUMN "preferredLanguage" DROP NOT NULL,
ALTER COLUMN "timeZone" DROP NOT NULL,
ALTER COLUMN "approvedAt" SET DATA TYPE TIMESTAMP(3);

-- AlterTable
ALTER TABLE "vehicle_documents" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "vehicles" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "work_history_event_types" ALTER COLUMN "createdAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "updatedAt" DROP DEFAULT,
ALTER COLUMN "updatedAt" SET DATA TYPE TIMESTAMP(3);

-- AlterTable
ALTER TABLE "workflow_access_users" ALTER COLUMN "grantedAt" SET DATA TYPE TIMESTAMP(3);
ALTER TABLE "workflow_access_users" RENAME CONSTRAINT "pipeline_access_users_pkey" TO "workflow_access_users_pkey";

-- AlterTable
ALTER TABLE "workflow_stage_required_docs" RENAME CONSTRAINT "pipeline_stage_required_docs_pkey" TO "workflow_stage_required_docs_pkey";

-- AlterTable
ALTER TABLE "workflow_stage_users" RENAME CONSTRAINT "pipeline_stage_users_pkey" TO "workflow_stage_users_pkey";

-- AlterTable
ALTER TABLE "workflow_stages" DROP COLUMN "tenantId",
ALTER COLUMN "createdAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "updatedAt" DROP DEFAULT,
ALTER COLUMN "updatedAt" SET DATA TYPE TIMESTAMP(3);
ALTER TABLE "workflow_stages" RENAME CONSTRAINT "pipeline_stages_pkey" TO "workflow_stages_pkey";

-- AlterTable
ALTER TABLE "workflows" ALTER COLUMN "createdAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "updatedAt" DROP DEFAULT,
ALTER COLUMN "updatedAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "deletedAt" SET DATA TYPE TIMESTAMP(3);
ALTER TABLE "workflows" RENAME CONSTRAINT "pipelines_pkey" TO "workflows_pkey";

-- AlterTable
ALTER TABLE "workshops" ALTER COLUMN "status" SET NOT NULL,
ALTER COLUMN "updatedAt" DROP DEFAULT;

-- DropTable
DROP TABLE "backup_schedule_claims";

-- DropTable
DROP TABLE "maintenance_record_attachments";

-- DropTable
DROP TABLE "maintenance_type";

-- DropTable
DROP TABLE "notification_email_outbox";

-- DropTable
DROP TABLE "storage_purge_queue";

-- DropEnum
DROP TYPE "VehicleStatus";

-- DropEnum
DROP TYPE "VehicleType";

-- DropEnum
DROP TYPE "WorkHistoryEventType";

-- CreateTable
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

-- CreateTable
CREATE TABLE "document_procurements" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "ownerType" "EntityType" NOT NULL,
    "ownerId" TEXT NOT NULL,
    "documentTypeId" TEXT NOT NULL,
    "status" "DocumentProcurementStatus" NOT NULL,
    "note" TEXT,
    "createdById" TEXT NOT NULL,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "document_procurements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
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

-- CreateTable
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

    CONSTRAINT "document_requirement_refs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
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

-- CreateTable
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

-- CreateTable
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

-- CreateTable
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

-- CreateTable
CREATE TABLE "profile_note_reminders" (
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

-- CreateTable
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

-- CreateTable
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

    CONSTRAINT "appointments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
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

-- CreateIndex
CREATE INDEX "role_permission_changes_role_permission_idx" ON "role_permission_changes"("roleId", "permissionId", "createdAt");

-- CreateIndex
CREATE INDEX "role_permission_changes_changeSetId_idx" ON "role_permission_changes"("changeSetId");

-- CreateIndex
CREATE INDEX "document_procurements_tenantId_idx" ON "document_procurements"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "document_procurements_ownerType_ownerId_documentTypeId_key" ON "document_procurements"("ownerType", "ownerId", "documentTypeId");

-- CreateIndex
CREATE INDEX "financial_batches_tenantId_createdAt_idx" ON "financial_batches"("tenantId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "financial_batches_idempotency_key" ON "financial_batches"("actorId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "document_requirement_refs_documentTypeId_idx" ON "document_requirement_refs"("documentTypeId");

-- CreateIndex
CREATE UNIQUE INDEX "document_requirement_refs_source_type_key" ON "document_requirement_refs"("sourceKind", "sourceId", "documentTypeId");

-- CreateIndex
CREATE UNIQUE INDEX "document_requirement_refs_source_unresolved_key" ON "document_requirement_refs"("sourceKind", "sourceId", "unresolvedKey");

-- CreateIndex
CREATE INDEX "notification_dedup_ledger_documentId_idx" ON "notification_dedup_ledger"("documentId");

-- CreateIndex
CREATE UNIQUE INDEX "notification_dedup_ledger_key" ON "notification_dedup_ledger"("tenantKey", "recipientUserId", "documentId", "expiryLifecycle", "eventType", "intervalDays", "channel");

-- CreateIndex
CREATE UNIQUE INDEX "notification_digest_runs_slotKey_key" ON "notification_digest_runs"("slotKey");

-- CreateIndex
CREATE INDEX "notification_digest_runs_status_eligibleAt_idx" ON "notification_digest_runs"("status", "eligibleAt");

-- CreateIndex
CREATE UNIQUE INDEX "notification_digest_items_ledgerId_key" ON "notification_digest_items"("ledgerId");

-- CreateIndex
CREATE INDEX "notification_digest_items_status_recipientUserId_idx" ON "notification_digest_items"("status", "recipientUserId");

-- CreateIndex
CREATE INDEX "notification_digest_items_outboxId_idx" ON "notification_digest_items"("outboxId");

-- CreateIndex
CREATE INDEX "notification_digest_items_runId_idx" ON "notification_digest_items"("runId");

-- CreateIndex
CREATE INDEX "notification_subject_ledger_subjectType_subjectId_idx" ON "notification_subject_ledger"("subjectType", "subjectId");

-- CreateIndex
CREATE UNIQUE INDEX "notification_subject_ledger_key" ON "notification_subject_ledger"("tenantKey", "recipientUserId", "subjectType", "subjectId", "lifecycle", "eventType", "interval", "channel");

-- CreateIndex
CREATE INDEX "profile_note_reminders_status_remindAt_idx" ON "profile_note_reminders"("status", "remindAt");

-- CreateIndex
CREATE INDEX "profile_note_reminders_noteId_idx" ON "profile_note_reminders"("noteId");

-- CreateIndex
CREATE INDEX "profile_note_reminders_assigneeId_status_idx" ON "profile_note_reminders"("assigneeId", "status");

-- CreateIndex
CREATE INDEX "profile_note_reminders_tenantId_idx" ON "profile_note_reminders"("tenantId");

-- CreateIndex
CREATE INDEX "profile_note_reminder_events_reminderId_createdAt_idx" ON "profile_note_reminder_events"("reminderId", "createdAt");

-- CreateIndex
CREATE INDEX "appointments_tenantId_startsAt_idx" ON "appointments"("tenantId", "startsAt");

-- CreateIndex
CREATE INDEX "appointments_applicantId_idx" ON "appointments"("applicantId");

-- CreateIndex
CREATE INDEX "appointments_employeeId_idx" ON "appointments"("employeeId");

-- CreateIndex
CREATE INDEX "appointments_responsibleUserId_status_idx" ON "appointments"("responsibleUserId", "status");

-- CreateIndex
CREATE INDEX "appointments_status_reminderAt_idx" ON "appointments"("status", "reminderAt");

-- CreateIndex
CREATE INDEX "appointment_events_appointmentId_createdAt_idx" ON "appointment_events"("appointmentId", "createdAt");

-- CreateIndex
CREATE INDEX "attendance_locked_periods_tenant_year_month_idx" ON "attendance_locked_periods"("tenantId", "year", "month");

-- CreateIndex
CREATE INDEX "audit_logs_tenantId_createdAt_idx" ON "audit_logs"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "documents_notificationsMutedAt_idx" ON "documents"("notificationsMutedAt");

-- CreateIndex
CREATE UNIQUE INDEX "employees_employeeNumber_key" ON "employees"("employeeNumber");

-- CreateIndex
CREATE UNIQUE INDEX "employees_email_key" ON "employees"("email");

-- CreateIndex
CREATE UNIQUE INDEX "employment_contracts_terminationDocumentId_key" ON "employment_contracts"("terminationDocumentId");

-- CreateIndex
CREATE INDEX "financial_records_batchId_idx" ON "financial_records"("batchId");

-- CreateIndex
CREATE UNIQUE INDEX "profile_notes_sourceStageNoteId_key" ON "profile_notes"("sourceStageNoteId");

-- CreateIndex
CREATE INDEX "profile_notes_workflowProgressId_idx" ON "profile_notes"("workflowProgressId");

-- CreateIndex
CREATE INDEX "profile_notes_originalOwnerType_originalOwnerId_idx" ON "profile_notes"("originalOwnerType", "originalOwnerId");

-- RenameForeignKey
ALTER TABLE "employee_stages" RENAME CONSTRAINT "employee_workflow_stages_assignedToId_fkey" TO "employee_stages_assignedToId_fkey";

-- RenameForeignKey
ALTER TABLE "employee_stages" RENAME CONSTRAINT "employee_workflow_stages_employeeId_fkey" TO "employee_stages_employeeId_fkey";

-- RenameForeignKey
ALTER TABLE "employee_stages" RENAME CONSTRAINT "employee_workflow_stages_stageId_fkey" TO "employee_stages_stageId_fkey";

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_drafts" ADD CONSTRAINT "application_drafts_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agencies" ADD CONSTRAINT "agencies_managerId_fkey" FOREIGN KEY ("managerId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employees" ADD CONSTRAINT "employees_jobTypeId_fkey" FOREIGN KEY ("jobTypeId") REFERENCES "job_types"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employees" ADD CONSTRAINT "employees_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employees" ADD CONSTRAINT "employees_profileLockedBy_fkey" FOREIGN KEY ("profileLockedBy") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employment_contracts" ADD CONSTRAINT "employment_contracts_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employment_contracts" ADD CONSTRAINT "employment_contracts_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "documents"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employment_contracts" ADD CONSTRAINT "employment_contracts_terminationDocumentId_fkey" FOREIGN KEY ("terminationDocumentId") REFERENCES "documents"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "applicants" ADD CONSTRAINT "applicants_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "applicants" ADD CONSTRAINT "applicants_ownerUserId_fkey" FOREIGN KEY ("ownerUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_procurements" ADD CONSTRAINT "document_procurements_documentTypeId_fkey" FOREIGN KEY ("documentTypeId") REFERENCES "document_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reports" ADD CONSTRAINT "reports_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_shares" ADD CONSTRAINT "report_shares_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "reports"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "financial_records" ADD CONSTRAINT "financial_records_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "financial_batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "financial_batches" ADD CONSTRAINT "financial_batches_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "financial_batches" ADD CONSTRAINT "financial_batches_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "financial_record_deductions" ADD CONSTRAINT "financial_record_deductions_financialRecordId_fkey" FOREIGN KEY ("financialRecordId") REFERENCES "financial_records"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "financial_record_deductions" ADD CONSTRAINT "financial_record_deductions_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workflows" ADD CONSTRAINT "workflows_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workflow_stages" ADD CONSTRAINT "workflow_stages_workflowId_fkey" FOREIGN KEY ("workflowId") REFERENCES "workflows"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workflow_stage_users" ADD CONSTRAINT "workflow_stage_users_stageId_fkey" FOREIGN KEY ("stageId") REFERENCES "workflow_stages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workflow_stage_users" ADD CONSTRAINT "workflow_stage_users_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_requirement_refs" ADD CONSTRAINT "document_requirement_refs_jobTypeId_fkey" FOREIGN KEY ("jobTypeId") REFERENCES "job_types"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_requirement_refs" ADD CONSTRAINT "document_requirement_refs_jobAdId_fkey" FOREIGN KEY ("jobAdId") REFERENCES "job_ads"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_requirement_refs" ADD CONSTRAINT "document_requirement_refs_stageTemplateId_fkey" FOREIGN KEY ("stageTemplateId") REFERENCES "stage_templates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_requirement_refs" ADD CONSTRAINT "document_requirement_refs_documentTypeId_fkey" FOREIGN KEY ("documentTypeId") REFERENCES "document_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workflow_stage_required_docs" ADD CONSTRAINT "workflow_stage_required_docs_stageId_fkey" FOREIGN KEY ("stageId") REFERENCES "workflow_stages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workflow_stage_required_docs" ADD CONSTRAINT "workflow_stage_required_docs_documentTypeId_fkey" FOREIGN KEY ("documentTypeId") REFERENCES "document_types"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workflow_access_users" ADD CONSTRAINT "workflow_access_users_workflowId_fkey" FOREIGN KEY ("workflowId") REFERENCES "workflows"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workflow_access_users" ADD CONSTRAINT "workflow_access_users_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "candidate_workflow_assignments" ADD CONSTRAINT "candidate_workflow_assignments_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "applicants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "candidate_workflow_assignments" ADD CONSTRAINT "candidate_workflow_assignments_workflowId_fkey" FOREIGN KEY ("workflowId") REFERENCES "workflows"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "candidate_workflow_assignments" ADD CONSTRAINT "candidate_workflow_assignments_assignedById_fkey" FOREIGN KEY ("assignedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "candidate_stage_progress" ADD CONSTRAINT "candidate_stage_progress_assignmentId_fkey" FOREIGN KEY ("assignmentId") REFERENCES "candidate_workflow_assignments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "candidate_stage_progress" ADD CONSTRAINT "candidate_stage_progress_stageId_fkey" FOREIGN KEY ("stageId") REFERENCES "workflow_stages"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "candidate_stage_approvals" ADD CONSTRAINT "candidate_stage_approvals_progressId_fkey" FOREIGN KEY ("progressId") REFERENCES "candidate_stage_progress"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "candidate_stage_approvals" ADD CONSTRAINT "candidate_stage_approvals_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "candidate_stage_notes" ADD CONSTRAINT "candidate_stage_notes_progressId_fkey" FOREIGN KEY ("progressId") REFERENCES "candidate_stage_progress"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "candidate_stage_notes" ADD CONSTRAINT "candidate_stage_notes_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee_workflow_assignments" ADD CONSTRAINT "employee_workflow_assignments_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee_workflow_assignments" ADD CONSTRAINT "employee_workflow_assignments_workflowId_fkey" FOREIGN KEY ("workflowId") REFERENCES "workflows"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee_workflow_assignments" ADD CONSTRAINT "employee_workflow_assignments_currentStageId_fkey" FOREIGN KEY ("currentStageId") REFERENCES "workflow_stages"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee_workflow_assignments" ADD CONSTRAINT "employee_workflow_assignments_assignedById_fkey" FOREIGN KEY ("assignedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee_stage_approvals" ADD CONSTRAINT "employee_stage_approvals_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee_stage_approvals" ADD CONSTRAINT "employee_stage_approvals_stageId_fkey" FOREIGN KEY ("stageId") REFERENCES "workflow_stages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee_stage_approvals" ADD CONSTRAINT "employee_stage_approvals_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_records" ADD CONSTRAINT "attendance_records_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_records" ADD CONSTRAINT "attendance_records_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_records" ADD CONSTRAINT "attendance_records_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_locked_periods" ADD CONSTRAINT "attendance_locked_periods_lockedById_fkey" FOREIGN KEY ("lockedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee_work_history" ADD CONSTRAINT "employee_work_history_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee_work_history" ADD CONSTRAINT "employee_work_history_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee_work_history" ADD CONSTRAINT "employee_work_history_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee_work_history_attachments" ADD CONSTRAINT "employee_work_history_attachments_workHistoryId_fkey" FOREIGN KEY ("workHistoryId") REFERENCES "employee_work_history"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee_work_history_attachments" ADD CONSTRAINT "employee_work_history_attachments_uploadedById_fkey" FOREIGN KEY ("uploadedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_agencyId_fkey" FOREIGN KEY ("agencyId") REFERENCES "agencies"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_driver_assignments" ADD CONSTRAINT "vehicle_driver_assignments_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "vehicles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_driver_assignments" ADD CONSTRAINT "vehicle_driver_assignments_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_documents" ADD CONSTRAINT "vehicle_documents_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "vehicles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_documents" ADD CONSTRAINT "vehicle_documents_uploadedById_fkey" FOREIGN KEY ("uploadedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "maintenance_records" ADD CONSTRAINT "maintenance_records_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "vehicles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "maintenance_records" ADD CONSTRAINT "maintenance_records_maintenanceTypeId_fkey" FOREIGN KEY ("maintenanceTypeId") REFERENCES "maintenance_types"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "maintenance_records" ADD CONSTRAINT "maintenance_records_workshopId_fkey" FOREIGN KEY ("workshopId") REFERENCES "workshops"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "maintenance_records" ADD CONSTRAINT "maintenance_records_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "maintenance_records" ADD CONSTRAINT "maintenance_records_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "maintenance_record_spare_parts" ADD CONSTRAINT "maintenance_record_spare_parts_maintenanceRecordId_fkey" FOREIGN KEY ("maintenanceRecordId") REFERENCES "maintenance_records"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "activation_tokens" ADD CONSTRAINT "activation_tokens_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "password_reset_tokens" ADD CONSTRAINT "password_reset_tokens_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "two_factor_challenges" ADD CONSTRAINT "two_factor_challenges_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "candidate_delete_requests" ADD CONSTRAINT "candidate_delete_requests_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "applicants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "candidate_delete_requests" ADD CONSTRAINT "candidate_delete_requests_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "candidate_delete_requests" ADD CONSTRAINT "candidate_delete_requests_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agency_user_permissions" ADD CONSTRAINT "agency_user_permissions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee_agency_access" ADD CONSTRAINT "employee_agency_access_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee_agency_access" ADD CONSTRAINT "employee_agency_access_agencyId_fkey" FOREIGN KEY ("agencyId") REFERENCES "agencies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agency_permission_overrides" ADD CONSTRAINT "agency_permission_overrides_agencyId_fkey" FOREIGN KEY ("agencyId") REFERENCES "agencies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_memberships" ADD CONSTRAINT "tenant_memberships_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "membership_roles" ADD CONSTRAINT "membership_roles_membershipId_fkey" FOREIGN KEY ("membershipId") REFERENCES "tenant_memberships"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agency_memberships" ADD CONSTRAINT "agency_memberships_membershipId_fkey" FOREIGN KEY ("membershipId") REFERENCES "tenant_memberships"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "membership_permission_overrides" ADD CONSTRAINT "membership_permission_overrides_membershipId_fkey" FOREIGN KEY ("membershipId") REFERENCES "tenant_memberships"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_domains" ADD CONSTRAINT "tenant_domains_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "profile_notes" ADD CONSTRAINT "profile_notes_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "profile_notes" ADD CONSTRAINT "profile_notes_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "profile_note_attachments" ADD CONSTRAINT "profile_note_attachments_noteId_fkey" FOREIGN KEY ("noteId") REFERENCES "profile_notes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_digest_items" ADD CONSTRAINT "notification_digest_items_ledgerId_fkey" FOREIGN KEY ("ledgerId") REFERENCES "notification_dedup_ledger"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_digest_items" ADD CONSTRAINT "notification_digest_items_runId_fkey" FOREIGN KEY ("runId") REFERENCES "notification_digest_runs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "profile_note_reminders" ADD CONSTRAINT "profile_note_reminders_noteId_fkey" FOREIGN KEY ("noteId") REFERENCES "profile_notes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "profile_note_reminders" ADD CONSTRAINT "profile_note_reminders_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "profile_note_reminders" ADD CONSTRAINT "profile_note_reminders_assigneeId_fkey" FOREIGN KEY ("assigneeId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "profile_note_reminders" ADD CONSTRAINT "profile_note_reminders_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "profile_note_reminder_events" ADD CONSTRAINT "profile_note_reminder_events_reminderId_fkey" FOREIGN KEY ("reminderId") REFERENCES "profile_note_reminders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_applicantId_fkey" FOREIGN KEY ("applicantId") REFERENCES "applicants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_responsibleUserId_fkey" FOREIGN KEY ("responsibleUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointment_events" ADD CONSTRAINT "appointment_events_appointmentId_fkey" FOREIGN KEY ("appointmentId") REFERENCES "appointments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- RenameIndex
ALTER INDEX "idx_agency_permission_overrides_agency" RENAME TO "agency_permission_overrides_agencyId_idx";

-- RenameIndex
ALTER INDEX "application_drafts_jobadid_idx" RENAME TO "application_drafts_jobAdId_idx";

-- RenameIndex
ALTER INDEX "candidate_pipeline_assignments_candidateId_idx" RENAME TO "candidate_workflow_assignments_candidateId_idx";

-- RenameIndex
ALTER INDEX "candidate_pipeline_assignments_pipelineId_idx" RENAME TO "candidate_workflow_assignments_workflowId_idx";

-- RenameIndex
ALTER INDEX "idx_employee_agency_access_agency" RENAME TO "employee_agency_access_agencyId_idx";

-- RenameIndex
ALTER INDEX "idx_employee_agency_access_employee" RENAME TO "employee_agency_access_employeeId_idx";

-- RenameIndex
ALTER INDEX "financial_records_tenantId_txnDate_idx" RENAME TO "financial_records_tenantId_transactionDate_idx";

-- RenameIndex
ALTER INDEX "maintenance_record_spare_parts_recordId_idx" RENAME TO "maintenance_record_spare_parts_maintenanceRecordId_idx";

-- RenameIndex
ALTER INDEX "saas_phase1_seq_snapshot_unique" RENAME TO "saas_phase1_seq_snapshot_tenant_id_prefix_year_month_key";

-- RenameIndex
ALTER INDEX "workflow_stages_name_key" RENAME TO "stage_templates_name_key";

-- RenameIndex
ALTER INDEX "pipeline_stage_required_docs_stageId_documentTypeId_key" RENAME TO "workflow_stage_required_docs_stageId_documentTypeId_key";

-- RenameIndex
ALTER INDEX "pipeline_stages_pipelineId_idx" RENAME TO "workflow_stages_workflowId_idx";

-- RenameIndex
ALTER INDEX "pipelines_status_idx" RENAME TO "workflows_status_idx";

