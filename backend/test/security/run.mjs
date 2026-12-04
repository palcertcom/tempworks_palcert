#!/usr/bin/env node
// Phase 1.0 production-mode security baseline runner.
//
//   cd backend
//   npm run build                                  # compiled production entry point
//   node test/security/run.mjs                     # rebuilds the fixture, then runs the suite
//   node test/security/run.mjs --no-rebuild        # reuse the existing fixture (tests mutate it!)
//
// Exit code: 0 only when every outcome matches the declared expectations
// (PASS / XFAIL / OBSERVED); 1 when any FAIL, XPASS or SETUP_ERROR occurs;
// 2 when the safety guard refuses to run.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BACKEND_DIR, EVIDENCE_DIR, SECURITY_DIR, WORK_DIR, backendRequire, dbUrl, ensureDirs, readEnvFile, sanitize } from './lib/paths.mjs';
import { APPROVED_DATABASES, SafetyError, assertCleanShellEnvironment, verifyLiveDatabase } from './lib/safety.mjs';
import { PILOT_FLAGS, startServer } from './lib/server.mjs';

const args = new Set(process.argv.slice(2));
const PORT = Number(process.env.SECFIX_PORT || 39123);

async function main() {
  assertCleanShellEnvironment();
  for (const f of PILOT_FLAGS) if (process.env[f]) throw new SafetyError(`${f} is set in the shell; the production-mode suite runs with the pilot OFF`);
  ensureDirs();

  if (!args.has('--no-rebuild')) {
    const b = spawnSync(process.execPath, [join(SECURITY_DIR, 'fixture', 'build.mjs')], { cwd: BACKEND_DIR, stdio: 'inherit' });
    if (b.status !== 0) { console.error(`fixture build failed (exit ${b.status}) — SETUP failure, no security result`); process.exit(b.status === 2 ? 2 : 1); }
  }
  const creds = readEnvFile();
  const row = await verifyLiveDatabase(backendRequire('pg'), dbUrl(creds, APPROVED_DATABASES.main), { requireMarker: true });
  console.log(`Safety guard: database ${row.db} as ${row.usr} on ${row.addr ?? 'unix socket'} (PostgreSQL ${row.version}) — marker present`);

  rmSync(join(WORK_DIR, 'results'), { recursive: true, force: true });
  rmSync(join(WORK_DIR, 'egress-attempts.jsonl'), { force: true });
  rmSync(join(WORK_DIR, 'server.log'), { force: true });

  const srv = await startServer({ port: PORT });
  console.log(`Server: dist/src/main.js on ${srv.base} (NODE_ENV=production, pilot flags absent, egress guard on)`);
  const files = readdirSync(join(SECURITY_DIR, 'tests')).filter((f) => f.endsWith('.test.mjs')).sort().map((f) => join('test/security/tests', f));
  const t = spawnSync(process.execPath, ['--test', '--test-concurrency=1', '--test-reporter=spec', ...files], {
    cwd: BACKEND_DIR, env: { ...process.env, SECFIX_PORT: String(PORT) }, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  });
  await srv.stop();
  writeFileSync(join(EVIDENCE_DIR, 'node-test-output.txt'), sanitize(`${t.stdout}\n${t.stderr}`, creds));

  // Aggregate outcomes.
  const results = [];
  const dir = join(WORK_DIR, 'results');
  if (existsSync(dir)) for (const f of readdirSync(dir)) for (const line of readFileSync(join(dir, f), 'utf8').split('\n')) if (line.trim()) results.push(JSON.parse(line));
  results.sort((a, b) => a.id.localeCompare(b.id));
  const counts = {};
  for (const r of results) counts[r.outcome] = (counts[r.outcome] || 0) + 1;
  const egress = existsSync(join(WORK_DIR, 'egress-attempts.jsonl'))
    ? readFileSync(join(WORK_DIR, 'egress-attempts.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  const egressHosts = [...new Set(egress.map((e) => `${e.host}:${e.port}`))];
  const bad = (counts.FAIL || 0) + (counts.XPASS || 0) + (counts.SETUP_ERROR || 0);
  const summary = {
    at: new Date().toISOString(), nodeTestExit: t.status, runnerExit: bad ? 1 : 0, total: results.length, counts,
    blockedEgressAttempts: egress.length, blockedEgressHosts: egressHosts, results,
  };
  writeFileSync(join(EVIDENCE_DIR, 'test-results.json'), sanitize(JSON.stringify(summary, null, 2), creds));

  const cell = (v, n) => String(v ?? '').replace(/\|/g, '\\|').replace(/\s+/g, ' ').slice(0, n);
  const lines = ['| Id | Outcome | Area | SEC / decision | Detail | Key requests (status, error code) |', '|---|---|---|---|---|---|'];
  for (const r of results) {
    const detail = r.outcome === 'OBSERVED' ? r.observed : [r.error, ...r.notes].filter(Boolean).join('; ');
    lines.push(`| ${r.id} | ${r.outcome} | ${r.area} | ${r.decision || r.sec.join(', ')} | ${cell(detail, 220)} | ${cell((r.requests || []).slice(0, 3).join('; '), 240)} |`);
  }
  writeFileSync(join(EVIDENCE_DIR, 'test-results.md'), sanitize(lines.join('\n') + '\n', creds));

  console.log('\n──────── Phase 1.0 security baseline ────────');
  for (const k of ['PASS', 'XFAIL', 'FAIL', 'XPASS', 'SETUP_ERROR', 'OBSERVED']) console.log(`${k.padEnd(12)} ${counts[k] || 0}`);
  console.log(`TOTAL        ${results.length}`);
  console.log(`node --test exit code: ${t.status}`);
  console.log(`blocked egress attempts: ${egress.length} ${egressHosts.length ? '(' + egressHosts.join(', ') + ')' : ''}`);
  for (const r of results.filter((x) => ['FAIL', 'XPASS', 'SETUP_ERROR'].includes(x.outcome))) console.log(`  ${r.outcome}: ${r.id} — ${String(r.error).slice(0, 200)}`);
  console.log(`runner exit code: ${summary.runnerExit}`);
  console.log('Evidence: test/security/.work/evidence/test-results.{json,md}');
  process.exit(summary.runnerExit);
}

main().catch((e) => { console.error(e.stack || String(e)); process.exit(e instanceof SafetyError ? 2 : 1); });
