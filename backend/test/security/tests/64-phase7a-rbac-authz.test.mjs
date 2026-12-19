// Phase 7A-RBAC Package B — approved decisions of 2026-12-06.
//
//   REV-081 / B3  PlatformOnly composes with the route's other declarations by
//                 AND: platform level AND a listed role AND a declared
//                 permission. The level alone never opens a route that
//                 declares a role or a permission.
//   B4            transaction-time revalidation: the Roles UI mutations
//                 re-check, inside their transaction and after the
//                 role-permission lock, the caller's status, role, effective
//                 permissions and PlatformAdmin level; the shared
//                 revalidation locks the role row FOR SHARE before reading
//                 its grants, so a concurrent revocation is ordered.
//   B6            authorization truth table: permission-only, role-only,
//                 removal, System Admin / PlatformAdmin without the grant,
//                 tenantless principals, foreign-tenant ids, multi-membership,
//                 frontend (/auth/me) consistency.
//
// Synthetic roles named "P7AR …" and the 2036 months are used by no other
// file. Every grant, role or level change below is restored in `finally`.
import { after, before } from 'node:test';
import { randomUUID } from 'node:crypto';
import { secTest, assertOk, violation, need } from '../lib/harness.mjs';
import { api, ids, tokenFor, payloadOf, switchTenant, jwtPayload } from '../lib/http.mjs';
import { q, one, closeDb, txClient, holdAdvisoryLock } from '../lib/db.mjs';
import { codeOf, employee } from '../lib/phase2.mjs';

const ROLE_LOCK = 'tempworks:role-permissions'; // RolesService / permission-core advisory lock key

const R = {};
let seeded;
async function mkRole(name, perms) {
  const id = randomUUID();
  await q(`INSERT INTO roles (id, name, description, "isSystem", "updatedAt") VALUES ($1, $2, 'Phase 7A-RBAC synthetic test role', false, now())`, [id, name]);
  for (const p of perms) await q(`INSERT INTO role_permissions ("roleId", "permissionId") SELECT $1, id FROM permissions WHERE name = $2`, [id, p]);
  return id;
}
async function seed() {
  if (seeded) return seeded;
  seeded = (async () => {
    for (const [k, n] of [['admin', 'System Admin'], ['readOnly', 'Read Only'], ['finance', 'Finance'], ['empReader', 'SECFIX Employee Reader']]) {
      R[k] = (await one(`SELECT id FROM roles WHERE name = $1`, [n]))?.id;
      need(R[k], `fixture role ${n} missing`);
    }
    const tag = randomUUID().slice(0, 8);
    R.target = await mkRole(`P7AR Target ${tag}`, []);                       // the role the Roles-UI tests edit
    R.permHolder = await mkRole(`P7AR Perm Holder ${tag}`, ['roles:update', 'roles:read']); // holds the permission, is not a listed role
    R.empty = await mkRole(`P7AR Empty ${tag}`, []);                         // holds nothing
    return R;
  })();
  return seeded;
}
const grantPerm = (roleId, perm) => q(`INSERT INTO role_permissions ("roleId", "permissionId") SELECT $1, id FROM permissions WHERE name = $2 ON CONFLICT DO NOTHING`, [roleId, perm]);
const revokePerm = (roleId, perm) => q(`DELETE FROM role_permissions WHERE "roleId" = $1 AND "permissionId" = (SELECT id FROM permissions WHERE name = $2)`, [roleId, perm]);
const holds = async (roleId, perm) => (await one(`SELECT count(*)::int n FROM role_permissions rp JOIN permissions p ON p.id = rp."permissionId" WHERE rp."roleId" = $1 AND p.name = $2`, [roleId, perm])).n === 1;
async function withPerm(roleId, perm, present, fn) {
  const was = await holds(roleId, perm);
  if (present) await grantPerm(roleId, perm); else await revokePerm(roleId, perm);
  try { return await fn(); } finally { if (was) await grantPerm(roleId, perm); else await revokePerm(roleId, perm); }
}
async function withUserRole(label, roleId, fn) {
  const orig = (await one(`SELECT "roleId" FROM users WHERE id = $1`, [ids[label]])).roleId;
  await q(`UPDATE users SET "roleId" = $2 WHERE id = $1`, [ids[label], roleId]);
  try { return await fn(); } finally { await q(`UPDATE users SET "roleId" = $2 WHERE id = $1`, [ids[label], orig]); }
}
const patchTarget = (token, description) => api('PATCH', `/roles/${R.target}`, { token, body: { description } });
const targetDescription = async () => (await one(`SELECT description FROM roles WHERE id = $1`, [R.target])).description;
const roleAudits = async () => (await one(`SELECT count(*)::int n FROM audit_logs WHERE entity = 'Role' AND "entityId" = $1`, [R.target])).n;
const denied = (r) => r.status === 403;

before(async () => { await seed(); });
after(async () => {
  try {
    for (const id of [R.target, R.permHolder, R.empty].filter(Boolean)) {
      const users = (await one(`SELECT count(*)::int n FROM users WHERE "roleId" = $1`, [id])).n;
      if (users === 0) { await q(`DELETE FROM role_permissions WHERE "roleId" = $1`, [id]); await q(`DELETE FROM roles WHERE id = $1`, [id]); }
    }
  } finally { await closeDb(); }
});

// ── REV-081 / B3: PlatformOnly AND composition ───────────────────────────────
secTest('P7AR-REV081-TRUTH-TABLE-01', { area: 'rbac', sec: ['REV-081', 'BD-01', 'BD-07'], title: 'PATCH /roles/:id (PlatformOnly OPERATOR + System Admin + roles:update): only level AND role AND permission is allowed; level alone, level+role, level+permission and role+permission without the level are refused' }, async () => {
  await seed();
  const pa = await tokenFor('U_PA_OPERATOR');
  // (d) all three
  assertOk(await patchTarget(pa, 'p7ar-d'), 'platform level + System Admin + roles:update');
  violation('ALL_THREE_ALLOWED', (await targetDescription()) === 'p7ar-d', 'the allowed update was not applied');
  // (b) platform + role, permission revoked from the role
  await withPerm(R.admin, 'roles:update', false, async () => {
    const r = await patchTarget(pa, 'p7ar-b');
    violation('LEVEL_AND_ROLE_WITHOUT_PERMISSION_DENIED', denied(r), `platform + System Admin without roles:update → HTTP ${r.status} ${codeOf(r)}`);
  });
  // (c) platform + permission under a role that is not listed
  await withUserRole('U_PA_OPERATOR', R.permHolder, async () => {
    const r = await patchTarget(pa, 'p7ar-c');
    violation('LEVEL_AND_PERMISSION_WITHOUT_ROLE_DENIED', denied(r), `platform + roles:update under an unlisted role → HTTP ${r.status} ${codeOf(r)}`);
  });
  // (a) platform level alone
  await withUserRole('U_PA_OPERATOR', R.empty, async () => {
    const r = await patchTarget(pa, 'p7ar-a');
    violation('LEVEL_ALONE_DENIED', denied(r), `platform level alone → HTTP ${r.status} ${codeOf(r)}`);
  });
  // role + permission without the level (tenant System Admin)
  const t = await patchTarget(await tokenFor('U_A_SYSADMIN'), 'p7ar-e');
  violation('NO_LEVEL_DENIED', t.status === 403 && codeOf(t) === 'AUTH.PLATFORM_ADMIN_REQUIRED', `System Admin + roles:update without platform level → HTTP ${t.status} ${codeOf(t)}`);
  violation('REFUSALS_WROTE_NOTHING', (await targetDescription()) === 'p7ar-d', `a refused request changed the role (description ${await targetDescription()})`);
});

secTest('P7AR-REV081-ROLE-ONLY-01', { area: 'rbac', sec: ['REV-081'], title: 'a PlatformOnly route declaring only a role (GET /notifications/admin/role-defaults) refuses a platform admin whose role is not listed; the listed role is allowed' }, async () => {
  await seed();
  const pa = await tokenFor('U_PA_OPERATOR');
  assertOk(await api('GET', '/notifications/admin/role-defaults', { token: pa }), 'platform + System Admin');
  await withUserRole('U_PA_OPERATOR', R.permHolder, async () => {
    const r = await api('GET', '/notifications/admin/role-defaults', { token: pa });
    violation('UNLISTED_ROLE_DENIED', denied(r), `platform level with an unlisted role → HTTP ${r.status} ${codeOf(r)}`);
  });
});

secTest('P7AR-REV081-TENANTLESS-PLATFORM-01', { area: 'rbac', sec: ['REV-081', 'BD-45'], title: 'a PlatformAdmin without a selected tenant reaches a PlatformOnly route with role AND permission, and is refused once the permission is revoked (no tenant-association bypass, no level bypass)' }, async () => {
  await seed();
  const pa = await tokenFor('U_PA_NOTENANT');
  need(!jwtPayload(pa).tenantId, 'fixture error: U_PA_NOTENANT must have no selected tenant');
  assertOk(await patchTarget(pa, 'p7ar-nt'), 'tenantless platform admin with role + permission');
  await withPerm(R.admin, 'roles:update', false, async () => {
    const r = await patchTarget(pa, 'p7ar-nt2');
    violation('TENANTLESS_PLATFORM_WITHOUT_PERMISSION_DENIED', denied(r), `tenantless platform admin without roles:update → HTTP ${r.status} ${codeOf(r)}`);
  });
  violation('REFUSAL_WROTE_NOTHING', (await targetDescription()) === 'p7ar-nt', 'the refused request changed the role');
});

// ── B4: transaction-time revalidation (Roles UI) ─────────────────────────────
async function parkedPatch(label, description, change) {
  const tok = await tokenFor(label);
  const auditsBefore = await roleAudits();
  const lock = await holdAdvisoryLock(ROLE_LOCK);
  let pending;
  try {
    pending = patchTarget(tok, description);
    const hold = await txClient();
    try { need(await hold.waitForWaiter(), 'the Roles update never waited on the role-permission lock'); } finally { await hold.rollback(); }
    await change();
  } finally { await lock.release(); }
  const r = await pending;
  return { r, wrote: (await targetDescription()) === description, audits: (await roleAudits()) - auditsBefore };
}

secTest('P7AR-B4-PERMISSION-REVOKED-IN-TX-01', { area: 'rbac', sec: ['B4', 'REV-081', 'D-07'], title: 'roles:update revoked from the caller\'s role while a Roles UI update waits for the role-permission lock: the update is refused (AUTH.CAPABILITY_REVOKED), nothing is written, no audit row' }, async () => {
  await seed();
  const pos = await parkedPatch('U_PA_OPERATOR', 'p7ar-b4-pos', async () => {});
  violation('POSITIVE_CONTROL', pos.r.status === 200 && pos.wrote && pos.audits === 1, `parked update without a change → HTTP ${pos.r.status}, wrote ${pos.wrote}, audits ${pos.audits}`);
  const was = await holds(R.admin, 'roles:update');
  try {
    const x = await parkedPatch('U_PA_OPERATOR', 'p7ar-b4-revoked', () => revokePerm(R.admin, 'roles:update'));
    violation('REVOCATION_SEEN_IN_TX', x.r.status === 403 && codeOf(x.r) === 'AUTH.CAPABILITY_REVOKED', `after revocation: HTTP ${x.r.status} ${codeOf(x.r)}`);
    violation('NOTHING_WRITTEN', !x.wrote && x.audits === 0, `wrote ${x.wrote}, audits ${x.audits}`);
  } finally { if (was) await grantPerm(R.admin, 'roles:update'); }
});

secTest('P7AR-B4-PLATFORM-DOWNGRADE-IN-TX-01', { area: 'rbac', sec: ['B4', 'REV-071'], title: 'the caller\'s PlatformAdmin level downgraded to SUPPORT while a Roles UI update waits: refused (AUTH.PLATFORM_AUTHORITY_REVOKED), nothing written' }, async () => {
  await seed();
  const orig = (await one(`SELECT level::text AS level FROM platform_admins WHERE "userId" = $1`, [ids.U_PA_OPERATOR])).level;
  try {
    const x = await parkedPatch('U_PA_OPERATOR', 'p7ar-b4-downgrade', () => q(`UPDATE platform_admins SET level = 'SUPPORT' WHERE "userId" = $1`, [ids.U_PA_OPERATOR]));
    violation('DOWNGRADE_SEEN_IN_TX', x.r.status === 403 && codeOf(x.r) === 'AUTH.PLATFORM_AUTHORITY_REVOKED', `after downgrade: HTTP ${x.r.status} ${codeOf(x.r)}`);
    violation('NOTHING_WRITTEN', !x.wrote && x.audits === 0, `wrote ${x.wrote}, audits ${x.audits}`);
  } finally { await q(`UPDATE platform_admins SET level = $2::"PlatformAdminLevel" WHERE "userId" = $1`, [ids.U_PA_OPERATOR, orig]); }
});

secTest('P7AR-B4-ROLE-CHANGED-IN-TX-01', { area: 'rbac', sec: ['B4', 'REV-077'], title: 'the platform caller\'s role changed (System Admin → Read Only) while a Roles UI update waits: refused (AUTH.CAPABILITY_REVOKED), nothing written; a deactivated caller is refused too' }, async () => {
  await seed();
  const orig = (await one(`SELECT "roleId", status::text AS status FROM users WHERE id = $1`, [ids.U_PA_OPERATOR]));
  try {
    const x = await parkedPatch('U_PA_OPERATOR', 'p7ar-b4-role', () => q(`UPDATE users SET "roleId" = $2 WHERE id = $1`, [ids.U_PA_OPERATOR, R.readOnly]));
    violation('ROLE_CHANGE_SEEN_IN_TX', x.r.status === 403 && codeOf(x.r) === 'AUTH.CAPABILITY_REVOKED', `after role change: HTTP ${x.r.status} ${codeOf(x.r)}`);
    violation('NOTHING_WRITTEN', !x.wrote && x.audits === 0, `wrote ${x.wrote}, audits ${x.audits}`);
  } finally { await q(`UPDATE users SET "roleId" = $2 WHERE id = $1`, [ids.U_PA_OPERATOR, orig.roleId]); }
  try {
    const y = await parkedPatch('U_PA_OPERATOR', 'p7ar-b4-inactive', () => q(`UPDATE users SET status = 'INACTIVE' WHERE id = $1`, [ids.U_PA_OPERATOR]));
    violation('DEACTIVATION_SEEN_IN_TX', y.r.status === 403, `after deactivation: HTTP ${y.r.status} ${codeOf(y.r)}`);
    violation('NOTHING_WRITTEN', !y.wrote && y.audits === 0, `wrote ${y.wrote}, audits ${y.audits}`);
  } finally { await q(`UPDATE users SET status = $2::"UserStatus" WHERE id = $1`, [ids.U_PA_OPERATOR, orig.status]); }
});

secTest('P7AR-B4-ROLE-ROW-ORDERING-01', { area: 'rbac', sec: ['B4', 'REV-077'], title: 'a sensitive tenant operation (bulk finance confirm) and a concurrent revocation on the caller\'s role row are ordered: the revocation committed while the confirmation waits on the role row refuses it (AUTH.CAPABILITY_REVOKED) and nothing is written' }, async () => {
  await seed();
  const E = [await employee('P7AR_B4_E1', { tenant: 'A', agency: 'AG_A1', firstName: 'Rbacseven', lastName: 'Galloway' }),
    await employee('P7AR_B4_E2', { tenant: 'A', agency: 'AG_A1', firstName: 'Rbacseven', lastName: 'Hartwell' })];
  await withPerm(R.finance, 'finance:bulk-create', true, async () => {
    const t = await tokenFor('U_A_FINANCE');
    const b = { employeeIds: E, transactionType: 'Cash Advance', transactionDate: '2036-02-05', amount: '10.00', currency: 'EUR' };
    const p = payloadOf(await api('POST', '/finance/bulk/preview', { token: t, body: b }));
    need(p?.previewToken, 'no preview token');
    const hold = await txClient();
    let pending;
    try {
      await hold.query(`SELECT id FROM roles WHERE id = $1 FOR UPDATE`, [R.finance]); // as RolesService.update does
      pending = api('POST', '/finance/bulk', { token: t, body: { ...b, previewToken: p.previewToken, idempotencyKey: `p7ar-${randomUUID()}` } });
      need(await hold.waitForWaiter(), 'the confirmation never waited on the role row');
      await hold.query(`DELETE FROM role_permissions WHERE "roleId" = $1 AND "permissionId" = (SELECT id FROM permissions WHERE name = 'finance:bulk-create')`, [R.finance]);
      await hold.commit();
      const r = await pending;
      violation('REVOCATION_ORDERED_BEFORE_WRITE', r.status === 403 && codeOf(r) === 'AUTH.CAPABILITY_REVOKED', `confirmation after a revocation on the role row: HTTP ${r.status} ${codeOf(r)}`);
      const n = (await one(`SELECT count(*)::int n FROM financial_records WHERE "entityId" = ANY($1::text[]) AND "deletedAt" IS NULL`, [E])).n;
      violation('NOTHING_WRITTEN', n === 0, `${n} records written by a revoked permission`);
    } finally {
      await hold.rollback();
      if (pending) await pending.catch(() => {});
    }
  });
});

// ── B6: authorization truth table ───────────────────────────────────────────
secTest('P7AR-B6-PERMISSION-ONLY-01', { area: 'rbac', sec: ['B6', 'BD-07'], title: 'a permission-only route declaration (GET /document-procurements, documents:read) is decided by the permission whatever the role: granted → the guard admits (the document policy then applies its own listed-role rule), removed → the guard refuses at once' }, async () => {
  // The route declares documents:read only; the service then applies the
  // canonical document policy (DOCUMENT_ACTION_RULES: listed role AND
  // permission). A custom role therefore passes the guard and is refused by
  // the policy with DOCUMENT.ACTION_NOT_PERMITTED — never with the guard's
  // own refusal (403 without a code). That distinction is what this row of
  // the truth table checks.
  await seed();
  const t = await tokenFor('U_A_EMPREADER');
  const path = `/document-procurements?ownerType=EMPLOYEE&ownerId=${ids.E_A1}`;
  // RolesGuard refusals carry no service code; the error filter labels them GENERIC.FORBIDDEN.
  const guardRefused = (r) => r.status === 403 && (!codeOf(r) || codeOf(r) === 'GENERIC.FORBIDDEN');
  await withPerm(R.empReader, 'documents:read', true, async () => {
    const r = await api('GET', path, { token: t });
    need(r.status < 500, `unexpected HTTP ${r.status}`);
    violation('PERMISSION_ADMITS', !guardRefused(r) && (r.status < 300 || codeOf(r) === 'DOCUMENT.ACTION_NOT_PERMITTED'),
      `custom role holding documents:read → HTTP ${r.status} ${codeOf(r) ?? '(guard refusal)'}`);
  });
  await withPerm(R.empReader, 'documents:read', false, async () => {
    const r = await api('GET', path, { token: t });
    violation('REMOVAL_EFFECTIVE', guardRefused(r), `after removal → HTTP ${r.status} ${codeOf(r) ?? '(guard refusal)'}`);
  });
  // Positive control end to end: a listed role holding the permission.
  assertOk(await api('GET', path, { token: await tokenFor('U_A_HR') }), 'HR Manager (listed role, documents:read)');
});

secTest('P7AR-B6-ROLE-ONLY-01', { area: 'rbac', sec: ['B6', 'BD-07'], title: 'a role-only route (GET /admin/tenant-audit/stats: System Admin, Compliance Officer) allows a listed role and refuses an unlisted one, whatever permissions it holds' }, async () => {
  assertOk(await api('GET', '/admin/tenant-audit/stats', { token: await tokenFor('U_A_COMPLIANCE') }), 'Compliance Officer (listed)');
  const r = await api('GET', '/admin/tenant-audit/stats', { token: await tokenFor('U_A_HR') });
  violation('UNLISTED_ROLE_DENIED', denied(r), `HR Manager (unlisted) → HTTP ${r.status} ${codeOf(r)}`);
});

secTest('P7AR-B6-PLATFORM-WITHOUT-GRANT-01', { area: 'rbac', sec: ['B6', 'BD-07', 'BD-01'], title: 'a PlatformAdmin is refused a role+permission route (GET /logs) once its role lacks logs:read — platform authority widens tenant reach, never permissions' }, async () => {
  await seed();
  const pa = await tokenFor('U_PA_OPERATOR');
  assertOk(await api('GET', '/logs?limit=1', { token: pa }), 'positive control');
  await withPerm(R.admin, 'logs:read', false, async () => {
    const r = await api('GET', '/logs?limit=1', { token: pa });
    violation('PLATFORM_NO_PERMISSION_BYPASS', denied(r), `PlatformAdmin without logs:read → HTTP ${r.status} ${codeOf(r)}`);
  });
});

secTest('P7AR-B6-FOREIGN-TENANT-ID-01', { area: 'rbac', sec: ['B6', 'BD-05'], title: 'holding the role and the permission does not reach a record of another tenant by id (employee of tenant B for a tenant-A HR Manager)' }, async () => {
  const r = await api('GET', `/employees/${ids.E_B1}`, { token: await tokenFor('U_A_HR') });
  violation('FOREIGN_ID_NOT_REACHED', r.status === 403 || r.status === 404, `GET /employees/<tenant B> → HTTP ${r.status}`);
  assertOk(await api('GET', `/employees/${ids.E_A1}`, { token: await tokenFor('U_A_HR') }), 'own-tenant control');
});

secTest('P7AR-B6-MULTI-MEMBERSHIP-01', { area: 'rbac', sec: ['B6', 'BD-05'], title: 'multi-membership: in tenant B the membership role (Read Only) decides — HR permissions of the home role do not travel; /auth/me lists exactly the tenant-B role\'s permissions' }, async () => {
  const a = await tokenFor('U_DIFFROLE');
  const sw = await switchTenant(a, ids.T_B);
  const tb = sw.accessToken;
  need(tb, `switch to tenant B failed: HTTP ${sw.status}`);
  const me = payloadOf(await api('GET', '/auth/me', { token: tb }));
  const ro = (await q(`SELECT p.name FROM role_permissions rp JOIN permissions p ON p.id = rp."permissionId" WHERE rp."roleId" = $1`, [R.readOnly])).map((x) => x.name).sort();
  violation('ME_IS_TENANT_ROLE', me?.role === 'Read Only' && JSON.stringify([...(me?.permissions ?? [])].sort()) === JSON.stringify(ro), `role ${me?.role}, ${me?.permissions?.length} permissions vs Read Only ${ro.length}`);
  const r = await api('POST', '/employees', { token: tb, body: { firstName: 'Nope', lastName: 'Nope' } });
  violation('HOME_ROLE_DOES_NOT_TRAVEL', denied(r), `POST /employees in tenant B as Read Only → HTTP ${r.status}`);
});

secTest('P7AR-B6-FRONTEND-CONSISTENCY-01', { area: 'rbac', sec: ['B6', 'BD-07'], title: '/auth/me permissions (what the UI uses) follow the same live resolution as the guard: a revoked permission disappears from /auth/me and the route refuses at the same time; restoring brings both back' }, async () => {
  await seed();
  const t = await tokenFor('U_A_SYSADMIN');
  const perms = async () => payloadOf(await api('GET', '/auth/me', { token: t }))?.permissions ?? [];
  violation('CONTROL', (await perms()).includes('logs:read') && (await api('GET', '/logs?limit=1', { token: t })).status === 200, 'positive control');
  await withPerm(R.admin, 'logs:read', false, async () => {
    const p = await perms();
    const r = await api('GET', '/logs?limit=1', { token: t });
    violation('UI_AND_GUARD_AGREE', !p.includes('logs:read') && denied(r), `/auth/me has logs:read=${p.includes('logs:read')}, GET /logs → ${r.status}`);
  });
});
