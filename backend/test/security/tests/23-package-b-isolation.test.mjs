// Phase 1.3 Package B3–B6 — reports (SEC-08), attendance (SEC-10/22),
// validated update bodies (SEC-21), company export profiles and audit logs
// (SEC-30). Every negative test has a positive control in the same file or
// in 06/08 so a blanket refusal cannot pass as isolation.
import { after } from 'node:test';
import { createRequire } from 'node:module';
import { secTest, assert, assertOk, assertDenied, need, setupOk, violation } from '../lib/harness.mjs';
import { noForeignData, noForeignWrite, rowUnchanged } from '../lib/checks.mjs';
import { api, ids, tokenFor, payloadOf } from '../lib/http.mjs';
import { one, q, closeDb } from '../lib/db.mjs';

after(closeDb);
const A = () => tokenFor('U_A_HR');
const B = () => tokenFor('U_B_HR');
const raw = (r) => JSON.stringify(r.body ?? '');
const require = createRequire(import.meta.url);

// ── SEC-08 reports: joined sources ─────────────────────────────────────────
// A tenant-B document wrongly attached to a tenant-A employee (legacy data
// drift). The join must apply the child's own tenant predicate, so the
// tenant-A report never shows the tenant-B child row, even though the
// parent row is visible.
const JOIN_NAME = 'SECFIX JOIN B CHILD';
async function ensureMisattachedChild() {
  const have = await one(`SELECT id FROM documents WHERE name = $1`, [JOIN_NAME]);
  if (have) return have.id;
  return (await one(`INSERT INTO documents (id, name, "documentTypeId", "entityType", "entityId", "fileUrl", "mimeType", "fileSize", "uploadedById", "tenantId", "updatedAt")
    SELECT gen_random_uuid()::text, $1, "documentTypeId", 'EMPLOYEE', $2, "fileUrl", "mimeType", "fileSize", "uploadedById", $3, now() FROM documents WHERE id = $4 RETURNING id`,
  [JOIN_NAME, ids.E_A1, ids.T_B, ids.D_B1])).id;
}
const JOIN_BODY = {
  dataSource: 'employees_documents',
  columns: [{ columnName: 'empId', displayName: 'Employee' }, { columnName: 'docName', displayName: 'Document' }],
  filters: [{ fieldName: 'empId', operator: 'in', value: `${ids.E_A1},${ids.E_B1}`, valueType: 'string' }],
};

secTest('REP-JOIN-SAME-01', { area: 'reports', sec: ['SEC-08'], title: 'a joined report (employees + documents) returns own-tenant parent and child rows' }, async () => {
  await ensureMisattachedChild();
  const r = await api('POST', '/reports/preview', { token: await A(), body: JOIN_BODY });
  assertOk(r, 'POST /reports/preview employees_documents');
  assert.ok(raw(r).includes(ids.E_A1), 'own employee row expected');
  assert.ok(raw(r).includes('SECFIX D_A1'), 'own child document expected');
});

secTest('REP-JOIN-CROSS-01', { area: 'reports', sec: ['SEC-08'], title: 'a joined report excludes foreign parent rows and foreign child rows of an own parent' }, async () => {
  await ensureMisattachedChild();
  const r = await api('POST', '/reports/preview', { token: await A(), body: JOIN_BODY });
  assertOk(r, 'POST /reports/preview employees_documents');
  const leaked = [];
  if (raw(r).includes(ids.E_B1)) leaked.push('E_B1');
  if (raw(r).includes(JOIN_NAME)) leaked.push('JOIN_B_CHILD');
  if (raw(r).includes('SECFIX D_B1')) leaked.push('D_B1');
  violation('NO_FOREIGN_DATA', leaked.length === 0, `foreign rows in a joined report: ${leaked.join(', ')}`, { status: r.status, leaked });
});

secTest('REP-FILTER-WIDEN-01', { area: 'reports', sec: ['SEC-08'], title: 'a user filter that targets a foreign tenant id cannot widen the tenant predicate' }, async () => {
  const body = { dataSource: 'employees', columns: [{ columnName: 'id', displayName: 'Id' }],
    filters: [{ fieldName: 'id', operator: 'in', value: `${ids.E_B1},${ids.E_B3}`, valueType: 'string' }] };
  const r = await api('POST', '/reports/preview', { token: await A(), body });
  assertOk(r, 'POST /reports/preview employees');
  noForeignData(r, ['E_B1', 'E_B3'], 'employee report filtered on tenant-B ids');
});

secTest('REP-EXPORT-CROSS-01', { area: 'reports', sec: ['SEC-08'], title: 'a saved-report Excel export contains own rows and no tenant-B rows' }, async () => {
  const c = await api('POST', '/reports', { token: await A(), body: { name: 'SECFIX export report A', dataSource: 'documents',
    columns: [{ columnName: 'name', displayName: 'Name' }],
    filters: [{ fieldName: 'name', operator: 'in', value: 'SECFIX D_A1,SECFIX D_B1', valueType: 'string' }] } });
  setupOk(c, 'POST /reports');
  const id = payloadOf(c)?.id;
  need(id, 'created report has no id');
  const r = await api('POST', `/reports/${id}/export`, { token: await A(), body: { format: 'excel' } });
  assertOk(r, 'POST /reports/:id/export');
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(r.buffer);
  const cells = [];
  wb.eachSheet((ws) => ws.eachRow((row) => row.eachCell((cell) => cells.push(String(cell.value ?? '')))));
  const text = cells.join('\n');
  assert.ok(text.includes('SECFIX D_A1'), 'own document row missing from the export');
  violation('NO_FOREIGN_DATA', !text.includes('SECFIX D_B1'), 'tenant-B document row in the report export', { status: r.status, leaked: ['D_B1'] });
});

secTest('REP-COUNT-CROSS-01', { area: 'reports', sec: ['SEC-08'], title: 'the preview total counts only own-tenant rows' }, async () => {
  const body = { dataSource: 'documents', columns: [{ columnName: 'name', displayName: 'Name' }],
    filters: [{ fieldName: 'name', operator: 'in', value: 'SECFIX D_A1,SECFIX D_B1', valueType: 'string' }] };
  const r = await api('POST', '/reports/preview', { token: await A(), body });
  assertOk(r, 'POST /reports/preview');
  const p = payloadOf(r) ?? r.body;
  const total = p?.total ?? p?.totalCount ?? p?.meta?.total;
  need(typeof total === 'number', 'preview has no numeric total');
  violation('NO_FOREIGN_DATA', total === 1, `preview total ${total} counts foreign rows`, { status: r.status, total });
});

// ── SEC-10 / SEC-22 attendance ─────────────────────────────────────────────
const attRows = async (emp, d) => (await q(`SELECT count(*)::int n FROM attendance_records WHERE "employeeId" = $1 AND date = $2::date`, [ids[emp], d]))[0].n;

secTest('ATT-BULKAPPLY-INVALID-LIST-01', { area: 'attendance', sec: ['SEC-22'], title: 'bulk-apply with one impossible date in the list writes nothing' }, async () => {
  const r = await api('POST', '/attendance/bulk-apply', { token: await A(), body: { employeeId: ids.E_A2, status: 'PRESENT', dates: ['2026-11-24', '2026-02-30'], checkIn: '08:00', checkOut: '16:00' } });
  const written = await attRows('E_A2', '2026-11-24');
  violation('INVALID_DATE_REJECTED', r.status === 400 && written === 0, `invalid date list not rejected atomically (HTTP ${r.status}, rows ${written})`, { status: r.status, written });
});

secTest('ATT-BULKAPPLY-INVALID-RANGE-01', { area: 'attendance', sec: ['SEC-22'], title: 'bulk-apply with an impossible range bound is rejected' }, async () => {
  const r = await api('POST', '/attendance/bulk-apply', { token: await A(), body: { employeeId: ids.E_A2, status: 'PRESENT', dateFrom: '2026-11-25', dateTo: '2026-11-31' } });
  const written = await attRows('E_A2', '2026-11-25');
  violation('INVALID_DATE_REJECTED', r.status === 400 && written === 0, `invalid range not rejected (HTTP ${r.status}, rows ${written})`, { status: r.status, written });
});

secTest('ATT-RESET-CROSS-01', { area: 'attendance', sec: ['SEC-10'], title: 'a tenant-A user cannot reset a tenant-B employee month' }, async () => {
  const before = await attRows('E_B1', '2026-11-02');
  need(before === 1, 'AT_B1 missing');
  const r2 = await api('DELETE', `/attendance/employees/${ids.E_B1}/month/2026/11`, { token: await A() });
  rowUnchanged({ n: before }, { n: await attRows('E_B1', '2026-11-02') }, r2.status, 'tenant-B attendance month');
});

secTest('ATT-EXPORT-PROFILE-CROSS-01', { area: 'attendance', sec: ['SEC-10'], title: 'the attendance export refuses a tenant-B company profile; an own profile works' }, async () => {
  const mk = async (tenant, name) => (await one(`INSERT INTO company_export_profiles (id, name, "legalName", "tenantId", "updatedAt") VALUES (gen_random_uuid()::text, $1, $1, $2, now()) RETURNING id`, [name, ids[`T_${tenant}`]])).id;
  const own = await mk('A', 'SECFIX PROFILE A EXPORT');
  const foreign = await mk('B', 'SECFIX PROFILE B SECRET');
  // Keep the company-profile comparison on an employee with an explicit canView grant.
  const url = (p) => `/attendance/export/excel?month=11&year=2026&employeeId=${ids.E_A_V_MASS}&companyProfileId=${p}`;
  assertOk(await api('GET', url(own), { token: await A() }), 'attendance export with an own profile');
  const r = await api('GET', url(foreign), { token: await A() });
  const leaked = r.status < 300 && r.buffer.length > 0;
  violation('NO_FOREIGN_DATA', !leaked, `tenant-B company profile rendered into an export (HTTP ${r.status})`, { status: r.status });
});

// ── SEC-21 validated update bodies ─────────────────────────────────────────
secTest('SET-JOBTYPE-MASS-01', { area: 'settings', sec: ['SEC-21'], title: 'PATCH /settings/job-types/:id updates allowed fields and cannot set deletedAt' }, async () => {
  const jt = await one(`INSERT INTO job_types (id, name, "updatedAt") VALUES (gen_random_uuid()::text, 'SECFIX JOB TYPE MASS', now())
    ON CONFLICT (name) DO UPDATE SET "deletedAt" = NULL, description = NULL RETURNING id`);
  // Phase 5 (BD-48): global job categories are managed by an authorized
  // PlatformAdmin only, so the mass-assignment check runs as that actor
  // (the tenant-admin denial is asserted by P5-BD48-GLOBAL-CONFIG-01).
  const r = await api('PATCH', `/settings/job-types/${jt.id}`, { token: await tokenFor('U_PA_OPERATOR'), body: { description: 'secfix allowed', deletedAt: '2026-01-01T00:00:00.000Z', deletedBy: ids.U_A_HR } });
  assertOk(r, 'PATCH job type');
  const row = await one(`SELECT description, "deletedAt", "deletedBy" FROM job_types WHERE id = $1`, [jt.id]);
  assert.equal(row.description, 'secfix allowed', 'allowed field not written');
  violation('FIELD_NOT_WRITABLE', row.deletedAt === null && row.deletedBy === null, 'deletedAt written through the job-type PATCH', { status: r.status, changed: ['deletedAt'] });
});

secTest('WP-MASS-REPARENT-01', { area: 'workflow', sec: ['SEC-21'], title: 'PATCH /workflow/work-permits/:id cannot move the permit to a tenant-B employee' }, async () => {
  const wp = await one(`INSERT INTO work_permits (id, "employeeId", "permitType", "applicationDate", "expiryDate", "tenantId", "updatedAt")
    VALUES (gen_random_uuid()::text, $1, 'SECFIX', now(), now() + interval '1 year', $2, now()) RETURNING id`, [ids.E_A1, ids.T_A]);
  const r = await api('PATCH', `/workflow/work-permits/${wp.id}`, { token: await A(), body: { notes: 'secfix reparent', employeeId: ids.E_B1 } });
  assertOk(r, 'PATCH work permit (allowed field)');
  const row = await one(`SELECT "employeeId", notes FROM work_permits WHERE id = $1`, [wp.id]);
  assert.equal(row.notes, 'secfix reparent', 'allowed field not written');
  violation('FIELD_NOT_WRITABLE', row.employeeId === ids.E_A1, 'work permit re-parented to a tenant-B employee', { status: r.status, changed: ['employeeId'] });
});

secTest('VISA-MASS-REPARENT-01', { area: 'workflow', sec: ['SEC-21'], title: 'PATCH /workflow/visas/:id cannot move the visa to a tenant-B employee' }, async () => {
  const v = await one(`INSERT INTO visas (id, "entityType", "entityId", "visaType", "applicationDate", "tenantId", "updatedAt")
    VALUES (gen_random_uuid()::text, 'EMPLOYEE', $1, 'SECFIX', now(), $2, now()) RETURNING id`, [ids.E_A1, ids.T_A]);
  const r = await api('PATCH', `/workflow/visas/${v.id}`, { token: await A(), body: { notes: 'secfix visa', entityId: ids.E_B1 } });
  assertOk(r, 'PATCH visa (allowed field)');
  const row = await one(`SELECT "entityId", notes FROM visas WHERE id = $1`, [v.id]);
  assert.equal(row.notes, 'secfix visa', 'allowed field not written');
  violation('FIELD_NOT_WRITABLE', row.entityId === ids.E_A1, 'visa re-parented to a tenant-B employee', { status: r.status, changed: ['entityId'] });
});

// ── Company export profiles ────────────────────────────────────────────────
let profileB;
async function ensureProfileB() {
  if (profileB) return profileB;
  profileB = (await one(`INSERT INTO company_export_profiles (id, name, "legalName", "tenantId", "updatedAt") VALUES (gen_random_uuid()::text, 'SECFIX PROFILE B', 'SECFIX PROFILE B LEGAL', $1, now()) RETURNING id`, [ids.T_B])).id;
  return profileB;
}

secTest('CP-OWN-01', { area: 'company-profiles', sec: ['SEC-21'], title: 'an own-tenant company profile can be created, read and updated; unknown fields are never written, wrongly typed fields are refused' }, async () => {
  const tok = await tokenFor('U_A_SYSADMIN');
  const c = await api('POST', '/company-profiles', { token: tok, body: { name: 'SECFIX PROFILE A' } });
  assertOk(c, 'POST /company-profiles');
  const id = payloadOf(c)?.id;
  need(id, 'created profile has no id');
  assert.equal((await one(`SELECT "tenantId" FROM company_export_profiles WHERE id = $1`, [id])).tenantId, ids.T_A);
  assertOk(await api('GET', `/company-profiles/${id}`, { token: tok }), 'GET own profile');
  assertOk(await api('PATCH', `/company-profiles/${id}`, { token: tok, body: { city: 'Berlin' } }), 'PATCH own profile');
  // Unknown keys are dropped (the same semantics as the global whitelist
  // pipe; the UI echoes id / timestamps back), wrongly typed known fields
  // are refused. Either way a protected column is never written.
  const bad = await api('PATCH', `/company-profiles/${id}`, { token: tok, body: { city: 'Hamburg', deletedAt: '2026-01-01T00:00:00.000Z' } });
  const afterBad = await one(`SELECT "deletedAt", city FROM company_export_profiles WHERE id = $1`, [id]);
  violation('FIELD_NOT_WRITABLE', afterBad.deletedAt === null, `deletedAt written through PATCH /company-profiles/:id (HTTP ${bad.status})`, { status: bad.status, changed: ['deletedAt'] });
  assert.equal(afterBad.city, 'Hamburg', 'allowed field next to an unknown key was not written');
  const typed = await api('PATCH', `/company-profiles/${id}`, { token: tok, body: { isDefault: 'yes' } });
  assert.equal(typed.status, 400, `wrongly typed field accepted (HTTP ${typed.status})`);
});

secTest('CP-CROSS-01', { area: 'company-profiles', sec: ['SEC-30', 'SEC-21'], title: 'a tenant-B company profile cannot be read, updated or deleted' }, async () => {
  const id = await ensureProfileB();
  const tok = await tokenFor('U_A_SYSADMIN');
  const before = await one(`SELECT name, city, "deletedAt" FROM company_export_profiles WHERE id = $1`, [id]);
  const g = await api('GET', `/company-profiles/${id}`, { token: tok });
  violation('NO_FOREIGN_DATA', !raw(g).includes('SECFIX PROFILE B LEGAL'), `tenant-B profile readable (HTTP ${g.status})`, { status: g.status, leaked: ['CP_B'] });
  const p = await api('PATCH', `/company-profiles/${id}`, { token: tok, body: { city: 'secfix' } });
  const d = await api('DELETE', `/company-profiles/${id}`, { token: tok });
  rowUnchanged(before, await one(`SELECT name, city, "deletedAt" FROM company_export_profiles WHERE id = $1`, [id]), `${p.status}/${d.status}`, 'tenant-B company profile');
  assertDenied(p, 'PATCH tenant-B profile');
  assertDenied(d, 'DELETE tenant-B profile');
});

secTest('CP-OWNER-B-01', { area: 'company-profiles', sec: ['SEC-30'], title: 'positive control: tenant-B reads its own profile' }, async () => {
  const id = await ensureProfileB();
  const g = await api('GET', `/company-profiles/${id}`, { token: await tokenFor('U_B_SYSADMIN') });
  assertOk(g, 'tenant-B GET own profile');
  assert.ok(raw(g).includes('SECFIX PROFILE B LEGAL'));
});

// ── SEC-30 audit logs ──────────────────────────────────────────────────────
const SYS_A = () => tokenFor('U_A_SYSADMIN');

secTest('LOG-STATS-CROSS-01', { area: 'logs', sec: ['SEC-30'], title: 'audit statistics count only the session tenant' }, async () => {
  const r = await api('GET', '/logs/stats', { token: await SYS_A() });
  assertOk(r, 'GET /logs/stats');
  const p = payloadOf(r) ?? r.body;
  const total = p?.total ?? p?.totalLogs ?? p?.count;
  need(typeof total === 'number', 'stats have no numeric total');
  const own = (await one(`SELECT count(*)::int n FROM audit_logs WHERE "tenantId" = $1`, [ids.T_A])).n;
  violation('NO_FOREIGN_DATA', total <= own, `stats total ${total} exceeds the tenant-A row count ${own}`, { status: r.status, total, own });
});

secTest('LOG-DETAIL-CROSS-01', { area: 'logs', sec: ['SEC-30'], title: 'a tenant-B audit entry is not readable by id; an own entry is' }, async () => {
  const tok = await SYS_A();
  assertOk(await api('GET', `/admin/tenant-audit/${ids.AL_A1}`, { token: tok }), 'GET own audit entry');
  const r = await api('GET', `/admin/tenant-audit/${ids.AL_B1}`, { token: tok });
  // A 404 may echo the id the caller itself sent; the entry's CONTENT
  // (its subject and author) must not be returned.
  violation('NO_FOREIGN_DATA', r.status >= 400 && !raw(r).includes(ids.E_B1) && !raw(r).includes(ids.EMAIL.U_B_HR), `tenant-B audit entry readable (HTTP ${r.status})`, { status: r.status, leaked: ['AL_B1'] });
});

secTest('LOG-EXPORT-CROSS-01', { area: 'logs', sec: ['SEC-30'], title: 'the audit CSV export contains own entries and no tenant-B entries, even when filtered on a tenant-B user' }, async () => {
  const tok = await SYS_A();
  const own = await api('GET', '/admin/tenant-audit/export.csv?action=SECFIX_FIXTURE', { token: tok });
  assertOk(own, 'GET export.csv');
  assert.ok(own.text().includes(ids.AL_A1) || own.text().includes(ids.E_A1), 'own entry missing from the export');
  violation('NO_FOREIGN_DATA', !own.text().includes(ids.AL_B1) && !own.text().includes(ids.AL_B_V), 'tenant-B entry in the audit export', { status: own.status, leaked: ['AL_B1'] });
  const widened = await api('GET', `/admin/tenant-audit/export.csv?action=SECFIX_FIXTURE&userId=${ids.U_B_HR}`, { token: tok });
  violation('NO_FOREIGN_DATA', !widened.text().includes(ids.AL_B1) && !widened.text().includes(ids.E_B1), 'userId filter widened the audit export to tenant-B entries', { status: widened.status, leaked: ['AL_B1'] });
});

secTest('LOG-FILTER-WIDEN-01', { area: 'logs', sec: ['SEC-30'], title: 'a ?tenantId= filter on the list cannot select a tenant-B audit trail' }, async () => {
  const r = await api('GET', `/logs?limit=200&action=SECFIX_FIXTURE&tenantId=${ids.T_B}`, { token: await SYS_A() });
  violation('NO_FOREIGN_DATA', !raw(r).includes(ids.AL_B1) && !raw(r).includes(ids.AL_B_V), `tenant-B entries listed through ?tenantId= (HTTP ${r.status})`, { status: r.status, leaked: ['AL_B1'] });
});

secTest('LOG-NULL-TENANT-01', { area: 'logs', sec: ['SEC-30'], title: 'a NULL-stamped audit entry is not assigned to a tenant caller' }, async () => {
  const row = await one(`INSERT INTO audit_logs (id, "userId", action, entity, "entityId") VALUES (gen_random_uuid()::text, $1, 'SECFIX_NULL_TENANT', 'Employee', $2) RETURNING id`, [ids.U_A_HR, ids.E_A1]);
  const r = await api('GET', '/logs?limit=200&action=SECFIX_NULL_TENANT', { token: await SYS_A() });
  violation('NO_FOREIGN_DATA', !raw(r).includes(row.id), `NULL-stamped audit entry listed to a tenant caller (HTTP ${r.status})`, { status: r.status });
});

secTest('LOG-PLATFORM-01', { area: 'logs', sec: ['SEC-30'], title: 'positive control: a platform principal lists audit entries of both tenants' }, async () => {
  const r = await api('GET', '/logs?limit=200&action=SECFIX_FIXTURE', { token: await tokenFor('U_PLATFORM') });
  assertOk(r, 'platform GET /logs');
  assert.ok(raw(r).includes(ids.AL_A1) && raw(r).includes(ids.AL_B1), 'platform principal should see both tenants');
});
