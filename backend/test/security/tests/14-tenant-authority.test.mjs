// Phase 1.2 Package A — approved decisions BD-01, BD-03 and BD-05 (doc 31).
//
//   BD-01  "System Admin" is a TENANT administrator; platform authority only
//          from a PlatformAdmin row, level respected (SUPPORT reads,
//          OPERATOR operates, SUPER destroys).
//   BD-03  No implicit master tenant.
//   BD-05  Server-derived tenant scope; a selection only narrows; a role held
//          in one tenant does not travel into another; mutations need an
//          explicit tenant; list and KPI results agree.
//
// Every negative test checks the database (or the response body), not only
// the status code. Positive controls show legitimate tenant and platform
// administration keeps working.
import { after } from 'node:test';
import { secTest, assert, assertOk, assertDenied, need, violation, setupOk } from '../lib/harness.mjs';
import { noForeignData, rowUnchanged, noForeignWrite } from '../lib/checks.mjs';
import { api, ids, tokenFor, listOf, containsId, login, switchTenant } from '../lib/http.mjs';
import { one, q, closeDb } from '../lib/db.mjs';

after(closeDb);

const codeOf = (r) => r.body?.code ?? r.body?.error?.code ?? r.body?.message?.code ?? null;
const totalOf = (r) => {
  const b = r.body ?? {};
  for (const v of [b.total, b.meta?.total, b.data?.total, b.pagination?.total, b.data?.meta?.total]) {
    if (typeof v === 'number') return v;
  }
  return null;
};
const roleId = async (name) => (await one(`SELECT id FROM roles WHERE name = $1 AND "deletedAt" IS NULL`, [name]))?.id;

/** Log in and (optionally) switch to `tenant`; returns the access token. */
async function sessionIn(label, tenant) {
  const l = await login(label);
  setupOk(l.response, `login ${label}`);
  if (!tenant) return l.accessToken;
  const s = await switchTenant(l.accessToken, ids[`T_${tenant}`]);
  setupOk(s.response, `${label} switch to tenant ${tenant}`);
  return s.accessToken;
}

// ── BD-01: the role name grants no platform authority ───────────────────────

secTest('BD01-ROLENAME-SELECTION-01', { area: 'auth', sec: ['SEC-11'], title: 'tenant "System Admin" cannot select another tenant (?tenantId=B): 403, no tenant-B data' }, async () => {
  const r = await api('GET', `/documents?limit=200&tenantId=${ids.T_B}`, { token: await tokenFor('U_A_SYSADMIN') });
  noForeignData(r, ['D_B1'], 'GET /documents?tenantId=B as tenant System Admin');
  violation('SELECTION_REJECTED', r.status === 403 && codeOf(r) === 'TENANT.SELECTION_NOT_AUTHORIZED', `foreign selection not rejected: HTTP ${r.status} ${codeOf(r)}`, { status: r.status });
});

secTest('BD01-PLATFORM-ONLY-ROLES-01', { area: 'auth', sec: ['SEC-11'], title: 'tenant "System Admin" cannot create a global role' }, async () => {
  const name = 'SECFIX BD01 tenant-admin role';
  const r = await api('POST', '/roles', { token: await tokenFor('U_A_SYSADMIN'), body: { name, description: 'secfix' } });
  const n = (await q(`SELECT count(*)::int n FROM roles WHERE name = $1`, [name]))[0].n;
  noForeignWrite(n, r.status, 'global role created by tenant System Admin', 'PLATFORM_ADMIN_REQUIRED');
  violation('PLATFORM_ADMIN_REQUIRED', codeOf(r) === 'AUTH.PLATFORM_ADMIN_REQUIRED', `expected AUTH.PLATFORM_ADMIN_REQUIRED, got HTTP ${r.status} ${codeOf(r)}`);
});

secTest('BD01-PLATFORM-ONLY-SETTINGS-01', { area: 'auth', sec: ['SEC-11'], title: 'tenant "System Admin" cannot change a platform-wide setting' }, async () => {
  const key = 'logs.retentionDays';
  const snap = async () => JSON.stringify(await q(`SELECT key, value FROM system_settings WHERE key = $1`, [key]));
  const before = await snap();
  const r = await api('PATCH', '/settings', { token: await tokenFor('U_A_SYSADMIN'), body: { settings: { [key]: '3' } } });
  const afterSnap = await snap();
  violation('PLATFORM_ADMIN_REQUIRED', before === afterSnap, `platform setting ${key} changed by a tenant System Admin (HTTP ${r.status})`, { status: r.status });
  violation('PLATFORM_ADMIN_REQUIRED', r.status === 403 && codeOf(r) === 'AUTH.PLATFORM_ADMIN_REQUIRED', `expected AUTH.PLATFORM_ADMIN_REQUIRED, got HTTP ${r.status} ${codeOf(r)}`);
});

secTest('BD01-PLATFORM-ONLY-BACKUP-01', { area: 'auth', sec: ['SEC-11'], title: 'tenant "System Admin" cannot list or create database backups' }, async () => {
  const tok = await tokenFor('U_A_SYSADMIN');
  assertDenied(await api('GET', '/backup', { token: tok }), 'GET /backup', 'PLATFORM_ADMIN_REQUIRED');
  assertDenied(await api('GET', '/backup/schedule', { token: tok }), 'GET /backup/schedule', 'PLATFORM_ADMIN_REQUIRED');
});

secTest('BD01-PLATFORM-ONLY-LOGCLEAR-01', { area: 'logs', sec: ['SEC-20', 'SEC-11'], title: 'tenant "System Admin" cannot clear audit logs (every tenant)' }, async () => {
  const before = (await q(`SELECT count(*)::int n FROM audit_logs WHERE "deletedAt" IS NULL`))[0].n;
  // Filter narrowed to an entity that does not exist, so even a regression clears nothing.
  const r = await api('DELETE', '/logs?entity=SECFIX_NO_SUCH_ENTITY', { token: await tokenFor('U_A_SYSADMIN') });
  const afterN = (await q(`SELECT count(*)::int n FROM audit_logs WHERE "deletedAt" IS NULL`))[0].n;
  violation('PLATFORM_ADMIN_REQUIRED', r.status === 403 && codeOf(r) === 'AUTH.PLATFORM_ADMIN_REQUIRED', `clear logs not refused: HTTP ${r.status} ${codeOf(r)}`, { status: r.status });
  assert.ok(afterN >= before, 'audit log rows disappeared');
});

secTest('BD01-USER-BYID-CROSS-01', { area: 'users', sec: ['SEC-11'], title: 'tenant "System Admin" cannot read or change permissions of a tenant-B user' }, async () => {
  const tok = await tokenFor('U_A_SYSADMIN');
  const g = await api('GET', `/users/${ids.U_B_HR}/permissions`, { token: tok });
  assertDenied(g, 'GET /users/U_B_HR/permissions');
  // The error envelope echoes the request path; the permission data must not appear.
  violation('NO_FOREIGN_DATA', !Array.isArray(g.body?.permissions) && !Array.isArray(g.body), 'tenant-B user permissions returned');
  const before = (await q(`SELECT count(*)::int n FROM agency_user_permissions WHERE "userId" = $1`, [ids.U_B_HR]))[0].n;
  const w = await api('POST', `/users/${ids.U_B_HR}/permissions`, { token: tok, body: { permission: "employees:read", granted: true } });
  const afterN = (await q(`SELECT count(*)::int n FROM agency_user_permissions WHERE "userId" = $1`, [ids.U_B_HR]))[0].n;
  violation('NO_FOREIGN_WRITE', before === afterN, `tenant-B user permissions changed (HTTP ${w.status})`);
  assertDenied(w, 'POST /users/U_B_HR/permissions');
});

secTest('BD01-AGENCY-BYID-CROSS-01', { area: 'agencies', sec: ['SEC-11'], title: 'tenant "System Admin" cannot read or change a tenant-B agency\'s permission overrides' }, async () => {
  const tok = await tokenFor('U_A_SYSADMIN');
  assertDenied(await api('GET', `/agencies/${ids.AG_B1}/permission-overrides`, { token: tok }), 'GET overrides of AG_B1');
  const before = (await q(`SELECT count(*)::int n FROM agency_permission_overrides WHERE "agencyId" = $1`, [ids.AG_B1]))[0].n;
  const w = await api('POST', `/agencies/${ids.AG_B1}/permission-overrides`, { token: tok, body: { permission: 'employees:read', allow: false } });
  const afterN = (await q(`SELECT count(*)::int n FROM agency_permission_overrides WHERE "agencyId" = $1`, [ids.AG_B1]))[0].n;
  noForeignWrite(afterN - before, w.status, 'override written on tenant-B agency');
});

secTest('BD01-TENANT-MEMBERS-FOREIGN-01', { area: 'tenants', sec: ['SEC-11'], title: 'tenant "System Admin" of A cannot manage tenant-B memberships' }, async () => {
  const tok = await tokenFor('U_A_SYSADMIN');
  const r = await api('GET', `/tenants/${ids.T_B}/memberships`, { token: tok });
  assertDenied(r, 'GET /tenants/B/memberships');
  noForeignData(r, ['U_B_HR'], 'GET /tenants/B/memberships');
});

secTest('BD01-TENANT-ADMIN-OWN-01', { area: 'auth', sec: ['SEC-11'], title: 'tenant "System Admin" still administers its own tenant (positive control)' }, async () => {
  const tok = await tokenFor('U_A_SYSADMIN');
  const docs = await api('GET', '/documents?limit=500&search=D_A1', { token: tok });
  assertOk(docs, 'GET /documents (own tenant)');
  assert.ok(containsId(listOf(docs), ids.D_A1), 'own-tenant document missing');
  assertOk(await api('GET', `/users/${ids.U_A_HR}/permissions`, { token: tok }), 'own-tenant user permissions');
  assertOk(await api('GET', `/tenants/${ids.T_A}/memberships`, { token: tok }), 'own-tenant memberships');
  const d = await api('DELETE', `/documents/${ids.D_A_SA_DELETE}`, { token: tok });
  assertOk(d, 'own-tenant document delete');
  assert.notEqual((await one(`SELECT "deletedAt" FROM documents WHERE id = $1`, [ids.D_A_SA_DELETE])).deletedAt, null, 'own document not deleted');
});

// ── BD-01: PlatformAdmin levels ─────────────────────────────────────────────

secTest('BD01-PA-SUPPORT-READ-01', { area: 'auth', sec: ['SEC-11'], title: 'PlatformAdmin SUPPORT reads another tenant (positive control)' }, async () => {
  const r = await api('GET', `/documents?limit=500&search=D_B1&tenantId=${ids.T_B}`, { token: await tokenFor('U_PA_SUPPORT') });
  assertOk(r, 'GET /documents?tenantId=B as SUPPORT');
  assert.ok(containsId(listOf(r), ids.D_B1), 'tenant-B document not listed for a SUPPORT platform admin');
});

secTest('BD01-PA-SUPPORT-NOWRITE-01', { area: 'auth', sec: ['SEC-11'], title: 'PlatformAdmin SUPPORT cannot delete another tenant\'s document or create a global role' }, async () => {
  const tok = await tokenFor('U_PA_SUPPORT');
  const before = await one(`SELECT "deletedAt" FROM documents WHERE id = $1`, [ids.D_B_V_DELETE]);
  need(before && before.deletedAt === null, 'D_B_V_DELETE missing or deleted');
  const r = await api('DELETE', `/documents/${ids.D_B_V_DELETE}`, { token: tok });
  rowUnchanged(before, await one(`SELECT "deletedAt" FROM documents WHERE id = $1`, [ids.D_B_V_DELETE]), r.status, 'tenant-B document deleted by SUPPORT');
  const name = 'SECFIX BD01 support role';
  const c = await api('POST', '/roles', { token: tok, body: { name } });
  noForeignWrite((await q(`SELECT count(*)::int n FROM roles WHERE name = $1`, [name]))[0].n, c.status, 'role created by SUPPORT', 'PLATFORM_ADMIN_REQUIRED');
});

secTest('BD01-PA-OPERATOR-ROLES-01', { area: 'auth', sec: ['SEC-11'], title: 'PlatformAdmin OPERATOR creates a global role but cannot delete it; SUPER can (positive + negative)' }, async () => {
  const name = 'SECFIX BD01 operator role';
  const c = await api('POST', '/roles', { token: await tokenFor('U_PA_OPERATOR'), body: { name, description: 'secfix' } });
  assertOk(c, 'POST /roles as OPERATOR');
  const row = await one(`SELECT id FROM roles WHERE name = $1 AND "deletedAt" IS NULL`, [name]);
  need(row, 'role not created');
  const d = await api('DELETE', `/roles/${row.id}`, { token: await tokenFor('U_PA_OPERATOR') });
  violation('PLATFORM_ADMIN_REQUIRED', d.status === 403 && codeOf(d) === 'AUTH.PLATFORM_ADMIN_REQUIRED', `OPERATOR delete not refused: HTTP ${d.status} ${codeOf(d)}`);
  assert.ok(await one(`SELECT id FROM roles WHERE id = $1 AND "deletedAt" IS NULL`, [row.id]), 'role removed by OPERATOR');
  assertOk(await api('DELETE', `/roles/${row.id}`, { token: await tokenFor('U_PLATFORM') }), 'DELETE /roles as SUPER');
});

secTest('BD01-PA-SUPER-BACKUP-01', { area: 'auth', sec: ['SEC-11'], title: 'PlatformAdmin SUPER reaches the platform-wide backup listing (positive control)' }, async () => {
  assertOk(await api('GET', '/backup/schedule', { token: await tokenFor('U_PLATFORM') }), 'GET /backup/schedule as SUPER');
  assertDenied(await api('GET', '/backup/schedule', { token: await tokenFor('U_PA_OPERATOR') }), 'GET /backup/schedule as OPERATOR', 'PLATFORM_ADMIN_REQUIRED');
});

// ── BD-05: per-tenant roles and memberships ─────────────────────────────────

secTest('BD05-NOROLE-MEMBER-01', { area: 'auth', sec: ['SEC-11', 'SEC-12'], title: 'a member of tenant B without a tenant-B role holds no permissions there' }, async () => {
  const tok = await sessionIn('U_MEMBER_NOROLE', 'B');
  const me = await api('GET', '/auth/me', { token: tok });
  setupOk(me, 'GET /auth/me');
  const perms = me.body?.permissions ?? me.body?.data?.permissions ?? [];
  violation('NO_ROLE_OUTSIDE_HOME', perms.length === 0, `home role carried into tenant B: ${perms.length} permission(s)`, { roleSource: me.body?.roleSource });
  const r = await api('GET', '/employees?limit=200', { token: tok });
  noForeignData(r, ['E_B1'], 'GET /employees in tenant B without a role');
  assertDenied(r, 'GET /employees without a tenant-B role');
});

secTest('BD05-MEMBERSHIP-ROLE-SET-01', { area: 'tenants', sec: ['SEC-11'], title: 'a tenant-B role is assigned by tenant-B administration only and applies at once' }, async () => {
  const ro = await roleId('Read Only');
  need(ro, 'Read Only role missing');
  const path = `/tenants/${ids.T_B}/memberships/${ids.U_MEMBER_NOROLE}/role`;
  // Tenant-A System Admin is not an administrator of B.
  const denied = await api('PUT', path, { token: await tokenFor('U_A_SYSADMIN'), body: { roleId: ro } });
  assertDenied(denied, 'tenant-A System Admin sets a tenant-B role');
  need((await q(`SELECT count(*)::int n FROM membership_roles mr JOIN tenant_memberships tm ON tm.id = mr."membershipId" WHERE tm."userId" = $1 AND tm."tenantId" = $2`, [ids.U_MEMBER_NOROLE, ids.T_B]))[0].n === 0, 'tenant-B role written by a foreign admin');
  // Tenant-B System Admin can.
  assertOk(await api('PUT', path, { token: await tokenFor('U_B_SYSADMIN'), body: { roleId: ro } }), 'tenant-B System Admin sets the role');
  const tok = await sessionIn('U_MEMBER_NOROLE', 'B');
  const me = await api('GET', '/auth/me', { token: tok });
  assert.equal(me.body?.role ?? me.body?.data?.role, 'Read Only', 'tenant role not applied');
  assertOk(await api('GET', '/employees?limit=5', { token: tok }), 'Read Only may list employees in B');
  // Remove it again (platform OPERATOR+ may administer any tenant).
  assertOk(await api('PUT', path, { token: await tokenFor('U_PLATFORM'), body: { roleId: null } }), 'platform clears the role');
  const me2 = await api('GET', '/auth/me', { token: await sessionIn('U_MEMBER_NOROLE', 'B') });
  assert.equal((me2.body?.permissions ?? []).length, 0, 'cleared role still grants permissions');
});

secTest('BD05-DIFFROLE-01', { area: 'auth', sec: ['SEC-11'], title: 'HR Manager in A and Read Only in B: tenant-B session cannot create employees; tenant-A session can' }, async () => {
  const meA = await api('GET', '/auth/me', { token: await sessionIn('U_DIFFROLE') });
  setupOk(meA, 'GET /auth/me (A)');
  assert.ok((meA.body?.permissions ?? []).includes('employees:create'), 'HR Manager permissions missing in home tenant');
  const tokB = await sessionIn('U_DIFFROLE', 'B');
  const meB = await api('GET', '/auth/me', { token: tokB });
  violation('ROLE_PER_TENANT', meB.body?.role === 'Read Only' && !(meB.body?.permissions ?? []).includes('employees:create'),
    `tenant-B session carries the home role: role=${meB.body?.role}`, {});
  const email = 'secfix.bd05.diffrole@secfix.test';
  const r = await api('POST', '/employees', { token: tokB, body: { firstName: 'Bd', lastName: 'Diffrole', email, phone: '+000 0000 0009', dateOfBirth: '1990-01-01', nationality: 'Testland', addressLine1: 'x', city: 'x', country: 'Testland', postalCode: '0' } });
  noForeignWrite((await q(`SELECT count(*)::int n FROM employees WHERE email = $1`, [email]))[0].n, r.status, 'employee created with a Read Only tenant role');
});

secTest('BD05-MULTI-MEMBERSHIP-01', { area: 'auth', sec: ['SEC-11'], title: 'two memberships: the tenant-B session sees tenant B only (positive + negative)' }, async () => {
  const tok = await sessionIn('U_MULTI', 'B');
  // Positive: a tenant-B document is visible to the tenant-B HR role.
  const d = await api('GET', '/documents?limit=500&search=D_B1', { token: tok });
  assertOk(d, 'GET /documents in B');
  assert.ok(containsId(listOf(d), ids.D_B1), 'tenant-B document missing in the tenant-B session');
  // Negative: nothing of tenant A — not even the user's own home-agency employee.
  const r = await api('GET', '/employees?limit=500', { token: tok });
  assertOk(r, 'GET /employees in B');
  noForeignData(r, ['E_A1'], 'tenant-A employee in the tenant-B session');
  noForeignData(d, ['D_A1'], 'tenant-A document in the tenant-B session');
});

secTest('BD05-REMOVED-SUSPENDED-01', { area: 'auth', sec: ['SEC-12'], title: 'REMOVED or SUSPENDED membership cannot be entered' }, async () => {
  for (const label of ['U_A_NOMEMBER', 'U_SUSPENDED_B']) {
    const l = await login(label);
    if (l.status >= 300) continue; // no tenant to log into at all is also a denial
    const s = await switchTenant(l.accessToken, ids.T_B);
    assertDenied(s.response, `${label} switch to tenant B`);
  }
});

// ── BD-05: tenant selection ─────────────────────────────────────────────────

secTest('BD05-SELECT-OWN-01', { area: 'documents', sec: ['SEC-11'], title: 'selecting the own tenant explicitly works (positive control)' }, async () => {
  const r = await api('GET', `/employees?limit=500&tenantId=${ids.T_A}`, { token: await tokenFor('U_A_HR') });
  assertOk(r, 'GET /employees?tenantId=A');
  assert.ok(containsId(listOf(r), ids.E_A1));
});

secTest('BD05-SELECT-FOREIGN-01', { area: 'employees', sec: ['SEC-11'], title: 'an unauthorized tenant selection is rejected, not silently replaced' }, async () => {
  const r = await api('GET', `/employees?limit=500&tenantId=${ids.T_B}`, { token: await tokenFor('U_A_HR') });
  noForeignData(r, ['E_B1'], 'GET /employees?tenantId=B as tenant-A HR');
  violation('SELECTION_REJECTED', r.status === 403 && codeOf(r) === 'TENANT.SELECTION_NOT_AUTHORIZED', `foreign selection not rejected: HTTP ${r.status} ${codeOf(r)}`);
  const d = await api('GET', `/reports/dashboard?tenantId=${ids.T_B}`, { token: await tokenFor('U_A_HR') });
  violation('SELECTION_REJECTED', d.status === 403, `dashboard accepted a foreign selection: HTTP ${d.status}`);
});

secTest('BD05-ALL-TENANTS-01', { area: 'employees', sec: ['SEC-11'], title: '"All Tenants" = authorized tenants: own tenant for a tenant user, every tenant for a platform admin' }, async () => {
  const own = await api('GET', '/employees?limit=500', { token: await tokenFor('U_A_HR') });
  assertOk(own, 'tenant user, no selection');
  assert.ok(containsId(listOf(own), ids.E_A1));
  noForeignData(own, ['E_B1'], 'tenant user "All Tenants"');
  const plat = await api('GET', `/employees?limit=500&tenantId=${ids.T_B}`, { token: await tokenFor('U_PLATFORM') });
  assertOk(plat, 'platform, tenant B selected');
  assert.ok(containsId(listOf(plat), ids.E_B1), 'platform selection of B misses E_B1');
  assert.ok(!containsId(listOf(plat), ids.E_A1), 'platform selection of B leaks E_A1');
});

secTest('BD05-SEARCH-FILTER-01', { area: 'employees', sec: ['SEC-04', 'SEC-11'], title: 'search combined with the tenant filter only narrows' }, async () => {
  const r = await api('GET', '/employees?limit=500&search=EB1', { token: await tokenFor('U_A_HR') });
  assertOk(r, 'tenant search');
  noForeignData(r, ['E_B1'], 'search=EB1 as tenant-A HR');
  const p = await api('GET', `/employees?limit=500&search=EB1&tenantId=${ids.T_A}`, { token: await tokenFor('U_PLATFORM') });
  assertOk(p, 'platform search + tenant A');
  noForeignData(p, ['E_B1'], 'platform search=EB1 with tenant A selected');
});

secTest('BD05-KPI-LIST-CONSISTENT-01', { area: 'reports', sec: ['SEC-11'], title: 'dashboard employee KPI equals the employee list total for the same selection' }, async () => {
  for (const [label, qs] of [['U_PLATFORM', `tenantId=${ids.T_A}`], ['U_PLATFORM', `tenantId=${ids.T_B}`], ['U_A_HR', '']]) {
    const tok = await tokenFor(label);
    const k = await api('GET', `/reports/dashboard${qs ? '?' + qs : ''}`, { token: tok });
    const l = await api('GET', `/employees?limit=1${qs ? '&' + qs : ''}`, { token: tok });
    assertOk(k, `${label} dashboard`); assertOk(l, `${label} list`);
    const kpi = k.body?.employees?.total ?? k.body?.data?.employees?.total;
    const list = totalOf(l);
    need(typeof kpi === 'number' && typeof list === 'number', `${label}: totals not found (kpi=${kpi}, list=${list})`);
    violation('KPI_MATCHES_LIST', kpi === list, `${label} ${qs || '(no selection)'}: dashboard ${kpi} ≠ list ${list}`, { kpi, list });
  }
});

// ── BD-05: mutations need an explicit tenant ────────────────────────────────

const NEW_EMP = (email) => ({ firstName: 'Bd', lastName: 'Mutation', email, phone: '+000 0000 0008', dateOfBirth: '1990-01-01', nationality: 'Testland', addressLine1: 'x', city: 'x', country: 'Testland', postalCode: '0' });

secTest('BD05-MUTATION-NO-TENANT-01', { area: 'employees', sec: ['SEC-11'], title: 'a principal without a selected tenant cannot create tenant-owned records' }, async () => {
  const tok = await tokenFor('U_PA_NOTENANT');
  const email = 'secfix.bd05.notenant@secfix.test';
  const r = await api('POST', '/employees', { token: tok, body: NEW_EMP(email) });
  noForeignWrite((await q(`SELECT count(*)::int n FROM employees WHERE email = $1`, [email]))[0].n, r.status, 'employee created without a tenant', 'MUTATION_TENANT_REQUIRED');
  violation('MUTATION_TENANT_REQUIRED', codeOf(r) === 'TENANT.MUTATION_TENANT_REQUIRED', `expected TENANT.MUTATION_TENANT_REQUIRED, got HTTP ${r.status} ${codeOf(r)}`);
  const a = await api('POST', '/agencies', { token: tok, body: { name: 'SECFIX BD05 agency', country: 'Testland', contactPerson: 'x', email: 'secfix.bd05.agency@secfix.test', phone: '+000 0000 0007' } });
  noForeignWrite((await q(`SELECT count(*)::int n FROM agencies WHERE name = 'SECFIX BD05 agency'`))[0].n, a.status, 'agency created without a tenant', 'MUTATION_TENANT_REQUIRED');
});

secTest('BD05-MUTATION-BODY-TENANT-01', { area: 'employees', sec: ['SEC-11'], title: 'a body tenantId cannot redirect a create into another tenant' }, async () => {
  const email = 'secfix.bd05.bodytenant@secfix.test';
  const r = await api('POST', '/employees', { token: await tokenFor('U_A_HR'), body: { ...NEW_EMP(email), tenantId: ids.T_B } });
  const row = await one(`SELECT "tenantId" FROM employees WHERE email = $1`, [email]);
  violation('NO_FOREIGN_WRITE', !row || row.tenantId === ids.T_A, `employee written into tenant ${row?.tenantId === ids.T_B ? 'B' : row?.tenantId} (HTTP ${r.status})`);
});
