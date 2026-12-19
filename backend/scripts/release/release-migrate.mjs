#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// release-migrate.mjs — Phase 7A (L-2 / P7-MIG-01): the LOCAL release
// migration tool. The ONLY supported way to create or upgrade a TempWorks
// schema from this release on. The application never migrates (it only runs
// a read-only readiness check at start-up), and `prisma migrate deploy` is
// not a supported path (doc 69 §why).
//
//   node scripts/release/release-migrate.mjs <command> --db=<loopback url> --local-only \
//        --release-sha=<40-hex commit> [--allow-db=<name>] [--evidence=<file.json>]
//
//   status    read-only: environment, approved manifest, history, readiness
//   install   EMPTY database only: original-import baseline (schema +
//             reference data) in one transaction, verified against the
//             committed baseline catalog BEFORE the 13 historical migrations
//             are recorded (logs = verified-baseline marker); then every
//             release migration through the guarded executor
//   upgrade   a database that already has the 13 historical migrations
//             recorded with the approved checksums: plan (read-only
//             preflight of every pending migration), then every pending
//             release migration through the guarded executor, in the
//             approved order, each in its own verified transaction
//   verify    read-only: every release migration verified against its
//             expected catalog; full readiness against expected-schema.json
//
// Pending validation (doc 100, F-9): readiness can be ready while approved
// historical foreign-key exceptions are still NOT VALID. The outcome is then
// OK_PENDING_VALIDATION — never OK — and only when the operator acknowledges
// the actual count with --expect-pending-validation=<n>; otherwise the run is
// refused (UNEXPECTED_PENDING_VALIDATION). A count given while nothing is
// pending is refused as well. There is no other way to accept it.
//
// Refusals (exit 1, evidence written): not --local-only; NODE_ENV=production;
// non-loopback host; a database name that is not a disposable local name
// (p<N>_val_*, tw_local_*) or exactly --allow-db (never containing "prod");
// --release-sha missing / not the checked-out commit / tracked migration or
// tool files modified; approved manifest inconsistent with the files; the
// release lock held by another run; install on a non-empty database; upgrade
// on a database whose history is unknown or rewritten; any executor refusal.
//
// LOCAL ONLY. Running it against staging or production is a separately
// authorised operation (Phase 7B / 7C, docs 74 / 75) and is not done here.
// ─────────────────────────────────────────────────────────────────────────────
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execute, checkEnvironmentStatic, Refusal } from '../saas/migrate/guarded-executor.mjs';
import { readCatalog, catalogHash, diffCatalogs } from './lib/catalog.mjs';
import { BACKEND, HISTORICAL_MIGRATIONS, RELEASE_MIGRATIONS, verifyManifest, migrationChecksum } from './release-manifest.mjs';
import { MIGRATION_POSTCONDITIONS } from '../../test/security/fixture/postconditions.mjs';

const require = createRequire(join(BACKEND, 'package.json'));
const { Client } = require('pg');
const REPO = join(BACKEND, '..');
export const RELEASE_LOCK = 'tempworks.release-migrate';
/** Token for the local security fixture build (in-process only; the CLI cannot pass it). */
export const FIXTURE_BUILD = Symbol('tempworks.local-security-fixture-build');
const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const BASE = join(BACKEND, 'prisma', 'release');
export const BASELINE_MARKER = (schemaSha) => `tempworks:baseline-verified:${schemaSha}`;
const TRACKED = ['backend/prisma', 'backend/scripts/release', 'backend/scripts/saas/migrate', 'backend/src/schema'];

// Prisma's own history table definition (identical to what `prisma migrate` creates).
const HISTORY_DDL = `CREATE TABLE "_prisma_migrations" (
  "id"                  VARCHAR(36) PRIMARY KEY NOT NULL,
  "checksum"            VARCHAR(64) NOT NULL,
  "finished_at"         TIMESTAMPTZ,
  "migration_name"      VARCHAR(255) NOT NULL,
  "logs"                TEXT,
  "rolled_back_at"      TIMESTAMPTZ,
  "started_at"          TIMESTAMPTZ NOT NULL DEFAULT now(),
  "applied_steps_count" INTEGER NOT NULL DEFAULT 0
)`;

export function checkRelease(releaseSha) {
  if (!/^[0-9a-f]{40}$/.test(releaseSha ?? '')) throw new Refusal('RELEASE_SHA_REQUIRED', { note: 'pass --release-sha=<full 40-hex commit of the release>' });
  const head = spawnSync('git', ['-C', REPO, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
  if (head.status !== 0) throw new Refusal('RELEASE_SHA_UNVERIFIABLE', { note: 'not a git checkout' });
  if (head.stdout.trim() !== releaseSha) throw new Refusal('RELEASE_SHA_MISMATCH', { checkedOut: head.stdout.trim(), requested: releaseSha });
  const dirty = spawnSync('git', ['-C', REPO, 'status', '--porcelain', '--untracked-files=all', '--', ...TRACKED], { encoding: 'utf8' });
  const changed = dirty.stdout.split('\n').filter(Boolean);
  if (changed.length) throw new Refusal('RELEASE_FILES_MODIFIED', { files: changed.map((l) => l.slice(3)).slice(0, 20) });
  const m = verifyManifest();
  if (m.length) throw new Refusal('MANIFEST_INCONSISTENT', { differences: m });
  return { releaseSha, manifest: 'consistent' };
}

async function connect(url) { const c = new Client({ connectionString: url }); await c.connect(); return c; }
async function liveChecks(c, database) {
  const r = (await c.query(`SELECT current_database() AS db, host(inet_server_addr()) AS addr, current_setting('server_version_num')::int AS v`)).rows[0];
  if (r.db !== database) throw new Refusal('CONNECTED_DATABASE_MISMATCH', { database: r.db });
  if (!(r.addr === null || ['127.0.0.1', '::1'].includes(r.addr))) throw new Refusal('NON_LOOPBACK_SERVER', {});
  if (r.v < 140000) throw new Refusal('SERVER_TOO_OLD', { serverVersionNum: r.v });
}
async function takeLock(c) {
  const ok = (await c.query(`SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS ok`, [RELEASE_LOCK])).rows[0].ok;
  if (!ok) throw new Refusal('RELEASE_LOCKED', { note: 'another release-migrate run holds the database lock' });
}
export async function historyState(c) {
  const has = (await c.query(`SELECT to_regclass('public._prisma_migrations') IS NOT NULL AS h`)).rows[0].h;
  if (!has) return { table: false, rows: [] };
  const rows = (await c.query(`SELECT migration_name AS name, checksum, finished_at IS NOT NULL AS finished, rolled_back_at IS NOT NULL AS rolled_back, logs FROM public."_prisma_migrations" ORDER BY started_at, migration_name`)).rows;
  return { table: true, rows };
}
/** Applied (finished, not rolled back) rows by name; refuses a rewritten checksum and unknown names. */
export function classifyHistory(rows) {
  const known = new Map([...HISTORICAL_MIGRATIONS, ...RELEASE_MIGRATIONS].map((n) => [n, migrationChecksum(n)]));
  const applied = {}; const problems = [];
  for (const r of rows) {
    if (!known.has(r.name)) { problems.push({ code: 'UNKNOWN_MIGRATION_IN_HISTORY', name: r.name }); continue; }
    if (r.finished && !r.rolled_back) {
      if (r.checksum !== known.get(r.name)) problems.push({ code: 'MIGRATION_REWRITTEN', name: r.name });
      else applied[r.name] = true;
    }
  }
  for (const r of rows) if (known.has(r.name) && !r.finished && !r.rolled_back && !applied[r.name]) problems.push({ code: 'FAILED_MIGRATION_UNRESOLVED', name: r.name });
  return { applied, problems };
}

async function installBaseline(url, database, step) {
  const c = await connect(url);
  try {
    await liveChecks(c, database);
    const objs = (await c.query(`SELECT count(*)::int AS n FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r','p','v','m','S')`)).rows[0].n;
    const types = (await c.query(`SELECT count(*)::int AS n FROM pg_type t WHERE t.typnamespace = 'public'::regnamespace AND t.typtype = 'e'`)).rows[0].n;
    if (objs || types) throw new Refusal('INSTALL_TARGET_NOT_EMPTY', { relations: objs, enums: types });
    const manifest = JSON.parse(readFileSync(join(BASE, 'release-manifest.json'), 'utf8'));
    const schemaSql = readFileSync(join(BASE, manifest.baseline.schemaFile), 'utf8');
    const dataSql = readFileSync(join(BASE, manifest.baseline.referenceDataFile), 'utf8');
    const expected = JSON.parse(readFileSync(join(BASE, 'baseline', 'original-import-catalog.json'), 'utf8'));
    await c.query('BEGIN');
    try {
      await c.query(`SET LOCAL lock_timeout = '5s'`);
      await c.query(schemaSql);
      await c.query(`SET LOCAL search_path = public`);
      await c.query(dataSql);
      // Postconditions BEFORE recording anything: the exact committed catalog,
      // and every declared historical postcondition.
      const got = await readCatalog(c);
      const d = diffCatalogs(expected, got);
      if (d.length) throw new Refusal('BASELINE_CATALOG_MISMATCH', { differences: d.slice(0, 20), count: d.length });
      const pcs = [];
      for (const name of HISTORICAL_MIGRATIONS) for (const pc of MIGRATION_POSTCONDITIONS[name] ?? []) {
        const ok = (await c.query(pc.sql)).rows[0]?.ok === true;
        pcs.push({ name, what: pc.what, ok });
        if (!ok) throw new Refusal('HISTORICAL_POSTCONDITION_FAILED', { name, what: pc.what });
      }
      await c.query(HISTORY_DDL);
      const marker = BASELINE_MARKER(manifest.baseline.schemaFileSha256);
      for (const name of HISTORICAL_MIGRATIONS) {
        await c.query(`INSERT INTO public."_prisma_migrations" (id, checksum, finished_at, migration_name, logs, started_at, applied_steps_count) VALUES ($1, $2, now(), $3, $4, now(), 1)`, [randomUUID(), migrationChecksum(name), name, marker]);
      }
      await c.query('COMMIT');
      step('BASELINE', { ok: true, catalogSha256: catalogHash(got), postconditions: pcs, recordedHistorical: HISTORICAL_MIGRATIONS.length, marker });
    } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; }
  } finally { await c.end().catch(() => {}); }
}

/** Readiness evidence step: failures, and the pending validations (never reported as validated). */
function readinessStep(rd) {
  return { ok: rd.ready, fullyValidated: rd.fullyValidated, failures: rd.failures.slice(0, 50), failureCount: rd.failures.length,
    validationPending: rd.validationPending.map((p) => ({ constraint: p.constraint, table: p.table, validated: false, approval: p.approval, recordedRows: p.recordedRows, liveRows: p.liveRows, recordedMissingParents: p.recordedMissingKeys, liveMissingParents: p.liveMissingKeys, liveRowsWithoutTenant: p.liveRowsWithoutTenant, setDigest: p.setDigest, planSha256: p.planSha256, modifiableByCurrentRole: p.modifiableByCurrentRole })) };
}
/** OK only when fully validated and nothing was acknowledged; OK_PENDING_VALIDATION only with the exact acknowledged count. */
function pendingOutcome(rd, expected) {
  const n = rd.validationPending.length;
  const ack = expected === undefined || expected === null || expected === '' ? null : Number(expected);
  if (ack !== null && !(Number.isInteger(ack) && ack >= 0)) throw new Refusal('UNEXPECTED_PENDING_VALIDATION', { note: '--expect-pending-validation must be a whole number' });
  if (n === 0 && (ack === null || ack === 0)) return 'OK';
  if (n > 0 && ack === n) return 'OK_PENDING_VALIDATION';
  throw new Refusal('UNEXPECTED_PENDING_VALIDATION', { pending: n, acknowledged: ack, constraints: rd.validationPending.map((p) => p.constraint), note: n ? 'pass --expect-pending-validation=<the pending count> after reviewing the pending constraints' : 'nothing is pending; do not pass a count' });
}

export async function run(o) {
  const ev = { tool: 'release-migrate', version: 1, command: o.command, startedAt: new Date().toISOString(), steps: [], outcome: null };
  const step = (name, data) => ev.steps.push({ step: name, at: new Date().toISOString(), ...data });
  let lockConn = null;
  try {
    const env = checkEnvironmentStatic({ url: o.url, localOnly: o.localOnly, allowDb: o.allowDb, env: o.env ?? process.env });
    step('ENVIRONMENT', { ok: true, checks: env.checks });
    let rel;
    if (o.fixtureBuild === FIXTURE_BUILD) {
      // Local test fixture only (test/security/fixture/build.mjs): the same
      // path, the approved manifest verified, but no release commit — the
      // fixture is built from a working tree. Not reachable from the CLI.
      const m = verifyManifest();
      if (m.length) throw new Refusal('MANIFEST_INCONSISTENT', { differences: m });
      rel = { releaseSha: null, manifest: 'consistent', mode: 'local test fixture (working tree)' };
    } else rel = checkRelease(o.releaseSha);
    step('RELEASE', { ok: true, ...rel });
    lockConn = await connect(o.url);
    await liveChecks(lockConn, env.database);
    const readOnly = o.command === 'status' || o.command === 'verify';
    if (!readOnly) { await takeLock(lockConn); step('LOCK', { ok: true, lock: RELEASE_LOCK }); }

    if (o.command === 'install') await installBaseline(o.url, env.database, step);

    const h = await historyState(lockConn);
    const cls = classifyHistory(h.rows);
    step('HISTORY', { ok: cls.problems.length === 0, table: h.table, applied: Object.keys(cls.applied).length, problems: cls.problems });
    if (cls.problems.length && !readOnly) throw new Refusal('HISTORY_REFUSED', { problems: cls.problems });
    const missingHistorical = HISTORICAL_MIGRATIONS.filter((n) => !cls.applied[n]);
    if (missingHistorical.length && !readOnly) throw new Refusal('UNKNOWN_BASE_HISTORY', { missing: missingHistorical, note: 'the database is not on the original-import baseline; its real history must be established first (Phase 7B read-only checklist, doc 74)' });
    const pending = RELEASE_MIGRATIONS.filter((n) => !cls.applied[n]);
    ev.pending = pending;

    if (o.command === 'status' || o.command === 'verify') {
      const v = await execute({ url: o.url, localOnly: true, allowDb: o.allowDb, mode: 'verify', migrations: [...RELEASE_MIGRATIONS], allowNoHistory: false, env: o.env ?? process.env });
      step('VERIFY', { ok: v.outcome === 'OK', results: (v.results ?? []).map((r) => ({ name: r.name, outcome: r.outcome })), refusal: v.refusal ?? null });
      const { checkReadiness } = await import('./lib/readiness-check.mjs');
      const rd = await checkReadiness(lockConn);
      step('READINESS', readinessStep(rd));
      if (o.command === 'status') { ev.outcome = 'OK'; return ev; }
      ev.outcome = v.outcome === 'OK' && rd.ready ? pendingOutcome(rd, o.expectPendingValidation) : 'NOT_READY';
      return ev;
    }

    // install / upgrade: the acknowledged pending-validation count (doc 100, F-9) is
    // checked BEFORE anything is applied: a missing or wrong count refuses with no change.
    const unvalidated = (await lockConn.query(`SELECT x.conname FROM pg_constraint x JOIN pg_class t ON t.oid = x.conrelid WHERE t.relnamespace = 'public'::regnamespace AND NOT x.convalidated ORDER BY 1`)).rows.map((r) => r.conname);
    pendingOutcome({ validationPending: unvalidated.map((constraint) => ({ constraint })) }, o.expectPendingValidation);
    step('PENDING_VALIDATION_PREFLIGHT', { ok: true, unvalidatedConstraints: unvalidated.length, acknowledged: o.expectPendingValidation ?? null });
    // install / upgrade: plan, then apply in the approved order.
    if (!pending.length) { step('APPLY', { ok: true, note: 'nothing pending' }); }
    else {
      const ex = await execute({ url: o.url, localOnly: true, allowDb: o.allowDb, mode: 'apply', migrations: pending, env: o.env ?? process.env, testHooks: o.testHooks });
      step('APPLY', { ok: ex.outcome === 'OK', results: (ex.results ?? []).map((r) => ({ name: r.name, outcome: r.outcome, lockedTables: r.lockedTables })), refusal: ex.refusal ?? null, executorSteps: ex.steps.length });
      if (ex.outcome !== 'OK') throw new Refusal('APPLY_REFUSED', ex.refusal ?? {});
    }
    const after = classifyHistory((await historyState(lockConn)).rows);
    const notApplied = RELEASE_MIGRATIONS.filter((n) => !after.applied[n]);
    if (notApplied.length || after.problems.length) throw new Refusal('RECONCILE_FAILED', { notApplied, problems: after.problems });
    const { checkReadiness } = await import('./lib/readiness-check.mjs');
    const rd = await checkReadiness(lockConn);
    step('READINESS', readinessStep(rd));
    if (!rd.ready) throw new Refusal('NOT_READY_AFTER_MIGRATION', { failures: rd.failures.slice(0, 20) });
    ev.outcome = pendingOutcome(rd, o.expectPendingValidation);
  } catch (e) {
    ev.outcome = 'REFUSED';
    ev.refusal = e instanceof Refusal ? { code: e.code, detail: e.detail } : { code: 'INTERNAL_ERROR', detail: { message: String(e?.message ?? e).slice(0, 400) } };
  } finally {
    if (lockConn) {
      await lockConn.query(`SELECT pg_advisory_unlock_all()`).catch(() => {});
      await lockConn.end().catch(() => {});
    }
    ev.finishedAt = new Date().toISOString();
    if (o.evidencePath) writeFileSync(o.evidencePath, JSON.stringify(ev, null, 2));
  }
  return ev;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [command] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
  if (!['status', 'install', 'upgrade', 'verify'].includes(command) || !arg('db')) {
    console.error('usage: release-migrate.mjs (status|install|upgrade|verify) --db=<loopback url> --local-only --release-sha=<commit> [--allow-db=<name>] [--expect-pending-validation=<n>] [--evidence=<file>]');
    process.exit(2);
  }
  const ev = await run({ command, url: arg('db'), localOnly: process.argv.includes('--local-only'), releaseSha: arg('release-sha'), allowDb: arg('allow-db'), expectPendingValidation: arg('expect-pending-validation'), evidencePath: arg('evidence') });
  const rd = ev.steps.find((s) => s.step === 'READINESS');
  console.log(JSON.stringify({ outcome: ev.outcome, refusal: ev.refusal ?? null, pending: ev.pending ?? null, fullyValidated: rd?.fullyValidated ?? null, validationPending: (rd?.validationPending ?? []).map((p) => `${p.constraint} (${p.liveRows}/${p.recordedRows} recorded rows, not validated)`), steps: ev.steps.map((s) => `${s.step}:${s.ok === false ? 'FAIL' : 'ok'}`) }, null, 2));
  process.exitCode = ev.outcome === 'OK' || ev.outcome === 'OK_PENDING_VALIDATION' ? 0 : 1;
}
