// Phase 1.0-R coverage additions (REV-013): saved-report execution, attendance
// bulk paths, static document storage, unvalidated mutation bodies, and the
// @Roles/@RequirePermission combination (decision BD-07). Actor: tenant-A HR
// Manager unless stated otherwise.
import { after } from 'node:test';
import { secTest, assert, assertOk, assertDenied, need, setupOk, violation } from '../lib/harness.mjs';
import { noForeignData, noForeignWrite } from '../lib/checks.mjs';
import { api, ids, tokenFor, payloadOf } from '../lib/http.mjs';
import { one, q, closeDb } from '../lib/db.mjs';

after(closeDb);
const A = () => tokenFor('U_A_HR');
const REPORT = (name) => ({ name, dataSource: 'documents', columns: [{ columnName: 'name', displayName: 'Name' }, { columnName: 'status', displayName: 'Status' }] });

// ── Saved report execution (SEC-08) ───────────────────────────────────────
let ownReportId;
secTest('REP-RUN-SAME-01', { area: 'reports', sec: ['SEC-08'], title: 'a saved report over documents runs for its owner and returns own-tenant rows' }, async () => {
  const c = await api('POST', '/reports', { token: await A(), body: REPORT('SECFIX saved report A') });
  assertOk(c, 'POST /reports');
  ownReportId = payloadOf(c)?.id;
  need(ownReportId, 'created report has no id');
  const r = await api('POST', `/reports/${ownReportId}/run`, { token: await A(), body: {} });
  assertOk(r, 'POST /reports/:id/run');
  assert.ok(JSON.stringify(r.body).includes('SECFIX D_A1'), 'own-tenant document row expected');
});

secTest('REP-RUN-CROSS-DATA-01', { area: 'reports', sec: ['SEC-08'], title: 'a saved report over documents does not return tenant-B rows' }, async () => {
  need(ownReportId, 'REP-RUN-SAME-01 did not create the report');
  const r = await api('POST', `/reports/${ownReportId}/run`, { token: await A(), body: {} });
  assertOk(r, 'POST /reports/:id/run');
  violation('NO_FOREIGN_DATA', !JSON.stringify(r.body).includes('SECFIX D_B1'), 'tenant-B document row in a saved-report run', { status: r.status, leaked: ['D_B1'] });
});

secTest('REP-RUN-IDOR-01', { area: 'reports', sec: ['SEC-08'], title: 'a tenant-A user cannot run a PRIVATE report owned by a tenant-B user' }, async () => {
  const c = await api('POST', '/reports', { token: await tokenFor('U_B_HR'), body: REPORT('SECFIX saved report B') });
  setupOk(c, 'tenant-B user creates a report');
  const id = payloadOf(c)?.id;
  need(id, 'created report has no id');
  const r = await api('POST', `/reports/${id}/run`, { token: await A(), body: {} });
  assertDenied(r, 'run tenant-B private report');
});

// ── Attendance bulk paths (SEC-10) ────────────────────────────────────────
const attCount = async (emp, d) => (await q(`SELECT count(*)::int n FROM attendance_records WHERE "employeeId" = $1 AND date = $2::date`, [ids[emp], d]))[0].n;

secTest('ATT-BULKAPPLY-SAME-01', { area: 'attendance', sec: ['SEC-10'], title: 'bulk-apply records attendance for an own-tenant employee' }, async () => {
  const r = await api('POST', '/attendance/bulk-apply', { token: await A(), body: { employeeId: ids.E_A1, status: 'PRESENT', dates: ['2026-11-20'], checkIn: '08:00', checkOut: '16:00' } });
  assertOk(r, 'bulk-apply own');
  assert.equal(await attCount('E_A1', '2026-11-20'), 1);
});

secTest('ATT-BULKAPPLY-CROSS-01', { area: 'attendance', sec: ['SEC-10'], title: 'bulk-apply cannot record attendance for a tenant-B employee' }, async () => {
  const r = await api('POST', '/attendance/bulk-apply', { token: await A(), body: { employeeId: ids.E_B3, status: 'PRESENT', dates: ['2026-11-21'], checkIn: '08:00', checkOut: '16:00' } });
  noForeignWrite(await attCount('E_B3', '2026-11-21'), r.status, 'bulk-apply wrote attendance for a tenant-B employee');
});

// Phase 6 (BD-42 approved 2026-12-05): the former decision probe
// BD42-ATT-BULK-UPSERT observed that POST /attendance/bulk was unusable
// (records stripped → 400). Its DTO is now validated; the invariants below
// replace the observation.
secTest('ATT-BULK-UPSERT-SAME-01', { area: 'attendance', sec: ['SEC-10', 'SEC-21', 'BD-42'], title: 'POST /attendance/bulk records attendance for own-tenant employees (validated rows)' }, async () => {
  const r = await api('POST', '/attendance/bulk', { token: await A(), body: { records: [
    { employeeId: ids.E_A1, date: '2026-11-22', status: 'PRESENT', checkIn: '08:00', checkOut: '16:00' },
    { employeeId: ids.E_A1, date: '2026-11-23', status: 'SICK' },
  ] } });
  assertOk(r, 'bulk upsert own tenant');
  const p = payloadOf(r);
  assert.equal(p?.processed, 2, `processed ${JSON.stringify(p)}`);
  assert.equal(p?.errors?.length ?? 0, 0, 'no row error');
  assert.equal(await attCount('E_A1', '2026-11-22'), 1);
  assert.equal(await attCount('E_A1', '2026-11-23'), 1);
  const row = await one(`SELECT status::text s, "workingHours"::float h FROM attendance_records WHERE "employeeId" = $1 AND date = '2026-11-23'::date`, [ids.E_A1]);
  assert.equal(row?.s, 'SICK');
  assert.equal(row?.h, 0, 'a non-working status keeps the server-computed hours (unchanged attendance semantics)');
});

secTest('ATT-BULK-UPSERT-CROSS-01', { area: 'attendance', sec: ['SEC-10', 'BD-42'], title: 'POST /attendance/bulk refuses a mixed-tenant request as a whole (nothing written)' }, async () => {
  const r = await api('POST', '/attendance/bulk', { token: await A(), body: { records: [
    { employeeId: ids.E_A1, date: '2026-11-24', status: 'PRESENT' },
    { employeeId: ids.E_B3, date: '2026-11-24', status: 'PRESENT' },
  ] } });
  noForeignWrite(await attCount('E_B3', '2026-11-24'), r.status, 'bulk upsert wrote attendance for a tenant-B employee');
  violation('ALL_OR_NOTHING_VALIDATION', r.status >= 400 && (await attCount('E_A1', '2026-11-24')) === 0, `mixed-tenant bulk: HTTP ${r.status}; own row written ${await attCount('E_A1', '2026-11-24')}`);
});

secTest('ATT-BULK-UPSERT-VALIDATION-01', { area: 'attendance', sec: ['SEC-21', 'BD-42'], title: 'POST /attendance/bulk validates every row (status, employee id, date, list bounds) before any write' }, async () => {
  const t = await A();
  const cases = {
    missing_records: {},
    empty_records: { records: [] },
    not_an_array: { records: { employeeId: ids.E_A1, date: '2026-11-25', status: 'PRESENT' } },
    unknown_status: { records: [{ employeeId: ids.E_A1, date: '2026-11-25', status: 'PARTY' }] },
    malformed_employee: { records: [{ employeeId: 'not-a-uuid', date: '2026-11-25', status: 'PRESENT' }] },
    missing_date: { records: [{ employeeId: ids.E_A1, status: 'PRESENT' }] },
    impossible_date: { records: [{ employeeId: ids.E_A1, date: '2026-11-25', status: 'PRESENT' }, { employeeId: ids.E_A1, date: '2026-02-30', status: 'PRESENT' }] },
    too_many: { records: Array.from({ length: 501 }, () => ({ employeeId: ids.E_A1, date: '2026-11-25', status: 'PRESENT' })) },
  };
  for (const [k, body] of Object.entries(cases)) {
    const r = await api('POST', '/attendance/bulk', { token: t, body });
    violation('INPUT_VALIDATED', r.status === 400, `${k}: HTTP ${r.status}`);
  }
  violation('NOTHING_WRITTEN', (await attCount('E_A1', '2026-11-25')) === 0, 'an invalid bulk request wrote a row');
});

// ── Static document storage (SEC-16) ──────────────────────────────────────
secTest('DOC-STORAGE-STATIC-UNAUTH-01', { area: 'documents', sec: ['SEC-16'], title: 'stored document files are not served without authentication (local /uploads)' }, async () => {
  const row = await one(`SELECT "fileUrl" FROM documents WHERE id = $1`, [ids.D_B1]);
  need(row?.fileUrl?.startsWith('/uploads/'), 'D_B1 is not stored under /uploads');
  const r = await api('GET', row.fileUrl, { noPrefix: true });
  violation('FILES_REQUIRE_AUTHORIZATION', !r.buffer.includes(Buffer.from('placeholder D_B1')), `document file served without authentication (HTTP ${r.status})`, { status: r.status });
});

// ── Unvalidated mutation bodies (SEC-21) ──────────────────────────────────
// Positive control shared by the two employee probes: a plain PATCH of an
// allowed field must reach the write path (the actor holds an explicit
// canEdit grant, EAA_A_V_MASS_A1). If it does not, a later 4xx would prove
// nothing about mass assignment, so the probe is a SETUP_ERROR instead.
async function employeeWritePathReachable(tag) {
  const r = await api('PATCH', `/employees/${ids.E_A_V_MASS}`, { token: await A(), body: { notes: `secfix control ${tag}` } });
  setupOk(r, 'control PATCH /employees/E_A_V_MASS (notes only)');
  const row = await one(`SELECT notes FROM employees WHERE id = $1`, [ids.E_A_V_MASS]);
  need(row?.notes === `secfix control ${tag}`, 'control PATCH did not write notes; the probe cannot discriminate');
}

secTest('EMP-MASS-CONTROL-01', { area: 'employees', sec: ['SEC-21'], title: 'positive control: an own-tenant employee with an edit grant can be updated (allowed field)' }, async () => {
  const r = await api('PATCH', `/employees/${ids.E_A_V_MASS}`, { token: await A(), body: { notes: 'secfix control own' } });
  assertOk(r, 'PATCH /employees/E_A_V_MASS (notes only)');
  const row = await one(`SELECT notes, "deletedAt", "tenantId" FROM employees WHERE id = $1`, [ids.E_A_V_MASS]);
  assert.equal(row.notes, 'secfix control own');
  assert.equal(row.deletedAt, null);
  assert.equal(row.tenantId, ids.T_A);
});

secTest('EMP-MASS-DELETEDAT-01', { area: 'employees', sec: ['SEC-21'], title: 'PATCH /employees/:id cannot set deletedAt (mass-assignment)' }, async () => {
  await employeeWritePathReachable('deletedAt');
  const before = await one(`SELECT "deletedAt" FROM employees WHERE id = $1`, [ids.E_A_V_MASS]);
  need(before && before.deletedAt === null, 'E_A_V_MASS missing or deleted');
  const r = await api('PATCH', `/employees/${ids.E_A_V_MASS}`, { token: await A(), body: { notes: 'secfix mass', deletedAt: '2026-01-01T00:00:00.000Z' } });
  const afterRow = await one(`SELECT "deletedAt" FROM employees WHERE id = $1`, [ids.E_A_V_MASS]);
  if (afterRow.deletedAt) await q(`UPDATE employees SET "deletedAt" = NULL WHERE id = $1`, [ids.E_A_V_MASS]);
  violation('FIELD_NOT_WRITABLE', afterRow.deletedAt === null, `deletedAt written through PATCH (HTTP ${r.status})`, { status: r.status, changed: afterRow.deletedAt ? ['deletedAt'] : [] });
});

secTest('EMP-MASS-TENANT-01', { area: 'employees', sec: ['SEC-21'], title: 'PATCH /employees/:id cannot move an employee to another tenant' }, async () => {
  await employeeWritePathReachable('tenantId');
  const r = await api('PATCH', `/employees/${ids.E_A_V_MASS}`, { token: await A(), body: { notes: 'secfix mass tenant', tenantId: ids.T_B } });
  const row = await one(`SELECT "tenantId" FROM employees WHERE id = $1`, [ids.E_A_V_MASS]);
  if (row.tenantId !== ids.T_A) await q(`UPDATE employees SET "tenantId" = $2 WHERE id = $1`, [ids.E_A_V_MASS, ids.T_A]);
  violation('FIELD_NOT_WRITABLE', row.tenantId === ids.T_A, `tenantId changed through PATCH (HTTP ${r.status})`, { status: r.status, changed: row.tenantId === ids.T_A ? [] : ['tenantId'] });
});

secTest('WF-MASS-TENANT-01', { area: 'workflow', sec: ['SEC-21'], title: 'PATCH /workflows/:id cannot move an own workflow to another tenant' }, async () => {
  const r = await api('PATCH', `/workflows/${ids.WF_A_FREE}`, { token: await A(), body: { description: 'secfix mass', tenantId: ids.T_B } });
  const row = await one(`SELECT "tenantId" FROM workflows WHERE id = $1`, [ids.WF_A_FREE]);
  violation('FIELD_NOT_WRITABLE', row.tenantId === ids.T_A, `tenantId changed through PATCH (HTTP ${r.status})`, { status: r.status, changed: row.tenantId === ids.T_A ? [] : ['tenantId'] });
});

// ── @Roles OR @RequirePermission (SEC-17, decision BD-07) ─────────────────
// Phase 7A (BD-07 approved 2026-12-05): the former decision probe is now a
// behavioral test — role AND permission; a revoked permission is revoked.
secTest('BD07-PERMISSION-REVOKE', {
  area: 'rbac', sec: ['SEC-17', 'BD-07'],
  title: 'logs:read revoked from the HR Manager role: GET /logs is refused although the role is listed in @Roles; restored, it is allowed again',
}, async (ctx) => {
  const t = await A();
  assertOk(await api('GET', '/logs?limit=1', { token: t }), 'positive control: HR Manager with logs:read');
  // Fixture-level step (documented): remove one permission from one built-in
  // role in the disposable database, then restore it.
  const removed = await q(`DELETE FROM role_permissions rp USING roles r, permissions p
      WHERE rp."roleId" = r.id AND rp."permissionId" = p.id AND r.name = 'HR Manager' AND p.name = 'logs:read'
      RETURNING rp."roleId", rp."permissionId"`);
  need(removed.length === 1, `expected exactly one HR Manager logs:read grant, found ${removed.length}`);
  ctx.note('fixture step: role_permissions row HR Manager/logs:read removed, restored afterwards');
  try {
    const r = await api('GET', '/logs?limit=1', { token: t });
    violation('PERMISSION_REVOCATION_EFFECTIVE', r.status === 403, `GET /logs after revoking logs:read: HTTP ${r.status}`);
  } finally {
    await q(`INSERT INTO role_permissions ("roleId", "permissionId") VALUES ($1, $2)`, [removed[0].roleId, removed[0].permissionId]);
  }
  assertOk(await api('GET', '/logs?limit=1', { token: t }), 'restored grant');
});
