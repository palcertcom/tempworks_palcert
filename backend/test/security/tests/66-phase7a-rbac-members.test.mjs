// ─────────────────────────────────────────────────────────────────────────────
// Phase 7A-RBAC Package C2 — D-01 tenant membership administration.
//
// The membership routes (GET/POST /tenants/:id/memberships, DELETE /:userId,
// PUT /:userId/role) require System Admin AND tenants:manage-members in the
// selected tenant (tenant caller) or PlatformAdmin SUPER AND the same role and
// permission (platform caller). Every mutation re-validates the caller, applies
// the guardrails (self-modification, SUPER hierarchy, role escalation, last
// active administrator) and writes its audit row in one transaction,
// serialized per tenant ('tempworks:tenant-members:<tenantId>').
//
// Synthetic tenants (TX, TY, TZ) with synthetic users are created here so the
// last-administrator cases never touch the shared fixture tenants.
// ─────────────────────────────────────────────────────────────────────────────
import { after, before } from 'node:test';
import { randomUUID } from 'node:crypto';
import { secTest, assertOk, violation, need } from '../lib/harness.mjs';
import { api, ids, tokenFor } from '../lib/http.mjs';
import { q, one, closeDb, holdAdvisoryLock, txClient } from '../lib/db.mjs';
import { codeOf } from '../lib/phase2.mjs';
import { readEnvFile } from '../lib/paths.mjs';

const creds = readEnvFile();
const PERM = 'tenants:manage-members';
const LOCK = (t) => `tempworks:tenant-members:${t}`;
const T = {};           // synthetic tenants: { X, Y, Z } → { id, agency }
const U = {};           // synthetic users: label → { id, email }
const ROLE = {};        // role ids by name
const created = { tenants: [], agencies: [], users: [], roles: [] };
const tokens = new Map();

const ok = (r) => r.status >= 200 && r.status < 300;
const denied = (r) => r.status === 403;

async function roleId(name) {
  if (!ROLE[name]) ROLE[name] = (await one(`SELECT id FROM roles WHERE name = $1 AND "deletedAt" IS NULL`, [name]))?.id;
  return ROLE[name];
}

async function makeTenant(key) {
  const tag = randomUUID().slice(0, 8);
  const id = randomUUID();
  const agency = randomUUID();
  await q(`INSERT INTO tenants (id, slug, name, status, region, "createdAt", "updatedAt") VALUES ($1, $2, $3, 'ACTIVE', 'eu', now(), now())`,
    [id, `p7ar-d01-${key.toLowerCase()}-${tag}`, `P7AR D01 Tenant ${key}`]);
  await q(`INSERT INTO agencies (id, name, country, "contactPerson", email, phone, "tenantId", "createdAt", "updatedAt")
           VALUES ($1, $2, 'XX', 'C', $3, '0', $4, now(), now())`, [agency, `P7AR D01 Agency ${key}`, `d01-${tag}@secfix.test`, id]);
  created.tenants.push(id); created.agencies.push(agency);
  T[key] = { id, agency };
  return T[key];
}

/** A synthetic ACTIVE user (password of the fixture users) homed in `tenantKey`, with an ACTIVE membership there. */
async function makeUser(label, tenantKey, role) {
  const id = randomUUID();
  const email = `p7ar.d01.${label.toLowerCase()}.${id.slice(0, 8)}@secfix.test`;
  const extra = { id, email, userNumber: null, refreshToken: null, twoFactorEnabled: false, status: 'ACTIVE', failedLoginAttempts: 0, lockedAt: null,
    agencyId: T[tenantKey].agency, roleId: await roleId(role) };
  await q(`INSERT INTO users SELECT (jsonb_populate_record(NULL::users, to_jsonb(u) || $1::jsonb)).* FROM users u WHERE u.id = $2`,
    [JSON.stringify(extra), ids.U_A_SYSADMIN]);
  await q(`INSERT INTO tenant_memberships (id, "userId", "tenantId", status, "joinedAt", "createdAt", "updatedAt") VALUES (gen_random_uuid()::text, $1, $2, 'ACTIVE', now(), now(), now())`,
    [id, T[tenantKey].id]);
  created.users.push(id);
  U[label] = { id, email };
  return U[label];
}

async function tok(label) {
  if (ids[label]) return tokenFor(label);
  if (tokens.has(label)) return tokens.get(label);
  const r = await api('POST', '/auth/login', { body: { email: U[label].email, password: creds.SECFIX_USER_PASSWORD } });
  const d = r.body?.data && typeof r.body.data === 'object' ? r.body.data : r.body;
  need(r.status === 200 || r.status === 201, `login of ${label} failed: HTTP ${r.status}`);
  need(d?.accessToken, `login of ${label} returned no token`);
  tokens.set(label, d.accessToken);
  return d.accessToken;
}

const idOf = (label) => ids[label] ?? U[label].id;
const memberStatus = async (label, key) => (await one(`SELECT status::text s FROM tenant_memberships WHERE "userId" = $1 AND "tenantId" = $2`, [idOf(label), T[key].id]))?.s ?? null;
const tenantRoleOf = async (label, key) => (await q(`SELECT mr."roleId" FROM membership_roles mr JOIN tenant_memberships tm ON tm.id = mr."membershipId" WHERE tm."userId" = $1 AND tm."tenantId" = $2`, [idOf(label), T[key].id])).map((r) => r.roleId);
const audits = async (key, action, target) => (await one(`SELECT count(*)::int n FROM platform_audit_logs WHERE "tenantId" = $1 AND action = $2 AND target->>'targetUserId' = $3`, [T[key].id, action, idOf(target)])).n;

async function holdsPerm(roleName, perm) {
  return !!(await one(`SELECT 1 FROM role_permissions rp JOIN permissions p ON p.id = rp."permissionId" WHERE rp."roleId" = $1 AND p.name = $2`, [await roleId(roleName), perm]));
}
async function setPerm(roleName, perm, present) {
  const rid = await roleId(roleName);
  const pid = (await one(`SELECT id FROM permissions WHERE name = $1`, [perm]))?.id;
  need(pid, `permission ${perm} is not registered`);
  if (present) await q(`INSERT INTO role_permissions ("roleId", "permissionId") VALUES ($1, $2) ON CONFLICT DO NOTHING`, [rid, pid]);
  else await q(`DELETE FROM role_permissions WHERE "roleId" = $1 AND "permissionId" = $2`, [rid, pid]);
}
async function withoutPerm(roleName, perm, fn) {
  const was = await holdsPerm(roleName, perm);
  await setPerm(roleName, perm, false);
  try { return await fn(); } finally { if (was) await setPerm(roleName, perm, true); }
}

before(async () => {
  need(await holdsPerm('System Admin', PERM), 'fresh-install default: System Admin must hold tenants:manage-members (P1 catalog install)');
  for (const k of ['X', 'Y', 'Z']) await makeTenant(k);
  await makeUser('X_ADMIN1', 'X', 'System Admin');
  await makeUser('X_ADMIN2', 'X', 'System Admin');
  await makeUser('X_MEMBER', 'X', 'Read Only');
  await makeUser('X_HR', 'X', 'HR Manager');
  await makeUser('Y_ADMIN', 'Y', 'System Admin');
  await makeUser('Y_OTHER', 'Y', 'Read Only');
  await makeUser('Z_ADMIN1', 'Z', 'System Admin');
  await makeUser('Z_ADMIN2', 'Z', 'System Admin');
  await makeUser('Z_ADMIN3', 'Z', 'System Admin');
  await makeUser('Z_ADMIN4', 'Z', 'System Admin');
});

after(async () => {
  try {
    if (created.users.length) {
      await q(`DELETE FROM user_sessions WHERE "userId" = ANY($1::text[])`, [created.users]).catch(() => undefined);
      await q(`DELETE FROM membership_roles WHERE "membershipId" IN (SELECT id FROM tenant_memberships WHERE "userId" = ANY($1::text[]))`, [created.users]);
      await q(`DELETE FROM tenant_memberships WHERE "userId" = ANY($1::text[]) OR "tenantId" = ANY($2::text[])`, [created.users, created.tenants]);
    }
    if (created.roles.length) await q(`DELETE FROM role_permissions WHERE "roleId" = ANY($1::text[])`, [created.roles]);
    if (created.roles.length) await q(`DELETE FROM roles WHERE id = ANY($1::text[])`, [created.roles]);
  } finally { await closeDb(); }
});

// ── Authorized company administrator ────────────────────────────────────────

secTest('P7AR-D01-AUTHORIZED-01', { area: 'tenants', sec: ['D-01'], title: 'a company administrator (System Admin + tenants:manage-members, tenant selected) lists, grants, assigns a tenant role and revokes; each change is audited with actor, target, tenant, previous and new state' }, async () => {
  const t = await tok('X_ADMIN1');
  const list = await api('GET', `/tenants/${T.X.id}/memberships`, { token: t });
  assertOk(list, 'list own-tenant memberships');
  // Grant: a user homed in tenant Y joins tenant X (entry only, no role).
  const g = await api('POST', `/tenants/${T.X.id}/memberships`, { token: t, body: { userId: U.Y_OTHER.id } });
  assertOk(g, 'grant');
  violation('GRANTED', (await memberStatus('Y_OTHER', 'X')) === 'ACTIVE', 'membership not ACTIVE after grant');
  violation('AUDITED', (await audits('X', 'TENANT_MEMBERSHIP_GRANTED', 'Y_OTHER')) === 1, 'grant not audited exactly once');
  // Assign the Read Only tenant role, then clear it.
  const ro = await roleId('Read Only');
  assertOk(await api('PUT', `/tenants/${T.X.id}/memberships/${U.Y_OTHER.id}/role`, { token: t, body: { roleId: ro } }), 'assign Read Only');
  violation('ROLE_SET', JSON.stringify(await tenantRoleOf('Y_OTHER', 'X')) === JSON.stringify([ro]), 'tenant role not stored');
  const audit = await one(`SELECT "actorId", "tenantId", target, "createdAt" FROM platform_audit_logs WHERE "tenantId" = $1 AND action = 'TENANT_MEMBERSHIP_ROLE_SET' AND target->>'targetUserId' = $2 ORDER BY id DESC LIMIT 1`, [T.X.id, U.Y_OTHER.id]);
  violation('AUDIT_CONTENT', audit && audit.actorId === U.X_ADMIN1.id && audit.tenantId === T.X.id && audit.createdAt
    && audit.target?.previous?.status === 'ACTIVE' && audit.target?.next?.roleId === ro && audit.target?.authority === 'TENANT_ADMIN'
    && Array.isArray(audit.target?.previous?.tenantRoleIds) && audit.target?.previous?.tenantRoleIds.length === 0,
  'role-change audit lacks actor / tenant / previous / next', { audit: audit && { ...audit, target: audit.target } });
  // Revoke.
  assertOk(await api('DELETE', `/tenants/${T.X.id}/memberships/${U.Y_OTHER.id}`, { token: t }), 'revoke');
  violation('REVOKED', (await memberStatus('Y_OTHER', 'X')) === 'REMOVED', 'membership not REMOVED');
  const rv = await one(`SELECT target FROM platform_audit_logs WHERE "tenantId" = $1 AND action = 'TENANT_MEMBERSHIP_REVOKED' AND target->>'targetUserId' = $2 ORDER BY id DESC LIMIT 1`, [T.X.id, U.Y_OTHER.id]);
  violation('AUDIT_CONTENT', rv?.target?.previous?.status === 'ACTIVE' && rv?.target?.next?.status === 'REMOVED', 'revoke audit lacks previous/new state', { rv });
});

// ── Company administrator without the permission; other roles ───────────────

secTest('P7AR-D01-NO-PERMISSION-01', { area: 'tenants', sec: ['D-01', 'BD-07'], title: 'System Admin without tenants:manage-members (and any other role) is refused every membership route; nothing changes' }, async () => {
  const before0 = await memberStatus('X_MEMBER', 'X');
  await withoutPerm('System Admin', PERM, async () => {
    const t = await tok('X_ADMIN1');
    const r1 = await api('GET', `/tenants/${T.X.id}/memberships`, { token: t });
    const r2 = await api('DELETE', `/tenants/${T.X.id}/memberships/${U.X_MEMBER.id}`, { token: t });
    const r3 = await api('PUT', `/tenants/${T.X.id}/memberships/${U.X_MEMBER.id}/role`, { token: t, body: { roleId: null } });
    const r4 = await api('POST', `/tenants/${T.X.id}/memberships`, { token: t, body: { userId: U.Y_OTHER.id } });
    violation('PERMISSION_REQUIRED', [r1, r2, r3, r4].every(denied), `System Admin without ${PERM}: ${[r1, r2, r3, r4].map((r) => r.status).join(',')}`);
    // The platform level does not replace the permission (REV-081).
    const p = await api('GET', `/tenants/${T.X.id}/memberships`, { token: await tok('U_PLATFORM') });
    violation('PLATFORM_NEEDS_PERMISSION', denied(p), `platform SUPER + System Admin without ${PERM} → HTTP ${p.status}`);
  });
  const hr = await api('DELETE', `/tenants/${T.X.id}/memberships/${U.X_MEMBER.id}`, { token: await tok('X_HR') });
  violation('ROLE_REQUIRED', denied(hr), `HR Manager → HTTP ${hr.status}`);
  violation('UNCHANGED', (await memberStatus('X_MEMBER', 'X')) === before0, 'membership changed by a refused caller');
});

// ── Platform level plus permission; insufficient level ──────────────────────

secTest('P7AR-D01-PLATFORM-01', { area: 'tenants', sec: ['D-01', 'REV-081', 'BD-01'], title: 'platform SUPER holding System Admin + tenants:manage-members manages a foreign tenant; OPERATOR and SUPPORT are refused (insufficient level), with no change' }, async () => {
  const sup = await tok('U_PLATFORM');
  assertOk(await api('GET', `/tenants/${T.Y.id}/memberships`, { token: sup }), 'SUPER lists tenant Y');
  assertOk(await api('POST', `/tenants/${T.Y.id}/memberships`, { token: sup, body: { userId: U.X_HR.id } }), 'SUPER grants in tenant Y');
  const a = await one(`SELECT target FROM platform_audit_logs WHERE "tenantId" = $1 AND action = 'TENANT_MEMBERSHIP_GRANTED' AND target->>'targetUserId' = $2`, [T.Y.id, U.X_HR.id]);
  violation('PLATFORM_AUDITED', a?.target?.authority === 'PLATFORM', 'platform grant not audited as PLATFORM', { a });
  for (const label of ['U_PA_OPERATOR', 'U_PA_SUPPORT']) {
    const t = await tok(label);
    const g = await api('GET', `/tenants/${T.Y.id}/memberships`, { token: t });
    const d = await api('DELETE', `/tenants/${T.Y.id}/memberships/${U.X_HR.id}`, { token: t });
    violation('LEVEL_REQUIRED', denied(g) && denied(d), `${label} on a foreign tenant → GET ${g.status}, DELETE ${d.status}`);
  }
  violation('UNCHANGED', (await memberStatus('X_HR', 'Y')) === 'ACTIVE', 'membership changed by an insufficient level');
  assertOk(await api('DELETE', `/tenants/${T.Y.id}/memberships/${U.X_HR.id}`, { token: sup }), 'SUPER revokes in tenant Y');
});

// ── Foreign tenant ──────────────────────────────────────────────────────────

secTest('P7AR-D01-FOREIGN-TENANT-01', { area: 'tenants', sec: ['D-01', 'BD-05'], title: 'a company administrator of tenant A cannot list, grant, revoke or assign roles in another tenant' }, async () => {
  const t = await tokenFor('U_A_SYSADMIN');
  const rs = [
    await api('GET', `/tenants/${T.X.id}/memberships`, { token: t }),
    await api('POST', `/tenants/${T.X.id}/memberships`, { token: t, body: { userId: U.Y_OTHER.id } }),
    await api('DELETE', `/tenants/${T.X.id}/memberships/${U.X_MEMBER.id}`, { token: t }),
    await api('PUT', `/tenants/${T.X.id}/memberships/${U.X_MEMBER.id}/role`, { token: t, body: { roleId: await roleId('System Admin') } }),
  ];
  violation('FOREIGN_TENANT_DENIED', rs.every(denied), `foreign tenant: ${rs.map((r) => `${r.status}/${codeOf(r)}`).join(', ')}`);
  violation('UNCHANGED', (await memberStatus('X_MEMBER', 'X')) === 'ACTIVE' && (await tenantRoleOf('X_MEMBER', 'X')).length === 0, 'foreign admin changed tenant X');
});

// ── Self-modification ───────────────────────────────────────────────────────

secTest('P7AR-D01-SELF-01', { area: 'tenants', sec: ['D-01'], title: 'nobody revokes, re-grants or changes the role of their own membership (tenant admin and platform SUPER)' }, async () => {
  const t = await tok('X_ADMIN1');
  const r1 = await api('DELETE', `/tenants/${T.X.id}/memberships/${U.X_ADMIN1.id}`, { token: t });
  const r2 = await api('PUT', `/tenants/${T.X.id}/memberships/${U.X_ADMIN1.id}/role`, { token: t, body: { roleId: await roleId('Read Only') } });
  const r3 = await api('POST', `/tenants/${T.X.id}/memberships`, { token: t, body: { userId: U.X_ADMIN1.id } });
  violation('SELF_DENIED', denied(r1) && codeOf(r1) === 'TENANT.SELF_REVOKE_FORBIDDEN' && denied(r2) && codeOf(r2) === 'TENANT.SELF_MODIFICATION_FORBIDDEN' && denied(r3),
    `self: DELETE ${r1.status}/${codeOf(r1)}, PUT ${r2.status}/${codeOf(r2)}, POST ${r3.status}/${codeOf(r3)}`);
  const p = await api('POST', `/tenants/${T.X.id}/memberships`, { token: await tok('U_PLATFORM'), body: { userId: ids.U_PLATFORM } });
  violation('SELF_DENIED', denied(p), `platform SUPER self-grant → HTTP ${p.status}`);
  violation('UNCHANGED', (await memberStatus('X_ADMIN1', 'X')) === 'ACTIVE' && (await tenantRoleOf('X_ADMIN1', 'X')).length === 0
    && !(await one(`SELECT 1 FROM tenant_memberships WHERE "userId" = $1 AND "tenantId" = $2`, [ids.U_PLATFORM, T.X.id])), 'self-change applied');
});

// ── Last active administrator ───────────────────────────────────────────────

secTest('P7AR-D01-LAST-ADMIN-01', { area: 'tenants', sec: ['D-01'], title: 'the last active administrator of a tenant cannot be removed or demoted (also not by platform SUPER: no recovery exception); with a second administrator the change is allowed' }, async () => {
  const sup = await tok('U_PLATFORM');
  const r1 = await api('DELETE', `/tenants/${T.Y.id}/memberships/${U.Y_ADMIN.id}`, { token: sup });
  const r2 = await api('PUT', `/tenants/${T.Y.id}/memberships/${U.Y_ADMIN.id}/role`, { token: sup, body: { roleId: await roleId('Read Only') } });
  violation('LAST_ADMIN_KEPT', r1.status === 409 && codeOf(r1) === 'TENANT.LAST_ADMINISTRATOR' && r2.status === 409 && codeOf(r2) === 'TENANT.LAST_ADMINISTRATOR',
    `last admin: DELETE ${r1.status}/${codeOf(r1)}, PUT ${r2.status}/${codeOf(r2)}`);
  violation('UNCHANGED', (await memberStatus('Y_ADMIN', 'Y')) === 'ACTIVE' && (await tenantRoleOf('Y_ADMIN', 'Y')).length === 0
    && (await audits('Y', 'TENANT_MEMBERSHIP_REVOKED', 'Y_ADMIN')) === 0, 'last admin removed or demoted, or a refused change audited');
  // Promote a second administrator; then the demotion of one is allowed.
  assertOk(await api('PUT', `/tenants/${T.Y.id}/memberships/${U.Y_OTHER.id}/role`, { token: sup, body: { roleId: await roleId('System Admin') } }), 'promote a second admin');
  assertOk(await api('PUT', `/tenants/${T.Y.id}/memberships/${U.Y_ADMIN.id}/role`, { token: sup, body: { roleId: await roleId('Read Only') } }), 'demote one of two admins');
  const r3 = await api('DELETE', `/tenants/${T.Y.id}/memberships/${U.Y_OTHER.id}`, { token: sup });
  violation('LAST_ADMIN_KEPT', r3.status === 409, `now-last admin removed: HTTP ${r3.status}/${codeOf(r3)}`);
  // Restore Y: Y_ADMIN back to its home role (clear), then Y_OTHER back to no tenant role.
  assertOk(await api('PUT', `/tenants/${T.Y.id}/memberships/${U.Y_ADMIN.id}/role`, { token: sup, body: { roleId: null } }), 'restore Y_ADMIN');
  assertOk(await api('PUT', `/tenants/${T.Y.id}/memberships/${U.Y_OTHER.id}/role`, { token: sup, body: { roleId: null } }), 'restore Y_OTHER');
});

secTest('P7AR-D01-ADMIN-DEFINITION-01', { area: 'tenants', sec: ['D-01'], title: 'an inactive account or a removed membership is not an active administrator: it does not keep the last real administrator removable' }, async () => {
  const sup = await tok('U_PLATFORM');
  // Y_OTHER becomes a System Admin of Y but its account is SUSPENDED: Y_ADMIN is still the last ACTIVE administrator.
  assertOk(await api('PUT', `/tenants/${T.Y.id}/memberships/${U.Y_OTHER.id}/role`, { token: sup, body: { roleId: await roleId('System Admin') } }), 'promote Y_OTHER');
  await q(`UPDATE users SET status = 'SUSPENDED' WHERE id = $1`, [U.Y_OTHER.id]);
  try {
    const r = await api('DELETE', `/tenants/${T.Y.id}/memberships/${U.Y_ADMIN.id}`, { token: sup });
    violation('INACTIVE_NOT_ADMIN', r.status === 409 && codeOf(r) === 'TENANT.LAST_ADMINISTRATOR', `suspended co-admin counted: HTTP ${r.status}/${codeOf(r)}`);
  } finally {
    await q(`UPDATE users SET status = 'ACTIVE' WHERE id = $1`, [U.Y_OTHER.id]);
  }
  assertOk(await api('PUT', `/tenants/${T.Y.id}/memberships/${U.Y_OTHER.id}/role`, { token: sup, body: { roleId: null } }), 'restore Y_OTHER');
  violation('UNCHANGED', (await memberStatus('Y_ADMIN', 'Y')) === 'ACTIVE', 'Y_ADMIN removed');
});

// ── Concurrent administrator removal ────────────────────────────────────────

secTest('P7AR-D01-CONCURRENT-01', { area: 'tenants', sec: ['D-01'], title: 'two concurrent removals of the last two administrators (platform SUPER) and two administrators removing each other never leave the tenant without an active administrator' }, async () => {
  const sup = await tok('U_PLATFORM');
  // Z has four administrators: take two away first, so exactly two remain.
  assertOk(await api('DELETE', `/tenants/${T.Z.id}/memberships/${U.Z_ADMIN3.id}`, { token: sup }), 'setup: remove Z_ADMIN3');
  assertOk(await api('DELETE', `/tenants/${T.Z.id}/memberships/${U.Z_ADMIN4.id}`, { token: sup }), 'setup: remove Z_ADMIN4');
  // (a) Platform SUPER removes both remaining administrators at the same time.
  const lock = await holdAdvisoryLock(LOCK(T.Z.id));
  let a, b;
  try {
    const pa = api('DELETE', `/tenants/${T.Z.id}/memberships/${U.Z_ADMIN1.id}`, { token: sup });
    const pb = api('DELETE', `/tenants/${T.Z.id}/memberships/${U.Z_ADMIN2.id}`, { token: sup });
    const probe = await txClient();
    try { need(await probe.waitForWaiter(), 'the removals never waited on the tenant-membership lock'); } finally { await probe.rollback(); }
    await new Promise((r) => setTimeout(r, 300)); // let the second request reach the lock too
    await lock.release();
    [a, b] = await Promise.all([pa, pb]);
  } finally { await lock.release(); }
  const statuses = [a.status, b.status].sort();
  violation('ONE_REMOVAL_WINS', ok(a) !== ok(b) && [a, b].some((r) => r.status === 409 && codeOf(r) === 'TENANT.LAST_ADMINISTRATOR'),
    `concurrent removals: ${statuses.join(',')} (${codeOf(a)}, ${codeOf(b)})`);
  const remaining = (await one(`SELECT count(*)::int n FROM tenant_memberships WHERE "tenantId" = $1 AND status = 'ACTIVE' AND "userId" = ANY($2::text[])`, [T.Z.id, [U.Z_ADMIN1.id, U.Z_ADMIN2.id]])).n;
  violation('ADMIN_REMAINS', remaining === 1, `active administrators left: ${remaining}`);
  // Restore two administrators (Z_ADMIN3 and Z_ADMIN4 back).
  for (const l of ['Z_ADMIN3', 'Z_ADMIN4']) assertOk(await api('POST', `/tenants/${T.Z.id}/memberships`, { token: sup, body: { userId: U[l].id } }), `restore ${l}`);
  const survivor = ok(a) ? 'Z_ADMIN2' : 'Z_ADMIN1';
  assertOk(await api('DELETE', `/tenants/${T.Z.id}/memberships/${U[survivor].id}`, { token: sup }), 'setup: leave Z_ADMIN3 and Z_ADMIN4');
  // (b) The two remaining administrators remove each other at the same time.
  const [t3, t4] = [await tok('Z_ADMIN3'), await tok('Z_ADMIN4')];
  const lock2 = await holdAdvisoryLock(LOCK(T.Z.id));
  let c, d;
  try {
    const pc = api('DELETE', `/tenants/${T.Z.id}/memberships/${U.Z_ADMIN4.id}`, { token: t3 });
    const pd = api('DELETE', `/tenants/${T.Z.id}/memberships/${U.Z_ADMIN3.id}`, { token: t4 });
    const probe = await txClient();
    try { need(await probe.waitForWaiter(), 'the mutual removals never waited on the tenant-membership lock'); } finally { await probe.rollback(); }
    await new Promise((r) => setTimeout(r, 300));
    await lock2.release();
    [c, d] = await Promise.all([pc, pd]);
  } finally { await lock2.release(); }
  violation('ONE_REMOVAL_WINS', ok(c) !== ok(d) && [c, d].some((r) => r.status === 403 || r.status === 409),
    `mutual removals: ${c.status}/${codeOf(c)}, ${d.status}/${codeOf(d)}`);
  const left = (await one(`SELECT count(*)::int n FROM tenant_memberships WHERE "tenantId" = $1 AND status = 'ACTIVE' AND "userId" = ANY($2::text[])`, [T.Z.id, [U.Z_ADMIN3.id, U.Z_ADMIN4.id]])).n;
  violation('ADMIN_REMAINS', left === 1, `active administrators left after mutual removal: ${left}`);
});

// ── Audit failure rollback ──────────────────────────────────────────────────

secTest('P7AR-D01-AUDIT-ROLLBACK-01', { area: 'tenants', sec: ['D-01'], title: 'a failure writing the membership audit row rolls the membership change back (audit in the same transaction)' }, async () => {
  const name = `p7ar_d01_fail_audit_${Math.floor(Math.random() * 1e9)}`;
  await q(`CREATE OR REPLACE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.action IN ('TENANT_MEMBERSHIP_REVOKED', 'TENANT_MEMBERSHIP_ROLE_SET') AND NEW.target->>'targetUserId' = '${U.X_MEMBER.id}' THEN RAISE EXCEPTION 'p7ar injected audit failure'; END IF; RETURN NEW; END $$`);
  await q(`CREATE TRIGGER ${name}_t BEFORE INSERT ON platform_audit_logs FOR EACH ROW EXECUTE FUNCTION ${name}()`);
  let r1, r2;
  try {
    const t = await tok('X_ADMIN1');
    r1 = await api('DELETE', `/tenants/${T.X.id}/memberships/${U.X_MEMBER.id}`, { token: t, app5xxCode: 'GENERIC.UNEXPECTED' });
    r2 = await api('PUT', `/tenants/${T.X.id}/memberships/${U.X_MEMBER.id}/role`, { token: t, body: { roleId: await roleId('Read Only') }, app5xxCode: 'GENERIC.UNEXPECTED' });
  } finally {
    await q(`DROP TRIGGER IF EXISTS ${name}_t ON platform_audit_logs`);
    await q(`DROP FUNCTION IF EXISTS ${name}()`);
  }
  violation('AUDIT_IN_TX', r1.status >= 400 && r2.status >= 400, `changes with a failing audit: DELETE ${r1.status}, PUT ${r2.status}`);
  violation('ROLLED_BACK', (await memberStatus('X_MEMBER', 'X')) === 'ACTIVE' && (await tenantRoleOf('X_MEMBER', 'X')).length === 0, 'membership change survived its failed audit');
});

// ── Revocation takes effect ─────────────────────────────────────────────────

secTest('P7AR-D01-REVOCATION-EFFECT-01', { area: 'tenants', sec: ['D-01', 'SEC-12'], title: 'a revoked membership is refused on the member\'s next request; a re-grant restores access' }, async () => {
  // X_HR is homed in tenant X (membership ACTIVE). Its session works first.
  const hr = await tok('X_HR');
  assertOk(await api('GET', '/auth/me', { token: hr }), 'member session before revocation');
  assertOk(await api('DELETE', `/tenants/${T.X.id}/memberships/${U.X_HR.id}`, { token: await tok('X_ADMIN1') }), 'revoke X_HR');
  const after1 = await api('GET', '/employees?limit=1', { token: hr });
  violation('REVOCATION_EFFECTIVE', after1.status === 401 || after1.status === 403, `revoked member → HTTP ${after1.status}/${codeOf(after1)}`);
  assertOk(await api('POST', `/tenants/${T.X.id}/memberships`, { token: await tok('X_ADMIN1'), body: { userId: U.X_HR.id } }), 're-grant X_HR');
  violation('REACTIVATED', (await memberStatus('X_HR', 'X')) === 'ACTIVE' && (await audits('X', 'TENANT_MEMBERSHIP_REACTIVATED', 'X_HR')) === 1, 're-grant not applied or not audited');
});

// ── Unauthorized role assignment ────────────────────────────────────────────

secTest('P7AR-D01-ROLE-ASSIGNMENT-01', { area: 'tenants', sec: ['D-01'], title: 'a role granting a permission the administrator does not hold, or a deleted role, cannot be assigned; a role within the administrator\'s own permissions can' }, async () => {
  const t = await tok('X_ADMIN1');
  // A synthetic role holding an explicit-only permission that System Admin does not hold.
  const explicitOnly = 'finance:bulk-create';
  need(!(await holdsPerm('System Admin', explicitOnly)), `System Admin unexpectedly holds ${explicitOnly}`);
  const rid = randomUUID();
  await q(`INSERT INTO roles (id, name, description, "isSystem", "updatedAt") VALUES ($1, $2, 'p7ar d01 synthetic', false, now())`, [rid, `P7AR D01 Escalation ${rid.slice(0, 8)}`]);
  created.roles.push(rid);
  await q(`INSERT INTO role_permissions ("roleId", "permissionId") SELECT $1, id FROM permissions WHERE name = $2`, [rid, explicitOnly]);
  const r1 = await api('PUT', `/tenants/${T.X.id}/memberships/${U.X_MEMBER.id}/role`, { token: t, body: { roleId: rid } });
  violation('NO_ESCALATION', denied(r1) && codeOf(r1) === 'TENANT.ROLE_ASSIGNMENT_FORBIDDEN', `escalating role → HTTP ${r1.status}/${codeOf(r1)}`);
  // A deleted role.
  await q(`UPDATE roles SET "deletedAt" = now() WHERE id = $1`, [rid]);
  const r2 = await api('PUT', `/tenants/${T.X.id}/memberships/${U.X_MEMBER.id}/role`, { token: t, body: { roleId: rid } });
  violation('DELETED_ROLE_REFUSED', r2.status === 404 && codeOf(r2) === 'ROLE.NOT_FOUND', `deleted role → HTTP ${r2.status}/${codeOf(r2)}`);
  violation('UNCHANGED', (await tenantRoleOf('X_MEMBER', 'X')).length === 0, 'refused role stored');
  // A permitted role (positive control), then clear.
  assertOk(await api('PUT', `/tenants/${T.X.id}/memberships/${U.X_MEMBER.id}/role`, { token: t, body: { roleId: await roleId('Recruiter') } }), 'assign Recruiter');
  assertOk(await api('PUT', `/tenants/${T.X.id}/memberships/${U.X_MEMBER.id}/role`, { token: t, body: { roleId: null } }), 'clear');
});

// ── Stale permissions; SUPER hierarchy ──────────────────────────────────────

secTest('P7AR-D01-STALE-PERMISSION-01', { area: 'tenants', sec: ['D-01', 'B4'], title: 'a membership change parked behind the tenant lock is refused when tenants:manage-members is revoked before it runs (checked inside the transaction)' }, async () => {
  const t = await tok('X_ADMIN1');
  const lock = await holdAdvisoryLock(LOCK(T.X.id));
  let r;
  const was = await holdsPerm('System Admin', PERM);
  try {
    const p = api('DELETE', `/tenants/${T.X.id}/memberships/${U.X_MEMBER.id}`, { token: t });
    const probe = await txClient();
    try { need(await probe.waitForWaiter(), 'the revoke never waited on the tenant-membership lock'); } finally { await probe.rollback(); }
    await setPerm('System Admin', PERM, false);
    await lock.release();
    r = await p;
  } finally {
    await lock.release();
    if (was) await setPerm('System Admin', PERM, true);
  }
  violation('STALE_REFUSED', denied(r) && codeOf(r) === 'AUTH.CAPABILITY_REVOKED', `parked revoke after the permission was removed → HTTP ${r.status}/${codeOf(r)}`);
  violation('UNCHANGED', (await memberStatus('X_MEMBER', 'X')) === 'ACTIVE', 'membership revoked with a stale permission');
});

secTest('P7AR-D01-HIERARCHY-01', { area: 'tenants', sec: ['D-01', 'Phase 3.17'], title: 'a company administrator cannot revoke or change the tenant role of a SUPER PlatformAdmin member' }, async () => {
  const sup = await tok('U_PLATFORM');
  assertOk(await api('POST', `/tenants/${T.X.id}/memberships`, { token: sup, body: { userId: U.X_ADMIN2.id } }), 'idempotent grant (setup)');
  // Make U_PLATFORM a member of X through the database (platform self-grant is refused by design).
  await q(`INSERT INTO tenant_memberships (id, "userId", "tenantId", status, "joinedAt", "createdAt", "updatedAt") VALUES (gen_random_uuid()::text, $1, $2, 'ACTIVE', now(), now(), now()) ON CONFLICT ("userId", "tenantId") DO UPDATE SET status = 'ACTIVE'`, [ids.U_PLATFORM, T.X.id]);
  try {
    const t = await tok('X_ADMIN1');
    const r1 = await api('DELETE', `/tenants/${T.X.id}/memberships/${ids.U_PLATFORM}`, { token: t });
    const r2 = await api('PUT', `/tenants/${T.X.id}/memberships/${ids.U_PLATFORM}/role`, { token: t, body: { roleId: await roleId('Read Only') } });
    violation('HIERARCHY', denied(r1) && codeOf(r1) === 'TENANT.SUPER_REVOKE_REQUIRES_SUPER' && denied(r2) && codeOf(r2) === 'TENANT.SUPER_ROLE_CHANGE_REQUIRES_SUPER',
      `SUPER member: DELETE ${r1.status}/${codeOf(r1)}, PUT ${r2.status}/${codeOf(r2)}`);
    violation('UNCHANGED', (await one(`SELECT status::text s FROM tenant_memberships WHERE "userId" = $1 AND "tenantId" = $2`, [ids.U_PLATFORM, T.X.id]))?.s === 'ACTIVE', 'SUPER membership revoked');
  } finally {
    await q(`DELETE FROM membership_roles WHERE "membershipId" IN (SELECT id FROM tenant_memberships WHERE "userId" = $1 AND "tenantId" = $2)`, [ids.U_PLATFORM, T.X.id]);
    await q(`DELETE FROM tenant_memberships WHERE "userId" = $1 AND "tenantId" = $2`, [ids.U_PLATFORM, T.X.id]);
  }
});
