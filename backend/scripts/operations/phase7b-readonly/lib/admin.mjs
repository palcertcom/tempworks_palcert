// Phase 7B operator toolkit — administrator availability per active tenant
// (item 29; README §6). Two SEPARATE results, never merged:
//
// 1. CURRENT deployed semantics — the baseline revision's
//    TenantMembersController.assertCanManage (original main 63527e88):
//      * a PlatformAdmin of level SUPER may manage every tenant (counted
//        separately: platform authority is not company administration);
//      * otherwise the session role (the user's GLOBAL role name, no
//        deleted-role check) must be exactly 'System Admin', and the user
//        must hold an ACTIVE membership in the tenant, or (fallback) have the
//        tenant as the home tenant of its agency. No tenant-status check.
//    The user must be ACTIVE and not deleted (the login / token rules).
//    This reproduces code the operator has not yet confirmed is deployed:
//    basis OBSERVED_DATA_BASELINE_RULE, and the item stays BLOCKED until the
//    deployed revision (item 1) is confirmed as the baseline revision.
//
// 2. PROJECTED release semantics — D-01 (`83` §2.5, src/auth/tenant-authority.ts
//    authorizedTenantRoles + resolveTenantRole + resolveEffectivePermissions,
//    re-implemented here in plain JavaScript over SELECTed rows; the
//    application module is NOT loaded):
//      * user ACTIVE, not deleted;
//      * its role in the tenant: an ACTIVE membership in an ACTIVE tenant →
//        exactly one membership role (not deleted) → that role; more than one
//        → none; none → the global role only when the tenant is the home
//        tenant, else none; a tenant with a membership row of any status is
//        never reached through the home fallback; the home tenant without a
//        membership row → the global role when the tenant is ACTIVE;
//      * role name 'System Admin' AND `tenants:manage-members` effective
//        there: the role's grants (role not deleted), then — only for the
//        home role — the home agency's override (allow adds, deny removes).
//      * membership_permission_overrides are NOT read (REV-080 inactive).
//    Scenarios: AT_CUTOVER (the grants observed now) and AFTER_CS_T1 (the
//    template change set "GRANT System Admin tenants:manage-members" assumed
//    applied). Both are PROJECTIONS; a projection is never a verification.
const CAP = 'tenants:manage-members';
const ADMIN_ROLE = 'System Admin';

export async function adminAvailability(ctx, requires) {
  const missing = ctx.schema.missing(requires);
  if (missing.length) return { status: 'ABSENT_OBJECT', out: { missing } };
  const q = {
    tenants: () => ctx.rows('tenants', requires, `SELECT id, status::text AS status FROM tenants`),
    users: () => ctx.rows('users', requires, `SELECT u.id, u.status::text AS status, u."roleId", u."agencyId", g."tenantId" AS "homeTenantId" FROM users u LEFT JOIN agencies g ON g.id = u."agencyId" WHERE u."deletedAt" IS NULL`),
    roles: () => ctx.rows('roles', requires, `SELECT id, name, "deletedAt" IS NOT NULL AS deleted FROM roles`),
    memberships: () => ctx.rows('memberships', requires, `SELECT id, "userId", "tenantId", status::text AS status FROM tenant_memberships ORDER BY "tenantId"`),
    membershipRoles: () => ctx.rows('membership_roles', requires, `SELECT "membershipId", "roleId" FROM membership_roles`),
    capRoles: () => ctx.rows('capability_roles', requires, `SELECT rp."roleId" FROM role_permissions rp JOIN permissions p ON p.id = rp."permissionId" WHERE p.name = $1`, [CAP]),
  };
  const r = {};
  for (const [k, run] of Object.entries(q)) r[k] = await run(); // strictly sequential: one connection, one transaction at a time
  const overrides = ctx.has('agency_permission_overrides.permission')
    ? await ctx.rows('agency_overrides', ['agency_permission_overrides.agencyId', 'agency_permission_overrides.allow'], `SELECT "agencyId", allow FROM agency_permission_overrides WHERE permission = $1`, [CAP])
    : { status: 'ABSENT_OBJECT', missing: ['agency_permission_overrides'] };
  const supers = ctx.has('platform_admins.level')
    ? await ctx.rows('platform_super', ['platform_admins.level'], `SELECT count(*)::int AS n FROM platform_admins p JOIN users u ON u.id = p."userId" WHERE p.level::text = 'SUPER' AND u."deletedAt" IS NULL AND u.status::text = 'ACTIVE'`)
    : { status: 'ABSENT_OBJECT', missing: ['platform_admins.level'] };
  const failed = Object.entries(r).filter(([, v]) => v.status !== 'OK');
  if (failed.length) return { status: failed[0][1].status, out: { failedParts: failed.map(([k, v]) => ({ part: k, status: v.status, ...(v.sqlstate ? { sqlstate: v.sqlstate } : {}) })) } };
  const overrideRows = overrides.status === 'OK' ? overrides.rows : [];

  const res = computeAdministrators({
    tenants: r.tenants.rows, users: r.users.rows, roles: r.roles.rows, memberships: r.memberships.rows,
    membershipRoles: r.membershipRoles.rows, capabilityRoleIds: r.capRoles.rows.map((x) => x.roleId), agencyOverrides: overrideRows,
  });
  const pseudo = (list) => list.map((t) => ({ tenant: ctx.p('tenant', t.tenantId), current: t.current, atCutover: t.atCutover, afterCsT1: t.afterCsT1 }));
  return {
    status: overrides.status === 'OK' || overrides.status === 'ABSENT_OBJECT' ? 'OK' : overrides.status,
    out: {
      activeTenants: res.perTenant.length,
      systemAdminRoleHoldsCapability: res.systemAdminRoleHoldsCapability,
      systemAdminRoles: res.systemAdminRoles,
      agencyOverridesOfCapability: overrides.status === 'OK' ? { allow: overrideRows.filter((x) => x.allow).length, deny: overrideRows.filter((x) => !x.allow).length } : { status: overrides.status },
      activeSuperPlatformAdmins: supers.status === 'OK' ? supers.rows[0].n : { status: supers.status },
      semantics: {
        current: { basis: 'OBSERVED_DATA_BASELINE_RULE', rule: 'baseline 63527e88 TenantMembersController.assertCanManage (global role name System Admin + ACTIVE membership or home tenant); SUPER platform admins counted separately', tenantsWithZero: res.zero.current, tenantsWithOne: res.one.current },
        atCutover: { basis: 'PROJECTION', rule: 'release D-01 (System Admin in the tenant AND tenants:manage-members effective there) with the grants observed now', tenantsWithZero: res.zero.atCutover, tenantsWithOne: res.one.atCutover },
        afterCsT1: { basis: 'PROJECTION_WITH_ASSUMPTION', assumption: 'template change set CS-T1 (GRANT System Admin tenants:manage-members) applied, nothing else changed', tenantsWithZero: res.zero.afterCsT1, tenantsWithOne: res.one.afterCsT1 },
      },
      membershipPermissionOverrides: 'NOT_READ (REV-080 inactive)',
      perTenant: pseudo(res.perTenant).slice(0, 500),
    },
    raw: { perTenant: res.perTenant },
  };
}

/** Pure computation (exported for the unit tests). Input rows as SELECTed above. */
export function computeAdministrators({ tenants, users, roles, memberships, membershipRoles, capabilityRoleIds, agencyOverrides = [] }) {
  const roleById = new Map(roles.map((r) => [r.id, r]));
  const tenantStatus = new Map(tenants.map((t) => [t.id, t.status]));
  const mrBy = new Map();
  for (const x of membershipRoles) mrBy.set(x.membershipId, [...(mrBy.get(x.membershipId) ?? []), x.roleId]);
  const msBy = new Map();
  for (const m of memberships) msBy.set(m.userId, [...(msBy.get(m.userId) ?? []), m]);
  const overrideBy = new Map(agencyOverrides.map((o) => [o.agencyId, o.allow]));
  const capNow = new Set(capabilityRoleIds);
  const adminRoleIds = roles.filter((r) => r.name === ADMIN_ROLE && !r.deleted).map((r) => r.id);
  const capAfter = new Set([...capNow, ...adminRoleIds]);

  const active = tenants.filter((t) => t.status === 'ACTIVE').map((t) => t.id).sort();
  const count = Object.fromEntries(active.map((t) => [t, { current: new Set(), atCutover: new Set(), afterCsT1: new Set() }]));

  for (const u of users) {
    if (u.status !== 'ACTIVE') continue;
    const global = u.roleId ? roleById.get(u.roleId) ?? null : null;
    const home = u.homeTenantId ?? null;
    const ms = (msBy.get(u.id) ?? []).slice().sort((a, b) => (a.tenantId < b.tenantId ? -1 : a.tenantId > b.tenantId ? 1 : 0));

    // (1) current (baseline) semantics.
    if (global && global.name === ADMIN_ROLE) {
      for (const t of active) {
        const m = ms.find((x) => x.tenantId === t);
        if ((m && m.status === 'ACTIVE') || home === t) count[t].current.add(u.id);
      }
    }

    // (2) projected release semantics: authorizedTenantRoles.
    const authorized = [];
    const seen = new Set();
    for (const m of ms) {
      seen.add(m.tenantId);
      if (m.status !== 'ACTIVE' || tenantStatus.get(m.tenantId) !== 'ACTIVE') continue;
      const mr = mrBy.get(m.id) ?? [];
      if (mr.length > 1) continue;
      if (mr.length === 1) { const role = roleById.get(mr[0]); if (role && !role.deleted) authorized.push({ tenantId: m.tenantId, role, source: 'membership' }); continue; }
      if (!global) continue;
      if (home && m.tenantId === home) authorized.push({ tenantId: m.tenantId, role: global, source: 'home' });
      // platform fallback: platformLevel is null in authorizedTenantRoles → none.
    }
    if (home && !seen.has(home) && global && tenantStatus.get(home) === 'ACTIVE') authorized.push({ tenantId: home, role: global, source: 'home' });

    for (const a of authorized) {
      if (!count[a.tenantId] || a.role.name !== ADMIN_ROLE) continue;
      for (const [k, capSet] of [['atCutover', capNow], ['afterCsT1', capAfter]]) {
        let held = !a.role.deleted && capSet.has(a.role.id);
        if (a.source === 'home' && u.agencyId && overrideBy.has(u.agencyId)) held = overrideBy.get(u.agencyId) === true;
        if (held) count[a.tenantId][k].add(u.id);
      }
    }
  }
  const perTenant = active.map((t) => ({ tenantId: t, current: count[t].current.size, atCutover: count[t].atCutover.size, afterCsT1: count[t].afterCsT1.size }));
  const tally = (k, n) => perTenant.filter((x) => x[k] === n).length;
  return {
    perTenant,
    systemAdminRoles: roles.filter((r) => r.name === ADMIN_ROLE).length,
    systemAdminRoleHoldsCapability: adminRoleIds.some((id) => capNow.has(id)),
    zero: { current: tally('current', 0), atCutover: tally('atCutover', 0), afterCsT1: tally('afterCsT1', 0) },
    one: { current: tally('current', 1), atCutover: tally('atCutover', 1), afterCsT1: tally('afterCsT1', 1) },
  };
}
