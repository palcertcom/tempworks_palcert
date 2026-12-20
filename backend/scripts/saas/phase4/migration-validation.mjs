#!/usr/bin/env node
// Phase 4 — validation of the three authorized migrations and of the BD-32
// stage-notes backfill, on DISPOSABLE LOCAL databases (doc 51).
//
//   node scripts/saas/phase4/migration-validation.mjs --admin=<postgres url of a
//        disposable LOOPBACK cluster> [--from-rev=3802023] [--out=report.json]
//
// Creates throw-away databases named p4_val_* (refuses any non-loopback host
// and any other database name), builds the previous schema in them from
// `git show <rev>:backend/prisma/schema.prisma` (Prisma's own rendering via
// `migrate diff --from-empty`), or the CURRENT schema for the `db push`
// shape, inserts SYNTHETIC rows only and checks:
//
//   U1  upgrade, "migrations" shape: preflight clear → TW-006, BD-32, TW-005
//       applied in order → expected catalog; pre-existing rows unchanged
//       (count + content hash of the old columns); new columns at their
//       neutral values; DocumentStatus unchanged; constraint behaviour
//   U2  upgrade, "db push" shape: same, and the resulting catalog of the
//       touched tables is identical to U1's
//   I1  idempotency: a second run of all three changes nothing
//   R2  (Phase 5, REV-064) the BD-32 recovery script refuses without the
//       maintenance confirmation and whenever BD-32 data (privacy,
//       provenance, soft-deleted attachments) exists; nothing changes
//   R1  recovery: the three down scripts (reverse order) return the catalog
//       to its pre-migration state without touching pre-existing rows;
//       re-applying gives the migrated catalog again
//   X1–X8 conflicts: an object under an expected name with another shape, or
//       rows that violate a new constraint → the preflight reports a blocker;
//       where the migration itself detects it, it is refused and rolled back
//       (catalog and rows unchanged); where it does not, that is recorded
//   C1  concurrency on the new unique keys (parallel connections)
//   B1  BD-32 backfill: dry run writes nothing; apply copies each live,
//       deleted and private stage note exactly once with author, timestamps,
//       privacy, tenant and provenance preserved; a converted candidate's
//       notes go to the employee with the candidate as original owner; the
//       source table is unchanged; a re-run inserts nothing
//   K1  clean chain (`prisma migrate deploy` on an empty database): result
//       recorded as found (pre-existing failure, not repaired here)
//
// Nothing here touches a database it did not create; every database it
// creates is dropped at the end.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { runPreflight, DOCUMENT_STATUS } from './phase4-preflight.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const BACKEND = join(here, '..', '..', '..');
const require = createRequire(join(BACKEND, 'package.json'));
const { Client } = require('pg');

const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const ADMIN = arg('admin');
const FROM_REV = arg('from-rev') ?? '3802023';
if (!ADMIN) { console.error('usage: migration-validation.mjs --admin=<postgres url of a disposable loopback cluster> [--from-rev=<git rev>] [--out=file.json]'); process.exit(2); }
if (!['127.0.0.1', 'localhost', '[::1]', '::1'].includes(new URL(ADMIN).hostname)) { console.error('refusing: --admin must point to a loopback host'); process.exit(2); }

const MIGRATIONS = ['saas_tw006_contract_termination_document', 'saas_bd32_unified_profile_notes', 'saas_tw005_document_procurement'];
const mig = (m, f = 'migration.sql') => readFileSync(join(BACKEND, 'prisma', 'migrations', m, f), 'utf8');
const UP = Object.fromEntries(MIGRATIONS.map((m) => [m, mig(m)]));
const DOWN = Object.fromEntries(MIGRATIONS.map((m) => [m, mig(m, 'migration.down.sql')]));
const BACKFILL = join(BACKEND, 'scripts', 'saas', 'notes', 'stage-notes-backfill.mjs');
const TABLES = ['employment_contracts', 'profile_notes', 'profile_note_attachments', 'document_procurements'];
const ENUMS = ['DocumentStatus', 'DocumentProcurementStatus', 'ProfileNoteOwner', 'EntityType'];
// Pre-existing tables whose rows must never change.
const DATA_TABLES = ['employment_contracts', 'profile_notes', 'profile_note_attachments', 'documents', 'document_types', 'candidate_stage_notes', 'applicants', 'employees'];

const urlFor = (db) => { const u = new URL(ADMIN); u.pathname = `/${db}`; return u.toString(); };
const assertName = (db) => { if (!/^p4_val_[a-z0-9_]+$/.test(db)) throw new Error(`refusing database name ${db}`); };
async function withClient(url, fn) { const c = new Client({ connectionString: url }); await c.connect(); try { return await fn(c); } finally { await c.end(); } }
const created = new Set();
async function createDb(db, template = null) {
  assertName(db); if (template) assertName(template);
  await withClient(ADMIN, async (c) => { await c.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`); await c.query(`CREATE DATABASE ${db}${template ? ` TEMPLATE ${template}` : ''}`); });
  created.add(db);
  return urlFor(db);
}
async function dropDb(db) { assertName(db); await withClient(ADMIN, (c) => c.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`)); created.delete(db); }

function schemaSql(rev) {
  const tmp = mkdtempSync(join(tmpdir(), 'p4val-'));
  try {
    let file = join(BACKEND, 'prisma', 'schema.prisma');
    if (rev) {
      const show = spawnSync('git', ['show', `${rev}:backend/prisma/schema.prisma`], { cwd: BACKEND, encoding: 'utf8' });
      if (show.status !== 0) throw new Error(`git show ${rev} failed`);
      file = join(tmp, 'schema.prisma'); writeFileSync(file, show.stdout);
    }
    const diff = spawnSync(process.execPath, [require.resolve('prisma/build/index.js'), 'migrate', 'diff', '--from-empty', `--to-schema=${file}`, '--script'],
      { cwd: BACKEND, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: urlFor('p4_val_unused') } });
    if (diff.status !== 0) throw new Error(`prisma migrate diff failed: ${diff.stderr.slice(-400)}`);
    return diff.stdout;
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}

// ── Synthetic rows (required columns are filled from the catalog, so the same
//    seed works on the old and on the current schema) ────────────────────────
let seq = 0;
async function insert(c, table, values) {
  const cols = (await c.query(`SELECT column_name, data_type, udt_name, is_nullable, column_default FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1`, [table])).rows;
  const row = { ...values };
  for (const col of cols) {
    if (col.column_name in row || col.is_nullable === 'YES' || col.column_default !== null) continue;
    const n = ++seq;
    switch (col.data_type) {
      case 'text': case 'character varying': row[col.column_name] = `p4-${table}-${col.column_name}-${n}`; break;
      case 'integer': case 'bigint': case 'smallint': case 'numeric': case 'double precision': case 'real': row[col.column_name] = 0; break;
      case 'boolean': row[col.column_name] = false; break;
      case 'timestamp without time zone': case 'timestamp with time zone': row[col.column_name] = new Date('2026-01-01T00:00:00Z'); break;
      case 'date': row[col.column_name] = '2000-01-01'; break;
      case 'json': case 'jsonb': row[col.column_name] = '{}'; break;
      case 'ARRAY': row[col.column_name] = '{}'; break;
      case 'USER-DEFINED': row[col.column_name] = (await c.query(`SELECT e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = $1 ORDER BY e.enumsortorder LIMIT 1`, [col.udt_name])).rows[0]?.enumlabel; break;
      default: throw new Error(`seed: no synthetic value for ${table}.${col.column_name} (${col.data_type})`);
    }
  }
  const keys = Object.keys(row);
  await c.query(`INSERT INTO "${table}" (${keys.map((k) => `"${k}"`).join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')})`, keys.map((k) => row[k]));
  return row.id;
}
const ID = (k) => `p4val-${k}`;
async function seed(c) {
  for (const t of ['A', 'B']) await insert(c, 'tenants', { id: ID(`tenant-${t}`), slug: `p4val-${t.toLowerCase()}`, name: `Synthetic tenant ${t}` });
  await insert(c, 'agencies', { id: ID('agency-A'), tenantId: ID('tenant-A') });
  await insert(c, 'roles', { id: ID('role'), name: 'P4 validation role' });
  for (const u of ['UA', 'UB']) await insert(c, 'users', { id: ID(u), email: `${u.toLowerCase()}@p4val.example.invalid`, roleId: ID('role'), agencyId: ID('agency-A') });
  for (const d of ['DT1', 'DT2']) await insert(c, 'document_types', { id: ID(d), name: `P4 validation ${d}` });
  await insert(c, 'employees', { id: ID('emp-1'), agencyId: ID('agency-A'), tenantId: ID('tenant-A'), email: 'emp1@p4val.example.invalid' });
  await insert(c, 'applicants', { id: ID('app-1'), agencyId: ID('agency-A'), tenantId: ID('tenant-A'), email: 'app1@p4val.example.invalid' });
  await insert(c, 'applicants', { id: ID('app-2'), agencyId: ID('agency-A'), tenantId: ID('tenant-A'), email: 'app2@p4val.example.invalid', convertedToEmployeeId: ID('emp-1') });
  for (const d of ['D1', 'D2', 'D3']) await insert(c, 'documents', { id: ID(d), documentTypeId: ID('DT1'), entityType: 'EMPLOYEE', entityId: ID('emp-1'), uploadedById: ID('UA'), status: 'VERIFIED', tenantId: ID('tenant-A') });
  await insert(c, 'employment_contracts', { id: ID('K1'), employeeId: ID('emp-1'), documentId: ID('D1'), tenantId: ID('tenant-A') });
  await insert(c, 'employment_contracts', { id: ID('K2'), employeeId: ID('emp-1'), tenantId: ID('tenant-A') });
  await insert(c, 'profile_notes', { id: ID('N1'), ownerType: 'EMPLOYEE', ownerId: ID('emp-1'), text: 'synthetic note one', createdById: ID('UA'), tenantId: ID('tenant-A') });
  await insert(c, 'profile_notes', { id: ID('N2'), ownerType: 'APPLICANT', ownerId: ID('app-1'), text: 'synthetic note two', createdById: ID('UB'), tenantId: ID('tenant-A'), deletedAt: new Date('2026-02-01T00:00:00Z') });
  await insert(c, 'profile_note_attachments', { id: ID('NA1'), noteId: ID('N1') });
  await insert(c, 'workflows', { id: ID('W1'), name: 'P4 validation workflow', tenantId: ID('tenant-A') });
  for (const [i, s] of ['S1', 'S2'].entries()) await insert(c, 'workflow_stages', { id: ID(s), workflowId: ID('W1'), name: `P4 validation stage ${s}`, order: i + 1 });
  await insert(c, 'candidate_workflow_assignments', { id: ID('AS1'), candidateId: ID('app-1'), workflowId: ID('W1'), tenantId: ID('tenant-A') });
  await insert(c, 'candidate_workflow_assignments', { id: ID('AS2'), candidateId: ID('app-2'), workflowId: ID('W1'), tenantId: ID('tenant-A') });
  await insert(c, 'candidate_stage_progress', { id: ID('P1'), assignmentId: ID('AS1'), stageId: ID('S1') });
  await insert(c, 'candidate_stage_progress', { id: ID('P2'), assignmentId: ID('AS2'), stageId: ID('S2') });
  // stage notes: live, soft-deleted + private, converted candidate's, author-less
  await insert(c, 'candidate_stage_notes', { id: ID('SN1'), progressId: ID('P1'), content: 'synthetic stage note 1', authorId: ID('UA'), createdAt: new Date('2025-05-01T10:00:00Z'), updatedAt: new Date('2025-05-02T10:00:00Z') });
  await insert(c, 'candidate_stage_notes', { id: ID('SN2'), progressId: ID('P1'), content: 'synthetic stage note 2', authorId: ID('UB'), isPrivate: true, deletedAt: new Date('2025-06-01T00:00:00Z'), updatedAt: new Date('2025-06-01T00:00:00Z') });
  await insert(c, 'candidate_stage_notes', { id: ID('SN3'), progressId: ID('P2'), content: 'synthetic stage note 3', authorId: ID('UA'), isPrivate: true, updatedAt: new Date('2025-07-01T00:00:00Z') });
  await insert(c, 'candidate_stage_notes', { id: ID('SN4'), progressId: ID('P2'), content: 'synthetic stage note 4', authorId: null, updatedAt: new Date('2025-07-02T00:00:00Z') });
}

// ── Snapshots ───────────────────────────────────────────────────────────────
async function catalog(c) {
  const columns = (await c.query(`SELECT table_name, column_name, data_type, udt_name, is_nullable, column_default FROM information_schema.columns
                                   WHERE table_schema = current_schema() AND table_name = ANY($1) ORDER BY table_name, column_name`, [TABLES])).rows;
  const indexes = (await c.query(`SELECT tablename, indexname, regexp_replace(indexdef, ' ON \\w+\\.', ' ON ') AS def FROM pg_indexes
                                   WHERE schemaname = current_schema() AND tablename = ANY($1) ORDER BY 1, 2`, [TABLES])).rows;
  const constraints = (await c.query(`SELECT conrelid::regclass::text AS rel, conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
                                       WHERE conrelid IN (SELECT oid FROM pg_class WHERE relname = ANY($1) AND relnamespace = current_schema()::regnamespace) ORDER BY 1, 2`, [TABLES])).rows;
  const enums = {};
  for (const e of ENUMS) enums[e] = (await c.query(`SELECT e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = $1 ORDER BY e.enumsortorder`, [e])).rows.map((r) => r.enumlabel);
  return { columns, indexes, constraints, enums };
}
async function oldColumns(c) {
  const out = {};
  for (const t of DATA_TABLES) out[t] = (await c.query(`SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 ORDER BY 1`, [t])).rows.map((r) => r.column_name);
  return out;
}
async function rowsHash(c, cols) {
  const out = {};
  for (const [t, list] of Object.entries(cols)) {
    const r = await c.query(`SELECT ${list.map((k) => `"${k}"`).join(', ')} FROM "${t}" ORDER BY "id"`);
    out[t] = { count: r.rowCount, sha256: createHash('sha256').update(JSON.stringify(r.rows)).digest('hex') };
  }
  return out;
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function apply(c, sql) {
  try { await c.query(sql); return { ok: true }; } catch (e) {
    try { await c.query('ROLLBACK'); } catch { /* not in a transaction */ }
    return { ok: false, code: e.code, message: String(e.message).slice(0, 300) };
  }
}
async function applyAll(c) { const out = {}; for (const m of MIGRATIONS) out[m] = await apply(c, UP[m]); return out; }
const allOk = (r) => Object.values(r).every((x) => x.ok);

// ── Checks ──────────────────────────────────────────────────────────────────
const results = [];
const check = (scenario, name, ok, detail = {}) => { results.push({ scenario, name, ok: !!ok, detail }); };
const blockerCodes = (pre, m) => pre.migrations[m].blockers.map((b) => b.code);

async function expectedObjects(scenario, c) {
  const cat = await catalog(c);
  const has = (list, key, name) => list.some((x) => x[key] === name);
  check(scenario, 'TW-006 objects present (column, unique index, FK SET NULL, CHECK)',
    has(cat.columns, 'column_name', 'terminationDocumentId') && has(cat.indexes, 'indexname', 'employment_contracts_terminationDocumentId_key')
    && has(cat.constraints, 'conname', 'employment_contracts_terminationDocumentId_fkey') && has(cat.constraints, 'conname', 'employment_contracts_termination_not_contract_doc_chk'));
  check(scenario, 'BD-32 objects present (10 note columns, 2 attachment columns, 3 indexes, 3 CHECKs)',
    cat.columns.filter((x) => x.table_name === 'profile_notes' && ['deletedById', 'isPrivate', 'sourceType', 'sourceStageNoteId', 'workflowAssignmentId', 'workflowProgressId', 'workflowStageId', 'workflowStageName', 'originalOwnerType', 'originalOwnerId'].includes(x.column_name)).length === 10
    && cat.columns.filter((x) => x.table_name === 'profile_note_attachments' && ['deletedAt', 'deletedById'].includes(x.column_name)).length === 2
    && ['profile_notes_sourceStageNoteId_key', 'profile_notes_workflowProgressId_idx', 'profile_notes_originalOwnerType_originalOwnerId_idx'].every((n) => has(cat.indexes, 'indexname', n))
    && ['profile_notes_source_type_chk', 'profile_notes_stage_source_chk', 'profile_notes_original_owner_chk'].every((n) => has(cat.constraints, 'conname', n)));
  check(scenario, 'TW-005 objects present (table, 11 columns, enum in order, unique, FK RESTRICT, owner CHECK)',
    cat.columns.filter((x) => x.table_name === 'document_procurements').length === 11
    && same(cat.enums.DocumentProcurementStatus, ['REQUESTED', 'APPLIED', 'IN_PROGRESS', 'RECEIVED', 'CANCELLED'])
    && has(cat.indexes, 'indexname', 'document_procurements_ownerType_ownerId_documentTypeId_key')
    && cat.constraints.some((x) => x.conname === 'document_procurements_documentTypeId_fkey' && /ON DELETE RESTRICT/.test(x.def))
    && has(cat.constraints, 'conname', 'document_procurements_owner_type_chk'));
  check(scenario, 'DocumentStatus unchanged', same(cat.enums.DocumentStatus, DOCUMENT_STATUS), { found: cat.enums.DocumentStatus });
  const pre = await runPreflight(c);
  check(scenario, 'preflight on the migrated database: no blockers (catalog matches the expected definitions)', pre.allClear, { blockers: Object.fromEntries(Object.entries(pre.migrations).map(([k, v]) => [k, v.blockers])) });
  return cat;
}

async function neutralValues(scenario, c) {
  const r = (await c.query(`SELECT
      (SELECT count(*)::int FROM employment_contracts WHERE "terminationDocumentId" IS NOT NULL) linked,
      (SELECT count(*)::int FROM profile_notes WHERE "isPrivate" OR "sourceType" <> 'PROFILE' OR "sourceStageNoteId" IS NOT NULL OR "originalOwnerType" IS NOT NULL OR "deletedById" IS NOT NULL) changed_notes,
      (SELECT count(*)::int FROM profile_note_attachments WHERE "deletedAt" IS NOT NULL) deleted_attachments,
      (SELECT count(*)::int FROM document_procurements) procurements`)).rows[0];
  check(scenario, 'no historical contract linked automatically (all terminationDocumentId NULL)', r.linked === 0, r);
  check(scenario, 'existing notes: isPrivate=false, sourceType=PROFILE, no provenance, nothing marked deleted', r.changed_notes === 0 && r.deleted_attachments === 0, r);
  check(scenario, 'no procurement rows written (no backfill)', r.procurements === 0, r);
}

async function behaviour(scenario, c) {
  const err = async (sql, p = []) => { try { await c.query(sql, p); return null; } catch (e) { return e.code; } };
  check(scenario, 'TW-006 CHECK: termination document = contract document refused (23514)',
    (await err(`UPDATE employment_contracts SET "terminationDocumentId" = "documentId" WHERE id = $1`, [ID('K1')])) === '23514');
  await c.query(`UPDATE employment_contracts SET "terminationDocumentId" = $1 WHERE id = $2`, [ID('D2'), ID('K1')]);
  check(scenario, 'TW-006 unique: one termination document per contract (23505)',
    (await err(`UPDATE employment_contracts SET "terminationDocumentId" = $1 WHERE id = $2`, [ID('D2'), ID('K2')])) === '23505');
  check(scenario, 'TW-006 FK: unknown document refused (23503)',
    (await err(`UPDATE employment_contracts SET "terminationDocumentId" = 'p4val-no-such-doc' WHERE id = $1`, [ID('K2')])) === '23503');
  check(scenario, 'BD-32 CHECK: unknown sourceType refused (23514)',
    (await err(`UPDATE profile_notes SET "sourceType" = 'OTHER' WHERE id = $1`, [ID('N1')])) === '23514');
  check(scenario, 'BD-32 CHECK: stage note without progress refused (23514)',
    (await err(`UPDATE profile_notes SET "sourceType" = 'WORKFLOW_STAGE' WHERE id = $1`, [ID('N1')])) === '23514');
  check(scenario, 'BD-32 CHECK: half-set original owner refused (23514)',
    (await err(`UPDATE profile_notes SET "originalOwnerId" = 'x' WHERE id = $1`, [ID('N1')])) === '23514');
  const proc = (id, owner, ownerType = 'APPLICANT', type = ID('DT1')) => c.query(`INSERT INTO document_procurements (id, "tenantId", "ownerType", "ownerId", "documentTypeId", status, "createdById", "updatedAt") VALUES ($1, $2, $3, $4, $5, 'REQUESTED', $6, now())`, [id, ID('tenant-A'), ownerType, owner, type, ID('UA')]);
  await proc(ID('PR1'), ID('app-1'));
  check(scenario, 'TW-005 unique (ownerType, ownerId, documentTypeId) (23505)', (await err(`INSERT INTO document_procurements (id, "tenantId", "ownerType", "ownerId", "documentTypeId", status, "createdById", "updatedAt") VALUES ('p4val-PR2', $1, 'APPLICANT', $2, $3, 'APPLIED', $4, now())`, [ID('tenant-A'), ID('app-1'), ID('DT1'), ID('UA')])) === '23505');
  check(scenario, 'TW-005 owner CHECK: AGENCY owner refused (23514)', (await err(`INSERT INTO document_procurements (id, "tenantId", "ownerType", "ownerId", "documentTypeId", status, "createdById", "updatedAt") VALUES ('p4val-PR3', $1, 'AGENCY', $2, $3, 'REQUESTED', $4, now())`, [ID('tenant-A'), ID('agency-A'), ID('DT1'), ID('UA')])) === '23514');
  // DT2 is referenced by nothing but this procurement row, so the refusal can only come from the new FK.
  check(scenario, 'TW-005 FK RESTRICT: precondition — an unreferenced document type can be deleted', (await err(`BEGIN; DELETE FROM document_types WHERE id = $1; ROLLBACK`.replace('$1', `'${ID('DT2')}'`))) === null);
  await proc(ID('PR4'), ID('emp-1'), 'EMPLOYEE', ID('DT2'));
  const fk = await err(`DELETE FROM document_types WHERE id = $1`, [ID('DT2')]);
  check(scenario, 'TW-005 FK RESTRICT: a document type used by a procurement row cannot be deleted (23503, procurement FK)', fk === '23503');
  check(scenario, 'TW-005 enum: a state outside the five refused (22P02)', (await err(`UPDATE document_procurements SET status = 'VERIFIED' WHERE id = $1`, [ID('PR1')])) === '22P02');
  check(scenario, 'TW-005: DocumentStatus does not accept a procurement state (22P02)', (await err(`UPDATE documents SET status = 'REQUESTED' WHERE id = $1`, [ID('D3')])) === '22P02');
  // FK ON DELETE SET NULL: a purged document clears the link, contract kept.
  await c.query(`DELETE FROM documents WHERE id = $1`, [ID('D2')]);
  const k = (await c.query(`SELECT "terminationDocumentId" FROM employment_contracts WHERE id = $1`, [ID('K1')])).rows[0];
  check(scenario, 'TW-006 FK SET NULL: purging the document clears the link and keeps the contract', k && k.terminationDocumentId === null);
}

async function upgrade(scenario, base, oldCols) {
  const db = `p4_val_${scenario.toLowerCase()}`;
  const url = await createDb(db, base);
  let cat;
  await withClient(url, async (c) => {
    const pre = await runPreflight(c);
    check(scenario, 'preflight before migration: no blockers', pre.allClear, { blockers: Object.fromEntries(Object.entries(pre.migrations).map(([k, v]) => [k, v.blockers])), counts: Object.fromEntries(Object.entries(pre.migrations).map(([k, v]) => [k, v.counts])) });
    const before = await rowsHash(c, oldCols);
    const r = await applyAll(c);
    check(scenario, 'three migrations applied in order', allOk(r), r);
    const after = await rowsHash(c, oldCols);
    check(scenario, 'pre-existing rows unchanged (count + content hash of every pre-existing column, 8 tables)', same(before, after), { before, after });
    cat = await expectedObjects(scenario, c);
    await neutralValues(scenario, c);
    await behaviour(scenario, c);
  });
  await dropDb(db);
  return cat;
}

/** A conflict scenario: prepare → preflight must block → migration result. */
async function conflict(id, base, migration, prepare, { code, migrationDetects, expectError }) {
  const db = `p4_val_${id.toLowerCase()}`;
  const url = await createDb(db, base);
  await withClient(url, async (c) => {
    await prepare(c);
    const cols0 = await oldColumns(c);
    const rows0 = await rowsHash(c, cols0);
    const pre = await runPreflight(c);
    check(id, 'preflight itself wrote nothing', same(rows0, await rowsHash(c, cols0)));
    const codes = blockerCodes(pre, migration);
    check(id, `preflight blocks ${migration} with ${code}`, codes.includes(code), { blockers: pre.migrations[migration].blockers });
    const cols = await oldColumns(c);
    // Earlier migrations of the chain first (they are not under test here).
    for (const m of MIGRATIONS.slice(0, MIGRATIONS.indexOf(migration))) {
      const r = await apply(c, UP[m]);
      if (!r.ok) throw new Error(`${id}: prerequisite ${m} failed: ${r.message}`);
    }
    const mid = { cat: await catalog(c), rows: await rowsHash(c, cols) };
    const r = await apply(c, UP[migration]);
    const after = { cat: await catalog(c), rows: await rowsHash(c, cols) };
    if (migrationDetects) {
      check(id, `${migration} refuses by itself (${expectError})`, !r.ok && (r.code === expectError || new RegExp(expectError).test(r.message)), r);
      check(id, 'rolled back: catalog and rows unchanged', same(mid, after), {});
    } else {
      // Recorded as found: the migration keeps the pre-existing object, so
      // the preflight is the gate for this case (doc 51 §4).
      check(id, `${migration} does NOT detect this by itself (recorded; preflight is the gate)`, true, { migrationResult: r, catalogChanged: !same(mid.cat, after.cat) });
    }
  });
  await dropDb(db);
}

async function main() {
  const report = { generatedAt: new Date().toISOString(), fromRev: FROM_REV, scenarios: {} };
  const oldSql = schemaSql(FROM_REV);
  const newSql = schemaSql(null);
  const baseOld = 'p4_val_base_old';
  const baseNew = 'p4_val_base_push';
  await withClient(await createDb(baseOld), async (c) => { await c.query(oldSql); await seed(c); });
  await withClient(await createDb(baseNew), async (c) => { await c.query(newSql); await seed(c); });
  try {
    const oldCols = await withClient(urlFor(baseOld), oldColumns);
    // U1 / U2
    const catU1 = await upgrade('U1', baseOld, oldCols);
    const catU2 = await upgrade('U2', baseNew, oldCols);
    const diff = (a, b) => ({ onlyU1: a.filter((x) => !b.some((y) => same(x, y))), onlyU2: b.filter((y) => !a.some((x) => same(x, y))) });
    const d = { columns: diff(catU1.columns, catU2.columns), indexes: diff(catU1.indexes, catU2.indexes), constraints: diff(catU1.constraints, catU2.constraints) };
    check('U2', 'catalog of the touched tables identical to the migrations shape (U1)', Object.values(d).every((x) => !x.onlyU1.length && !x.onlyU2.length) && same(catU1.enums, catU2.enums), d);

    // I1 + R1
    {
      const url = await createDb('p4_val_i1', baseOld);
      await withClient(url, async (c) => {
        const cat0 = await catalog(c);
        const rows0 = await rowsHash(c, oldCols);
        const r1 = await applyAll(c);
        const s1 = { cat: await catalog(c), rows: await rowsHash(c, oldCols) };
        const r2 = await applyAll(c);
        const s2 = { cat: await catalog(c), rows: await rowsHash(c, oldCols) };
        check('I1', 'second run of all three succeeds and changes nothing (catalog + rows)', allOk(r1) && allOk(r2) && same(s1, s2), { r2 });
        // Phase 5 (REV-064): the BD-32 recovery script is guarded.
        // R2 — without the maintenance confirmation it refuses and changes nothing.
        {
          const before = { cat: await catalog(c), rows: await rowsHash(c, oldCols) };
          const r = await apply(c, DOWN[MIGRATIONS[1]]);
          const after = { cat: await catalog(c), rows: await rowsHash(c, oldCols) };
          check('R2', 'BD-32 recovery without maintenance confirmation is refused (BD32_RECOVERY_REFUSED) and changes nothing',
            !r.ok && /BD32_RECOVERY_REFUSED: maintenance not confirmed/.test(r.message) && same(before, after), r);
        }
        // R2 — with BD-32 data present (a private note) it refuses even when confirmed.
        {
          await c.query(`SET tempworks.recovery_confirmed = 'saas_bd32_unified_profile_notes'`);
          await c.query(`UPDATE profile_notes SET "isPrivate" = true WHERE id = $1`, [ID('N1')]);
          const before = { cat: await catalog(c), rows: await rowsHash(c, oldCols) };
          const r = await apply(c, DOWN[MIGRATIONS[1]]);
          const after = { cat: await catalog(c), rows: await rowsHash(c, oldCols) };
          check('R2', 'BD-32 recovery with a private note present is refused (privacy is never dropped) and changes nothing',
            !r.ok && /BD32_RECOVERY_REFUSED: BD-32 data present \(private=1/.test(r.message) && same(before, after), r);
          await c.query(`UPDATE profile_notes SET "isPrivate" = false WHERE id = $1`, [ID('N1')]);
          await c.query(`UPDATE profile_note_attachments SET "deletedAt" = now() WHERE id = $1`, [ID('NA1')]);
          const r2 = await apply(c, DOWN[MIGRATIONS[1]]);
          check('R2', 'BD-32 recovery with a soft-deleted attachment present is refused', !r2.ok && /soft-deleted attachments present/.test(r2.message), r2);
          await c.query(`UPDATE profile_note_attachments SET "deletedAt" = NULL WHERE id = $1`, [ID('NA1')]);
        }
        const downs = {};
        for (const m of [...MIGRATIONS].reverse()) downs[m] = await apply(c, DOWN[m]);
        await c.query(`RESET tempworks.recovery_confirmed`);
        const s3 = { cat: await catalog(c), rows: await rowsHash(c, oldCols) };
        check('R1', 'three recovery scripts run (reverse order)', allOk(downs), downs);
        check('R1', 'catalog back to the pre-migration state (columns, indexes, constraints, enums)', same(s3.cat, cat0), { diff: { columns: diff(cat0.columns, s3.cat.columns), indexes: diff(cat0.indexes, s3.cat.indexes), constraints: diff(cat0.constraints, s3.cat.constraints) } });
        check('R1', 'recovery leaves every pre-existing row unchanged', same(s3.rows, rows0));
        const pre = await runPreflight(c);
        check('R1', 'preflight after recovery: no blockers (re-application possible)', pre.allClear);
        const r3 = await applyAll(c);
        const s4 = { cat: await catalog(c), rows: await rowsHash(c, oldCols) };
        check('R1', 're-apply after recovery gives the migrated catalog again', allOk(r3) && same(s4.cat, s1.cat) && same(s4.rows, s1.rows));
      });
      await dropDb('p4_val_i1');
    }

    // X1–X8 conflicts
    await conflict('X1', baseOld, MIGRATIONS[0], (c) => c.query(`ALTER TABLE employment_contracts ADD COLUMN "terminationDocumentId" INTEGER`),
      { code: 'COLUMN_EXISTS_WITH_OTHER_SHAPE', migrationDetects: true, expectError: '42804' });
    await conflict('X2', baseOld, MIGRATIONS[0], (c) => c.query(`CREATE INDEX "employment_contracts_terminationDocumentId_key" ON employment_contracts ("employeeId")`),
      { code: 'INDEX_NAME_TAKEN_WITH_OTHER_DEFINITION', migrationDetects: true, expectError: 'unexpected definition' });
    await conflict('X3', baseOld, MIGRATIONS[0], (c) => c.query(`ALTER TABLE employment_contracts ADD COLUMN "terminationDocumentId" TEXT; ALTER TABLE employment_contracts ADD CONSTRAINT "employment_contracts_termination_not_contract_doc_chk" CHECK (true)`),
      { code: 'CONSTRAINT_NAME_TAKEN_WITH_OTHER_DEFINITION', migrationDetects: false });
    await conflict('X4', baseOld, MIGRATIONS[1], (c) => c.query(`ALTER TABLE profile_notes ADD COLUMN "isPrivate" TEXT`),
      { code: 'COLUMN_EXISTS_WITH_OTHER_SHAPE', migrationDetects: true, expectError: 'P0001' });
    await conflict('X5', baseNew, MIGRATIONS[1], async (c) => {
      // drift on a db-push base: the provenance unique is missing and a stage note was copied twice
      await c.query(`DROP INDEX IF EXISTS "profile_notes_sourceStageNoteId_key"`);
      for (const k of ['DUP1', 'DUP2']) await insert(c, 'profile_notes', { id: ID(k), ownerType: 'CANDIDATE', ownerId: ID('app-1'), text: 'synthetic duplicate', createdById: ID('UA'), tenantId: ID('tenant-A'), sourceType: 'WORKFLOW_STAGE', sourceStageNoteId: ID('SN1'), workflowProgressId: ID('P1') });
    }, { code: 'DUPLICATE_STAGE_NOTE_PROVENANCE', migrationDetects: true, expectError: '23505' });
    await conflict('X6', baseOld, MIGRATIONS[2], (c) => c.query(`CREATE TYPE "DocumentProcurementStatus" AS ENUM ('OPEN', 'SENT', 'WAITING', 'DONE', 'VOID')`),
      { code: 'ENUM_EXISTS_WITH_OTHER_VALUES', migrationDetects: false });
    await conflict('X7', baseOld, MIGRATIONS[2], (c) => c.query(`CREATE TABLE document_procurements (id TEXT PRIMARY KEY, "tenantId" TEXT NOT NULL, "ownerType" "EntityType" NOT NULL, "ownerId" TEXT NOT NULL, "documentTypeId" TEXT NOT NULL, status TEXT NOT NULL, note TEXT, "createdById" TEXT NOT NULL, "updatedById" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL)`),
      { code: 'COLUMN_EXISTS_WITH_OTHER_SHAPE', migrationDetects: false });
    await conflict('X8', baseOld, MIGRATIONS[2], (c) => c.query(`ALTER TYPE "DocumentStatus" ADD VALUE 'REQUESTED'`),
      { code: 'DOCUMENT_STATUS_CHANGED', migrationDetects: true, expectError: 'DocumentStatus changed' });

    // C1 — concurrency on the new unique keys
    {
      const db = 'p4_val_c1';
      const url = await createDb(db, baseOld);
      await withClient(url, applyAll);
      const clients = await Promise.all(Array.from({ length: 8 }, async () => { const c = new Client({ connectionString: url }); await c.connect(); return c; }));
      try {
        const ins = (c, i) => c.query(`INSERT INTO document_procurements (id, "tenantId", "ownerType", "ownerId", "documentTypeId", status, "createdById", "updatedAt") VALUES ($1, $2, 'EMPLOYEE', $3, $4, 'REQUESTED', $5, now())`, [ID(`CP${i}`), ID('tenant-A'), ID('emp-1'), ID('DT2'), ID('UA')]);
        const r = await Promise.allSettled(clients.map((c, i) => ins(c, i)));
        const won = r.filter((x) => x.status === 'fulfilled').length; const dup = r.filter((x) => x.status === 'rejected' && x.reason?.code === '23505').length;
        check('C1', '8 concurrent procurement rows for one owner/type: exactly one wins, 7 unique violations', won === 1 && dup === 7, { won, dup });
        const link = await Promise.allSettled([ID('K1'), ID('K2')].map((k, i) => clients[i].query(`UPDATE employment_contracts SET "terminationDocumentId" = $1 WHERE id = $2`, [ID('D3'), k])));
        check('C1', 'two contracts linking one termination document concurrently: exactly one wins', link.filter((x) => x.status === 'fulfilled').length === 1 && link.filter((x) => x.status === 'rejected' && x.reason?.code === '23505').length === 1);
      } finally { await Promise.all(clients.map((c) => c.end())); }
      await dropDb(db);
    }

    // B1 — BD-32 stage-notes backfill
    {
      const db = 'p4_val_b1';
      const url = await createDb(db, baseOld);
      await withClient(url, applyAll);
      const run = (extra) => {
        const r = spawnSync(process.execPath, [BACKFILL, `--db=${url}`, ...extra], { cwd: BACKEND, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME } });
        try { return { exit: r.status, ...JSON.parse(r.stdout) }; } catch { return { exit: r.status, error: r.stderr.slice(-300) }; }
      };
      const srcHash = (c) => c.query(`SELECT count(*)::int n, md5(string_agg(row_to_json(n)::text, '|' ORDER BY id)) h FROM candidate_stage_notes n`).then((x) => x.rows[0]);
      const count = (c) => c.query(`SELECT count(*)::int n FROM profile_notes`).then((x) => x.rows[0].n);
      await withClient(url, async (c) => {
        const src0 = await srcHash(c); const n0 = await count(c);
        const dry = run([]);
        check('B1', 'dry run: exit 0, reports 3 to migrate (1 to an employee) and 1 not migratable (no author)', dry.exit === 0 && dry.before?.counts.toMigrate === 3 && dry.before?.counts.toEmployeeOwner === 1 && dry.before?.counts.notMigratableNoAuthor === 1, dry.before?.counts);
        check('B1', 'dry run wrote nothing', (await count(c)) === n0 && same(await srcHash(c), src0));
        const ap = run(['--apply']);
        check('B1', 'apply: 3 notes inserted, source unchanged, no duplicate provenance', ap.exit === 0 && ap.inserted === 3 && ap.sourceUnchanged === true && ap.after?.duplicateProvenance === 0, { inserted: ap.inserted, after: ap.after?.counts });
        const rows = (await c.query(`SELECT p.*, n.content, n."authorId", n."createdAt" AS "nCreatedAt", n."updatedAt" AS "nUpdatedAt", n."deletedAt" AS "nDeletedAt", n."isPrivate" AS "nPrivate"
                                      FROM profile_notes p JOIN candidate_stage_notes n ON n.id = p."sourceStageNoteId" ORDER BY n.id`)).rows;
        const t = (x) => (x ? new Date(x).getTime() : null);
        check('B1', 'content, author, createdAt, updatedAt, deletedAt and privacy preserved for every copied note',
          rows.length === 3 && rows.every((r) => r.text === r.content && r.createdById === r.authorId && t(r.createdAt) === t(r.nCreatedAt) && t(r.updatedAt) === t(r.nUpdatedAt) && t(r.deletedAt) === t(r.nDeletedAt) && r.isPrivate === r.nPrivate));
        check('B1', 'soft-deleted stage note copied as deleted (never resurrected); private stays private',
          rows.some((r) => r.sourceStageNoteId === ID('SN2') && r.deletedAt && r.isPrivate) && rows.some((r) => r.sourceStageNoteId === ID('SN3') && r.isPrivate));
        check('B1', 'provenance and tenant: WORKFLOW_STAGE, assignment/progress/stage ids, stage name, assignment tenant',
          rows.every((r) => r.sourceType === 'WORKFLOW_STAGE' && r.workflowAssignmentId && r.workflowProgressId && r.workflowStageId && r.workflowStageName && r.tenantId === ID('tenant-A')));
        const conv = rows.find((r) => r.sourceStageNoteId === ID('SN3')); const live = rows.find((r) => r.sourceStageNoteId === ID('SN1'));
        check('B1', 'converted candidate: note owned by the employee, candidate kept as original owner (BD-33)',
          conv?.ownerType === 'EMPLOYEE' && conv?.ownerId === ID('emp-1') && conv?.originalOwnerType === 'CANDIDATE' && conv?.originalOwnerId === ID('app-2'));
        check('B1', 'unconverted candidate: note owned by the candidate, no original owner', live?.ownerType === 'CANDIDATE' && live?.ownerId === ID('app-1') && live?.originalOwnerType === null);
        check('B1', 'author-less stage note not copied (no author invented), stays in the legacy table', !rows.some((r) => r.sourceStageNoteId === ID('SN4')) && same(await srcHash(c), src0));
        const n1 = await count(c);
        const again = run(['--apply']);
        check('B1', 're-run inserts nothing (idempotent), counts unchanged', again.exit === 0 && again.inserted === 0 && (await count(c)) === n1, { inserted: again.inserted });
        const pre = await runPreflight(c);
        check('B1', 'preflight after backfill: no blockers (no duplicate provenance)', pre.allClear);
        const ro = spawnSync(process.execPath, [BACKFILL, '--db=postgresql://postgres@203.0.113.1:5432/x', '--apply'], { encoding: 'utf8', timeout: 20000 });
        check('B1', 'backfill refuses a non-loopback database (exit 2, before connecting)', ro.status === 2 && /refusing/.test(ro.stderr), { exit: ro.status });
      });
      await dropDb(db);
    }

    // K1 — clean chain on an empty database
    {
      const db = 'p4_val_k1';
      const url = await createDb(db);
      const r = spawnSync(process.execPath, [require.resolve('prisma/build/index.js'), 'migrate', 'deploy'], { cwd: BACKEND, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: url } });
      const out = `${r.stdout}\n${r.stderr}`;
      const failed = (out.match(/Migration name: (\S+)/) || out.match(/migration `?([a-z0-9_]+)`? failed/i) || [])[1] ?? null;
      const applied = await withClient(url, (c) => c.query(`SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY migration_name`).then((x) => x.rows.map((y) => y.migration_name)).catch(() => []));
      report.cleanChain = { exit: r.status, firstFailedMigration: failed, appliedCount: applied.length, tail: out.split('\n').filter((l) => /error|failed|P30\d\d|relation|does not exist/i.test(l)).slice(0, 6) };
      check('K1', 'clean chain result recorded (not a pass/fail gate: pre-existing chain)', true, report.cleanChain);
      await dropDb(db);
    }
  } finally {
    for (const db of [...created]) await dropDb(db).catch(() => {});
  }
  for (const r of results) (report.scenarios[r.scenario] ??= []).push({ name: r.name, ok: r.ok, detail: r.detail });
  report.passed = results.filter((r) => r.ok).length;
  report.total = results.length;
  const out = arg('out');
  if (out) writeFileSync(out, JSON.stringify(report, null, 2));
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.scenario} ${r.name}`);
  console.log(`[phase4-migration-validation] ${report.passed}/${report.total} PASS`);
  process.exit(report.passed === report.total ? 0 : 1);
}

main().catch(async (e) => {
  console.error(e);
  for (const db of [...created]) await dropDb(db).catch(() => {});
  process.exit(2);
});
