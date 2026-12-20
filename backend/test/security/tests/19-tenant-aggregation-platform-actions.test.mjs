// Phase 1.3 Package A — REV-038 (BD-05 authorized tenant aggregation) and
// REV-039 (operation-specific platform authority).
//
// REV-038: "All Tenants" for a non-platform principal = the tenants it is
// authorized for (server-derived) in which it holds the view's capability,
// evaluated per tenant with the role held THERE. A selection narrows, never
// widens; a revoked membership contributes nothing; mutations keep one
// explicit tenant. Fixture: U_TRI (HR Manager home A, Read Only in B, an
// attendance-only role in C), U_TRI_REV (HR Manager in A and C, REMOVED in B).
//
// REV-039: the platform level comes from the operation, not the HTTP method:
// a read implemented with POST needs SUPPORT, an operational change
// implemented with GET needs OPERATOR, a deletion needs SUPER.
import { after } from 'node:test';
import { secTest, assert, assertOk, assertDenied, need, violation, setupOk } from '../lib/harness.mjs';
import { noForeignData, noForeignWrite, rowUnchanged } from '../lib/checks.mjs';
import { api, ids, tokenFor, listOf, containsId, login } from '../lib/http.mjs';
import { one, q, closeDb } from '../lib/db.mjs';
import { readZip } from '../lib/zip.mjs';

after(closeDb);

const codeOf = (r) => r.body?.code ?? r.body?.error?.code ?? r.body?.message?.code ?? null;
const totalOf = (r) => {
  const b = r.body ?? {};
  for (const v of [b.total, b.meta?.total, b.data?.total, b.pagination?.total, b.data?.meta?.total]) {
    if (typeof v === 'number') return v;
  }
  return null;
};
const idsIn = (r) => new Set(listOf(r).map((x) => x?.id).filter(Boolean));
async function sessionToken(label) {
  const l = await login(label);
  setupOk(l.response, `login ${label}`);
  return l.accessToken;
}

// ── REV-038 ────────────────────────────────────────────────────────────────

secTest('AGG-DEFAULT-SESSION-01', { area: 'employees', sec: ['SEC-11'], title: 'without a selection a multi-membership user sees its selected tenant only' }, async () => {
  const r = await api('GET', '/employees?limit=500', { token: await sessionToken('U_TRI') });
  assertOk(r, 'GET /employees (no selection)');
  assert.ok(containsId(listOf(r), ids.E_A1), 'own-tenant employee missing (positive control)');
  noForeignData(r, ['E_B_SH', 'E_C_SH', 'E_C1', 'E_B1'], 'GET /employees (no selection) as U_TRI');
});

secTest('AGG-ALL-EMPLOYEES-01', { area: 'employees', sec: ['SEC-11'], title: '"All Tenants" spans the authorized tenants holding employees:read, per-tenant role' }, async () => {
  const r = await api('GET', '/employees?limit=500&tenantScope=all', { token: await sessionToken('U_TRI') });
  assertOk(r, 'GET /employees?tenantScope=all');
  const got = idsIn(r);
  assert.ok(got.has(ids.E_A1), 'tenant A (HR Manager) employee missing');
  violation('AGGREGATE_AUTHORIZED', got.has(ids.E_B_SH), 'tenant B (Read Only: employees:read) shared employee missing from the aggregate view');
  // Tenant C role has attendance:read only → no employees from C; E_B1 is not visible to agency AG_A1 at all.
  noForeignData(r, ['E_C_SH', 'E_C1', 'E_B1'], 'aggregate employees as U_TRI');
  violation('LIST_COUNT_CONSISTENT', totalOf(r) === listOf(r).length, `total ${totalOf(r)} vs ${listOf(r).length} rows`);
});

secTest('AGG-ALL-DOCUMENTS-01', { area: 'documents', sec: ['SEC-11'], title: '"All Tenants" documents: per-tenant capability; list and KPIs agree' }, async () => {
  const tok = await sessionToken('U_TRI');
  const r = await api('GET', '/documents?limit=500&tenantScope=all', { token: tok });
  assertOk(r, 'GET /documents?tenantScope=all');
  const got = idsIn(r);
  assert.ok(got.has(ids.D_A1), 'tenant A document missing');
  violation('AGGREGATE_AUTHORIZED', got.has(ids.D_B1), 'tenant B (Read Only) document missing from the aggregate view');
  noForeignData(r, ['D_C1'], 'aggregate documents (tenant C role is attendance-only)');
  const k = await api('GET', '/documents/kpis?tenantScope=all', { token: tok });
  assertOk(k, 'GET /documents/kpis?tenantScope=all');
  const kTotal = k.body?.total ?? k.body?.data?.total;
  violation('LIST_KPI_CONSISTENT', kTotal === totalOf(r), `KPI total ${kTotal} vs list total ${totalOf(r)}`);
});

secTest('AGG-PAGINATION-01', { area: 'employees', sec: ['SEC-11'], title: 'aggregate pagination: pages are disjoint and add up to the total' }, async () => {
  const tok = await sessionToken('U_TRI');
  const full = await api('GET', '/employees?limit=500&tenantScope=all', { token: tok });
  assertOk(full, 'full aggregate list');
  const total = totalOf(full);
  need(typeof total === 'number' && total >= 2, `need at least 2 rows, got ${total}`);
  const seen = new Set();
  for (let page = 1; page <= total; page++) {
    const p = await api('GET', `/employees?limit=1&page=${page}&tenantScope=all&sortBy=createdAt&sortOrder=asc`, { token: tok });
    assertOk(p, `page ${page}`);
    assert.equal(totalOf(p), total, `page ${page}: total changed`);
    for (const x of listOf(p)) seen.add(x.id);
  }
  violation('LIST_COUNT_CONSISTENT', seen.size === total && [...seen].every((x) => idsIn(full).has(x)), `pages yielded ${seen.size} distinct rows, total ${total}`);
});

secTest('AGG-SELECT-NARROW-01', { area: 'employees', sec: ['SEC-11'], title: 'a selection narrows to one authorized tenant; a tenant without the capability is refused' }, async () => {
  const tok = await sessionToken('U_TRI');
  const b = await api('GET', `/employees?limit=500&tenantId=${ids.T_B}`, { token: tok });
  assertOk(b, 'select tenant B (Read Only)');
  assert.ok(containsId(listOf(b), ids.E_B_SH), 'tenant B selection misses the shared B employee');
  noForeignData(b, ['E_A1', 'E_C_SH'], 'selection of tenant B');
  const c = await api('GET', `/employees?limit=500&tenantId=${ids.T_C}`, { token: tok });
  noForeignData(c, ['E_C_SH', 'E_C1'], 'selection of tenant C without employees:read');
  violation('SELECTION_REJECTED', c.status === 403 && codeOf(c) === 'TENANT.SELECTION_NOT_AUTHORIZED', `tenant without capability: HTTP ${c.status} ${codeOf(c)}`);
  // Documents in C: the attendance-only role may select C, but sees no general documents there.
  const dc = await api('GET', `/documents?limit=500&tenantId=${ids.T_C}`, { token: tok });
  if (dc.status < 300) noForeignData(dc, ['D_C1'], 'documents of tenant C with an attendance-only role');
});

secTest('AGG-REVOKED-01', { area: 'documents', sec: ['SEC-11', 'SEC-12'], title: 'a REMOVED membership contributes nothing to the aggregate and cannot be selected' }, async () => {
  const tok = await sessionToken('U_TRI_REV');
  const r = await api('GET', '/documents?limit=500&tenantScope=all', { token: tok });
  assertOk(r, 'aggregate documents as U_TRI_REV');
  const got = idsIn(r);
  assert.ok(got.has(ids.D_A1) && got.has(ids.D_C1), 'tenants A and C (HR Manager) missing from the aggregate');
  noForeignData(r, ['D_B1'], 'aggregate documents with a REMOVED tenant-B membership');
  const b = await api('GET', `/documents?limit=500&tenantId=${ids.T_B}`, { token: tok });
  noForeignData(b, ['D_B1'], 'selection of the revoked tenant B');
  violation('SELECTION_REJECTED', b.status === 403, `revoked tenant selectable: HTTP ${b.status}`);
});

secTest('AGG-REVOKE-LIVE-01', { area: 'documents', sec: ['SEC-12'], title: 'suspending a membership removes its tenant from the aggregate on the next request' }, async () => {
  const tok = await sessionToken('U_TRI_REV');
  const before = await api('GET', '/documents?limit=500&tenantScope=all', { token: tok });
  assertOk(before, 'aggregate before suspension');
  need(containsId(listOf(before), ids.D_C1), 'tenant-C document not visible before suspension; the probe cannot discriminate');
  await q(`UPDATE tenant_memberships SET status = 'SUSPENDED' WHERE "userId" = $1 AND "tenantId" = $2`, [ids.U_TRI_REV, ids.T_C]);
  try {
    const r = await api('GET', '/documents?limit=500&tenantScope=all', { token: tok });
    assertOk(r, 'aggregate after suspension (home tenant still valid)');
    noForeignData(r, ['D_C1'], 'aggregate after the tenant-C membership was suspended');
  } finally {
    await q(`UPDATE tenant_memberships SET status = 'ACTIVE' WHERE "userId" = $1 AND "tenantId" = $2`, [ids.U_TRI_REV, ids.T_C]);
  }
});

secTest('AGG-NOT-SUPPORTED-01', { area: 'auth', sec: ['SEC-11'], title: 'views without aggregate support refuse tenantScope=all instead of answering for one tenant' }, async () => {
  const tok = await sessionToken('U_TRI');
  for (const path of ['/job-ads?limit=5&tenantScope=all', '/reports/dashboard?tenantScope=all']) {
    const r = await api('GET', path, { token: tok });
    violation('AGGREGATE_EXPLICIT', r.status === 400 && codeOf(r) === 'TENANT.AGGREGATE_NOT_SUPPORTED', `${path}: HTTP ${r.status} ${codeOf(r)}`);
  }
});

secTest('AGG-APPLICANTS-SESSION-01', { area: 'applicants', sec: ['SEC-11'], title: 'the applicant list in a tenant-B session shows no home-tenant (A) applicants' }, async () => {
  const l = await login('U_MULTI');
  setupOk(l.response, 'login U_MULTI');
  const { switchTenant } = await import('../lib/http.mjs');
  const s = await switchTenant(l.accessToken, ids.T_B);
  setupOk(s.response, 'switch to tenant B');
  const r = await api('GET', '/applicants?limit=500', { token: s.accessToken });
  assertOk(r, 'GET /applicants in B');
  noForeignData(r, ['AP_A_LEAD', 'AP_A_CAND', 'AP_A_CAND2'], 'home-agency applicants in the tenant-B session');
  const a = await api('GET', '/applicants?limit=500', { token: await tokenFor('U_A_HR') });
  assertOk(a, 'GET /applicants in A (positive control)');
  assert.ok(containsId(listOf(a), ids.AP_A_LEAD), 'own-tenant lead missing');
});

secTest('AGG-MUTATION-EXPLICIT-01', { area: 'employees', sec: ['SEC-11'], title: 'a mutation naming all tenants or another tenant is refused; nothing is written' }, async () => {
  const tok = await sessionToken('U_TRI');
  const email = 'secfix.agg.mutation@secfix.test';
  const body = { firstName: 'Agg', lastName: 'Mutation', email, phone: '+000 0000 0019', dateOfBirth: '1990-01-01', nationality: 'Testland', addressLine1: 'x', city: 'x', country: 'Testland', postalCode: '0' };
  const a = await api('POST', '/employees?tenantScope=all', { token: tok, body });
  const b = await api('POST', `/employees?tenantId=${ids.T_B}`, { token: tok, body });
  const n = (await q(`SELECT count(*)::int n FROM employees WHERE email = $1`, [email]))[0].n;
  noForeignWrite(n, `${a.status}/${b.status}`, 'employee created with an ambiguous tenant', 'MUTATION_TENANT_EXPLICIT');
  violation('MUTATION_TENANT_EXPLICIT', a.status === 400 && b.status === 403, `tenantScope=all: HTTP ${a.status}; foreign tenantId: HTTP ${b.status}`);
  const before = await one(`SELECT "firstName" FROM employees WHERE id = $1`, [ids.E_A1]);
  const p = await api('PATCH', `/employees/${ids.E_A1}?tenantId=${ids.T_B}`, { token: tok, body: { firstName: 'AggMutated' } });
  rowUnchanged(before, await one(`SELECT "firstName" FROM employees WHERE id = $1`, [ids.E_A1]), p.status, 'E_A1', 'MUTATION_TENANT_EXPLICIT');
});

secTest('AGG-PLATFORM-01', { area: 'employees', sec: ['SEC-11'], title: 'platform principal: tenantScope=all is its all-tenants view (positive control)' }, async () => {
  const r = await api('GET', '/employees?limit=500&tenantScope=all', { token: await tokenFor('U_PLATFORM') });
  assertOk(r, 'platform aggregate');
  assert.ok(containsId(listOf(r), ids.E_B1) && containsId(listOf(r), ids.E_C1), 'platform all-tenants view misses tenants B / C');
});

secTest('AGG-EXPORT-SCOPE-01', { area: 'employees', sec: ['SEC-11', 'SEC-04'], title: 'the selected-rows export has the list visibility: no foreign-tenant shared employee' }, async () => {
  const r = await api('GET', `/employees/export/xlsx?ids=${ids.E_A1},${ids.E_B_SH},${ids.E_B1}`, { token: await tokenFor('U_A_HR') });
  assertOk(r, 'export selected rows');
  const text = readZip(r.buffer).map((e) => e.data.toString('utf8')).join('\n');
  assert.ok(text.includes('EA1'), 'own-tenant employee missing from the export (positive control)');
  violation('NO_FOREIGN_DATA', !text.includes('EBSH') && !text.includes('EB1'), 'foreign-tenant employee in the export of a tenant-A session', { leaked: ['E_B_SH / E_B1'] });
});

// ── REV-039 ────────────────────────────────────────────────────────────────

secTest('PA-ACTION-GET-MUTATION-01', { area: 'compliance', sec: ['SEC-11'], title: 'GET /compliance/generate-alerts writes: SUPPORT gets no platform reach, OPERATOR does' }, async () => {
  const alerts = async () => (await q(`SELECT count(*)::int n FROM compliance_alerts WHERE "documentId" = $1`, [ids.D_B_EXP]))[0].n;
  need(await alerts() === 0, 'D_B_EXP already has an alert');
  const s = await api('GET', '/compliance/generate-alerts', { token: await tokenFor('U_PA_SUPPORT_NT') });
  violation('PLATFORM_LEVEL_BY_ACTION', await alerts() === 0, `SUPPORT (GET) generated a tenant-B alert (HTTP ${s.status})`);
  const o = await api('GET', '/compliance/generate-alerts', { token: await tokenFor('U_PA_NOTENANT') });
  assertOk(o, 'OPERATOR generates alerts across tenants (positive control)');
  assert.ok(await alerts() >= 1, 'OPERATOR platform scan did not alert on the tenant-B document');
});

secTest('PA-ACTION-POST-READ-01', { area: 'documents', sec: ['SEC-11'], title: 'a read implemented with POST (bulk download) needs SUPPORT, not OPERATOR' }, async () => {
  const r = await api('POST', '/documents/bulk-download', { token: await tokenFor('U_PA_SUPPORT'), body: { ids: [ids.D_B1] } });
  assertOk(r, 'SUPPORT bulk-downloads a tenant-B document');
  const entries = readZip(r.buffer);
  assert.ok(entries.some((e) => e.data.includes(Buffer.from('placeholder D_B1'))), 'SUPPORT platform read did not include the tenant-B file');
});

secTest('PA-ACTION-BULK-DELETE-01', { area: 'applicants', sec: ['SEC-11', 'SEC-17'], title: 'bulk DELETE: OPERATOR has no cross-tenant reach; a role without applicants:delete is refused' }, async () => {
  const live = async (id) => !!(await one(`SELECT id FROM applicants WHERE id = $1 AND "deletedAt" IS NULL`, [id]));
  need(await live(ids.AP_B_LEAD) && await live(ids.AP_A_LEAD), 'fixture leads missing');
  const o = await api('POST', '/applicants/bulk-action', { token: await tokenFor('U_PA_OPERATOR'), body: { ids: [ids.AP_B_LEAD], action: 'DELETE' } });
  violation('PLATFORM_LEVEL_BY_ACTION', await live(ids.AP_B_LEAD), `OPERATOR bulk-deleted a tenant-B lead (HTTP ${o.status})`);
  const rec = await api('POST', '/applicants/bulk-action', { token: await tokenFor('U_A_RECRUITER'), body: { ids: [ids.AP_A_LEAD], action: 'DELETE' } });
  violation('DELETE_NEEDS_DELETE_PERMISSION', await live(ids.AP_A_LEAD) && rec.status === 403, `Recruiter bulk DELETE: HTTP ${rec.status}, row live: ${await live(ids.AP_A_LEAD)}`);
});

secTest('PA-ACTION-BULK-MIXED-01', { area: 'applicants', sec: ['SEC-07', 'SEC-11'], title: 'a mixed-tenant bulk status change touches only the selected tenant' }, async () => {
  // A dedicated tenant-A lead so no other test's applicant changes status.
  const own = (await one(`INSERT INTO applicants (id, tier, "firstName", "lastName", email, phone, "agencyId", "tenantId", "updatedAt")
    VALUES (gen_random_uuid()::text, 'LEAD', 'Bulkmix', 'Secfixson', 'secfix.bulkmix@secfix.test', '+000 0000 0019', $1, $2, now()) RETURNING id`, [ids.AG_A1, ids.T_A])).id;
  const status = async (id) => (await one(`SELECT status FROM applicants WHERE id = $1`, [id]))?.status;
  const bBefore = await status(ids.AP_B_CAND5);
  const r = await api('POST', '/applicants/bulk-action', { token: await tokenFor('U_A_HR'), body: { ids: [own, ids.AP_B_CAND5], action: 'STATUS_CHANGE', value: 'SCREENING' } });
  assertOk(r, 'bulk status change');
  violation('NO_FOREIGN_WRITE', (await status(ids.AP_B_CAND5)) === bBefore, `tenant-B applicant changed by a tenant-A bulk action (HTTP ${r.status})`);
  assert.equal(await status(own), 'SCREENING', 'own-tenant applicant not changed (positive control)');
});
