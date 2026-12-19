// ─────────────────────────────────────────────────────────────────────────────
// Phase 7A-RBAC REV-082 — the D-01 last-active-tenant-administrator invariant
// on every operation that can directly take administration away:
//
//   - /users/:id deactivation (any non-ACTIVE status), soft deletion, global
//     role change and agency reassignment (UsersService.inUserAccountTx);
//   - tenant membership revocation / role change (TenantsService, unchanged
//     behaviour, now on the canonical module);
//   - an agency override of tenants:manage-members (tenant-local).
//
// One canonical policy (src/tenants/tenant-admin-invariant.ts): the D-01
// per-tenant lock 'tempworks:tenant-members:<tenantId>' of EVERY tenant the
// target is related to (ascending order), actor re-validation, the mutation,
// the invariant for every tenant the target no longer administers, the audit
// in the same transaction. A global role-permission revocation that would
// leave a company without an administrator is REFUSED (PD-REV082-01, approved
// 2026-12-07, superseding the interim impact-only behaviour; file 72).
//
// Runs on Profile A and Profile B. Synthetic tenants and users only; the
// grants this file changes are restored in `finally`.
// ─────────────────────────────────────────────────────────────────────────────
import { after, before } from 'node:test';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { secTest, assertOk, violation, need } from '../lib/harness.mjs';
import { api, ids, tokenFor } from '../lib/http.mjs';
import { q, one, closeDb, holdAdvisoryLock } from '../lib/db.mjs';
import { codeOf } from '../lib/phase2.mjs';
import { BACKEND_DIR, dbUrl, readEnvFile } from '../lib/paths.mjs';
import { APPROVED_DATABASES } from '../lib/safety.mjs';

const creds = readEnvFile();
const ADMIN_PERM = 'tenants:manage-members';
const LAST = 'TENANT.LAST_ADMINISTRATOR';
const LOCK = (t) => `tempworks:tenant-members:${t}`;
const T = {};
const U = {};
const ROLE = {};
const created = { tenants: [], agencies: [], users: [] };
const tokens = new Map();

const ok = (r) => r.status >= 200 && r.status < 300;
const lastAdmin = (r) => r.status === 409 && codeOf(r) === LAST;
const st = (r) => `${r.status}/${codeOf(r) ?? ''}`;

async function roleId(name) {
  if (!ROLE[name]) ROLE[name] = (await one(`SELECT id FROM roles WHERE name = $1 AND "deletedAt" IS NULL`, [name]))?.id;
  need(ROLE[name], `role ${name} missing`);
  return ROLE[name];
}

async function makeTenant(key) {
  const tag = randomUUID().slice(0, 8);
  const id = randomUUID();
  const agency = randomUUID();
  await q(`INSERT INTO tenants (id, slug, name, status, region, "createdAt", "updatedAt") VALUES ($1, $2, $3, 'ACTIVE', 'eu', now(), now())`,
    [id, `p7ar-r082-${key.toLowerCase()}-${tag}`, `P7AR REV082 Tenant ${key}`]);
  await q(`INSERT INTO agencies (id, name, country, "contactPerson", email, phone, "tenantId", "createdAt", "updatedAt")
           VALUES ($1, $2, 'XX', 'C', $3, '0', $4, now(), now())`, [agency, `P7AR REV082 Agency ${key}`, `r082-${tag}@secfix.test`, id]);
  created.tenants.push(id); created.agencies.push(agency);
  T[key] = { id, agency };
}

/** A synthetic ACTIVE user homed in `tenantKey` (agency of that tenant) with an ACTIVE membership there. */
async function makeUser(label, tenantKey, role) {
  const id = randomUUID();
  const email = `p7ar.r082.${label.toLowerCase()}.${id.slice(0, 8)}@secfix.test`;
  const extra = { id, email, userNumber: null, refreshToken: null, twoFactorEnabled: false, status: 'ACTIVE', failedLoginAttempts: 0, lockedAt: null,
    deletedAt: null, deletedBy: null, agencyId: T[tenantKey].agency, roleId: await roleId(role), allowManagerEdit: true, allowManagerDelete: true };
  await q(`INSERT INTO users SELECT (jsonb_populate_record(NULL::users, to_jsonb(u) || $1::jsonb)).* FROM users u WHERE u.id = $2`,
    [JSON.stringify(extra), ids.U_A_SYSADMIN]);
  await q(`INSERT INTO tenant_memberships (id, "userId", "tenantId", status, "joinedAt", "createdAt", "updatedAt") VALUES (gen_random_uuid()::text, $1, $2, 'ACTIVE', now(), now(), now())`,
    [id, T[tenantKey].id]);
  created.users.push(id);
  U[label] = { id, email };
}

/** An additional ACTIVE membership of `label` in `tenantKey`, optionally with a tenant (membership) role. */
async function addMembership(label, tenantKey, roleName = null) {
  const m = await one(`INSERT INTO tenant_memberships (id, "userId", "tenantId", status, "joinedAt", "createdAt", "updatedAt")
                       VALUES (gen_random_uuid()::text, $1, $2, 'ACTIVE', now(), now(), now())
                       ON CONFLICT ("userId", "tenantId") DO UPDATE SET status = 'ACTIVE' RETURNING id`, [U[label].id, T[tenantKey].id]);
  await q(`DELETE FROM membership_roles WHERE "membershipId" = $1`, [m.id]);
  if (roleName) await q(`INSERT INTO membership_roles ("membershipId", "roleId") VALUES ($1, $2)`, [m.id, await roleId(roleName)]);
}

async function tok(label) {
  if (ids[label]) return tokenFor(label);
  if (tokens.has(label)) return tokens.get(label);
  const r = await api('POST', '/auth/login', { body: { email: U[label].email, password: creds.SECFIX_USER_PASSWORD } });
  const d = r.body?.data && typeof r.body.data === 'object' ? r.body.data : r.body;
  need((r.status === 200 || r.status === 201) && d?.accessToken, `login of ${label} failed: HTTP ${r.status}`);
  tokens.set(label, d.accessToken);
  return d.accessToken;
}

const row = (label) => one(`SELECT status::text AS status, "deletedAt", "refreshToken", "roleId", "agencyId" FROM users WHERE id = $1`, [U[label].id]);
const setRow = (label, r) => q(`UPDATE users SET status = $2::"UserStatus", "deletedAt" = $3, "refreshToken" = $4, "roleId" = $5, "agencyId" = $6 WHERE id = $1`,
  [U[label].id, r.status, r.deletedAt, r.refreshToken, r.roleId, r.agencyId]);
const userAudits = async (label, action) => (await one(`SELECT count(*)::int n FROM audit_logs WHERE entity = 'User' AND action = $2 AND "entityId" = $1`, [U[label].id, action])).n;
const sameRow = (a, b) => a.status === b.status && String(a.deletedAt) === String(b.deletedAt) && a.refreshToken === b.refreshToken && a.roleId === b.roleId && a.agencyId === b.agencyId;
const patchUser = async (actor, label, body, extra = {}) => api('PATCH', `/users/${U[label].id}`, { token: await tok(actor), body, ...extra });
const deleteUser = async (actor, label, extra = {}) => api('DELETE', `/users/${U[label].id}`, { token: await tok(actor), ...extra });

/** Number of server connections currently waiting on a lock (advisory or row). */
const lockWaiters = async () => (await one(`SELECT count(*)::int n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()`)).n;
async function waitForWaiters(n, timeoutMs = 15_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if ((await lockWaiters()) >= n) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
}

/** Run requests parked behind the tenant lock held by the test; returns [responses, allWaited]. */
async function parkedBehind(tenantKey, starters) {
  const lock = await holdAdvisoryLock(LOCK(T[tenantKey].id));
  let waited = false;
  let results;
  try {
    const pending = starters.map((s) => s());
    waited = await waitForWaiters(starters.length, 8_000);
    await lock.release();
    results = await Promise.all(pending);
  } finally { await lock.release(); }
  return [results, waited];
}

/** Active administrators among `labels` in `tenantKey` (ACTIVE account + ACTIVE membership; home or System Admin role). */
async function activeAdmins(tenantKey, labels) {
  return (await one(`SELECT count(*)::int n FROM users u JOIN tenant_memberships m ON m."userId" = u.id AND m."tenantId" = $1
                      WHERE u.id = ANY($2::text[]) AND u.status = 'ACTIVE' AND u."deletedAt" IS NULL AND m.status = 'ACTIVE'
                        AND u."roleId" = $3`, [T[tenantKey].id, labels.map((l) => U[l].id), await roleId('System Admin')])).n;
}

async function withAuditFailure(condition, fn) {
  const name = `p7ar_r082_fail_${Math.floor(Math.random() * 1e9)}`;
  await q(`CREATE OR REPLACE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF ${condition} THEN RAISE EXCEPTION 'p7ar injected audit failure'; END IF; RETURN NEW; END $$`);
  await q(`CREATE TRIGGER ${name}_t BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION ${name}()`);
  try { return await fn(); } finally {
    await q(`DROP TRIGGER IF EXISTS ${name}_t ON audit_logs`);
    await q(`DROP FUNCTION IF EXISTS ${name}()`);
  }
}

before(async () => {
  const held = await one(`SELECT 1 FROM role_permissions rp JOIN permissions p ON p.id = rp."permissionId" WHERE rp."roleId" = $1 AND p.name = $2`, [await roleId('System Admin'), ADMIN_PERM]);
  need(held, `System Admin must hold ${ADMIN_PERM} (catalog default)`);
  for (const k of ['P', 'Q', 'R1', 'R2', 'Z']) await makeTenant(k);
  await makeUser('P_ADMIN1', 'P', 'System Admin');      // the only administrator of P
  await makeUser('P_HR', 'P', 'HR Manager');
  await makeUser('Q_ADMIN1', 'Q', 'System Admin');      // Q has two administrators
  await makeUser('Q_ADMIN2', 'Q', 'System Admin');
  await makeUser('Q_HR', 'Q', 'HR Manager');
  await makeUser('Q_MEMBER', 'Q', 'Read Only');
  await makeUser('Q_TEMP', 'Q', 'Read Only');
  await makeUser('R1_ADMIN', 'R1', 'System Admin');
  await makeUser('M_ADMIN', 'R1', 'System Admin');      // administers R1 (home) AND R2 (membership role)
  await makeUser('R2_OTHER', 'R2', 'Read Only');
  await addMembership('M_ADMIN', 'R2', 'System Admin');  // the only administrator of R2
  await makeUser('Z_ADMIN1', 'Z', 'System Admin');
  await makeUser('Z_ADMIN2', 'Z', 'System Admin');
});

after(async () => {
  try {
    if (created.agencies.length) await q(`DELETE FROM agency_permission_overrides WHERE "agencyId" = ANY($1::text[])`, [created.agencies]);
    if (created.users.length) {
      await q(`DELETE FROM user_sessions WHERE "userId" = ANY($1::text[])`, [created.users]).catch(() => undefined);
      await q(`DELETE FROM membership_roles WHERE "membershipId" IN (SELECT id FROM tenant_memberships WHERE "userId" = ANY($1::text[]))`, [created.users]);
      await q(`DELETE FROM tenant_memberships WHERE "userId" = ANY($1::text[]) OR "tenantId" = ANY($2::text[])`, [created.users, created.tenants]);
      // Leave no synthetic administrator able to log in.
      await q(`UPDATE users SET status = 'INACTIVE', "refreshToken" = NULL WHERE id = ANY($1::text[])`, [created.users]);
    }
  } finally { await closeDb(); }
});

// ── Direct removal of the last administrator ────────────────────────────────

secTest('P7AR-REV082-DEACTIVATE-LAST-01', { area: 'users', sec: ['D-01', 'REV-082'], title: 'deactivating (SUSPENDED, INACTIVE, TERMINATED) the last active administrator of a company through /users/:id is refused (409 TENANT.LAST_ADMINISTRATOR), also for platform SUPER and for the administrator itself; nothing changes, no session is terminated, nothing is audited' }, async () => {
  await tok('P_ADMIN1'); // a live session (refresh token) that must survive the refused changes
  const before0 = await row('P_ADMIN1');
  need(before0.refreshToken, 'P_ADMIN1 has no session');
  const rs = [];
  for (const status of ['SUSPENDED', 'INACTIVE', 'TERMINATED']) rs.push(await patchUser('U_PLATFORM', 'P_ADMIN1', { status }));
  rs.push(await patchUser('P_ADMIN1', 'P_ADMIN1', { status: 'SUSPENDED' }));
  violation('LAST_ADMIN_KEPT', rs.every(lastAdmin), `deactivations of the last administrator: ${rs.map(st).join(', ')}`);
  violation('UNCHANGED', sameRow(before0, await row('P_ADMIN1')), 'the last administrator changed (status / session)');
  violation('NOT_AUDITED', (await userAudits('P_ADMIN1', 'UPDATE')) === 0 && (await userAudits('P_ADMIN1', 'SESSIONS_TERMINATED')) === 0, 'a refused change was audited');
});

secTest('P7AR-REV082-DELETE-LAST-01', { area: 'users', sec: ['D-01', 'REV-082'], title: 'soft-deleting the last active administrator of a company is refused (409 TENANT.LAST_ADMINISTRATOR) for platform SUPER and the administrator itself; the user is not deleted and nothing is audited' }, async () => {
  const before0 = await row('P_ADMIN1');
  const r1 = await deleteUser('U_PLATFORM', 'P_ADMIN1');
  const r2 = await deleteUser('P_ADMIN1', 'P_ADMIN1');
  violation('LAST_ADMIN_KEPT', lastAdmin(r1) && lastAdmin(r2), `soft deletion of the last administrator: ${st(r1)}, ${st(r2)}`);
  violation('UNCHANGED', sameRow(before0, await row('P_ADMIN1')), 'the last administrator was deleted');
  violation('NOT_AUDITED', (await userAudits('P_ADMIN1', 'DELETE')) === 0, 'a refused deletion was audited');
});

secTest('P7AR-REV082-ROLE-LAST-01', { area: 'users', sec: ['D-01', 'REV-082'], title: 'a global role change or an agency reassignment that removes the last active administrator of a company is refused (409); nothing changes' }, async () => {
  const before0 = await row('P_ADMIN1');
  const r1 = await patchUser('U_PLATFORM', 'P_ADMIN1', { roleId: await roleId('Read Only') });
  const r2 = await patchUser('U_PLATFORM', 'P_ADMIN1', { roleId: await roleId('HR Manager') });
  // Agency reassignment (platform caller): moving the only administrator of P into another company's agency.
  const r3 = await patchUser('U_PLATFORM', 'P_ADMIN1', { agencyId: T.Q.agency });
  violation('LAST_ADMIN_KEPT', [r1, r2, r3].every(lastAdmin), `role / agency changes of the last administrator: ${[r1, r2, r3].map(st).join(', ')}`);
  violation('UNCHANGED', sameRow(before0, await row('P_ADMIN1')), 'the last administrator was demoted or moved');
});

// ── A non-last administrator, legitimate user management ────────────────────

secTest('P7AR-REV082-NON-LAST-01', { area: 'users', sec: ['D-01', 'REV-082'], title: 'with two administrators, one may be deactivated (session terminated, UPDATE + SESSIONS_TERMINATED audited), demoted, reactivated and restored; then the now-last administrator is protected' }, async () => {
  await tok('Q_ADMIN2');
  const r0 = await row('Q_ADMIN2');
  const s = await patchUser('Q_ADMIN1', 'Q_ADMIN2', { status: 'SUSPENDED' });
  assertOk(s, 'suspend one of two administrators');
  const r1 = await row('Q_ADMIN2');
  violation('SESSION_TERMINATED', r1.status === 'SUSPENDED' && r1.refreshToken === null, 'suspension did not terminate the session', { status: r1.status });
  violation('AUDITED', (await userAudits('Q_ADMIN2', 'UPDATE')) === 1 && (await userAudits('Q_ADMIN2', 'SESSIONS_TERMINATED')) === 1, 'suspension not audited (UPDATE + SESSIONS_TERMINATED)');
  // Q_ADMIN1 is now the last administrator of Q.
  const self = await patchUser('Q_ADMIN1', 'Q_ADMIN1', { status: 'INACTIVE' });
  violation('NOW_LAST_KEPT', lastAdmin(self), `the now-last administrator deactivated itself: ${st(self)}`);
  assertOk(await patchUser('Q_ADMIN1', 'Q_ADMIN2', { status: 'ACTIVE' }), 'reactivate');
  assertOk(await patchUser('Q_ADMIN1', 'Q_ADMIN2', { roleId: await roleId('Read Only') }), 'demote one of two administrators');
  violation('DEMOTED', (await row('Q_ADMIN2')).roleId === await roleId('Read Only'), 'role change not applied');
  assertOk(await patchUser('Q_ADMIN1', 'Q_ADMIN2', { roleId: await roleId('System Admin') }), 'restore System Admin');
  violation('RESTORED', (await row('Q_ADMIN2')).status === 'ACTIVE' && (await row('Q_ADMIN2')).roleId === r0.roleId, 'Q_ADMIN2 not restored');
});

secTest('P7AR-REV082-LEGIT-USER-MGMT-01', { area: 'users', sec: ['REV-082', 'BD-07'], title: 'existing user management still works: HR edits and suspends / reactivates a non-administrator, System Admin soft-deletes a non-administrator (audited), an HR Manager cannot delete' }, async () => {
  assertOk(await patchUser('Q_HR', 'Q_MEMBER', { jobTitle: 'Synthetic analyst' }), 'HR edits a profile');
  assertOk(await patchUser('Q_HR', 'Q_MEMBER', { status: 'SUSPENDED' }), 'HR suspends a non-administrator');
  violation('SUSPENDED', (await row('Q_MEMBER')).status === 'SUSPENDED', 'suspension not applied');
  assertOk(await patchUser('Q_HR', 'Q_MEMBER', { status: 'ACTIVE' }), 'HR reactivates');
  const hrDel = await deleteUser('Q_HR', 'Q_TEMP');
  violation('HR_CANNOT_DELETE', hrDel.status === 403, `HR Manager deleted a user: ${st(hrDel)}`);
  assertOk(await deleteUser('Q_ADMIN1', 'Q_TEMP'), 'System Admin soft-deletes a non-administrator');
  violation('DELETED', (await row('Q_TEMP')).deletedAt !== null && (await userAudits('Q_TEMP', 'DELETE')) === 1, 'soft deletion not applied or not audited');
  violation('PROFILE_EDITED', (await one(`SELECT "jobTitle" FROM users WHERE id = $1`, [U.Q_MEMBER.id])).jobTitle === 'Synthetic analyst', 'profile edit not applied');
});

// ── Several tenants ─────────────────────────────────────────────────────────

secTest('P7AR-REV082-MULTI-TENANT-01', { area: 'users', sec: ['D-01', 'REV-082'], title: 'a user administering two companies (home role in R1, membership role in R2) is protected in EACH: its deactivation / deletion is refused while it is the only administrator of R2 although R1 keeps another; a home-role change that only affects R1 is allowed; with a second administrator in R2 the deactivation succeeds' }, async () => {
  const before0 = await row('M_ADMIN');
  const d = await patchUser('R1_ADMIN', 'M_ADMIN', { status: 'SUSPENDED' });
  const x = await deleteUser('R1_ADMIN', 'M_ADMIN');
  violation('PROTECTED_IN_R2', lastAdmin(d) && lastAdmin(x), `deactivation / deletion of R2's only administrator by an R1 administrator: ${st(d)}, ${st(x)}`);
  violation('UNCHANGED', sameRow(before0, await row('M_ADMIN')), 'the only administrator of R2 was deactivated or deleted');
  // The home (global) role governs R1 only; R2 uses the membership role: R2 keeps its administrator, R1 keeps R1_ADMIN.
  assertOk(await patchUser('R1_ADMIN', 'M_ADMIN', { roleId: await roleId('Read Only') }), 'home-role change affecting R1 only');
  assertOk(await patchUser('R1_ADMIN', 'M_ADMIN', { roleId: await roleId('System Admin') }), 'restore the home role');
  // Protected in R1 as well: with R1_ADMIN suspended, M_ADMIN is the last administrator of R1.
  await q(`UPDATE users SET status = 'SUSPENDED' WHERE id = $1`, [U.R1_ADMIN.id]);
  let r1Last;
  try {
    r1Last = await patchUser('U_PLATFORM', 'M_ADMIN', { roleId: await roleId('Read Only') });
  } finally { await q(`UPDATE users SET status = 'ACTIVE' WHERE id = $1`, [U.R1_ADMIN.id]); }
  violation('PROTECTED_IN_R1', lastAdmin(r1Last), `home-role demotion of R1's last administrator: ${st(r1Last)}`);
  // A second administrator in R2 → the deactivation is allowed.
  await addMembership('R2_OTHER', 'R2', 'System Admin');
  try {
    assertOk(await patchUser('R1_ADMIN', 'M_ADMIN', { status: 'SUSPENDED' }), 'deactivation with a second R2 administrator');
    assertOk(await patchUser('R1_ADMIN', 'M_ADMIN', { status: 'ACTIVE' }), 'reactivate M_ADMIN');
  } finally { await addMembership('R2_OTHER', 'R2', null); }
});

// ── Concurrency ─────────────────────────────────────────────────────────────

secTest('P7AR-REV082-CONCURRENT-MEMBERSHIP-01', { area: 'users', sec: ['D-01', 'REV-082'], title: 'a concurrent user deactivation and membership revocation of the last two administrators wait on the same tenant lock and cannot leave the company without an administrator' }, async () => {
  const snap = { a1: await row('Z_ADMIN1'), a2: await row('Z_ADMIN2') };
  const sup = await tok('U_PLATFORM');
  try {
    const [[a, b], waited] = await parkedBehind('Z', [
      () => api('PATCH', `/users/${U.Z_ADMIN1.id}`, { token: sup, body: { status: 'SUSPENDED' } }),
      () => api('DELETE', `/tenants/${T.Z.id}/memberships/${U.Z_ADMIN2.id}`, { token: sup }),
    ]);
    violation('SERIALIZED', waited, 'the user deactivation and the membership revocation did not both wait on the tenant-membership lock');
    violation('ONE_WINS', ok(a) !== ok(b) && [a, b].some(lastAdmin), `deactivation ${st(a)}, revocation ${st(b)}`);
    violation('ADMIN_REMAINS', (await activeAdmins('Z', ['Z_ADMIN1', 'Z_ADMIN2'])) === 1, 'company Z left without exactly one administrator');
  } finally {
    await setRow('Z_ADMIN1', snap.a1); await setRow('Z_ADMIN2', snap.a2);
    await q(`UPDATE tenant_memberships SET status = 'ACTIVE' WHERE "tenantId" = $1`, [T.Z.id]);
  }
});

secTest('P7AR-REV082-CONCURRENT-USERS-01', { area: 'users', sec: ['D-01', 'REV-082'], title: 'two concurrent user-administration requests (deactivation + demotion by platform SUPER; two administrators deactivating each other) cannot defeat the invariant' }, async () => {
  const snap = { a1: await row('Z_ADMIN1'), a2: await row('Z_ADMIN2') };
  const sup = await tok('U_PLATFORM');
  const readOnly = await roleId('Read Only');
  try {
    const [[a, b], waited] = await parkedBehind('Z', [
      () => api('PATCH', `/users/${U.Z_ADMIN1.id}`, { token: sup, body: { status: 'SUSPENDED' } }),
      () => api('PATCH', `/users/${U.Z_ADMIN2.id}`, { token: sup, body: { roleId: readOnly } }),
    ]);
    violation('SERIALIZED', waited, 'the two account changes did not both wait on the tenant-membership lock');
    violation('ONE_WINS', ok(a) !== ok(b) && [a, b].some(lastAdmin), `deactivation ${st(a)}, demotion ${st(b)}`);
    violation('ADMIN_REMAINS', (await activeAdmins('Z', ['Z_ADMIN1', 'Z_ADMIN2'])) === 1, 'company Z left without exactly one administrator (platform)');
    await setRow('Z_ADMIN1', snap.a1); await setRow('Z_ADMIN2', snap.a2);
    const [t1, t2] = [await tok('Z_ADMIN1'), await tok('Z_ADMIN2')];
    const [[c, d], waited2] = await parkedBehind('Z', [
      () => api('PATCH', `/users/${U.Z_ADMIN2.id}`, { token: t1, body: { status: 'SUSPENDED' } }),
      () => api('PATCH', `/users/${U.Z_ADMIN1.id}`, { token: t2, body: { status: 'SUSPENDED' } }),
    ]);
    violation('SERIALIZED', waited2, 'the mutual deactivations did not both wait on the tenant-membership lock');
    violation('ONE_WINS', ok(c) !== ok(d) && [c, d].some((r) => lastAdmin(r) || r.status === 403), `mutual deactivation: ${st(c)}, ${st(d)}`);
    violation('ADMIN_REMAINS', (await activeAdmins('Z', ['Z_ADMIN1', 'Z_ADMIN2'])) === 1, 'company Z left without exactly one administrator (mutual)');
  } finally {
    await setRow('Z_ADMIN1', snap.a1); await setRow('Z_ADMIN2', snap.a2);
  }
});

// ── Foreign tenant, revoked actor, audit failure ────────────────────────────

secTest('P7AR-REV082-FOREIGN-TENANT-01', { area: 'users', sec: ['REV-082', 'BD-05'], title: 'a System Admin of another company cannot deactivate, edit or delete a user (404 USER.NOT_FOUND), and an administrator cannot move its user into another company\'s agency (403 AGENCY.CROSS_TENANT); nothing changes' }, async () => {
  const before0 = await row('P_HR');
  const a = await api('PATCH', `/users/${U.P_HR.id}`, { token: await tokenFor('U_A_SYSADMIN'), body: { status: 'SUSPENDED' } });
  const b = await api('PATCH', `/users/${U.P_HR.id}`, { token: await tokenFor('U_A_SYSADMIN'), body: { jobTitle: 'Foreign edit' } });
  const c = await api('DELETE', `/users/${U.P_HR.id}`, { token: await tokenFor('U_A_SYSADMIN') });
  violation('FOREIGN_NOT_FOUND', [a, b, c].every((r) => r.status === 404 && codeOf(r) === 'USER.NOT_FOUND'), `foreign-company mutations: ${[a, b, c].map(st).join(', ')}`);
  const m = await patchUser('P_ADMIN1', 'P_HR', { agencyId: ids.AG_A1 });
  violation('CROSS_TENANT_AGENCY', m.status === 403 && codeOf(m) === 'AGENCY.CROSS_TENANT', `reassignment into a foreign agency: ${st(m)}`);
  violation('UNCHANGED', sameRow(before0, await row('P_HR')) && (await one(`SELECT "jobTitle" FROM users WHERE id = $1`, [U.P_HR.id])).jobTitle !== 'Foreign edit', 'the foreign user changed');
});

secTest('P7AR-REV082-REVOKED-ACTOR-01', { area: 'users', sec: ['REV-082', 'B4'], title: 'an administrator whose account is suspended while its request waits on the tenant lock cannot complete the change (403 AUTH.TENANT_ACCESS_REVOKED, re-validated in the transaction); nothing changes' }, async () => {
  const before0 = await row('Q_MEMBER');
  const t = await tok('Q_ADMIN1');
  const lock = await holdAdvisoryLock(LOCK(T.Q.id));
  let r;
  try {
    const p = api('PATCH', `/users/${U.Q_MEMBER.id}`, { token: t, body: { status: 'SUSPENDED' } });
    need(await waitForWaiters(1, 8_000), 'the account change never waited on the tenant-membership lock');
    await q(`UPDATE users SET status = 'SUSPENDED' WHERE id = $1`, [U.Q_ADMIN1.id]);
    await lock.release();
    r = await p;
  } finally {
    await lock.release();
    await q(`UPDATE users SET status = 'ACTIVE' WHERE id = $1`, [U.Q_ADMIN1.id]);
  }
  violation('REVOKED_ACTOR_REFUSED', r.status === 403 && codeOf(r) === 'AUTH.TENANT_ACCESS_REVOKED', `revoked actor: ${st(r)}`);
  violation('UNCHANGED', sameRow(before0, await row('Q_MEMBER')), 'a revoked actor changed the user');
});

secTest('P7AR-REV082-AUDIT-ROLLBACK-01', { area: 'users', sec: ['REV-082'], title: 'a failure writing the UPDATE, SESSIONS_TERMINATED or DELETE audit row rolls the account change back (audit in the same transaction)' }, async () => {
  await tok('Q_ADMIN2');
  const before0 = await row('Q_ADMIN2');
  const r1 = await withAuditFailure(`NEW.entity = 'User' AND NEW.action = 'UPDATE' AND NEW."entityId" = '${U.Q_ADMIN2.id}'`,
    async () => patchUser('Q_ADMIN1', 'Q_ADMIN2', { status: 'SUSPENDED' }, { app5xxCode: 'GENERIC.UNEXPECTED' }));
  const r2 = await withAuditFailure(`NEW.entity = 'User' AND NEW.action = 'SESSIONS_TERMINATED' AND NEW."entityId" = '${U.Q_ADMIN2.id}'`,
    async () => patchUser('Q_ADMIN1', 'Q_ADMIN2', { status: 'INACTIVE' }, { app5xxCode: 'GENERIC.UNEXPECTED' }));
  const r3 = await withAuditFailure(`NEW.entity = 'User' AND NEW.action = 'DELETE' AND NEW."entityId" = '${U.Q_MEMBER.id}'`,
    async () => deleteUser('Q_ADMIN1', 'Q_MEMBER', { app5xxCode: 'GENERIC.UNEXPECTED' }));
  violation('AUDIT_IN_TX', [r1, r2, r3].every((r) => r.status >= 500), `changes with a failing audit: ${[r1, r2, r3].map(st).join(', ')}`);
  violation('ROLLED_BACK', sameRow(before0, await row('Q_ADMIN2')) && (await row('Q_MEMBER')).deletedAt === null, 'an account change survived its failed audit');
});

// ── Membership administration on the canonical policy ───────────────────────

secTest('P7AR-REV082-MEMBERSHIP-01', { area: 'tenants', sec: ['D-01', 'REV-082'], title: 'membership administration is unchanged on the canonical policy: revoking R2\'s only administrator is refused, a non-administrator membership is revoked and re-granted, audited' }, async () => {
  const sup = await tok('U_PLATFORM');
  const r = await api('DELETE', `/tenants/${T.R2.id}/memberships/${U.M_ADMIN.id}`, { token: sup });
  const p = await api('PUT', `/tenants/${T.R2.id}/memberships/${U.M_ADMIN.id}/role`, { token: sup, body: { roleId: await roleId('Read Only') } });
  violation('LAST_ADMIN_KEPT', lastAdmin(r) && lastAdmin(p), `membership removal / demotion of R2's only administrator: ${st(r)}, ${st(p)}`);
  assertOk(await api('DELETE', `/tenants/${T.R2.id}/memberships/${U.R2_OTHER.id}`, { token: sup }), 'revoke a non-administrator');
  assertOk(await api('POST', `/tenants/${T.R2.id}/memberships`, { token: sup, body: { userId: U.R2_OTHER.id } }), 're-grant');
  const n = (await one(`SELECT count(*)::int n FROM platform_audit_logs WHERE "tenantId" = $1 AND target->>'targetUserId' = $2 AND action IN ('TENANT_MEMBERSHIP_REVOKED', 'TENANT_MEMBERSHIP_REACTIVATED')`, [T.R2.id, U.R2_OTHER.id])).n;
  violation('AUDITED', n === 2, `membership changes audited ${n} times`);
});

// ── Indirect paths (§4): agency override, global role revocation ────────────

secTest('P7AR-REV082-AGENCY-OVERRIDE-01', { area: 'agencies', sec: ['D-01', 'REV-082'], title: 'an agency override denying tenants:manage-members that would leave the company without an administrator is refused (409), also for platform SUPER; with an administrator not depending on the override it is allowed and removable; other overrides are unaffected' }, async () => {
  const url = `/agencies/${T.P.agency}/permission-overrides`;
  const r1 = await api('POST', url, { token: await tok('P_ADMIN1'), body: { permission: ADMIN_PERM, allow: false } });
  const r2 = await api('POST', url, { token: await tok('U_PLATFORM'), body: { permission: ADMIN_PERM, allow: false } });
  violation('LAST_ADMIN_KEPT', lastAdmin(r1) && lastAdmin(r2), `override removing the last administrator: ${st(r1)}, ${st(r2)}`);
  violation('NO_OVERRIDE', !(await one(`SELECT 1 FROM agency_permission_overrides WHERE "agencyId" = $1 AND permission = $2`, [T.P.agency, ADMIN_PERM])), 'a refused override was stored');
  // A second administrator whose authority comes from a membership role (agency overrides apply to the home role only).
  await makeUser('P_ADMIN2', 'P', 'Read Only');
  await addMembership('P_ADMIN2', 'P', 'System Admin');
  try {
    assertOk(await api('POST', url, { token: await tok('P_ADMIN1'), body: { permission: ADMIN_PERM, allow: false } }), 'override with another administrator');
    assertOk(await api('DELETE', `${url}/${ADMIN_PERM}`, { token: await tok('P_ADMIN1') }), 'remove the override');
  } finally {
    await q(`DELETE FROM agency_permission_overrides WHERE "agencyId" = $1 AND permission = $2`, [T.P.agency, ADMIN_PERM]);
    await q(`UPDATE tenant_memberships SET status = 'REMOVED' WHERE "userId" = $1`, [U.P_ADMIN2.id]);
    await q(`UPDATE users SET status = 'INACTIVE' WHERE id = $1`, [U.P_ADMIN2.id]);
  }
  assertOk(await api('POST', url, { token: await tok('P_ADMIN1'), body: { permission: 'employees:read', allow: false } }), 'unrelated override');
  assertOk(await api('DELETE', `${url}/employees:read`, { token: await tok('P_ADMIN1') }), 'remove the unrelated override');
});

// PD-REV082-01 (approved 2026-12-07) SUPERSEDES the interim REV-082 behaviour
// this test first verified (a deliberate global revocation was applied with
// its impact recorded — historical evidence: docs/software2-improvements/
// evidence/phase7a-rbac/rev-082/). The global revocation is now REFUSED in
// its transaction; the read-only impact tool remains a local preview only.
secTest('P7AR-REV082-GLOBAL-IMPACT-01', { area: 'roles', sec: ['D-01', 'D-07', 'REV-082', 'PD-REV082-01'], title: 'a global revocation of tenants:manage-members from System Admin (Roles UI) that would leave companies without an administrator is REFUSED (PD-REV082-01: 409, nothing changed, platform-level refusal diagnostic naming the companies); the local impact preview reports the same for a change set and writes nothing' }, async () => {
  const saId = await roleId('System Admin');
  const current = (await q(`SELECT "permissionId" FROM role_permissions WHERE "roleId" = $1`, [saId])).map((r) => r.permissionId);
  const pid = (await one(`SELECT id FROM permissions WHERE name = $1`, [ADMIN_PERM])).id;
  const sha = async () => (await one(`SELECT md5(string_agg("roleId" || ':' || "permissionId", ',' ORDER BY "roleId", "permissionId")) h FROM role_permissions`)).h;
  // 1) Impact preview (always rolled back; local only, never an operational tool).
  const before0 = await sha();
  const tool = spawnSync(join(BACKEND_DIR, 'node_modules', '.bin', 'ts-node'), ['--transpile-only', join(BACKEND_DIR, 'scripts', 'permissions', 'administration-impact.ts'),
    `--url=${dbUrl(creds, APPROVED_DATABASES.main)}`, '--local-only', `--allow-db=${APPROVED_DATABASES.main}`, `--entry=REVOKE:System Admin:${ADMIN_PERM}`],
  { cwd: BACKEND_DIR, encoding: 'utf8', timeout: 180_000, env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'test' } });
  let report = null;
  try { report = JSON.parse(tool.stdout); } catch { /* reported below */ }
  need(report, `impact tool produced no report (exit ${tool.status})`);
  violation('IMPACT_REPORTED', report.outcome === 'OK' && report.rolledBack === true && [T.P.id, T.Q.id, T.R1.id, T.R2.id].every((t) => report.tenantsLeftWithoutAdministrator.includes(t)),
    'the impact tool did not name the synthetic companies', { outcome: report.outcome, n: report.tenantsLeftWithoutAdministrator?.length });
  violation('TOOL_WRITES_NOTHING', (await sha()) === before0, 'the impact tool changed the grants');
  // 2) Roles UI revocation: refused, nothing changed, refusal diagnostic names the companies.
  const updates0 = (await one(`SELECT count(*)::int n FROM audit_logs WHERE entity = 'Role' AND action = 'UPDATE' AND "entityId" = $1`, [saId])).n;
  const hist0 = (await one(`SELECT count(*)::int n FROM role_permission_changes WHERE "roleId" = $1`, [saId])).n;
  let r;
  try {
    r = await api('PATCH', `/roles/${saId}`, { token: await tok('U_PLATFORM'), body: { permissionIds: current.filter((p) => p !== pid) } });
  } finally {
    // Safety net only: a refused request changes nothing; restore if it did not refuse.
    if (!(await one(`SELECT 1 FROM role_permissions WHERE "roleId" = $1 AND "permissionId" = $2`, [saId, pid]))) {
      const back = await api('PATCH', `/roles/${saId}`, { token: await tok('U_PLATFORM'), body: { permissionIds: current } });
      if (!ok(back)) await q(`INSERT INTO role_permissions ("roleId", "permissionId") VALUES ($1, $2) ON CONFLICT DO NOTHING`, [saId, pid]);
    }
  }
  violation('GLOBAL_REVOCATION_REFUSED', lastAdmin(r), `Roles UI revocation of the administrator capability: ${st(r)}`);
  violation('NOTHING_CHANGED', (await sha()) === before0
    && (await one(`SELECT count(*)::int n FROM audit_logs WHERE entity = 'Role' AND action = 'UPDATE' AND "entityId" = $1`, [saId])).n === updates0
    && (await one(`SELECT count(*)::int n FROM role_permission_changes WHERE "roleId" = $1`, [saId])).n === hist0, 'the refused revocation changed grants, history or the UPDATE audit');
  const a = await one(`SELECT "tenantId", changes FROM audit_logs WHERE entity = 'Role' AND action = 'ROLE_PERMISSIONS_REFUSED' AND "entityId" = $1 ORDER BY "createdAt" DESC LIMIT 1`, [saId]);
  const left = a?.changes?.administrationImpact?.tenantsLeftWithoutAdministrator ?? [];
  violation('IMPACT_IN_DIAGNOSTIC', a?.tenantId === null && [T.P.id, T.Q.id, T.R1.id, T.R2.id].every((t) => left.includes(t)), 'the refusal diagnostic does not name the companies (or is tenant-visible)', { n: left.length });
});
