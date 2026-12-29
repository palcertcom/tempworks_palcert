// Real application start on PostgreSQL 18.3 (synthetic copies of the reconciled + migrated
// orphan database kept by the reconciliation self-test). Loopback only, egress guard on.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { join } from 'node:path';

const BACKEND = process.env.TW_BACKEND ?? process.cwd(); // run from backend/
const OUT = process.argv[2];
const SRC = 'tw_local_r1st_x_main';
const psql = (db, sql) => { const r = spawnSync('psql', ['-h', '127.0.0.1', '-p', '5432', '-U', 'postgres', '-d', db, '-XAtv', 'ON_ERROR_STOP=1', '-c', sql], { encoding: 'utf8' }); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const get = (port, path, token) => new Promise((res) => { const q = http.request({ host: '127.0.0.1', port, path, method: 'GET', headers: token ? { authorization: `Bearer ${token}` } : {} }, (r) => { let b = ''; r.on('data', (d) => (b += d)); r.on('end', () => res({ status: r.statusCode, body: b.slice(0, 300) })); }); q.on('error', () => res({ status: 0 })); q.end(); });

const cases = [
  { name: 'accepted: six approved pending constraints, records intact', db: 'tw_local_r1st_app_ok', prepare: null, expect: 'start' },
  { name: 'tampered exception record (constraint comment altered)', db: 'tw_local_r1st_app_tamper', prepare: `COMMENT ON CONSTRAINT "attendance_records_employeeId_fkey" ON "attendance_records" IS 'tempworks:fk-exception:v1 {"altered":true}'`, expect: 'refuse' },
  { name: 'new orphan inserted with replica mode (bypasses the NOT VALID check)', db: 'tw_local_r1st_app_neworphan', prepare: `SET session_replication_role = replica; INSERT INTO attendance_records SELECT (jsonb_populate_record(NULL::attendance_records, to_jsonb(a) || '{"id":"appstart-new-orphan-row","employeeId":"appstart-missing-employee"}')).* FROM attendance_records a ORDER BY id LIMIT 1`, expect: 'refuse' },
  { name: 'seventh unvalidated foreign key (not approved)', db: 'tw_local_r1st_app_seventh', prepare: `DO $$ DECLARE d text; BEGIN SELECT pg_get_constraintdef(oid) INTO d FROM pg_constraint WHERE conname = 'employee_stage_approvals_stageId_fkey'; EXECUTE 'ALTER TABLE employee_stage_approvals DROP CONSTRAINT "employee_stage_approvals_stageId_fkey"'; EXECUTE 'ALTER TABLE employee_stage_approvals ADD CONSTRAINT "employee_stage_approvals_stageId_fkey" ' || d || ' NOT VALID'; END $$`, expect: 'refuse' },
];

const results = [];
const work = process.env.TW_APPSTART_DIR ?? join(BACKEND, '..', '.appstart-scratch'); mkdirSync(work, { recursive: true });
for (const c of cases) {
  psql('postgres', `DROP DATABASE IF EXISTS ${c.db} WITH (FORCE)`);
  psql('postgres', `CREATE DATABASE ${c.db} TEMPLATE ${SRC}`);
  if (c.prepare) psql(c.db, c.prepare);
  const port = 18000 + results.length;
  const logFile = join(work, `${c.db}.log`); const fd = openSync(logFile, 'w');
  const env = {
    PATH: process.env.PATH, HOME: work, TZ: 'UTC', NODE_ENV: 'production', PORT: String(port),
    DATABASE_URL: `postgresql://postgres@127.0.0.1:5432/${c.db}`,
    JWT_SECRET: randomBytes(48).toString('base64url'), JWT_REFRESH_SECRET: randomBytes(48).toString('base64url'),
    JWT_REFRESH_DIGEST_SECRET: randomBytes(48).toString('base64url'), FINANCE_PREVIEW_SECRET: randomBytes(48).toString('base64url'),
    UPLOAD_STORAGE_DRIVER: 'local', FRONTEND_URL: 'http://127.0.0.1:5173',
    NODE_OPTIONS: `--require ${join(BACKEND, 'test', 'security', 'lib', 'egress-guard.cjs')}`, SECFIX_EGRESS_LOG: join(work, 'egress.jsonl'), SECFIX_EGRESS_ROLE: 'appstart',
  };
  const child = spawn(process.execPath, [join(BACKEND, 'dist', 'src', 'main.js')], { cwd: work, env, stdio: ['ignore', fd, fd] });
  let exit = null; child.on('exit', (code) => { exit = code; });
  let listening = null; const t0 = Date.now();
  while (Date.now() - t0 < 90_000 && exit === null) { const r = await get(port, '/api/v1/auth/me'); if (r.status) { listening = r; break; } await sleep(500); }
  let api = null;
  if (listening) {
    api = { authMeWithoutToken: listening.status, employeesWithoutToken: (await get(port, '/api/v1/employees')).status };
    child.kill('SIGTERM'); await sleep(1500);
  } else if (exit === null) { child.kill('SIGKILL'); await sleep(500); }
  const log = readFileSync(logFile, 'utf8').replace(/\x1b\[[0-9;]*m/g, '');
  const lines = log.split('\n');
  const warn = lines.filter((l) => l.includes('schema.validation-pending'));
  const ready = lines.find((l) => /Schema ready:/.test(l)) ?? null;
  const refusal = lines.filter((l) => /CONSTRAINT_|not ready|NOT READY|readiness/i.test(l)).slice(0, 6);
  let event = null; if (warn.length === 1) { try { event = JSON.parse(warn[0].slice(warn[0].indexOf('{'))); } catch { /* not json */ } }
  const started = !!listening;
  const ok = c.expect === 'start'
    ? started && warn.length === 1 && event?.count === 6 && event.constraints.every((p) => p.validated === false) && !/appstart-|x-orphan/.test(warn[0])
    : !started && exit !== 0 && exit !== null;
  results.push({ case: c.name, database: c.db, expected: c.expect, ok, started, exitCode: exit, api, schemaReadyLine: ready, warningLines: warn.length, warningEvent: event, refusalLines: refusal });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${c.name}: started=${started} exit=${exit} warnings=${warn.length}`);
}
writeFileSync(OUT, JSON.stringify({ server: psql('postgres', 'SHOW server_version'), source: `${SRC} (reconciliation self-test X-5: R1 applied + 14 release migrations, six approved orphan sets)`, results }, null, 1) + '\n');
console.log(JSON.stringify({ pass: results.filter((r) => r.ok).length, fail: results.filter((r) => !r.ok).length }));
