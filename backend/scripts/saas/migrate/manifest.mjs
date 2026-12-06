// Phase 5 (REV-065) — what each guarded migration creates, which pre-existing
// tables it touches (their pre-existing rows must be unchanged), and its
// row-level preflight. The exact expected definitions are in
// expected/<name>.json, captured from a validated apply on a disposable
// p<N>_val_* database (scripts/saas/migrate/executor-selftest.mjs --capture)
// and reviewed before being committed.
import { readFileSync } from 'node:fs';
import { runPreflight as phase4Preflight } from '../phase4/phase4-preflight.mjs';

// Phase 7A (L-1): the objects of the consolidation migration are derived from
// the captured start-up statements (scripts/release/lib/compose-consolidation.mjs).
const CONSOLIDATION_OBJECTS = JSON.parse(readFileSync(new URL('./objects/saas_p7a_1_startup_schema_consolidation.json', import.meta.url), 'utf8'));

const p4 = (name) => async (c, ctx = {}) => (await phase4Preflight(c, ctx)).migrations[name].blockers;

async function one(c, sql, params = []) { return (await c.query(sql, params)).rows[0]; }
async function tableExists(c, t) {
  return (await c.query(`SELECT 1 FROM pg_class WHERE relname = $1 AND relkind IN ('r','p') AND relnamespace = current_schema()::regnamespace`, [t])).rowCount > 0;
}
async function columnExists(c, t, k) {
  return (await c.query(`SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 AND column_name = $2`, [t, k])).rowCount > 0;
}

export const MANIFEST = {
  // ── Phase 7A (L-1 / P7-MIG-01) ─────────────────────────────────────────────
  // Runs FIRST: the start-up schema statements of earlier releases, now a
  // controlled migration. Idempotent; seeds only the existing defaults.
  saas_p7a_1_startup_schema_consolidation: {
    // Pre-existing rows of these tables must be unchanged (only columns,
    // indexes and constraints are added). Not listed, on purpose: vehicles
    // (legacy enum-code relabel, as the start-up code did),
    // financial_record_deductions (idempotent backfill of legacy single
    // deductions), finance_transaction_types / work_history_event_types /
    // system_settings (seeded only when empty / when the key is missing).
    touches: ['applicants', 'employees', 'documents', 'financial_records', 'attendance_records', 'attendance_locked_periods', 'employee_work_history', 'workflow_stages', 'document_types', 'job_types', 'notifications', 'reports', 'roles', 'system_backups'],
    objects: CONSOLIDATION_OBJECTS.objects,
    async preflight(c) {
      const blockers = [];
      const created = new Set();
      const sql = readFileSync(new URL('../../../prisma/migrations/saas_p7a_1_startup_schema_consolidation/migration.sql', import.meta.url), 'utf8');
      for (const m of sql.matchAll(/CREATE TABLE IF NOT EXISTS "(\w+)"/g)) created.add(m[1]);
      const altered = new Set([...sql.matchAll(/ALTER TABLE "(\w+)"/g)].map((m) => m[1]).filter((t) => !created.has(t)));
      for (const t of [...altered].sort()) if (!(await tableExists(c, t))) blockers.push({ code: 'TABLE_MISSING', object: t });
      return blockers;
    },
  },
  // Phase 3 (SEC-35). Added to the guarded path in Phase 7A (A5): it was
  // validated with psql only before. Its own SQL guard refuses duplicates;
  // the preflight reports them first, read-only.
  saas_sec35_attendance_lock_isolation: {
    touches: ['attendance_locked_periods'],
    objects: {
      indexes: ['attendance_locked_periods_employee_month_uq', 'attendance_locked_periods_tenant_month_uq', 'attendance_locked_periods_legacy_global_month_uq', 'attendance_locked_periods_tenant_year_month_idx'],
    },
    drops: {
      indexes: ['attendance_locked_periods_tenant_year_month_key', 'attendance_locked_periods_year_month_key', 'attendance_locked_periods_global_year_month_uq'],
    },
    async preflight(c) {
      const blockers = [];
      if (!(await tableExists(c, 'attendance_locked_periods'))) return [{ code: 'TABLE_MISSING', object: 'attendance_locked_periods' }];
      for (const k of ['employeeId', 'tenantId']) if (!(await columnExists(c, 'attendance_locked_periods', k))) blockers.push({ code: 'COLUMN_MISSING', object: `attendance_locked_periods.${k}` });
      if (blockers.length) return blockers;
      const r = await one(c, `SELECT
          (SELECT count(*) FROM (SELECT 1 FROM attendance_locked_periods WHERE "employeeId" IS NOT NULL GROUP BY "employeeId", year, month HAVING count(*) > 1) d)::int AS e,
          (SELECT count(*) FROM (SELECT 1 FROM attendance_locked_periods WHERE "employeeId" IS NULL AND "tenantId" IS NOT NULL GROUP BY "tenantId", year, month HAVING count(*) > 1) d)::int AS t,
          (SELECT count(*) FROM (SELECT 1 FROM attendance_locked_periods WHERE "employeeId" IS NULL AND "tenantId" IS NULL GROUP BY year, month HAVING count(*) > 1) d)::int AS g`);
      if (r.e + r.t + r.g > 0) blockers.push({ code: 'DUPLICATE_LOCK_GROUPS', employeeMonth: r.e, tenantMonth: r.t, legacyGlobalMonth: r.g });
      return blockers;
    },
  },
  saas_tw006_contract_termination_document: {
    touches: ['employment_contracts'],
    objects: {
      columns: [['employment_contracts', 'terminationDocumentId']],
      indexes: ['employment_contracts_terminationDocumentId_key'],
      constraints: [['employment_contracts', 'employment_contracts_terminationDocumentId_fkey'], ['employment_contracts', 'employment_contracts_termination_not_contract_doc_chk']],
    },
    preflight: p4('saas_tw006_contract_termination_document'),
  },
  saas_bd32_unified_profile_notes: {
    touches: ['profile_notes', 'profile_note_attachments'],
    objects: {
      columns: ['deletedById', 'isPrivate', 'sourceType', 'sourceStageNoteId', 'workflowAssignmentId', 'workflowProgressId', 'workflowStageId', 'workflowStageName', 'originalOwnerType', 'originalOwnerId']
        .map((k) => ['profile_notes', k]).concat([['profile_note_attachments', 'deletedAt'], ['profile_note_attachments', 'deletedById']]),
      indexes: ['profile_notes_sourceStageNoteId_key', 'profile_notes_workflowProgressId_idx', 'profile_notes_originalOwnerType_originalOwnerId_idx'],
      constraints: [['profile_notes', 'profile_notes_source_type_chk'], ['profile_notes', 'profile_notes_stage_source_chk'], ['profile_notes', 'profile_notes_original_owner_chk']],
    },
    preflight: p4('saas_bd32_unified_profile_notes'),
  },
  saas_tw005_document_procurement: {
    touches: [],
    objects: {
      tables: ['document_procurements'],
      enums: ['DocumentProcurementStatus'],
      indexes: ['document_procurements_ownerType_ownerId_documentTypeId_key', 'document_procurements_tenantId_idx'],
      constraints: [['document_procurements', 'document_procurements_documentTypeId_fkey'], ['document_procurements', 'document_procurements_owner_type_chk']],
    },
    preflight: p4('saas_tw005_document_procurement'),
  },

  // ── Phase 5 (P5-NOTIFICATION-SCHEMA) ──────────────────────────────────────
  saas_tw023_document_notification_mute: {
    touches: ['documents'],
    objects: {
      columns: [['documents', 'notificationsMutedAt'], ['documents', 'notificationsMutedById'], ['documents', 'notificationsMuteReason']],
      indexes: ['documents_notificationsMutedAt_idx'],
      constraints: [['documents', 'documents_notification_mute_chk']],
    },
    async preflight(c) {
      const blockers = [];
      if (!(await tableExists(c, 'documents'))) blockers.push({ code: 'TABLE_MISSING', object: 'documents' });
      return blockers;
    },
  },
  saas_tw022_expiry_reminder_intervals: {
    touches: ['document_types', 'system_settings'],
    objects: {
      columns: [['document_types', 'expiryReminderDays']],
      constraints: [['document_types', 'document_types_expiry_reminder_days_chk']],
    },
    async preflight(c) {
      const blockers = [];
      if (!(await tableExists(c, 'document_types'))) blockers.push({ code: 'TABLE_MISSING', object: 'document_types' });
      // A stored global default must already satisfy the BD-37 rule (it is validated, never rewritten).
      if (await tableExists(c, 'system_settings')) {
        const r = await one(c, `SELECT value FROM system_settings WHERE key = 'notifications.expiryReminderDays'`);
        if (r) {
          let ok = false;
          try { const v = JSON.parse(r.value); ok = Array.isArray(v) && v.length >= 1 && v.length <= 6 && v.every((n) => Number.isInteger(n) && n >= 1 && n <= 365) && new Set(v).size === v.length; } catch { ok = false; }
          if (!ok) blockers.push({ code: 'GLOBAL_REMINDER_DAYS_INVALID', object: 'system_settings[notifications.expiryReminderDays]' });
        }
      }
      return blockers;
    },
  },
  saas_tw021_notification_delivery_controls: {
    touches: ['notification_email_outbox'],
    objects: {
      columns: ['notBefore', 'deferredReason', 'documentId', 'eventClass', 'claimedAt', 'claimToken']
        .map((k) => ['notification_email_outbox', k]),
      tables: ['notification_dedup_ledger'],
      indexes: ['notification_email_outbox_status_notBefore_idx', 'notification_dedup_ledger_key', 'notification_dedup_ledger_documentId_idx'],
      constraints: [['notification_email_outbox', 'notification_email_outbox_deferral_chk'], ['notification_dedup_ledger', 'notification_dedup_ledger_channel_chk']],
    },
    async preflight(c) {
      const blockers = [];
      // The outbox is created by the application's existing boot DDL; on a
      // database where it exists its status values must be the known ones.
      if (await tableExists(c, 'notification_email_outbox') && await columnExists(c, 'notification_email_outbox', 'status')) {
        const r = await one(c, `SELECT count(*)::int n FROM notification_email_outbox
                                 WHERE status NOT IN ('PENDING','SENDING','SENT','FAILED','CANCELLED','SKIPPED_DIGEST')`);
        if (r.n) blockers.push({ code: 'OUTBOX_UNKNOWN_STATUS', count: r.n });
      }
      return blockers;
    },
  },

  // ── Phase 6 (P6-NOTIFICATION-SCHEMA) ──────────────────────────────────────
  saas_twp6_1_notification_reliability: {
    touches: [],
    objects: {
      tables: ['notification_digest_runs', 'notification_digest_items', 'notification_subject_ledger'],
      indexes: [
        'notification_digest_runs_slotKey_key', 'notification_digest_runs_status_eligibleAt_idx', 'notification_digest_runs_one_running',
        'notification_digest_items_ledgerId_key', 'notification_digest_items_status_recipientUserId_idx', 'notification_digest_items_outboxId_idx', 'notification_digest_items_runId_idx',
        'notification_subject_ledger_key', 'notification_subject_ledger_subjectType_subjectId_idx',
      ],
      constraints: [
        ['notification_digest_runs', 'notification_digest_runs_state_chk'],
        ['notification_digest_items', 'notification_digest_items_state_chk'],
        ['notification_digest_items', 'notification_digest_items_ledgerId_fkey'],
        ['notification_digest_items', 'notification_digest_items_runId_fkey'],
        ['notification_subject_ledger', 'notification_subject_ledger_chk'],
      ],
    },
    async preflight(c) {
      const blockers = [];
      // Depends on the Phase 5 ledger (saas_tw021_notification_delivery_controls).
      if (!(await tableExists(c, 'notification_dedup_ledger'))) blockers.push({ code: 'DEPENDENCY_MISSING', object: 'notification_dedup_ledger' });
      return blockers;
    },
  },
  saas_twp6_2_document_requirement_refs: {
    // Additive: the name lists of job_types / job_ads / stage_templates are
    // not altered (their rows must be unchanged); no data is written.
    touches: ['job_types', 'job_ads', 'stage_templates', 'document_types'],
    objects: {
      tables: ['document_requirement_refs'],
      indexes: ['document_requirement_refs_source_type_key', 'document_requirement_refs_source_unresolved_key', 'document_requirement_refs_documentTypeId_idx'],
      constraints: [
        ['document_requirement_refs', 'document_requirement_refs_chk'],
        ['document_requirement_refs', 'document_requirement_refs_jobTypeId_fkey'],
        ['document_requirement_refs', 'document_requirement_refs_jobAdId_fkey'],
        ['document_requirement_refs', 'document_requirement_refs_stageTemplateId_fkey'],
        ['document_requirement_refs', 'document_requirement_refs_documentTypeId_fkey'],
      ],
    },
    async preflight(c) {
      const blockers = [];
      for (const t of ['job_types', 'job_ads', 'stage_templates', 'document_types']) {
        if (!(await tableExists(c, t))) blockers.push({ code: 'DEPENDENCY_MISSING', object: t });
      }
      // Rows already present (a partial earlier attempt) must satisfy the CHECK.
      // (only when its columns are there: another shape is reported by the
      // executor's definition comparison, not by an error here).
      const cols = ['sourceKind', 'jobTypeId', 'jobAdId', 'stageTemplateId', 'resolution', 'documentTypeId'];
      let shaped = await tableExists(c, 'document_requirement_refs');
      for (const k of cols) if (shaped && !(await columnExists(c, 'document_requirement_refs', k))) shaped = false;
      if (shaped) {
        const bad = await one(c, `SELECT count(*)::int n FROM "document_requirement_refs"
          WHERE "sourceKind" NOT IN ('JOB_TYPE','JOB_AD','STAGE_TEMPLATE') OR num_nonnulls("jobTypeId","jobAdId","stageTemplateId") <> 1
             OR "resolution" NOT IN ('RESOLVED','TYPE_DELETED','UNRESOLVED','AMBIGUOUS','MALFORMED')
             OR (("resolution" IN ('RESOLVED','TYPE_DELETED')) <> ("documentTypeId" IS NOT NULL))`);
        if (bad.n) blockers.push({ code: 'REFS_VIOLATE_CHECK', object: 'document_requirement_refs', count: bad.n });
      }
      return blockers;
    },
  },
  saas_twp6_3_note_reminders: {
    // Additive: two new tables; profile_notes, tenants and users are only
    // referenced (their rows must be unchanged); no data is written.
    touches: ['profile_notes', 'tenants', 'users'],
    objects: {
      tables: ['profile_note_reminders', 'profile_note_reminder_events'],
      indexes: ['profile_note_reminders_status_remindAt_idx', 'profile_note_reminders_noteId_idx', 'profile_note_reminders_assigneeId_status_idx',
        'profile_note_reminders_tenantId_idx', 'profile_note_reminder_events_reminderId_createdAt_idx'],
      constraints: [
        ['profile_note_reminders', 'profile_note_reminders_chk'],
        ['profile_note_reminders', 'profile_note_reminders_noteId_fkey'],
        ['profile_note_reminders', 'profile_note_reminders_tenantId_fkey'],
        ['profile_note_reminders', 'profile_note_reminders_assigneeId_fkey'],
        ['profile_note_reminders', 'profile_note_reminders_createdById_fkey'],
        ['profile_note_reminder_events', 'profile_note_reminder_events_chk'],
        ['profile_note_reminder_events', 'profile_note_reminder_events_reminderId_fkey'],
      ],
    },
    async preflight(c) {
      const blockers = [];
      for (const t of ['profile_notes', 'tenants', 'users']) {
        if (!(await tableExists(c, t))) blockers.push({ code: 'DEPENDENCY_MISSING', object: t });
      }
      // Rows already present (a partial earlier attempt) must satisfy the CHECK.
      const cols = ['status', 'version', 'dispatchedVersion', 'completedAt', 'completedById', 'cancelledAt', 'cancelledById', 'localDate', 'localTime'];
      let shaped = await tableExists(c, 'profile_note_reminders');
      for (const k of cols) if (shaped && !(await columnExists(c, 'profile_note_reminders', k))) shaped = false;
      if (shaped) {
        const bad = await one(c, `SELECT count(*)::int n FROM "profile_note_reminders"
          WHERE "status" NOT IN ('SCHEDULED','COMPLETED','CANCELLED') OR "version" < 1
             OR ("dispatchedVersion" IS NOT NULL AND ("dispatchedVersion" < 1 OR "dispatchedVersion" > "version"))
             OR (("status" = 'COMPLETED') <> ("completedAt" IS NOT NULL AND "completedById" IS NOT NULL))
             OR (("status" = 'CANCELLED') <> ("cancelledAt" IS NOT NULL AND "cancelledById" IS NOT NULL))`);
        if (bad.n) blockers.push({ code: 'REMINDERS_VIOLATE_CHECK', object: 'profile_note_reminders', count: bad.n });
      }
      return blockers;
    },
  },
  saas_twp6_4_appointments: {
    // Additive: two new tables; tenants, applicants, employees and users are
    // only referenced (their rows must be unchanged; visas.appointmentDate is
    // never touched); no data is written.
    touches: ['tenants', 'applicants', 'employees', 'users'],
    objects: {
      tables: ['appointments', 'appointment_events'],
      indexes: ['appointments_tenantId_startsAt_idx', 'appointments_applicantId_idx', 'appointments_employeeId_idx',
        'appointments_responsibleUserId_status_idx', 'appointments_status_reminderAt_idx', 'appointments_idempotency_key',
        'appointment_events_appointmentId_createdAt_idx'],
      constraints: [
        ['appointments', 'appointments_chk'],
        ['appointments', 'appointments_tenantId_fkey'],
        ['appointments', 'appointments_applicantId_fkey'],
        ['appointments', 'appointments_employeeId_fkey'],
        ['appointments', 'appointments_responsibleUserId_fkey'],
        ['appointments', 'appointments_createdById_fkey'],
        ['appointment_events', 'appointment_events_chk'],
        ['appointment_events', 'appointment_events_appointmentId_fkey'],
      ],
    },
    async preflight(c) {
      const blockers = [];
      for (const t of ['tenants', 'applicants', 'employees', 'users']) {
        if (!(await tableExists(c, t))) blockers.push({ code: 'DEPENDENCY_MISSING', object: t });
      }
      // Rows already present (a partial earlier attempt) must satisfy the CHECK.
      const cols = ['ownerType', 'applicantId', 'employeeId', 'status', 'version', 'completedAt', 'completedById', 'cancelledAt', 'cancelledById', 'reminderVersion', 'reminderDispatchedVersion'];
      let shaped = await tableExists(c, 'appointments');
      for (const k of cols) if (shaped && !(await columnExists(c, 'appointments', k))) shaped = false;
      if (shaped) {
        const bad = await one(c, `SELECT count(*)::int n FROM "appointments"
          WHERE "ownerType" NOT IN ('APPLICANT','EMPLOYEE')
             OR ("ownerType" = 'APPLICANT' AND ("applicantId" IS NULL OR "employeeId" IS NOT NULL))
             OR ("ownerType" = 'EMPLOYEE' AND "employeeId" IS NULL)
             OR "status" NOT IN ('SCHEDULED','COMPLETED','CANCELLED') OR "version" < 1 OR "reminderVersion" < 1
             OR ("reminderDispatchedVersion" IS NOT NULL AND ("reminderDispatchedVersion" < 1 OR "reminderDispatchedVersion" > "reminderVersion"))
             OR (("status" = 'COMPLETED') <> ("completedAt" IS NOT NULL AND "completedById" IS NOT NULL))
             OR (("status" = 'CANCELLED') <> ("cancelledAt" IS NOT NULL AND "cancelledById" IS NOT NULL))`);
        if (bad.n) blockers.push({ code: 'APPOINTMENTS_VIOLATE_CHECK', object: 'appointments', count: bad.n });
      }
      return blockers;
    },
  },
  saas_twp6_5_financial_batches: {
    // Additive: one new table and one nullable column (with its index and
    // foreign key) on financial_records; tenants and users are only
    // referenced. No data is written: existing financial records keep
    // batchId NULL and are otherwise unchanged.
    touches: ['tenants', 'users', 'financial_records'],
    objects: {
      tables: ['financial_batches'],
      columns: [['financial_records', 'batchId']],
      indexes: ['financial_batches_idempotency_key', 'financial_batches_tenantId_createdAt_idx', 'financial_records_batchId_idx'],
      constraints: [
        ['financial_batches', 'financial_batches_chk'],
        ['financial_batches', 'financial_batches_tenantId_fkey'],
        ['financial_batches', 'financial_batches_actorId_fkey'],
        ['financial_records', 'financial_records_batchId_fkey'],
      ],
    },
    async preflight(c) {
      const blockers = [];
      for (const t of ['tenants', 'users', 'financial_records']) {
        if (!(await tableExists(c, t))) blockers.push({ code: 'DEPENDENCY_MISSING', object: t });
      }
      // A batchId column left by a partial earlier attempt must be a text
      // column whose values reference existing batches.
      if (await columnExists(c, 'financial_records', 'batchId')) {
        const typ = await one(c, `SELECT data_type FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'financial_records' AND column_name = 'batchId'`);
        if (typ?.data_type !== 'text') blockers.push({ code: 'BATCH_COLUMN_TYPE_CONFLICT', object: 'financial_records.batchId', found: typ?.data_type ?? null });
        const hasBatches = await tableExists(c, 'financial_batches');
        const orphan = await one(c, `SELECT count(*)::int n FROM "financial_records" r WHERE r."batchId" IS NOT NULL
          ${hasBatches ? 'AND NOT EXISTS (SELECT 1 FROM "financial_batches" b WHERE b."id" = r."batchId")' : ''}`);
        if (orphan.n) blockers.push({ code: 'BATCH_REFERENCE_ORPHANED', object: 'financial_records.batchId', count: orphan.n });
      }
      // Rows already present (a partial earlier attempt) must satisfy the CHECK.
      const cols = ['idempotencyKey', 'requestHash', 'currency', 'amountPerEmployee', 'employeeCount', 'totalAmount'];
      let shaped = await tableExists(c, 'financial_batches');
      for (const k of cols) if (shaped && !(await columnExists(c, 'financial_batches', k))) shaped = false;
      if (shaped) {
        const bad = await one(c, `SELECT count(*)::int n FROM "financial_batches"
          WHERE length("idempotencyKey") NOT BETWEEN 8 AND 100 OR "requestHash" !~ '^[0-9a-f]{64}$' OR "currency" !~ '^[A-Z]{3}$'
             OR "amountPerEmployee" <= 0 OR "employeeCount" < 1 OR "totalAmount" <> "amountPerEmployee" * "employeeCount"`);
        if (bad.n) blockers.push({ code: 'FINANCIAL_BATCHES_VIOLATE_CHECK', object: 'financial_batches', count: bad.n });
      }
      return blockers;
    },
  },
  // ── Phase 7A-RBAC (D-07 / REV-078) ────────────────────────────────────────
  saas_p7a_rbac_1_role_permission_history: {
    // Additive: one new history table, no foreign keys; roles, permissions
    // and role_permissions are only read by the supported permission tools,
    // never changed by this migration. No data is written: grants that
    // existed before keep an UNKNOWN origin (no invented history).
    touches: ['roles', 'permissions', 'role_permissions'],
    objects: {
      tables: ['role_permission_changes'],
      indexes: ['role_permission_changes_role_permission_idx', 'role_permission_changes_changeSetId_idx'],
      constraints: [['role_permission_changes', 'role_permission_changes_chk']],
    },
    async preflight(c) {
      const blockers = [];
      for (const t of ['roles', 'permissions', 'role_permissions']) {
        if (!(await tableExists(c, t))) blockers.push({ code: 'DEPENDENCY_MISSING', object: t });
      }
      // A table left by a partial earlier attempt must have the expected
      // shape and its rows must satisfy the CHECK about to be added.
      if (await tableExists(c, 'role_permission_changes')) {
        const cols = ['roleId', 'roleName', 'permissionId', 'permissionName', 'operation', 'previousState', 'newState', 'source', 'approvalRef', 'changeSetId', 'changeSetChecksum', 'releaseSha', 'scope'];
        const missing = [];
        for (const k of cols) if (!(await columnExists(c, 'role_permission_changes', k))) missing.push(k);
        if (missing.length) blockers.push({ code: 'HISTORY_TABLE_SHAPE_CONFLICT', object: 'role_permission_changes', missing });
        else {
          const bad = await one(c, `SELECT count(*)::int n FROM "role_permission_changes"
            WHERE NOT ((("operation" = 'GRANT' AND "previousState" = 'ABSENT' AND "newState" = 'GRANTED')
                        OR ("operation" = 'REVOKE' AND "previousState" = 'GRANTED' AND "newState" = 'ABSENT'))
                   AND "source" IN ('FRESH_INSTALL','ROLE_INIT','ROLE_CREATE','ROLES_UI','CHANGE_SET','ROLE_HARD_DELETE')
                   AND "scope" = 'GLOBAL_ROLE')`);
          if (bad.n) blockers.push({ code: 'HISTORY_ROWS_VIOLATE_CHECK', object: 'role_permission_changes', count: bad.n });
        }
      }
      return blockers;
    },
  },
};
