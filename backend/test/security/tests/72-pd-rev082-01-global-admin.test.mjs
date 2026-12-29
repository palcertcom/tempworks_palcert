// ─────────────────────────────────────────────────────────────────────────────
// PD-REV082-01 (approved 2026-12-07, doc 87 §1, doc 88) — a global
// role-permission change must not leave a previously administered ACTIVE
// company without an active administrator authorized to manage memberships.
//
//   - Roles UI (PATCH /roles/:id): the revocation of tenants:manage-members is
//     evaluated INSIDE the update transaction, under the EXCLUSIVE
//     administration lock ('tempworks:role-permissions'), on the state after
//     the complete requested change; any loss → 409 TENANT.LAST_ADMINISTRATOR,
//     the whole request rolled back (never a silently reduced set), no history,
//     no UPDATE audit; a platform-level refusal diagnostic (tenantId null).
//   - Tenant-local administration changes (users, memberships, agency
//     overrides, SUPER agency reassignment) take the SAME lock in SHARED mode
//     before their per-company locks, so the two cannot interleave.
//   - Nothing is restored or remediated; a pre-existing deficiency is reported.
//
// Change sets (P5) are covered on a throwaway cluster:
// scripts/permissions/tests/permission-safety.test.mjs (PD-REV082-01 A7-17..21).
// Runs on Profile A and Profile B. Synthetic companies and users only.
// ─────────────────────────────────────────────────────────────────────────────
import { after, before } from 'node:test';
import { randomUUID } from 'node:crypto';
import { secTest, assertOk, violation, need } from '../lib/harness.mjs';
import { api, ids, tokenFor } from '../lib/http.mjs';
import { q, one, closeDb, holdAdvisoryLock } from '../lib/db.mjs';
import { codeOf } from '../lib/phase2.mjs';
import { readEnvFile } from '../lib/paths.mjs';

const creds = readEnvFile();
const ADMIN_PERM = 'tenants:manage-members';
const LAST = 'TENANT.LAST_ADMINISTRATOR';
const ADMIN_LOCK = 'tempworks:role-permissions';
const LOCK = (t) => `tempworks:tenant-members:${t}`;
const T = {};
const U = {};
const ROLE = {};
const created = { tenants: [], agencies: [], users: [], roles: [] };
const tokens = new Map();

const ok = (r) => r.status >= 200 && r.status < 300;
const lastAdmin = (r) => r.status === 409 && codeOf(r) === LAST;
const st = (r) => `${r.status}/${codeOf(r) ?? ''}`;

async function roleId(name) {
  if (!ROLE[name]) ROLE[name] = (await one(`SELECT id FROM roles WHERE name = $1 AND "deletedAt" IS NULL`, [name]))?.id;
  need(ROLE[name], `role ${name} missing`);
  return ROLE[name];
}
const permId = async (name) => (await one(`SELECT id FROM permissions WHERE name = $1`, [name])).id;
const grantsOf = async (rid) => (await q(`SELECT "permissionId" FROM role_permissions WHERE "roleId" = $1 ORDER BY 1`, [rid])).map((r) => r.permissionId);
const grantSha = async () => (await one(`SELECT md5(string_agg("roleId" || ':' || "permissionId", ',' ORDER BY "roleId", "permissionId")) h FROM role_permissions`)).h;
const histCount = async (rid) => (await one(`SELECT count(*)::int n FROM role_permission_changes WHERE "roleId" = $1`, [rid])).n;
const roleAudits = async (rid, action) => (await one(`SELECT count(*)::int n FROM audit_logs WHERE entity = 'Role' AND action = $2 AND "entityId" = $1`, [rid, action])).n;
const lastRoleAudit = (rid, action) => one(`SELECT "tenantId", changes FROM audit_logs WHERE entity = 'Role' AND action = $2 AND "entityId" = $1 ORDER BY "createdAt" DESC LIMIT 1`, [rid, action]);
const holds = async (rid, perm) => !!(await one(`SELECT 1 FROM role_permissions WHERE "roleId" = $1 AND "permissionId" = $2`, [rid, await permId(perm)]));

async function makeTenant(key) {
  const tag = randomUUID().slice(0, 8);
  const id = randomUUID();
  const agency = randomUUID();
  await q(`INSERT INTO tenants (id, slug, name, status, region, "createdAt", "updatedAt") VALUES ($1, $2, $3, 'ACTIVE', 'eu', now(), now())`,
    [id, `pd082-${key.toLowerCase()}-${tag}`, `PD082 Tenant ${key}`]);
  await q(`INSERT INTO agencies (id, name, country, "contactPerson", email, phone, "tenantId", "createdAt", "updatedAt")
           VALUES ($1, $2, 'XX', 'C', $3, '0', $4, now(), now())`, [agency, `PD082 Agency ${key}`, `pd082-${tag}@secfix.test`, id]);
  created.tenants.push(id); created.agencies.push(agency);
  T[key] = { id, agency };
}

/** A synthetic ACTIVE user homed in `tenantKey` with an ACTIVE membership there. */
async function makeUser(label, tenantKey, role) {
  const id = randomUUID();
  const email = `pd082.${label.toLowerCase()}.${id.slice(0, 8)}@secfix.test`;
  const extra = { id, email, userNumber: null, refreshToken: null, twoFactorEnabled: false, status: 'ACTIVE', failedLoginAttempts: 0, lockedAt: null,
    deletedAt: null, deletedBy: null, agencyId: T[tenantKey].agency, roleId: await roleId(role), allowManagerEdit: true, allowManagerDelete: true };
  await q(`INSERT INTO users SELECT (jsonb_populate_record(NULL::users, to_jsonb(u) || $1::jsonb)).* FROM users u WHERE u.id = $2`,
    [JSON.stringify(extra), ids.U_A_SYSADMIN]);
  await q(`INSERT INTO tenant_memberships (id, "userId", "tenantId", status, "joinedAt", "createdAt", "updatedAt") VALUES (gen_random_uuid()::text, $1, $2, 'ACTIVE', now(), now(), now())`,
    [id, T[tenantKey].id]);
  created.users.push(id);
  U[label] = { id, email };
}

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

/** Active administrators among `labels` in `tenantKey` (ACTIVE account + ACTIVE membership + System Admin home or membership role). */
async function activeAdmins(tenantKey, labels) {
  return (await one(`SELECT count(*)::int n FROM users u JOIN tenant_memberships m ON m."userId" = u.id AND m."tenantId" = $1
                      WHERE u.id = ANY($2::text[]) AND u.status = 'ACTIVE' AND u."deletedAt" IS NULL AND m.status = 'ACTIVE'
                        AND (u."roleId" = $3 OR EXISTS (SELECT 1 FROM membership_roles mr WHERE mr."membershipId" = m.id AND mr."roleId" = $3))`,
  [T[tenantKey].id, labels.map((l) => U[l].id), await roleId('System Admin')])).n;
}

const lockWaiters = async () => (await one(`SELECT count(*)::int n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()`)).n;
async function waitForWaiters(n, timeoutMs = 10_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if ((await lockWaiters()) >= n) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
}

async function withAuditFailure(condition, fn) {
  const name = `pd082_fail_${Math.floor(Math.random() * 1e9)}`;
  await q(`CREATE OR REPLACE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF ${condition} THEN RAISE EXCEPTION 'pd082 injected audit failure'; END IF; RETURN NEW; END $$`);
  await q(`CREATE TRIGGER ${name}_t BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION ${name}()`);
  try { return await fn(); } finally {
    await q(`DROP TRIGGER IF EXISTS ${name}_t ON audit_logs`);
    await q(`DROP FUNCTION IF EXISTS ${name}()`);
  }
}

/** The Roles UI request that revokes tenants:manage-members from System Admin (and optionally grants `plus`). */
async function revokeFromSystemAdmin(label = 'U_PLATFORM', plus = []) {
  const sa = await roleId('System Admin');
  const pid = await permId(ADMIN_PERM);
  const target = (await grantsOf(sa)).filter((p) => p !== pid).concat(plus);
  return api('PATCH', `/roles/${sa}`, { token: await tok(label), body: { permissionIds: target } });
}

/**
 * Race: a tenant-local change of company `tenantKey` is parked on the company
 * lock (it already holds the administration lock SHARED); the global Roles UI
 * revocation then has to wait for it (EXCLUSIVE). Returns [local, global, waited].
 */
async function raceLocalThenGlobal(tenantKey, local) {
  const lock = await holdAdvisoryLock(LOCK(T[tenantKey].id));
  let waited = false; let pl; let pg;
  try {
    pl = local();
    const w1 = await waitForWaiters(1);
    pg = revokeFromSystemAdmin();
    waited = w1 && (await waitForWaiters(2));
  } finally { await lock.release(); }
  return [await pl, await pg, waited];
}

before(async () => {
  need(await holds(await roleId('System Admin'), ADMIN_PERM), `System Admin must hold ${ADMIN_PERM} (catalog default)`);
  for (const k of ['G1', 'G2', 'G0', 'H', 'K', 'K2']) await makeTenant(k);
  await makeUser('G1_ADMIN', 'G1', 'System Admin');   // the only administrator of G1
  await makeUser('G1_HR', 'G1', 'HR Manager');
  await makeUser('G2_ADMIN', 'G2', 'System Admin');   // the only administrator of G2
  await makeUser('G0_RO', 'G0', 'Read Only');         // G0 has NO administrator (pre-existing deficiency)
  await makeUser('H_A1', 'H', 'System Admin');        // H has two home administrators ...
  await makeUser('H_A2', 'H', 'System Admin');
  await makeUser('H_M', 'H', 'Read Only');            // ... and one by membership role (unaffected by agency overrides)
  await addMembership('H_M', 'H', 'System Admin');
  await makeUser('K_A', 'K', 'System Admin');         // administers K by its HOME tenant only (no membership row)
  await q(`DELETE FROM tenant_memberships WHERE "userId" = $1`, [U.K_A.id]);
  // A custom (non-administrator) role holding tenants:manage-members.
  const cr = randomUUID();
  await q(`INSERT INTO roles (id, name, description, "isSystem", "createdAt", "updatedAt") VALUES ($1, $2, 'PD-REV082-01 synthetic', false, now(), now())`, [cr, `PD082 Custom ${cr.slice(0, 8)}`]);
  await q(`INSERT INTO role_permissions ("roleId", "permissionId") VALUES ($1, $2), ($1, $3)`, [cr, await permId(ADMIN_PERM), await permId('employees:read')]);
  created.roles.push(cr);
  ROLE.CUSTOM = cr;
});

after(async () => {
  try {
    if (created.agencies.length) await q(`DELETE FROM agency_permission_overrides WHERE "agencyId" = ANY($1::text[])`, [created.agencies]);
    if (created.users.length) {
      await q(`DELETE FROM user_sessions WHERE "userId" = ANY($1::text[])`, [created.users]).catch(() => undefined);
      await q(`DELETE FROM membership_roles WHERE "membershipId" IN (SELECT id FROM tenant_memberships WHERE "userId" = ANY($1::text[]))`, [created.users]);
      await q(`DELETE FROM tenant_memberships WHERE "userId" = ANY($1::text[]) OR "tenantId" = ANY($2::text[])`, [created.users, created.tenants]);
      await q(`UPDATE users SET status = 'INACTIVE', "refreshToken" = NULL WHERE id = ANY($1::text[])`, [created.users]);
    }
    if (created.roles.length) {
      await q(`DELETE FROM role_permissions WHERE "roleId" = ANY($1::text[])`, [created.roles]);
      await q(`UPDATE roles SET "deletedAt" = now() WHERE id = ANY($1::text[])`, [created.roles]);
    }
  } finally { await closeDb(); }
});

// ── Roles UI: refusal, multi-company, no silent modification ────────────────

secTest('P7AR-PD082-ROLES-UI-REFUSED-01', { area: 'roles', sec: ['PD-REV082-01', 'D-01', 'D-07'], title: 'a Roles UI revocation of tenants:manage-members from System Admin that would leave companies (several) without an administrator is refused (409 TENANT.LAST_ADMINISTRATOR) in its transaction: no grant, history or UPDATE audit; a platform-level refusal diagnostic names the companies; the response names none' }, async () => {
  const sa = await roleId('System Admin');
  const sha0 = await grantSha();
  const hist0 = await histCount(sa);
  const upd0 = await roleAudits(sa, 'UPDATE');
  const ref0 = await roleAudits(sa, 'ROLE_PERMISSIONS_REFUSED');
  const grants0 = await grantsOf(sa);
  const extra = await permId('vehicles:export');
  const had = grants0.includes(extra);
  let r; let r2;
  try {
    r = await revokeFromSystemAdmin();
    // The requested set is never silently reduced: a request that ALSO grants something is refused as a whole.
    r2 = await revokeFromSystemAdmin('U_PLATFORM', had ? [] : [extra]);
  } finally {
    // Safety net (a regression must not break the rest of the run): restore the exact grant set if it changed.
    if ((await grantSha()) !== sha0) {
      await q(`DELETE FROM role_permissions WHERE "roleId" = $1 AND NOT ("permissionId" = ANY($2::text[]))`, [sa, grants0]);
      await q(`INSERT INTO role_permissions ("roleId", "permissionId") SELECT $1, unnest($2::text[]) ON CONFLICT DO NOTHING`, [sa, grants0]);
    }
  }
  violation('REFUSED', lastAdmin(r), `global revocation of the administrator capability: ${st(r)}`);
  violation('REFUSED_AS_A_WHOLE', lastAdmin(r2), `revocation + grant: ${st(r2)}`);
  violation('NOTHING_CHANGED', (await histCount(sa)) === hist0 && (await roleAudits(sa, 'UPDATE')) === upd0,
    'a refused global revocation changed grants, history or wrote an UPDATE audit');
  violation('STILL_HELD', await holds(sa, ADMIN_PERM), 'System Admin lost tenants:manage-members');
  const diag = await lastRoleAudit(sa, 'ROLE_PERMISSIONS_REFUSED');
  const left = diag?.changes?.administrationImpact?.tenantsLeftWithoutAdministrator ?? [];
  violation('DIAGNOSTIC', (await roleAudits(sa, 'ROLE_PERMISSIONS_REFUSED')) === ref0 + 2 && diag.tenantId === null && diag.changes?.decision === 'PD-REV082-01'
    && [T.G1.id, T.G2.id, T.H.id, T.K.id].every((t) => left.includes(t)), 'the refusal diagnostic is missing, tenant-visible, or does not name the companies', { n: left.length, tenantId: diag?.tenantId ?? null });
  violation('DEFICIENCY_REPORTED', (diag?.changes?.administrationImpact?.existingDeficiency ?? []).includes(T.G0.id) && !left.includes(T.G0.id),
    'a company that already had no administrator is not reported as a pre-existing deficiency');
  const body = JSON.stringify(r.body ?? '');
  violation('NO_LEAK', ![T.G1.id, T.G2.id, T.G0.id, T.H.id, T.K.id].some((t) => body.includes(t)), 'the refusal response names companies');
});

// ── Safe revocation, impact recorded, no restore, no remediation ────────────

secTest('P7AR-PD082-SAFE-REVOCATION-01', { area: 'roles', sec: ['PD-REV082-01', 'D-07'], title: 'a revocation of tenants:manage-members that leaves every administered company administered (custom role) is applied, its evaluated impact audited with the pre-existing deficiency, recorded in history, and NOT restored; the deficient company is not remediated' }, async () => {
  const cr = ROLE.CUSTOM;
  const pid = await permId(ADMIN_PERM);
  const hist0 = await histCount(cr);
  const g0Members = (await one(`SELECT count(*)::int n FROM tenant_memberships WHERE "tenantId" = $1`, [T.G0.id])).n;
  const r = await api('PATCH', `/roles/${cr}`, { token: await tok('U_PLATFORM'), body: { permissionIds: (await grantsOf(cr)).filter((p) => p !== pid) } });
  assertOk(r, 'safe revocation');
  const a = await lastRoleAudit(cr, 'UPDATE');
  const impact = a?.changes?.administrationImpact;
  violation('IMPACT_AUDITED', impact?.evaluated === true && Array.isArray(impact.tenantsLeftWithoutAdministrator) && impact.tenantsLeftWithoutAdministrator.length === 0
    && impact.existingDeficiency.includes(T.G0.id) && (a.changes.revoked ?? []).includes(ADMIN_PERM), 'the safe revocation audit lacks the evaluated impact', { evaluated: impact?.evaluated ?? null });
  violation('HISTORY', (await histCount(cr)) === hist0 + 1, 'the revocation has no D-07 history row');
  // Later requests and reads do not restore it.
  assertOk(await api('GET', `/roles/${cr}`, { token: await tok('U_PLATFORM') }), 'read role');
  assertOk(await api('PATCH', `/roles/${cr}`, { token: await tok('U_PLATFORM'), body: { description: 'PD-REV082-01 synthetic (edited)' } }), 'unrelated edit');
  violation('NOT_RESTORED', !(await holds(cr, ADMIN_PERM)), 'the approved revocation was restored');
  violation('NOT_REMEDIATED', (await one(`SELECT count(*)::int n FROM tenant_memberships WHERE "tenantId" = $1`, [T.G0.id])).n === g0Members
    && (await activeAdmins('G0', ['G0_RO'])) === 0
    && !(await one(`SELECT 1 FROM agency_permission_overrides WHERE "agencyId" = $1`, [T.G0.agency])), 'the company without an administrator was "recovered"');
});

// ── Concurrency: one coordination protocol (shared / exclusive) ─────────────

secTest('P7AR-PD082-CONCURRENT-DEACTIVATION-01', { area: 'roles', sec: ['PD-REV082-01', 'D-01'], title: 'a global revocation issued while a company administrator\'s deactivation is in progress waits for it (administration lock shared/exclusive), then is evaluated on the committed state and refused; the company keeps an administrator; no deadlock' }, async () => {
  const sha0 = await grantSha();
  try {
    const [l, g, waited] = await raceLocalThenGlobal('H', async () => api('PATCH', `/users/${U.H_A2.id}`, { token: await tok('U_PLATFORM'), body: { status: 'INACTIVE' } }));
    violation('SERIALIZED', waited, 'the global revocation did not wait for the tenant-local change');
    violation('OUTCOMES', ok(l) && lastAdmin(g), `deactivation ${st(l)}, global revocation ${st(g)}`);
    violation('ADMIN_REMAINS', (await activeAdmins('H', ['H_A1', 'H_A2', 'H_M'])) === 2 && (await grantSha()) === sha0, 'company H or the grants changed unexpectedly');
  } finally { await q(`UPDATE users SET status = 'ACTIVE' WHERE id = $1`, [U.H_A2.id]); }
});

secTest('P7AR-PD082-CONCURRENT-MEMBERSHIP-01', { area: 'roles', sec: ['PD-REV082-01', 'D-01'], title: 'a global revocation racing a membership revocation of a company administrator is serialized after it and refused; the membership change commits; the company keeps an administrator' }, async () => {
  const sha0 = await grantSha();
  try {
    const [l, g, waited] = await raceLocalThenGlobal('H', async () => api('DELETE', `/tenants/${T.H.id}/memberships/${U.H_A2.id}`, { token: await tok('U_PLATFORM') }));
    violation('SERIALIZED', waited, 'the global revocation did not wait for the membership revocation');
    violation('OUTCOMES', ok(l) && lastAdmin(g), `membership revocation ${st(l)}, global revocation ${st(g)}`);
    violation('ADMIN_REMAINS', (await activeAdmins('H', ['H_A1', 'H_A2', 'H_M'])) === 2 && (await grantSha()) === sha0, 'company H or the grants changed unexpectedly');
  } finally { await q(`UPDATE tenant_memberships SET status = 'ACTIVE' WHERE "userId" = $1 AND "tenantId" = $2`, [U.H_A2.id, T.H.id]); }
});

secTest('P7AR-PD082-CONCURRENT-OVERRIDE-01', { area: 'roles', sec: ['PD-REV082-01', 'D-01'], title: 'a global revocation racing a company\'s agency override that denies tenants:manage-members is serialized after it and refused; the company keeps its membership-role administrator' }, async () => {
  const sha0 = await grantSha();
  const url = `/agencies/${T.H.agency}/permission-overrides`;
  try {
    const [l, g, waited] = await raceLocalThenGlobal('H', async () => api('POST', url, { token: await tok('H_A1'), body: { permission: ADMIN_PERM, allow: false } }));
    violation('SERIALIZED', waited, 'the global revocation did not wait for the agency override');
    violation('OUTCOMES', ok(l) && lastAdmin(g), `override ${st(l)}, global revocation ${st(g)}`);
    violation('ADMIN_REMAINS', (await activeAdmins('H', ['H_M'])) === 1 && (await grantSha()) === sha0, 'company H lost its membership-role administrator or the grants changed');
  } finally { await q(`DELETE FROM agency_permission_overrides WHERE "agencyId" = $1 AND permission = $2`, [T.H.agency, ADMIN_PERM]); }
});

secTest('P7AR-PD082-GLOBAL-FIRST-01', { area: 'roles', sec: ['PD-REV082-01', 'D-01'], title: 'while a global grant change holds the administration lock EXCLUSIVELY, a tenant-local removal of a company\'s last administrator waits, then is evaluated and refused (409); a non-last change waits and succeeds' }, async () => {
  const lock = await holdAdvisoryLock(ADMIN_LOCK);
  let a; let b;
  try {
    const pa = api('PATCH', `/users/${U.G1_ADMIN.id}`, { token: await tok('U_PLATFORM'), body: { status: 'SUSPENDED' } });
    const pb = api('PATCH', `/users/${U.G1_HR.id}`, { token: await tok('G1_ADMIN'), body: { status: 'SUSPENDED' } });
    need(await waitForWaiters(2), 'the tenant-local changes did not wait for the exclusive administration lock');
    await lock.release();
    [a, b] = await Promise.all([pa, pb]);
  } finally { await lock.release(); await q(`UPDATE users SET status = 'ACTIVE' WHERE id = ANY($1::text[])`, [[U.G1_HR.id]]); }
  violation('OUTCOMES', lastAdmin(a) && ok(b), `last administrator ${st(a)}, non-administrator ${st(b)}`);
  violation('ADMIN_REMAINS', (await activeAdmins('G1', ['G1_ADMIN'])) === 1, 'company G1 lost its only administrator');
});

// ── Actor revalidation, audit failure, authorization ────────────────────────

secTest('P7AR-PD082-REVOKED-ACTOR-01', { area: 'roles', sec: ['PD-REV082-01', 'B4'], title: 'a platform caller deactivated while its global revocation waits for the administration lock is refused (403) before the mutation boundary: no grant change, no history, no audit and no refusal diagnostic' }, async () => {
  const sa = await roleId('System Admin');
  const t = await tokenFor('U_PA_OPERATOR');
  const sha0 = await grantSha(); const ref0 = await roleAudits(sa, 'ROLE_PERMISSIONS_REFUSED'); const upd0 = await roleAudits(sa, 'UPDATE');
  const orig = (await one(`SELECT status::text AS status FROM users WHERE id = $1`, [ids.U_PA_OPERATOR])).status;
  const lock = await holdAdvisoryLock(ADMIN_LOCK);
  let r;
  try {
    const pid = await permId(ADMIN_PERM);
    const p = api('PATCH', `/roles/${sa}`, { token: t, body: { permissionIds: (await grantsOf(sa)).filter((x) => x !== pid) } });
    need(await waitForWaiters(1), 'the Roles UI update never waited on the administration lock');
    await q(`UPDATE users SET status = 'INACTIVE' WHERE id = $1`, [ids.U_PA_OPERATOR]);
    await lock.release();
    r = await p;
  } finally {
    await lock.release();
    await q(`UPDATE users SET status = $2::"UserStatus" WHERE id = $1`, [ids.U_PA_OPERATOR, orig]);
  }
  violation('REVOKED_ACTOR_REFUSED', r.status === 403, `revoked actor: ${st(r)}`);
  violation('NOTHING_WRITTEN', (await grantSha()) === sha0 && (await roleAudits(sa, 'ROLE_PERMISSIONS_REFUSED')) === ref0 && (await roleAudits(sa, 'UPDATE')) === upd0,
    'a revoked actor changed grants or produced an audit/diagnostic row');
});

secTest('P7AR-PD082-AUDIT-ROLLBACK-01', { area: 'roles', sec: ['PD-REV082-01', 'D-07'], title: 'a failure writing the Roles UI UPDATE audit row rolls an evaluated tenants:manage-members revocation back (grant, history)' }, async () => {
  const cr = ROLE.CUSTOM;
  const pid = await permId(ADMIN_PERM);
  await q(`INSERT INTO role_permissions ("roleId", "permissionId") VALUES ($1, $2) ON CONFLICT DO NOTHING`, [cr, pid]);
  const hist0 = await histCount(cr);
  const r = await withAuditFailure(`NEW.entity = 'Role' AND NEW.action = 'UPDATE' AND NEW."entityId" = '${cr}'`,
    async () => api('PATCH', `/roles/${cr}`, { token: await tok('U_PLATFORM'), body: { permissionIds: (await grantsOf(cr)).filter((p) => p !== pid) }, app5xxCode: 'GENERIC.UNEXPECTED' }));
  violation('AUDIT_IN_TX', r.status >= 500, `revocation with a failing audit: ${st(r)}`);
  violation('ROLLED_BACK', (await holds(cr, ADMIN_PERM)) && (await histCount(cr)) === hist0, 'the revocation survived its failed audit');
});

secTest('P7AR-PD082-UNAUTHORIZED-01', { area: 'roles', sec: ['PD-REV082-01', 'REV-081', 'BD-05'], title: 'a company administrator cannot change global grants (403) and cannot see the platform-level refusal diagnostic or its company list in its audit view' }, async () => {
  const sa = await roleId('System Admin');
  const sha0 = await grantSha();
  const r = await revokeFromSystemAdmin('G1_ADMIN');
  violation('DENIED', r.status === 403, `company administrator, global revocation: ${st(r)}`);
  violation('NOTHING_CHANGED', (await grantSha()) === sha0, 'a company administrator changed global grants');
  need((await roleAudits(sa, 'ROLE_PERMISSIONS_REFUSED')) > 0, 'no refusal diagnostic exists to probe');
  const views = [
    await api('GET', '/admin/tenant-audit?limit=200', { token: await tok('G1_ADMIN') }),
    await api('GET', '/logs?limit=200', { token: await tok('G1_ADMIN') }),
  ];
  const leaked = views.filter((v) => ok(v) && /ROLE_PERMISSIONS_REFUSED|tenantsLeftWithoutAdministrator|existingDeficiency/.test(JSON.stringify(v.body)));
  violation('NO_DIAGNOSTIC_LEAK', leaked.length === 0, `the refusal diagnostic is visible to a company administrator (${views.map(st).join(', ')})`);
});

// ── Tenant-local protections, other administration paths ────────────────────

secTest('P7AR-PD082-TENANT-LOCAL-01', { area: 'users', sec: ['PD-REV082-01', 'REV-082', 'D-01'], title: 'the tenant-local last-administrator protections remain effective under the shared administration lock (deactivation, membership revocation, agency override)' }, async () => {
  const a = await api('PATCH', `/users/${U.G2_ADMIN.id}`, { token: await tok('U_PLATFORM'), body: { status: 'SUSPENDED' } });
  const b = await api('DELETE', `/tenants/${T.G2.id}/memberships/${U.G2_ADMIN.id}`, { token: await tok('U_PLATFORM') });
  const c = await api('POST', `/agencies/${T.G2.agency}/permission-overrides`, { token: await tok('G2_ADMIN'), body: { permission: ADMIN_PERM, allow: false } });
  violation('LAST_ADMIN_KEPT', [a, b, c].every(lastAdmin), `tenant-local removals of G2's only administrator: ${[a, b, c].map(st).join(', ')}`);
  violation('ADMIN_REMAINS', (await activeAdmins('G2', ['G2_ADMIN'])) === 1, 'company G2 lost its only administrator');
});

secTest('P7AR-PD082-AGENCY-REASSIGN-01', { area: 'agencies', sec: ['PD-REV082-01', 'REV-082', 'D-01'], title: 'a SUPER reassignment of an agency to another company that would end the home-tenant administration of the old company\'s last administrator is refused (409); with another administrator it succeeds' }, async () => {
  const sup = await tok('U_PLATFORM');
  const r = await api('PATCH', `/agencies/${T.K.agency}`, { token: sup, body: { tenantId: T.K2.id } });
  violation('LAST_ADMIN_KEPT', lastAdmin(r), `agency reassignment removing K's only administrator: ${st(r)}`);
  violation('UNCHANGED', (await one(`SELECT "tenantId" FROM agencies WHERE id = $1`, [T.K.agency])).tenantId === T.K.id, 'the agency was moved');
  // A second administrator of K by membership role → the reassignment is allowed.
  await makeUser('K_B', 'K2', 'Read Only');
  await addMembership('K_B', 'K', 'System Admin');
  try {
    const r2 = await api('PATCH', `/agencies/${T.K.agency}`, { token: sup, body: { tenantId: T.K2.id } });
    assertOk(r2, 'reassignment with another administrator');
    violation('MOVED', (await one(`SELECT "tenantId" FROM agencies WHERE id = $1`, [T.K.agency])).tenantId === T.K2.id, 'the allowed reassignment did not apply');
  } finally {
    await q(`UPDATE agencies SET "tenantId" = $2 WHERE id = $1`, [T.K.agency, T.K.id]);
  }
});

secTest('P7AR-PD082-MEMBERSHIP-OVERRIDES-INACTIVE-01', { area: 'rbac', sec: ['PD-REV082-01', 'REV-080'], title: 'membership permission overrides stay inactive: no row exists and none is created by the PD-REV082-01 paths' }, async () => {
  const n = (await one(`SELECT count(*)::int n FROM membership_permission_overrides`)).n;
  violation('INACTIVE', n === 0, `membership_permission_overrides holds ${n} row(s)`);
});
