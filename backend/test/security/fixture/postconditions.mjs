// Fixture integrity rules (REV-014).
//
// 1. MIGRATION_POSTCONDITIONS: a folder migration whose SQL FAILS when it is
//    executed may be recorded as applied ONLY if every postcondition listed
//    here for that migration holds in the database, verified independently
//    of the migration itself. Each such case is reported as a documented
//    exception. A failed migration without postconditions, or with an
//    unsatisfied postcondition, is NOT recorded as applied and the fixture is
//    DEGRADED.
// 2. TABLE_AREAS: which test areas depend on which tables. A startup-DDL or
//    migration problem touching a table qualifies (or blocks) those areas.
// 3. AREA_PRECONDITIONS: schema objects each test area needs; verified after
//    the fixture is built. A missing object blocks the area.
//
// Postconditions are SELECT-only queries returning one boolean column `ok`.
// Each may carry an `impact` describing what an UNSATISFIED check means for
// the suite. Without `impact` an unsatisfied postcondition BLOCKS every area
// that touches the migration's tables. `impact.effect = 'qualify'` is allowed
// only when the missing object cannot influence any test, AND a SELECT-only
// `verifyAfterRun` query proves after the run that the tests never created
// the data the missing object would constrain; if that query fails the area
// becomes BLOCKED after all (checked by run.mjs).

export const MIGRATION_POSTCONDITIONS = Object.freeze({
  saas_phase249_attendance_locked_period_tenant: [
    { what: 'column attendance_locked_periods."tenantId" exists (text)',
      sql: `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'attendance_locked_periods' AND column_name = 'tenantId' AND data_type = 'text') AS ok` },
    { what: 'index attendance_locked_periods_tenantId_idx exists',
      sql: `SELECT to_regclass('public."attendance_locked_periods_tenantId_idx"') IS NOT NULL AS ok` },
    { what: 'no global unique (year, month) without tenant (old attendance_locked_periods_year_month_key absent)',
      sql: `SELECT to_regclass('public.attendance_locked_periods_year_month_key') IS NULL
                AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'attendance_locked_periods_year_month_key') AS ok` },
    { what: 'unique index attendance_locked_periods_tenant_year_month_key on exactly ("tenantId", year, month)',
      sql: `SELECT EXISTS (
              SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
              WHERE c.relname = 'attendance_locked_periods_tenant_year_month_key' AND i.indisunique
                AND i.indrelid = 'attendance_locked_periods'::regclass AND i.indpred IS NULL
                AND (SELECT array_agg(a.attname::text ORDER BY k.ord) FROM unnest(i.indkey) WITH ORDINALITY k(attnum, ord)
                     JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum) = ARRAY['tenantId','year','month']) AS ok` },
    { what: 'partial unique index attendance_locked_periods_global_year_month_uq on (year, month) WHERE "tenantId" IS NULL',
      sql: `SELECT EXISTS (
              SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
              WHERE c.relname = 'attendance_locked_periods_global_year_month_uq' AND i.indisunique
                AND pg_get_expr(i.indpred, i.indrelid) ILIKE '%"tenantId" IS NULL%') AS ok`,
      impact: {
        effect: 'qualify',
        areas: ['attendance'],
        rationale: 'The index only enforces "one global lock per (year, month)" for rows with tenantId NULL. '
          + 'The fixture seeds no locked periods and no attendance test locks a period, so no tested request can '
          + 'depend on it. Attendance results are QUALIFIED (schema not identical to a fully migrated database), not blocked.',
        verifyAfterRun: { what: 'no locked period exists after the run', sql: `SELECT count(*) = 0 AS ok FROM attendance_locked_periods` },
      } },
  ],
});

export const TABLE_AREAS = Object.freeze({
  attendance_locked_periods: ['attendance'],
  attendance_records: ['attendance'],
  finance_transaction_types: [],            // finance is not covered by the suite
  documents: ['documents', 'notifications', 'recycle-bin', 'compliance', 'reports'],
  employees: ['employees', 'documents', 'attendance'],
});

const t = (table) => ({ what: `table ${table} exists`, sql: `SELECT to_regclass('public.${table}') IS NOT NULL AS ok` });
const sec35Index = (name, tail) => ({
  what: `unique index ${name} ${tail}`,
  sql: `SELECT EXISTS (SELECT 1 FROM pg_indexes WHERE tablename = 'attendance_locked_periods' AND indexname = '${name}'
          AND indexdef LIKE 'CREATE UNIQUE INDEX%' AND regexp_replace(indexdef, '^.* USING btree ', '') = '${tail.replace(/'/g, "''")}') AS ok`,
});
const col = (table, column) => ({ what: `column ${table}."${column}" exists`, sql: `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = '${table}' AND column_name = '${column}') AS ok` });

// Phase 4 (BD-32 / BD-30 / BD-33): migration saas_bd32_unified_profile_notes.
const BD32 = [t('profile_notes'), t('profile_note_attachments'),
  ...['isPrivate', 'sourceType', 'sourceStageNoteId', 'deletedById', 'workflowAssignmentId', 'workflowProgressId', 'workflowStageId',
    'workflowStageName', 'originalOwnerType', 'originalOwnerId'].map((c) => col('profile_notes', c)),
  col('profile_note_attachments', 'deletedAt'), col('profile_note_attachments', 'deletedById'),
  { what: 'unique index profile_notes_sourceStageNoteId_key on ("sourceStageNoteId")',
    sql: `SELECT EXISTS (SELECT 1 FROM pg_indexes WHERE tablename = 'profile_notes' AND indexname = 'profile_notes_sourceStageNoteId_key'
            AND indexdef LIKE 'CREATE UNIQUE INDEX%' AND regexp_replace(indexdef, '^.* USING btree ', '') = '("sourceStageNoteId")') AS ok` },
  ...['profile_notes_source_type_chk', 'profile_notes_stage_source_chk', 'profile_notes_original_owner_chk'].map((name) => ({
    what: `CHECK ${name}`,
    sql: `SELECT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = '${name}' AND contype = 'c' AND conrelid = 'profile_notes'::regclass) AS ok` }))];

// Phase 4 (TW-005-SCHEMA): migration saas_tw005_document_procurement.
const TW005 = [t('document_procurements'),
  ...['tenantId', 'ownerType', 'ownerId', 'documentTypeId', 'status', 'note', 'createdById', 'updatedById'].map((c) => col('document_procurements', c)),
  { what: 'enum DocumentProcurementStatus = REQUESTED, APPLIED, IN_PROGRESS, RECEIVED, CANCELLED',
    sql: `SELECT string_agg(e.enumlabel, ',' ORDER BY e.enumsortorder) = 'REQUESTED,APPLIED,IN_PROGRESS,RECEIVED,CANCELLED' AS ok
            FROM pg_enum e JOIN pg_type ty ON ty.oid = e.enumtypid WHERE ty.typname = 'DocumentProcurementStatus'` },
  { what: 'DocumentStatus unchanged (PENDING, VERIFIED, REJECTED, EXPIRED, EXPIRING_SOON)',
    sql: `SELECT string_agg(e.enumlabel, ',' ORDER BY e.enumlabel) = 'EXPIRED,EXPIRING_SOON,PENDING,REJECTED,VERIFIED' AS ok
            FROM pg_enum e JOIN pg_type ty ON ty.oid = e.enumtypid WHERE ty.typname = 'DocumentStatus'` },
  { what: 'unique index document_procurements_ownerType_ownerId_documentTypeId_key',
    sql: `SELECT EXISTS (SELECT 1 FROM pg_indexes WHERE tablename = 'document_procurements' AND indexname = 'document_procurements_ownerType_ownerId_documentTypeId_key'
            AND indexdef LIKE 'CREATE UNIQUE INDEX%' AND regexp_replace(indexdef, '^.* USING btree ', '') = '("ownerType", "ownerId", "documentTypeId")') AS ok` },
  { what: 'FK document_procurements_documentTypeId_fkey -> document_types(id) ON DELETE RESTRICT',
    sql: `SELECT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'document_procurements_documentTypeId_fkey' AND contype = 'f'
            AND confrelid = 'document_types'::regclass AND confdeltype = 'r') AS ok` },
  { what: 'CHECK document_procurements_owner_type_chk',
    sql: `SELECT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'document_procurements_owner_type_chk' AND contype = 'c') AS ok` }];

export const AREA_PRECONDITIONS = Object.freeze({
  auth: [t('users'), t('tenant_memberships'), col('users', 'refreshToken')],
  documents: [t('documents'), col('documents', 'tenantId'), t('employment_contracts'),
    // Phase 4 (TW-006-SCHEMA): migration saas_tw006_contract_termination_document.
    col('employment_contracts', 'terminationDocumentId'),
    { what: 'unique index employment_contracts_terminationDocumentId_key on ("terminationDocumentId")',
      sql: `SELECT EXISTS (SELECT 1 FROM pg_indexes WHERE tablename = 'employment_contracts' AND indexname = 'employment_contracts_terminationDocumentId_key'
              AND indexdef LIKE 'CREATE UNIQUE INDEX%' AND regexp_replace(indexdef, '^.* USING btree ', '') = '("terminationDocumentId")') AS ok` },
    { what: 'FK employment_contracts_terminationDocumentId_fkey -> documents(id) ON DELETE SET NULL',
      sql: `SELECT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'employment_contracts_terminationDocumentId_fkey' AND contype = 'f'
              AND confrelid = 'documents'::regclass AND confdeltype = 'n') AS ok` },
    { what: 'CHECK employment_contracts_termination_not_contract_doc_chk',
      sql: `SELECT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'employment_contracts_termination_not_contract_doc_chk' AND contype = 'c') AS ok` },
    ...TW005],
  employees: [t('employees'), col('employees', 'tenantId'), t('employee_agency_access')],
  workflow: [t('workflows'), t('workflow_stages'), t('workflow_stage_users'), t('candidate_workflow_assignments'), t('candidate_stage_progress'),
    t('candidate_stage_approvals'), t('candidate_stage_notes'), t('employee_workflow_assignments'), t('employee_stage_approvals'), t('stage_templates'), t('employee_stages'),
    ...BD32],
  applicants: [t('applicants'), t('identifier_sequences'), ...BD32, ...TW005],
  notifications: [t('notifications'), t('notification_preferences')],
  attendance: [t('attendance_records'), t('attendance_locked_periods'), col('attendance_locked_periods', 'tenantId'),
    // Phase 3 (SEC-35): the corrected lock uniqueness (migration saas_sec35_attendance_lock_isolation).
    sec35Index('attendance_locked_periods_employee_month_uq', '("employeeId", year, month) WHERE ("employeeId" IS NOT NULL)'),
    sec35Index('attendance_locked_periods_tenant_month_uq', '("tenantId", year, month) WHERE (("employeeId" IS NULL) AND ("tenantId" IS NOT NULL))'),
    sec35Index('attendance_locked_periods_legacy_global_month_uq', '(year, month) WHERE (("employeeId" IS NULL) AND ("tenantId" IS NULL))'),
    { what: 'no other unique index on attendance_locked_periods (pre-SEC-35 tenant-month / global-month uniques absent)',
      sql: `SELECT NOT EXISTS (SELECT 1 FROM pg_index x JOIN pg_class c ON c.oid = x.indexrelid
              WHERE x.indrelid = 'attendance_locked_periods'::regclass AND x.indisunique AND NOT x.indisprimary
                AND c.relname NOT IN ('attendance_locked_periods_employee_month_uq', 'attendance_locked_periods_tenant_month_uq',
                                      'attendance_locked_periods_legacy_global_month_uq')) AS ok` }],
  'recycle-bin': [col('documents', 'deletedAt')],
  compliance: [t('compliance_alerts')],
  'profile-notes': [...BD32],
  logs: [t('audit_logs')],
  reports: [t('reports'), col('reports', 'tenantId')],
  rbac: [t('roles'), t('permissions'), t('role_permissions')],
});
