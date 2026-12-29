#!/usr/bin/env node
// Production-mode security baseline runner (Phase 1.0-R, REV-009).
//
//   cd backend && npm run build
//   node test/security/run.mjs              # fresh fixture + self-tests + suite
//   node test/security/run.mjs --keep-db    # leave the fixture instance running afterwards
//
// Steps (each must succeed; any failure ⇒ nonzero exit):
//   1. lock (no concurrent build/run), environment checks
//   2. manifest check: tests/*.test.mjs ≡ manifest.mjs
//   3. pure self-tests (classifier, reconciliation, runner process handling,
//      database-safety guards, egress guard)
//   4. fixture build on a NEW dedicated PostgreSQL instance (child inherits the lock)
//   5. live database-safety self-tests against that instance
//   6. server start; its listening sockets must be 127.0.0.1 only
//   7. node --test over the suite (own process group, timeout)
//   8. post-run qualification checks (REV-014)
//   9. reconciliation of every result against the manifest, by id
//  10. evidence; cleanup in `finally` (server group, instance, lock) — also
//      on SIGINT/SIGTERM and on unexpected exceptions
//
// Exit codes: 0 every check passed and every outcome is PASS/XFAIL/OBSERVED;
// 1 anything else; 2 a safety guard refused to run.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BACKEND_DIR, EVIDENCE_DIR, SECURITY_DIR, WORK_DIR, backendRequire, dbUrl, ensureDirs, readEnvFile, sanitize } from './lib/paths.mjs';
import { APPROVED_DATABASES, SafetyError, assertCleanShellEnvironment, assertSafeChildEnv, scrubPgEnvironment, verifyLiveDatabase } from './lib/safety.mjs';
import { CHILD_HOME, EGRESS_LOG, GUARD, PILOT_FLAGS, startServer, stopAllServers } from './lib/server.mjs';
import { acquireLock } from './lib/lock.mjs';
import { stopInstance } from './lib/pg-instance.mjs';
import { runNodeTests } from './lib/run-node-tests.mjs';
import { scanTests, diffManifest } from './lib/manifest.mjs';
import { evaluateRun, exitAfterCleanup, selftestVerdict } from './lib/suite.mjs';
import { distinctFindings } from './lib/reconcile.mjs';
import { MANIFEST as FULL_MANIFEST } from './manifest.mjs';
import { parseProfile, manifestForProfile } from './lib/profiles.mjs';
import { EXPECTED_FAILURES } from './expectations.mjs';

const args = new Set(process.argv.slice(2));
// Phase 7A-RBAC E1: --profile=A (explicit-grant fixture, complete suite; the
// default) or --profile=B (genuine default-role fixture, acceptance suite).
const PROFILE = parseProfile(process.argv.slice(2));
const MANIFEST = manifestForProfile(FULL_MANIFEST, PROFILE);
const PORT = Number(process.env.SECFIX_PORT || 39123);
const RESULTS_DIR = join(WORK_DIR, 'results');
const report = { startedAt: new Date().toISOString(), steps: [] };
let creds = null; let lock = null; let cleanedUp = false;

const step = (name, ok, detail) => { report.steps.push({ name, ok, ...(detail ? { detail } : {}) }); console.log(`  [${ok ? 'ok' : 'FAILED'}] ${name}${detail && !ok ? ' — ' + String(detail).slice(0, 300) : ''}`); };

function baseEnv(extra = {}) {
  return assertSafeChildEnv({ PATH: process.env.PATH, HOME: CHILD_HOME, TZ: 'UTC', LANG: 'C.UTF-8', NODE_OPTIONS: `--require ${GUARD}`, SECFIX_EGRESS_LOG: EGRESS_LOG, ...extra });
}

// Cleanup touches ONLY resources owned by this execution (REV-015):
// - servers and node test groups started by this process (in-process sets);
// - the fixture instance, and only while this process still holds the lock
//   it acquired itself (verified against the lock file's token);
// - the lock, and only if it still carries this process's token.
// A process that failed to acquire the lock owns nothing and cleans nothing.
// Every cleanup failure is recorded and makes the run fail.
async function cleanup(reason) {
  if (cleanedUp) return report.cleanup; cleanedUp = true;
  const out = { reason, errors: [] };
  try { out.servers = await stopAllServers(); } catch (e) { out.errors.push(`servers: ${e.message}`); }
  try { out.nodeGroups = runNodeTests.active.size; for (const k of runNodeTests.active) k(); } catch (e) { out.errors.push(`node groups: ${e.message}`); }
  if (!lock || lock.inherited) {
    out.instance = { stopped: false, reason: lock ? 'lock inherited, instance owned by the parent' : 'lock not acquired: this execution owns no fixture resources' };
  } else if (args.has('--keep-db')) {
    out.instance = { stopped: false, reason: '--keep-db' };
  } else if (!lock.held()) {
    out.errors.push('the fixture lock is no longer held by this execution; the instance was NOT stopped');
  } else {
    try { out.instance = stopInstance(); if (out.instance.exit && out.instance.exit !== 0) out.errors.push(`instance stop exit ${out.instance.exit}`); } catch (e) { out.errors.push(`instance: ${e.message}`); }
  }
  if (lock && !lock.inherited) {
    const r = lock.release(); out.lock = r;
    if (r.error) out.errors.push(`lock: ${r.error}`);
  }
  report.cleanup = out;
  for (const e of out.errors) console.error(`  CLEANUP FAILED: ${e}`);
  return out;
}

for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, async () => { console.error(`\nreceived ${sig}: cleaning up`); await cleanup(sig); process.exit(1); });
}

const HISTORY_KEEP = 20;
function archivePreviousEvidence() {
  const entries = readdirSync(EVIDENCE_DIR).filter((f) => f !== 'history' && !/^run\d|^phase1-0-/.test(f));
  if (entries.length) {
    let tag = 'unknown-exitunknown';
    try {
      const prev = JSON.parse(readFileSync(join(EVIDENCE_DIR, 'runner-report.json'), 'utf8'));
      tag = `${String(prev.startedAt ?? 'unknown').replace(/[^0-9A-Za-z]/g, '')}-exit${prev.exitCode ?? 'unknown'}`;
    } catch { tag = `${Date.now()}-incomplete`; }
    const dest = join(EVIDENCE_DIR, 'history', tag);
    mkdirSync(dest, { recursive: true });
    for (const f of entries) renameSync(join(EVIDENCE_DIR, f), join(dest, f));
  }
  const hist = join(EVIDENCE_DIR, 'history');
  if (existsSync(hist)) {
    const runs = readdirSync(hist).sort();
    for (const old of runs.slice(0, Math.max(0, runs.length - HISTORY_KEEP))) rmSync(join(hist, old), { recursive: true, force: true });
  }
}

async function selftests(label, files, extraEnv = {}, { minPass = 1 } = {}) {
  const r = await runNodeTests({ files, cwd: BACKEND_DIR, env: baseEnv({ SECFIX_SELFTEST: '1', SECFIX_EGRESS_ROLE: 'selftest', ...extraEnv }), timeoutMs: 5 * 60_000 });
  // Phase 7A (E4): skipped / todo / cancelled self-tests fail the step too.
  const v = selftestVerdict(r);
  const res = { exit: r.status, signal: r.signal, timedOut: r.timedOut, error: r.error, pass: v.pass, fail: v.fail, skipped: v.skipped, todo: v.todo, cancelled: v.cancelled };
  writeFileSync(join(EVIDENCE_DIR, `selftest-${label}.txt`), sanitize(`${r.stdout}\n${r.stderr}`, creds));
  const ok = v.ok && v.pass >= minPass;
  step(`self-tests (${label}): ${res.pass} pass, ${res.fail} fail${res.skipped ? `, ${res.skipped} skipped` : ''}${res.todo ? `, ${res.todo} todo` : ''}${res.cancelled ? `, ${res.cancelled} cancelled` : ''}`, ok, ok ? null : `exit ${r.status} signal ${r.signal} timeout ${r.timedOut} ${r.error ?? ''}`);
  report[`selftest_${label}`] = res;
  return ok;
}

async function main() {
  console.log('Phase 1.0-R security baseline runner');
  scrubPgEnvironment();
  assertCleanShellEnvironment();
  for (const f of PILOT_FLAGS) if (process.env[f]) throw new SafetyError(`${f} is set in the shell; the production-mode suite runs with the pilot OFF`);
  ensureDirs();
  lock = acquireLock('security suite run');
  step('exclusive fixture lock acquired', true);

  // Fresh evidence for this run. Phase 7A (E4): the previous run's evidence —
  // a failed run's included — is MOVED to evidence/history/<start>-exit<code>
  // (the newest HISTORY_KEEP runs are kept), never deleted unseen.
  archivePreviousEvidence();
  for (const p of [RESULTS_DIR, EGRESS_LOG, join(WORK_DIR, 'server.log')]) rmSync(p, { recursive: true, force: true });

  // 2. Manifest.
  const scan = scanTests();
  const drift = diffManifest(FULL_MANIFEST, scan.tests);
  const manifestOk = scan.problems.length === 0 && !drift.onlyInFiles.length && !drift.onlyInManifest.length;
  step(`manifest: ${FULL_MANIFEST.length} tests declared, ${scan.tests.length} found in tests/; RBAC profile ${PROFILE} executes ${MANIFEST.length}`, manifestOk, JSON.stringify({ problems: scan.problems, ...drift }));
  if (!manifestOk) return 1;

  // 3. Pure self-tests.
  const sel = (n) => join(SECURITY_DIR, 'selftest', n);
  if (!await selftests('pure', [sel('contract-constraints.selftest.mjs'), sel('classify.selftest.mjs'), sel('runner.selftest.mjs'), sel('db-safety.selftest.mjs'), sel('documents-bulk.selftest.mjs'), sel('dependency-compatibility.selftest.mjs'), sel('name-search.selftest.mjs'), sel('document-expiry.selftest.mjs'), sel('navigation-context.selftest.mjs'), sel('notification-subject.selftest.mjs'), sel('mutation-body-guard.selftest.mjs'), sel('confidential-locators.selftest.mjs'), sel('attendance-lock.selftest.mjs'), sel('mutation-evidence.selftest.mjs'), sel('disposable-dist.selftest.mjs'), sel('historical-orphans.selftest.mjs'), sel('dependency-overrides.selftest.mjs'), sel('nest11-cron.selftest.mjs'), sel('dependency-audit-replay.selftest.mjs')])) return 1;
  // Phase 7A (E6, gate step 8): the pure self-tests on their own; the live
  // ones need the fixture instance and run in the full suite (step 9).
  if (args.has('--selftests-only')) { console.log('self-tests only: the pure set passed'); return 0; }

  // 4. Fixture build (child process; inherits the lock).
  const b = spawnSync(process.execPath, [join(SECURITY_DIR, 'fixture', 'build.mjs')], {
    cwd: BACKEND_DIR, stdio: 'inherit', env: assertSafeChildEnv({ PATH: process.env.PATH, HOME: process.env.HOME || CHILD_HOME, SECFIX_LOCK_TOKEN: lock.token, SECFIX_RBAC_PROFILE: PROFILE, ...(process.env.SECFIX_PG_PORT ? { SECFIX_PG_PORT: process.env.SECFIX_PG_PORT } : {}) }),
  });
  step(`fixture build (exit ${b.status}${b.signal ? ', signal ' + b.signal : ''})`, b.status === 0);
  if (b.status !== 0) return b.status === 2 ? 2 : 1;
  creds = readEnvFile();
  const fixture = JSON.parse(readFileSync(join(EVIDENCE_DIR, 'fixture-build.json'), 'utf8'));
  report.fixture = { rbacProfile: fixture.rbacProfile, status: fixture.status, blockedAreas: fixture.blockedAreas, qualifiedAreas: fixture.qualifiedAreas, qualifications: fixture.qualifications.map((q) => ({ id: q.id, status: q.status, areas: q.affectedAreas })) };
  step(`fixture status: ${fixture.status}`, ['ok', 'qualified'].includes(fixture.status), `blocked: ${fixture.blockedAreas.join(', ')}`);

  const row = await verifyLiveDatabase(backendRequire('pg'), dbUrl(creds, APPROVED_DATABASES.main), { requireMarker: true });
  step(`database identity: ${row.db} as ${row.usr} on ${row.addr}:${row.port} (PostgreSQL ${row.version}), marker + instance token verified`, true);

  // 5. Live database-safety self-tests.
  const liveDeclared = (readFileSync(sel('db-safety.selftest.mjs'), 'utf8').match(/^liveTest\('LIVE:/gm) ?? []).length;
  if (!await selftests('live', [sel('db-safety.selftest.mjs')], { SECFIX_LIVE: '1' }, { minPass: liveDeclared })) return 1;

  // 6. Server.
  const srv = await startServer({ port: PORT });
  step(`server ${srv.base} (NODE_ENV=production, pilot flags absent, egress guard on); listening sockets: ${srv.sockets.map((s) => `${s.address}:${s.port}`).join(', ')}`, true);

  // 7. Suite.
  const files = MANIFEST.map((m) => m.file).filter((f, i, a) => a.indexOf(f) === i).map((f) => join('test/security/tests', f));
  const nodeRun = await runNodeTests({ files, cwd: BACKEND_DIR, env: baseEnv({ SECFIX_PORT: String(PORT), SECFIX_EGRESS_ROLE: 'tests', ...(process.env.SECFIX_PG_PORT ? { SECFIX_PG_PORT: process.env.SECFIX_PG_PORT } : {}) }), timeoutMs: 30 * 60_000 });
  writeFileSync(join(EVIDENCE_DIR, 'node-test-output.txt'), sanitize(`${nodeRun.stdout}\n${nodeRun.stderr}`, creds));
  await srv.stop();
  step(`node --test exit ${nodeRun.status}${nodeRun.signal ? ' signal ' + nodeRun.signal : ''}${nodeRun.timedOut ? ' TIMEOUT' : ''}`, nodeRun.status === 0 && !nodeRun.signal && !nodeRun.timedOut && !nodeRun.error);

  // 8. Post-run qualification checks.
  const postRunChecks = [];
  for (const v of fixture.verifyAfterRun || []) {
    const c = await (async () => { const pg = backendRequire('pg'); const cl = new pg.Client({ connectionString: dbUrl(creds, APPROVED_DATABASES.main) }); await cl.connect(); try { return (await cl.query(v.sql)).rows[0]?.ok === true; } finally { await cl.end(); } })();
    postRunChecks.push({ what: v.what, from: v.from, areas: v.areas, ok: c });
    step(`post-run qualification check (${v.from}): ${v.what}`, c);
  }

  // 9. Reconciliation.
  const ids = new Set(MANIFEST.map((m) => m.id));
  const expectations = Object.fromEntries(Object.entries(EXPECTED_FAILURES).filter(([id]) => ids.has(id)));
  const ev = evaluateRun({ manifest: MANIFEST, expectations, nodeRun, resultsDir: RESULTS_DIR, fixture, postRunChecks });
  const results = [...ev.byId.values()].sort((a, c) => a.id.localeCompare(c.id));
  const egress = existsSync(EGRESS_LOG) ? readFileSync(EGRESS_LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  const findings = distinctFindings(results, EXPECTED_FAILURES);
  const summary = {
    at: new Date().toISOString(), rbacProfile: PROFILE, runnerExit: ev.ok ? 0 : 1, nodeTestExit: nodeRun.status, nodeTestSignal: nodeRun.signal, nodeTestTimedOut: nodeRun.timedOut,
    manifest: { declared: MANIFEST.length, executed: ev.byId.size, missing: ev.missing, unexpected: ev.unexpected, duplicates: ev.duplicates },
    counts: ev.counts, problems: ev.problems, fixture: report.fixture, postRunChecks,
    distinctFindingsReproduced: findings.map((f) => ({ sec: f.sec, xfailTests: f.tests.length })),
    egress: { blocked: egress.filter((e) => e.blocked).length, rebinds: egress.filter((e) => e.kind === 'listen-rebind').length, byRole: egress.reduce((a, e) => ({ ...a, [`${e.role}:${e.kind}`]: (a[`${e.role}:${e.kind}`] || 0) + 1 }), {}), hosts: [...new Set(egress.filter((e) => e.blocked).map((e) => `${e.kind} ${e.host}${e.port ? ':' + e.port : ''}`))] },
    steps: report.steps, results,
  };
  writeFileSync(join(EVIDENCE_DIR, 'test-results.json'), sanitize(JSON.stringify(summary, null, 2), creds));
  const cell = (v, n) => String(v ?? '').replace(/\|/g, '\\|').replace(/\s+/g, ' ').slice(0, n);
  const lines = ['| Id | Outcome | Area | SEC / decision | Invariant / observation | Key requests |', '|---|---|---|---|---|---|'];
  for (const r of results) {
    const detail = r.outcome === 'OBSERVED' ? r.observed : [r.error?.invariant, r.reason, ...(r.notes || [])].filter(Boolean).join('; ');
    lines.push(`| ${r.id} | ${r.outcome}${r.qualifiedBy?.length ? ' (qualified: ' + r.qualifiedBy.join(', ') + ')' : ''} | ${r.area} | ${r.decision || (r.expectedFailure?.sec ?? r.sec.join(', '))} | ${cell(detail, 220)} | ${cell((r.requests || []).slice(0, 3).join('; '), 220)} |`);
  }
  writeFileSync(join(EVIDENCE_DIR, 'test-results.md'), sanitize(lines.join('\n') + '\n', creds));

  console.log('\n──────── Phase 1.0-R security baseline ────────');
  console.log(`RBAC fixture profile ${PROFILE}: ${report.fixture.rbacProfile ? `${report.fixture.rbacProfile.persistedBuiltInGrants} built-in grants, sha256 ${report.fixture.rbacProfile.persistedBuiltInSha256}, equals approved defaults: ${report.fixture.rbacProfile.equalsApprovedDefaults}` : 'n/a'}`);
  console.log(`manifest: ${MANIFEST.length} declared / ${ev.byId.size} executed / missing ${ev.missing.length} / unexpected ${ev.unexpected.length} / duplicates ${ev.duplicates.length}`);
  for (const k of Object.keys(ev.counts)) console.log(`${k.padEnd(12)} ${ev.counts[k]}`);
  console.log(`distinct findings reproduced (XFAIL): ${findings.length} — ${findings.map((f) => `${f.sec}×${f.tests.length}`).join(', ')}`);
  console.log(`egress: ${summary.egress.blocked} blocked, ${summary.egress.rebinds} listen rebinds; ${summary.egress.hosts.join('; ')}`);
  for (const p of ev.problems) console.log(`  PROBLEM ${p.code}: ${p.msg}`);
  console.log(`node --test exit code: ${nodeRun.status}`);
  console.log(`runner exit code: ${summary.runnerExit}`);
  console.log('Evidence: test/security/.work/evidence/');
  return summary.runnerExit;
}

let code = 1;
try {
  code = await main();
} catch (e) {
  console.error(sanitize(e.stack || String(e), creds));
  code = e instanceof SafetyError ? 2 : 1;
} finally {
  const c = await cleanup('end of run');
  // Phase 7A (E4): shared rule (lib/suite.mjs, self-tested).
  const after = exitAfterCleanup(code, lock && !lock.inherited ? c : { errors: [] });
  if (after !== code) { console.error('runner exit forced to 1: required cleanup failed or did not report'); code = after; }
  // Evidence belongs to the lock owner; a rejected runner writes nothing into the shared work directory.
  if (lock && !lock.inherited) { try { writeFileSync(join(EVIDENCE_DIR, 'runner-report.json'), sanitize(JSON.stringify({ ...report, exitCode: code }, null, 2), creds)); } catch (e) { console.error(`evidence write failed: ${e.message}`); if (code === 0) code = 1; } }
}
process.exit(code);
