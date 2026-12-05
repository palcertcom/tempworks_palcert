#!/usr/bin/env node
// Phase 5 (REV-065 / REV-064), extended in Phase 6 — self-test of the guarded local migration
// executor and of the guarded recovery scripts, on DISPOSABLE p5_val_*
// databases of a LOOPBACK cluster. Synthetic rows only.
//
//   node scripts/saas/migrate/executor-selftest.mjs --admin=<loopback postgres admin url> \
//        [--out=report.json] [--evidence-dir=dir] [--capture]
//
// --capture (re)writes expected/<name>.json from a raw, validated apply on
// the pre-Phase-4 base (review the diff before committing). Without it the
// committed expected catalogs are used and never changed.
//
// Every database it creates is dropped at the end. Exit 0 only when every
// check passed.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { BACKEND, LOCK_NAME, capture, execute, migrationFile, objectCatalog } from './guarded-executor.mjs';
import { MANIFEST } from './manifest.mjs';

const require = createRequire(join(BACKEND, 'package.json'));
const { Client } = require('pg');
const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const ADMIN = arg('admin');
if (!ADMIN) { console.error('usage: executor-selftest.mjs --admin=<loopback admin url> [--out=file] [--evidence-dir=dir] [--capture]'); process.exit(2); }
if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(new URL(ADMIN).hostname)) { console.error('refusing: --admin must be loopback'); process.exit(2); }
const CAPTURE = process.argv.includes('--capture');
const EVDIR = arg('evidence-dir');
if (EVDIR) mkdirSync(EVDIR, { recursive: true });

const P4 = ['saas_tw006_contract_termination_document', 'saas_bd32_unified_profile_notes', 'saas_tw005_document_procurement'];
const P5 = ['saas_tw021_notification_delivery_controls', 'saas_tw022_expiry_reminder_intervals', 'saas_tw023_document_notification_mute'];
// Phase 6: additive, each depends on the Phase 5 notification ledger.
const P6 = ['saas_twp6_1_notification_reliability', 'saas_twp6_2_document_requirement_refs', 'saas_twp6_3_note_reminders', 'saas_twp6_4_appointments', 'saas_twp6_5_financial_batches'];
const ALL = [...P4, ...P5, ...P6];
const N = ALL.length;
const PRE_P4_REV = '3802023';

const urlFor = (db) => { const u = new URL(ADMIN); u.pathname = `/${db}`; return u.toString(); };
const assertName = (db) => { if (!/^p5_val_[a-z0-9_]+$/.test(db)) throw new Error(`refusing database name ${db}`); };
async function withClient(url, fn) { const c = new Client({ connectionString: url }); await c.connect(); try { return await fn(c); } finally { await c.end(); } }
const created = new Set();
async function createDb(db, template = null) {
  assertName(db); if (template) assertName(template);
  await withClient(ADMIN, async (c) => { await c.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`); await c.query(`CREATE DATABASE ${db}${template ? ` TEMPLATE ${template}` : ''}`); });
  created.add(db); return urlFor(db);
}
async function dropDb(db) { assertName(db); await withClient(ADMIN, (c) => c.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`)); created.delete(db); }

function schemaSql(rev) {
  const tmp = mkdtempSync(join(tmpdir(), 'p5val-'));
  try {
    let file = join(BACKEND, 'prisma', 'schema.prisma');
    if (rev) {
      const show = spawnSync('git', ['show', `${rev}:backend/prisma/schema.prisma`], { cwd: BACKEND, encoding: 'utf8' });
      if (show.status !== 0) throw new Error(`git show ${rev} failed`);
      file = join(tmp, 'schema.prisma'); writeFileSync(file, show.stdout);
    }
    const diff = spawnSync(process.execPath, [require.resolve('prisma/build/index.js'), 'migrate', 'diff', '--from-empty', `--to-schema=${file}`, '--script'],
      { cwd: BACKEND, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: urlFor('p5_val_unused') } });
    if (diff.status !== 0) throw new Error(`prisma migrate diff failed: ${diff.stderr.slice(-400)}`);
    return diff.stdout;
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}
/**
 * The pre-existing outbox DDL (taken from the source, not re-typed). Phase 7A
 * (L-1) moved it from PrismaService.healAdditiveDrift() verbatim into the
 * consolidation migration, so it is read from there.
 */
function bootOutboxDdl() {
  const src = readFileSync(join(BACKEND, 'prisma', 'migrations', 'saas_p7a_1_startup_schema_consolidation', 'migration.sql'), 'utf8');
  const pick = (start) => { const i = src.indexOf(start); if (i < 0) throw new Error(`outbox DDL not found: ${start}`); return src.slice(i, src.indexOf(';', i)); };
  return ['CREATE TABLE IF NOT EXISTS "notification_email_outbox"', 'CREATE INDEX IF NOT EXISTS "notification_email_outbox_status_createdAt_idx"', 'CREATE INDEX IF NOT EXISTS "notification_email_outbox_tenantId_idx"'].map(pick).join(';\n') + ';';
}
const PRISMA_HISTORY_DDL = `CREATE TABLE "_prisma_migrations" (
  "id" VARCHAR(36) PRIMARY KEY NOT NULL, "checksum" VARCHAR(64) NOT NULL, "finished_at" TIMESTAMPTZ,
  "migration_name" VARCHAR(255) NOT NULL, "logs" TEXT, "rolled_back_at" TIMESTAMPTZ,
  "started_at" TIMESTAMPTZ NOT NULL DEFAULT now(), "applied_steps_count" INTEGER NOT NULL DEFAULT 0)`;

// ── Synthetic rows (catalog-driven, as in the Phase 4 harness) ──────────────
let seq = 0;
async function insert(c, table, values) {
  const cols = (await c.query(`SELECT column_name, data_type, udt_name, is_nullable, column_default FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1`, [table])).rows;
  const row = { ...values };
  for (const col of cols) {
    if (col.column_name in row || col.is_nullable === 'YES' || col.column_default !== null) continue;
    const n = ++seq;
    switch (col.data_type) {
      case 'text': case 'character varying': row[col.column_name] = `p5-${table}-${col.column_name}-${n}`; break;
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
}
const ID = (k) => `p5val-${k}`;
async function seed(c) {
  await insert(c, 'tenants', { id: ID('tenant-A'), slug: 'p5val-a', name: 'Synthetic tenant A' });
  await insert(c, 'agencies', { id: ID('agency-A'), tenantId: ID('tenant-A') });
  await insert(c, 'roles', { id: ID('role'), name: 'P5 validation role' });
  await insert(c, 'users', { id: ID('UA'), email: 'ua@p5val.example.invalid', roleId: ID('role'), agencyId: ID('agency-A') });
  await insert(c, 'document_types', { id: ID('DT1'), name: 'P5 validation DT1' });
  await insert(c, 'employees', { id: ID('emp-1'), agencyId: ID('agency-A'), tenantId: ID('tenant-A'), email: 'emp1@p5val.example.invalid' });
  for (const d of ['D1', 'D2']) await insert(c, 'documents', { id: ID(d), documentTypeId: ID('DT1'), entityType: 'EMPLOYEE', entityId: ID('emp-1'), uploadedById: ID('UA'), status: 'VERIFIED', tenantId: ID('tenant-A') });
  await insert(c, 'employment_contracts', { id: ID('K1'), employeeId: ID('emp-1'), documentId: ID('D1'), tenantId: ID('tenant-A') });
  await insert(c, 'applicants', { id: ID('app-1'), agencyId: ID('agency-A'), tenantId: ID('tenant-A'), email: 'app1@p5val.example.invalid' });
  await insert(c, 'profile_notes', { id: ID('N1'), ownerType: 'EMPLOYEE', ownerId: ID('emp-1'), text: 'synthetic note', createdById: ID('UA'), tenantId: ID('tenant-A') });
  await insert(c, 'profile_note_attachments', { id: ID('NA1'), noteId: ID('N1') });
  await insert(c, 'system_settings', { id: ID('S1'), key: 'p5val.unrelated', value: 'x', category: 'p5val' });
  // Phase 6 (P6-2): the three name-based requirement sources, with names.
  await insert(c, 'job_types', { id: ID('JT1'), name: 'P6 validation job type', requiredDocuments: ['P5 validation DT1', 'Unknown type'] });
  // Phase 6 (P6-5): an individually created financial record (must keep batchId NULL and its values).
  await insert(c, 'financial_records', { id: ID('FR1'), entityType: 'EMPLOYEE', entityId: ID('emp-1'), transactionDate: '2027-01-15', currency: 'EUR',
    transactionType: 'Cash Advance', companyDisbursedAmount: '120.50', employeeOrAgencyPaidAmount: '0', tenantId: ID('tenant-A') });
  await insert(c, 'stage_templates', { id: ID('ST1'), name: 'P6 validation template', order: 1, requirementsDocuments: ['P5 validation DT1'] });
  await insert(c, 'job_ads', { id: ID('AD1'), slug: 'p6val-ad', tenantId: ID('tenant-A'), requiredDocuments: '["P5 validation DT1"]' });
}
async function seedOutbox(c) {
  await c.query(`INSERT INTO notification_email_outbox ("userId", email, "eventType", title, message, status) VALUES ($1, 'ua@p5val.example.invalid', 'DOCUMENT_EXPIRING_SOON', 't', 'm', 'SENT')`, [ID('UA')]);
}

// ── Snapshots ───────────────────────────────────────────────────────────────
const stable = (v) => Array.isArray(v) ? v.map(stable) : v && typeof v === 'object' && !(v instanceof Date) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, stable(v[k])])) : v;
const same = (a, b) => JSON.stringify(stable(a)) === JSON.stringify(stable(b));
async function fullCatalog(c) {
  const objects = { columns: [], tables: [], indexes: [], constraints: [], enums: [] };
  for (const m of ALL) for (const k of Object.keys(objects)) objects[k].push(...(MANIFEST[m].objects[k] ?? []));
  return objectCatalog(c, objects);
}
const DATA = ['documents', 'document_types', 'employment_contracts', 'profile_notes', 'profile_note_attachments', 'system_settings', 'job_types', 'job_ads', 'stage_templates', 'financial_records'];
async function rows(c) {
  const out = {};
  for (const t of DATA) {
    const r = await c.query(`SELECT count(*)::int n, md5(string_agg(md5(x::text), '' ORDER BY x.id)) h FROM "${t}" x`);
    out[t] = r.rows[0];
  }
  return out;
}
async function snapshot(url) { return withClient(url, async (c) => ({ cat: await fullCatalog(c), rows: await rows(c), history: await history(c) })); }
async function history(c) {
  if (!(await c.query(`SELECT 1 FROM pg_class WHERE relname = '_prisma_migrations'`)).rowCount) return null;
  return (await c.query(`SELECT migration_name, checksum, finished_at IS NOT NULL AS finished, rolled_back_at IS NOT NULL AS rolled_back FROM "_prisma_migrations" ORDER BY started_at, migration_name`)).rows;
}
// pre-existing rows of the touched tables, on the pre-existing columns only
async function oldRows(url, cols) {
  return withClient(url, async (c) => {
    const out = {};
    for (const [t, list] of Object.entries(cols)) {
      const r = await c.query(`SELECT count(*)::int n, md5(string_agg(md5(row(${list.map((k) => `"${k}"`).join(', ')})::text), '' ORDER BY "id")) h FROM "${t}"`);
      out[t] = r.rows[0];
    }
    return out;
  });
}

// ── Checks ──────────────────────────────────────────────────────────────────
const results = [];
const check = (scenario, name, ok, detail = {}) => { results.push({ scenario, name, ok: !!ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${scenario} ${name}`); };
let evN = 0;
async function run(scenario, opts) {
  const ev = await execute({ localOnly: true, env: { NODE_ENV: 'test' }, ...opts, evidencePath: EVDIR ? join(EVDIR, `${String(++evN).padStart(2, '0')}-${scenario}.json`) : undefined });
  return ev;
}
const refusal = (ev) => ev.refusal?.code ?? null;
const outcomes = (ev) => Object.fromEntries((ev.results ?? []).map((r) => [r.name, r.outcome]));
const sha = (s) => createHash('sha256').update(s).digest('hex');

async function main() {
  const report = { generatedAt: new Date().toISOString(), preP4Rev: PRE_P4_REV, scenarios: {} };
  const oldSql = schemaSql(PRE_P4_REV);
  const newSql = schemaSql(null);
  const baseOld = 'p5_val_base_old';
  const basePush = 'p5_val_base_push';
  await withClient(await createDb(baseOld), async (c) => { await c.query(oldSql); await seed(c); await c.query(PRISMA_HISTORY_DDL); });
  await withClient(await createDb(basePush), async (c) => { await c.query(newSql); await seed(c); await c.query(bootOutboxDdl()); await seedOutbox(c); });
  const oldCols = await withClient(urlFor(baseOld), async (c) => {
    const out = {};
    for (const t of DATA) out[t] = (await c.query(`SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 ORDER BY 1`, [t])).rows.map((r) => r.column_name);
    return out;
  });

  try {
    // ── CAPTURE (optional) ──────────────────────────────────────────────────
    if (CAPTURE) {
      const url = await createDb('p5_val_golden', baseOld);
      await withClient(url, async (c) => { for (const m of ALL) await c.query(migrationFile(m)); });
      mkdirSync(join(BACKEND, 'scripts', 'saas', 'migrate', 'expected'), { recursive: true });
      for (const m of ALL) writeFileSync(join(BACKEND, 'scripts', 'saas', 'migrate', 'expected', `${m}.json`), JSON.stringify(await capture(url, m), null, 2) + '\n');
      check('CAPTURE', 'expected catalogs written from a raw apply on the pre-Phase-4 base', true);
      await dropDb('p5_val_golden');
    }

    // ── E: environment ──────────────────────────────────────────────────────
    const unreachable = 'postgresql://nobody@127.0.0.1:1/p5_val_x';
    check('E1', 'missing --local-only is refused before any connection', refusal(await run('E1', { url: unreachable, localOnly: false, migrations: P5 })) === 'LOCAL_ONLY_FLAG_MISSING');
    check('E2', 'non-loopback host is refused before any connection', refusal(await run('E2', { url: 'postgresql://nobody@10.255.255.1:1/p5_val_x', migrations: P5 })) === 'NON_LOOPBACK_HOST');
    check('E3', 'a database name that is not a disposable local name is refused', refusal(await run('E3', { url: 'postgresql://nobody@127.0.0.1:1/tempworks', migrations: P5 })) === 'DATABASE_NAME_NOT_LOCAL');
    check('E4', 'NODE_ENV=production is refused', refusal(await run('E4', { url: unreachable, env: { NODE_ENV: 'production' }, migrations: P5 })) === 'PRODUCTION_ENVIRONMENT');
    check('E5', '--allow-db naming a production-like database is refused', refusal(await run('E5', { url: 'postgresql://nobody@127.0.0.1:1/tempworks_prod', allowDb: 'tempworks_prod', migrations: P5 })) === 'DATABASE_NAME_NOT_LOCAL');
    check('E6', 'an unreachable local database is an error, never a success', (await run('E6', { url: unreachable, migrations: P5 })).outcome === 'REFUSED');

    // ── A: apply all on the pre-Phase-4 base with history ───────────────
    {
      const url = await createDb('p5_val_a1', baseOld);
      const s0 = await snapshot(url); const r0 = await oldRows(url, oldCols);
      const ev = await run('A1', { url, migrations: ALL });
      const s1 = await snapshot(url); const r1 = await oldRows(url, oldCols);
      check('A1', `all ${N} migrations APPLIED_VERIFIED in order`, ev.outcome === 'OK' && ALL.every((m) => outcomes(ev)[m] === 'APPLIED_VERIFIED'), { refusal: ev.refusal });
      check('A1', 'pre-existing rows unchanged on their pre-existing columns', same(r0, r1));
      check('A1', 'history: one finished row per migration with checksum = sha256(migration.sql)',
        ALL.every((m) => s1.history.filter((h) => h.migration_name === m && h.finished && !h.rolled_back && h.checksum === sha(migrationFile(m))).length === 1));
      check('A1', 'evidence records ENVIRONMENT, LOCK, MANIFEST, HISTORY, PREFLIGHT and APPLY+VERIFY+RECONCILE steps',
        ['ENVIRONMENT', 'LOCK', 'MANIFEST', 'HISTORY', 'PREFLIGHT', 'APPLY+VERIFY+RECONCILE'].every((s) => ev.steps.some((x) => x.step === s && x.ok)));
      check('A1', 'catalog changed from the base (objects created)', !same(s0.cat, s1.cat));

      // I1 idempotency
      const ev2 = await run('I1', { url, migrations: ALL });
      const s2 = await snapshot(url);
      check('I1', 'second run: every migration ALREADY_APPLIED_VERIFIED; catalog, rows and history unchanged',
        ev2.outcome === 'OK' && ALL.every((m) => outcomes(ev2)[m] === 'ALREADY_APPLIED_VERIFIED') && same(s1, s2));

      // C: constraint behaviour of the Phase 5 objects
      await withClient(url, async (c) => {
        const err = async (sql, p = []) => { try { await c.query('SAVEPOINT s'); await c.query(sql, p); await c.query('RELEASE SAVEPOINT s'); return null; } catch (e) { await c.query('ROLLBACK TO SAVEPOINT s'); return e.code; } };
        await c.query('BEGIN');
        const D = ID('D1'); const DT = ID('DT1');
        check('C1', 'mute: half-set (no reason) refused (23514)', await err(`UPDATE documents SET "notificationsMutedAt" = now(), "notificationsMutedById" = $2 WHERE id = $1`, [D, ID('UA')]) === '23514');
        check('C1', 'mute: blank reason refused (23514)', await err(`UPDATE documents SET "notificationsMutedAt" = now(), "notificationsMutedById" = $2, "notificationsMuteReason" = '   ' WHERE id = $1`, [D, ID('UA')]) === '23514');
        check('C1', 'mute: reason > 500 chars refused (23514)', await err(`UPDATE documents SET "notificationsMutedAt" = now(), "notificationsMutedById" = $2, "notificationsMuteReason" = repeat('x', 501) WHERE id = $1`, [D, ID('UA')]) === '23514');
        check('C1', 'mute: full mute accepted', await err(`UPDATE documents SET "notificationsMutedAt" = now(), "notificationsMutedById" = $2, "notificationsMuteReason" = 'synthetic reason' WHERE id = $1`, [D, ID('UA')]) === null);
        const days = async (v) => err(`UPDATE document_types SET "expiryReminderDays" = $2::int[] WHERE id = $1`, [DT, v]);
        check('C2', 'intervals: 60,30,14,7 (descending) accepted', await days('{60,30,14,7}') === null);
        check('C2', 'intervals: NULL and empty (inherit) accepted', await days(null) === null && await days('{}') === null);
        check('C2', 'intervals: ascending refused', await days('{7,30}') === '23514');
        check('C2', 'intervals: duplicate refused', await days('{30,30}') === '23514');
        check('C2', 'intervals: 0 and 366 refused', await days('{0}') === '23514' && await days('{366}') === '23514');
        check('C2', 'intervals: seven values refused', await days('{70,60,50,40,30,20,10}') === '23514');
        check('C2', 'intervals: six values 1..365 accepted', await days('{365,180,90,30,7,1}') === null);
        check('C2', 'intervals: NULL element refused', await days('{30,NULL}') === '23514');
        const ob = async (cols, vals) => err(`INSERT INTO notification_email_outbox ("userId", email, "eventType", title, message${cols}) VALUES ('u', 'u@p5val.example.invalid', 'E', 't', 'm'${vals})`);
        check('C3', 'outbox: WEEKEND deferral without notBefore refused', await ob(`, "deferredReason"`, `, 'WEEKEND'`) === '23514');
        check('C3', 'outbox: unknown eventClass refused', await ob(`, "eventClass"`, `, 'MARKETING'`) === '23514');
        check('C3', 'outbox: claimedAt without claimToken refused', await ob(`, "claimedAt"`, `, now()`) === '23514');
        check('C3', 'outbox: deferred row accepted', await ob(`, "deferredReason", "notBefore", "eventClass"`, `, 'WEEKEND', now(), 'EXPIRY'`) === null);
        const led = async (ch) => err(`INSERT INTO notification_dedup_ledger (id, "tenantKey", "recipientUserId", "documentId", "expiryLifecycle", "eventType", "intervalDays", channel)
                                         VALUES (gen_random_uuid()::text, 'T', 'U', 'D', '2027-01-01', 'DOCUMENT_EXPIRING_SOON', 30, $1)`, [ch]);
        check('C4', 'ledger: first key accepted, duplicate key refused (23505), unknown channel refused (23514)', await led('EMAIL') === null && await led('EMAIL') === '23505' && await led('SMS') === '23514');
        check('C4', 'ledger: same key on another channel accepted', await led('IN_APP') === null);
        // C6: Phase 6 notification reliability objects
        const runIns = async (slot, extra = '', vals = '') => err(`INSERT INTO notification_digest_runs (id, "slotKey", "scheduledFor", "eligibleAt"${extra}) VALUES (gen_random_uuid()::text, $1, '2027-01-08 07:00', '2027-01-11 07:00'${vals})`, [slot]);
        check('C6', 'digest run: well-formed PENDING run accepted; same slot refused (23505)', await runIns('SCHEDULED:2027-01-08') === null && await runIns('SCHEDULED:2027-01-08') === '23505');
        check('C6', 'digest run: malformed slot key refused (23514)', await runIns('MANUAL:2027-01-08') === '23514');
        check('C6', 'digest run: eligibleAt before scheduledFor refused (23514)', await err(`INSERT INTO notification_digest_runs (id, "slotKey", "scheduledFor", "eligibleAt") VALUES ('r-x', 'SCHEDULED:2027-01-15', '2027-01-15 07:00', '2027-01-14 07:00')`) === '23514');
        check('C6', 'digest run: RUNNING without a claim refused (23514)', await runIns('SCHEDULED:2027-01-16', ', status', `, 'RUNNING'`) === '23514');
        check('C6', 'digest run: COMPLETED without phase DONE refused (23514)', await runIns('SCHEDULED:2027-01-17', ', status, "completedAt"', `, 'COMPLETED', now()`) === '23514');
        const running = (slot) => runIns(slot, ', status, "claimToken", "claimedAt", "leaseUntil"', `, 'RUNNING', gen_random_uuid()::text, now(), now()`);
        check('C6', 'digest run: one RUNNING accepted, a second RUNNING refused by the partial unique index (23505)', await running('SCHEDULED:2027-01-18') === null && await running('SCHEDULED:2027-01-19') === '23505');
        await c.query(`INSERT INTO notification_dedup_ledger (id, "tenantKey", "recipientUserId", "documentId", "expiryLifecycle", "eventType", "intervalDays", channel) VALUES ('p6-L1', 'T', 'U', 'D', '2027-01-01', 'DOCUMENT_EXPIRING_SOON', 7, 'EMAIL')`);
        const runId = (await c.query(`SELECT id FROM notification_digest_runs WHERE "slotKey" = 'SCHEDULED:2027-01-08'`)).rows[0].id;
        const item = (ledger, extra = '', vals = '') => err(`INSERT INTO notification_digest_items (id, "ledgerId", "runId", "tenantId", "recipientUserId", "documentId", "eventType", "intervalDays", "expiryLifecycle"${extra}) VALUES (gen_random_uuid()::text, $1, $2, 'T', 'U', 'D', 'DOCUMENT_EXPIRING_SOON', 7, '2027-01-01'${vals})`, [ledger, runId]);
        check('C6', 'digest item: QUEUED without an outbox row refused (23514)', await item('p6-L1', ', status', `, 'QUEUED'`) === '23514');
        check('C6', 'digest item: CANCELLED without a reason refused (23514)', await item('p6-L1', ', status, "settledAt"', `, 'CANCELLED', now()`) === '23514');
        check('C6', 'digest item: unknown ledger key refused (FK 23503)', await item('p6-missing') === '23503');
        check('C6', 'digest item: one per ledger key (23505)', await item('p6-L1') === null && await item('p6-L1') === '23505');
        check('C6', 'ledger row referenced by a digest item cannot be deleted (23503)', await err(`DELETE FROM notification_dedup_ledger WHERE id = 'p6-L1'`) === '23503');
        const subj = (type, ch = 'EMAIL', outbox = null) => err(`INSERT INTO notification_subject_ledger (id, "tenantKey", "recipientUserId", "subjectType", "subjectId", lifecycle, "eventType", "interval", channel, "outboxId") VALUES (gen_random_uuid()::text, 'T', 'U', $1, 'S1', '2027-01-01', 'CONTRACT_ENDING', 7, $2, $3)`, [type, ch, outbox]);
        check('C6', 'subject ledger: first key accepted, duplicate refused (23505), unknown subject type refused (23514)', await subj('CONTRACT') === null && await subj('CONTRACT') === '23505' && await subj('INVOICE') === '23514');
        check('C6', 'subject ledger: outboxId on an IN_APP row refused (23514)', await subj('WORKFLOW_PROGRESS', 'IN_APP', 'o1') === '23514');
        // C8: Phase 6 stable required-document references
        const ref = (o) => {
          const r = { sourceKind: 'JOB_TYPE', sourceId: ID('JT1'), jobTypeId: ID('JT1'), jobAdId: null, stageTemplateId: null, documentTypeId: DT, resolution: 'RESOLVED', unresolvedKey: null, legacyValue: null, origin: 'CONFIGURATION', ...o };
          const k = Object.keys(r);
          return err(`INSERT INTO document_requirement_refs (id, ${k.map((x) => `"${x}"`).join(', ')}) VALUES (gen_random_uuid()::text, ${k.map((_, i) => `$${i + 1}`).join(', ')})`, k.map((x) => r[x]));
        };
        check('C8', 'refs: a requirement by id accepted; the same type twice on one source refused (23505)', await ref({}) === null && await ref({}) === '23505');
        check('C8', 'refs: the same type on another source accepted', await ref({ sourceKind: 'STAGE_TEMPLATE', sourceId: ID('ST1'), jobTypeId: null, stageTemplateId: ID('ST1') }) === null);
        const unres = { documentTypeId: null, resolution: 'UNRESOLVED', unresolvedKey: 'unknown type', legacyValue: 'Unknown type', origin: 'RECONCILIATION' };
        check('C8', 'refs: an unresolved legacy entry accepted; reconciling it again refused (23505)', await ref(unres) === null && await ref(unres) === '23505');
        check('C8', 'refs: two sources on one row refused (23514)', await ref({ jobAdId: ID('AD1'), documentTypeId: null, resolution: 'AMBIGUOUS', unresolvedKey: 'x', legacyValue: 'x', origin: 'RECONCILIATION' }) === '23514');
        check('C8', 'refs: kind / source mismatch refused (23514)', await ref({ sourceKind: 'JOB_AD' }) === '23514' && await ref({ sourceId: ID('ST1') }) === '23514');
        check('C8', 'refs: RESOLVED without a type and UNRESOLVED with a type refused (23514)', await ref({ documentTypeId: null, unresolvedKey: 'y' }) === '23514' && await ref({ resolution: 'UNRESOLVED', legacyValue: 'z', origin: 'RECONCILIATION' }) === '23514');
        check('C8', 'refs: a configured (by id) row with a legacy value, and a reconciled row without one, refused (23514)', await ref({ legacyValue: 'P5 validation DT1' }) === '23514' && await ref({ ...unres, unresolvedKey: 'w', legacyValue: null }) === '23514');
        check('C8', 'refs: unknown resolution refused (23514)', await ref({ ...unres, unresolvedKey: 'v', resolution: 'GUESSED' }) === '23514');
        check('C8', 'refs: a referenced document type cannot be hard-deleted (23503, RESTRICT)', await err(`DELETE FROM document_types WHERE id = $1`, [DT]) === '23503');
        await c.query(`SAVEPOINT cas`); await c.query(`DELETE FROM job_types WHERE id = $1`, [ID('JT1')]);
        check('C8', 'refs: deleting the source row removes its references (CASCADE); historical rows elsewhere kept', Number((await c.query(`SELECT count(*) n FROM document_requirement_refs WHERE "sourceKind" = 'JOB_TYPE'`)).rows[0].n) === 0 && Number((await c.query(`SELECT count(*) n FROM document_requirement_refs WHERE "sourceKind" = 'STAGE_TEMPLATE'`)).rows[0].n) === 1);
        await c.query(`ROLLBACK TO SAVEPOINT cas`);
        // C9: Phase 6 note reminders (TW-019)
        const rem = (o) => {
          const r = { noteId: ID('N1'), tenantId: ID('tenant-A'), assigneeId: ID('UA'), createdById: ID('UA'), remindAt: '2027-03-01 08:00', localDate: '2027-03-01', localTime: '09:00', ...o };
          const k = Object.keys(r);
          return err(`INSERT INTO profile_note_reminders (id, ${k.map((x) => `"${x}"`).join(', ')}) VALUES (gen_random_uuid()::text, ${k.map((_, i) => `$${i + 1}`).join(', ')})`, k.map((x) => r[x]));
        };
        check('C9', 'reminder: a scheduled reminder accepted', await rem({}) === null);
        check('C9', 'reminder: unknown status, version 0, dispatched beyond the version refused (23514)',
          await rem({ status: 'SNOOZED' }) === '23514' && await rem({ version: 0 }) === '23514' && await rem({ dispatchedVersion: 2 }) === '23514');
        check('C9', 'reminder: COMPLETED / CANCELLED without attribution refused (23514)',
          await rem({ status: 'COMPLETED' }) === '23514' && await rem({ status: 'CANCELLED', cancelledAt: '2027-01-01' }) === '23514');
        check('C9', 'reminder: a cancel reason on a non-cancelled reminder, a suppression without a reason refused (23514)',
          await rem({ cancelReason: 'x' }) === '23514' && await rem({ suppressedAt: '2027-01-01' }) === '23514');
        check('C9', 'reminder: malformed local date / time and another time zone refused (23514)',
          await rem({ localDate: '1.3.2027' }) === '23514' && await rem({ localTime: '9:00' }) === '23514' && await rem({ timeZone: 'UTC' }) === '23514');
        check('C9', 'reminder: unknown note / assignee / tenant refused (FK 23503)',
          await rem({ noteId: 'p6val-missing' }) === '23503' && await rem({ assigneeId: 'p6val-missing' }) === '23503' && await rem({ tenantId: 'p6val-missing' }) === '23503');
        const remId = (await c.query(`SELECT id FROM profile_note_reminders LIMIT 1`)).rows[0].id;
        check('C9', 'reminder: the parent note and the assignee cannot be hard-deleted (23503, RESTRICT)',
          await err(`DELETE FROM profile_notes WHERE id = $1`, [ID('N1')]) === '23503' && await err(`DELETE FROM users WHERE id = $1`, [ID('UA')]) === '23503');
        const ev = (o) => err(`INSERT INTO profile_note_reminder_events (id, "reminderId", action, version) VALUES (gen_random_uuid()::text, $1, $2, $3)`, [o.reminderId ?? remId, o.action ?? 'CREATED', o.version ?? 1]);
        check('C9', 'reminder history: an event accepted; unknown action / version 0 refused (23514); unknown reminder refused (23503)',
          await ev({}) === null && await ev({ action: 'REOPENED' }) === '23514' && await ev({ version: 0 }) === '23514' && await ev({ reminderId: 'p6val-missing' }) === '23503');
        check('C9', 'reminder: a reminder with history cannot be hard-deleted (23503, RESTRICT)', await err(`DELETE FROM profile_note_reminders WHERE id = $1`, [remId]) === '23503');
        // C10: Phase 6 appointments (TW-020)
        const appt = (o) => {
          const r = { tenantId: ID('tenant-A'), ownerType: 'APPLICANT', applicantId: ID('app-1'), type: 'MEDICAL_EXAMINATION', startsAt: '2027-03-01 08:00',
            localDate: '2027-03-01', localTime: '09:00', responsibleUserId: ID('UA'), createdById: ID('UA'), ...o };
          const k = Object.keys(r);
          return err(`INSERT INTO appointments (id, ${k.map((x) => `"${x}"`).join(', ')}) VALUES (gen_random_uuid()::text, ${k.map((_, i) => `$${i + 1}`).join(', ')})`, k.map((x) => r[x]));
        };
        check('C10', 'appointment: applicant and employee appointments accepted', await appt({}) === null && await appt({ ownerType: 'EMPLOYEE', applicantId: null, employeeId: ID('emp-1') }) === null);
        check('C10', 'appointment: owner type / owner columns mismatch refused (23514)',
          await appt({ ownerType: 'EMPLOYEE' }) === '23514' && await appt({ employeeId: ID('emp-1') }) === '23514' && await appt({ ownerType: 'PERSON' }) === '23514'
          && await appt({ convertedAt: '2027-01-01' }) === '23514' && await appt({ ownerType: 'EMPLOYEE', applicantId: null, employeeId: ID('emp-1'), convertedAt: '2027-01-01' }) === '23514');
        check('C10', 'appointment: malformed type, over-long detail / location / notes refused (23514)',
          await appt({ type: 'medical' }) === '23514' && await appt({ typeDetail: 'x'.repeat(121) }) === '23514' && await appt({ location: 'x'.repeat(201) }) === '23514' && await appt({ notes: 'x'.repeat(2001) }) === '23514');
        check('C10', 'appointment: unknown status, version 0, COMPLETED / CANCELLED without attribution, a reason when not cancelled refused (23514)',
          await appt({ status: 'NO_SHOW' }) === '23514' && await appt({ version: 0 }) === '23514' && await appt({ status: 'COMPLETED' }) === '23514'
          && await appt({ status: 'CANCELLED', cancelledAt: '2027-01-01' }) === '23514' && await appt({ cancelReason: 'x' }) === '23514');
        check('C10', 'appointment: malformed local values and another time zone refused (23514)',
          await appt({ localDate: '1.3.2027' }) === '23514' && await appt({ localTime: '9:00' }) === '23514' && await appt({ timeZone: 'UTC' }) === '23514');
        check('C10', 'appointment: a reminder needs both local values, may not follow the start, and is dispatched within its version (23514)',
          await appt({ reminderAt: '2027-02-28 08:00' }) === '23514' && await appt({ reminderAt: '2027-03-02 08:00', reminderLocalDate: '2027-03-02', reminderLocalTime: '09:00' }) === '23514'
          && await appt({ reminderDispatchedVersion: 2 }) === '23514' && await appt({ reminderSuppressedAt: '2027-01-01' }) === '23514'
          && await appt({ reminderAt: '2027-02-28 08:00', reminderLocalDate: '2027-02-28', reminderLocalTime: '09:00' }) === null);
        check('C10', 'appointment: one idempotency key per (tenant, creator) (23505); short keys refused (23514)',
          await appt({ idempotencyKey: 'p6val-key-0001' }) === null && await appt({ idempotencyKey: 'p6val-key-0001' }) === '23505' && await appt({ idempotencyKey: 'short' }) === '23514');
        check('C10', 'appointment: unknown tenant / applicant / employee / responsible user refused (FK 23503)',
          await appt({ tenantId: 'p6val-missing' }) === '23503' && await appt({ applicantId: 'p6val-missing' }) === '23503'
          && await appt({ ownerType: 'EMPLOYEE', applicantId: null, employeeId: 'p6val-missing' }) === '23503' && await appt({ responsibleUserId: 'p6val-missing' }) === '23503');
        const apptId = (await c.query(`SELECT id FROM appointments WHERE "applicantId" = $1 LIMIT 1`, [ID('app-1')])).rows[0].id;
        check('C10', 'appointment: the applicant, the employee and the responsible user cannot be hard-deleted (23503, RESTRICT)',
          await err(`DELETE FROM applicants WHERE id = $1`, [ID('app-1')]) === '23503' && await err(`DELETE FROM employees WHERE id = $1`, [ID('emp-1')]) === '23503');
        const aev = (o) => err(`INSERT INTO appointment_events (id, "appointmentId", action, version) VALUES (gen_random_uuid()::text, $1, $2, $3)`, [o.appointmentId ?? apptId, o.action ?? 'CREATED', o.version ?? 1]);
        check('C10', 'appointment history: an event accepted; unknown action / version 0 refused (23514); unknown appointment refused (23503)',
          await aev({}) === null && await aev({ action: 'DELETED' }) === '23514' && await aev({ version: 0 }) === '23514' && await aev({ appointmentId: 'p6val-missing' }) === '23503');
        check('C10', 'appointment: an appointment with history cannot be hard-deleted (23503, RESTRICT)', await err(`DELETE FROM appointments WHERE id = $1`, [apptId]) === '23503');
        // C11: Phase 6 financial batches (TW-026)
        check('C11', 'financial batch: the pre-existing financial record keeps batchId NULL and its values',
          (await c.query(`SELECT "batchId", "companyDisbursedAmount"::text a, "transactionType" FROM financial_records WHERE id = $1`, [ID('FR1')])).rows
            .every((r) => r.batchId === null && r.a === '120.50' && r.transactionType === 'Cash Advance'));
        const H = 'a'.repeat(64);
        const fb = (o) => {
          const r = { tenantId: ID('tenant-A'), actorId: ID('UA'), idempotencyKey: `p6val-k-${++seq}`, requestHash: H, transactionType: 'Cash Advance',
            transactionDate: '2027-02-01', currency: 'EUR', amountPerEmployee: '10.10', employeeCount: 3, totalAmount: '30.30', ...o };
          const k = Object.keys(r);
          return err(`INSERT INTO financial_batches (id, ${k.map((x) => `"${x}"`).join(', ')}) VALUES (gen_random_uuid()::text, ${k.map((_, i) => `$${i + 1}`).join(', ')})`, k.map((x) => r[x]));
        };
        check('C11', 'financial batch: a consistent batch accepted', await fb({}) === null);
        check('C11', 'financial batch: total must equal amount × count exactly (23514)', await fb({ totalAmount: '30.31' }) === '23514' && await fb({ totalAmount: '30.29' }) === '23514');
        check('C11', 'financial batch: zero / negative amount, zero employees, malformed currency / hash, short key, over-long description refused (23514)',
          await fb({ amountPerEmployee: '0', totalAmount: '0' }) === '23514' && await fb({ amountPerEmployee: '-1', totalAmount: '-3' }) === '23514'
          && await fb({ employeeCount: 0, totalAmount: '0' }) === '23514' && await fb({ currency: 'eur' }) === '23514' && await fb({ currency: 'EURO' }) === '23514'
          && await fb({ requestHash: 'x' }) === '23514' && await fb({ idempotencyKey: 'short' }) === '23514' && await fb({ description: 'x'.repeat(501) }) === '23514');
        check('C11', 'financial batch: one batch per (actor, idempotency key) (23505)', await fb({ idempotencyKey: 'p6val-same-key' }) === null && await fb({ idempotencyKey: 'p6val-same-key', tenantId: ID('tenant-A') }) === '23505');
        check('C11', 'financial batch: unknown tenant / actor refused (FK 23503)', await fb({ tenantId: 'p6val-missing' }) === '23503' && await fb({ actorId: 'p6val-missing' }) === '23503');
        const batchId = (await c.query(`SELECT id FROM financial_batches WHERE "idempotencyKey" = 'p6val-same-key'`)).rows[0].id;
        check('C11', 'financial record: batchId must reference an existing batch (23503); a batch with records cannot be hard-deleted (23503, RESTRICT)',
          await err(`UPDATE financial_records SET "batchId" = 'p6val-missing' WHERE id = $1`, [ID('FR1')]) === '23503'
          && await err(`UPDATE financial_records SET "batchId" = $2 WHERE id = $1`, [ID('FR1'), batchId]) === null
          && await err(`DELETE FROM financial_batches WHERE id = $1`, [batchId]) === '23503');
        await c.query('ROLLBACK');
      });
      // C5: concurrency on the ledger key (20 parallel connections, ON CONFLICT DO NOTHING)
      {
        const tries = await Promise.all(Array.from({ length: 20 }, () => withClient(url, async (c) => (await c.query(
          `INSERT INTO notification_dedup_ledger (id, "tenantKey", "recipientUserId", "documentId", "expiryLifecycle", "eventType", "intervalDays", channel)
           VALUES (gen_random_uuid()::text, 'T', 'U', 'D-conc', '2027-01-01', 'DOCUMENT_EXPIRING_SOON', 14, 'EMAIL') ON CONFLICT DO NOTHING RETURNING id`)).rowCount)));
        check('C5', '20 concurrent emitters of one reminder key: exactly one wins', tries.reduce((a, b) => a + b, 0) === 1);
        await withClient(url, (c) => c.query(`DELETE FROM notification_dedup_ledger WHERE "documentId" = 'D-conc'`));
      }
      // C7: concurrency on the subject-ledger key and on the one-RUNNING digest run
      {
        const tries = await Promise.all(Array.from({ length: 20 }, () => withClient(url, async (c) => (await c.query(
          `INSERT INTO notification_subject_ledger (id, "tenantKey", "recipientUserId", "subjectType", "subjectId", lifecycle, "eventType", "interval", channel)
           VALUES (gen_random_uuid()::text, 'T', 'U', 'CONTRACT', 'K-conc', '2027-01-01', 'CONTRACT_ENDING', 7, 'EMAIL') ON CONFLICT DO NOTHING RETURNING id`)).rowCount)));
        check('C7', '20 concurrent emitters of one subject reminder key: exactly one wins', tries.reduce((a, b) => a + b, 0) === 1);
        await withClient(url, (c) => c.query(`INSERT INTO notification_digest_runs (id, "slotKey", "scheduledFor", "eligibleAt") SELECT 'p6-run-' || g, 'SCHEDULED:2027-02-' || lpad(g::text, 2, '0'), '2027-02-01', '2027-02-01' FROM generate_series(1, 10) g`));
        const claims = await Promise.all(Array.from({ length: 10 }, (_, i) => withClient(url, async (c) => {
          try { return (await c.query(`UPDATE notification_digest_runs SET status = 'RUNNING', "claimToken" = gen_random_uuid()::text, "claimedAt" = now(), "leaseUntil" = now() WHERE id = $1 RETURNING id`, [`p6-run-${i + 1}`])).rowCount; } catch (e) { return e.code === '23505' ? 0 : -1; }
        })));
        check('C7', '10 concurrent claims of different runs: exactly one RUNNING', claims.filter((x) => x === 1).length === 1 && !claims.includes(-1));
        await withClient(url, (c) => c.query(`DELETE FROM notification_subject_ledger WHERE "subjectId" = 'K-conc'; DELETE FROM notification_digest_runs WHERE id LIKE 'p6-run-%'`));
      }

      // V1 rewritten migration / D1 drift
      await withClient(url, (c) => c.query(`UPDATE "_prisma_migrations" SET checksum = repeat('0', 64) WHERE migration_name = $1`, [P5[2]]));
      const evV = await run('V1', { url, migrations: ALL });
      check('V1', 'an applied migration whose file no longer matches the recorded checksum is refused (MIGRATION_REWRITTEN)', refusal(evV) === 'MIGRATION_REWRITTEN');
      await withClient(url, (c) => c.query(`UPDATE "_prisma_migrations" SET checksum = $2 WHERE migration_name = $1`, [P5[2], sha(migrationFile(P5[2]))]));
      await withClient(url, (c) => c.query(`ALTER TABLE documents DROP CONSTRAINT documents_notification_mute_chk`));
      const evD = await run('D1', { url, migrations: [P5[2]] });
      check('D1', 'applied migration whose catalog drifted (CHECK dropped) is refused (APPLIED_BUT_CATALOG_DIFFERS)', refusal(evD) === 'APPLIED_BUT_CATALOG_DIFFERS');
      await dropDb('p5_val_a1');
    }

    // ── A2: checksum parity with Prisma's own resolve ───────────────────────
    {
      const url = await createDb('p5_val_a2', baseOld);
      await withClient(url, (c) => c.query(`DROP TABLE "_prisma_migrations"`));
      const r = spawnSync(process.execPath, [require.resolve('prisma/build/index.js'), 'migrate', 'resolve', '--applied', P5[2]],
        { cwd: BACKEND, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: url } });
      const recorded = r.status === 0 ? await withClient(url, async (c) => (await c.query(`SELECT checksum FROM "_prisma_migrations" WHERE migration_name = $1`, [P5[2]])).rows[0]?.checksum) : null;
      check('A2', 'the executor records the same checksum as `prisma migrate resolve --applied`', recorded === sha(migrationFile(P5[2])), { prismaExit: r.status, stderr: (r.stderr || '').slice(-300) });
      await dropDb('p5_val_a2');
    }

    // ── L / M / H: lock, manifest, history ──────────────────────────────────
    {
      const url = await createDb('p5_val_l1', baseOld);
      const holder = new Client({ connectionString: url }); await holder.connect();
      await holder.query(`SELECT pg_advisory_lock(hashtextextended($1, 0))`, [LOCK_NAME]);
      const s0 = await snapshot(url);
      const ev = await run('L1', { url, migrations: P5 });
      check('L1', 'a second executor on the same cluster is refused (EXECUTOR_LOCKED) and changes nothing', refusal(ev) === 'EXECUTOR_LOCKED' && same(s0, await snapshot(url)));
      await holder.end();
      check('M1', 'a migration without a manifest entry is refused (MANIFEST_ENTRY_MISSING)', refusal(await run('M1', { url, migrations: ['saas_phase0_foundations'] })) === 'MANIFEST_ENTRY_MISSING');
      await withClient(url, (c) => c.query(`DROP TABLE "_prisma_migrations"`));
      const s1 = await snapshot(url);
      check('H1', 'no history table without --allow-no-history is refused (HISTORY_TABLE_MISSING) and changes nothing', refusal(await run('H1', { url, migrations: P5 })) === 'HISTORY_TABLE_MISSING' && same(s1, await snapshot(url)));
      await dropDb('p5_val_l1');
    }

    // ── X: conflicts (preflight blocks; with the preflight bypassed by the
    //       self-test hook, the exact verification rolls back) ─────────────
    const conflicts = [
      ['X3', P4[0], `ALTER TABLE employment_contracts ADD COLUMN "terminationDocumentId" TEXT; ALTER TABLE employment_contracts ADD CONSTRAINT "employment_contracts_termination_not_contract_doc_chk" CHECK (true)`],
      ['X6', P4[2], `CREATE TYPE "DocumentProcurementStatus" AS ENUM ('OPEN', 'SENT', 'WAITING', 'DONE', 'VOID')`],
      ['X7', P4[2], `CREATE TABLE document_procurements (id TEXT PRIMARY KEY, "tenantId" TEXT NOT NULL, "ownerType" "EntityType" NOT NULL, "ownerId" TEXT NOT NULL, "documentTypeId" TEXT NOT NULL, status TEXT NOT NULL, note TEXT, "createdById" TEXT NOT NULL, "updatedById" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL)`],
      ['X9', P5[2], `ALTER TABLE documents ADD COLUMN "notificationsMutedAt" TIMESTAMP(3); ALTER TABLE documents ADD COLUMN "notificationsMutedById" TEXT; ALTER TABLE documents ADD COLUMN "notificationsMuteReason" TEXT; ALTER TABLE documents ADD CONSTRAINT documents_notification_mute_chk CHECK (true)`],
      ['X10', P5[1], `ALTER TABLE document_types ADD COLUMN "expiryReminderDays" TEXT`],
      ['X11', P5[0], `CREATE TABLE notification_dedup_ledger (id TEXT PRIMARY KEY, "tenantKey" TEXT NOT NULL, "recipientUserId" TEXT NOT NULL, "documentId" TEXT NOT NULL, "expiryLifecycle" TEXT NOT NULL, "eventType" TEXT NOT NULL, "intervalDays" INTEGER NOT NULL, channel TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, extra TEXT)`],
      ['X12', P5[0], `CREATE UNIQUE INDEX notification_dedup_ledger_key ON documents (id)`],
      // a db-push-shaped table (no CHECK yet) is accepted, but an EXTRA constraint is a conflict
      ['X16', P6[0], `CREATE TABLE notification_digest_runs (id TEXT PRIMARY KEY, "slotKey" TEXT NOT NULL, "scheduledFor" TIMESTAMP(3) NOT NULL, "eligibleAt" TIMESTAMP(3) NOT NULL, status TEXT NOT NULL DEFAULT 'PENDING', extra TEXT)`],
      ['X17', P6[0], `CREATE TABLE notification_subject_ledger (id TEXT PRIMARY KEY, "tenantKey" TEXT NOT NULL); CREATE UNIQUE INDEX notification_subject_ledger_key ON notification_subject_ledger ("tenantKey")`],
      ['X18', P6[1], `CREATE TABLE document_requirement_refs (id TEXT PRIMARY KEY, "sourceKind" TEXT NOT NULL, "sourceId" TEXT NOT NULL, extra TEXT)`],
      ['X19', P6[1], `CREATE TABLE document_requirement_refs (id TEXT NOT NULL, "sourceKind" TEXT NOT NULL, "sourceId" TEXT NOT NULL, "jobTypeId" TEXT, "jobAdId" TEXT, "stageTemplateId" TEXT, "documentTypeId" TEXT, resolution TEXT NOT NULL, "unresolvedKey" TEXT, "legacyValue" TEXT, origin TEXT NOT NULL, position INTEGER NOT NULL DEFAULT 0, "createdById" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT document_requirement_refs_pkey PRIMARY KEY (id)); ALTER TABLE document_requirement_refs ADD CONSTRAINT "document_requirement_refs_documentTypeId_fkey" FOREIGN KEY ("documentTypeId") REFERENCES document_types(id) ON DELETE CASCADE`],
      ['X20', P6[2], `CREATE TABLE profile_note_reminders (id TEXT PRIMARY KEY, "noteId" TEXT NOT NULL, extra TEXT)`],
      ['X22', P6[3], `CREATE TABLE appointments (id TEXT PRIMARY KEY, "tenantId" TEXT NOT NULL, extra TEXT)`],
      ['X24', P6[4], `CREATE TABLE financial_batches (id TEXT PRIMARY KEY, "tenantId" TEXT NOT NULL, extra TEXT)`],
      ['X25', P6[4], `ALTER TABLE financial_records ADD COLUMN "batchId" INTEGER`],
      ['X23', P6[3], `CREATE TABLE appointment_events (id TEXT PRIMARY KEY, "appointmentId" TEXT NOT NULL, action TEXT NOT NULL, "actorId" TEXT, version INTEGER NOT NULL, details JSONB, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP); ALTER TABLE appointment_events ADD CONSTRAINT "appointment_events_chk" CHECK (action <> '')`],
      ['X21', P6[2], `CREATE TABLE profile_note_reminders (id TEXT NOT NULL, "noteId" TEXT NOT NULL, "tenantId" TEXT NOT NULL, "assigneeId" TEXT NOT NULL, "remindAt" TIMESTAMP(3) NOT NULL, "localDate" TEXT NOT NULL, "localTime" TEXT NOT NULL, "timeZone" TEXT NOT NULL DEFAULT 'Europe/Bratislava', status TEXT NOT NULL DEFAULT 'SCHEDULED', version INTEGER NOT NULL DEFAULT 1, "dispatchedVersion" INTEGER, "deliveredAt" TIMESTAMP(3), "suppressedAt" TIMESTAMP(3), "suppressedReason" TEXT, "createdById" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedById" TEXT, "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "completedById" TEXT, "completedAt" TIMESTAMP(3), "cancelledById" TEXT, "cancelledAt" TIMESTAMP(3), "cancelReason" TEXT, CONSTRAINT profile_note_reminders_pkey PRIMARY KEY (id)); ALTER TABLE profile_note_reminders ADD CONSTRAINT "profile_note_reminders_noteId_fkey" FOREIGN KEY ("noteId") REFERENCES profile_notes(id) ON DELETE CASCADE`],
      ['X15', P5[0], `CREATE TABLE notification_dedup_ledger (id TEXT NOT NULL, "tenantKey" TEXT NOT NULL, "recipientUserId" TEXT NOT NULL, "documentId" TEXT NOT NULL, "expiryLifecycle" TEXT NOT NULL, "eventType" TEXT NOT NULL, "intervalDays" INTEGER NOT NULL, channel TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT notification_dedup_ledger_pkey PRIMARY KEY (id)); ALTER TABLE notification_dedup_ledger ADD CONSTRAINT notification_dedup_ledger_extra_chk CHECK ("intervalDays" > 1000)`],
    ];
    for (const [id, m, sql] of conflicts) {
      const db = `p5_val_${id.toLowerCase()}`;
      const url = await createDb(db, baseOld);
      // apply the migrations this one depends on (earlier in ALL) raw, then the conflict
      await withClient(url, async (c) => { for (const x of ALL.slice(0, ALL.indexOf(m))) await c.query(migrationFile(x)); await c.query(sql); });
      const s0 = await snapshot(url);
      const ev = await run(id, { url, migrations: [m] });
      const s1 = await snapshot(url);
      check(id, `${m}: preflight blocks (OBJECT_EXISTS_WITH_OTHER_DEFINITION) and nothing changes`,
        refusal(ev) === 'PREFLIGHT_BLOCKED' && ev.refusal.detail.blockers.some((b) => b.code === 'OBJECT_EXISTS_WITH_OTHER_DEFINITION') && same(s0, s1), { blockers: ev.refusal?.detail?.blockers?.map((b) => b.object) });
      const evB = await run(`${id}v`, { url, migrations: [m], testHooks: { skipPreflight: true } });
      const s2 = await snapshot(url);
      check(id, `${m}: with the preflight bypassed (self-test hook) the run is still refused (${refusal(evB)}) and rolled back — catalog, rows and history unchanged`,
        ['VERIFY_FAILED', 'APPLY_FAILED'].includes(refusal(evB)) && same(s0, s2));
      await dropDb(db);
    }
    // X13: row-level blockers of the Phase 5 preflights
    {
      const url = await createDb('p5_val_x13', baseOld);
      await withClient(url, async (c) => {
        for (const x of P4) await c.query(migrationFile(x));
        await c.query(bootOutboxDdl());
        await c.query(`INSERT INTO notification_email_outbox ("userId", email, "eventType", title, message, status) VALUES ('u', 'u@p5val.example.invalid', 'E', 't', 'm', 'WHATEVER')`);
        await c.query(`INSERT INTO system_settings (id, key, value, category, "updatedAt") VALUES ('p5val-S2', 'notifications.expiryReminderDays', '[7,7]', 'notifications', now())`);
      });
      const ev = await run('X13', { url, migrations: [P5[0]] });
      check('X13', 'outbox row with an unknown status blocks TW-021 (OUTBOX_UNKNOWN_STATUS)', refusal(ev) === 'PREFLIGHT_BLOCKED' && ev.refusal.detail.blockers.some((b) => b.code === 'OUTBOX_UNKNOWN_STATUS'));
      const ev2 = await run('X13b', { url, migrations: [P5[1]] });
      check('X13', 'an invalid stored global interval default blocks TW-022 (GLOBAL_REMINDER_DAYS_INVALID)', refusal(ev2) === 'PREFLIGHT_BLOCKED' && ev2.refusal.detail.blockers.some((b) => b.code === 'GLOBAL_REMINDER_DAYS_INVALID'));
      await dropDb('p5_val_x13');
    }
    // X14: a failure inside the transaction after the body (hook) leaves nothing behind
    {
      const url = await createDb('p5_val_x14', baseOld);
      await withClient(url, async (c) => { for (const x of P4) await c.query(migrationFile(x)); });
      const s0 = await snapshot(url);
      const ev = await run('X14', { url, migrations: [P5[2]], testHooks: { beforeVerify: async (c) => { await c.query(`ALTER TABLE documents DROP CONSTRAINT documents_notification_mute_chk`); } } });
      check('X14', 'exact verification failure (object removed before verify) rolls back the migration and records no history', refusal(ev) === 'VERIFY_FAILED' && same(s0, await snapshot(url)));
      await dropDb('p5_val_x14');
    }

    // ── R: guarded recovery through the executor ────────────────────────────
    {
      const url = await createDb('p5_val_r1', baseOld);
      const s0 = await snapshot(url); const o0 = await oldRows(url, oldCols);
      const evA = await run('R0', { url, migrations: ALL });
      check('R0', `setup: ${N} migrations applied`, evA.outcome === 'OK');
      const sA = await snapshot(url); const oA = await oldRows(url, oldCols);
      check('R1', 'recovery without --confirm-maintenance is refused (MAINTENANCE_NOT_CONFIRMED) and changes nothing',
        refusal(await run('R1a', { url, mode: 'recover', recover: P5[2] })) === 'MAINTENANCE_NOT_CONFIRMED' && same(sA, await snapshot(url)));
      // R2: data present → each guarded down refuses
      const guarded = [
        [P5[2], `UPDATE documents SET "notificationsMutedAt" = now(), "notificationsMutedById" = '${ID('UA')}', "notificationsMuteReason" = 'synthetic' WHERE id = '${ID('D1')}'`, /TW023_RECOVERY_REFUSED: muted documents present/,
          `UPDATE documents SET "notificationsMutedAt" = NULL, "notificationsMutedById" = NULL, "notificationsMuteReason" = NULL WHERE id = '${ID('D1')}'`],
        [P5[1], `UPDATE document_types SET "expiryReminderDays" = '{30,7}' WHERE id = '${ID('DT1')}'`, /TW022_RECOVERY_REFUSED: per-type overrides present/,
          `UPDATE document_types SET "expiryReminderDays" = NULL WHERE id = '${ID('DT1')}'`],
        [P5[0], `INSERT INTO notification_dedup_ledger (id, "tenantKey", "recipientUserId", "documentId", "expiryLifecycle", "eventType", "intervalDays", channel) VALUES ('p5val-L1', 'T', 'U', 'D', '2027-01-01', 'E', 7, 'EMAIL')`, /TW021_RECOVERY_REFUSED: de-duplication ledger not empty/,
          `DELETE FROM notification_dedup_ledger WHERE id = 'p5val-L1'`],
        [P5[0], `INSERT INTO notification_email_outbox ("userId", email, "eventType", title, message, "notBefore", "deferredReason") VALUES ('u', 'u@p5val.example.invalid', 'E', 't', 'm', now() + interval '2 days', 'WEEKEND')`, /TW021_RECOVERY_REFUSED: deferred/,
          `DELETE FROM notification_email_outbox WHERE "deferredReason" = 'WEEKEND'`],
        [P6[0], `INSERT INTO notification_digest_runs (id, "slotKey", "scheduledFor", "eligibleAt") VALUES ('p6val-R1', 'SCHEDULED:2027-01-08', '2027-01-08 07:00', '2027-01-11 07:00')`, /P6_1_RECOVERY_REFUSED: digest runs recorded/,
          `DELETE FROM notification_digest_runs WHERE id = 'p6val-R1'`],
        [P6[0], `INSERT INTO notification_subject_ledger (id, "tenantKey", "recipientUserId", "subjectType", "subjectId", lifecycle, "eventType", "interval", channel) VALUES ('p6val-S1', 'T', 'U', 'CONTRACT', 'K1', '2027-01-01', 'CONTRACT_ENDING', 7, 'IN_APP')`, /P6_1_RECOVERY_REFUSED: subject ledger not empty/,
          `DELETE FROM notification_subject_ledger WHERE id = 'p6val-S1'`],
        [P6[1], `INSERT INTO document_requirement_refs (id, "sourceKind", "sourceId", "jobTypeId", "documentTypeId", resolution, origin) VALUES ('p6val-REF1', 'JOB_TYPE', '${ID('JT1')}', '${ID('JT1')}', '${ID('DT1')}', 'RESOLVED', 'CONFIGURATION')`, /P6_2_RECOVERY_REFUSED: document requirement references present/,
          `DELETE FROM document_requirement_refs WHERE id = 'p6val-REF1'`],
        [P6[2], `INSERT INTO profile_note_reminders (id, "noteId", "tenantId", "assigneeId", "createdById", "remindAt", "localDate", "localTime") VALUES ('p6val-NR1', '${ID('N1')}', '${ID('tenant-A')}', '${ID('UA')}', '${ID('UA')}', '2027-03-01 08:00', '2027-03-01', '09:00')`, /P6_3_RECOVERY_REFUSED: note reminders present/,
          `DELETE FROM profile_note_reminders WHERE id = 'p6val-NR1'`],
        [P6[3], `INSERT INTO appointments (id, "tenantId", "ownerType", "applicantId", type, "startsAt", "localDate", "localTime", "responsibleUserId", "createdById") VALUES ('p6val-AP1', '${ID('tenant-A')}', 'APPLICANT', '${ID('app-1')}', 'VISA', '2027-03-01 08:00', '2027-03-01', '09:00', '${ID('UA')}', '${ID('UA')}')`, /P6_4_RECOVERY_REFUSED: appointments present/,
          `DELETE FROM appointments WHERE id = 'p6val-AP1'`],
        [P6[4], `INSERT INTO financial_batches (id, "tenantId", "actorId", "idempotencyKey", "requestHash", "transactionType", "transactionDate", currency, "amountPerEmployee", "employeeCount", "totalAmount") VALUES ('p6val-FB1', '${ID('tenant-A')}', '${ID('UA')}', 'p6val-key-0001', '${'b'.repeat(64)}', 'Cash Advance', '2027-02-01', 'EUR', 5, 2, 10)`, /P6_5_RECOVERY_REFUSED: financial batches present/,
          `DELETE FROM financial_batches WHERE id = 'p6val-FB1'`],
        [P4[1], `UPDATE profile_notes SET "isPrivate" = true WHERE id = '${ID('N1')}'`, /BD32_RECOVERY_REFUSED: BD-32 data present/,
          `UPDATE profile_notes SET "isPrivate" = false WHERE id = '${ID('N1')}'`],
      ];
      for (const [m, setup, expect, undo] of guarded) {
        await withClient(url, (c) => c.query(setup));
        const before = await snapshot(url);
        const ev = await run(`R2-${m}`, { url, mode: 'recover', recover: m, confirmMaintenance: m });
        check('R2', `${m}: recovery with its data present is refused by the script and changes nothing`,
          refusal(ev) === 'RECOVER_REFUSED_BY_SCRIPT' && expect.test(ev.refusal.detail.message) && same(before, await snapshot(url)), { message: ev.refusal?.detail?.message });
        await withClient(url, (c) => c.query(undo));
      }
      // R3: neutral data → recover Phase 6 then Phase 5 in reverse order
      // (Phase 6 references the Phase 5 ledger), then re-apply
      const LATE = [...P5, ...P6];
      for (const m of [...LATE].reverse()) {
        const ev = await run(`R3-${m}`, { url, mode: 'recover', recover: m, confirmMaintenance: m });
        check('R3', `${m}: recovered with neutral data (objects gone, history rolled back)`, ev.outcome === 'OK' && ev.results[0].outcome === 'RECOVERED', { refusal: ev.refusal });
      }
      const sR = await snapshot(url);
      const p5Objects = { columns: [], tables: [], indexes: [], constraints: [], enums: [] };
      for (const m of LATE) for (const k of Object.keys(p5Objects)) p5Objects[k].push(...(MANIFEST[m].objects[k] ?? []));
      const p5Cat = await withClient(url, (c) => objectCatalog(c, p5Objects));
      const p5Absent = Object.values(p5Cat).every((k) => Object.values(k).every((v) => v === null));
      check('R3', 'after recovering Phases 6 and 5: their objects are absent and pre-existing rows unchanged',
        p5Absent && same(await oldRows(url, oldCols), oA)
        && sR.history.filter((h) => LATE.includes(h.migration_name)).every((h) => h.rolled_back));
      const evRe = await run('R4', { url, migrations: LATE });
      const sRe = await snapshot(url);
      check('R4', 're-apply after recovery: APPLIED_VERIFIED again and the catalog equals the first apply', evRe.outcome === 'OK' && same(sRe.cat, sA.cat));
      check('R0', 'pre-existing rows (pre-existing columns) identical to the base throughout', same(await oldRows(url, oldCols), o0) && same(oA, o0));
      await dropDb('p5_val_r1');
    }

    // ── P: `prisma db push` shape (current schema + boot outbox, no history) ─
    {
      const url = await createDb('p5_val_p1', basePush);
      const r0 = await snapshot(url);
      check('P1', 'db push base without --allow-no-history is refused', refusal(await run('P1a', { url, migrations: ALL })) === 'HISTORY_TABLE_MISSING');
      const ev = await run('P1', { url, migrations: ALL, allowNoHistory: true });
      const s1 = await snapshot(url);
      check('P1', `db push shape: all ${N} APPLIED_VERIFIED against the SAME expected catalogs (history: evidence only)`, ev.outcome === 'OK' && ALL.every((m) => outcomes(ev)[m] === 'APPLIED_VERIFIED'), { refusal: ev.refusal });
      check('P1', 'db push shape: pre-existing rows (incl. an outbox row) unchanged', same(r0.rows, s1.rows));
      await dropDb('p5_val_p1');
    }

    // ── K: never started by the application ─────────────────────────────────
    {
      const g = spawnSync('grep', ['-rlE', 'scripts/saas/migrate|guarded-executor', join(BACKEND, 'src')], { encoding: 'utf8' });
      check('K1', 'no application source references the executor (never run at start-up)', g.stdout.trim() === '');
      const boot = readFileSync(join(BACKEND, 'src', 'prisma', 'prisma.service.ts'), 'utf8');
      check('K1', 'the boot DDL does not create any Phase 5 or Phase 6 object', !/notBefore|claimToken|notification_dedup_ledger|notificationsMuted|expiryReminderDays|notification_digest_runs|notification_digest_items|notification_subject_ledger|document_requirement_refs|profile_note_reminder|appointment_events|"appointments"|financial_batches|batchId/.test(boot));
    }
  } finally {
    for (const db of [...created]) await dropDb(db).catch(() => {});
  }
  report.results = results;
  report.passed = results.filter((r) => r.ok).length;
  report.failed = results.filter((r) => !r.ok).length;
  if (arg('out')) writeFileSync(arg('out'), JSON.stringify(report, null, 2));
  console.log(`executor self-test: ${report.passed} passed, ${report.failed} failed`);
  process.exitCode = report.failed ? 1 : 0;
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
