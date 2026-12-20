// Phase 7A (P7-MIG-01 / L-2 / A5) — THE release migration inventory.
//
// One place declares:
//   * the original-import baseline revision and the 13 historical folder
//     migrations it already contains (recorded at install only after their
//     postconditions are verified — never re-executed);
//   * the RELEASE migrations, in the order they must run. The order is
//     derived from the files' own dependencies (doc 69 §inventory):
//       consolidation first (later migrations assume the former start-up
//       objects, e.g. tw006 alters employment_contracts, twp6_1 alters
//       notification_email_outbox);
//       sec35 before anything else that touches attendance locks;
//       tw006 → bd32 → tw005 (Phase 4, independent tables, original order);
//       tw023 → tw022 → tw021 (Phase 5; tw021 alters the outbox that
//       consolidation creates);
//       twp6_1 … twp6_5 (Phase 6; twp6_2 references document_types rows
//       used by tw005; twp6_5 references financial_records);
//       p7a_rbac_1 (Phase 7A-RBAC, D-07: role-permission history; independent
//       new table, appended last so earlier checksums and order are kept).
//
// prisma/release/release-manifest.json is the APPROVED, checksummed form of
// this list (written by `node scripts/release/release-manifest.mjs --write`,
// reviewed, committed). The release tool and the application's read-only
// schema-readiness check both refuse when a file differs from it.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const BACKEND = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const BASELINE_REVISION = '63527e88f8b4b93c02cddeb78912b69be2028526';

export const HISTORICAL_MIGRATIONS = Object.freeze([
  'profile_notes',
  'saas_phase0_foundations',
  'saas_phase1_tenant_backfill_prepare',
  'saas_phase249_attendance_locked_period_tenant',
  'saas_phase263_workflow_tenant_scope',
  'saas_phase29_jobads_tenantid',
  'saas_phase2_tenantid_denorm',
  'saas_phase310_platform_audit_log',
  'saas_phase316_jobtype_soft_delete',
  'saas_phase319_workshop_tenant_scope',
  'saas_phase33_per_tenant_uniques',
  'saas_phase34_drop_employee_global_uniques',
  'saas_phase39_drop_agency_is_system',
]);

export const RELEASE_MIGRATIONS = Object.freeze([
  'saas_p7a_1_startup_schema_consolidation',
  'saas_sec35_attendance_lock_isolation',
  'saas_tw006_contract_termination_document',
  'saas_bd32_unified_profile_notes',
  'saas_tw005_document_procurement',
  'saas_tw023_document_notification_mute',
  'saas_tw022_expiry_reminder_intervals',
  'saas_tw021_notification_delivery_controls',
  'saas_twp6_1_notification_reliability',
  'saas_twp6_2_document_requirement_refs',
  'saas_twp6_3_note_reminders',
  'saas_twp6_4_appointments',
  'saas_twp6_5_financial_batches',
  'saas_p7a_rbac_1_role_permission_history',
]);

export const MANIFEST_PATH = join(BACKEND, 'prisma', 'release', 'release-manifest.json');
const sha256 = (b) => createHash('sha256').update(b).digest('hex');
export const migrationChecksum = (name) => sha256(readFileSync(join(BACKEND, 'prisma', 'migrations', name, 'migration.sql')));

export function buildManifest() {
  const baseline = JSON.parse(readFileSync(join(BACKEND, 'prisma', 'release', 'baseline', 'baseline.json'), 'utf8'));
  const bfile = (f) => sha256(readFileSync(join(BACKEND, 'prisma', 'release', 'baseline', f)));
  return {
    kind: 'tempworks-release-migration-manifest',
    version: 1,
    baseline: {
      sourceRevision: BASELINE_REVISION,
      schemaFile: 'baseline/original-import-baseline.sql', schemaFileSha256: bfile('original-import-baseline.sql'),
      referenceDataFile: 'baseline/original-import-reference-data.sql', referenceDataFileSha256: bfile('original-import-reference-data.sql'),
      catalogSha256: baseline.catalogSha256,
    },
    historical: HISTORICAL_MIGRATIONS.map((name, i) => ({ order: i + 1, name, checksum: migrationChecksum(name) })),
    release: RELEASE_MIGRATIONS.map((name, i) => ({ order: i + 1, name, checksum: migrationChecksum(name) })),
    expectedSchemaFile: 'expected-schema.json',
    // Doc 100 (F-1): the approved historical foreign-key exceptions. Readiness accepts a
    // NOT VALID foreign key only when this file matches the approved checksum.
    fkValidationExceptions: { file: 'fk-validation-exceptions.json', sha256: sha256(readFileSync(join(BACKEND, 'prisma', 'release', 'fk-validation-exceptions.json'))) },
  };
}

/** Differences between the committed manifest and the files (empty = consistent). */
export function verifyManifest() {
  let committed;
  try { committed = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')); } catch { return [{ problem: 'MANIFEST_MISSING' }]; }
  const now = buildManifest();
  const out = [];
  if (JSON.stringify(committed.baseline) !== JSON.stringify(now.baseline)) out.push({ problem: 'BASELINE_FILES_DIFFER' });
  if (JSON.stringify(committed.fkValidationExceptions ?? null) !== JSON.stringify(now.fkValidationExceptions)) out.push({ problem: 'FK_VALIDATION_EXCEPTIONS_DIFFER' });
  for (const kind of ['historical', 'release']) {
    if (committed[kind].length !== now[kind].length) out.push({ problem: `${kind.toUpperCase()}_LIST_DIFFERS` });
    for (const m of now[kind]) {
      const c = committed[kind].find((x) => x.name === m.name);
      if (!c) out.push({ problem: 'NOT_IN_APPROVED_MANIFEST', name: m.name });
      else if (c.checksum !== m.checksum) out.push({ problem: 'CHECKSUM_DIFFERS_FROM_APPROVED_MANIFEST', name: m.name });
      else if (c.order !== m.order) out.push({ problem: 'ORDER_DIFFERS', name: m.name });
    }
  }
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv.includes('--write')) {
    writeFileSync(MANIFEST_PATH, JSON.stringify(buildManifest(), null, 2) + '\n');
    console.log(`written ${MANIFEST_PATH.replace(BACKEND, '<repo>/backend')}`);
  } else {
    const d = verifyManifest();
    console.log(JSON.stringify({ consistent: d.length === 0, differences: d }, null, 2));
    process.exitCode = d.length ? 1 : 0;
  }
}
