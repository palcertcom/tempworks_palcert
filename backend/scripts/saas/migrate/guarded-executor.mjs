#!/usr/bin/env node
// Phase 5 (REV-065) — GUARDED LOCAL MIGRATION EXECUTOR for the hand-written,
// separately authorized SQL migrations (prisma/migrations/saas_*).
//
//   node scripts/saas/migrate/guarded-executor.mjs --db=<loopback postgres url> --local-only \
//        --migrations=<name>[,<name>...] [--evidence=out.json] [--allow-no-history]
//   node scripts/saas/migrate/guarded-executor.mjs --db=... --local-only --verify --migrations=...
//   node scripts/saas/migrate/guarded-executor.mjs --db=... --local-only --recover=<name> \
//        --confirm-maintenance=<name> [--evidence=out.json]
//
// LOCAL ONLY. It is NOT a production tool and is never run by the
// application (no start-up hook calls it). Each run goes through fixed steps
// and stops at the first refusal; every step is written to the evidence:
//
//   1. ENVIRONMENT  --local-only given; NODE_ENV is not production; the URL
//                   host is loopback; the database name is a disposable local
//                   name (p<N>_val_*, tw_local_*) or exactly --allow-db; after
//                   connecting: current_database() is that name, the server
//                   address is loopback / unix socket, the session is not
//                   read-only. Nothing is connected to before the URL checks.
//   2. LOCK         a session advisory lock: one executor per cluster at a
//                   time (a second one is refused, never queued).
//   3. MANIFEST     every migration must have a manifest entry (its objects)
//                   and a committed expected catalog (expected/<name>.json);
//                   the file must have exactly one top-level BEGIN; and end
//                   with COMMIT; (the executor runs the body in ITS OWN
//                   transaction so it can verify before committing).
//   4. HISTORY      _prisma_migrations: an applied row whose checksum differs
//                   from the file is refused (MIGRATION_REWRITTEN — an applied
//                   migration is never rewritten); a matching row means
//                   "already applied" and is verified, not re-run.
//   5. PREFLIGHT    (mandatory, cannot be skipped from the command line)
//                   generic: every object the migration creates that already
//                   exists must have EXACTLY the expected definition (column
//                   type / nullability / default, index definition, constraint
//                   definition, enum labels in order, a created table's full
//                   column / index / constraint set); plus the migration's own
//                   row-level preflight. Any blocker stops the run; the
//                   preflight never writes.
//   6. APPLY        BEGIN; lock_timeout; LOCK _prisma_migrations; LOCK every
//                   existing table the migration touches or defines objects
//                   on (SHARE ROW EXCLUSIVE: no concurrent writer or DDL);
//                   RE-RUN the preflight inside the transaction and refuse
//                   (PREFLIGHT_CHANGED) if the catalog of the migration's
//                   objects differs from what the preflight saw or a blocker
//                   appeared (Phase 7A, L-2: nothing can change between
//                   preflight and execution); hash the pre-existing rows of
//                   the touched tables; run the body.
//   7. VERIFY       inside the same transaction: the catalog of the
//                   migration's objects must equal the expected catalog
//                   EXACTLY, every object it drops (manifest `drops`) must be
//                   gone, and the pre-existing rows must be unchanged —
//                   otherwise ROLLBACK (nothing is left behind).
//   8. RECONCILE    insert the _prisma_migrations row (same checksum Prisma
//                   computes: sha256 of migration.sql) in the same
//                   transaction; COMMIT; re-read the catalog after commit.
//   9. EVIDENCE     JSON: environment checks, checksums, preflight, catalog
//                   hashes before / after, row hashes, outcome per step.
//
// --recover runs the migration's migration.down.sql body the same way (its
// own guards apply, e.g. BD-32's), verifies that every manifest object is
// gone and marks the history row rolled back. --verify only checks.
//
// Exit code: 0 success, 1 refused / failed (see evidence), 2 usage.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MANIFEST } from './manifest.mjs';

const here = dirname(fileURLToPath(import.meta.url));
export const BACKEND = join(here, '..', '..', '..');
const require = createRequire(join(BACKEND, 'package.json'));
const { Client } = require('pg');

export const LOCK_NAME = 'tempworks.guarded-migration-executor';
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const LOCAL_DB = /^(p[0-9]+_val_[a-z0-9_]+|tw_local_[a-z0-9_]+)$/;

export class Refusal extends Error {
  constructor(code, detail = {}) { super(code); this.code = code; this.detail = detail; }
}

const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const stable = (v) => {
  if (Array.isArray(v)) return v.map(stable);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, stable(v[k])]));
  return v;
};
const same = (a, b) => JSON.stringify(stable(a)) === JSON.stringify(stable(b));

export function migrationFile(name, file = 'migration.sql') {
  const p = join(BACKEND, 'prisma', 'migrations', name, file);
  if (!existsSync(p)) throw new Refusal('MIGRATION_FILE_MISSING', { name, file });
  return readFileSync(p, 'utf8');
}

/** The statements between the single top-level BEGIN; and the final COMMIT;. */
export function transactionBody(sql, name) {
  const lines = sql.split('\n');
  const begins = lines.map((l, i) => (l.trim() === 'BEGIN;' ? i : -1)).filter((i) => i >= 0);
  const commits = lines.map((l, i) => (l.trim() === 'COMMIT;' ? i : -1)).filter((i) => i >= 0);
  const tail = lines.slice((commits[0] ?? -1) + 1).filter((l) => l.trim() && !l.trim().startsWith('--'));
  if (begins.length !== 1 || commits.length !== 1 || commits[0] < begins[0] || tail.length) {
    throw new Refusal('UNSUPPORTED_MIGRATION_SHAPE', { name, begins: begins.length, commits: commits.length, trailing: tail.length });
  }
  const before = lines.slice(0, begins[0]).filter((l) => l.trim() && !l.trim().startsWith('--'));
  if (before.length) throw new Refusal('UNSUPPORTED_MIGRATION_SHAPE', { name, statementsOutsideTransaction: before.length });
  return lines.slice(begins[0] + 1, commits[0]).join('\n');
}

// ── 1. Environment ──────────────────────────────────────────────────────────
export function checkEnvironmentStatic({ url, localOnly, allowDb, env }) {
  const checks = [];
  const fail = (code, detail) => { checks.push({ check: code, ok: false, ...detail }); throw Object.assign(new Refusal(code, detail), { checks }); };
  if (!localOnly) fail('LOCAL_ONLY_FLAG_MISSING', {});
  checks.push({ check: 'local-only flag', ok: true });
  if (String(env.NODE_ENV ?? '').toLowerCase() === 'production') fail('PRODUCTION_ENVIRONMENT', { NODE_ENV: 'production' });
  checks.push({ check: 'NODE_ENV is not production', ok: true });
  let u;
  try { u = new URL(url); } catch { fail('INVALID_URL', {}); }
  if (!['postgres:', 'postgresql:'].includes(u.protocol)) fail('INVALID_URL', { protocol: u.protocol });
  if (!LOOPBACK.has(u.hostname)) fail('NON_LOOPBACK_HOST', { host: '[redacted non-loopback]' });
  checks.push({ check: 'loopback host', ok: true, host: u.hostname });
  const db = decodeURIComponent(u.pathname.replace(/^\//, ''));
  const allowed = LOCAL_DB.test(db) || (!!allowDb && db === allowDb && !/prod/i.test(allowDb));
  if (!allowed) fail('DATABASE_NAME_NOT_LOCAL', { database: db });
  checks.push({ check: 'disposable local database name', ok: true, database: db });
  return { checks, database: db };
}

async function checkEnvironmentLive(c, database, checks) {
  const r = (await c.query(`SELECT current_database() AS db, host(inet_server_addr()) AS addr,
                                   current_setting('transaction_read_only') AS ro, current_setting('server_version_num')::int AS v`)).rows[0];
  const step = (check, ok, detail = {}) => { checks.push({ check, ok, ...detail }); if (!ok) throw Object.assign(new Refusal(check.toUpperCase().replace(/[^A-Z]+/g, '_'), detail), { checks }); };
  step('connected database is the named one', r.db === database, { database: r.db });
  step('server address is loopback or a unix socket', r.addr === null || ['127.0.0.1', '::1'].includes(r.addr), { serverAddress: r.addr ?? 'unix-socket' });
  step('session is writable', r.ro === 'off');
  step('server version >= 14', r.v >= 140000, { serverVersionNum: r.v });
}

// ── Catalog of a migration's objects ────────────────────────────────────────
export async function objectCatalog(c, objects) {
  const out = { columns: {}, tables: {}, indexes: {}, constraints: {}, enums: {} };
  const col = async (table, column) => (await c.query(
    `SELECT data_type, udt_name, is_nullable, column_default, character_maximum_length, numeric_precision
       FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 AND column_name = $2`, [table, column])).rows[0] ?? null;
  for (const [t, k] of objects.columns ?? []) out.columns[`${t}.${k}`] = await col(t, k);
  const tableIndexes = async (t) => Object.fromEntries((await c.query(
    `SELECT indexname, regexp_replace(indexdef, ' ON \\S+\\.', ' ON ') AS def FROM pg_indexes WHERE schemaname = current_schema() AND tablename = $1 ORDER BY 1`, [t])).rows.map((r) => [r.indexname, r.def]));
  // PostgreSQL 18 records NOT NULL as pg_constraint rows (contype 'n'); the
  // expected catalogs were captured without them. Nullability is compared
  // through each column's is_nullable, so those rows are excluded (doc 99 §4.2).
  const tableConstraints = async (t) => Object.fromEntries((await c.query(
    `SELECT conname, contype::text AS type, pg_get_constraintdef(oid) AS def FROM pg_constraint
      WHERE conrelid = (SELECT oid FROM pg_class WHERE relname = $1 AND relnamespace = current_schema()::regnamespace) AND contype <> 'n' ORDER BY 1`, [t])).rows.map((r) => [r.conname, `${r.type}:${r.def}`]));
  for (const t of objects.tables ?? []) {
    const exists = (await c.query(`SELECT 1 FROM pg_class WHERE relname = $1 AND relkind IN ('r','p') AND relnamespace = current_schema()::regnamespace`, [t])).rowCount > 0;
    if (!exists) { out.tables[t] = null; continue; }
    const cols = (await c.query(`SELECT column_name, data_type, udt_name, is_nullable, column_default, character_maximum_length, numeric_precision
                                   FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 ORDER BY column_name`, [t])).rows;
    out.tables[t] = { columns: cols, indexes: await tableIndexes(t), constraints: await tableConstraints(t) };
  }
  for (const i of objects.indexes ?? []) {
    const r = (await c.query(`SELECT tablename, regexp_replace(indexdef, ' ON \\S+\\.', ' ON ') AS def FROM pg_indexes WHERE schemaname = current_schema() AND indexname = $1`, [i])).rows[0];
    out.indexes[i] = r ? `${r.tablename}:${r.def}` : null;
  }
  for (const [t, n] of objects.constraints ?? []) {
    const r = (await c.query(`SELECT conrelid::regclass::text AS rel, contype::text AS type, pg_get_constraintdef(oid) AS def FROM pg_constraint
                               WHERE conname = $1 AND connamespace = current_schema()::regnamespace AND contype <> 'n'`, [n])).rows;
    out.constraints[`${t}.${n}`] = r.length ? r.map((x) => `${x.rel.replace(/"/g, '')}:${x.type}:${x.def}`).sort() : null;
  }
  for (const e of objects.enums ?? []) {
    const r = (await c.query(`SELECT e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
                               WHERE t.typname = $1 AND t.typnamespace = current_schema()::regnamespace ORDER BY e.enumsortorder`, [e])).rows;
    out.enums[e] = r.length ? r.map((x) => x.enumlabel) : null;
  }
  return out;
}

/** Objects present with a definition other than expected (preflight), or any difference (verify). */
export function catalogDiff(found, expected, { presentOnly }) {
  const diffs = [];
  for (const kind of Object.keys(expected)) {
    for (const [name, exp] of Object.entries(expected[kind])) {
      const got = found[kind]?.[name] ?? null;
      if (presentOnly && got === null) continue;
      if (presentOnly && kind === 'tables' && exp) {
        // An existing table must have exactly the expected columns; its
        // indexes / constraints may be a SUBSET of the expected ones (a
        // `db push` base lacks the CHECKs the migration adds), but none may
        // be extra or have another definition.
        const sub = (g, e) => Object.entries(g ?? {}).every(([k, v]) => e?.[k] !== undefined && same(v, e[k]));
        if (!same(got.columns, exp.columns) || !sub(got.indexes, exp.indexes) || !sub(got.constraints, exp.constraints)) diffs.push({ kind, object: name, found: got, expected: exp });
        continue;
      }
      if (!same(got, exp)) diffs.push({ kind, object: name, found: got, expected: exp });
    }
  }
  return diffs;
}
const allAbsent = (cat) => Object.values(cat).every((k) => Object.values(k).every((v) => v === null));

export function expectedCatalog(name) {
  const p = join(here, 'expected', `${name}.json`);
  if (!existsSync(p)) throw new Refusal('EXPECTED_CATALOG_MISSING', { name });
  return JSON.parse(readFileSync(p, 'utf8'));
}

// ── Pre-existing rows of the touched tables ─────────────────────────────────
async function rowsHash(c, tables, columnsByTable) {
  const out = {};
  for (const t of tables) {
    const cols = columnsByTable[t];
    if (!cols?.length) { out[t] = null; continue; }
    // Ordered by "id"; a table without one (e.g. role_permissions, composite
    // key — Phase 7A-RBAC) is ordered by the whole row's text.
    const order = cols.includes('id') ? '"id"' : `row(${cols.map((k) => `"${k}"`).join(', ')})::text`;
    const r = await c.query(`SELECT md5(string_agg(md5(row(${cols.map((k) => `"${k}"`).join(', ')})::text), '' ORDER BY ${order})) AS h, count(*)::int AS n FROM "${t}"`);
    out[t] = { count: r.rows[0].n, md5: r.rows[0].h };
  }
  return out;
}
async function existingColumns(c, tables) {
  const out = {};
  for (const t of tables) out[t] = (await c.query(`SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 ORDER BY 1`, [t])).rows.map((r) => r.column_name);
  return out;
}

/** Existing tables the migration touches or defines objects on (to lock before the in-transaction preflight). */
async function tablesToLock(c, m) {
  const names = new Set([...(m.touches ?? []), ...(m.objects.tables ?? []), ...(m.objects.columns ?? []).map(([t]) => t), ...(m.objects.constraints ?? []).map(([t]) => t), ...(m.lockTables ?? [])]);
  const out = [];
  for (const t of [...names].sort()) {
    if ((await c.query(`SELECT 1 FROM pg_class WHERE relname = $1 AND relkind IN ('r','p') AND relnamespace = current_schema()::regnamespace`, [t])).rowCount) out.push(t);
  }
  return out;
}

// ── History (_prisma_migrations) ────────────────────────────────────────────
async function historyTable(c) {
  return (await c.query(`SELECT 1 FROM pg_class WHERE relname = '_prisma_migrations' AND relnamespace = current_schema()::regnamespace`)).rowCount > 0;
}
async function historyRows(c, name) {
  return (await c.query(`SELECT id, checksum, finished_at, rolled_back_at FROM "_prisma_migrations" WHERE migration_name = $1 ORDER BY started_at`, [name])).rows;
}

// ── Executor ────────────────────────────────────────────────────────────────
/**
 * @param {object} o
 *   url, migrations: string[], localOnly, allowDb?, allowNoHistory?, env?,
 *   mode: 'apply' | 'verify' | 'recover', confirmMaintenance?,
 *   evidencePath?, testHooks? (self-test only, not reachable from the CLI:
 *   { skipPreflight?: true, beforeVerify?: async (client) => void })
 */
export async function execute(o) {
  const evidence = { tool: 'guarded-executor', version: 1, startedAt: new Date().toISOString(), mode: o.mode ?? 'apply', migrations: o.migrations, steps: [], outcome: null };
  const step = (name, data) => { evidence.steps.push({ step: name, at: new Date().toISOString(), ...data }); };
  let c = null; let locked = false;
  try {
    const env = checkEnvironmentStatic({ url: o.url, localOnly: o.localOnly, allowDb: o.allowDb, env: o.env ?? process.env });
    c = new Client({ connectionString: o.url });
    await c.connect();
    await checkEnvironmentLive(c, env.database, env.checks);
    step('ENVIRONMENT', { ok: true, checks: env.checks });

    locked = (await c.query(`SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS ok`, [LOCK_NAME])).rows[0].ok;
    if (!locked) throw new Refusal('EXECUTOR_LOCKED', { note: 'another guarded executor holds the cluster lock' });
    step('LOCK', { ok: true });

    const names = o.mode === 'recover' ? [o.recover] : o.migrations;
    if (!names?.length) throw new Refusal('NO_MIGRATIONS');
    const plan = names.map((name) => {
      const m = MANIFEST[name];
      if (!m) throw new Refusal('MANIFEST_ENTRY_MISSING', { name });
      const sql = migrationFile(name);
      const body = transactionBody(sql, name);
      const downSql = o.mode === 'recover' ? migrationFile(name, 'migration.down.sql') : null;
      return { name, m, checksum: sha256(sql), body, downBody: downSql ? transactionBody(downSql, `${name}/down`) : null, expected: expectedCatalog(name) };
    });
    step('MANIFEST', { ok: true, migrations: plan.map((p) => ({ name: p.name, checksum: p.checksum, touches: p.m.touches })) });

    const hasHistory = await historyTable(c);
    if (!hasHistory && !o.allowNoHistory) throw new Refusal('HISTORY_TABLE_MISSING', { note: 'pass --allow-no-history for a `db push` base; the run is then recorded in the evidence only' });

    const results = [];
    for (const p of plan) {
      const r = { name: p.name, checksum: p.checksum };
      results.push(r);
      // 4. History
      const rows = hasHistory ? await historyRows(c, p.name) : [];
      const applied = rows.filter((x) => x.finished_at && !x.rolled_back_at);
      if (applied.some((x) => x.checksum !== p.checksum)) throw new Refusal('MIGRATION_REWRITTEN', { name: p.name, recorded: applied.map((x) => x.checksum), file: p.checksum });
      r.history = hasHistory ? (applied.length ? 'APPLIED' : rows.length ? 'ROLLED_BACK_OR_FAILED' : 'NOT_RECORDED') : 'NO_HISTORY_TABLE';
      step('HISTORY', { name: p.name, ok: true, state: r.history });

      const before = await objectCatalog(c, p.m.objects);
      r.catalogBefore = sha256(JSON.stringify(stable(before)));

      if (o.mode === 'recover') {
        if (r.history !== 'APPLIED' && hasHistory) throw new Refusal('RECOVER_NOT_APPLIED', { name: p.name });
        const drift = catalogDiff(before, p.expected, { presentOnly: false });
        if (drift.length) throw new Refusal('RECOVER_CATALOG_DRIFT', { name: p.name, diffs: drift });
        if (o.confirmMaintenance !== p.name) throw new Refusal('MAINTENANCE_NOT_CONFIRMED', { name: p.name });
        await c.query('BEGIN');
        try {
          await c.query(`SET LOCAL lock_timeout = '5s'`);
          await c.query(`SELECT set_config('tempworks.recovery_confirmed', $1, true)`, [p.name]);
          await c.query(p.downBody);
          const after = await objectCatalog(c, p.m.objects);
          if (!allAbsent(after)) throw new Refusal('RECOVER_VERIFY_FAILED', { name: p.name, remaining: after });
          if (hasHistory) await c.query(`UPDATE "_prisma_migrations" SET rolled_back_at = now() WHERE migration_name = $1 AND finished_at IS NOT NULL AND rolled_back_at IS NULL`, [p.name]);
          await c.query('COMMIT');
        } catch (e) {
          await c.query('ROLLBACK').catch(() => {});
          if (e instanceof Refusal) throw e;
          throw new Refusal('RECOVER_REFUSED_BY_SCRIPT', { name: p.name, sqlstate: e.code, message: String(e.message).slice(0, 300) });
        }
        r.outcome = 'RECOVERED';
        step('RECOVER', { name: p.name, ok: true });
        continue;
      }

      // 5. Preflight (generic shape check + the migration's own row checks)
      const shape = catalogDiff(before, p.expected, { presentOnly: true });
      const own = o.testHooks?.skipPreflight ? [] : (p.m.preflight ? await p.m.preflight(c) : []);
      if (o.testHooks?.afterPreflight) await o.testHooks.afterPreflight(p.name);
      const blockers = [...(o.testHooks?.skipPreflight ? [] : shape.map((d) => ({ code: 'OBJECT_EXISTS_WITH_OTHER_DEFINITION', ...d }))), ...own];
      step('PREFLIGHT', { name: p.name, ok: blockers.length === 0, blockers, skippedBySelfTest: !!o.testHooks?.skipPreflight });
      if (blockers.length) throw new Refusal('PREFLIGHT_BLOCKED', { name: p.name, blockers });

      if (r.history === 'APPLIED') {
        const d = catalogDiff(before, p.expected, { presentOnly: false });
        if (d.length) throw new Refusal('APPLIED_BUT_CATALOG_DIFFERS', { name: p.name, diffs: d });
        r.outcome = 'ALREADY_APPLIED_VERIFIED';
        step('VERIFY', { name: p.name, ok: true, alreadyApplied: true });
        continue;
      }
      if (o.mode === 'verify') {
        const d = catalogDiff(before, p.expected, { presentOnly: false });
        r.outcome = d.length ? 'NOT_APPLIED' : 'PRESENT_NOT_RECORDED';
        step('VERIFY', { name: p.name, ok: true, diffs: d.length });
        continue;
      }

      // 6–8. Apply, verify, reconcile — one transaction
      const touched = p.m.touches ?? [];
      await c.query('BEGIN');
      try {
        await c.query(`SET LOCAL lock_timeout = '5s'`);
        if (hasHistory) await c.query(`LOCK TABLE "_prisma_migrations" IN SHARE ROW EXCLUSIVE MODE`);
        // L-2: hold the tables, then re-run the preflight inside the transaction.
        const lockTables = await tablesToLock(c, p.m);
        for (const t of lockTables) await c.query(`LOCK TABLE "${t}" IN SHARE ROW EXCLUSIVE MODE`);
        if (hasHistory && (await historyRows(c, p.name)).some((x) => x.finished_at && !x.rolled_back_at)) throw new Refusal('PREFLIGHT_CHANGED', { name: p.name, reason: 'recorded as applied by someone else after the preflight' });
        const again = await objectCatalog(c, p.m.objects);
        const ownAgain = o.testHooks?.skipPreflight ? [] : (p.m.preflight ? await p.m.preflight(c, { inTransaction: true }) : []);
        if (sha256(JSON.stringify(stable(again))) !== r.catalogBefore || ownAgain.length) {
          throw new Refusal('PREFLIGHT_CHANGED', { name: p.name, reason: 'the catalog or the data changed between the preflight and the locked execution', blockers: ownAgain });
        }
        r.lockedTables = lockTables.length;
        const cols = await existingColumns(c, touched);
        const rows0 = await rowsHash(c, touched, cols);
        await c.query(p.body);
        if (o.testHooks?.beforeVerify) await o.testHooks.beforeVerify(c, p.name);
        const after = await objectCatalog(c, p.m.objects);
        const d = catalogDiff(after, p.expected, { presentOnly: false });
        if (d.length) throw new Refusal('VERIFY_FAILED', { name: p.name, diffs: d });
        if (p.m.drops) {
          const gone = await objectCatalog(c, p.m.drops);
          if (!allAbsent(gone)) throw new Refusal('VERIFY_FAILED', { name: p.name, notDropped: gone });
        }
        const rows1 = await rowsHash(c, touched, cols);
        if (!same(rows0, rows1)) throw new Refusal('PRE_EXISTING_ROWS_CHANGED', { name: p.name, before: rows0, after: rows1 });
        r.rows = rows1;
        if (hasHistory) {
          await c.query(`INSERT INTO "_prisma_migrations" (id, checksum, finished_at, migration_name, logs, rolled_back_at, started_at, applied_steps_count)
                         VALUES ($1, $2, now(), $3, NULL, NULL, now(), 1)`, [randomUUID(), p.checksum, p.name]);
        }
        await c.query('COMMIT');
      } catch (e) {
        await c.query('ROLLBACK').catch(() => {});
        if (e instanceof Refusal) throw e;
        throw new Refusal('APPLY_FAILED', { name: p.name, sqlstate: e.code, message: String(e.message).slice(0, 300) });
      }
      const final = await objectCatalog(c, p.m.objects);
      if (catalogDiff(final, p.expected, { presentOnly: false }).length) throw new Refusal('POST_COMMIT_VERIFY_FAILED', { name: p.name });
      r.catalogAfter = sha256(JSON.stringify(stable(final)));
      r.outcome = 'APPLIED_VERIFIED';
      step('APPLY+VERIFY+RECONCILE', { name: p.name, ok: true, history: hasHistory ? 'RECORDED' : 'EVIDENCE_ONLY' });
    }
    evidence.results = results;
    evidence.outcome = 'OK';
  } catch (e) {
    evidence.outcome = 'REFUSED';
    evidence.refusal = e instanceof Refusal ? { code: e.code, detail: e.detail } : { code: 'INTERNAL_ERROR', detail: { message: String(e?.message ?? e).slice(0, 300) } };
    if (e?.checks) step('ENVIRONMENT', { ok: false, checks: e.checks });
  } finally {
    if (c) {
      if (locked) await c.query(`SELECT pg_advisory_unlock(hashtextextended($1, 0))`, [LOCK_NAME]).catch(() => {});
      await c.end().catch(() => {});
    }
    evidence.finishedAt = new Date().toISOString();
    if (o.evidencePath) writeFileSync(o.evidencePath, JSON.stringify(evidence, null, 2));
  }
  return evidence;
}

/** Capture the expected catalog of a migration from a database where it was applied and validated (p<N>_val_* only). */
export async function capture(url, name) {
  const db = decodeURIComponent(new URL(url).pathname.slice(1));
  if (!LOOPBACK.has(new URL(url).hostname) || !/^p[0-9]+_val_[a-z0-9_]+$/.test(db)) throw new Refusal('CAPTURE_REFUSED', { database: db });
  const c = new Client({ connectionString: url });
  await c.connect();
  try { return await objectCatalog(c, MANIFEST[name].objects); } finally { await c.end(); }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
  const flag = (n) => process.argv.includes(`--${n}`);
  const url = arg('db');
  if (!url) { console.error('usage: guarded-executor.mjs --db=<loopback url> --local-only (--migrations=a,b | --verify --migrations=a,b | --recover=<name> --confirm-maintenance=<name>) [--evidence=file.json] [--allow-no-history] [--allow-db=<name>]'); process.exit(2); }
  const mode = arg('recover') ? 'recover' : flag('verify') ? 'verify' : 'apply';
  const ev = await execute({
    url, mode, localOnly: flag('local-only'), allowDb: arg('allow-db'), allowNoHistory: flag('allow-no-history'),
    migrations: (arg('migrations') ?? '').split(',').filter(Boolean), recover: arg('recover'),
    confirmMaintenance: arg('confirm-maintenance'), evidencePath: arg('evidence'),
  });
  console.log(JSON.stringify({ outcome: ev.outcome, refusal: ev.refusal ?? null, results: (ev.results ?? []).map((r) => ({ name: r.name, outcome: r.outcome })) }, null, 2));
  process.exitCode = ev.outcome === 'OK' ? 0 : 1;
}
