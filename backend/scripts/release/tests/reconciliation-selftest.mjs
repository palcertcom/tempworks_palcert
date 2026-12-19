#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// reconciliation-selftest.mjs — doc 99 §7. Synthetic validation of the
// production schema reconciliation, runnable on Windows or Linux with Node.js
// and a LOCAL PostgreSQL server (no production file, credential or data).
//
//   node scripts/release/tests/reconciliation-selftest.mjs --server=<loopback admin url, e.g. postgresql://postgres@127.0.0.1:5432/postgres> --local-only
//        [--source=drift | --source=template:<tw_local_* database>] [--keep] [--evidence=<file.json>]
//        [--pg-bin=<PostgreSQL bin directory with pg_dump/pg_restore/psql >= the server major>]
//
// --source=drift (default): the committed original-import baseline is built
//   in tw_local_r1st_tpl and the EXACT inverse of the reviewed spec is
//   applied to it, reproducing the observed production catalog differences
//   (proved: the tool must recognise the result as the spec's BEFORE state).
// --source=template:<db>: a copy of an existing local database (e.g. the
//   schema-only production restore) is used instead.
// Then synthetic rows are seeded (microsecond timestamps, a 23:59:59.9996
// boundary value, ±infinity, uuid ids, every enum label, memberships,
// permissions, financial amounts) and the scenarios below run on copies.
// Doc 100: X-1 … X-15 (orphan-exception-selftest.mjs) — the six approved
// historical orphan sets, NOT VALID exceptions with records, pending
// validation, tampering, a restricted application role, backup/restore in the
// TempWorks formats and guarded validation.
// Creates and drops ONLY databases named tw_local_r1st_* (and the temporary
// login role tw_local_r1st_app).
// ─────────────────────────────────────────────────────────────────────────────
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { readCatalog } from '../lib/catalog.mjs';
import { parseColumn, parseForeignKey, qi, ql, safeError, unquote } from '../lib/reconciliation.mjs';
import { BACKEND, HISTORICAL_MIGRATIONS, migrationChecksum } from '../release-manifest.mjs';
import { run as releaseRun, FIXTURE_BUILD, RELEASE_LOCK } from '../release-migrate.mjs';
import * as R from '../reconcile-production-schema.mjs';
import { runOrphanExceptionTests } from './orphan-exception-selftest.mjs';

const require = createRequire(join(BACKEND, 'package.json'));
const { Client } = require('pg');
const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const SERVER = arg('server');
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
if (!SERVER || !process.argv.includes('--local-only')) { console.error('usage: reconciliation-selftest.mjs --server=<loopback admin url> --local-only [--source=drift|template:<db>] [--keep] [--evidence=<file>]'); process.exit(2); }
if (String(process.env.NODE_ENV ?? '').toLowerCase() === 'production') { console.error('refused: NODE_ENV=production'); process.exit(1); }
const admin = new URL(SERVER);
if (!LOOPBACK.has(admin.hostname)) { console.error('refused: the server must be loopback'); process.exit(1); }
const dbUrl = (db) => { const u = new URL(SERVER); u.pathname = `/${db}`; return u.toString(); };
const PREFIX = 'tw_local_r1st_';
const created = new Set();
const results = []; const evidence = { tool: 'reconciliation-selftest', startedAt: new Date().toISOString(), source: arg('source') ?? 'drift', checks: results, notes: {} };
const check = (id, name, ok, detail = {}) => { results.push({ id, name, ok: !!ok, ...detail }); console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${id} ${name}${ok ? '' : ` ${JSON.stringify(detail).slice(0, 600)}`}`); };
const withDb = async (db, fn) => { const c = new Client({ connectionString: dbUrl(db) }); await c.connect(); try { return await fn(c); } finally { await c.end(); } };
const adminQ = (sql) => withDb(admin.pathname.slice(1) || 'postgres', (c) => c.query(sql));
async function createDb(name, template) {
  if (!name.startsWith(PREFIX)) throw new Error(`refusing to create ${name}`);
  await adminQ(`DROP DATABASE IF EXISTS ${qi(name)}`);
  await adminQ(`CREATE DATABASE ${qi(name)}${template ? ` TEMPLATE ${qi(template)}` : ''}`);
  created.add(name);
}
const ST = { localOnly: true, selftest: R.RECONCILE_SELFTEST, env: { NODE_ENV: 'test' } };
const tryRun = async (fn) => { try { return await fn(); } catch (e) { return { outcome: 'REFUSED', refusal: { code: e.code ?? 'ERROR', detail: e.detail ?? String(e.message) } }; } };
const stateOf = async (db) => { const s = R.loadSpec(); return withDb(db, async (c) => R.recogniseState(await readCatalog(c), s.spec, s.baseline).state); };

// ── fixture: baseline + inverse of the spec ─────────────────────────────────
const HISTORY_DDL = `CREATE TABLE "_prisma_migrations" ("id" VARCHAR(36) PRIMARY KEY NOT NULL, "checksum" VARCHAR(64) NOT NULL, "finished_at" TIMESTAMPTZ, "migration_name" VARCHAR(255) NOT NULL, "logs" TEXT, "rolled_back_at" TIMESTAMPTZ, "started_at" TIMESTAMPTZ NOT NULL DEFAULT now(), "applied_steps_count" INTEGER NOT NULL DEFAULT 0)`;
export async function driftStatements(c, spec) {
  const out = [];
  const enumCols = async (e) => (await c.query(`SELECT c.relname AS t, a.attname AS col, pg_get_expr(d.adbin, d.adrelid) AS def FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
      LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum WHERE a.atttypid = (SELECT oid FROM pg_type WHERE typname = $1 AND typnamespace = 'public'::regnamespace)
      AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped ORDER BY 1, 2`, [e])).rows;
  const ops = spec.operations;
  for (const o of ops.filter((x) => x.kind === 'ADD_INDEX')) out.push(`DROP INDEX ${qi(o.object)}`);
  for (const o of ops.filter((x) => x.kind === 'ADD_FOREIGN_KEY' || x.kind === 'REPLACE_FOREIGN_KEY')) out.push(`ALTER TABLE ${qi(o.table)} DROP CONSTRAINT ${qi(o.object)}`);
  for (const o of ops.filter((x) => x.kind === 'ALTER_COLUMN')) {
    const a = parseColumn(o.after); const b = parseColumn(o.before); const at = `ALTER TABLE ${qi(o.table)} ALTER COLUMN ${qi(o.object)}`;
    if (a.type !== b.type) {
      const using = / with time zone$/.test(b.type) ? `${qi(o.object)} AT TIME ZONE 'UTC'` : /^timestamp/.test(b.type) ? qi(o.object) : b.type === 'uuid' ? `${qi(o.object)}::uuid` : `${qi(o.object)}::text`;
      if (a.def !== null) out.push(`${at} DROP DEFAULT`);
      out.push(`${at} TYPE ${b.type} USING ${using}`);
      if (b.def !== null) out.push(`${at} SET DEFAULT ${b.def}`);
    } else if (a.def !== b.def) out.push(b.def === null ? `${at} DROP DEFAULT` : `${at} SET DEFAULT ${b.def}`);
    if (a.notNull !== b.notNull) out.push(`${at} ${b.notNull ? 'SET' : 'DROP'} NOT NULL`);
  }
  for (const o of ops.filter((x) => x.kind === 'ENUM_REORDER' || x.kind === 'ENUM_ADD_VALUES')) {
    const old = `${o.object}__drift_previous`;
    out.push(`ALTER TYPE ${qi(o.object)} RENAME TO ${qi(old)}`, `CREATE TYPE ${qi(o.object)} AS ENUM (${o.before.map(ql).join(', ')})`);
    for (const k of await enumCols(o.object)) {
      if (k.def) out.push(`ALTER TABLE ${qi(k.t)} ALTER COLUMN ${qi(k.col)} DROP DEFAULT`);
      out.push(`ALTER TABLE ${qi(k.t)} ALTER COLUMN ${qi(k.col)} TYPE ${qi(o.object)} USING ${qi(k.col)}::text::${qi(o.object)}`);
      if (k.def) out.push(`ALTER TABLE ${qi(k.t)} ALTER COLUMN ${qi(k.col)} SET DEFAULT ${k.def}`);
    }
    out.push(`DROP TYPE ${qi(old)}`);
  }
  for (const o of ops.filter((x) => x.kind === 'RENAME_CONSTRAINT')) out.push(`ALTER TABLE ${qi(o.table)} RENAME CONSTRAINT ${qi(o.object)} TO ${qi(o.from)}`);
  for (const o of ops.filter((x) => x.kind === 'RENAME_INDEX')) out.push(`ALTER INDEX ${qi(o.object)} RENAME TO ${qi(o.from)}`);
  for (const o of ops.filter((x) => x.kind === 'REPLACE_FOREIGN_KEY')) out.push(`ALTER TABLE ${qi(o.table)} ADD CONSTRAINT ${qi(o.from)} ${o.before}`);
  for (const r of spec.retained) {
    const p = r.path.split('.');
    if (p[0] === 'enums') out.push(`CREATE TYPE ${qi(p[1])} AS ENUM (${r.observed.map(ql).join(', ')})`);
    else if (p[2] === 'indexes') out.push(r.observed);
    else if (p[2] === 'constraints' && r.observed.startsWith('f:')) out.push(`ALTER TABLE ${qi(p[1])} ADD CONSTRAINT ${qi(p[3])} ${r.observed.slice(2)}`);
    else if (p[2] === 'constraints' && r.observed.startsWith('u:')) out.push({ uniqueFromIndex: true, table: p[1], name: p[3], def: r.observed.slice(2) });
    else throw new Error(`cannot reproduce retained ${r.path}`);
  }
  return out;
}
async function buildDriftFixture(db) {
  const spec = R.loadSpec().spec;
  await createDb(db);
  await withDb(db, async (c) => {
    for (const f of ['original-import-baseline.sql', 'original-import-reference-data.sql']) await c.query(readFileSync(join(BACKEND, 'prisma', 'release', 'baseline', f), 'utf8'));
    await c.query(`SELECT pg_catalog.set_config('search_path', 'public', false)`);
    await c.query(HISTORY_DDL);
    for (const n of HISTORICAL_MIGRATIONS) await c.query(`INSERT INTO "_prisma_migrations" (id, checksum, finished_at, migration_name, logs, started_at, applied_steps_count) VALUES ($1, $2, now(), $3, 'synthetic self-test fixture (doc 99)', now(), 1)`, [randomUUID(), migrationChecksum(n), n]);
    await c.query('BEGIN');
    for (const s of await driftStatements(c, spec)) {
      if (typeof s === 'string') { await c.query(s); continue; }
      const ix = (await c.query(`SELECT 1 FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid WHERE i.relname = $1 AND x.indisunique`, [s.name])).rowCount;
      await c.query(ix ? `ALTER TABLE ${qi(s.table)} ADD CONSTRAINT ${qi(s.name)} UNIQUE USING INDEX ${qi(s.name)}` : `ALTER TABLE ${qi(s.table)} ADD CONSTRAINT ${qi(s.name)} ${s.def}`);
    }
    await c.query('COMMIT');
  });
}

// ── synthetic data ──────────────────────────────────────────────────────────
const K = 3;
export async function seed(c, spec, baseline) {
  await c.query(`SET TimeZone = 'UTC'`);
  const tables = (await c.query(`SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND relname <> '_prisma_migrations' ORDER BY 1`)).rows.map((r) => r.relname);
  const cols = {}; const fks = {};
  for (const t of tables) {
    cols[t] = (await c.query(`SELECT a.attname AS n, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS nn, pg_get_expr(d.adbin, d.adrelid) AS def, t.typtype, t.typname
                                FROM pg_attribute a JOIN pg_type t ON t.oid = a.atttypid LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
                               WHERE a.attrelid = ('public.' || quote_ident($1))::regclass AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`, [t])).rows;
    fks[t] = {};
  }
  // Foreign keys: the live ones plus every one the baseline defines (the
  // seed must satisfy the constraints the reconciliation adds).
  const addFk = (t, def) => { const f = parseForeignKey(def); if (f.columns.length === 1) fks[t][unquote(f.columns[0])] = { ref: unquote(f.refTable), col: unquote(f.refColumns[0]) }; };
  for (const r of (await c.query(`SELECT c.relname AS t, 'f:' || pg_get_constraintdef(x.oid) AS d FROM pg_constraint x JOIN pg_class c ON c.oid = x.conrelid WHERE x.contype = 'f' AND c.relnamespace = 'public'::regnamespace`)).rows) addFk(r.t, r.d);
  for (const [t, v] of Object.entries(baseline.tables)) for (const d of Object.values(v.constraints)) if (d.startsWith('f:') && fks[t]) addFk(t, d);
  const enumLabels = {};
  for (const r of (await c.query(`SELECT t.typname, array_agg(e.enumlabel::text ORDER BY e.enumsortorder) AS l FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid WHERE t.typnamespace = 'public'::regnamespace GROUP BY 1`)).rows) enumLabels[r.typname] = r.l;
  const textToEnum = {}; for (const o of spec.operations.filter((x) => x.kind === 'ALTER_COLUMN' && /^text→/.test(x.conversion ?? ''))) textToEnum[`${o.table}.${o.object}`] = baseline.enums[o.conversion.slice(5)];
  // Order by required (NOT NULL) foreign keys.
  const order = []; const seen = new Set(); const visiting = new Set();
  const visit = (t) => { if (seen.has(t)) return; if (visiting.has(t)) throw new Error(`required FK cycle at ${t}`); visiting.add(t);
    for (const k of cols[t]) { const f = fks[t][k.n]; if (f && k.nn && f.ref !== t && cols[f.ref]) visit(f.ref); }
    visiting.delete(t); seen.add(t); order.push(t); };
  tables.forEach(visit);
  const keys = {}; // table → [{col: value}] for referenced columns
  const ts = (i, tz) => (i === 1 ? '2026-01-31 23:59:59.9996' : `2026-0${1 + i}-15 10:00:0${i}.${String(123456 + i * 111).padStart(6, '0')}`) + (tz ? '+00' : '');
  const valueFor = (t, k, i) => {
    const key = `${t}.${k.n}`;
    if (textToEnum[key]) return textToEnum[key][i % textToEnum[key].length];
    if (k.typtype === 'e') return enumLabels[k.typname][(i * 3) % enumLabels[k.typname].length];
    if (k.type === 'uuid') return randomUUID();
    if (/^timestamp/.test(k.type)) return ts(i, / with time zone$/.test(k.type));
    if (k.type === 'date') return `2026-01-${15 + i}`;
    if (k.type === 'boolean') return i % 2 === 0;
    if (/^(integer|bigint|smallint)$/.test(k.type)) return k.n === 'year' ? 2026 : k.n === 'month' ? i + 1 : i + 1;
    if (/^numeric|^double|^real/.test(k.type)) return `${1234 + i}.${i}5`;
    if (/^json/.test(k.type)) return JSON.stringify({ synthetic: i });
    if (/\[\]$/.test(k.type)) return '{}';
    if (k.type === 'bytea') return Buffer.from([i]);
    if (k.type === 'inet') return '127.0.0.1';
    if (k.type === 'interval') return '1 day';
    if (/^(text|character varying)/.test(k.type)) return k.n === 'id' ? `syn-${t}-${i}` : `syn-${k.n}-${t}-${i}`.slice(0, /\((\d+)\)/.exec(k.type)?.[1] ? Number(/\((\d+)\)/.exec(k.type)[1]) : 200);
    throw new Error(`no synthetic value for ${key} ${k.type}`);
  };
  const failures = [];
  for (const t of order) {
    keys[t] = [];
    for (let i = 0; i < K; i++) {
      const names = []; const params = [];
      for (const k of cols[t]) {
        const f = fks[t][k.n];
        let v;
        if (f) { if (!k.nn || f.ref === t || !keys[f.ref]?.length) continue; v = keys[f.ref][i % keys[f.ref].length][f.col]; }
        else if (k.def !== null && !/^timestamp/.test(k.type) && k.type !== 'uuid' && !textToEnum[`${t}.${k.n}`] && k.typtype !== 'e') continue;
        else v = valueFor(t, k, i);
        names.push(qi(k.n)); params.push(v);
      }
      if (!names.length && (await c.query(`SELECT 1 FROM ${qi(t)} LIMIT 1`)).rowCount) { keys[t].push((await c.query(`SELECT * FROM ${qi(t)} LIMIT 1`)).rows[0]); break; } // singleton already present
      try {
        const r = await c.query(names.length ? `INSERT INTO ${qi(t)} (${names.join(', ')}) VALUES (${params.map((_, j) => `$${j + 1}`).join(', ')}) RETURNING *` : `INSERT INTO ${qi(t)} DEFAULT VALUES RETURNING *`, params);
        keys[t].push(r.rows[0]);
      } catch (e) { failures.push({ table: t, row: i, error: String(e.message).slice(0, 200) }); }
    }
  }
  // Optional references (nullable FKs, self references), then ±infinity.
  for (const t of order) for (const k of cols[t]) {
    const f = fks[t][k.n];
    if (!f || k.nn || !keys[f.ref]?.length) continue;
    for (const [i, row] of keys[t].entries()) {
      const pk = Object.keys(row).includes('id') ? 'id' : null; if (!pk) continue;
      const target = keys[f.ref][(i + 1) % keys[f.ref].length][f.col];
      await c.query(`UPDATE ${qi(t)} SET ${qi(k.n)} = $1 WHERE id = $2`, [target, row.id]).catch((e) => failures.push({ table: t, column: k.n, error: String(e.message).slice(0, 200) }));
    }
  }
  const inf = await c.query(`UPDATE candidate_workflow_assignments SET "completedAt" = 'infinity' WHERE id = (SELECT min(id) FROM candidate_workflow_assignments)`).catch(() => ({ rowCount: 0 }));
  const counts = Object.fromEntries(order.map((t) => [t, keys[t].length]));
  return { failures, rows: Object.values(counts).reduce((a, b) => a + b, 0), tablesSeeded: Object.values(counts).filter((n) => n > 0).length, tables: order.length, infinity: inf.rowCount };
}

// ── nullable enum columns (doc 99 §6.1) ─────────────────────────────────────
// The confirmed production distribution of attendance_records.interruptionStatus:
// 4,919 rows, 4,911 NULL, 8 non-NULL. Reproduced with synthetic rows (copies of a
// seeded row with new ids and dates); no NULL is replaced by a status.
export const PRODUCTION_DISTRIBUTION = { total: 4919, nulls: 4911, nonNull: 8 };
async function productionDistribution(c) {
  const cols = (await c.query(`SELECT attname FROM pg_attribute WHERE attrelid = 'public.attendance_records'::regclass AND attnum > 0 AND NOT attisdropped ORDER BY attnum`)).rows.map((r) => r.attname);
  const n0 = (await c.query(`SELECT count(*)::int AS n, count("interruptionStatus")::int AS k FROM attendance_records`)).rows[0];
  const extra = PRODUCTION_DISTRIBUTION.total - n0.n; const nonNullExtra = PRODUCTION_DISTRIBUTION.nonNull - n0.k;
  if (extra < 0 || nonNullExtra < 0 || nonNullExtra > extra) throw new Error(`unexpected seed for attendance_records: ${JSON.stringify(n0)}`);
  const sel = cols.map((k) => (k === 'id' ? `'r1st-att-' || g` : k === 'date' ? `r0.date + 20000 + g` : k === 'interruptionStatus' ? `CASE WHEN g <= ${nonNullExtra} THEN r0."interruptionStatus" END` : `r0.${qi(k)}`));
  await c.query(`INSERT INTO attendance_records (${cols.map(qi).join(', ')}) SELECT ${sel.join(', ')} FROM (SELECT * FROM attendance_records WHERE "interruptionStatus" IS NOT NULL ORDER BY id LIMIT 1) r0, generate_series(1, ${extra}) g`);
  return (await c.query(`SELECT count(*)::int AS total, (count(*) - count("interruptionStatus"))::int AS nulls, count("interruptionStatus")::int AS "nonNull" FROM attendance_records`)).rows[0];
}
// The pre-correction query of the `rows` checks (spec sha256 882d05f3…): kept only to
// prove that the regression scenarios detect the defect.
const legacyRowsSql = (t, col) => `SELECT coalesce(jsonb_object_agg(v, k), '{}'::jsonb) AS n FROM (SELECT ${qi(col)}::text AS v, count(*) AS k FROM ${qi(t)} GROUP BY 1) s`;
// value: null = NULL row; distribution → expected report.
const expectedRows = (values) => { const labels = {}; let nulls = 0; for (const v of values) { if (v === null) nulls++; else labels[v] = (labels[v] ?? 0) + 1; } return { labels, nulls, total: values.length }; };
const sortObj = (o) => Object.fromEntries(Object.entries(o ?? {}).sort(([x], [y]) => (x < y ? -1 : 1)));
const sameJson = (got, want) => !!got && typeof got.labels === 'object' && JSON.stringify(sortObj(got.labels)) === JSON.stringify(sortObj(want.labels)) && Number(got.nulls) === want.nulls && Number(got.total) === want.total && Object.keys(got).sort().join() === 'labels,nulls,total';

// ── scenarios ───────────────────────────────────────────────────────────────
async function main() {
  const source = arg('source') ?? 'drift';
  const S = R.loadSpec();
  const TPL = `${PREFIX}tpl`;
  console.log(`fixture (${source}) …`);
  if (source === 'drift') await buildDriftFixture(TPL);
  else if (source.startsWith('template:')) { const t = source.slice(9); if (!/^tw_local_/.test(t)) throw new Error('template must be a tw_local_* database'); await createDb(TPL, t); }
  else throw new Error(`unknown --source ${source}`);
  check('F-1', 'fixture catalog is the spec BEFORE state (all observed production differences reproduced exactly)', (await stateOf(TPL)) === 'BEFORE');

  // Unreconciled: the reported blocker reproduces.
  await createDb(`${PREFIX}unreconciled`, TPL);
  const st = await releaseRun({ command: 'status', url: dbUrl(`${PREFIX}unreconciled`), localOnly: true, fixtureBuild: FIXTURE_BUILD, env: { NODE_ENV: 'test' } });
  const vs = st.steps.find((s) => s.step === 'VERIFY'); const rd = st.steps.find((s) => s.step === 'READINESS');
  const blockers = vs?.refusal?.detail?.blockers ?? [];
  evidence.notes.unreconciledStatus = { verifyRefusal: vs?.refusal?.code, firstBlocked: vs?.refusal?.detail?.name, blockers: blockers.length, readinessFailures: rd?.failureCount };
  check('F-2', 'without reconciliation: status VERIFY blocked on the consolidation preflight (OBJECT_EXISTS_WITH_OTHER_DEFINITION)', vs && !vs.ok && blockers.length > 0 && blockers.every((b) => b.code === 'OBJECT_EXISTS_WITH_OTHER_DEFINITION'), evidence.notes.unreconciledStatus);
  const up0 = await releaseRun({ command: 'upgrade', url: dbUrl(`${PREFIX}unreconciled`), localOnly: true, fixtureBuild: FIXTURE_BUILD, env: { NODE_ENV: 'test' } });
  check('F-3', 'without reconciliation: upgrade refused, nothing applied', up0.outcome === 'REFUSED' && (await withDb(`${PREFIX}unreconciled`, async (c) => (await c.query(`SELECT count(*)::int AS n FROM "_prisma_migrations"`)).rows[0].n)) === HISTORICAL_MIGRATIONS.length, { refusal: up0.refusal?.code });

  console.log('seeding synthetic rows …');
  const sd = await withDb(TPL, (c) => seed(c, S.spec, S.baseline));
  evidence.notes.seed = sd;
  check('F-4', 'synthetic rows seeded into every table', sd.failures.length === 0 && sd.tablesSeeded === sd.tables, { failures: sd.failures.slice(0, 10), seeded: sd.tablesSeeded, tables: sd.tables });
  const dist = await withDb(TPL, (c) => productionDistribution(c));
  evidence.notes.productionDistribution = dist;
  check('F-6', 'attendance_records.interruptionStatus has the confirmed production distribution (4,919 rows: 4,911 NULL, 8 non-NULL)', dist.total === PRODUCTION_DISTRIBUTION.total && dist.nulls === PRODUCTION_DISTRIBUTION.nulls && dist.nonNull === PRODUCTION_DISTRIBUTION.nonNull, dist);
  check('F-5', 'fixture still in the BEFORE state after seeding', (await stateOf(TPL)) === 'BEFORE');

  // P: positive path.
  const P = `${PREFIX}positive`; await createDb(P, TPL);
  const url = dbUrl(P);
  const fp0 = await R.fingerprint({ url, localOnly: true });
  const pl = await R.plan({ ...ST, url });
  evidence.notes.plan = { outcome: pl.outcome, planSha256: pl.planSha256, precision: Object.fromEntries(Object.entries(pl.plan.precision).filter(([, n]) => n > 0)), blockers: pl.plan.blockers };
  check('P-1', 'plan: PLANNED, no blocking data check', pl.outcome === 'PLANNED' && pl.plan.blockers.length === 0, { blockers: pl.plan.blockers });
  const rowsIs = pl.plan?.checks?.find((k) => k.id === 'R1-001/rows/attendance_records.interruptionStatus')?.value;
  evidence.notes.interruptionStatusRows = rowsIs ?? null;
  check('P-1b', 'plan reports attendance_records.interruptionStatus as 8 labelled rows + 4,911 NULL (NULL counted separately, not as a label)', rowsIs && Number(rowsIs.nulls) === 4911 && Number(rowsIs.total) === 4919 && Object.values(rowsIs.labels).reduce((a, b) => a + b, 0) === 8 && !('null' in rowsIs.labels), { value: rowsIs });
  const ids = S.spec.checks.map((k) => k.id);
  check('P-1c', 'every data check has a unique id and names its table and column(s); the plan reports each id once', new Set(ids).size === ids.length && S.spec.checks.every((k) => k.table && (k.column || k.columns?.length)) && pl.plan.checks.length === ids.length && new Set(pl.plan.checks.map((k) => k.id)).size === ids.length, { checks: ids.length });
  const subMs = Object.values(pl.plan.precision).reduce((a, b) => a + b, 0);
  check('P-2', 'plan reports the sub-millisecond values that will be archived', subMs > 0, { subMs });
  const ap = await tryRun(() => R.apply({ ...ST, url, approve: pl.planSha256 }));
  check('P-3', 'apply (approved plan): RECONCILED in one transaction', ap.outcome === 'RECONCILED', { refusal: ap.refusal, steps: ap.steps?.map((s) => s.step) });
  const fp1 = await R.fingerprint({ url, localOnly: true });
  const cmp1 = R.compareFingerprints(fp0, fp1);
  evidence.notes.compareReconcile = { outcome: cmp1.outcome, precision: cmp1.precision };
  check('P-4', 'fingerprint before = after reconciliation (every table, row and column; canonical projection)', cmp1.outcome === 'IDENTICAL' && cmp1.differences.length === 0, { differences: cmp1.differences.slice(0, 10) });
  check('P-5', 'every exact-timestamp change is a sub-millisecond truncation with the original archived', cmp1.precision.length > 0 && cmp1.precision.every((p) => p.ok), { bad: cmp1.precision.filter((p) => !p.ok) });
  const arch = await withDb(P, async (c) => {
    const rows = (await c.query(`SELECT operation, table_name, column_name, row_key, original_timestamptz, original_timestamp FROM tempworks_reconciliation.r1_precision_archive`)).rows;
    let bad = 0; let boundary = null;
    for (const r of rows) {
      const k = Object.keys(r.row_key); if (k.length !== 1) continue;
      const v = (await c.query(`SELECT ${qi(r.column_name)}::text AS now, (date_trunc('milliseconds', coalesce($2::timestamptz AT TIME ZONE 'UTC', $3::timestamp)))::text AS want FROM ${qi(r.table_name)} WHERE ${qi(k[0])} = $1`, [r.row_key[k[0]], r.original_timestamptz, r.original_timestamp])).rows[0];
      if (!v || v.now !== v.want) bad++;
    }
    boundary = (await c.query(`SELECT "createdAt"::text AS v FROM application_drafts WHERE "createdAt" >= '2026-01-31' AND "createdAt" < '2026-02-02' LIMIT 1`)).rows[0]?.v ?? null;
    return { rows: rows.length, bad, boundary };
  });
  check('P-6', 'archived originals: each converted value = original truncated to the millisecond (UTC)', arch.rows === subMs && arch.bad === 0, arch);
  check('P-7', '23:59:59.9996 stays on its day (truncation, never rounded forward)', arch.boundary === '2026-01-31 23:59:59.999', { boundary: arch.boundary });
  const enumOrder = await withDb(P, async (c) => (await c.query(`SELECT array_agg(enumlabel::text ORDER BY enumsortorder) AS l FROM pg_enum WHERE enumtypid = '"AttendanceStatus"'::regtype`)).rows[0].l);
  check('P-8', 'AttendanceStatus label order = baseline (values per row unchanged: P-4)', JSON.stringify(enumOrder) === JSON.stringify(S.baseline.enums.AttendanceStatus));
  const again = await tryRun(() => R.apply({ ...ST, url, approve: pl.planSha256 }));
  const replan = await tryRun(() => R.plan({ ...ST, url }));
  check('P-9', 'repeatable: apply again → ALREADY_RECONCILED, plan → ALREADY_RECONCILED, nothing changed', again.outcome === 'ALREADY_RECONCILED' && replan.outcome === 'ALREADY_RECONCILED' && R.compareFingerprints(fp1, await R.fingerprint({ url, localOnly: true })).outcome === 'IDENTICAL');
  const runs = await withDb(P, async (c) => (await c.query(`SELECT count(*)::int AS n FROM tempworks_reconciliation.r1_runs`)).rows[0].n);
  check('P-10', 'one run recorded in tempworks_reconciliation.r1_runs; _prisma_migrations untouched', runs === 1 && (await withDb(P, async (c) => (await c.query(`SELECT count(*)::int AS n FROM "_prisma_migrations"`)).rows[0].n)) === HISTORICAL_MIGRATIONS.length);
  const settingsBefore = await withDb(P, async (c) => (await c.query(`SELECT id, key, value, "updatedAt"::text AS u FROM system_settings ORDER BY id`)).rows);
  const up = await releaseRun({ command: 'upgrade', url, localOnly: true, fixtureBuild: FIXTURE_BUILD, env: { NODE_ENV: 'test' } });
  const applied = up.steps.find((s) => s.step === 'APPLY')?.results ?? [];
  check('P-11', 'release-migrate upgrade: all 14 release migrations APPLIED_VERIFIED through the guarded executor', up.outcome === 'OK' && applied.length === 14 && applied.every((r) => r.outcome === 'APPLIED_VERIFIED'), { refusal: up.refusal, applied: applied.map((r) => `${r.name}:${r.outcome}`) });
  const vf = await releaseRun({ command: 'verify', url, localOnly: true, fixtureBuild: FIXTURE_BUILD, env: { NODE_ENV: 'test' } });
  const vfr = vf.steps.find((s) => s.step === 'READINESS');
  check('P-12', 'release-migrate verify: OK, readiness 0 findings', vf.outcome === 'OK' && vfr?.failureCount === 0, { failures: vfr?.failures?.slice(0, 5) });
  const fp2 = await R.fingerprint({ url, localOnly: true });
  const cmp2 = R.compareFingerprints(fp0, fp2);
  evidence.notes.compareAfterUpgrade = cmp2.differences;
  const lost = cmp2.differences.filter((d) => d.code === 'TABLE_MISSING' || d.code === 'COLUMN_MISSING' || (d.code === 'ROW_COUNT' && d.after < d.before));
  check('P-13', 'after the 14 migrations: no table, column or row of the original data lost', lost.length === 0, { lost });
  const protectedTables = ['tenant_memberships', 'membership_roles', 'membership_permission_overrides', 'agency_memberships', 'agency_user_permissions', 'agency_permission_overrides', 'role_permissions', 'roles', 'permissions', 'users', 'financial_records', 'financial_record_deductions', 'documents', 'employment_contracts', 'employees', 'applicants', 'tenants'];
  const touched = cmp2.differences.filter((d) => protectedTables.includes(d.table) && d.code !== 'ROW_HASH');
  check('P-14', 'memberships, custom permissions, identifiers, financial values and document references unchanged by reconciliation + migrations', touched.length === 0, { touched });
  // The consolidation migration may insert missing system_settings keys, seed
  // empty catalogues, relabel legacy vehicle codes and backfill legacy single
  // deductions (manifest: not "touches"); with this synthetic data only
  // system_settings gains rows. Every other table is identical.
  const cmp3 = R.compareFingerprints(fp0, fp2, { allowChanged: ['system_settings'] });
  const settingsAfter = await withDb(P, async (c) => (await c.query(`SELECT id, key, value, "updatedAt"::text AS u FROM system_settings ORDER BY id`)).rows);
  const kept = settingsBefore.every((r) => settingsAfter.some((x) => x.id === r.id && x.key === r.key && x.value === r.value && x.u.slice(0, 23) === r.u.slice(0, 23)));
  check('P-15', 'after the 14 migrations: every table except system_settings identical; every pre-existing system_settings row kept unchanged (only missing keys added)', cmp3.outcome === 'IDENTICAL' && kept && settingsAfter.length >= settingsBefore.length, { blocking: cmp3.differences.filter((d) => !d.allowed).slice(0, 10), added: settingsAfter.length - settingsBefore.length });
  const apAfter = await tryRun(() => R.apply({ ...ST, url, approve: pl.planSha256 }));
  check('NC-10b', 'apply after the release migrations → refused (RELEASE_MIGRATIONS_ALREADY_APPLIED)', apAfter.refusal?.code === 'RELEASE_MIGRATIONS_ALREADY_APPLIED', { got: apAfter.refusal?.code ?? apAfter.outcome });

  // Q: nullable enum columns and NULL handling of every check (doc 99 §6.1).
  const rowChecks = S.spec.checks.filter((k) => k.kind === 'rows');
  const Q = `${PREFIX}q_rows`; await createDb(Q, null);
  const scenarios = (L) => ({
    'Q-1 empty table': [],
    'Q-2 all values NULL': Array(5).fill(null),
    'Q-3 mixed NULL and non-NULL': [L[0], L[0], L[1], null, null, null],
    'Q-4 all values non-NULL': [L[0], L[0], L[1]],
    'Q-5 confirmed production distribution (4,911 NULL + 8 non-NULL)': [...Array(5).fill(L[0]), ...Array(3).fill(L[1]), ...Array(4911).fill(null)],
  });
  const runRows = async (k, values, sqlOf) => withDb(Q, async (c) => {
    const op = S.spec.operations.find((o) => o.id === k.operation);
    const schema = `q_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    await c.query(`CREATE SCHEMA ${qi(schema)}`);
    try {
      await c.query(`CREATE TYPE ${qi(schema)}.${qi(op.object)} AS ENUM (${op.before.map(ql).join(', ')})`);
      await c.query(`CREATE TABLE ${qi(schema)}.${qi(k.table)} (${qi(k.column)} ${qi(schema)}.${qi(op.object)})`);
      if (values.length) await c.query(`INSERT INTO ${qi(schema)}.${qi(k.table)} (${qi(k.column)}) SELECT (v)::${qi(schema)}.${qi(op.object)} FROM unnest($1::text[]) v`, [values]);
      await c.query(`SET search_path = ${qi(schema)}`);
      try { return { value: (await c.query(sqlOf(k))).rows[0].n }; } catch (e) { return { error: safeError(e) }; }
    } finally { await c.query('RESET search_path'); await c.query(`DROP SCHEMA ${qi(schema)} CASCADE`); }
  });
  const qNotes = {};
  for (const name of Object.keys(scenarios(['A', 'B']))) {
    const res = [];
    for (const k of rowChecks) {
      const op = S.spec.operations.find((o) => o.id === k.operation);
      const values = scenarios(op.before)[name];
      const got = await runRows(k, values, (x) => x.sql);
      const want = expectedRows(values);
      res.push({ check: k.id, ok: !got.error && sameJson(got.value, want), got: got.error ?? { nulls: got.value?.nulls, total: got.value?.total, labels: got.value?.labels }, want });
    }
    qNotes[name] = res.map((r) => ({ check: r.check, ok: r.ok, got: r.got }));
    check(name.split(' ')[0], `rows checks, ${name.slice(4)}: labels counted per label, NULLs counted separately, total = all rows (${rowChecks.length} checks)`, res.length === rowChecks.length && res.every((r) => r.ok), { failed: res.filter((r) => !r.ok).slice(0, 3) });
  }
  evidence.notes.rowsChecks = qNotes;
  { // The regression scenarios detect the defect: the pre-correction query fails exactly as reported.
    const k = rowChecks.find((x) => x.column === 'interruptionStatus'); const op = S.spec.operations.find((o) => o.id === k.operation);
    const mixed = await runRows(k, scenarios(op.before)['Q-5 confirmed production distribution (4,911 NULL + 8 non-NULL)'], (x) => legacyRowsSql(x.table, x.column));
    const nonNull = await runRows(k, scenarios(op.before)['Q-4 all values non-NULL'], (x) => legacyRowsSql(x.table, x.column));
    check('Q-6', 'control: the pre-correction query fails on the production distribution ("field name must not be null") and passes when no value is NULL (why the earlier fixture missed it)', /field name must not be null/.test(mixed.error?.message ?? '') && !nonNull.error, { mixed: mixed.error, nonNull: nonNull.error ?? 'ok' });
  }
  { // Every check of the spec on empty tables (the unseeded fixture).
    const p = await tryRun(() => R.plan({ ...ST, url: dbUrl(`${PREFIX}unreconciled`) }));
    check('Q-7', 'every data check runs on empty tables: plan PLANNED, no NULL result', p.outcome === 'PLANNED' && p.plan.checks.length === S.spec.checks.length && p.plan.checks.every((k) => k.value !== null && k.value !== undefined), { outcome: p.outcome, refusal: p.refusal });
  }
  { // Every check with every nullable column NULL (where the table's own constraints allow it).
    const db = `${PREFIX}q_nulls`; await createDb(db, TPL);
    const nulled = await withDb(db, async (c) => {
      const cols = (await c.query(`SELECT c.relname AS t, a.attname AS col FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.relname <> '_prisma_migrations' AND a.attnum > 0 AND NOT a.attisdropped AND NOT a.attnotnull ORDER BY 1, 2`)).rows;
      let ok = 0; let refused = 0;
      await c.query('BEGIN');
      for (const { t, col } of cols) { await c.query('SAVEPOINT s'); try { await c.query(`UPDATE ${qi(t)} SET ${qi(col)} = NULL WHERE ${qi(col)} IS NOT NULL`); await c.query('RELEASE SAVEPOINT s'); ok++; } catch { await c.query('ROLLBACK TO SAVEPOINT s'); refused++; } }
      await c.query('COMMIT');
      return { columns: cols.length, nulled: ok, refusedByConstraints: refused };
    });
    const p = await tryRun(() => R.plan({ ...ST, url: dbUrl(db) }));
    // Every rows report is consistent (labels + NULLs = total); the nullable interruptionStatus is now all NULL.
    const rowsVals = (p.plan?.checks ?? []).filter((k) => k.kind === 'rows');
    const rowsAllNull = rowsVals.length === 3 && rowsVals.every((k) => Object.keys(k.value).sort().join() === 'labels,nulls,total' && Object.values(k.value.labels).reduce((a, b) => a + b, 0) + Number(k.value.nulls) === Number(k.value.total))
      && rowsVals.filter((k) => k.id.endsWith('.interruptionStatus')).every((k) => Number(k.value.nulls) === Number(k.value.total) && Object.keys(k.value.labels).length === 0);
    evidence.notes.allNullable = { ...nulled, outcome: p.outcome, blockers: p.plan?.blockers?.map((b) => b.id), rows: Object.fromEntries(rowsVals.map((k) => [k.id, k.value])) };
    check('Q-8', 'every data check runs with every nullable column NULL: plan PLANNED or BLOCKED (never refused), no NULL result; label counts + NULLs = total; interruptionStatus reported as NULLs only', (p.outcome === 'PLANNED' || p.outcome === 'BLOCKED') && p.plan.checks.every((k) => k.value !== null && k.value !== undefined) && rowsAllNull, evidence.notes.allNullable);
  }
  { // Diagnostics: a failing check is refused as CHECK_FAILED naming the check, table and column, without row values.
    const k = rowChecks.find((x) => x.column === 'interruptionStatus');
    const broken = { ...S, spec: { ...S.spec, checks: S.spec.checks.map((x) => (x.id === k.id ? { ...x, sql: legacyRowsSql(x.table, x.column) } : x)) } };
    const r = await withDb(TPL, async (c) => { await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'); try { await R.computePlan(c, broken, { database: TPL }); return { outcome: 'NO_ERROR' }; } catch (e) { return { code: e.code, detail: e.detail }; } finally { await c.query('ROLLBACK'); } });
    const text = JSON.stringify(r);
    check('Q-9', 'diagnostics: a failing check query → CHECK_FAILED with check id, kind, operation, table, column and SQLSTATE; no row value in the refusal', r.code === 'CHECK_FAILED' && r.detail.check === k.id && r.detail.table === 'attendance_records' && r.detail.column === 'interruptionStatus' && r.detail.operation === k.operation && /^[0-9A-Z]{5}$/.test(r.detail.error?.sqlstate ?? '') && !/r1st-|"[^"…]+"|'[^'…]+'/.test(r.detail.error?.message ?? '') && !/r1st-/.test(text), r);
    const red = safeError(Object.assign(new Error('invalid input value for enum "AttendanceStatus": "PERSONAL-VALUE"'), { code: '22P02' }));
    check('Q-10', 'error messages are redacted: quoted fragments (which can hold row values) are never printed', red.sqlstate === '22P02' && !/PERSONAL-VALUE/.test(red.message), red);
  }
  { // A spec with a duplicated check id is refused before any connection.
    const tmp = join(tmpdir(), `r1-spec-${randomUUID()}.json`);
    const dupSpec = { ...S.spec, checks: [...S.spec.checks, S.spec.checks[0]] };
    writeFileSync(tmp, JSON.stringify(dupSpec));
    let code = null; let detail = null; try { R.loadSpec(tmp); } catch (e) { code = e.code; detail = e.detail; } finally { rmSync(tmp, { force: true }); }
    check('Q-11', 'a spec with duplicate check ids is refused (SPEC_INVALID)', code === 'SPEC_INVALID' && detail?.duplicateCheckIds?.includes(S.spec.checks[0].id), { code, detail });
  }

  // Negative controls.
  const nc = async (id, name, mutate, expectPlan, expectApply, { approveFrom = 'plan', hooks } = {}) => {
    const db = `${PREFIX}${id.toLowerCase().replace(/[^a-z0-9]/g, '_')}`; await createDb(db, TPL);
    const u = dbUrl(db);
    const before = await R.fingerprint({ url: u, localOnly: true });
    let approve = null;
    if (approveFrom === 'plan-before-mutation') { const p0 = await tryRun(() => R.plan({ ...ST, url: u })); approve = p0.planSha256; }
    if (mutate) await withDb(db, mutate);
    const p = await tryRun(() => R.plan({ ...ST, url: u }));
    if (approveFrom === 'plan') approve = p.planSha256 ?? 'f'.repeat(64);
    if (approveFrom === 'wrong') approve = '0'.repeat(64);
    const a = await tryRun(() => R.apply({ ...ST, url: u, approve, testHooks: hooks }));
    const after = await R.fingerprint({ url: u, localOnly: true });
    const unchanged = mutate ? true : R.compareFingerprints(before, after).outcome === 'IDENTICAL';
    const okPlan = expectPlan === null || p.outcome === expectPlan || p.refusal?.code === expectPlan;
    const okApply = a.refusal?.code === expectApply;
    const archive = await withDb(db, async (c) => (await c.query(`SELECT to_regnamespace('tempworks_reconciliation') IS NOT NULL AS x`)).rows[0].x);
    check(id, name, okPlan && okApply && unchanged && !archive, { plan: p.outcome === 'REFUSED' ? p.refusal?.code : p.outcome, apply: a.refusal?.code ?? a.outcome, unchanged, archiveCreated: archive, blockers: p.plan?.blockers?.map((b) => b.id) });
  };
  // Doc 100: attendance_records.employeeId is now an approved exception (X-1 … X-15); NC-1 uses a relationship outside the list.
  await nc('NC-1', 'orphaned reference outside the approved exceptions (employee_workflow_assignments.workflowId → missing workflow) → plan BLOCKED, apply refused, nothing changed', async (c) => c.query(`UPDATE employee_workflow_assignments SET "workflowId" = 'missing-workflow' WHERE id = (SELECT min(id) FROM employee_workflow_assignments)`), 'BLOCKED', 'DATA_CHECKS_BLOCK');
  await nc('NC-2', 'NULL in workshops.status (SET NOT NULL) → BLOCKED, no backfill', async (c) => c.query(`UPDATE workshops SET status = NULL WHERE id = (SELECT min(id) FROM workshops)`), 'BLOCKED', 'DATA_CHECKS_BLOCK');
  await nc('NC-3', 'text that is not a WorkflowAssignmentStatus label → BLOCKED', async (c) => c.query(`UPDATE employee_workflow_assignments SET status = 'LEGACY_PAUSED' WHERE id = (SELECT min(id) FROM employee_workflow_assignments)`), 'BLOCKED', 'DATA_CHECKS_BLOCK');
  await nc('NC-4', 'unexpected catalog drift (extra index) → CATALOG_STATE_UNRECOGNISED', async (c) => c.query(`CREATE INDEX nc4_unexpected_idx ON users (email)`), 'CATALOG_STATE_UNRECOGNISED', 'CATALOG_STATE_UNRECOGNISED');
  await nc('NC-4b', 'unexpected definition drift (a reconciled column default changed) → CATALOG_STATE_UNRECOGNISED', async (c) => c.query(`ALTER TABLE workflows ALTER COLUMN "createdAt" SET DEFAULT clock_timestamp()`), 'CATALOG_STATE_UNRECOGNISED', 'CATALOG_STATE_UNRECOGNISED');
  await nc('NC-5', 'wrong approval hash → PLAN_NOT_APPROVED', null, 'PLANNED', 'PLAN_NOT_APPROVED', { approveFrom: 'wrong' });
  await nc('NC-6', 'data changed after the plan was approved → PLAN_NOT_APPROVED', async (c) => c.query(`DELETE FROM notifications WHERE id = (SELECT max(id) FROM notifications)`), 'PLANNED', 'PLAN_NOT_APPROVED', { approveFrom: 'plan-before-mutation' });
  await nc('NC-7', 'failure in the middle of the transaction → full rollback (STATEMENT_FAILED; catalog, rows and archive unchanged)', null, 'PLANNED', 'STATEMENT_FAILED', { hooks: { afterStatement: async (i) => { if (i === 200) throw new Error('injected failure (NC-7)'); } } });
  check('NC-7b', 'after the injected failure the database is still in the BEFORE state', (await stateOf(`${PREFIX}nc_7`)) === 'BEFORE');
  // Lock held by another session.
  { const db = `${PREFIX}nc_8`; await createDb(db, TPL); const holder = new Client({ connectionString: dbUrl(db) }); await holder.connect();
    await holder.query(`SELECT pg_advisory_lock(hashtextextended($1, 0))`, [RELEASE_LOCK]);
    const p = await tryRun(() => R.plan({ ...ST, url: dbUrl(db) })); const a = await tryRun(() => R.apply({ ...ST, url: dbUrl(db), approve: p.planSha256 }));
    await holder.end();
    check('NC-8', 'release lock held by another session → RELEASE_LOCKED', a.refusal?.code === 'RELEASE_LOCKED' && (await stateOf(db)) === 'BEFORE', { apply: a.refusal?.code }); }
  // Static guards (no connection is made).
  const g = async (o) => (await tryRun(() => R.plan({ ...ST, ...o }))).refusal?.code;
  const guards = { noLocalOnly: await g({ url, localOnly: false }), nonLoopback: await g({ url: 'postgresql://u@db.example.invalid:5432/tw_local_x' }), nonLocalName: await g({ url: dbUrl('production_copy') }), nodeEnvProduction: await g({ url, env: { NODE_ENV: 'production' } }) };
  check('NC-9', 'guards: no --local-only / non-loopback host / non-local database name / NODE_ENV=production → refused', guards.noLocalOnly === 'LOCAL_ONLY_FLAG_MISSING' && guards.nonLoopback === 'NON_LOOPBACK_HOST' && guards.nonLocalName === 'DATABASE_NAME_NOT_LOCAL' && guards.nodeEnvProduction === 'PRODUCTION_ENVIRONMENT', guards);
  await nc('NC-10', 'historical history row missing → UNKNOWN_BASE_HISTORY', async (c) => c.query(`DELETE FROM "_prisma_migrations" WHERE migration_name = $1`, [HISTORICAL_MIGRATIONS[0]]), 'UNKNOWN_BASE_HISTORY', 'UNKNOWN_BASE_HISTORY');
  const cli = spawnSync(process.execPath, [join(BACKEND, 'scripts', 'release', 'reconcile-production-schema.mjs'), 'plan', `--db=${dbUrl(`${PREFIX}nc_5`)}`, '--local-only'], { encoding: 'utf8', env: { ...process.env, NODE_ENV: 'test' } });
  check('NC-11', 'CLI without --release-sha → refused (the self-test token is not reachable from the CLI)', cli.status === 1 && /RELEASE_SHA_REQUIRED/.test(cli.stdout), { status: cli.status, out: cli.stdout.slice(0, 300) });

  // Doc 100: approved historical orphan exceptions (F-1, F-8, F-9, F-11).
  console.log('historical orphan exceptions (doc 100) …');
  await runOrphanExceptionTests({ S, TPL, PREFIX, createDb, withDb, dbUrl, check, evidence, tryRun, ST, R, releaseRun, FIXTURE_BUILD, Client, serverUrl: SERVER, pgBin: arg('pg-bin') ?? null, adminQ });
}

try { await main(); } catch (e) { check('ERROR', 'self-test error', false, { message: String(e?.stack ?? e).slice(0, 1200) }); }
finally {
  if (!process.argv.includes('--keep')) for (const db of created) await adminQ(`DROP DATABASE IF EXISTS ${qi(db)} WITH (FORCE)`).catch(() => {});
  evidence.finishedAt = new Date().toISOString();
  evidence.summary = { pass: results.filter((r) => r.ok).length, fail: results.filter((r) => !r.ok).length };
  if (arg('evidence')) writeFileSync(arg('evidence'), JSON.stringify(evidence, null, 1) + '\n');
  console.log(JSON.stringify(evidence.summary));
  process.exitCode = evidence.summary.fail ? 1 : 0;
}
