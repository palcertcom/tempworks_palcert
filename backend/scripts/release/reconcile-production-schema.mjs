#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// reconcile-production-schema.mjs — doc 99. LOCAL-ONLY, guarded, single-
// transaction reconciliation of a RESTORED production copy onto the
// original-import baseline definitions, BEFORE `release-migrate upgrade`.
// Executes only the statements of the committed, reviewed spec
// (prisma/release/reconciliation/production-r1.json). Never writes
// `_prisma_migrations`; never deletes or rewrites a row except the reviewed
// column conversions; never touches roles, permissions or memberships rows.
//
//   node scripts/release/reconcile-production-schema.mjs plan  --db=<loopback url> --local-only --release-sha=<commit> [--allow-db=<name>] [--out=<plan.json>]
//   node scripts/release/reconcile-production-schema.mjs apply --db=<loopback url> --local-only --release-sha=<commit> --approve=<planSha256> [--allow-db=<name>] [--evidence=<file.json>]
//   node scripts/release/reconcile-production-schema.mjs fingerprint --db=<loopback url> --local-only [--allow-db=<name>] --out=<file.json>
//   node scripts/release/reconcile-production-schema.mjs compare --before=<fp.json> --after=<fp.json> [--out=<file.json>]
//   node scripts/release/reconcile-production-schema.mjs validate-exceptions --db=<loopback url> --local-only --release-sha=<commit> [--approve-validation=<constraint,…>] [--allow-db=<name>] [--evidence=<file.json>]
//
// Historical foreign-key exceptions (doc 100, F-1 / F-8 / F-11): for the six
// foreign keys of prisma/release/fk-validation-exceptions.json only, rows that
// reference a missing parent do not block the plan up to the approved maxima.
// The plan reports per constraint the rows, distinct missing references, rows
// without tenant and the digest of the exact violating rows (no identifier);
// these values enter planSha256. apply then adds that constraint NOT VALID
// (validated where it has no violation), writes the exception record as the
// constraint comment and its audit copy in tempworks_reconciliation, and never
// changes a row. validate-exceptions (after an approved, separate resolution
// of the historical rows) validates a constraint once it has no violation left
// and closes its record; it changes nothing while violations remain.
//
// plan     read-only (REPEATABLE READ READ ONLY): recognises the catalog state
//          (BEFORE = exactly the spec's observed differences from the baseline;
//          RECONCILED = exactly the retained production-only objects; anything
//          else = refused), runs every data check (orphans, NULLs, invalid enum
//          text, duplicate keys, sub-millisecond values, collisions after
//          truncation), records row counts, and prints planSha256.
// apply    requires --approve=<planSha256>; one transaction: lock, recompute
//          the plan (refused if the hash differs), archive the exact original
//          value of every timestamp that loses sub-millisecond digits, execute
//          the spec, verify the catalog equals the expected after-state and
//          every row count is unchanged, record the run, COMMIT. Repeatable:
//          an already reconciled database is reported ALREADY_RECONCILED and
//          left untouched. A partial state cannot be produced (single
//          transaction) and is refused if found.
// fingerprint / compare   data-integrity evidence before / after (row counts,
//          per-column and per-row hashes over a canonical projection that is
//          invariant under the reviewed conversions; exact timestamp hashes).
//
// Refusals (exit 1): the same environment guards as release-migrate
// (--local-only, NODE_ENV≠production, loopback host and server, disposable
// local database name or --allow-db, --release-sha = checked-out commit with
// unmodified release files, consistent manifest), the release lock held,
// history other than exactly the 13 historical migrations, unrecognised
// catalog state, any blocking data check, plan not approved / changed.
// ─────────────────────────────────────────────────────────────────────────────
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkEnvironmentStatic, Refusal } from '../saas/migrate/guarded-executor.mjs';
import { readCatalog } from './lib/catalog.mjs';
import { readinessModule } from './lib/readiness-check.mjs';
import { schemaDiff, canonicalJson, sha256, qi, ql, safeError } from './lib/reconciliation.mjs';
import { BACKEND, HISTORICAL_MIGRATIONS, RELEASE_MIGRATIONS, verifyManifest } from './release-manifest.mjs';
import { checkRelease, historyState, classifyHistory, RELEASE_LOCK } from './release-migrate.mjs';

const require = createRequire(join(BACKEND, 'package.json'));
const { Client } = require('pg');
export const SPEC_PATH = join(BACKEND, 'prisma', 'release', 'reconciliation', 'production-r1.json');
const BASELINE_PATH = join(BACKEND, 'prisma', 'release', 'baseline', 'original-import-catalog.json');
const EXCEPTIONS_PATH = join(BACKEND, 'prisma', 'release', 'fk-validation-exceptions.json');
/** Token for the local synthetic self-test (in-process only; the CLI cannot pass it): working tree instead of --release-sha. */
export const RECONCILE_SELFTEST = Symbol('tempworks.reconcile-selftest');

export function loadSpec(path = SPEC_PATH) {
  const raw = readFileSync(path, 'utf8');
  const spec = JSON.parse(raw);
  const baselineRaw = readFileSync(BASELINE_PATH, 'utf8');
  if (spec.kind !== 'tempworks-production-schema-reconciliation' || spec.version !== 1) throw new Refusal('SPEC_INVALID', { path });
  if (sha256(baselineRaw) !== spec.source.baselineCatalogSha256) throw new Refusal('SPEC_BASELINE_MISMATCH', { note: 'the spec was derived from another baseline catalog' });
  // Every check and operation must be identifiable without ambiguity (doc 99 §6.1).
  const dup = (ids) => [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))];
  const dupChecks = dup(spec.checks.map((k) => k.id)); const dupOps = dup(spec.operations.map((o) => o.id));
  const unnamed = spec.checks.filter((k) => !k.table || !(k.column || k.columns?.length)).map((k) => k.id);
  if (dupChecks.length || dupOps.length || unnamed.length) throw new Refusal('SPEC_INVALID', { duplicateCheckIds: dupChecks, duplicateOperationIds: dupOps, checksWithoutSubject: unnamed });
  // Doc 100: the spec is bound to the approved exceptions file (or has none).
  let exceptions = null;
  if (spec.source.fkValidationExceptionsSha256 !== undefined) {
    const exRaw = readFileSync(EXCEPTIONS_PATH, 'utf8');
    if (sha256(exRaw) !== spec.source.fkValidationExceptionsSha256) throw new Refusal('SPEC_EXCEPTIONS_MISMATCH', { note: 'prisma/release/fk-validation-exceptions.json differs from the file the spec was generated with' });
    exceptions = JSON.parse(exRaw);
    const withEx = spec.operations.filter((o) => o.exception).map((o) => o.exception.constraint).sort();
    if (withEx.join() !== exceptions.exceptions.map((e) => e.constraint).sort().join()) throw new Refusal('SPEC_EXCEPTIONS_MISMATCH', { note: 'operations with an exception differ from the approved list' });
  } else if (spec.operations.some((o) => o.exception) || spec.checks.some((k) => k.exception)) throw new Refusal('SPEC_INVALID', { note: 'exception without a bound exceptions file' });
  return { spec, specSha256: sha256(raw), baseline: JSON.parse(baselineRaw), exceptions };
}
const exceptionOf = (s, constraint) => s.exceptions?.exceptions.find((e) => e.constraint === constraint) ?? null;

/**
 * Statements in execution order (doc 99 §5). `notValid`: the approved exception
 * constraints that have violating rows in the approved plan; their operation
 * runs its NOT VALID statement instead (doc 100). Every other statement is the
 * reviewed one.
 */
export function orderedStatements(spec, notValid = new Set()) {
  const out = [];
  out.push(...spec.archive.ddl.map((sql) => ({ op: 'ARCHIVE', sql })));
  out.push(...spec.archive.inserts.map((i) => ({ op: i.operation, sql: i.sql })));
  for (const o of spec.operations) if (o.dropStatements) out.push(...o.dropStatements.map((sql) => ({ op: o.id, sql })));
  for (const phase of [3, 4, 5, 6]) for (const o of spec.operations.filter((x) => x.phase === phase)) {
    const stmts = o.exception && notValid.has(o.exception.constraint) ? o.exception.notValidStatements : o.statements;
    out.push(...stmts.map((sql) => ({ op: o.id, sql })));
  }
  return out;
}

const pathKey = (d) => `${d.path}\u0000${JSON.stringify(d.a ?? null)}\u0000${JSON.stringify(d.b ?? null)}`;
/**
 * The approved exception constraints that are NOT VALID with exactly the baseline
 * definition otherwise, and a copy of the catalog in which they read as the
 * baseline definition. Any other NOT VALID constraint is left as it is (and
 * therefore makes the state UNRECOGNISED).
 */
export function normaliseExceptions(live, spec, baseline) {
  const names = new Set(spec.operations.filter((o) => o.exception).map((o) => `${o.table}.${o.exception.constraint}`));
  const notValid = [];
  const out = { ...live, tables: { ...live.tables } };
  for (const key of names) {
    const [t, k] = key.split('.');
    const g = live.tables[t]?.constraints?.[k]; const want = baseline.tables[t]?.constraints?.[k];
    if (g && want && g === `${want} NOT VALID`) { out.tables[t] = { ...out.tables[t], constraints: { ...out.tables[t].constraints, [k]: want } }; notValid.push(k); }
  }
  return { catalog: out, notValid: notValid.sort() };
}
/** BEFORE | RECONCILED | UNRECOGNISED, with the unexplained differences (and the exception constraints found NOT VALID). */
export function recogniseState(live0, spec, baseline) {
  const { catalog: live, notValid } = normaliseExceptions(live0, spec, baseline);
  const now = schemaDiff(live, baseline);
  const set = new Set(now.map(pathKey));
  const before = spec.differencesBefore.map((d) => ({ path: d.path, a: d.observed, b: d.baseline }));
  const after = spec.differencesAfter.map((d) => ({ path: d.path, a: d.live, b: d.baseline }));
  const same = (exp) => exp.length === now.length && exp.every((d) => set.has(pathKey(d)));
  if (same(before) && !notValid.length) return { state: 'BEFORE' };
  if (same(after)) return { state: 'RECONCILED', notValid };
  const nearest = [before, after].map((exp) => {
    const e = new Set(exp.map(pathKey));
    return { unexpected: now.filter((d) => !e.has(pathKey(d))), missing: exp.filter((d) => !set.has(pathKey(d))) };
  });
  const pick = nearest[0].unexpected.length + nearest[0].missing.length <= nearest[1].unexpected.length + nearest[1].missing.length ? 0 : 1;
  return { state: 'UNRECOGNISED', comparedWith: pick ? 'after-state' : 'before-state', unexpected: nearest[pick].unexpected.slice(0, 40), missing: nearest[pick].missing.slice(0, 40), counts: { unexpected: nearest[pick].unexpected.length, missing: nearest[pick].missing.length } };
}

async function rowCounts(c) {
  const tables = (await c.query(`SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r','p') ORDER BY 1`)).rows.map((r) => r.relname);
  const out = {};
  for (const t of tables) out[t] = Number((await c.query(`SELECT count(*)::bigint AS n FROM ${qi(t)}`)).rows[0].n);
  return out;
}

async function historyGate(c) {
  const h = await historyState(c);
  if (!h.table) throw new Refusal('HISTORY_TABLE_MISSING', {});
  const cls = classifyHistory(h.rows);
  if (cls.problems.length) throw new Refusal('HISTORY_REFUSED', { problems: cls.problems });
  const missing = HISTORICAL_MIGRATIONS.filter((n) => !cls.applied[n]);
  const releaseApplied = RELEASE_MIGRATIONS.filter((n) => cls.applied[n]);
  if (missing.length) throw new Refusal('UNKNOWN_BASE_HISTORY', { missing });
  return { historical: HISTORICAL_MIGRATIONS.length, releaseApplied };
}

/**
 * State of the exception records of the given NOT VALID exception constraints
 * (doc 100, F-8): constraint comment, audit copy, the run it names, and the
 * live violating rows ⊆ the recorded rows. Read-only.
 */
export async function exceptionRecordState(c, s, notValid) {
  const R = readinessModule();
  const out = [];
  const audit = (await c.query(`SELECT to_regclass('tempworks_reconciliation.r1_fk_exceptions') IS NOT NULL AS a, to_regclass('tempworks_reconciliation.r1_runs') IS NOT NULL AS r`)).rows[0];
  for (const name of notValid) {
    const e = exceptionOf(s, name); const o = s.spec.operations.find((x) => x.exception?.constraint === name);
    const r = { constraint: name, table: e.table, ok: false, problem: null, recordedRows: null, liveRows: null };
    out.push(r);
    const com = (await c.query(`SELECT obj_description(x.oid, 'pg_constraint') AS c FROM pg_constraint x JOIN pg_class t ON t.oid = x.conrelid WHERE t.relnamespace = 'public'::regnamespace AND t.relname = $1 AND x.conname = $2`, [e.table, name])).rows[0]?.c ?? null;
    if (!com || !com.startsWith(R.FK_EXCEPTION_COMMENT_PREFIX)) { r.problem = 'record missing'; continue; }
    let rec; try { rec = JSON.parse(com.slice(R.FK_EXCEPTION_COMMENT_PREFIX.length)); } catch { r.problem = 'record not JSON'; continue; }
    if (com !== R.FK_EXCEPTION_COMMENT_PREFIX + R.canonicalJson(rec)) { r.problem = 'record not canonical'; continue; }
    const p = R.fkRecordProblem(rec, e, s.exceptions, `f:${o.after}`); if (p) { r.problem = `record: ${p}`; continue; }
    r.recordedRows = rec.rows;
    if (!audit.a || !audit.r) { r.problem = 'audit table missing'; continue; }
    const a = (await c.query(`SELECT record, record_sha256 FROM tempworks_reconciliation.r1_fk_exceptions WHERE constraint_name = $1 AND table_name = $2 AND resolved_at IS NULL`, [name, e.table])).rows;
    if (a.length !== 1 || a[0].record_sha256 !== R.fkRecordSha256(rec) || R.canonicalJson(a[0].record) !== R.canonicalJson(rec)) { r.problem = 'audit copy differs'; continue; }
    if (!(await c.query(`SELECT 1 FROM tempworks_reconciliation.r1_runs WHERE plan_sha256 = $1 AND spec_sha256 = $2`, [rec.planSha256, rec.specSha256])).rowCount) { r.problem = 'no reconciliation run with this plan'; continue; }
    const live = (await c.query(R.fkViolationRowsSql(e))).rows;
    r.liveRows = live.length;
    const known = new Set(rec.rowHashes);
    const unrecorded = live.filter((x) => !known.has(x.h)).length;
    if (unrecorded) { r.problem = `${unrecorded} unrecorded violating row(s)`; continue; }
    r.ok = true;
  }
  return out;
}

/** The plan, computed in the caller's transaction (read-only or the apply transaction). */
export async function computePlan(c, s, { database }) {
  const { spec, specSha256, baseline } = s;
  const live = await readCatalog(c);
  const rec = recogniseState(live, spec, baseline);
  const server = (await c.query(`SELECT current_setting('server_version') AS v, current_setting('TimeZone') AS tz, (SELECT setting FROM pg_settings WHERE name = 'TimeZone') AS servertz`)).rows[0];
  const plan = { tool: 'reconcile-production-schema', specId: spec.id, specSha256, database, serverVersion: server.v, state: rec.state, statementsSha256: sha256(canonicalJson(orderedStatements(spec).map((s) => s.sql))) };
  if (rec.state === 'UNRECOGNISED') return { plan, recognition: rec, planSha256: null };
  if (rec.state === 'RECONCILED') {
    plan.exceptionRecords = await exceptionRecordState(c, s, rec.notValid ?? []);
    return { plan, recognition: rec, planSha256: null };
  }
  const checks = []; const blockers = []; const sets = {};
  for (const k of spec.checks) {
    // A failing check query refuses the whole plan and names the check; no row value is
    // reported (doc 99 §6.1). In apply this runs inside the transaction, which rolls back.
    let v;
    try { v = (await c.query(k.sql)).rows[0].n; }
    catch (e) { throw new Refusal('CHECK_FAILED', { check: k.id, kind: k.kind, operation: k.operation, table: k.table, column: k.column ?? null, columns: k.columns ?? null, error: safeError(e) }); }
    const value = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v;
    checks.push({ id: k.id, kind: k.kind, expect: k.expect, value });
    const blocker = (extra = {}) => blockers.push({ id: k.id, table: k.table, column: k.column ?? null, columns: k.columns ?? null, description: k.description, value, ...extra });
    if (k.expect === 'zero' && value !== 0) blocker();
    // Doc 100 (F-1): approved historical exceptions block only above the approved maxima.
    if (k.expect === 'exception' && !(Number.isInteger(value) && value <= k.maxRows)) blocker({ reason: 'EXCEEDS_APPROVED_MAXIMUM', approvedMaximumRows: k.maxRows });
    if (k.expect === 'exception-set') {
      sets[k.exception] = value;
      if (!(value && value.rows <= k.maxRows && value.missingKeys <= k.maxMissingKeys)) blocker({ reason: 'EXCEEDS_APPROVED_MAXIMUM', approvedMaximumRows: k.maxRows, approvedMaximumMissingParents: k.maxMissingKeys });
    }
  }
  plan.exceptions = [];
  for (const o of spec.operations.filter((x) => x.exception)) {
    const set = sets[o.exception.constraint]; const count = checks.find((k) => spec.checks.find((x) => x.id === k.id)?.exception === o.exception.constraint && k.expect === 'exception')?.value;
    if (!set || set.rows !== count) blockers.push({ id: `${o.id}/exception`, table: o.table, column: null, columns: null, description: `${o.exception.constraint}: orphan count and violation set disagree`, value: { count, set: set?.rows ?? null }, reason: 'EXCEPTION_SET_INCONSISTENT' });
    plan.exceptions.push({ constraint: o.exception.constraint, operation: o.id, table: o.table, approval: o.exception.approval, maxRows: o.exception.maxRows, maxMissingKeys: o.exception.maxMissingKeys,
      rows: set?.rows ?? null, missingKeys: set?.missingKeys ?? null, rowsWithoutTenant: set?.rowsWithoutTenant ?? null, setDigest: set?.setDigest ?? null,
      action: set?.rows > 0 ? 'ADD NOT VALID + exception record (pending validation)' : 'ADD (validated)' });
  }
  const notValid = new Set(plan.exceptions.filter((x) => x.rows > 0).map((x) => x.constraint));
  plan.statementsSha256 = sha256(canonicalJson(orderedStatements(spec, notValid).map((x) => x.sql)));
  plan.checks = checks; plan.blockers = blockers; plan.rowCounts = await rowCounts(c);
  plan.precision = Object.fromEntries(checks.filter((k) => k.kind === 'sub-millisecond').map((k) => [k.id.split('/')[0], k.value]));
  return { plan, recognition: rec, planSha256: sha256(canonicalJson(plan)), notValid, info: { sessionTimeZone: server.tz } };
}

async function guarded(o, readOnly, fn, { releaseRequired = true } = {}) {
  const env = checkEnvironmentStatic({ url: o.url, localOnly: o.localOnly, allowDb: o.allowDb, env: o.env ?? process.env });
  let rel;
  if (!releaseRequired) rel = { releaseSha: null, mode: 'read-only fingerprint' };
  else if (o.selftest === RECONCILE_SELFTEST) {
    const m = verifyManifest();
    if (m.length) throw new Refusal('MANIFEST_INCONSISTENT', { differences: m });
    rel = { releaseSha: null, mode: 'local synthetic self-test (working tree)' };
  } else rel = checkRelease(o.releaseSha);
  const c = new Client({ connectionString: o.url }); await c.connect();
  try {
    const r = (await c.query(`SELECT current_database() AS db, host(inet_server_addr()) AS addr, current_setting('server_version_num')::int AS v`)).rows[0];
    if (r.db !== env.database) throw new Refusal('CONNECTED_DATABASE_MISMATCH', { database: r.db });
    if (!(r.addr === null || ['127.0.0.1', '::1'].includes(r.addr))) throw new Refusal('NON_LOOPBACK_SERVER', {});
    if (r.v < 140000) throw new Refusal('SERVER_TOO_OLD', { serverVersionNum: r.v });
    if (!readOnly) {
      const ok = (await c.query(`SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS ok`, [RELEASE_LOCK])).rows[0].ok;
      if (!ok) throw new Refusal('RELEASE_LOCKED', { note: 'another release-migrate / reconciliation run holds the database lock' });
    }
    return await fn(c, env, rel);
  } finally {
    await c.query('SELECT pg_advisory_unlock_all()').catch(() => {});
    await c.end().catch(() => {});
  }
}

export async function plan(o) {
  const s = loadSpec(o.specPath);
  return guarded(o, true, async (c, env, rel) => {
    await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    try {
      const history = await historyGate(c);
      if (history.releaseApplied.length) throw new Refusal('RELEASE_MIGRATIONS_ALREADY_APPLIED', { applied: history.releaseApplied, note: 'reconciliation precedes release-migrate upgrade' });
      const p = await computePlan(c, s, env);
      if (p.recognition.state === 'UNRECOGNISED') throw new Refusal('CATALOG_STATE_UNRECOGNISED', p.recognition);
      const bad = (p.plan.exceptionRecords ?? []).filter((r) => !r.ok);
      if (bad.length) throw new Refusal('EXCEPTION_RECORD_INVALID', { records: bad });
      return { outcome: p.recognition.state === 'RECONCILED' ? 'ALREADY_RECONCILED' : (p.plan.blockers.length ? 'BLOCKED' : 'PLANNED'), releaseSha: rel.releaseSha, history, planSha256: p.planSha256, plan: p.plan, info: p.info };
    } finally { await c.query('ROLLBACK').catch(() => {}); }
  });
}

export async function apply(o) {
  const s = loadSpec(o.specPath);
  if (!/^[0-9a-f]{64}$/.test(o.approve ?? '')) throw new Refusal('APPROVAL_REQUIRED', { note: 'run plan, review it, then pass --approve=<planSha256>' });
  return guarded(o, false, async (c, env, rel) => {
    const ev = { tool: 'reconcile-production-schema', command: 'apply', specId: s.spec.id, specSha256: s.specSha256, releaseSha: rel.releaseSha, database: env.database, startedAt: new Date().toISOString(), steps: [] };
    const step = (name, data) => ev.steps.push({ step: name, at: new Date().toISOString(), ...data });
    // Recognise outside the write transaction first (idempotent re-run).
    await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    let pre;
    try {
      const history = await historyGate(c);
      step('HISTORY', { ok: true, ...history });
      pre = await computePlan(c, s, env);
      if (pre.recognition.state === 'RECONCILED') { step('STATE', { ok: true, state: 'RECONCILED' }); ev.outcome = 'ALREADY_RECONCILED'; return ev; }
      if (history.releaseApplied.length) throw new Refusal('RELEASE_MIGRATIONS_ALREADY_APPLIED', { applied: history.releaseApplied });
      if (pre.recognition.state !== 'BEFORE') throw new Refusal('CATALOG_STATE_UNRECOGNISED', pre.recognition);
    } finally { await c.query('ROLLBACK').catch(() => {}); }
    if (pre.plan.blockers.length) throw new Refusal('DATA_CHECKS_BLOCK', { blockers: pre.plan.blockers });
    if (pre.planSha256 !== o.approve) throw new Refusal('PLAN_NOT_APPROVED', { planSha256: pre.planSha256, approved: o.approve });
    step('PLAN', { ok: true, planSha256: pre.planSha256 });

    await c.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
    try {
      await c.query(`SET LOCAL TimeZone = 'UTC'`);
      await c.query(`SET LOCAL lock_timeout = '30s'`);
      for (const t of s.spec.lockTables) await c.query(`LOCK TABLE ${qi(t)} IN ACCESS EXCLUSIVE MODE`);
      step('LOCK', { ok: true, tables: s.spec.lockTables.length });
      const inTx = await computePlan(c, s, env);
      if (inTx.planSha256 !== o.approve) throw new Refusal('PLAN_CHANGED', { inTransaction: inTx.planSha256, approved: o.approve, state: inTx.recognition.state });
      step('PLAN_IN_TRANSACTION', { ok: true, planSha256: inTx.planSha256 });
      const stmts = orderedStatements(s.spec, inTx.notValid);
      for (const [i, st] of stmts.entries()) {
        try {
          await c.query(st.sql);
          if (o.selftest === RECONCILE_SELFTEST && o.testHooks?.afterStatement) await o.testHooks.afterStatement(i, c);
        } catch (e) { throw new Refusal('STATEMENT_FAILED', { index: i, op: st.op, sql: st.sql, error: safeError(e) }); }
      }
      step('EXECUTE', { ok: true, statements: stmts.length });
      // Doc 100: exception records for the constraints left NOT VALID (no row is changed).
      const records = await writeExceptionRecords(c, s, inTx, rel.releaseSha);
      step('EXCEPTIONS', { ok: true, notValid: records.map((r) => ({ constraint: r.constraint, rows: r.rows, missingKeys: r.missingKeys, rowsWithoutTenant: r.rowsWithoutTenant, setDigest: r.setDigest, recordSha256: r.recordSha256 })), validated: inTx.plan.exceptions.filter((x) => !inTx.notValid.has(x.constraint)).map((x) => x.constraint) });
      // Postconditions.
      const live = await readCatalog(c);
      const rec = recogniseState(live, s.spec, s.baseline);
      if (rec.state !== 'RECONCILED') throw new Refusal('POSTCONDITION_CATALOG', rec);
      const unvalidated = (await c.query(`SELECT x.conname FROM pg_constraint x JOIN pg_class t ON t.oid = x.conrelid WHERE t.relnamespace = 'public'::regnamespace AND NOT x.convalidated ORDER BY 1`)).rows.map((r) => r.conname);
      if (unvalidated.join() !== [...inTx.notValid].sort().join()) throw new Refusal('POSTCONDITION_UNVALIDATED_CONSTRAINTS', { unvalidated, approvedNotValid: [...inTx.notValid].sort() });
      const counts = await rowCounts(c);
      const changed = Object.keys({ ...counts, ...inTx.plan.rowCounts }).filter((t) => counts[t] !== inTx.plan.rowCounts[t]);
      if (changed.length) throw new Refusal('POSTCONDITION_ROW_COUNTS', { tables: changed });
      const arch = Object.fromEntries((await c.query(`SELECT operation, count(*)::int AS n FROM ${qi(s.spec.archive.schema)}.r1_precision_archive GROUP BY 1`)).rows.map((r) => [r.operation, r.n]));
      const archMismatch = Object.entries(inTx.plan.precision).filter(([op, n]) => (arch[op] ?? 0) !== n);
      if (archMismatch.length) throw new Refusal('POSTCONDITION_PRECISION_ARCHIVE', { mismatch: archMismatch });
      step('VERIFY', { ok: true, catalog: 'RECONCILED (equals the baseline except the retained production-only objects)', rowCounts: 'unchanged', precisionArchived: Object.values(arch).reduce((a, b) => a + b, 0) });
      await c.query(`INSERT INTO ${qi(s.spec.archive.schema)}.r1_runs (spec_sha256, plan_sha256, release_sha, evidence) VALUES ($1, $2, $3, $4)`, [s.specSha256, inTx.planSha256, rel.releaseSha, JSON.stringify({ steps: ev.steps })]);
      const recState = await exceptionRecordState(c, s, [...inTx.notValid].sort());
      if (recState.some((r) => !r.ok)) throw new Refusal('POSTCONDITION_EXCEPTION_RECORDS', { records: recState.filter((r) => !r.ok) });
      await c.query('COMMIT');
      step('COMMIT', { ok: true });
    } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; }
    await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    try {
      const after = recogniseState(await readCatalog(c), s.spec, s.baseline);
      step('RECHECK', { ok: after.state === 'RECONCILED', state: after.state });
      if (after.state !== 'RECONCILED') throw new Refusal('POSTCOMMIT_STATE', after);
    } finally { await c.query('ROLLBACK').catch(() => {}); }
    ev.outcome = 'RECONCILED'; ev.planSha256 = pre.planSha256;
    return ev;
  });
}

/** Writes the exception record (constraint comment + audit copy) of every constraint the approved plan leaves NOT VALID. */
async function writeExceptionRecords(c, s, inTx, releaseSha) {
  const R = readinessModule();
  const out = [];
  for (const x of inTx.plan.exceptions.filter((y) => inTx.notValid.has(y.constraint))) {
    const e = exceptionOf(s, x.constraint); const o = s.spec.operations.find((y) => y.exception?.constraint === x.constraint);
    const rows = (await c.query(R.fkViolationRowsSql(e))).rows;
    const hashes = rows.map((r) => r.h).sort();
    const record = { format: R.FK_EXCEPTION_FORMAT, constraint: e.constraint, table: e.table, column: e.column, refTable: e.refTable, definitionSha256: o.exception.definitionSha256,
      approval: s.exceptions.approval.reference, releaseSha, specSha256: s.specSha256, planSha256: inTx.planSha256,
      rows: hashes.length, missingKeys: new Set(rows.map((r) => r.k)).size, rowsWithoutTenant: rows.filter((r) => r.nt).length, setDigest: R.fkSetDigest(hashes), rowHashes: hashes };
    if (record.rows !== x.rows || record.missingKeys !== x.missingKeys || record.rowsWithoutTenant !== x.rowsWithoutTenant || record.setDigest !== x.setDigest) throw new Refusal('POSTCONDITION_EXCEPTION_SET', { constraint: e.constraint, note: 'the violating rows differ from the approved plan' });
    const problem = R.fkRecordProblem(record, e, s.exceptions, `f:${o.after}`);
    if (problem) throw new Refusal('POSTCONDITION_EXCEPTION_SET', { constraint: e.constraint, problem });
    await c.query(`COMMENT ON CONSTRAINT ${qi(e.constraint)} ON ${qi(e.table)} IS ${ql(R.FK_EXCEPTION_COMMENT_PREFIX + R.canonicalJson(record))}`);
    const recordSha256 = R.fkRecordSha256(record);
    await c.query(`INSERT INTO tempworks_reconciliation.r1_fk_exceptions (constraint_name, table_name, plan_sha256, record, record_sha256) VALUES ($1, $2, $3, $4, $5)`, [e.constraint, e.table, inTx.planSha256, JSON.stringify(record), recordSha256]);
    out.push({ constraint: e.constraint, rows: record.rows, missingKeys: record.missingKeys, rowsWithoutTenant: record.rowsWithoutTenant, setDigest: record.setDigest, recordSha256 });
  }
  return out;
}

/**
 * Guarded validation after an approved resolution of the historical rows (doc 100 §8).
 * Per approved exception constraint that is NOT VALID: its record must be intact; with
 * violating rows left nothing changes (PENDING); with none it is READY_TO_VALIDATE, and
 * only the constraints named in --approve-validation are validated
 * (ALTER TABLE … VALIDATE CONSTRAINT), their comment removed and the audit copy closed.
 * One transaction; never changes a row.
 */
export async function validateExceptions(o) {
  const s = loadSpec(o.specPath);
  if (!s.exceptions) throw new Refusal('NO_EXCEPTIONS', {});
  const approve = new Set(String(o.approveValidation ?? '').split(',').map((x) => x.trim()).filter(Boolean));
  const unknown = [...approve].filter((n) => !exceptionOf(s, n));
  if (unknown.length) throw new Refusal('UNKNOWN_CONSTRAINT', { unknown });
  return guarded(o, false, async (c, env, rel) => {
    const ev = { tool: 'reconcile-production-schema', command: 'validate-exceptions', releaseSha: rel.releaseSha, database: env.database, startedAt: new Date().toISOString(), results: [] };
    await c.query('BEGIN');
    try {
      await c.query(`SET LOCAL lock_timeout = '30s'`);
      for (const e of s.exceptions.exceptions) {
        const st = (await c.query(`SELECT x.convalidated FROM pg_constraint x JOIN pg_class t ON t.oid = x.conrelid WHERE t.relnamespace = 'public'::regnamespace AND t.relname = $1 AND x.conname = $2`, [e.table, e.constraint])).rows[0];
        if (!st) { ev.results.push({ constraint: e.constraint, outcome: 'MISSING' }); continue; }
        if (st.convalidated) { ev.results.push({ constraint: e.constraint, outcome: 'VALIDATED_ALREADY' }); continue; }
        const [state] = await exceptionRecordState(c, s, [e.constraint]);
        if (!state.ok) throw new Refusal('EXCEPTION_RECORD_INVALID', { records: [state] });
        if (state.liveRows > 0) { ev.results.push({ constraint: e.constraint, outcome: 'PENDING', remainingRows: state.liveRows, recordedRows: state.recordedRows }); continue; }
        if (!approve.has(e.constraint)) { ev.results.push({ constraint: e.constraint, outcome: 'READY_TO_VALIDATE', note: 'no violation left; pass --approve-validation=' + e.constraint }); continue; }
        await c.query(`ALTER TABLE ${qi(e.table)} VALIDATE CONSTRAINT ${qi(e.constraint)}`);
        await c.query(`COMMENT ON CONSTRAINT ${qi(e.constraint)} ON ${qi(e.table)} IS NULL`);
        const u = await c.query(`UPDATE tempworks_reconciliation.r1_fk_exceptions SET resolved_at = now(), resolution = $3 WHERE constraint_name = $1 AND table_name = $2 AND resolved_at IS NULL`, [e.constraint, e.table, JSON.stringify({ outcome: 'VALIDATED', releaseSha: rel.releaseSha, tool: 'validate-exceptions' })]);
        if (u.rowCount !== 1) throw new Refusal('AUDIT_CLOSE_FAILED', { constraint: e.constraint });
        ev.results.push({ constraint: e.constraint, outcome: 'VALIDATED' });
      }
      await c.query('COMMIT');
    } catch (err) { await c.query('ROLLBACK').catch(() => {}); throw err; }
    ev.outcome = ev.results.some((r) => r.outcome === 'VALIDATED') ? 'VALIDATED' : 'NO_CHANGE';
    return ev;
  });
}

// ── fingerprint / compare ───────────────────────────────────────────────────
const TS = /^timestamp/;
export function canon(col, type) {
  const c = qi(col);
  if (/with time zone$/.test(type)) return `CASE WHEN ${c} IS NULL THEN NULL WHEN isfinite(${c}) THEN to_char(date_trunc('milliseconds', ${c} AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS.MS') ELSE ${c}::text END`;
  if (TS.test(type)) return `CASE WHEN ${c} IS NULL THEN NULL WHEN isfinite(${c}) THEN to_char(date_trunc('milliseconds', ${c}), 'YYYY-MM-DD"T"HH24:MI:SS.MS') ELSE ${c}::text END`;
  return `${c}::text`;
}
export async function fingerprint(o) {
  return guarded(o, true, async (c, env) => {
    await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    try {
      await c.query(`SET LOCAL TimeZone = 'UTC'`);
      const out = { tool: 'reconcile-production-schema', command: 'fingerprint', database: env.database, takenAt: new Date().toISOString(), tables: {}, archive: null };
      const tables = (await c.query(`SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r','p') AND relname <> '_prisma_migrations' ORDER BY 1`)).rows.map((r) => r.relname);
      for (const t of tables) {
        const cols = (await c.query(`SELECT attname AS n, format_type(atttypid, atttypmod) AS type FROM pg_attribute WHERE attrelid = ('public.' || quote_ident($1))::regclass AND attnum > 0 AND NOT attisdropped ORDER BY attname`, [t])).rows;
        const chunks = []; for (let i = 0; i < cols.length; i += 50) chunks.push(`jsonb_build_array(${cols.slice(i, i + 50).map((k) => canon(k.n, k.type)).join(', ')})`);
        const row = `(${chunks.join(' || ')})::text`;
        const r = (await c.query(`SELECT count(*)::bigint AS n, md5(coalesce(string_agg(h, '' ORDER BY h), '')) AS rows FROM (SELECT md5(${row}) AS h FROM ${qi(t)}) s`)).rows[0];
        const columns = {};
        for (const k of cols) {
          const x = canon(k.n, k.type);
          // exact = full-precision UTC wall clock, the same text for timestamp and timestamptz.
          const exact = /with time zone$/.test(k.type) ? `(${qi(k.n)} AT TIME ZONE 'UTC')::text` : `${qi(k.n)}::text`;
          const q = TS.test(k.type)
            ? `SELECT md5(coalesce(string_agg(coalesce(md5(v), '-'), '' ORDER BY coalesce(md5(v), '-')), '')) AS h, md5(coalesce(string_agg(coalesce(md5(e), '-'), '' ORDER BY coalesce(md5(e), '-')), '')) AS exact,
                      count(*) FILTER (WHERE x IS NOT NULL AND isfinite(x) AND x <> date_trunc('milliseconds', x))::bigint AS sub FROM (SELECT ${x} AS v, ${exact} AS e, ${qi(k.n)} AS x FROM ${qi(t)}) s`
            : `SELECT md5(coalesce(string_agg(coalesce(md5(v), '-'), '' ORDER BY coalesce(md5(v), '-')), '')) AS h FROM (SELECT ${x} AS v FROM ${qi(t)}) s`;
          const v = (await c.query(q)).rows[0];
          columns[k.n] = TS.test(k.type) ? { type: k.type, hash: v.h, exact: v.exact, subMillisecond: Number(v.sub) } : { type: k.type, hash: v.h };
        }
        out.tables[t] = { rows: Number(r.n), rowHash: r.rows, columnSet: sha256(cols.map((k) => k.n).join(',')), columns };
      }
      const hasArchive = (await c.query(`SELECT to_regclass('tempworks_reconciliation.r1_precision_archive') IS NOT NULL AS h`)).rows[0].h;
      if (hasArchive) out.archive = Object.fromEntries((await c.query(`SELECT table_name || '.' || column_name AS k, count(*)::int AS n FROM tempworks_reconciliation.r1_precision_archive GROUP BY 1 ORDER BY 1`)).rows.map((r) => [r.k, r.n]));
      return out;
    } finally { await c.query('ROLLBACK').catch(() => {}); }
  }, { releaseRequired: false });
}

/**
 * Every table and column of `before` must be in `after` with the same row
 * count and canonical hashes (row hash when the column sets are equal).
 * Exact timestamp hashes may differ only where `before` had sub-millisecond
 * values and `after` archived exactly that many originals.
 */
export function compareFingerprints(before, after, { allowChanged = [] } = {}) {
  const diffs = []; const precision = [];
  for (const [t, b] of Object.entries(before.tables)) {
    const a = after.tables[t];
    if (!a) { diffs.push({ table: t, code: 'TABLE_MISSING' }); continue; }
    const allowed = allowChanged.includes(t);
    const push = (d) => diffs.push({ ...d, allowed });
    if (a.rows !== b.rows) push({ table: t, code: 'ROW_COUNT', before: b.rows, after: a.rows });
    if (a.columnSet === b.columnSet && a.rowHash !== b.rowHash) push({ table: t, code: 'ROW_HASH' });
    for (const [k, bc] of Object.entries(b.columns)) {
      const ac = a.columns[k];
      if (!ac) { push({ table: t, column: k, code: 'COLUMN_MISSING' }); continue; }
      if (ac.hash !== bc.hash) push({ table: t, column: k, code: 'COLUMN_VALUES', beforeType: bc.type, afterType: ac.type });
      if (bc.exact !== undefined && ac.exact !== undefined && bc.exact !== ac.exact) {
        const archived = after.archive?.[`${t}.${k}`] ?? 0;
        const ok = bc.subMillisecond > 0 && archived === bc.subMillisecond && ac.subMillisecond === 0;
        precision.push({ table: t, column: k, subMillisecondBefore: bc.subMillisecond, archived, ok });
        if (!ok) push({ table: t, column: k, code: 'EXACT_TIMESTAMPS_CHANGED_WITHOUT_ARCHIVE', subMillisecondBefore: bc.subMillisecond, archived });
      }
    }
  }
  const blocking = diffs.filter((d) => !d.allowed);
  return { outcome: blocking.length ? 'DIFFERENT' : 'IDENTICAL', tablesCompared: Object.keys(before.tables).length, differences: diffs, precision };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [command] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
  const common = { url: arg('db'), localOnly: process.argv.includes('--local-only'), releaseSha: arg('release-sha'), allowDb: arg('allow-db') };
  const usage = () => { console.error('usage: reconcile-production-schema.mjs (plan|apply|fingerprint|compare|validate-exceptions) — see the header of this file'); process.exit(2); };
  if (!['plan', 'apply', 'fingerprint', 'compare', 'validate-exceptions'].includes(command)) usage();
  let result; let code = 0;
  try {
    if (command === 'compare') {
      if (!arg('before') || !arg('after')) usage();
      result = compareFingerprints(JSON.parse(readFileSync(arg('before'), 'utf8')), JSON.parse(readFileSync(arg('after'), 'utf8')), { allowChanged: (arg('allow-changed') ?? '').split(',').filter(Boolean) });
      code = result.outcome === 'IDENTICAL' ? 0 : 1;
    } else {
      if (!common.url) usage();
      if (command === 'plan') { result = await plan(common); code = result.outcome === 'BLOCKED' ? 1 : 0; }
      if (command === 'apply') { result = await apply({ ...common, approve: arg('approve') }); code = 0; }
      if (command === 'fingerprint') { if (!arg('out')) usage(); result = await fingerprint(common); }
      if (command === 'validate-exceptions') { result = await validateExceptions({ ...common, approveValidation: arg('approve-validation') }); code = 0; }
    }
  } catch (e) {
    result = { outcome: 'REFUSED', refusal: e instanceof Refusal ? { code: e.code, detail: e.detail } : { code: 'INTERNAL_ERROR', detail: safeError(e) } };
    code = 1;
  }
  const file = arg('out') ?? arg('evidence');
  if (file) writeFileSync(file, JSON.stringify(result, null, 1) + '\n');
  const brief = command === 'fingerprint' && result.tables ? { outcome: 'OK', tables: Object.keys(result.tables).length, rows: Object.values(result.tables).reduce((a, t) => a + t.rows, 0), out: file }
    : command === 'plan' && result.plan ? { outcome: result.outcome, planSha256: result.planSha256, state: result.plan.state, blockers: result.plan.blockers ?? [], checks: result.plan.checks?.length ?? 0, precision: Object.fromEntries(Object.entries(result.plan.precision ?? {}).filter(([, n]) => n > 0)),
      exceptions: (result.plan.exceptions ?? []).map((x) => ({ constraint: x.constraint, rows: x.rows, missingParents: x.missingKeys, maxRows: x.maxRows, maxMissingParents: x.maxMissingKeys, rowsWithoutTenant: x.rowsWithoutTenant, setDigest: x.setDigest, action: x.action })),
      exceptionRecords: result.plan.exceptionRecords ?? undefined, out: file ?? null }
      : command === 'validate-exceptions' && result.results ? { outcome: result.outcome, results: result.results }
      : command === 'compare' ? { outcome: result.outcome, tablesCompared: result.tablesCompared, differences: result.differences, precision: result.precision.filter((p) => p.subMillisecondBefore > 0 || !p.ok) }
        : { outcome: result.outcome, refusal: result.refusal ?? null, planSha256: result.planSha256 ?? null, steps: (result.steps ?? []).map((s) => `${s.step}:${s.ok === false ? 'FAIL' : 'ok'}`) };
  console.log(JSON.stringify(brief, null, 2));
  process.exitCode = code;
}
