// ─────────────────────────────────────────────────────────────────────────────
// Phase 7A-RBAC Package A — D-07 / REV-078 acceptance tests (authorization
// §3 A7, tests 1–16) for the safe permission operations, on a THROWAWAY local
// PostgreSQL cluster (initdb in a temp directory, loopback, deleted at the
// end). Synthetic data only.
//
//   node --test --test-concurrency=1 scripts/permissions/tests/permission-safety.test.mjs
//
// The schema is installed through the supported path (release-migrate install,
// working-tree fixture mode). The Roles UI path is exercised through the REAL
// RolesService (src/roles/roles.service.ts, loaded with ts-node) against the
// same database, so test 12 checks the actual coordination, not a stand-in.
// ─────────────────────────────────────────────────────────────────────────────
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { startThrowawayCluster } from '../../release/lib/throwaway-pg.mjs';
import { run as releaseRun, FIXTURE_BUILD } from '../../release/release-migrate.mjs';
import { run as adminRun, core } from '../permission-admin.mjs';

const BACKEND = resolve(new URL('../../../', import.meta.url).pathname);
const require = createRequire(join(BACKEND, 'package.json'));
const { Client, Pool } = require('pg');
const HEAD = spawnSync('git', ['-C', BACKEND, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
const TS_NODE = join(BACKEND, 'node_modules', '.bin', 'ts-node');
const catalog = core.loadCatalog();
const TPL = 'p7_val_rbac_tpl';      // release-installed, no roles
const TPL_FI = 'p7_val_rbac_tpl_fi'; // + P1 fresh install
let cluster; let n = 0; let scratch;

async function withDb(db, fn) { const c = new Client({ connectionString: cluster.url(db) }); await c.connect(); try { return await fn(c); } finally { await c.end(); } }
function copyOf(tpl) { const db = `p7_val_rbac_${++n}`; cluster.psql('postgres', `CREATE DATABASE "${db}" TEMPLATE "${tpl}"`); return db; }
const admin = (db, o) => adminRun({ url: cluster.url(db), localOnly: true, env: { NODE_ENV: 'test' }, skipGitCheck: true, releaseSha: HEAD, ...o });
/** Every row of the permission state + history + audit, hashed. */
async function stateHash(c) {
  const q = async (sql) => (await c.query(sql)).rows.map((r) => Object.values(r).join('|')).join('\n');
  return core.sha256([
    await q(`SELECT r.name, p.name FROM role_permissions rp JOIN roles r ON r.id = rp."roleId" JOIN permissions p ON p.id = rp."permissionId" ORDER BY 1, 2`),
    await q(`SELECT name, module, action FROM permissions ORDER BY name`),
    await q(`SELECT id, name, description, "isSystem", "deletedAt" FROM roles ORDER BY id`),
    await q(`SELECT id FROM role_permission_changes ORDER BY id`),
    await q(`SELECT id FROM audit_logs ORDER BY id`),
  ].join('\n#\n'));
}
const grantsOf = async (c, role) => (await c.query(`SELECT p.name FROM role_permissions rp JOIN roles r ON r.id = rp."roleId" JOIN permissions p ON p.id = rp."permissionId" WHERE r.name = $1 ORDER BY 1`, [role])).rows.map((r) => r.name);
const roleId = async (c, role) => (await c.query(`SELECT id FROM roles WHERE name = $1`, [role])).rows[0].id;
const count = async (c, sql, p = []) => (await c.query(sql, p)).rows[0].n;
/** A grant made outside every supported path (simulates an unknown historical change). */
async function rawGrant(c, role, perm, op) {
  if (op === 'GRANT') await c.query(`INSERT INTO role_permissions ("roleId","permissionId") SELECT r.id, p.id FROM roles r, permissions p WHERE r.name = $1 AND p.name = $2`, [role, perm]);
  else await c.query(`DELETE FROM role_permissions rp USING roles r, permissions p WHERE rp."roleId" = r.id AND rp."permissionId" = p.id AND r.name = $1 AND p.name = $2`, [role, perm]);
}
async function draftAndApply(db, id, entries, extra = {}) {
  const d = await admin(db, { command: 'draft', id, approvalRef: `TEST-${id}`, entries });
  assert.equal(d.outcome, 'OK', JSON.stringify(d.refusal));
  const cs = d.result;
  const a = await admin(db, { command: 'apply', changeSet: cs, checksum: cs.checksum, ...extra });
  return { cs, a };
}
function tsNode(script, db, args = [], env = {}) {
  return spawnSync(TS_NODE, ['--transpile-only', script, ...args], { cwd: BACKEND, encoding: 'utf8', timeout: 180_000,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: cluster.url(db), NODE_ENV: 'test', SEED_ADMIN_EMAIL: 'admin@example.invalid', SEED_ADMIN_PASSWORD: 'Synthetic-Only-Pa55!', ...env } });
}

before(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'tw-rbac-'));
  cluster = await startThrowawayCluster('rbac');
  cluster.psql('postgres', `CREATE DATABASE "${TPL}"`);
  const ev = await releaseRun({ command: 'install', url: cluster.url(TPL), localOnly: true, env: { NODE_ENV: 'test' }, fixtureBuild: FIXTURE_BUILD });
  assert.equal(ev.outcome, 'OK', JSON.stringify(ev.refusal));
  cluster.psql('postgres', `CREATE DATABASE "${TPL_FI}" TEMPLATE "${TPL}"`);
  const fi = await admin(TPL_FI, { command: 'fresh-install' });
  assert.equal(fi.outcome, 'OK', JSON.stringify(fi.refusal));
});
after(() => { cluster?.stop(); if (scratch) rmSync(scratch, { recursive: true, force: true }); });

test('A7-13 fresh installation creates exactly the approved defaults, with history and one audit entry', async () => {
  await withDb(TPL_FI, async (c) => {
    for (const r of catalog.roles) assert.deepEqual(await grantsOf(c, r.name), [...r.permissions].sort(), r.name);
    assert.equal(await count(c, `SELECT count(*)::int n FROM roles`), catalog.roles.length);
    assert.equal(await count(c, `SELECT count(*)::int n FROM roles WHERE "isSystem"`), catalog.roles.length);
    const total = catalog.roles.reduce((s, r) => s + r.permissions.length, 0);
    assert.equal(await count(c, `SELECT count(*)::int n FROM role_permissions`), total);
    assert.equal(await count(c, `SELECT count(*)::int n FROM role_permission_changes WHERE source = 'FRESH_INSTALL' AND operation = 'GRANT'`), total);
    assert.equal(await count(c, `SELECT count(*)::int n FROM audit_logs WHERE action = 'PERMISSIONS_FRESH_INSTALL'`), 1);
    // Explicit lists, not wildcards: the explicit-only permission and the
    // legacy baseline definitions are held by nobody.
    assert.equal(await count(c, `SELECT count(*)::int n FROM role_permissions rp JOIN permissions p ON p.id = rp."permissionId" WHERE p.name = ANY($1::text[])`, [catalog.explicitOnly]), 0);
    assert.equal(await count(c, `SELECT count(*)::int n FROM role_permissions rp JOIN permissions p ON p.id = rp."permissionId" WHERE NOT (p.name = ANY($1::text[]))`, [catalog.permissions.map((p) => p.name)]), 0);
  });
});

test('A7-14 fresh initialization refuses an existing installation (and a database with only roles)', async () => {
  const db = copyOf(TPL_FI);
  const before = await withDb(db, stateHash);
  const r = await admin(db, { command: 'fresh-install' });
  assert.equal(r.refusal?.code, 'FRESH_INSTALL_REFUSED');
  assert.equal(await withDb(db, stateHash), before);
  const db2 = copyOf(TPL);
  await withDb(db2, (c) => c.query(`INSERT INTO roles (id, name, "updatedAt") VALUES ('r-pre', 'Pre-existing role', now())`));
  assert.equal((await admin(db2, { command: 'fresh-install' })).refusal?.code, 'FRESH_INSTALL_REFUSED');
  assert.equal(await withDb(db2, (c) => count(c, `SELECT count(*)::int n FROM role_permissions`)), 0);
});

test('A7-1/2/3 registering a new permission grants it to nobody — System Admin and Read Only included', async () => {
  const db = copyOf(TPL_FI);
  const extended = JSON.parse(JSON.stringify(catalog));
  extended.permissions.push({ name: 'widgets:read', module: 'widgets', action: 'read' }, { name: 'widgets:approve', module: 'widgets', action: 'approve' });
  core.validateCatalog(extended);
  extended.sha256 = core.sha256(core.canonical(extended));
  await withDb(db, async (c) => {
    const grantsBefore = await core.grantSetHash(c);
    const r = await core.registerDefinitions(c, { catalog: extended });
    assert.deepEqual(r.registered.sort(), ['widgets:approve', 'widgets:read']);
    assert.equal(await core.grantSetHash(c), grantsBefore, 'P2 changed a grant');
    assert.equal(await count(c, `SELECT count(*)::int n FROM permissions WHERE name LIKE 'widgets:%'`), 2);
    assert.equal(await count(c, `SELECT count(*)::int n FROM role_permissions rp JOIN permissions p ON p.id = rp."permissionId" WHERE p.name LIKE 'widgets:%'`), 0);
    assert.ok(!(await grantsOf(c, 'System Admin')).includes('widgets:approve'), 'System Admin received a new permission');
    assert.ok(!(await grantsOf(c, 'Read Only')).includes('widgets:read'), 'Read Only received a new :read permission');
    // Idempotent.
    const again = await core.registerDefinitions(c, { catalog: extended });
    assert.equal(again.registered.length, 0);
  });
});

test('A7-4/5/6/7 reconciliation is read-only: custom grants and revocations survive; unknown absences are reported, never restored', async () => {
  const db = copyOf(TPL_FI);
  // Recorded custom grant + recorded revocation through an approved change set (P5).
  const { a } = await draftAndApply(db, 'cs-custom-and-revoke', [
    { operation: 'GRANT', role: { name: 'Recruiter' }, permission: { name: 'finance:read' } },
    { operation: 'REVOKE', role: { name: 'HR Manager' }, permission: { name: 'logs:read' } },
  ]);
  assert.equal(a.outcome, 'OK', JSON.stringify(a.refusal));
  // Changes outside every supported path: origin/intent unknown.
  await withDb(db, async (c) => { await rawGrant(c, 'Compliance Officer', 'reports:read', 'REVOKE'); await rawGrant(c, 'Finance', 'vehicles:read', 'GRANT'); });
  const before = await withDb(db, stateHash);
  const rep = await admin(db, { command: 'report' });
  assert.equal(rep.outcome, 'OK', JSON.stringify(rep.refusal));
  assert.equal(await withDb(db, stateHash), before, 'A7-7: the report changed the database');
  const role = (name) => rep.result.roles.find((r) => r.name === name);
  assert.deepEqual(role('Recruiter').extraGrants.recordedCustomGrant.map((x) => x.permission), ['finance:read']);
  assert.deepEqual(role('HR Manager').missingDefaults.recordedRevocation.map((x) => x.permission), ['logs:read']);
  assert.deepEqual(role('Compliance Officer').missingDefaults.unknownHistory, ['reports:read']);
  assert.deepEqual(role('Finance').extraGrants.unknownOrigin, ['vehicles:read']);
  assert.ok(role('Compliance Officer').candidateEntries.every((e) => e.requiresApproval));
  assert.match(rep.result.proposedChanges, /^NONE_AUTOMATIC/);
  assert.equal(role('System Admin').status, 'MATCHES');
  // The legacy command (now the same read-only report) and the seed (P3 only)
  // change nothing either.
  const sync = tsNode('prisma/sync-permissions.ts', db);
  assert.equal(sync.status, 0, sync.stderr);
  const seed = tsNode('prisma/seed.ts', db);
  assert.equal(seed.status, 0, seed.stderr.slice(-2000));
  await withDb(db, async (c) => {
    assert.ok((await grantsOf(c, 'Recruiter')).includes('finance:read'), 'A7-4: custom grant removed');
    assert.ok(!(await grantsOf(c, 'HR Manager')).includes('logs:read'), 'A7-5: recorded revocation restored');
    assert.ok(!(await grantsOf(c, 'Compliance Officer')).includes('reports:read'), 'A7-6: unknown absence restored');
    assert.ok((await grantsOf(c, 'Finance')).includes('vehicles:read'), 'unknown-origin extra grant removed');
  });
});

test('A7-8 an apply without an approved, checksummed change set is refused', async () => {
  const db = copyOf(TPL_FI);
  const before = await withDb(db, stateHash);
  assert.equal((await admin(db, { command: 'apply' })).refusal?.code, 'CHANGE_SET_REQUIRED');
  const d = await admin(db, { command: 'draft', id: 'cs-no-checksum', approvalRef: 'TEST', entries: [{ operation: 'GRANT', role: { name: 'Recruiter' }, permission: { name: 'finance:read' } }] });
  assert.equal((await admin(db, { command: 'apply', changeSet: d.result })).refusal?.code, 'CHANGE_SET_CHECKSUM_MISMATCH');
  const noRef = { ...d.result, approvalRef: '' };
  assert.equal((await admin(db, { command: 'apply', changeSet: noRef, checksum: core.changeSetChecksum(noRef) })).refusal?.code, 'CHANGE_SET_INVALID');
  const tampered = JSON.parse(JSON.stringify(d.result)); tampered.entries[0].permission.name = 'roles:update';
  assert.equal((await admin(db, { command: 'apply', changeSet: tampered, checksum: d.result.checksum })).refusal?.code, 'CHANGE_SET_CHECKSUM_MISMATCH');
  assert.equal((await admin(db, { command: 'apply', changeSet: d.result, checksum: d.result.checksum, releaseSha: 'f'.repeat(40) })).refusal?.code, 'RELEASE_SHA_MISMATCH');
  assert.equal(await withDb(db, stateHash), before);
});

test('A7-9 stale, repeated or foreign change sets are refused', async () => {
  const db = copyOf(TPL_FI);
  const d = await admin(db, { command: 'draft', id: 'cs-stale', approvalRef: 'TEST', entries: [{ operation: 'GRANT', role: { name: 'Recruiter' }, permission: { name: 'finance:read' } }] });
  // The affected role changes after review → the fingerprint differs.
  await withDb(db, (c) => rawGrant(c, 'Recruiter', 'vehicles:read', 'GRANT'));
  const before = await withDb(db, stateHash);
  const r = await admin(db, { command: 'apply', changeSet: d.result, checksum: d.result.checksum });
  assert.equal(r.refusal?.code, 'STALE_CHANGE_SET');
  assert.equal(await withDb(db, stateHash), before);
  // Bound to one database: the same change set on another copy is refused.
  const other = copyOf(TPL_FI);
  assert.equal((await admin(other, { command: 'apply', changeSet: d.result, checksum: d.result.checksum })).refusal?.code, 'TARGET_MISMATCH');
  // Applied once; a replay is refused.
  const db3 = copyOf(TPL_FI);
  const { cs, a } = await draftAndApply(db3, 'cs-once', [{ operation: 'REVOKE', role: { name: 'Finance' }, permission: { name: 'logs:read' } }]);
  assert.equal(a.outcome, 'OK', JSON.stringify(a.refusal));
  const replay = await admin(db3, { command: 'apply', changeSet: cs, checksum: cs.checksum });
  assert.equal(replay.refusal?.code, 'CHANGE_SET_ALREADY_APPLIED');
  // An expected-previous state that no longer holds (concurrent identical change).
  const db4 = copyOf(TPL_FI);
  const d4 = await admin(db4, { command: 'draft', id: 'cs-prev', approvalRef: 'TEST', entries: [{ operation: 'REVOKE', role: { name: 'Finance' }, permission: { name: 'logs:read' } }] });
  await withDb(db4, (c) => rawGrant(c, 'Finance', 'logs:read', 'REVOKE'));
  assert.equal((await admin(db4, { command: 'apply', changeSet: d4.result, checksum: d4.result.checksum })).refusal?.code, 'STALE_CHANGE_SET');
});

test('A7-10 an injected failure mid-apply rolls back the complete change set', async () => {
  const db = copyOf(TPL_FI);
  const d = await admin(db, { command: 'draft', id: 'cs-fault', approvalRef: 'TEST', entries: [
    { operation: 'GRANT', role: { name: 'Recruiter' }, permission: { name: 'finance:read' } },
    { operation: 'REVOKE', role: { name: 'HR Manager' }, permission: { name: 'logs:read' } },
    { operation: 'GRANT', role: { name: 'Finance' }, permission: { name: 'vehicles:read' } },
  ] });
  const before = await withDb(db, stateHash);
  const r = await admin(db, { command: 'apply', changeSet: d.result, checksum: d.result.checksum, testHooks: { afterEntry: async (i) => { if (i === 1) throw new Error('injected failure after entry 2 of 3'); } } });
  assert.equal(r.refusal?.code, 'FAILED_ROLLED_BACK');
  assert.match(r.refusal.detail.message, /injected failure/);
  assert.equal(await withDb(db, stateHash), before, 'partial change set left behind');
  // The same, unmodified change set then applies cleanly.
  const ok = await admin(db, { command: 'apply', changeSet: d.result, checksum: d.result.checksum });
  assert.equal(ok.outcome, 'OK', JSON.stringify(ok.refusal));
  assert.equal(ok.result.applied, 3);
});

test('A7-11 an audit-write failure rolls back the permission changes', async () => {
  const db = copyOf(TPL_FI);
  const d = await admin(db, { command: 'draft', id: 'cs-audit', approvalRef: 'TEST', entries: [{ operation: 'REVOKE', role: { name: 'Recruiter' }, permission: { name: 'logs:read' } }] });
  const before = await withDb(db, stateHash);
  // A real database error from the audit INSERT (NOT NULL violation on id).
  const r = await admin(db, { command: 'apply', changeSet: d.result, checksum: d.result.checksum, testHooks: { auditRow: (row) => ({ ...row, id: null }) } });
  assert.equal(r.refusal?.code, 'FAILED_ROLLED_BACK');
  assert.equal(r.refusal.detail.sqlstate, '23502'); // not_null_violation raised by PostgreSQL on audit_logs
  assert.equal(await withDb(db, stateHash), before);
  assert.ok((await withDb(db, (c) => grantsOf(c, 'Recruiter'))).includes('logs:read'));
});

test('A7-UTC permission history and audit use UTC even when the session uses a different zone', async () => {
  await withDb(copyOf(TPL), async (c) => {
    await c.query("SET TIME ZONE 'Asia/Hebron'");
    const before = (await c.query("SELECT (clock_timestamp() AT TIME ZONE 'UTC')::text AS t")).rows[0].t;
    await core.freshInstall(c);
    const { rows } = await c.query(`
      SELECT source, count(*)::int AS n,
             bool_and(t BETWEEN $1::timestamp AND (clock_timestamp() AT TIME ZONE 'UTC') + interval '1 millisecond') AS ok
      FROM (
        SELECT 'history' AS source, "createdAt" AS t FROM role_permission_changes WHERE source='FRESH_INSTALL'
        UNION ALL
        SELECT 'audit', "createdAt" FROM audit_logs WHERE action='PERMISSIONS_FRESH_INSTALL'
      ) entries GROUP BY source ORDER BY source`, [before]);
    assert.deepEqual(rows.map(r => r.source), ['audit', 'history']);
    for (const row of rows) assert.ok(row.n > 0 && row.ok, row.source + ' must use UTC');
    assert.equal((await c.query('SHOW TIME ZONE')).rows[0].TimeZone, 'Asia/Hebron');
  });
});

test('A7-12 concurrent Roles UI edits (real RolesService) and change sets stay consistent; no request sees an empty role', async () => {
  const db = copyOf(TPL_FI);
  // Load the real service with ts-node (transpile only) and a real Prisma client.
  require('reflect-metadata');
  require('ts-node').register({ transpileOnly: true, project: join(BACKEND, 'tsconfig.json') });
  const { RolesService } = require(join(BACKEND, 'src', 'roles', 'roles.service.ts'));
  const { AuditLogService } = require(join(BACKEND, 'src', 'logs', 'audit-log.service.ts'));
  const { PrismaClient } = require('@prisma/client');
  const { PrismaPg } = require('@prisma/adapter-pg');
  const pool = new Pool({ connectionString: cluster.url(db), max: 8 });
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  const svc = new RolesService(prisma, new AuditLogService(prisma, { get: () => null }), { client: () => prisma });
  try {
    const hrId = await withDb(db, (c) => roleId(c, 'HR Manager'));
    const perms = new Map((await prisma.permission.findMany()).map((p) => [p.name, p.id]));
    const hrDefaults = catalog.roles.find((r) => r.name === 'HR Manager').permissions;
    // Watcher: a separate connection samples the role's grant count throughout.
    let minSeen = Infinity; let stop = false; let samples = 0;
    const watcher = (async () => { await withDb(db, async (c) => { while (!stop) { minSeen = Math.min(minSeen, await count(c, `SELECT count(*)::int n FROM role_permissions WHERE "roleId" = $1`, [hrId])); samples++; } }); })();
    // Change set drafted on the reviewed state: revoke HR Manager users:override.
    const d = await admin(db, { command: 'draft', id: 'cs-concurrent', approvalRef: 'TEST', entries: [{ operation: 'REVOKE', role: { name: 'HR Manager' }, permission: { name: 'users:override' } }] });
    // Roles UI edit: drop logs:read, add vehicles:export — issued concurrently.
    const uiTarget = hrDefaults.filter((p) => p !== 'logs:read').concat('vehicles:export').map((p) => perms.get(p));
    const [ui, cs] = await Promise.all([
      svc.update(hrId, { permissionIds: uiTarget }, null),
      admin(db, { command: 'apply', changeSet: d.result, checksum: d.result.checksum }),
    ]);
    // Several more UI edits racing each other.
    await Promise.all([1, 2, 3].map((k) => svc.update(hrId, { permissionIds: uiTarget.slice(0, uiTarget.length - k) }, null).catch((e) => e)));
    stop = true; await watcher;
    assert.ok(ui?.id === hrId, 'Roles UI update failed');
    // Serialization: either the change set ran first (then the UI edit, which
    // replaces the set, re-adds users:override as a recorded ROLES_UI grant) or
    // the UI edit ran first (then the change set is STALE and changes nothing).
    assert.ok(cs.outcome === 'OK' || cs.refusal?.code === 'STALE_CHANGE_SET', JSON.stringify(cs.refusal));
    assert.ok(samples > 3 && minSeen > 0, `a reader observed an empty role (min ${minSeen} over ${samples} samples)`);
    await withDb(db, async (c) => {
      // History replays to exactly the current state (every change recorded once, in order).
      const hist = (await c.query(`SELECT "permissionName", operation FROM role_permission_changes WHERE "roleId" = $1 ORDER BY "createdAt", id`, [hrId])).rows;
      const replay = new Set();
      for (const h of hist) { if (h.operation === 'GRANT') { assert.ok(!replay.has(h.permissionName), `double grant ${h.permissionName}`); replay.add(h.permissionName); } else { assert.ok(replay.has(h.permissionName), `revoke of absent ${h.permissionName}`); replay.delete(h.permissionName); } }
      assert.deepEqual([...replay].sort(), await grantsOf(c, 'HR Manager'));
      const ui = await count(c, `SELECT count(*)::int n FROM audit_logs WHERE entity = 'Role' AND action = 'UPDATE' AND "entityId" = $1`, [hrId]);
      assert.equal(ui, 4, 'one audit entry per committed Roles UI update');
      const rolesUiHist = await count(c, `SELECT count(*)::int n FROM role_permission_changes WHERE "roleId" = $1 AND source = 'ROLES_UI'`, [hrId]);
      assert.ok(rolesUiHist >= 2);
    });
    // A Roles UI audit failure rolls the UI change back too.
    const beforeAudit = await withDb(db, stateHash);
    const failing = new RolesService(prisma, { logInTx: async () => { throw new Error('injected audit failure'); } }, { client: () => prisma });
    await assert.rejects(failing.update(hrId, { permissionIds: [perms.get('dashboard:read')] }, null), /injected audit failure/);
    assert.equal(await withDb(db, stateHash), beforeAudit);
  } finally {
    await prisma.$disconnect(); await pool.end();
  }
});

test('A7-15 legacy unsafe commands cannot reset established grants', async () => {
  const db = copyOf(TPL_FI);
  await draftAndApply(db, 'cs-legacy', [{ operation: 'REVOKE', role: { name: 'HR Manager' }, permission: { name: 'logs:read' } }, { operation: 'GRANT', role: { name: 'Recruiter' }, permission: { name: 'finance:read' } }]);
  await withDb(db, (c) => rawGrant(c, 'Finance', 'logs:read', 'REVOKE'));
  const before = await withDb(db, stateHash);
  const results = {
    'sync --apply': tsNode('prisma/sync-permissions.ts', db, ['--apply']),
    'sync --force': tsNode('prisma/sync-permissions.ts', db, ['--force']),
    'seed-admin.ts': tsNode('prisma/seed-admin.ts', db),
    'add-logs-permission.ts': tsNode('prisma/add-logs-permission.ts', db),
    'grant-agency-manager-attendance.ts': tsNode('scripts/saas/grant-agency-manager-attendance.ts', db),
    'seed.js': spawnSync(process.execPath, ['prisma/seed.js'], { cwd: BACKEND, encoding: 'utf8', env: { PATH: process.env.PATH, DATABASE_URL: cluster.url(db) } }),
  };
  for (const [k, r] of Object.entries(results)) assert.equal(r.status, 3, `${k}: exit ${r.status} ${r.stderr?.slice(-300)}`);
  assert.equal(await withDb(db, stateHash), before, 'a legacy command changed the database');
  // The report form of the old command and the canonical seed (P3) on an
  // existing installation keep every established grant.
  const grantsBefore = await withDb(db, core.grantSetHash);
  assert.equal(tsNode('prisma/sync-permissions.ts', db).status, 0);
  const seed = tsNode('prisma/seed.ts', db);
  assert.equal(seed.status, 0, seed.stderr.slice(-2000));
  assert.match(seed.stdout, /Existing installation: grants untouched/);
  assert.equal(await withDb(db, core.grantSetHash), grantsBefore, 'seed.ts changed established grants');
});

test('A7-16 non-local targets and unsafe environments are refused before connecting', async () => {
  const db = copyOf(TPL_FI);
  const before = await withDb(db, stateHash);
  const base = { command: 'register', url: cluster.url(db), localOnly: true, env: { NODE_ENV: 'test' }, releaseSha: HEAD, skipGitCheck: true };
  const cases = [
    [{ localOnly: false }, 'LOCAL_ONLY_FLAG_MISSING'],
    [{ env: { NODE_ENV: 'production' } }, 'PRODUCTION_ENVIRONMENT'],
    [{ url: 'postgresql://u:p@db.example.invalid:5432/p7_val_rbac_x' }, 'NON_LOOPBACK_HOST'],
    [{ url: cluster.url('tempworks_production'), allowDb: 'tempworks_production' }, 'DATABASE_NAME_NOT_LOCAL'],
    [{ url: cluster.url('tempworks') }, 'DATABASE_NAME_NOT_LOCAL'],
    [{ releaseSha: undefined }, 'RELEASE_SHA_REQUIRED'],
    [{ skipGitCheck: false, releaseSha: '0'.repeat(40) }, 'RELEASE_SHA_MISMATCH'],
    [{ skipGitCheck: true, env: { NODE_ENV: 'development' }, releaseSha: '0'.repeat(40) }, 'RELEASE_SHA_MISMATCH'], // the test bypass is test-only
  ];
  for (const [o, code] of cases) {
    for (const command of ['register', 'fresh-install', 'apply', 'report']) {
      const r = await adminRun({ ...base, command, ...o });
      if (command === 'report' && /RELEASE_SHA/.test(code)) assert.notEqual(r.refusal?.code, 'RELEASE_SHA_MISMATCH');
      else assert.equal(r.refusal?.code, code, `${command} ${JSON.stringify(o)}`);
    }
  }
  // The CLI itself, end to end.
  const cli = spawnSync(process.execPath, ['scripts/permissions/permission-admin.mjs', 'report', `--url=postgresql://u:p@db.example.invalid:5432/x`, '--local-only'], { cwd: BACKEND, encoding: 'utf8', env: { PATH: process.env.PATH } });
  assert.equal(cli.status, 1); assert.match(cli.stdout, /NON_LOOPBACK_HOST/);
  assert.equal(await withDb(db, stateHash), before);
});

test('A7-P3 new-role initialization creates absent catalog roles only and never touches existing ones', async () => {
  const db = copyOf(TPL_FI);
  await withDb(db, async (c) => {
    await rawGrant(c, 'Finance', 'logs:read', 'REVOKE');
    // Remove "Agency User" completely (no grants, no row) to make it genuinely new.
    await c.query(`DELETE FROM role_permissions WHERE "roleId" = (SELECT id FROM roles WHERE name = 'Agency User')`);
    await c.query(`DELETE FROM roles WHERE name = 'Agency User'`);
  });
  const financeBefore = await withDb(db, (c) => grantsOf(c, 'Finance'));
  const r = await admin(db, { command: 'init-roles' });
  assert.equal(r.outcome, 'OK', JSON.stringify(r.refusal));
  assert.deepEqual(r.result.created.map((x) => x.name), ['Agency User']);
  await withDb(db, async (c) => {
    assert.deepEqual(await grantsOf(c, 'Agency User'), [...catalog.roles.find((x) => x.name === 'Agency User').permissions].sort());
    assert.deepEqual(await grantsOf(c, 'Finance'), financeBefore);
    assert.equal(await count(c, `SELECT count(*)::int n FROM role_permission_changes WHERE source = 'ROLE_INIT'`), catalog.roles.find((x) => x.name === 'Agency User').permissions.length);
  });
});

test('A7-history the history table rejects inconsistent rows and is never a tenant grant model', async () => {
  await withDb(TPL_FI, async (c) => {
    await assert.rejects(c.query(`INSERT INTO role_permission_changes (id,"roleId","roleName","permissionId","permissionName",operation,"previousState","newState",source) VALUES ('x','r','R','p','a:b','GRANT','GRANTED','ABSENT','ROLES_UI')`), /role_permission_changes_chk/);
    await assert.rejects(c.query(`INSERT INTO role_permission_changes (id,"roleId","roleName","permissionId","permissionName",operation,"previousState","newState",source) VALUES ('y','r','R','p','a:b','GRANT','ABSENT','GRANTED','CHANGE_SET')`), /role_permission_changes_chk/);
    await assert.rejects(c.query(`INSERT INTO role_permission_changes (id,"roleId","roleName","permissionId","permissionName",operation,"previousState","newState",source,scope) VALUES ('z','r','R','p','a:b','GRANT','ABSENT','GRANTED','ROLES_UI','TENANT')`), /role_permission_changes_chk/);
    assert.equal(await count(c, `SELECT count(*)::int n FROM membership_permission_overrides`), 0);
  });
  // The effective-permission resolver does not read the history table.
  const src = readFileSync(join(BACKEND, 'src', 'auth', 'tenant-authority.ts'), 'utf8');
  assert.ok(!/rolePermissionChange|role_permission_changes/.test(src));
  writeFileSync(join(scratch, 'ok'), '1');
});

test('A7-NC negative control: the pre-D-07 sync (git 9779e19) DOES reset grants — the checks above would catch a regression', async () => {
  const db = copyOf(TPL_FI);
  await draftAndApply(db, 'cs-nc', [{ operation: 'REVOKE', role: { name: 'HR Manager' }, permission: { name: 'logs:read' } }, { operation: 'GRANT', role: { name: 'Recruiter' }, permission: { name: 'finance:read' } }]);
  const old = spawnSync('git', ['-C', BACKEND, 'show', '9779e19:backend/prisma/sync-permissions.ts'], { encoding: 'utf8' });
  assert.equal(old.status, 0, old.stderr);
  const f = join(scratch, 'old-sync-permissions.ts');
  writeFileSync(f, old.stdout.replace("from './pg-ssl'", `from '${join(BACKEND, 'prisma', 'pg-ssl')}'`).replace("join(__dirname, '../.env')", "'/nonexistent/.env'"));
  const histBefore = await withDb(db, (c) => count(c, `SELECT count(*)::int n FROM role_permission_changes`));
  const r = spawnSync(TS_NODE, ['--transpile-only', '--project', join(BACKEND, 'tsconfig.json'), f], { cwd: BACKEND, encoding: 'utf8', timeout: 120_000,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: cluster.url(db), NODE_PATH: join(BACKEND, 'node_modules') } });
  assert.equal(r.status, 0, r.stderr.slice(-1500));
  await withDb(db, async (c) => {
    assert.ok((await grantsOf(c, 'HR Manager')).includes('logs:read'), 'old sync did not restore the revocation (NC ineffective)');
    assert.ok(!(await grantsOf(c, 'Recruiter')).includes('finance:read'), 'old sync did not remove the custom grant (NC ineffective)');
    // ...and it recorded neither change: the history still ends in the revocation.
    assert.equal(await count(c, `SELECT count(*)::int n FROM role_permission_changes`), histBefore);
  });
});

// ── PD-REV082-01 (approved 2026-12-07) — the last-administrator invariant on
// permission change sets (P5): evaluated in the change set's own transaction,
// on its final state, with the ONE canonical definition
// (src/tenants/tenant-admin-invariant.ts via tenant-admin-pg-guard.ts),
// under the exclusive administration lock. Synthetic tenants only.
const ADMIN_PERM = 'tenants:manage-members';
const REVOKE_SA = { operation: 'REVOKE', role: { name: 'System Admin' }, permission: { name: ADMIN_PERM } };
let seq = 0;
/** A synthetic ACTIVE company with `admins` System Admin users homed in it (ACTIVE membership); `override` = an agency allow of manage-members. */
async function company(c, { admins = 1, override = false, status = 'ACTIVE' } = {}) {
  const k = `pd${++seq}`;
  const t = `t-${k}`; const a = `a-${k}`;
  await c.query(`INSERT INTO tenants (id, slug, name, status, region, "createdAt", "updatedAt") VALUES ($1, $2, $3, $4::"TenantStatus", 'eu', now(), now())`, [t, `pd-rev082-${k}`, `PD Tenant ${k}`, status]);
  await c.query(`INSERT INTO agencies (id, name, country, "contactPerson", email, phone, "tenantId", "createdAt", "updatedAt") VALUES ($1, $2, 'XX', 'C', $3, '0', $4, now(), now())`, [a, `PD Agency ${k}`, `${k}@example.invalid`, t]);
  const sa = await roleId(c, 'System Admin');
  const ro = await roleId(c, 'Read Only');
  const users = [];
  for (let i = 0; i < Math.max(admins, 1); i++) {
    const u = `u-${k}-${i}`;
    await c.query(`INSERT INTO users (id, email, "passwordHash", "firstName", "lastName", "roleId", "agencyId", status, "createdAt", "updatedAt") VALUES ($1, $2, 'x', 'Synthetic', 'User', $3, $4, 'ACTIVE', now(), now())`,
      [u, `${u}@example.invalid`, i < admins ? sa : ro, a]);
    await c.query(`INSERT INTO tenant_memberships (id, "userId", "tenantId", status, "joinedAt", "createdAt", "updatedAt") VALUES ($1, $2, $3, 'ACTIVE', now(), now(), now())`, [`m-${u}`, u, t]);
    users.push(u);
  }
  if (override) await c.query(`INSERT INTO agency_permission_overrides (id, "agencyId", permission, allow, "updatedAt") VALUES ($1, $2, $3, true, now())`, [`o-${k}`, a, ADMIN_PERM]);
  return { id: t, agency: a, users };
}
const membershipState = (c) => c.query(`SELECT md5(string_agg(id || status::text, ',' ORDER BY id)) h FROM tenant_memberships`).then((r) => r.rows[0].h);
const lockWaiters = (c) => count(c, `SELECT count(*)::int n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()`);
async function untilWaiters(c, n, ms = 10_000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if ((await lockWaiters(c)) >= n) return true; await new Promise((r) => setTimeout(r, 50)); } return false; }
function gate() { let open; const p = new Promise((r) => { open = r; }); return { p, open }; }

test('A7-17 PD-REV082-01 a change set that would leave an administered company without an administrator is refused on its FINAL state and rolled back completely (no grant, history, audit or applied mark); a pre-existing deficiency is reported, never remediated; the same change set stays eligible and applies once safe', async () => {
  const db = copyOf(TPL_FI);
  const w = await withDb(db, async (c) => ({ exposed: await company(c), safe: await company(c, { override: true }), deficient: await company(c, { admins: 0 }) }));
  const d = await admin(db, { command: 'draft', id: 'cs-pd-last-admin', approvalRef: 'TEST-PD-REV082-01', entries: [
    { operation: 'GRANT', role: { name: 'Recruiter' }, permission: { name: 'finance:read' } }, REVOKE_SA,
    { operation: 'GRANT', role: { name: 'Finance' }, permission: { name: 'vehicles:read' } },
  ] });
  assert.equal(d.outcome, 'OK', JSON.stringify(d.refusal));
  const before = await withDb(db, stateHash);
  const memBefore = await withDb(db, membershipState);
  const seen = [];
  const r = await admin(db, { command: 'apply', changeSet: d.result, checksum: d.result.checksum, testHooks: { afterEntry: async (i) => { seen.push(i); } } });
  assert.equal(r.refusal?.code, 'TENANT_LAST_ADMINISTRATOR', JSON.stringify(r.refusal ?? r.result));
  assert.equal(r.refusal.detail.decision, 'PD-REV082-01');
  assert.deepEqual(seen, [0, 1, 2], 'the invariant must be evaluated after the LAST entry (final state), not per entry');
  assert.deepEqual(r.refusal.detail.tenantsLeftWithoutAdministrator, [w.exposed.id]);
  assert.ok(r.refusal.detail.existingDeficiency.includes(w.deficient.id), 'pre-existing deficiency not reported');
  assert.equal(await withDb(db, stateHash), before, 'a refused change set left a grant, history or audit row behind');
  await withDb(db, async (c) => {
    assert.equal(await count(c, `SELECT count(*)::int n FROM role_permission_changes WHERE "changeSetId" = $1`, [d.result.id]), 0, 'refused change set marked applied');
    assert.ok((await grantsOf(c, 'System Admin')).includes(ADMIN_PERM));
    assert.equal(await membershipState(c), memBefore);
  });
  // An audit failure on a SAFE application of the guarded change set rolls back too.
  await withDb(db, (c) => c.query(`INSERT INTO agency_permission_overrides (id, "agencyId", permission, allow, "updatedAt") VALUES ('o-exposed', $1, $2, true, now())`, [w.exposed.agency, ADMIN_PERM]));
  const before2 = await withDb(db, stateHash);
  const af = await admin(db, { command: 'apply', changeSet: d.result, checksum: d.result.checksum, testHooks: { auditRow: (row) => ({ ...row, id: null }) } });
  assert.equal(af.refusal?.code, 'FAILED_ROLLED_BACK');
  assert.equal(await withDb(db, stateHash), before2);
  // Retry eligibility: unchanged change set, now safe → applied, impact recorded, nothing restored or remediated.
  const ok = await admin(db, { command: 'apply', changeSet: d.result, checksum: d.result.checksum });
  assert.equal(ok.outcome, 'OK', JSON.stringify(ok.refusal));
  assert.equal(ok.result.applied, 3);
  assert.deepEqual(ok.result.administrationImpact.tenantsLeftWithoutAdministrator, []);
  assert.ok(ok.result.administrationImpact.existingDeficiency.includes(w.deficient.id));
  await withDb(db, async (c) => {
    const audit = (await c.query(`SELECT changes FROM audit_logs WHERE action = 'PERMISSIONS_CHANGE_SET_APPLIED' AND "entityId" = $1`, [d.result.id])).rows[0];
    assert.ok(audit?.changes?.administrationImpact?.evaluated, 'administration impact missing from the change-set audit');
    assert.ok(!(await grantsOf(c, 'System Admin')).includes(ADMIN_PERM), 'the approved revocation was restored');
    // The deficient company was not "recovered": still no administrator, no new grant, member or override.
    assert.equal(await count(c, `SELECT count(*)::int n FROM agency_permission_overrides WHERE "agencyId" = $1`, [w.deficient.agency]), 0);
    assert.equal(await count(c, `SELECT count(*)::int n FROM tenant_memberships WHERE "tenantId" = $1`, [w.deficient.id]), 1);
    assert.equal(await count(c, `SELECT count(*)::int n FROM users u JOIN roles r ON r.id = u."roleId" WHERE u."agencyId" = $1 AND r.name = 'System Admin'`, [w.deficient.agency]), 0);
  });
  // Reconciliation and the canonical seed do not restore it either.
  assert.equal((await admin(db, { command: 'report' })).outcome, 'OK');
  const seed = tsNode('prisma/seed.ts', db);
  assert.equal(seed.status, 0, seed.stderr.slice(-2000));
  assert.ok(!(await withDb(db, (c) => grantsOf(c, 'System Admin'))).includes(ADMIN_PERM), 'seed/report restored the revocation');
  // Membership permission overrides stay inactive (REV-080).
  assert.equal(await withDb(db, (c) => count(c, `SELECT count(*)::int n FROM membership_permission_overrides`)), 0);
});

test('A7-18 PD-REV082-01 a change set that does not revoke the administrator capability is not refused; one that revokes it from a non-administrator role is evaluated and allowed', async () => {
  const db = copyOf(TPL_FI);
  await withDb(db, async (c) => { await company(c); await company(c, { admins: 2 }); });
  const { a } = await draftAndApply(db, 'cs-pd-unrelated', [{ operation: 'REVOKE', role: { name: 'HR Manager' }, permission: { name: 'logs:read' } }]);
  assert.equal(a.outcome, 'OK', JSON.stringify(a.refusal));
  assert.equal(a.result.administrationImpact ?? null, null);
  const g = await draftAndApply(db, 'cs-pd-grant-ro', [{ operation: 'GRANT', role: { name: 'Recruiter' }, permission: { name: ADMIN_PERM } }]);
  assert.equal(g.a.outcome, 'OK', JSON.stringify(g.a.refusal));
  const rv = await draftAndApply(db, 'cs-pd-revoke-ro', [{ operation: 'REVOKE', role: { name: 'Recruiter' }, permission: { name: ADMIN_PERM } }]);
  assert.equal(rv.a.outcome, 'OK', JSON.stringify(rv.a.refusal));
  assert.equal(rv.a.result.administrationImpact.evaluated, true);
  assert.deepEqual(rv.a.result.administrationImpact.tenantsLeftWithoutAdministrator, []);
  assert.ok(!(await withDb(db, (c) => grantsOf(c, 'Recruiter'))).includes(ADMIN_PERM), 'safe revocation not effective');
});

test('A7-19 PD-REV082-01 a change set waits for a concurrent tenant-local removal (shared administration lock) and is then judged on the committed state; a tenant-local change waits for a running change set', async () => {
  const db = copyOf(TPL_FI);
  const w = await withDb(db, (c) => company(c, { override: true }));
  // (a) tenant-local first: the override removal holds the SHARED lock (as lockTenantMembers does), not yet committed.
  const d = await admin(db, { command: 'draft', id: 'cs-pd-race-a', approvalRef: 'TEST', entries: [REVOKE_SA] });
  const local = new Client({ connectionString: cluster.url(db) }); await local.connect();
  const obs = new Client({ connectionString: cluster.url(db) }); await obs.connect();
  try {
    await local.query('BEGIN');
    await local.query(`SELECT pg_advisory_xact_lock_shared(hashtextextended('tempworks:role-permissions', 0))`);
    await local.query(`DELETE FROM agency_permission_overrides WHERE "agencyId" = $1 AND permission = $2`, [w.agency, ADMIN_PERM]);
    const pending = admin(db, { command: 'apply', changeSet: d.result, checksum: d.result.checksum });
    assert.ok(await untilWaiters(obs, 1), 'the change set did not wait for the tenant-local transaction');
    await local.query('COMMIT');
    const r = await pending;
    assert.equal(r.refusal?.code, 'TENANT_LAST_ADMINISTRATOR', 'the change set did not see the committed tenant-local removal');
    assert.deepEqual(r.refusal.detail.tenantsLeftWithoutAdministrator, [w.id]);
    assert.ok((await withDb(db, (c) => grantsOf(c, 'System Admin'))).includes(ADMIN_PERM));
    // (b) change set first: paused after its entries, holding the EXCLUSIVE lock; a tenant-local transaction waits.
    await obs.query(`INSERT INTO agency_permission_overrides (id, "agencyId", permission, allow, "updatedAt") VALUES ('o-back', $1, $2, true, now())`, [w.agency, ADMIN_PERM]);
    const d2 = await admin(db, { command: 'draft', id: 'cs-pd-race-b', approvalRef: 'TEST', entries: [REVOKE_SA] });
    const hold = gate(); const reached = gate();
    const cs = admin(db, { command: 'apply', changeSet: d2.result, checksum: d2.result.checksum, testHooks: { afterEntry: async () => { reached.open(); await hold.p; } } });
    await reached.p;
    await local.query('BEGIN');
    const localLock = local.query(`SELECT pg_advisory_xact_lock_shared(hashtextextended('tempworks:role-permissions', 0))`);
    assert.ok(await untilWaiters(obs, 1), 'a tenant-local transaction did not wait for the running change set');
    hold.open();
    const r2 = await cs;
    assert.equal(r2.outcome, 'OK', JSON.stringify(r2.refusal));
    await localLock;
    // After the change set committed, the tenant-local transaction sees the revocation: the override is now the
    // company's only source of administration (the application refuses its removal: HTTP suite, file 72).
    assert.equal(await count(local, `SELECT count(*)::int n FROM role_permissions rp JOIN roles r ON r.id = rp."roleId" JOIN permissions p ON p.id = rp."permissionId" WHERE r.name = 'System Admin' AND p.name = $1`, [ADMIN_PERM]), 0);
    await local.query('ROLLBACK');
  } finally { await local.end().catch(() => {}); await obs.end().catch(() => {}); }
});

test('A7-20 PD-REV082-01 concurrent change sets are serialized by the exclusive administration lock; history replays to the final state', async () => {
  const db = copyOf(TPL_FI);
  await withDb(db, (c) => company(c, { override: true }));
  const dA = await admin(db, { command: 'draft', id: 'cs-pd-cc-a', approvalRef: 'TEST', entries: [REVOKE_SA] });
  const dB = await admin(db, { command: 'draft', id: 'cs-pd-cc-b', approvalRef: 'TEST', entries: [{ operation: 'GRANT', role: { name: 'Recruiter' }, permission: { name: 'finance:read' } }] });
  const dC = await admin(db, { command: 'draft', id: 'cs-pd-cc-c', approvalRef: 'TEST', entries: [REVOKE_SA] });
  const obs = new Client({ connectionString: cluster.url(db) }); await obs.connect();
  try {
    const hold = gate(); const reached = gate();
    const a = admin(db, { command: 'apply', changeSet: dA.result, checksum: dA.result.checksum, testHooks: { afterEntry: async () => { reached.open(); await hold.p; } } });
    await reached.p;
    const b = admin(db, { command: 'apply', changeSet: dB.result, checksum: dB.result.checksum });
    const cc = admin(db, { command: 'apply', changeSet: dC.result, checksum: dC.result.checksum });
    assert.ok(await untilWaiters(obs, 2), 'concurrent change sets did not wait for the running one');
    hold.open();
    const [ra, rb, rc] = await Promise.all([a, b, cc]);
    assert.equal(ra.outcome, 'OK', JSON.stringify(ra.refusal));
    assert.equal(rb.outcome, 'OK', JSON.stringify(rb.refusal));
    assert.equal(rc.refusal?.code, 'STALE_CHANGE_SET', 'an identical revocation applied twice');
    const hist = (await obs.query(`SELECT "roleName", "permissionName", operation FROM role_permission_changes WHERE "changeSetId" IS NOT NULL ORDER BY "createdAt", id`)).rows;
    assert.equal(hist.length, 2);
    assert.ok(!(await grantsOf(obs, 'System Admin')).includes(ADMIN_PERM));
    assert.ok((await grantsOf(obs, 'Recruiter')).includes('finance:read'));
  } finally { await obs.end().catch(() => {}); }
});

test('A7-21 PD-REV082-01 apply without the administration guard is refused (fail closed) and changes nothing', async () => {
  const db = copyOf(TPL_FI);
  const d = await admin(db, { command: 'draft', id: 'cs-pd-noguard', approvalRef: 'TEST', entries: [{ operation: 'REVOKE', role: { name: 'HR Manager' }, permission: { name: 'logs:read' } }] });
  const before = await withDb(db, stateHash);
  await withDb(db, async (c) => {
    await assert.rejects(core.applyChangeSet(c, { changeSet: d.result, checksum: d.result.checksum, releaseSha: HEAD }), (e) => e.code === 'ADMINISTRATION_GUARD_REQUIRED');
  });
  assert.equal(await withDb(db, stateHash), before);
});

// ── Phase 7A-RBAC Package D — R-11 / D-02 catalog invariants ───────────────
test('R-11 Read Only defaults are exactly the reviewed allowlist; excluded modules and non-read permissions are refused', () => {
  const clone = () => JSON.parse(JSON.stringify(catalog));
  const refusal = (c) => { try { core.validateCatalog(c); return null; } catch (e) { return e.code ?? e.message; } };
  assert.equal(refusal(clone()), null, 'the shipped catalog must validate');
  const ro = (c) => c.roles.find((r) => r.name === 'Read Only');
  // A new :read permission does not reach Read Only by itself...
  const added = clone();
  added.permissions.push({ name: 'widgets:read', module: 'widgets', action: 'read', description: 'test' });
  assert.equal(refusal(added), null);
  assert.ok(!ro(added).permissions.includes('widgets:read'));
  // ...and a role edit that adds it without the reviewed allowlist is refused.
  const sneaked = clone(); sneaked.permissions.push({ name: 'widgets:read', module: 'widgets', action: 'read', description: 'test' });
  ro(sneaked).permissions.push('widgets:read');
  assert.equal(refusal(sneaked), 'CATALOG_INVALID');
  // Excluded modules can never be in the allowlist (finance, audit logs, users, roles, settings, recycle bin).
  for (const p of ['finance:read', 'logs:read', 'users:read', 'roles:read', 'settings:read', 'recycle-bin:read']) {
    const bad = clone(); bad.readOnlyAllowlist.push(p); ro(bad).permissions.push(p);
    assert.equal(refusal(bad), 'CATALOG_INVALID', `${p} accepted for Read Only`);
  }
  // Only :read permissions.
  const write = clone(); write.readOnlyAllowlist.push('employees:create'); ro(write).permissions.push('employees:create');
  assert.equal(refusal(write), 'CATALOG_INVALID');
  // A missing allowlist is refused.
  const none = clone(); delete none.readOnlyAllowlist;
  assert.equal(refusal(none), 'CATALOG_INVALID');
});

const preRbac = JSON.parse(readFileSync(new URL('../../../prisma/permissions/permission-catalog.pre-rbac.json', import.meta.url), 'utf8'));
test('D-02 final matrix: explicit-only permissions are in no default role; every non-legacy default grant carries an approval reference', () => {
  for (const r of catalog.roles) {
    for (const p of r.permissions) assert.ok(!(catalog.explicitOnly ?? []).includes(p), `${r.name} holds explicit-only ${p} by default`);
  }
  assert.ok(catalog.explicitOnly.includes('attendance:lock'));
  assert.ok(catalog.explicitOnly.includes('finance:bulk-create'));
  for (const [k, v] of Object.entries(catalog.approvals ?? {})) {
    assert.match(k, /^[A-Za-z ]+\|[a-z-]+:[a-z-]+$/);
    assert.ok(typeof v === 'string' && v.length > 0, `approval of ${k} is empty`);
    // An approval names either an added grant (in the matrix now) or an
    // approved removal (in the pre-RBAC defaults, no longer in the matrix).
    const [role, perm] = k.split('|');
    const now = catalog.roles.find((r) => r.name === role)?.permissions.includes(perm);
    const before = preRbac.roles.find((r) => r.name === role)?.permissions.includes(perm);
    assert.ok(now !== before, `approval ${k} names neither an addition nor a removal`);
  }
});
