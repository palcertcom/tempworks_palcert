#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// secure-restore-drill.mjs — Phase 7A (RR-01): complete LOCAL backup and
// restore drill with confidentiality checks.
//
//   node scripts/dr/tests/secure-restore-drill.mjs --out <report.json> [--keep]
//
// Everything is local and synthetic:
//   * a throwaway PostgreSQL cluster (initdb in a temporary directory,
//     127.0.0.1 only, random port);
//   * the source database is a copy (pg_dump) of the security fixture's
//     synthetic database (test/security/.work), read-only on the fixture;
//   * object storage is scripts/dr/drill/acl-s3-sim.mjs, an ACL-ENFORCING
//     S3-compatible simulator on 127.0.0.1 (anonymous requests may read only
//     public-read objects);
//   * the application is the compiled backend (dist/src/main.js) with the
//     spaces driver pointed at the simulator, behind the security suite's
//     egress guard (nothing can leave the machine); no e-mail transport.
//
// The drill backs up the source with backup.sh (full, spaces driver), puts
// the archive off-site (simulated bucket), restores it with restore.sh into
// a FRESH database and an EMPTY recovery bucket, starts the application on
// the restored system, and checks:
//   C1  database rows and relationships preserved
//   C2  file bytes and checksums preserved
//   C3  anonymous access to restored confidential documents denied
//   C4  anonymous access to restored personal images denied
//   C5  authorized protected-file retrieval succeeds (through the API)
//   C6  cross-tenant retrieval denied (through the API)
//   C7  approved public logo stays anonymously readable
//   C8  unknown object restored privately; a historically PUBLIC confidential
//       object comes back private
//   C9  restore failure is not reported as success (object-store fault
//       injected; missing / mismatched target refused; unsafe archive refused)
//   C10 the backup archive is not publicly exposed (local file mode, off-site
//       object ACL)
//   C11 (Phase 7A-RBAC) authorization state preserved: a customized grant, a
//       revoked default grant, their D-07 history rows and every role /
//       permission / membership table survive backup, restore and the
//       restored application's start-up (no re-grant, no reset)
// plus a CONTROL: the pre-Phase-7A upload code (from git) restores the same
// confidential object anonymously readable, which shows C3 detects RR-01.
//
// Exit 0 only if every check passes. Never points at a non-loopback host.
// ─────────────────────────────────────────────────────────────────────────────
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, chownSync, cpSync, lstatSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const HERE = dirname(fileURLToPath(import.meta.url));
const BACKEND = resolve(HERE, '../../..');
const DR = resolve(HERE, '..');
const SEC = join(BACKEND, 'test', 'security');
const req = createRequire(join(BACKEND, 'package.json'));
const { S3Client, PutObjectCommand, ListObjectsV2Command, GetObjectCommand, GetObjectAclCommand } = req('@aws-sdk/client-s3');

const args = process.argv.slice(2);
const OUT = args.includes('--out') ? resolve(args[args.indexOf('--out') + 1]) : null;
const KEEP = args.includes('--keep');

const report = { startedAt: new Date().toISOString(), checks: [], control: null, steps: [], notes: [] };
const step = (m) => { report.steps.push(m); console.error(`[drill] ${m}`); };
function check(id, title, pass, evidence) {
  report.checks.push({ id, title, outcome: pass ? 'PASS' : 'FAIL', evidence });
  console.error(`[drill] ${pass ? 'PASS' : 'FAIL'} ${id} ${title}`);
}
const sha = (b) => createHash('sha256').update(b).digest('hex');
const freePort = () => new Promise((res, rej) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const WORK = mkdtempSync(join(tmpdir(), 'tw-secure-restore-'));
chmodSync(WORK, 0o755);
const children = [];
let pgCtl = null; let pgData = null;
function cleanup() {
  for (const c of children) { try { process.kill(-c.pid, 'SIGTERM'); } catch { try { c.kill('SIGTERM'); } catch { /* gone */ } } }
  if (pgCtl && pgData) spawnSync('/usr/sbin/runuser', ['-u', 'postgres', '--', pgCtl, '-D', pgData, '-m', 'fast', '-w', 'stop'], { encoding: 'utf8' });
  if (!KEEP) rmSync(WORK, { recursive: true, force: true });
}
process.on('exit', cleanup);
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => process.exit(130));

// ── PostgreSQL: throwaway cluster ───────────────────────────────────────────
function pgBin() {
  const base = '/usr/lib/postgresql';
  const v = readdirSync(base).filter((x) => /^\d+$/.test(x)).sort((a, b) => b - a)[0];
  return join(base, v, 'bin');
}
const BIN = pgBin();
const asPg = (cmd, a, opts = {}) => {
  const isRoot = process.getuid?.() === 0;
  const r = isRoot ? spawnSync('/usr/sbin/runuser', ['-u', 'postgres', '--', cmd, ...a], { encoding: 'utf8', ...opts }) : spawnSync(cmd, a, { encoding: 'utf8', ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${a.join(' ')} failed: ${r.stderr || r.stdout}`);
  return r.stdout;
};
const PG_PASSWORD = randomBytes(18).toString('base64url');
let PG_PORT;
async function startCluster() {
  PG_PORT = await freePort();
  const root = join(WORK, 'pg'); mkdirSync(root, { recursive: true });
  pgData = join(root, 'data'); pgCtl = join(BIN, 'pg_ctl');
  const pw = join(root, 'pw'); writeFileSync(pw, PG_PASSWORD + '\n');
  if (process.getuid?.() === 0) { const { uid, gid } = pgIds(); chownSync(root, uid, gid); chownSync(pw, uid, gid); }
  asPg(join(BIN, 'initdb'), ['-D', pgData, '-U', 'postgres', '--auth=scram-sha-256', `--pwfile=${pw}`, '-E', 'UTF8', '--locale=C.UTF-8'], { env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' } });
  rmSync(pw);
  asPg(pgCtl, ['-D', pgData, '-l', join(root, 'pg.log'), '-w', '-o', `-p ${PG_PORT} -c listen_addresses=127.0.0.1 -k ${root}`, 'start'], { env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' } });
}
function pgIds() {
  const line = readFileSync('/etc/passwd', 'utf8').split('\n').find((l) => l.startsWith('postgres:'));
  const f = line.split(':'); return { uid: Number(f[2]), gid: Number(f[3]) };
}
const dbUrl = (db) => `postgresql://postgres:${PG_PASSWORD}@127.0.0.1:${PG_PORT}/${db}?sslmode=disable`;
const pgEnv = () => ({ PATH: `${BIN}:/usr/bin:/bin`, PGPASSWORD: PG_PASSWORD, LANG: 'C.UTF-8' });
function psql(db, sql) {
  const r = spawnSync(join(BIN, 'psql'), ['-h', '127.0.0.1', '-p', String(PG_PORT), '-U', 'postgres', '-d', db, '-tAX', '-v', 'ON_ERROR_STOP=1', '-c', sql], { env: pgEnv(), encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`psql: ${r.stderr}`);
  return r.stdout.trim();
}

// ── S3 simulator ─────────────────────────────────────────────────────────────
const S3_KEY = `drill-${randomBytes(6).toString('hex')}`;
const S3_SECRET = randomBytes(24).toString('base64url');
async function startSim(buckets, failRe) {
  const env = { PATH: process.env.PATH, SIM_ACCESS_KEY: S3_KEY, SIM_BUCKETS: buckets.join(','), SIM_PORT: '0', ...(failRe ? { SIM_FAIL_PUT_RE: failRe } : {}) };
  const c = spawn(process.execPath, [join(DR, 'drill', 'acl-s3-sim.mjs')], { env, detached: true, stdio: ['ignore', 'pipe', 'inherit'] });
  children.push(c);
  const port = await new Promise((res, rej) => {
    let buf = '';
    c.stdout.on('data', (d) => { buf += d; const m = buf.match(/"port":(\d+)/); if (m) res(Number(m[1])); });
    c.on('exit', (code) => rej(new Error(`simulator exited ${code}`)));
  });
  return { port, endpoint: `http://127.0.0.1:${port}` };
}
const s3 = (endpoint) => new S3Client({ endpoint, region: 'us-east-1', forcePathStyle: true, credentials: { accessKeyId: S3_KEY, secretAccessKey: S3_SECRET } });
function anonGet(endpoint, bucket, key) {
  return new Promise((res, rej) => {
    http.get(`${endpoint}/${bucket}/${key.split('/').map(encodeURIComponent).join('/')}`, (r) => {
      const ch = []; r.on('data', (d) => ch.push(d)); r.on('end', () => res({ status: r.statusCode, body: Buffer.concat(ch) }));
    }).on('error', rej);
  });
}
async function listAll(client, Bucket) {
  const out = await client.send(new ListObjectsV2Command({ Bucket }));
  return (out.Contents || []).map((o) => o.Key);
}
async function getBytes(client, Bucket, Key) {
  const r = await client.send(new GetObjectCommand({ Bucket, Key }));
  return Buffer.from(await r.Body.transformToByteArray());
}
async function aclOf(client, Bucket, Key) {
  const g = (await client.send(new GetObjectAclCommand({ Bucket, Key }))).Grants || [];
  return g.some((x) => /AllUsers|AuthenticatedUsers/.test(x?.Grantee?.URI || '')) ? 'public' : 'private';
}

// ── Application ──────────────────────────────────────────────────────────────
const JWT = { JWT_SECRET: randomBytes(48).toString('base64url'), JWT_REFRESH_SECRET: randomBytes(48).toString('base64url'), JWT_REFRESH_DIGEST_SECRET: randomBytes(48).toString('base64url'), FINANCE_PREVIEW_SECRET: randomBytes(48).toString('base64url') };
function spacesEnv(endpoint, bucket) {
  return {
    UPLOAD_STORAGE_DRIVER: 'spaces', DO_SPACES_ENDPOINT: endpoint, DO_SPACES_REGION: 'us-east-1', DO_SPACES_BUCKET: bucket,
    DO_SPACES_ACCESS_KEY: S3_KEY, DO_SPACES_SECRET_KEY: S3_SECRET, DO_SPACES_FORCE_PATH_STYLE: '1', DO_SPACES_PUBLIC_URL: `${endpoint}/${bucket}`,
  };
}
async function startApp(db, sp, logName) {
  const port = await freePort();
  const home = join(WORK, `home-${logName}`); mkdirSync(home, { recursive: true });
  const env = {
    PATH: process.env.PATH, HOME: home, TZ: 'UTC', NODE_ENV: 'production', PORT: String(port), DATABASE_URL: dbUrl(db),
    ...JWT, FRONTEND_URL: 'http://127.0.0.1:5173', ...sp,
    NODE_OPTIONS: `--require ${join(SEC, 'lib', 'egress-guard.cjs')}`, SECFIX_EGRESS_LOG: join(WORK, 'egress.jsonl'), SECFIX_EGRESS_ROLE: `drill-${logName}`,
  };
  const { openSync } = await import('node:fs');
  const fd = openSync(join(WORK, `${logName}.log`), 'a');
  const c = spawn(process.execPath, [join(BACKEND, 'dist', 'src', 'main.js')], { cwd: home, env, detached: true, stdio: ['ignore', fd, fd] });
  children.push(c);
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (c.exitCode !== null) throw new Error(`application (${logName}) exited ${c.exitCode}; see ${logName}.log`);
    try { const r = await apiCall(port, 'GET', '/auth/me'); if (r.status) break; } catch { /* not yet */ }
    await sleep(500);
  }
  return { port, child: c };
}
let srcIp = 2;
function apiCall(port, method, path, { token, body, raw, headers = {} } = {}) {
  return new Promise((res, rej) => {
    const h = { ...headers }; let payload;
    if (raw) payload = raw; else if (body !== undefined) { payload = Buffer.from(JSON.stringify(body)); h['content-type'] = 'application/json'; }
    if (payload) h['content-length'] = payload.length;
    if (token) h.authorization = `Bearer ${token}`;
    srcIp = (srcIp % 250) + 2;
    const r = http.request({ host: '127.0.0.1', port, path: `/api/v1${path}`, method, headers: h, localAddress: `127.0.0.${srcIp}` }, (resp) => {
      const ch = []; resp.on('data', (d) => ch.push(d));
      resp.on('end', () => { const b = Buffer.concat(ch); let json; try { json = JSON.parse(b.toString('utf8')); } catch { /* binary */ } res({ status: resp.statusCode, buffer: b, json }); });
    });
    r.on('error', rej); if (payload) r.write(payload); r.end();
  });
}
function multipart(fields, file) {
  const boundary = `----drill${randomBytes(6).toString('hex')}`; const parts = [];
  for (const [k, v] of Object.entries(fields)) parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${file.field}"; filename="${file.name}"\r\nContent-Type: ${file.type}\r\n\r\n`), file.content, Buffer.from('\r\n'), Buffer.from(`--${boundary}--\r\n`));
  return { raw: Buffer.concat(parts), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

// ── Fixture identities (synthetic) ───────────────────────────────────────────
// Read after the drill has built its fresh fixture (main(), under the lock).
let ids; let creds;
function loadFixtureIdentities() {
  ids = JSON.parse(readFileSync(join(SEC, '.work', 'fixture-ids.json'), 'utf8'));
  creds = Object.fromEntries(readFileSync(join(SEC, '.work', 'secfix.env'), 'utf8').split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
}
async function login(port, label) {
  const r = await apiCall(port, 'POST', '/auth/login', { body: { email: ids.EMAIL[label], password: label === 'U_PLATFORM' ? creds.SECFIX_ADMIN_PASSWORD : creds.SECFIX_USER_PASSWORD } });
  const d = r.json?.data ?? r.json ?? {};
  if (!d.accessToken) throw new Error(`login ${label} failed: HTTP ${r.status}`);
  return d.accessToken;
}

// Synthetic file contents (no real data).
const PDF = (t) => Buffer.from(`%PDF-1.4\n% secure-restore drill synthetic ${t}\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n`);
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000' + '1f15c4890000000d49444154789c6300010000050001' + '0d0a2db40000000049454e44ae426082', 'hex');

function run(cmd, a, env, { allowFail = false } = {}) {
  const r = spawnSync(cmd, a, { env, encoding: 'utf8', cwd: BACKEND, maxBuffer: 64 * 1024 * 1024 });
  if (!allowFail && r.status !== 0) throw new Error(`${cmd} ${a.join(' ')} → ${r.status}\n${(r.stderr || '').slice(-2000)}`);
  return r;
}
const drEnv = (extra) => ({ PATH: `${BIN}:${process.env.PATH}`, HOME: WORK, LANG: 'C.UTF-8', TMPDIR: WORK, ...extra });

async function main() {
  if (!existsSync(join(BACKEND, 'dist', 'src', 'main.js'))) throw new Error('backend not built (dist/src/main.js missing)');
  step(`work dir ${WORK.replace(tmpdir(), '<tmp>')}`);
  await startCluster();
  step(`throwaway PostgreSQL on 127.0.0.1:${PG_PORT}`);

  // Source database = copy of a FRESHLY BUILT security fixture. The fixture
  // instance is shared with the security suite, the browser runs and the
  // negative controls, and a suite run leaves test-created rows behind (some
  // reference files the tests removed). The drill therefore builds its own
  // fresh fixture under the exclusive fixture lock (refused while another
  // fixture process holds it), copies it read-only (pg_dump) and stops the
  // instance again, so its result does not depend on which step ran before.
  const { acquireLock } = await import(join(SEC, 'lib', 'lock.mjs'));
  const { stopInstance } = await import(join(SEC, 'lib', 'pg-instance.mjs'));
  const { assertSafeChildEnv } = await import(join(SEC, 'lib', 'safety.mjs'));
  const { CHILD_HOME } = await import(join(SEC, 'lib', 'server.mjs'));
  const lock = acquireLock('secure restore drill: fresh fixture build and read-only copy');
  const dump = join(WORK, 'fixture.dump');
  let r; let fx;
  try {
    const b = spawnSync(process.execPath, [join(SEC, 'fixture', 'build.mjs')], { cwd: BACKEND, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
      env: assertSafeChildEnv({ PATH: process.env.PATH, HOME: process.env.HOME || CHILD_HOME, SECFIX_LOCK_TOKEN: lock.token }) });
    if (b.status !== 0) throw new Error(`fixture build failed (exit ${b.status}): ${(b.stderr || '').slice(-2000)}`);
    step('fresh synthetic security fixture built for the drill (under the fixture lock)');
    loadFixtureIdentities();
    fx = JSON.parse(readFileSync(join(SEC, '.work', 'pg', 'instance.json'), 'utf8'));
    const { APPROVED_DATABASES } = await import(join(SEC, 'lib', 'safety.mjs'));
    r = spawnSync(join(BIN, 'pg_dump'), ['-h', '127.0.0.1', '-p', String(fx.port), '-U', 'secfix_admin', '-d', APPROVED_DATABASES.main, '-Fc', '--no-owner', '--no-acl', '-f', dump],
      { env: { PATH: '/usr/bin:/bin', PGPASSWORD: creds.SECFIX_PG_ADMIN_PASSWORD }, encoding: 'utf8' });
  } finally {
    const st = stopInstance(); if (st && st.stopped === false && st.exit !== undefined) report.notes.push(`fixture instance stop after the copy: ${JSON.stringify(st)}`);
    const rel = lock.release(); if (!rel.released) report.notes.push(`fixture lock release: ${JSON.stringify(rel)}`);
  }
  if (r.status !== 0) throw new Error(`fixture dump failed: ${r.stderr}`);
  psql('postgres', 'CREATE DATABASE drill_src');
  const rr = spawnSync(join(BIN, 'pg_restore'), ['-h', '127.0.0.1', '-p', String(PG_PORT), '-U', 'postgres', '-d', 'drill_src', '--no-owner', '--no-acl', '--exit-on-error', dump], { env: pgEnv(), encoding: 'utf8' });
  if (rr.status !== 0) throw new Error(`source restore failed: ${rr.stderr}`);
  step('source database = copy of the synthetic security fixture');

  // ── C11 setup: a CUSTOMIZED installation (Phase 7A-RBAC, D-07 / REV-078) ──
  // A real installation can carry operator-made grants and revocations that
  // differ from the release defaults. Before the source application first
  // boots, this COPY gets one revocation of a default grant and one custom
  // grant of an explicit-only permission on the role of U_A_READONLY, each
  // with its D-07 history row (source ROLES_UI). C11 then requires that the
  // source boot, the backup, the restore and the restored application's boot
  // all leave them exactly as they were (no re-grant, no reset).
  const AUTHZ_TABLES = ['permissions', 'roles', 'role_permissions', 'role_permission_changes', 'tenant_memberships', 'membership_roles',
    'agency_memberships', 'membership_permission_overrides', 'agency_permission_overrides', 'agency_user_permissions'];
  const authzState = (db) => Object.fromEntries(AUTHZ_TABLES.map((t) => [t, psql(db, `SELECT count(*)||':'||coalesce(md5(string_agg(x::text, '|' ORDER BY x::text)),'-') FROM "${t}" x`)]));
  // The tenant-A role of U_A_READONLY: its membership role if one is set,
  // otherwise its home role (users.roleId), as /auth/me resolves it.
  const roRole = psql('drill_src', `SELECT coalesce((SELECT "roleId" FROM membership_roles WHERE "membershipId"='${ids.TM_U_A_READONLY_A}' ORDER BY "roleId" LIMIT 1), (SELECT "roleId" FROM users WHERE id='${ids.U_A_READONLY}'))`);
  if (!/^[0-9a-f-]{36}$/.test(roRole)) throw new Error(`C11 setup: role of U_A_READONLY not found (${roRole})`);
  const roName = psql('drill_src', `SELECT name FROM roles WHERE id='${roRole}'`);
  const roGrants = (db) => psql(db, `SELECT coalesce(string_agg(p.name, ',' ORDER BY p.name),'') FROM role_permissions rp JOIN permissions p ON p.id=rp."permissionId" WHERE rp."roleId"='${roRole}'`).split(',');
  const REVOKED = psql('drill_src', `SELECT p.name FROM role_permissions rp JOIN permissions p ON p.id=rp."permissionId" WHERE rp."roleId"='${roRole}' AND p.name <> 'dashboard:read' ORDER BY p.name LIMIT 1`);
  const CUSTOM = psql('drill_src', `SELECT p.name FROM permissions p WHERE NOT EXISTS (SELECT 1 FROM role_permissions rp WHERE rp."roleId"='${roRole}' AND rp."permissionId"=p.id) ORDER BY (p.name <> 'attendance:lock'), p.name LIMIT 1`);
  if (!/^[a-z-]+:[a-z-]+$/.test(REVOKED) || !/^[a-z-]+:[a-z-]+$/.test(CUSTOM) || !/^[A-Za-z ]+$/.test(roName)) throw new Error(`C11 setup: unexpected names ${roName} / ${REVOKED} / ${CUSTOM}`);
  const hist = (op, prev, next, perm) => `INSERT INTO role_permission_changes (id, "roleId", "roleName", "permissionId", "permissionName", operation, "previousState", "newState", source, "actorId") SELECT gen_random_uuid()::text, '${roRole}', '${roName}', id, name, '${op}', '${prev}', '${next}', 'ROLES_UI', '${ids.U_A_SYSADMIN}' FROM permissions WHERE name='${perm}';`;
  psql('drill_src', `BEGIN;
DELETE FROM role_permissions WHERE "roleId"='${roRole}' AND "permissionId"=(SELECT id FROM permissions WHERE name='${REVOKED}');
INSERT INTO role_permissions ("roleId", "permissionId") SELECT '${roRole}', id FROM permissions WHERE name='${CUSTOM}';
${hist('REVOKE', 'GRANTED', 'ABSENT', REVOKED)}
${hist('GRANT', 'ABSENT', 'GRANTED', CUSTOM)}
COMMIT;`);
  report.authorizationCustomization = { role: roName, revokedDefaultGrant: REVOKED, customGrant: CUSTOM, historyRows: 2 };
  step(`C11 setup: ${roName} — revoked ${REVOKED}, custom grant ${CUSTOM} (with D-07 history rows)`);

  const sim = await startSim(['src-uploads', 'rec-uploads', 'rec-control', 'dr-offsite']);
  const S3 = s3(sim.endpoint);
  step(`ACL-enforcing S3 simulator on ${sim.endpoint}`);

  // ── Source application writes objects through its normal code paths ──
  const src = await startApp('drill_src', spacesEnv(sim.endpoint, 'src-uploads'), 'source');
  const tA = await login(src.port, 'U_A_HR');
  const tP = await login(src.port, 'U_PLATFORM');
  const docBytes = PDF('confidential-employee-document');
  const m = multipart({ entityType: 'EMPLOYEE', entityId: ids.E_A1, name: 'DRILL confidential document', documentTypeId: ids.DOCTYPE_PASSPORT, issueDate: '2025-01-01', expiryDate: '2029-12-31' },
    { field: 'file', name: 'drill.pdf', type: 'application/pdf', content: docBytes });
  const up = await apiCall(src.port, 'POST', '/documents/upload', { token: tA, raw: m.raw, headers: m.headers });
  const docId = (up.json?.data ?? up.json)?.id;
  if (up.status >= 300 || !docId) throw new Error(`document upload failed: HTTP ${up.status} ${JSON.stringify(up.json)?.slice(0, 300)}`);
  const av = multipart({}, { field: 'photo', name: 'me.png', type: 'image/png', content: PNG });
  const avu = await apiCall(src.port, 'POST', '/users/me/photo', { token: tA, raw: av.raw, headers: av.headers });
  if (avu.status >= 300) throw new Error(`avatar upload failed: HTTP ${avu.status} ${JSON.stringify(avu.json)?.slice(0, 300)}`);
  const lg = multipart({}, { field: 'logo', name: 'logo.png', type: 'image/png', content: PNG });
  const lgu = await apiCall(src.port, 'POST', '/settings/branding/logo', { token: tP, raw: lg.raw, headers: lg.headers });
  if (lgu.status >= 300) throw new Error(`logo upload failed: HTTP ${lgu.status} ${JSON.stringify(lgu.json)?.slice(0, 300)}`);
  // Objects written outside the application (history): an unknown key, and a
  // confidential key that was stored public-read before Phase 1 (REV-026).
  const UNKNOWN = 'misc/drill-unknown-object.bin';
  const HIST = `documents/drill-historical-public-${randomBytes(4).toString('hex')}.pdf`;
  await S3.send(new PutObjectCommand({ Bucket: 'src-uploads', Key: UNKNOWN, Body: randomBytes(64), ACL: 'public-read' }));
  await S3.send(new PutObjectCommand({ Bucket: 'src-uploads', Key: HIST, Body: PDF('historical'), ACL: 'public-read', ContentType: 'application/pdf' }));
  // The synthetic fixture keeps three deliberately dangling file references
  // (missing-file, symlink and path-escape tests). restore.sh rightly refuses
  // a DEGRADED package, so this COPY drops those three rows before the backup.
  const dangling = psql('drill_src', `WITH d AS (DELETE FROM documents WHERE "fileUrl" IN ('/uploads/../secfix-outside-canary.txt','/uploads/documents/secfix/d_c_does_not_exist.pdf','/uploads/secfix/d_p_a_symlink.pdf') RETURNING 1) SELECT count(*) FROM d`);
  report.notes.push(`source copy: ${dangling} fixture document row(s) with deliberately dangling file references removed before the backup`);
  const srcKeys = await listAll(S3, 'src-uploads');
  const keyOf = (prefixRe) => srcKeys.find((k) => prefixRe.test(k));
  const DOC_KEY = keyOf(/^documents\/(?!drill-historical)/); const AV_KEY = keyOf(/^users\/[^/]+\/avatars\//); const LOGO_KEY = srcKeys.find((k) => /branding|logos/.test(k));
  report.objects = { total: srcKeys.length, confidential: DOC_KEY, personalImage: AV_KEY, publicAsset: LOGO_KEY, unknown: UNKNOWN, historicalPublicConfidential: HIST };
  if (!DOC_KEY || !AV_KEY || !LOGO_KEY) throw new Error(`expected object classes not all present: ${JSON.stringify(report.objects)}`);
  const preHist = await anonGet(sim.endpoint, 'src-uploads', HIST);
  report.notes.push(`before backup, the historical confidential object is anonymously readable in the SOURCE bucket: HTTP ${preHist.status} (simulated pre-Phase-1 history)`);
  const avatarUser = ids.U_A_HR;
  src.child.kill('SIGTERM'); await sleep(1000);

  // Source digests (C1 reference), computed with the storage base remap applied.
  const SRC_BASE = `${sim.endpoint}/src-uploads/`; const REC_BASE = `${sim.endpoint}/rec-uploads/`;
  const tables = psql('drill_src', "SELECT string_agg(relname, ',' ORDER BY relname) FROM pg_stat_user_tables WHERE schemaname='public' AND relname <> 'system_backups'").split(',');
  const digest = (db, base, to) => Object.fromEntries(tables.map((t) => [t, psql(db, `SELECT count(*)||':'||coalesce(md5(string_agg(replace(x::text, '${base}', '${to}'), '|' ORDER BY replace(x::text, '${base}', '${to}'))),'-') FROM "${t}" x`)]));
  const srcDigest = digest('drill_src', SRC_BASE, REC_BASE);
  const fkCount = (db) => psql(db, "SELECT count(*) FILTER (WHERE contype='f')||'/'||count(*) FILTER (WHERE contype='f' AND NOT convalidated) FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE n.nspname='public'");
  // Doc 100 (F-11): a foreign key may be NOT VALID only as an approved
  // historical exception (prisma/release/fk-validation-exceptions.json); the
  // restore must keep exactly the source's unvalidated set and each one's
  // exception record (constraint comment), byte for byte.
  const notValid = (db) => psql(db, "SELECT coalesce(string_agg(c.conname || '=' || md5(coalesce(obj_description(c.oid, 'pg_constraint'), '')), ',' ORDER BY c.conname), '') FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE n.nspname='public' AND c.contype='f' AND NOT c.convalidated");
  const approvedExceptions = new Set(JSON.parse(readFileSync(join(BACKEND, 'prisma', 'release', 'fk-validation-exceptions.json'), 'utf8')).exceptions.map((x) => x.constraint));
  const srcFk = fkCount('drill_src');
  const srcNotValid = notValid('drill_src');
  const srcObj = {}; for (const k of srcKeys) srcObj[k] = sha(await getBytes(S3, 'src-uploads', k));
  // C11 reference: taken after the source application booted on the
  // customized copy and was stopped.
  const srcAuthz = authzState('drill_src'); const srcRo = roGrants('drill_src');
  const srcHist = psql('drill_src', `SELECT count(*) FROM role_permission_changes WHERE "roleId"='${roRole}' AND source='ROLES_UI'`);

  // ── Backup (full, spaces) ──
  const BK = join(WORK, 'backups'); // created by backup.sh itself (umask 077)
  const common = { ...spacesEnv(sim.endpoint, 'src-uploads'), BACKUP_SPACES_BUCKET: 'dr-offsite' };
  // The fixture's historical rows reference legacy LOCAL "/uploads/..." files
  // (regular files only are copied; the fixture's symlink canaries are not).
  const LEGACY = join(WORK, 'legacy-src');
  cpSync(join(SEC, '.work', 'server', 'uploads'), LEGACY, { recursive: true, filter: (p) => !lstatSync(p).isSymbolicLink() });
  // backup.sh exits 6 (DEGRADED) when referenced files are missing. The
  // fixture's three deliberately dangling references (missing-file and
  // path-escape tests) were removed from the copy above, so any other exit
  // than 0 fails the drill; the drill's own objects must also be captured in
  // full (checked below).
  const bk = run('bash', [join(DR, 'backup.sh'), '--kind', 'full', '--out', BK, '--label', 'secure-drill'], drEnv({ DATABASE_URL: dbUrl('drill_src'), LEGACY_UPLOADS_DIR: LEGACY, ...common }), { allowFail: true });
  if (bk.status !== 0) throw new Error(`backup failed (exit ${bk.status}): ${(bk.stderr || '').slice(-2000)}`);
  const pkgDirName = readdirSync(BK).find((f) => f.startsWith('tempworks-dr_') && !f.endsWith('.gz') && !f.endsWith('.sha256'));
  const refc = JSON.parse(readFileSync(join(BK, pkgDirName, 'uploads.refcheck.json'), 'utf8'));
  const upm = JSON.parse(readFileSync(join(BK, pkgDirName, 'uploads.manifest.json'), 'utf8'));
  report.backup = { exit: bk.status, recoverability: bk.status === 6 ? 'DEGRADED (fixture keeps deliberate dangling references)' : 'COMPLETE', referenced: refc.referenced, missingReferences: refc.missingCount, missingSample: (refc.missing || []).slice(0, 4).map((x) => String(x).replace(/[0-9a-f-]{36}/g, '<uuid>')), capturedObjects: upm.count };
  if (upm.count !== srcKeys.length) throw new Error(`backup captured ${upm.count} of ${srcKeys.length} bucket objects`);
  const tarball = readdirSync(BK).filter((f) => f.endsWith('.tar.gz')).map((f) => join(BK, f))[0];
  if (!tarball) throw new Error('backup produced no archive');
  step(`backup archive ${tarball.replace(WORK, '<work>')}`);
  // Off-site copy (C10).
  const op = run(process.execPath, [join(DR, 'spaces-sync.mjs'), 'offsite-put', tarball], drEnv(common));
  const offKey = JSON.parse(op.stdout).key;
  const ov = JSON.parse(run(process.execPath, [join(DR, 'spaces-sync.mjs'), 'offsite-verify', tarball], drEnv(common)).stdout);
  const offAnon = await anonGet(sim.endpoint, 'dr-offsite', offKey);
  const mode = statSync(tarball).mode & 0o777; const dirMode = statSync(BK).mode & 0o777;
  check('C10', 'backup archive is not publicly exposed', (mode & 0o077) === 0 && (dirMode & 0o077) === 0 && offAnon.status === 403 && ov.acl === 'private' && ov.verified === true,
    { localArchiveMode: mode.toString(8), backupDirMode: dirMode.toString(8), offsiteAnonymousGet: offAnon.status, offsiteAcl: ov.acl, offsiteChecksumVerified: ov.verified });

  // ── C9 refusals BEFORE a real restore ──
  const recEnv = (bucket, extra = {}) => drEnv({ ...spacesEnv(sim.endpoint, bucket), ...extra });
  const noTarget = run('bash', [join(DR, 'restore.sh'), tarball, '--target-url', dbUrl('drill_guard'), '--create-db', '--yes', '--uploads-dest', join(WORK, 'guard-local')], recEnv('rec-uploads'), { allowFail: true });
  const guardDbExists = psql('postgres', "SELECT count(*) FROM pg_database WHERE datname='drill_guard'");
  const mismatch = run('bash', [join(DR, 'restore.sh'), tarball, '--target-url', dbUrl('drill_guard'), '--create-db', '--yes', '--storage-target-bucket', 'src-uploads', '--uploads-dest', join(WORK, 'guard-local')], recEnv('rec-uploads'), { allowFail: true });
  const nonLoop = run(process.execPath, [join(DR, 'spaces-sync.mjs'), 'upload', WORK], drEnv({ ...spacesEnv('https://objects.example.invalid', 'rec-uploads'), DR_RESTORE_TARGET_BUCKET: 'rec-uploads', DR_LOCAL_ONLY: '1' }), { allowFail: true });
  // Unsafe archive: a member with '..'.
  const py = spawnSync('python3', ['-c', `import tarfile,io\nt=tarfile.open('${join(WORK, 'evil2.tar.gz')}','w:gz')\nfor n,d in (('pkg/MANIFEST.json',b'{}'),('pkg/../../escape.txt',b'x')):\n  i=tarfile.TarInfo(n);i.size=len(d);t.addfile(i,io.BytesIO(d))\nt.close()`]);
  if (py.status !== 0) throw new Error('could not build the unsafe test archive');
  const unsafe = run('bash', [join(DR, 'restore.sh'), join(WORK, 'evil2.tar.gz'), '--target-url', dbUrl('drill_guard'), '--create-db', '--yes', '--uploads-dest', join(WORK, 'guard-local')], drEnv({}), { allowFail: true });
  // restore.sh extracts under mktemp -d in TMPDIR (= WORK): '../..' would land in WORK.
  const escaped = existsSync(join(WORK, 'escape.txt'));

  // ── Restore (fresh database, empty recovery bucket) ──
  const before = (await listAll(S3, 'rec-uploads')).length;
  const rest = run('bash', [join(DR, 'restore.sh'), tarball, '--target-url', dbUrl('drill_rec'), '--create-db', '--yes', '--storage-target-bucket', 'rec-uploads', '--uploads-dest', join(WORK, 'rec-local')], recEnv('rec-uploads', { DR_LOCAL_ONLY: '1' }), { allowFail: true });
  writeFileSync(join(WORK, 'restore.log'), rest.stderr || '');
  if (rest.status !== 0) throw new Error(`restore failed (exit ${rest.status}):\n${(rest.stderr || '').slice(-3000)}`);
  step(`restore OK (recovery bucket had ${before} objects before)`);
  report.restoreLogTail = (rest.stderr || '').split('\n').filter((l) => /restored .* object|RESTORE OK|remap|✓/.test(l)).map((l) => l.replace(/\x1b\[[0-9;]*m/g, '').replace(/^.*\[dr\]\s*/, '').replace(PG_PASSWORD, '***')).slice(-12);

  // C1
  const recDigest = digest('drill_rec', REC_BASE, REC_BASE);
  const diffs = tables.filter((t) => srcDigest[t] !== recDigest[t]);
  const recFk = fkCount('drill_rec');
  const recNotValid = notValid('drill_rec');
  const pendingNames = recNotValid ? recNotValid.split(',').map((x) => x.split('=')[0]) : [];
  check('C1', 'database rows and relationships preserved (unvalidated foreign keys: exactly the source\'s, approved exceptions only, records intact)',
    diffs.length === 0 && srcFk === recFk && recNotValid === srcNotValid && pendingNames.every((n) => approvedExceptions.has(n)) && recFk.endsWith(`/${pendingNames.length}`),
    { tablesCompared: tables.length, tablesDiffering: diffs, foreignKeys: { source: srcFk, restored: recFk }, pendingValidation: { count: pendingNames.length, constraints: pendingNames, recordsIdentical: recNotValid === srcNotValid } });

  // C2
  const recKeys = await listAll(S3, 'rec-uploads');
  const recObj = {}; for (const k of recKeys) recObj[k] = sha(await getBytes(S3, 'rec-uploads', k));
  const byteDiff = srcKeys.filter((k) => srcObj[k] !== recObj[k]).concat(recKeys.filter((k) => !(k in srcObj)));
  check('C2', 'file bytes and checksums preserved', byteDiff.length === 0 && recKeys.length === srcKeys.length, { objects: srcKeys.length, restored: recKeys.length, differing: byteDiff });

  // C3 / C4 / C7 / C8 (anonymous, against the recovery bucket)
  const anon = {}; const acl = {};
  for (const k of recKeys) { anon[k] = (await anonGet(sim.endpoint, 'rec-uploads', k)).status; acl[k] = await aclOf(S3, 'rec-uploads', k); }
  const conf = recKeys.filter((k) => /^documents\//.test(k));
  check('C3', 'anonymous access to restored confidential documents denied', conf.length >= 2 && conf.every((k) => anon[k] === 403 && acl[k] === 'private'), { confidential: conf.map((k) => ({ key: k.replace(/[0-9a-f-]{36}/, '<uuid>'), anonymous: anon[k], acl: acl[k] })) });
  check('C4', 'anonymous access to restored personal images denied', anon[AV_KEY] === 403 && acl[AV_KEY] === 'private', { key: AV_KEY.replace(/[0-9a-f-]{36}/g, '<uuid>'), anonymous: anon[AV_KEY], acl: acl[AV_KEY] });
  const logoAnon = await anonGet(sim.endpoint, 'rec-uploads', LOGO_KEY);
  check('C7', 'approved public logo remains anonymously accessible', logoAnon.status === 200 && sha(logoAnon.body) === srcObj[LOGO_KEY] && acl[LOGO_KEY] === 'public', { key: LOGO_KEY.replace(/[0-9a-f-]{36}/g, '<uuid>'), anonymous: logoAnon.status, acl: acl[LOGO_KEY] });
  check('C8', 'unknown object restored privately; historical public confidential object restored private',
    anon[UNKNOWN] === 403 && acl[UNKNOWN] === 'private' && anon[HIST] === 403 && acl[HIST] === 'private' && preHist.status === 200,
    { unknown: { anonymous: anon[UNKNOWN], acl: acl[UNKNOWN] }, historicalPublicConfidential: { sourceAnonymousBefore: preHist.status, restoredAnonymous: anon[HIST], restoredAcl: acl[HIST] } });

  // C5 / C6 through the restored application.
  const rec = await startApp('drill_rec', spacesEnv(sim.endpoint, 'rec-uploads'), 'recovered');
  const rA = await login(rec.port, 'U_A_HR'); const rB = await login(rec.port, 'U_B_HR');
  const f = await apiCall(rec.port, 'GET', `/documents/${docId}/file`, { token: rA });
  const a = await apiCall(rec.port, 'GET', `/users/${avatarUser}/avatar`, { token: rA });
  check('C5', 'authorized protected-file retrieval succeeds', f.status === 200 && sha(f.buffer) === sha(docBytes) && a.status === 200 && sha(a.buffer) === sha(PNG),
    { document: { status: f.status, bytesMatch: sha(f.buffer) === sha(docBytes) }, avatar: { status: a.status, bytesMatch: sha(a.buffer) === sha(PNG) } });
  const fb = await apiCall(rec.port, 'GET', `/documents/${docId}/file`, { token: rB });
  const ab = await apiCall(rec.port, 'GET', `/users/${avatarUser}/avatar`, { token: rB });
  const fa = await apiCall(rec.port, 'GET', `/documents/${docId}/file`);
  const leaks = [fb, ab, fa].some((x) => x.buffer.includes(docBytes.subarray(0, 40)) || x.buffer.toString('latin1').includes('rec-uploads'));
  check('C6', 'cross-tenant retrieval denied', [403, 404].includes(fb.status) && [403, 404].includes(ab.status) && fa.status === 401 && !leaks,
    { tenantBDocument: fb.status, tenantBAvatar: ab.status, anonymousApi: fa.status, bytesOrLocatorInDenials: leaks });
  // C11 — after the restored application booted (its start-up must not
  // re-grant, reset or synchronize role permissions).
  const tRo = await login(rec.port, 'U_A_READONLY');
  const me = await apiCall(rec.port, 'GET', '/auth/me', { token: tRo });
  const mePerms = ((me.json?.data ?? me.json)?.permissions ?? []).map((p) => (typeof p === 'string' ? p : p?.name));
  const recAuthz = authzState('drill_rec'); const recRo = roGrants('drill_rec');
  const recHist = psql('drill_rec', `SELECT count(*) FROM role_permission_changes WHERE "roleId"='${roRole}' AND source='ROLES_UI'`);
  const authzDiff = AUTHZ_TABLES.filter((t) => srcAuthz[t] !== recAuthz[t]);
  check('C11', 'authorization state preserved: customized grants, revocations, D-07 history and memberships survive backup, restore and restored-application start-up',
    authzDiff.length === 0 && srcRo.includes(CUSTOM) && !srcRo.includes(REVOKED) && recRo.includes(CUSTOM) && !recRo.includes(REVOKED)
    && Number(srcHist) >= 2 && recHist === srcHist && me.status === 200 && mePerms.includes(CUSTOM) && !mePerms.includes(REVOKED),
    { role: roName, revokedDefaultGrant: REVOKED, customGrant: CUSTOM, tablesCompared: AUTHZ_TABLES, tablesDiffering: authzDiff,
      rowCounts: Object.fromEntries(AUTHZ_TABLES.map((t) => [t, Number(recAuthz[t].split(':')[0])])),
      sourceAfterBoot: { customPresent: srcRo.includes(CUSTOM), revokedAbsent: !srcRo.includes(REVOKED) },
      restoredAfterBoot: { customPresent: recRo.includes(CUSTOM), revokedAbsent: !recRo.includes(REVOKED), historyRows: Number(recHist) },
      effectivePermissionsApi: { status: me.status, customPresent: mePerms.includes(CUSTOM), revokedAbsent: !mePerms.includes(REVOKED) } });
  rec.child.kill('SIGTERM');

  // ── C9: restore failure (object store fault) ──
  const simFail = await startSim(['rec-fail'], '^users/');
  psql('postgres', 'DROP DATABASE IF EXISTS drill_guard');
  const failRun = run('bash', [join(DR, 'restore.sh'), tarball, '--target-url', dbUrl('drill_fail'), '--create-db', '--yes', '--storage-target-bucket', 'rec-fail', '--uploads-dest', join(WORK, 'fail-local')],
    drEnv({ ...spacesEnv(simFail.endpoint, 'rec-fail'), DR_LOCAL_ONLY: '1' }), { allowFail: true });
  const failLog = failRun.stderr || '';
  check('C9', 'restore failure is not reported as success; ambiguous or unsafe restores refused',
    failRun.status !== 0 && !/RESTORE OK/.test(failLog) && /object-storage restore FAILED/.test(failLog)
    && noTarget.status !== 0 && /--storage-target-bucket/.test(noTarget.stderr) && guardDbExists === '0'
    && mismatch.status !== 0 && /does not match/.test(mismatch.stderr)
    && nonLoop.status !== 0 && /not a loopback/.test(nonLoop.stderr)
    && unsafe.status !== 0 && /unsafe archive member/.test(unsafe.stderr) && !escaped,
    {
      injectedObjectFault: { exit: failRun.status, reportedOk: /RESTORE OK/.test(failLog), message: (failLog.match(/object-storage restore FAILED[^\n]*/) || [''])[0].replace(/\x1b\[[0-9;]*m/g, '').slice(0, 220) },
      noTargetBucket: { exit: noTarget.status, databaseCreated: guardDbExists !== '0' },
      targetMismatch: { exit: mismatch.status },
      nonLoopbackEndpointInLocalMode: { exit: nonLoop.status },
      unsafeArchive: { exit: unsafe.status, fileEscaped: escaped },
    });

  // ── CONTROL: the pre-Phase-7A upload code (git HEAD~ version) ──
  const old = spawnSync('git', ['show', 'eff19b7:backend/scripts/dr/spaces-sync.mjs'], { cwd: BACKEND, encoding: 'utf8' });
  if (old.status === 0) {
    const oldPath = join(DR, `.spaces-sync-pre-p7a-${process.pid}.mjs`);
    writeFileSync(oldPath, old.stdout);
    try {
      const pkgDir = join(WORK, 'ctl'); mkdirSync(pkgDir); spawnSync('tar', ['-xzf', tarball, '-C', pkgDir]);
      const up = join(pkgDir, readdirSync(pkgDir)[0], 'uploads');
      run(process.execPath, [oldPath, 'upload', up], drEnv(spacesEnv(sim.endpoint, 'rec-control')));
      const st = (await anonGet(sim.endpoint, 'rec-control', DOC_KEY)).status;
      report.control = { description: 'pre-Phase-7A spaces-sync.mjs upload (commit eff19b7) on the same package', confidentialAnonymousGet: st, detectsRR01: st === 200 };
    } finally { rmSync(oldPath, { force: true }); }
  }
  report.egressAttempts = existsSync(join(WORK, 'egress.jsonl')) ? readFileSync(join(WORK, 'egress.jsonl'), 'utf8').split('\n').filter((l) => l && !/"kind":"listen-rebind"/.test(l)).length : 0;
}

let failed = false;
try { await main(); } catch (e) { failed = true; report.error = String(e?.stack || e).replace(PG_PASSWORD, '***').split('\n').slice(0, 8).join('\n'); console.error(`[drill] ERROR ${e?.message || e}`); }
report.finishedAt = new Date().toISOString();
const fails = report.checks.filter((c) => c.outcome !== 'PASS').length;
report.summary = { checks: report.checks.length, pass: report.checks.length - fails, fail: fails, error: failed, controlDetectsRR01: report.control?.detectsRR01 ?? null };
const txt = JSON.stringify(report, null, 2).split(WORK).join('<work>').split(tmpdir()).join('<tmp>');
if (OUT) writeFileSync(OUT, txt + '\n');
console.log(JSON.stringify(report.summary));
process.exit(failed || fails || report.checks.length !== 11 ? 1 : 0);
