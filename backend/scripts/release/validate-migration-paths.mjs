#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// validate-migration-paths.mjs — Phase 7A (P7-MIG-01 / L-2 / A5): LOCAL
// validation of the supported migration paths in a THROWAWAY PostgreSQL
// cluster (initdb in a temporary directory, loopback only, deleted at the
// end). Synthetic data only. Never connects to anything else.
//
//   node scripts/release/validate-migration-paths.mjs --capture
//       (once, before committing) apply the baseline + release migrations
//       raw (psql, ON_ERROR_STOP, one transaction each) on p7_val_capture and
//       write the expected catalogs the executor and the readiness check
//       verify against: scripts/saas/migrate/expected/<new>.json and
//       prisma/release/expected-schema.json; then the approved manifest.
//       Review the diff before committing.
//
//   node scripts/release/validate-migration-paths.mjs --out=<file.json>
//       every environment below through the REAL release tool (run()),
//       with the committed files; exit 0 only when every check passes.
//
// Environments:
//   E1 empty database → install
//   E2 original imported schema (rebuilt with the 63527e8 recipe itself, not
//      from the dump) → upgrade
//   E3 production-shaped synthetic database (E2 + synthetic rows in the
//      tables the release touches, including legacy shapes the old start-up
//      code converted) → upgrade; every pre-existing row unchanged except the
//      documented conversions
//   E4 intermediate states (baseline + the first k release migrations, k = 1,
//      2, 8) → upgrade
//   E5 Phase 6 schema (rebuilt with the eff19b7 recipe: 25 folder migrations
//      + its start-up DDL) → upgrade (only the consolidation is pending)
//   E6 conflicting definitions → refused at PREFLIGHT, nothing changed
//   E7 failed migration (fault injected inside the transaction) → refused,
//      nothing of it left, history accurate; re-run completes
//   E8 repeated execution → no-op, catalog and history unchanged
//   E9 concurrent attempts → exactly one runs, the other is refused
//      (RELEASE_LOCKED); a change between preflight and execution →
//      PREFLIGHT_CHANGED
//   R  refusals: no --local-only, NODE_ENV=production, non-loopback host,
//      production-like database name, wrong release SHA, install on a
//      non-empty database, upgrade of a database with unknown history
// Catalog equivalence: E1 = E2 = E3 = E4(k) = E5 (differences listed; any
// difference fails unless documented in ALLOWED below).
// ─────────────────────────────────────────────────────────────────────────────
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { startThrowawayCluster } from './lib/throwaway-pg.mjs';
import { buildRecipeDb } from './lib/recipe-db.mjs';
import { readCatalog, catalogHash, diffCatalogs, unexplained } from './lib/catalog.mjs';
import { BACKEND, BASELINE_REVISION, HISTORICAL_MIGRATIONS, RELEASE_MIGRATIONS, migrationChecksum } from './release-manifest.mjs';
import { run, RELEASE_LOCK } from './release-migrate.mjs';
import { objectCatalog } from '../saas/migrate/guarded-executor.mjs';
import { MANIFEST } from '../saas/migrate/manifest.mjs';
import { MIGRATION_POSTCONDITIONS } from '../../test/security/fixture/postconditions.mjs';

const require = createRequire(join(BACKEND, 'package.json'));
const { Client } = require('pg');
const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const WORK = join(BACKEND, '.release-work');
const PHASE6_REVISION = 'eff19b76f5dda1fd0c8c848ea4472ed3f60d5dfa';
const sha = (s) => createHash('sha256').update(s).digest('hex');
const HEAD = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: BACKEND, encoding: 'utf8' }).stdout.trim();

// Documented catalog differences between paths (doc 69 §equivalence). Empty
// unless a difference is understood and accepted; everything else fails.
const ALLOWED = [];

const checks = [];
const check = (env, name, ok, detail = {}) => { checks.push({ env, name, ok: !!ok, ...detail }); console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${env} ${name}${ok ? '' : ` ${JSON.stringify(detail).slice(0, 400)}`}`); };

async function withDb(cluster, db, fn) { const c = new Client({ connectionString: cluster.url(db) }); await c.connect(); try { return await fn(c); } finally { await c.end(); } }
const catalogOf = (cluster, db) => withDb(cluster, db, (c) => readCatalog(c));
const historyOf = (cluster, db) => withDb(cluster, db, async (c) => (await c.query(`SELECT migration_name, checksum, finished_at IS NOT NULL AS f, rolled_back_at IS NOT NULL AS r, logs FROM "_prisma_migrations" ORDER BY migration_name, started_at`)).rows);
const tool = (cluster, db, command, extra = {}) => run({ command, url: cluster.url(db), localOnly: true, releaseSha: HEAD, env: { NODE_ENV: 'test' }, ...extra });

function applyBaselineRaw(cluster, db) {
  cluster.psql('postgres', `CREATE DATABASE "${db}"`);
  for (const f of ['original-import-baseline.sql', 'original-import-reference-data.sql']) {
    const r = cluster.psqlFile(db, join(BACKEND, 'prisma', 'release', 'baseline', f), { single: true });
    if (r.status !== 0) throw new Error(`baseline ${f}: ${r.err.slice(0, 400)}`);
  }
}

// ── --capture ────────────────────────────────────────────────────────────────
async function captureMode(cluster) {
  const db = 'p7_val_capture';
  applyBaselineRaw(cluster, db);
  const objectsMatch = {};
  for (const name of RELEASE_MIGRATIONS) {
    const r = cluster.psqlFile(db, join(BACKEND, 'prisma', 'migrations', name, 'migration.sql'));
    if (r.status !== 0) throw new Error(`raw apply ${name}: ${cluster.redact(r.err).slice(0, 600)}`);
    const cat = await withDb(cluster, db, (c) => objectCatalog(c, MANIFEST[name].objects));
    const file = join(BACKEND, 'scripts', 'saas', 'migrate', 'expected', `${name}.json`);
    // Captured (written) for the migrations whose catalog is derived here and
    // for a NEW migration that has no committed catalog yet (Phase 7A-RBAC:
    // saas_p7a_rbac_1_role_permission_history); every other committed file is
    // only compared, never overwritten.
    if (['saas_p7a_1_startup_schema_consolidation', 'saas_sec35_attendance_lock_isolation'].includes(name) || !existsSync(file)) {
      writeFileSync(file, JSON.stringify(cat, null, 2) + '\n');
      objectsMatch[name] = 'CAPTURED';
    } else {
      const committed = JSON.parse(readFileSync(file, 'utf8'));
      objectsMatch[name] = JSON.stringify(committed) === JSON.stringify(JSON.parse(JSON.stringify(cat))) ? 'MATCHES_COMMITTED' : 'DIFFERS_FROM_COMMITTED';
      if (objectsMatch[name] !== 'MATCHES_COMMITTED') writeFileSync(join(WORK, `${name}.captured.json`), JSON.stringify(cat, null, 2) + '\n');
    }
  }
  const cat = await catalogOf(cluster, db);
  writeFileSync(join(BACKEND, 'prisma', 'release', 'expected-schema.json'), JSON.stringify({ enums: cat.enums, tables: Object.fromEntries(Object.entries(cat.tables).map(([t, v]) => [t, { columns: v.columns, constraints: v.constraints, indexes: v.indexes }])) }, null, 1) + '\n');
  const w = spawnSync(process.execPath, [join(BACKEND, 'scripts', 'release', 'release-manifest.mjs'), '--write'], { encoding: 'utf8' });
  console.log(JSON.stringify({ captured: true, catalogSha256: catalogHash(cat), tables: Object.keys(cat.tables).length, objectsMatch, manifest: w.stdout.trim() }, null, 2));
}

// ── synthetic production-shaped rows (E3) ───────────────────────────────────
async function seedSynthetic(c) {
  const cols = async (t) => (await c.query(`SELECT column_name AS n, data_type AS dt, udt_name AS udt, is_nullable = 'NO' AS req, column_default AS def FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position`, [t])).rows;
  const fks = async (t) => (await c.query(`SELECT a.attname AS col, cf.relname AS ref FROM pg_constraint x JOIN pg_class c0 ON c0.oid = x.conrelid JOIN pg_class cf ON cf.oid = x.confrelid
                                            JOIN pg_attribute a ON a.attrelid = x.conrelid AND a.attnum = x.conkey[1] WHERE x.contype = 'f' AND c0.relname = $1 AND array_length(x.conkey, 1) = 1`, [t])).rows;
  let n = 0;
  async function insert(t, given = {}) {
    n++;
    const cs = await cols(t); const fk = Object.fromEntries((await fks(t)).map((r) => [r.col, r.ref]));
    const names = []; const vals = []; const params = [];
    for (const col of cs) {
      let v;
      if (col.n in given) v = given[col.n];
      else if (!col.req || col.def !== null) continue;
      else if (fk[col.n]) v = (await c.query(`SELECT id FROM "${fk[col.n]}" ORDER BY id LIMIT 1`)).rows[0]?.id ?? (fk[col.n] !== t ? (await insert(fk[col.n])).id : null);
      else if (col.n === 'id') v = `syn-${t}-${n}`;
      else if (col.dt === 'USER-DEFINED') v = (await c.query(`SELECT e.enumlabel FROM pg_enum e JOIN pg_type ty ON ty.oid = e.enumtypid WHERE ty.typname = $1 ORDER BY e.enumsortorder LIMIT 1`, [col.udt])).rows[0].enumlabel;
      else if (/char|text/.test(col.dt)) v = `syn-${col.n}-${n}`;
      else if (/int|numeric|double|real/.test(col.dt)) v = 1;
      else if (col.dt === 'boolean') v = false;
      else if (/timestamp|date/.test(col.dt)) v = '2026-01-15T10:00:00Z';
      else if (/json/.test(col.dt)) v = '{}';
      else if (col.dt === 'ARRAY') v = '{}';
      else v = null;
      names.push(`"${col.n}"`); params.push(v); vals.push(`$${params.length}`);
    }
    const r = await c.query(`INSERT INTO "${t}" (${names.join(', ')}) VALUES (${vals.join(', ')}) RETURNING *`, params);
    return r.rows[0];
  }
  const out = {};
  out.user = await insert('users', { email: 'syn-user@example.invalid' });
  out.agency = await insert('agencies');
  out.applicant = await insert('applicants', { email: 'dup@example.invalid' });
  out.applicant2 = await insert('applicants', { email: 'dup2@example.invalid' });
  out.employee = await insert('employees');
  out.document = await insert('documents', { entityType: 'APPLICANT', entityId: out.applicant.id, name: 'Profile photo (legacy)', fileUrl: '/uploads/syn-photo.jpg' });
  out.fin = await insert('financial_records', { deductionAmount: '12.50', payrollReference: 'SYN-PR-1' });
  out.lockNull = await insert('attendance_locked_periods', { year: 2025, month: 1, tenantId: null });
  out.vehicle = await c.query(`SELECT 1`).then(() => insert('vehicles', {}));
  await c.query(`UPDATE vehicles SET type = 'TRUCK' WHERE id = $1`, [out.vehicle.id]).catch(() => null);
  out.setting = await insert('system_settings', { key: 'vehicle.statuses', value: '["Custom A","Custom B"]', category: 'vehicle' });
  out.financeType = await insert('finance_transaction_types', { name: 'Synthetic Existing Type', updatedAt: '2026-01-15T10:00:00Z' });
  await insert('notifications').catch(() => null);
  await insert('audit_logs').catch(() => null);
  return out;
}
async function rowHashes(c) {
  const tables = (await c.query(`SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND relname <> '_prisma_migrations' ORDER BY 1`)).rows.map((r) => r.relname);
  const out = {};
  for (const t of tables) {
    const cs = (await c.query(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 ORDER BY 1`, [t])).rows.map((r) => r.column_name);
    const key = cs.includes('id') ? '"id"::text' : `row(${cs.map((k) => `"${k}"`).join(',')})::text`;
    const r = await c.query(`SELECT count(*)::int AS n, md5(coalesce(string_agg(md5(row(${cs.map((k) => `"${k}"`).join(', ')})::text), '' ORDER BY ${key}), '')) AS h FROM "${t}"`);
    out[t] = { n: r.rows[0].n, h: r.rows[0].h, cols: cs };
  }
  return out;
}

// ── validation ───────────────────────────────────────────────────────────────
async function validate(cluster) {
  const results = {};
  // Templates: the original imported schema via its own recipe, and Phase 6.
  console.log('building E2 template (63527e8 recipe) …');
  const b0 = buildRecipeDb(cluster, 'p7_val_tpl_b0', { ref: BASELINE_REVISION, work: join(WORK, 'tpl-b0'), folders: HISTORICAL_MIGRATIONS, postconditions: MIGRATION_POSTCONDITIONS });
  results.templateB0 = { notRecorded: b0.folder.filter((f) => !f.recorded).map((f) => f.name), boot: b0.boot };
  const committedBaseline = JSON.parse(readFileSync(join(BACKEND, 'prisma', 'release', 'baseline', 'original-import-catalog.json'), 'utf8'));
  const tplCat = await catalogOf(cluster, 'p7_val_tpl_b0');
  check('E2', 'recipe-built original schema equals the committed baseline catalog', diffCatalogs(committedBaseline, tplCat).length === 0, { diffs: diffCatalogs(committedBaseline, tplCat).slice(0, 5) });
  console.log('building E5 template (eff19b7 recipe) …');
  const y = buildRecipeDb(cluster, 'p7_val_tpl_p6', { ref: PHASE6_REVISION, work: join(WORK, 'tpl-p6'), folders: 'all', postconditions: MIGRATION_POSTCONDITIONS });
  results.templateP6 = { notRecorded: y.folder.filter((f) => !f.recorded).map((f) => f.name), boot: y.boot };
  const fromTpl = (db, tpl) => cluster.psql('postgres', `CREATE DATABASE "${db}" TEMPLATE "${tpl}"`);

  // E1
  cluster.psql('postgres', 'CREATE DATABASE p7_val_e1');
  const e1 = await tool(cluster, 'p7_val_e1', 'install', { evidencePath: join(WORK, 'e1-install.json') });
  check('E1', 'install on an empty database', e1.outcome === 'OK', { refusal: e1.refusal });
  const e1h = await historyOf(cluster, 'p7_val_e1');
  check('E1', `history: ${HISTORICAL_MIGRATIONS.length} historical rows carry the verified-baseline marker, ${RELEASE_MIGRATIONS.length} release rows`, e1h.filter((r) => /^tempworks:baseline-verified:/.test(r.logs ?? '')).length === HISTORICAL_MIGRATIONS.length && e1h.filter((r) => RELEASE_MIGRATIONS.includes(r.migration_name) && r.f && !r.r).length === RELEASE_MIGRATIONS.length, { rows: e1h.length });
  check('E1', 'history checksums equal the files', e1h.every((r) => r.checksum === migrationChecksum(r.migration_name)));
  const E1 = await catalogOf(cluster, 'p7_val_e1');
  const v1 = await tool(cluster, 'p7_val_e1', 'verify');
  check('E1', 'verify: every migration verified and the schema ready', v1.outcome === 'OK', { refusal: v1.refusal, steps: v1.steps.filter((s) => s.ok === false) });
  const seedRows = await withDb(cluster, 'p7_val_e1', async (c) => ({
    finance: (await c.query(`SELECT name, "sortOrder" FROM finance_transaction_types ORDER BY "sortOrder"`)).rows,
    wh: (await c.query(`SELECT value FROM work_history_event_types ORDER BY "sortOrder"`)).rows.map((r) => r.value),
    vehicleKeys: (await c.query(`SELECT count(*)::int AS n FROM system_settings WHERE key LIKE 'vehicle.%'`)).rows[0].n,
  }));
  check('E1', 'FIX-01: the 12 existing finance transaction types are seeded (no new types or values)', seedRows.finance.length === 12 && seedRows.finance[0].name === 'Cash Advance' && seedRows.finance[11].name === 'Other' && seedRows.finance[11].sortOrder === 110, { got: seedRows.finance.map((r) => r.name) });
  check('E1', 'work-history event types and the 12 vehicle lookups are seeded', seedRows.wh.length === 7 && seedRows.vehicleKeys === 12, seedRows);

  // E2
  fromTpl('p7_val_e2', 'p7_val_tpl_b0');
  const e2 = await tool(cluster, 'p7_val_e2', 'upgrade', { evidencePath: join(WORK, 'e2-upgrade.json') });
  check('E2', 'upgrade of the original imported schema', e2.outcome === 'OK', { refusal: e2.refusal });
  const E2 = await catalogOf(cluster, 'p7_val_e2');
  const d12 = unexplained(diffCatalogs(E1, E2), ALLOWED);
  check('E2', 'catalog equals the fresh install (E1)', d12.length === 0, { diffs: d12.slice(0, 10), count: d12.length });

  // E3
  fromTpl('p7_val_e3', 'p7_val_tpl_b0');
  const seeded = await withDb(cluster, 'p7_val_e3', (c) => seedSynthetic(c));
  const before = await withDb(cluster, 'p7_val_e3', (c) => rowHashes(c));
  const e3 = await tool(cluster, 'p7_val_e3', 'upgrade', { evidencePath: join(WORK, 'e3-upgrade.json') });
  check('E3', 'upgrade of a production-shaped synthetic database', e3.outcome === 'OK', { refusal: e3.refusal });
  const after = await withDb(cluster, 'p7_val_e3', async (c) => {
    const h = {};
    for (const [t, b] of Object.entries(before)) {
      const r = await c.query(`SELECT count(*)::int AS n, md5(coalesce(string_agg(md5(row(${b.cols.map((k) => `"${k}"`).join(', ')})::text), '' ORDER BY ${b.cols.includes('id') ? '"id"::text' : `row(${b.cols.map((k) => `"${k}"`).join(',')})::text`}), '')) AS h FROM "${t}"`);
      h[t] = { n: r.rows[0].n, h: r.rows[0].h };
    }
    return h;
  });
  // Documented conversions (the former start-up code did the same): vehicles
  // legacy enum codes relabelled; legacy single deductions backfilled into
  // financial_record_deductions; seeds only where empty / key missing.
  const EXPECTED_CHANGE = new Set(['vehicles', 'financial_record_deductions', 'work_history_event_types', 'system_settings']);
  const changed = Object.keys(before).filter((t) => before[t].h !== after[t].h);
  check('E3', 'pre-existing rows unchanged outside the documented conversions', changed.every((t) => EXPECTED_CHANGE.has(t)), { changed });
  const e3facts = await withDb(cluster, 'p7_val_e3', async (c) => ({
    docKept: (await c.query(`SELECT count(*)::int AS n FROM documents WHERE id = $1`, [seeded.document.id])).rows[0].n,
    settingKept: (await c.query(`SELECT value FROM system_settings WHERE key = 'vehicle.statuses'`)).rows[0]?.value,
    financeTypes: (await c.query(`SELECT name FROM finance_transaction_types ORDER BY name`)).rows.map((r) => r.name),
    deduction: (await c.query(`SELECT amount::text FROM financial_record_deductions WHERE "financialRecordId" = $1`, [seeded.fin.id])).rows.map((r) => r.amount),
    vehicleType: (await c.query(`SELECT type FROM vehicles WHERE id = $1`, [seeded.vehicle.id])).rows[0]?.type,
    lockKept: (await c.query(`SELECT count(*)::int AS n FROM attendance_locked_periods WHERE id = $1 AND "tenantId" IS NULL`, [seeded.lockNull.id])).rows[0].n,
    dupEmailsAllowed: (await c.query(`SELECT count(*)::int AS n FROM pg_index ix JOIN pg_class t ON t.oid = ix.indrelid JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = ANY(ix.indkey) WHERE t.relname = 'applicants' AND a.attname = 'email' AND ix.indisunique`)).rows[0].n === 0,
  }));
  check('E3', 'the former start-up "phantom profile-photo" DELETE no longer runs (document row preserved)', e3facts.docKept === 1);
  check('E3', 'an existing system setting is never overwritten by a seed', e3facts.settingKept === '["Custom A","Custom B"]', { got: e3facts.settingKept });
  check('E3', 'finance types are NOT seeded into a non-empty table', e3facts.financeTypes.length === 1 && e3facts.financeTypes[0] === 'Synthetic Existing Type', { got: e3facts.financeTypes });
  check('E3', 'legacy single deduction backfilled exactly once', e3facts.deduction.length === 1 && e3facts.deduction[0] === '12.50', { got: e3facts.deduction });
  // On this shape vehicles.type is already text (db push of the original
  // schema), so the former start-up relabel (guarded by udt_name =
  // 'VehicleType') did nothing — and the migration must not either.
  check('E3', 'vehicle type value unchanged where the former start-up code would not have converted it', e3facts.vehicleType === 'TRUCK', { got: e3facts.vehicleType });
  check('E3', 'NULL-tenant historical lock row preserved', e3facts.lockKept === 1);
  check('E3', 'applicants.email carries no unique index', e3facts.dupEmailsAllowed);
  const E3 = await catalogOf(cluster, 'p7_val_e3');
  const d13 = unexplained(diffCatalogs(E1, E3), ALLOWED);
  check('E3', 'catalog equals the fresh install (E1)', d13.length === 0, { diffs: d13.slice(0, 10), count: d13.length });

  // E4 intermediate states
  for (const k of [1, 2, 8]) {
    const db = `p7_val_e4_${k}`;
    fromTpl(db, 'p7_val_tpl_b0');
    const { execute } = await import('../saas/migrate/guarded-executor.mjs');
    const part = await execute({ url: cluster.url(db), localOnly: true, mode: 'apply', migrations: RELEASE_MIGRATIONS.slice(0, k), env: { NODE_ENV: 'test' } });
    const rest = await tool(cluster, db, 'upgrade');
    check('E4', `baseline + first ${k} release migration(s), then upgrade`, part.outcome === 'OK' && rest.outcome === 'OK' && rest.pending.length === RELEASE_MIGRATIONS.length - k, { part: part.refusal, rest: rest.refusal });
    const d = unexplained(diffCatalogs(E1, await catalogOf(cluster, db)), ALLOWED);
    check('E4', `k=${k}: catalog equals the fresh install`, d.length === 0, { diffs: d.slice(0, 10), count: d.length });
  }

  // E5 Phase 6 schema
  fromTpl('p7_val_e5', 'p7_val_tpl_p6');
  const e5 = await tool(cluster, 'p7_val_e5', 'upgrade', { evidencePath: join(WORK, 'e5-upgrade.json') });
  // Pending on the Phase 6 schema: the consolidation, and every release
  // migration written after Phase 6 (Phase 7A-RBAC: the role-permission history).
  const E5_PENDING = ['saas_p7a_1_startup_schema_consolidation', 'saas_p7a_rbac_1_role_permission_history'];
  check('E5', `upgrade of the Phase 6 schema (only ${E5_PENDING.join(' and ')} pending)`, e5.outcome === 'OK' && JSON.stringify(e5.pending) === JSON.stringify(E5_PENDING), { refusal: e5.refusal, pending: e5.pending });
  const d15 = unexplained(diffCatalogs(E1, await catalogOf(cluster, 'p7_val_e5')), ALLOWED);
  check('E5', 'catalog equals the fresh install (E1)', d15.length === 0, { diffs: d15.slice(0, 12), count: d15.length });

  // E6 conflicting definition
  fromTpl('p7_val_e6', 'p7_val_tpl_b0');
  await withDb(cluster, 'p7_val_e6', (c) => c.query(`CREATE INDEX "documents_notificationsMutedAt_idx" ON documents ("createdAt")`));
  const cat6 = catalogHash(await catalogOf(cluster, 'p7_val_e6'));
  const e6 = await tool(cluster, 'p7_val_e6', 'upgrade');
  const h6 = await historyOf(cluster, 'p7_val_e6');
  check('E6', 'conflicting definition refused', e6.outcome === 'REFUSED' && e6.refusal?.code === 'APPLY_REFUSED' && e6.refusal?.detail?.code === 'PREFLIGHT_BLOCKED', { refusal: e6.refusal?.code, inner: e6.refusal?.detail?.code });
  check('E6', 'migrations before the conflicting one applied, the conflicting one and later ones not recorded', h6.some((r) => r.migration_name === 'saas_tw005_document_procurement') && !h6.some((r) => r.migration_name === 'saas_tw023_document_notification_mute'));
  check('E6', 'the conflicting object was not changed', await withDb(cluster, 'p7_val_e6', async (c) => (await c.query(`SELECT indexdef FROM pg_indexes WHERE indexname = 'documents_notificationsMutedAt_idx'`)).rows[0].indexdef.includes('"createdAt"')), { catalogBefore: cat6 });

  // E7 failure inside the transaction, then recovery
  fromTpl('p7_val_e7', 'p7_val_tpl_b0');
  const e7 = await tool(cluster, 'p7_val_e7', 'upgrade', { testHooks: { beforeVerify: async (_c, name) => { if (name === 'saas_tw021_notification_delivery_controls') throw new Error('injected failure after the body, before verify'); } } });
  const h7 = await historyOf(cluster, 'p7_val_e7');
  const tw021cols = await withDb(cluster, 'p7_val_e7', async (c) => (await c.query(`SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'notification_email_outbox' AND column_name = 'deferredUntil'`)).rows[0].n);
  check('E7', 'injected failure refuses the run', e7.outcome === 'REFUSED' && e7.refusal?.detail?.code === 'APPLY_FAILED', { refusal: e7.refusal });
  check('E7', 'the failed migration left nothing behind and is not recorded', !h7.some((r) => r.migration_name === 'saas_tw021_notification_delivery_controls') && tw021cols === 0, { tw021cols });
  check('E7', 'migrations before it are recorded accurately', h7.some((r) => r.migration_name === 'saas_tw022_expiry_reminder_intervals' && r.f));
  const e7b = await tool(cluster, 'p7_val_e7', 'upgrade');
  check('E7', 're-run after the failure completes', e7b.outcome === 'OK', { refusal: e7b.refusal });
  const d17 = unexplained(diffCatalogs(E1, await catalogOf(cluster, 'p7_val_e7')), ALLOWED);
  check('E7', 'recovered catalog equals the fresh install', d17.length === 0, { count: d17.length });

  // E8 repeated execution
  const h8a = JSON.stringify(await historyOf(cluster, 'p7_val_e1'));
  const e8 = await tool(cluster, 'p7_val_e1', 'upgrade');
  check('E8', 'repeated upgrade is a no-op', e8.outcome === 'OK' && e8.pending.length === 0, { refusal: e8.refusal });
  check('E8', 'catalog and history unchanged by the repeat', catalogHash(await catalogOf(cluster, 'p7_val_e1')) === catalogHash(E1) && JSON.stringify(await historyOf(cluster, 'p7_val_e1')) === h8a);

  // E9 concurrency
  fromTpl('p7_val_e9', 'p7_val_tpl_b0');
  const [ra, rb] = await Promise.all([tool(cluster, 'p7_val_e9', 'upgrade'), tool(cluster, 'p7_val_e9', 'upgrade')]);
  const outcomes = [ra, rb].map((r) => r.outcome === 'OK' ? 'OK' : r.refusal?.code);
  check('E9', 'two concurrent upgrades: one runs, the other is refused (RELEASE_LOCKED)', outcomes.includes('OK') && outcomes.includes('RELEASE_LOCKED'), { outcomes });
  const h9 = await historyOf(cluster, 'p7_val_e9');
  check('E9', 'no migration recorded twice', new Set(h9.map((r) => r.migration_name)).size === h9.length);
  fromTpl('p7_val_e9b', 'p7_val_tpl_b0');
  const e9b = await tool(cluster, 'p7_val_e9b', 'upgrade', { testHooks: { afterPreflight: async (name) => {
    if (name === 'saas_tw023_document_notification_mute') await withDb(cluster, 'p7_val_e9b', (c) => c.query(`CREATE INDEX "documents_notificationsMutedAt_idx" ON documents ("createdAt")`));
  } } });
  check('E9', 'a change between preflight and execution is detected inside the locked transaction (PREFLIGHT_CHANGED)', e9b.refusal?.detail?.code === 'PREFLIGHT_CHANGED', { refusal: e9b.refusal });

  // R refusals
  cluster.psql('postgres', 'CREATE DATABASE p7_val_r');
  const R = [
    ['no --local-only', await run({ command: 'install', url: cluster.url('p7_val_r'), localOnly: false, releaseSha: HEAD, env: {} }), 'LOCAL_ONLY_FLAG_MISSING'],
    ['NODE_ENV=production', await run({ command: 'install', url: cluster.url('p7_val_r'), localOnly: true, releaseSha: HEAD, env: { NODE_ENV: 'production' } }), 'PRODUCTION_ENVIRONMENT'],
    ['non-loopback host', await run({ command: 'install', url: 'postgresql://u:p@db.example.invalid:5432/p7_val_r', localOnly: true, releaseSha: HEAD, env: {} }), 'NON_LOOPBACK_HOST'],
    ['production-like database name', await run({ command: 'install', url: cluster.url('tempworks_production'), localOnly: true, releaseSha: HEAD, allowDb: 'tempworks_production', env: {} }), 'DATABASE_NAME_NOT_LOCAL'],
    ['wrong release SHA', await run({ command: 'install', url: cluster.url('p7_val_r'), localOnly: true, releaseSha: '0'.repeat(40), env: {} }), 'RELEASE_SHA_MISMATCH'],
    ['missing release SHA', await run({ command: 'install', url: cluster.url('p7_val_r'), localOnly: true, env: {} }), 'RELEASE_SHA_REQUIRED'],
    ['install on a non-empty database', await tool(cluster, 'p7_val_e1', 'install'), 'INSTALL_TARGET_NOT_EMPTY'],
  ];
  fromTpl('p7_val_r2', 'p7_val_tpl_b0');
  await withDb(cluster, 'p7_val_r2', (c) => c.query(`DELETE FROM "_prisma_migrations" WHERE migration_name = 'saas_phase33_per_tenant_uniques'`));
  R.push(['upgrade with unknown base history', await tool(cluster, 'p7_val_r2', 'upgrade'), 'UNKNOWN_BASE_HISTORY']);
  fromTpl('p7_val_r3', 'p7_val_tpl_b0');
  await withDb(cluster, 'p7_val_r3', (c) => c.query(`UPDATE "_prisma_migrations" SET checksum = repeat('0', 64) WHERE migration_name = 'saas_phase0_foundations'`));
  R.push(['upgrade with a rewritten applied migration', await tool(cluster, 'p7_val_r3', 'upgrade'), 'HISTORY_REFUSED']);
  for (const [what, ev, code] of R) check('R', `refused: ${what}`, ev.outcome === 'REFUSED' && ev.refusal?.code === code, { got: ev.refusal?.code });
  const rEmpty = await withDb(cluster, 'p7_val_r', async (c) => (await c.query(`SELECT count(*)::int AS n FROM pg_class WHERE relnamespace = 'public'::regnamespace`)).rows[0].n);
  check('R', 'refused runs changed nothing (target still empty)', rEmpty === 0);
  results.e1CatalogSha256 = catalogHash(E1);
  return results;
}

async function main() {
  rmSync(WORK, { recursive: true, force: true }); mkdirSync(WORK, { recursive: true });
  const cluster = await startThrowawayCluster('migpaths');
  let results = {};
  try {
    if (process.argv.includes('--capture')) { await captureMode(cluster); return; }
    results = await validate(cluster);
  } catch (e) {
    check('INTERNAL', 'validation completed', false, { error: cluster.redact(String(e?.stack ?? e)).slice(0, 1500) });
  } finally { cluster.stop(); }
  if (process.argv.includes('--capture')) return;
  const summary = { tool: 'validate-migration-paths', releaseSha: HEAD, at: new Date().toISOString(), postgres: spawnSync('bash', ['-c', 'ls /usr/lib/postgresql'], { encoding: 'utf8' }).stdout.trim(), passed: checks.filter((c) => c.ok).length, failed: checks.filter((c) => !c.ok).length, checks, results };
  const out = arg('out');
  if (out) writeFileSync(out, JSON.stringify(summary, null, 2).split(BACKEND).join('<repo>/backend'));
  console.log(`\n${summary.passed} passed, ${summary.failed} failed`);
  rmSync(WORK, { recursive: true, force: true });
  process.exitCode = summary.failed ? 1 : 0;
}
main();
