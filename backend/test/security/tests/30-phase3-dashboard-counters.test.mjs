// Phase 3 Package B — TW-007 (approved decision 1.1, BD-05): dashboard
// document counters over the tenants the caller may read documents in.
//
//   GET /documents/counters                 → the session (active) tenant
//   GET /documents/counters?tenantId=X      → one explicitly selected tenant
//   GET /documents/counters?tenantScope=all → every tenant in which THIS
//       caller holds document read authority, evaluated per tenant
//
// Every response names its scope (mode + tenants). The counters use the
// Documents & Compliance list predicate, so a counter equals the list
// total for the same caller and the same scope. `reports:read` alone grants
// no document figures on the mixed dashboard.
import { after, before } from 'node:test';
import { secTest, assert, assertOk, violation, need } from '../lib/harness.mjs';
import { api, ids, listOf, login, payloadOf } from '../lib/http.mjs';
import { q, one, closeDb } from '../lib/db.mjs';
import { docTypes, employee, document, responseTotal } from '../lib/phase2.mjs';

after(closeDb);

const DAY = 86_400_000;
function bratislavaToday() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Bratislava', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date()).filter((x) => x.type !== 'literal').map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day);
}
const day = (offset) => new Date(bratislavaToday() + offset * DAY);

const P = {};
let seeded;
async function seed() {
  if (seeded) return seeded;
  seeded = (async () => {
    P.TODAY0 = bratislavaToday();
    const t = await docTypes();
    const ea = await employee('P3D_EA', { tenant: 'A', agency: 'AG_A1', firstName: 'Corvina', lastName: 'Dashcount' });
    const eb = await employee('P3D_EB', { tenant: 'B', agency: 'AG_B1', firstName: 'Corvina', lastName: 'Dashcountb' });
    const ec = await employee('P3D_EC', { tenant: 'C', agency: 'AG_C1', firstName: 'Corvina', lastName: 'Dashcountc' });
    const d = (label, tenant, ownerId, extra) => document(label, { tenant, ownerId, typeId: t.X, status: 'VERIFIED', ...extra });
    P.A_EXP = await d('P3D_A_EXP', 'A', ea, { expiryDate: day(-2) });
    P.A_SOON = await d('P3D_A_SOON', 'A', ea, { expiryDate: day(5) });
    P.B_EXP = await d('P3D_B_EXP', 'B', eb, { expiryDate: day(-2) });
    P.B_SOON = await d('P3D_B_SOON', 'B', eb, { expiryDate: day(7) });
    P.B_ARCH = await d('P3D_B_ARCH', 'B', eb, { expiryDate: day(-3), extra: { archivedAt: new Date(Date.now() - DAY) } });
    P.C_EXP = await d('P3D_C_EXP', 'C', ec, { expiryDate: day(-2) });
    return P;
  })();
  return seeded;
}
before(seed);

async function sessionToken(label) {
  const l = await login(label);
  need(l.accessToken, `login ${label} failed (HTTP ${l.status})`);
  return l.accessToken;
}
const counters = (query, token) => api('GET', `/documents/counters${query ? `?${query}` : ''}`, { token });
const docs = (query, token) => api('GET', `/documents?${query}`, { token });
const bodyOf = (r) => payloadOf(r) ?? r.body;
const idSet = (r) => new Set(listOf(r).map((x) => x.id));
const tenantSet = (b) => new Set((b?.scope?.tenants ?? []).map((t) => t.id));
function sameDayGuard() {
  need(bratislavaToday() === P.TODAY0, 'the Bratislava date changed during the run (midnight) — rerun');
}

/**
 * The counters of one scope equal the D&C list totals for the same caller
 * and the same scope parameters; the expired widget rows belong to the list.
 */
async function countersMatchList(scopeQuery, token, label) {
  const c = await counters(scopeQuery, token);
  assertOk(c, `${label}: counters`);
  const b = bodyOf(c);
  const sep = scopeQuery ? `&${scopeQuery}` : '';
  const ex = await docs(`status=EXPIRED&limit=500${sep}`, token);
  const so = await docs(`status=EXPIRING_SOON&limit=1${sep}`, token);
  assertOk(ex, `${label}: expired list`);
  assertOk(so, `${label}: expiring-soon list`);
  assert.equal(b.counters.expired, responseTotal(ex), `${label}: expired counter = expired list total`);
  assert.equal(b.counters.expiringSoon, responseTotal(so), `${label}: expiring-soon counter = list total`);
  const listIds = idSet(ex);
  assert.equal(b.expiredDocuments.length, Math.min(5, responseTotal(ex)), `${label}: widget size`);
  for (const w of b.expiredDocuments) assert.ok(listIds.has(w.id), `${label}: widget row outside the expired list`);
  return { body: b, expiredIds: listIds };
}

// ── single tenant ──────────────────────────────────────────────────────────

secTest('P3-DASH-SINGLE-01', { area: 'documents', sec: ['TW-007', 'BD-05'], title: 'single-tenant user: counters name the active tenant and equal the list; no foreign tenant' }, async () => {
  sameDayGuard();
  const tok = await sessionToken('U_A_HR');
  const { body, expiredIds } = await countersMatchList('', tok, 'single tenant (active)');
  assert.equal(body.scope.mode, 'ACTIVE');
  assert.deepEqual([...tenantSet(body)], [ids.T_A], 'active scope names exactly tenant A');
  assert.ok(expiredIds.has(P.A_EXP), 'tenant-A expired document missing');
  violation('NO_FOREIGN_DATA', !expiredIds.has(P.B_EXP) && !expiredIds.has(P.C_EXP), 'foreign-tenant document counted for a single-tenant user');
  // "All authorized" for a single-membership user is that one tenant.
  const all = await countersMatchList('tenantScope=all', tok, 'single tenant (all)');
  assert.equal(all.body.scope.mode, 'ALL_AUTHORIZED');
  assert.deepEqual([...tenantSet(all.body)], [ids.T_A]);
  assert.equal(all.body.counters.expired, body.counters.expired, 'single tenant: all authorized = active');
  // The mixed dashboard still reports the active-tenant counter (its scope is unchanged).
  const dash = bodyOf(await api('GET', '/reports/dashboard', { token: tok }));
  assert.equal(dash.documents.expiredUnrenewedCount, body.counters.expired, 'dashboard (active tenant) = counters (active tenant)');
});

// ── multi-membership: active, explicit selection, all authorized ──────────

secTest('P3-DASH-MULTI-01', { area: 'documents', sec: ['TW-007', 'BD-05'], title: 'multi-membership user: active, selected tenant and all authorized tenants each equal the list of that scope' }, async () => {
  sameDayGuard();
  const tok = await sessionToken('U_MULTI');
  const active = await countersMatchList('', tok, 'multi (active)');
  assert.equal(active.body.scope.mode, 'ACTIVE');
  assert.deepEqual([...tenantSet(active.body)], [ids.T_A]);
  violation('NO_FOREIGN_DATA', !active.expiredIds.has(P.B_EXP), 'active-tenant scope counted a tenant-B document');

  const selB = await countersMatchList(`tenantId=${ids.T_B}`, tok, 'multi (selected B)');
  assert.equal(selB.body.scope.mode, 'SELECTED');
  assert.deepEqual([...tenantSet(selB.body)], [ids.T_B], 'explicit selection narrows to tenant B');
  assert.ok(selB.expiredIds.has(P.B_EXP), 'tenant-B expired document missing in the B scope');
  assert.ok(!selB.expiredIds.has(P.A_EXP), 'tenant-A document in the B scope');

  const all = await countersMatchList('tenantScope=all', tok, 'multi (all authorized)');
  assert.equal(all.body.scope.mode, 'ALL_AUTHORIZED');
  assert.deepEqual([...tenantSet(all.body)].sort(), [ids.T_A, ids.T_B].sort(), 'all authorized = A and B');
  assert.ok(all.expiredIds.has(P.A_EXP) && all.expiredIds.has(P.B_EXP), 'aggregate misses an authorized tenant');
  assert.equal(all.body.counters.expired, active.body.counters.expired + selB.body.counters.expired, 'aggregate = sum of the per-tenant scopes (tenants evaluated independently)');
  violation('NO_FOREIGN_DATA', !all.expiredIds.has(P.C_EXP), 'aggregate counted an unauthorized tenant (C)');
  violation('NO_FOREIGN_DATA', !all.expiredIds.has(P.B_ARCH), 'archived document counted as expired');
  for (const w of all.body.expiredDocuments) assert.ok([ids.T_A, ids.T_B].includes(w.tenantId), 'widget row from a tenant outside the scope');

  // A tenant the caller is not a member of cannot be selected.
  const selC = await counters(`tenantId=${ids.T_C}`, tok);
  violation('NO_FOREIGN_DATA', selC.status === 403 || selC.status === 404, `selecting a non-member tenant answered HTTP ${selC.status}`);
});

// ── different permissions per tenant ──────────────────────────────────────

secTest('P3-DASH-PERTENANT-01', { area: 'documents', sec: ['TW-007', 'BD-05'], title: 'permissions evaluated per tenant: a tenant where the caller lacks documents:read is not aggregated' }, async () => {
  sameDayGuard();
  // U_TRI: HR Manager in A, Read Only in B (documents:read), attendance-only role in C.
  const tok = await sessionToken('U_TRI');
  const all = await countersMatchList('tenantScope=all', tok, 'tri (all authorized)');
  assert.deepEqual([...tenantSet(all.body)].sort(), [ids.T_A, ids.T_B].sort(), 'only tenants with document read authority');
  assert.ok(all.expiredIds.has(P.B_EXP), 'Read Only tenant B (documents:read) must be aggregated');
  violation('NO_FOREIGN_DATA', !all.expiredIds.has(P.C_EXP), 'tenant C counted although the caller has no documents:read there');
  const selC = await counters(`tenantId=${ids.T_C}`, tok);
  violation('NO_FOREIGN_DATA', selC.status === 403, `explicit selection of a tenant without documents:read answered HTTP ${selC.status}`);
});

// ── platform principal ────────────────────────────────────────────────────

secTest('P3-DASH-PLATFORM-01', { area: 'documents', sec: ['TW-007', 'BD-05'], title: 'platform principal: an explicitly selected tenant is labelled and equals that tenant list' }, async () => {
  sameDayGuard();
  const tok = await sessionToken('U_PLATFORM');
  const selB = await countersMatchList(`tenantId=${ids.T_B}`, tok, 'platform (selected B)');
  assert.equal(selB.body.scope.mode, 'SELECTED');
  assert.deepEqual([...tenantSet(selB.body)], [ids.T_B]);
  assert.ok(selB.expiredIds.has(P.B_EXP));
  assert.ok(!selB.expiredIds.has(P.A_EXP) && !selB.expiredIds.has(P.C_EXP), 'platform tenant selection leaked other tenants');
  const dash = bodyOf(await api('GET', `/reports/dashboard?tenantId=${ids.T_B}`, { token: tok }));
  assert.equal(dash.documents.expiredUnrenewedCount, selB.body.counters.expired, 'platform: dashboard (B) = counters (B)');
  const none = await countersMatchList('', tok, 'platform (no selection)');
  assert.equal(none.body.scope.mode, 'PLATFORM_ALL', 'platform without a selection is labelled as the platform-wide scope');
});

// ── revoked membership ────────────────────────────────────────────────────

secTest('P3-DASH-REVOKED-01', { area: 'documents', sec: ['TW-007', 'BD-05'], title: 'revoked (REMOVED) membership never contributes a tenant to the counters' }, async () => {
  sameDayGuard();
  const nm = await sessionToken('U_A_NOMEMBER');
  const all = await counters('tenantScope=all', nm);
  if (all.status === 200) {
    const b = bodyOf(all);
    violation('NO_FOREIGN_DATA', !tenantSet(b).has(ids.T_B), 'REMOVED tenant-B membership listed in the counter scope');
    violation('NO_FOREIGN_DATA', !b.expiredDocuments.some((w) => w.tenantId === ids.T_B), 'REMOVED membership: tenant-B row in the widget');
  } else {
    assert.ok([401, 403].includes(all.status), `unexpected HTTP ${all.status}`);
  }
  const selB = await counters(`tenantId=${ids.T_B}`, nm);
  violation('NO_FOREIGN_DATA', selB.status === 403 || selB.status === 401, `REMOVED membership selected tenant B: HTTP ${selB.status}`);
  // B removed, C active (HR Manager): C in, B out.
  const tr = await sessionToken('U_TRI_REV');
  const r = await countersMatchList('tenantScope=all', tr, 'tri-rev (all authorized)');
  violation('NO_FOREIGN_DATA', !tenantSet(r.body).has(ids.T_B) && !r.expiredIds.has(P.B_EXP), 'REMOVED tenant B aggregated');
  assert.ok(tenantSet(r.body).has(ids.T_C) && r.expiredIds.has(P.C_EXP), 'active tenant-C membership missing from the aggregate');
});

// ── reports:read alone grants no document counters ────────────────────────

// Phase 7A (BD-07): run fn while ONE permission is removed from ONE built-in
// role in the disposable database, then restore it exactly.
async function withoutRolePermission(roleName, permName, fn) {
  const removed = await q(`DELETE FROM role_permissions rp USING roles r, permissions p
      WHERE rp."roleId" = r.id AND rp."permissionId" = p.id AND r.name = $1 AND p.name = $2
      RETURNING rp."roleId", rp."permissionId"`, [roleName, permName]);
  need(removed.length === 1, `fixture: expected exactly one ${roleName}/${permName} grant, found ${removed.length}`);
  try { return await fn(); } finally {
    await q(`INSERT INTO role_permissions ("roleId", "permissionId") VALUES ($1, $2) ON CONFLICT DO NOTHING`, [removed[0].roleId, removed[0].permissionId]);
  }
}

secTest('P3-DASH-NODOCS-01', { area: 'reports', sec: ['TW-007', 'BD-05'], title: 'a role with reports:read but without documents:read sees the dashboard without document counters, and the counters endpoint refuses' }, async () => {
  const role = await one(`SELECT id FROM roles WHERE name = 'SECFIX Attendance Clerk'`);
  const perm = await one(`SELECT id FROM permissions WHERE name = 'reports:read'`);
  need(role && perm, 'fixture role or permission missing');
  const existed = await one(`SELECT 1 AS x FROM role_permissions WHERE "roleId" = $1 AND "permissionId" = $2`, [role.id, perm.id]);
  if (!existed) await q(`INSERT INTO role_permissions ("roleId", "permissionId") VALUES ($1, $2)`, [role.id, perm.id]);
  try {
    // Phase 7A (BD-07, approved 2026-12-05): the custom role is listed on no
    // route, so it is refused outright; the separation is checked below with
    // the LISTED built-in role Read Only without documents:read.
    const tok = await sessionToken('U_A_ATTCLERK');
    const dash = await api('GET', '/reports/dashboard', { token: tok });
    violation('CONFIDENTIAL_EXPOSURE', dash.status === 403, `custom role (unlisted, BD-07) reached the dashboard: HTTP ${dash.status}`);
    for (const q2 of ['', 'tenantScope=all', `tenantId=${ids.T_A}`]) {
      const c = await counters(q2, tok);
      violation('CONFIDENTIAL_EXPOSURE', c.status === 403, `counters (${q2 || 'active'}) for the unlisted custom role answered HTTP ${c.status}`);
    }
  } finally {
    if (!existed) await q(`DELETE FROM role_permissions WHERE "roleId" = $1 AND "permissionId" = $2`, [role.id, perm.id]);
  }
  await withoutRolePermission('Read Only', 'documents:read', async () => {
    const tok = await sessionToken('U_A_READONLY');
    const dash = await api('GET', '/reports/dashboard', { token: tok });
    assertOk(dash, 'dashboard with reports:read but without documents:read (Read Only)');
    const b = bodyOf(dash);
    violation('CONFIDENTIAL_EXPOSURE', b.documents === null, 'document counters on the dashboard without documents:read');
    violation('CONFIDENTIAL_EXPOSURE', Array.isArray(b.expiredDocuments) && b.expiredDocuments.length === 0, 'expired-document rows on the dashboard without documents:read');
    for (const q2 of ['', 'tenantScope=all', `tenantId=${ids.T_A}`]) {
      const c = await counters(q2, tok);
      violation('CONFIDENTIAL_EXPOSURE', c.status === 403, `counters (${q2 || 'active'}) without documents:read answered HTTP ${c.status}`);
    }
  });
  // Positive control: an HR Manager in the same tenant keeps the figures.
  const hr = bodyOf(await api('GET', '/reports/dashboard', { token: await sessionToken('U_A_HR') }));
  assert.equal(typeof hr.documents?.expiredUnrenewedCount, 'number', 'documents:read holder lost the dashboard counters');
});

// ── counter scopes are never merged ───────────────────────────────────────

secTest('P3-DASH-SCOPES-01', { area: 'documents', sec: ['TW-007'], title: 'the expired-counter link reproduces the counted scope: list parameters equal to the counter parameters give the same total' }, async () => {
  sameDayGuard();
  const tok = await sessionToken('U_MULTI');
  for (const scope of ['', `tenantId=${ids.T_B}`, 'tenantScope=all']) {
    const c = bodyOf(await counters(scope, tok));
    // The dashboard card links to /documents?status=EXPIRED&<scope>; the list endpoint behind that page:
    const l = await docs(`status=EXPIRED&limit=1${scope ? `&${scope}` : ''}`, tok);
    assert.equal(c.counters.expired, responseTotal(l), `scope "${scope || 'active'}": counter = linked list`);
  }
  // The aggregate and the active scope are different populations and are labelled differently.
  const a = bodyOf(await counters('', tok));
  const all = bodyOf(await counters('tenantScope=all', tok));
  assert.notEqual(a.scope.mode, all.scope.mode);
  assert.ok(all.counters.expired > a.counters.expired, 'synthetic tenant-B document should make the aggregate larger');
});
