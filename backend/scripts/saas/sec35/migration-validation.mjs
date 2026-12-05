#!/usr/bin/env node
// SEC-35 — migration validation on DISPOSABLE local databases (doc 47 §5).
//
//   node scripts/saas/sec35/migration-validation.mjs --admin=<postgres url of a
//        disposable LOOPBACK cluster> [--from-rev=fe23b08] [--out=report.json]
//
// Creates throw-away databases named sec35_val_* on that cluster (refuses any
// non-loopback host and any database name without that prefix), builds the
// previous schema in them from `git show <rev>:backend/prisma/schema.prisma`
// (via `prisma migrate diff --from-empty`), reproduces the historical index
// shapes (phase 2.49 migration and the old boot DDL), inserts SYNTHETIC rows
// only, and checks:
//
//   U1  upgrade, "migrations" shape   (phase249 constraint + global partial + boot UNIQUE(year, month))
//   U2  upgrade, "db push" shape      (index form of the tenant unique + global partial + boot UNIQUE(year, month))
//   U3  upgrade, cross-tenant months  (boot UNIQUE(year, month) never created; same month in two tenants)
//   D1  duplicates → preflight blockers, migration refused, catalog and rows unchanged
//   W1  an index with the expected name but another definition → refused, rolled back
//   I1  idempotent re-run on a migrated database
//   R1  recovery script: drops only the new indexes, never restores a cross-tenant unique; re-apply works
//   C1  concurrency after migration (parallel connections)
//   K1  clean chain: `prisma migrate deploy` on an empty database (result recorded as found)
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
import { runPreflight } from './attendance-lock-preflight.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const BACKEND = join(here, '..', '..', '..');
const require = createRequire(join(BACKEND, 'package.json'));
const { Client } = require('pg');

const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const ADMIN = arg('admin');
const FROM_REV = arg('from-rev') ?? 'fe23b08';
if (!ADMIN) { console.error('usage: migration-validation.mjs --admin=<postgres url of a disposable loopback cluster> [--from-rev=<git rev>] [--out=file.json]'); process.exit(2); }
const adminUrl = new URL(ADMIN);
if (!['127.0.0.1', 'localhost', '[::1]', '::1'].includes(adminUrl.hostname)) { console.error('refusing: --admin must point to a loopback host'); process.exit(2); }

const MIGRATION = readFileSync(join(BACKEND, 'prisma', 'migrations', 'saas_sec35_attendance_lock_isolation', 'migration.sql'), 'utf8');
const DOWN = readFileSync(join(BACKEND, 'prisma', 'migrations', 'saas_sec35_attendance_lock_isolation', 'migration.down.sql'), 'utf8');
const PHASE249 = readFileSync(join(BACKEND, 'prisma', 'migrations', 'saas_phase249_attendance_locked_period_tenant', 'migration.sql'), 'utf8');
const BOOT_DDL = 'CREATE UNIQUE INDEX IF NOT EXISTS "attendance_locked_periods_year_month_key" ON "attendance_locked_periods"("year", "month")';

const NEW_UNIQUES = ['attendance_locked_periods_employee_month_uq', 'attendance_locked_periods_tenant_month_uq', 'attendance_locked_periods_legacy_global_month_uq'];
const OLD_UNIQUES = ['attendance_locked_periods_tenant_year_month_key', 'attendance_locked_periods_global_year_month_uq', 'attendance_locked_periods_year_month_key'];

const urlFor = (db) => { const u = new URL(ADMIN); u.pathname = `/${db}`; return u.toString(); };
const assertName = (db) => { if (!/^sec35_val_[a-z0-9_]+$/.test(db)) throw new Error(`refusing database name ${db}`); };

async function withClient(url, fn) {
  const c = new Client({ connectionString: url });
  await c.connect();
  try { return await fn(c); } finally { await c.end(); }
}
const created = new Set();
async function createDb(db, template = null) {
  assertName(db); if (template) assertName(template);
  await withClient(ADMIN, async (c) => {
    await c.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
    await c.query(`CREATE DATABASE ${db}${template ? ` TEMPLATE ${template}` : ''}`);
  });
  created.add(db);
  return urlFor(db);
}
async function dropDb(db) {
  assertName(db);
  await withClient(ADMIN, (c) => c.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`));
  created.delete(db);
}

/** Previous schema as SQL (Prisma's own rendering of the old datamodel). */
function oldSchemaSql() {
  const tmp = mkdtempSync(join(tmpdir(), 'sec35-'));
  try {
    const show = spawnSync('git', ['show', `${FROM_REV}:backend/prisma/schema.prisma`], { cwd: BACKEND, encoding: 'utf8' });
    if (show.status !== 0) throw new Error(`git show ${FROM_REV} failed`);
    writeFileSync(join(tmp, 'schema.prisma'), show.stdout);
    const diff = spawnSync(process.execPath, [require.resolve('prisma/build/index.js'), 'migrate', 'diff', '--from-empty', `--to-schema=${join(tmp, 'schema.prisma')}`, '--script'],
      { cwd: BACKEND, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: urlFor('sec35_val_unused') } });
    if (diff.status !== 0) throw new Error(`prisma migrate diff failed: ${diff.stderr.slice(-400)}`);
    return diff.stdout;
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}

// ── Catalog and row snapshots ───────────────────────────────────────────────
const catalog = (c) => c.query(`
  SELECT i.indexname, regexp_replace(i.indexdef, '\\s+', ' ', 'g') AS indexdef, x.indisunique AS "unique"
    FROM pg_indexes i JOIN pg_class ic ON ic.relname = i.indexname JOIN pg_index x ON x.indexrelid = ic.oid
   WHERE i.tablename = 'attendance_locked_periods' AND i.schemaname = current_schema() ORDER BY 1`).then((r) => r.rows);
const constraints = (c) => c.query(`SELECT conname, contype::text, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = '"attendance_locked_periods"'::regclass ORDER BY 1`).then((r) => r.rows);
const rowsHash = (c) => c.query(`SELECT id, year, month, "tenantId", "employeeId", "lockedById", "lockedAt", reason FROM attendance_locked_periods ORDER BY id`)
  .then((r) => ({ count: r.rowCount, sha256: createHash('sha256').update(JSON.stringify(r.rows)).digest('hex') }));
const snapshot = async (c) => ({ indexes: await catalog(c), constraints: await constraints(c), rows: await rowsHash(c) });
const uniqueNames = (snap) => snap.indexes.filter((i) => i.unique && !i.indexname.endsWith('_pkey')).map((i) => i.indexname).sort();

async function applyMigration(c, sql = MIGRATION) {
  try { await c.query(sql); return { ok: true }; } catch (e) {
    try { await c.query('ROLLBACK'); } catch { /* not in a transaction */ }
    return { ok: false, code: e.code, message: String(e.message).slice(0, 300) };
  }
}

// ── Synthetic data ──────────────────────────────────────────────────────────
const T = { A: 'sec35-tenant-a', B: 'sec35-tenant-b' };
const AG = { A1: 'sec35-agency-a1', A2: 'sec35-agency-a2', B1: 'sec35-agency-b1', X: 'sec35-agency-unassigned' };
const E = (k) => `sec35-emp-${k}`;
async function seedOwners(c) {
  for (const [k, id] of Object.entries(T)) {
    await c.query(`INSERT INTO tenants (id, slug, name, "updatedAt") VALUES ($1, $2, $3, now())`, [id, `sec35-${k.toLowerCase()}`, `Synthetic tenant ${k}`]);
  }
  const ag = [[AG.A1, T.A], [AG.A2, T.A], [AG.B1, T.B], [AG.X, null]];
  for (const [id, t] of ag) {
    await c.query(`INSERT INTO agencies (id, name, country, "contactPerson", email, phone, "updatedAt", "tenantId") VALUES ($1, $1, 'XX', 'Synthetic', $2, '000', now(), $3)`, [id, `${id}@example.invalid`, t]);
  }
  // employees: A1..A6 (tenant A), B1..B4 (tenant B), C1 (own stamp A, agency B: conflict), U1 (no owner), D1 (deleted, tenant A)
  const emp = [];
  for (let i = 1; i <= 6; i++) emp.push([E(`a${i}`), AG.A1, T.A, null]);
  for (let i = 1; i <= 4; i++) emp.push([E(`b${i}`), AG.B1, T.B, null]);
  emp.push([E('c1'), AG.B1, T.A, null], [E('u1'), AG.X, null, null], [E('d1'), AG.A2, T.A, new Date('2030-01-01')]);
  for (const [id, agency, tenant, deleted] of emp) {
    await c.query(`INSERT INTO employees (id, "firstName", "lastName", email, phone, nationality, "dateOfBirth", "addressLine1", city, country, "postalCode", "updatedAt", "agencyId", "tenantId", "deletedAt")
                   VALUES ($1, 'Synthetic', $1, $2, '000', 'XX', '1990-01-01', 'Street 1', 'City', 'XX', '00000', now(), $3, $4, $5)`, [id, `${id}@example.invalid`, agency, tenant, deleted]);
  }
}
let seq = 0;
const lockRow = (c, { year, month, tenantId = null, employeeId = null }) =>
  c.query(`INSERT INTO attendance_locked_periods (id, year, month, "tenantId", "employeeId", "lockedAt", reason) VALUES ($1, $2, $3, $4, $5, now(), 'synthetic')`,
    [`sec35-lock-${++seq}`, year, month, tenantId, employeeId]);

/** Legacy rows, one per month (compatible with the old UNIQUE(year, month)). */
async function seedLegacyOnePerMonth(c) {
  await lockRow(c, { year: 2020, month: 1, tenantId: T.A, employeeId: E('a1') }); // CONSISTENT
  await lockRow(c, { year: 2020, month: 2, tenantId: null, employeeId: E('a2') }); // LEGACY_NULL_STAMP
  await lockRow(c, { year: 2020, month: 3, tenantId: T.B, employeeId: E('a3') }); // CONFLICTING_STAMP
  await lockRow(c, { year: 2020, month: 4, tenantId: T.A, employeeId: E('c1') }); // EMPLOYEE_OWNER_CONFLICT
  await lockRow(c, { year: 2020, month: 5, tenantId: null, employeeId: E('u1') }); // EMPLOYEE_OWNER_UNKNOWN
  await lockRow(c, { year: 2020, month: 6, tenantId: T.A, employeeId: 'sec35-emp-missing' }); // MISSING_EMPLOYEE
  await lockRow(c, { year: 2020, month: 7, tenantId: T.A, employeeId: E('d1') }); // deleted employee
  await lockRow(c, { year: 2020, month: 8, tenantId: T.A }); // tenant-wide
  await lockRow(c, { year: 2020, month: 9 }); // legacy global
  await lockRow(c, { year: 2020, month: 10, tenantId: 'sec35-tenant-unknown' }); // tenant-wide, unknown tenant
}

// ── Base shapes ─────────────────────────────────────────────────────────────
async function buildBase(oldSql) {
  const url = await createDb('sec35_val_base_old');
  await withClient(url, async (c) => { await c.query(oldSql); await seedOwners(c); });
  return 'sec35_val_base_old';
}
async function shapeMigrations(c) {
  // As `migrate deploy` would leave it: phase249 adds a CONSTRAINT (the
  // index form created by db push is removed first so phase249 can run), then
  // the old boot DDL recreates UNIQUE(year, month).
  await c.query('DROP INDEX IF EXISTS "attendance_locked_periods_tenant_year_month_key"');
  await c.query(PHASE249);
  await c.query(BOOT_DDL);
}
async function shapeDbPush(c) {
  // As the fixture / a `db push` database: the tenant unique stays an INDEX;
  // phase249's global partial unique and the boot DDL are added.
  await c.query('CREATE UNIQUE INDEX IF NOT EXISTS "attendance_locked_periods_global_year_month_uq" ON "attendance_locked_periods" ("year", "month") WHERE "tenantId" IS NULL');
  await c.query(BOOT_DDL);
}

// ── Scenarios ───────────────────────────────────────────────────────────────
const results = [];
const check = (scenario, name, ok, detail = {}) => { results.push({ scenario, name, ok: !!ok, detail }); };

async function postMigrationBehaviour(scenario, c) {
  const y = 2031;
  // multiple employees of one tenant in one month
  let ok = true;
  for (const k of ['a4', 'a5', 'a6']) { try { await lockRow(c, { year: y, month: 1, tenantId: T.A, employeeId: E(k) }); } catch { ok = false; } }
  check(scenario, 'multiple employee locks per tenant and month', ok);
  // tenant-wide + employee locks in the same tenant-month
  let tw = true; try { await lockRow(c, { year: y, month: 1, tenantId: T.A }); } catch { tw = false; }
  check(scenario, 'tenant-wide lock coexists with employee locks in the same month', tw);
  // two tenants, same month, both kinds
  let two = true;
  try { await lockRow(c, { year: y, month: 1, tenantId: T.B }); await lockRow(c, { year: y, month: 1, tenantId: T.B, employeeId: E('b1') }); } catch { two = false; }
  check(scenario, 'another tenant locks the same month independently', two);
  // duplicates refused
  const refused = async (row) => { try { await lockRow(c, row); return false; } catch (e) { return e.code === '23505'; } };
  check(scenario, 'duplicate employee-month refused (same stamp)', await refused({ year: y, month: 1, tenantId: T.A, employeeId: E('a4') }));
  check(scenario, 'duplicate employee-month refused (NULL stamp vs own stamp)', await refused({ year: y, month: 1, tenantId: null, employeeId: E('a4') }));
  check(scenario, 'duplicate employee-month refused (foreign stamp)', await refused({ year: y, month: 1, tenantId: T.B, employeeId: E('a4') }));
  check(scenario, 'duplicate tenant-wide lock refused', await refused({ year: y, month: 1, tenantId: T.A }));
  await lockRow(c, { year: y, month: 2 });
  check(scenario, 'duplicate legacy global month refused', await refused({ year: y, month: 2 }));
}

async function upgradeScenario(scenario, base, shape, seed) {
  const db = `sec35_val_${scenario.toLowerCase()}`;
  const url = await createDb(db, base);
  await withClient(url, async (c) => {
    await shape(c);
    await seed(c);
    const before = await snapshot(c);
    check(scenario, 'pre-migration shape has the old cross-tenant uniques', OLD_UNIQUES.filter((n) => uniqueNames(before).includes(n)).length >= 2, { uniques: uniqueNames(before) });
    const pre = await runPreflight(c);
    check(scenario, 'preflight: no blockers, migration would succeed', pre.migrationWouldSucceed, { blockers: pre.blockers, attention: pre.attention, attribution: pre.sections.S7_attribution });
    const m = await applyMigration(c);
    check(scenario, 'migration applied', m.ok, m);
    const after = await snapshot(c);
    check(scenario, 'uniques after migration are exactly the three SEC-35 partial indexes', JSON.stringify(uniqueNames(after)) === JSON.stringify([...NEW_UNIQUES].sort()), { uniques: uniqueNames(after) });
    check(scenario, 'no old unique constraint survives', !after.constraints.some((k) => k.contype === 'u'), { constraints: after.constraints.map((k) => `${k.conname}:${k.contype}`) });
    check(scenario, 'rows unchanged (count and content hash)', before.rows.sha256 === after.rows.sha256 && before.rows.count === after.rows.count, { before: before.rows, after: after.rows });
    const post = await runPreflight(c);
    check(scenario, 'attribution classes unchanged by the migration (no re-stamping)', JSON.stringify(pre.sections.S7_attribution) === JSON.stringify(post.sections.S7_attribution));
    await postMigrationBehaviour(scenario, c);
  });
  await dropDb(db);
}

async function main() {
  const report = { generatedAt: new Date().toISOString(), fromRev: FROM_REV, scenarios: {} };
  const oldSql = oldSchemaSql();
  const base = await buildBase(oldSql);
  try {
    await upgradeScenario('U1', base, shapeMigrations, seedLegacyOnePerMonth);
    await upgradeScenario('U2', base, shapeDbPush, seedLegacyOnePerMonth);
    await upgradeScenario('U3', base, async (c) => { await c.query('DROP INDEX IF EXISTS "attendance_locked_periods_tenant_year_month_key"'); await c.query(PHASE249); }, async (c) => {
      await seedLegacyOnePerMonth(c);
      // Same month in two tenants (possible once the boot UNIQUE(year, month) could not be created).
      await lockRow(c, { year: 2021, month: 1, tenantId: T.A, employeeId: E('a1') });
      await lockRow(c, { year: 2021, month: 1, tenantId: T.B, employeeId: E('b1') });
      // (an employee lock and a tenant-wide lock of the same tenant-month could
      // not coexist under the old UNIQUE(tenantId, year, month): the SEC-35 defect)
      await lockRow(c, { year: 2021, month: 2, tenantId: T.A });
      await lockRow(c, { year: 2021, month: 2, tenantId: T.B });
    });

    // D1 — duplicates (uniqueness lost by drift) → refused before any change
    {
      const url = await createDb('sec35_val_d1', base);
      await withClient(url, async (c) => {
        await shapeDbPush(c);
        // drift: the uniques are missing, so duplicates could be written
        for (const n of OLD_UNIQUES) await c.query(`DROP INDEX IF EXISTS "${n}"`);
        await lockRow(c, { year: 2022, month: 1, tenantId: T.A, employeeId: E('a1') });
        await lockRow(c, { year: 2022, month: 1, tenantId: null, employeeId: E('a1') });
        await lockRow(c, { year: 2022, month: 2, tenantId: T.A });
        await lockRow(c, { year: 2022, month: 2, tenantId: T.A });
        await lockRow(c, { year: 2022, month: 3 });
        await lockRow(c, { year: 2022, month: 3 });
        await c.query('CREATE UNIQUE INDEX "attendance_locked_periods_marker_uq" ON attendance_locked_periods (id, year)'); // marker: must survive the refused migration
        const before = await snapshot(c);
        const pre = await runPreflight(c);
        check('D1', 'preflight reports the three duplicate groups as blockers', !pre.migrationWouldSucceed && pre.blockers.duplicateEmployeeMonth === 1 && pre.blockers.duplicateTenantMonth === 1 && pre.blockers.duplicateLegacyGlobalMonth === 1, { blockers: pre.blockers, groups: { S2: pre.sections.S2_duplicate_employee_month?.length, S3: pre.sections.S3_duplicate_tenant_month?.length, S4: pre.sections.S4_duplicate_legacy_global_month?.length } });
        const m = await applyMigration(c);
        check('D1', 'migration refused with unique_violation before any change', !m.ok && m.code === '23505' && /refused before any change/.test(m.message), { code: m.code });
        const after = await snapshot(c);
        check('D1', 'catalog unchanged after the refused migration', JSON.stringify(before.indexes) === JSON.stringify(after.indexes) && JSON.stringify(before.constraints) === JSON.stringify(after.constraints));
        check('D1', 'rows unchanged after the refused migration', before.rows.sha256 === after.rows.sha256);
        const ro = await c.query(`SELECT count(*)::int n FROM attendance_locked_periods`);
        check('D1', 'preflight itself wrote nothing', ro.rows[0].n === before.rows.count);
      });
      await dropDb('sec35_val_d1');
    }

    // W1 — an index with an expected name but a different definition
    {
      const url = await createDb('sec35_val_w1', base);
      await withClient(url, async (c) => {
        await shapeMigrations(c);
        await c.query('CREATE UNIQUE INDEX "attendance_locked_periods_employee_month_uq" ON attendance_locked_periods ("employeeId", year, month)');
        const before = await snapshot(c);
        const m = await applyMigration(c);
        check('W1', 'migration refused when an index name exists with another definition', !m.ok && /unexpected definition/.test(m.message), { code: m.code });
        const after = await snapshot(c);
        check('W1', 'rolled back: the old uniques are still in place, nothing half-applied', JSON.stringify(before.indexes) === JSON.stringify(after.indexes));
      });
      await dropDb('sec35_val_w1');
    }

    // I1 + R1 — idempotency and recovery
    {
      const url = await createDb('sec35_val_i1', base);
      await withClient(url, async (c) => {
        await shapeMigrations(c);
        await seedLegacyOnePerMonth(c);
        const m1 = await applyMigration(c);
        const s1 = await snapshot(c);
        const m2 = await applyMigration(c);
        const s2 = await snapshot(c);
        check('I1', 'second run succeeds and changes nothing', m1.ok && m2.ok && JSON.stringify(s1) === JSON.stringify(s2));
        const d = await applyMigration(c, DOWN);
        const s3 = await snapshot(c);
        check('R1', 'recovery script runs', d.ok, d);
        check('R1', 'recovery drops only the three SEC-35 uniques', uniqueNames(s3).length === 0 && s3.indexes.length === s2.indexes.length - 3, { indexes: s3.indexes.map((i) => i.indexname) });
        check('R1', 'recovery never restores a cross-tenant unique', !OLD_UNIQUES.some((n) => s3.indexes.some((i) => i.indexname === n)) && !s3.constraints.some((k) => k.contype === 'u'));
        check('R1', 'recovery leaves rows unchanged', s3.rows.sha256 === s2.rows.sha256);
        const m3 = await applyMigration(c);
        const s4 = await snapshot(c);
        check('R1', 'migration re-applies after recovery', m3.ok && JSON.stringify(s4.indexes) === JSON.stringify(s2.indexes));
      });
      await dropDb('sec35_val_i1');
    }

    // C1 — concurrency after migration (separate connections)
    {
      const db = 'sec35_val_c1';
      const url = await createDb(db, base);
      await withClient(url, async (c) => { await shapeMigrations(c); await applyMigration(c); });
      const clients = await Promise.all(Array.from({ length: 8 }, async () => { const c = new Client({ connectionString: url }); await c.connect(); return c; }));
      try {
        const same = await Promise.allSettled(clients.map((c) => lockRow(c, { year: 2033, month: 1, tenantId: T.A, employeeId: E('a1') })));
        const won = same.filter((r) => r.status === 'fulfilled').length;
        const dup = same.filter((r) => r.status === 'rejected' && r.reason?.code === '23505').length;
        check('C1', '8 concurrent inserts of one employee-month: exactly one wins, 7 unique violations', won === 1 && dup === 7, { won, dup });
        const distinct = await Promise.allSettled(clients.slice(0, 6).map((c, i) => lockRow(c, { year: 2033, month: 2, tenantId: T.A, employeeId: E(`a${i + 1}`) })));
        check('C1', '6 concurrent locks of different employees of one tenant-month all succeed', distinct.every((r) => r.status === 'fulfilled'));
        const tw = await Promise.allSettled([lockRow(clients[0], { year: 2033, month: 3, tenantId: T.A }), lockRow(clients[1], { year: 2033, month: 3, tenantId: T.B }), lockRow(clients[2], { year: 2033, month: 3, tenantId: T.A })]);
        check('C1', 'concurrent tenant-wide locks: one per tenant', tw.filter((r) => r.status === 'fulfilled').length === 2 && tw.filter((r) => r.status === 'rejected' && r.reason?.code === '23505').length === 1);
      } finally { await Promise.all(clients.map((c) => c.end())); }
      await dropDb(db);
    }

    // K1 — clean chain on an empty database
    {
      const db = 'sec35_val_k1';
      const url = await createDb(db);
      const r = spawnSync(process.execPath, [require.resolve('prisma/build/index.js'), 'migrate', 'deploy'], { cwd: BACKEND, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: url } });
      const out = `${r.stdout}\n${r.stderr}`;
      const failed = (out.match(/Migration name: (\S+)/) || out.match(/migration `?([a-z0-9_]+)`? failed/i) || [])[1] ?? null;
      const applied = await withClient(url, (c) => c.query(`SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY migration_name`).then((x) => x.rows.map((y) => y.migration_name)).catch(() => []));
      report.cleanChain = { exit: r.status, firstFailedMigration: failed, applied, tail: out.split('\n').filter((l) => /error|failed|P30\d\d|relation|does not exist/i.test(l)).slice(0, 6) };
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
  console.log(`[sec35-migration-validation] ${report.passed}/${report.total} PASS`);
  process.exit(report.passed === report.total ? 0 : 1);
}

main().catch(async (e) => {
  console.error(e);
  for (const db of [...created]) await dropDb(db).catch(() => {});
  process.exit(2);
});
