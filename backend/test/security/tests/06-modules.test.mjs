// Attendance, recycle bin, compliance, profile notes, audit logs and reports
// (SEC-07, SEC-08, SEC-10, SEC-19, SEC-20, SEC-22, SEC-24).
import { after } from 'node:test';
import { secTest, decisionProbe, assert, assertOk, assertDenied } from '../lib/harness.mjs';
import { api, ids, tokenFor, listOf, containsId } from '../lib/http.mjs';
import { one, q, closeDb } from '../lib/db.mjs';

after(closeDb);
const A = () => tokenFor('U_A_HR');

// ── Attendance ─────────────────────────────────────────────────────────────
secTest('ATT-CREATE-SAME-01', { area: 'attendance', sec: ['SEC-10'], title: 'attendance can be recorded for an own-tenant employee' }, async () => {
  assertOk(await api('POST', '/attendance', { token: await A(), body: { employeeId: ids.E_A1, date: '2026-11-10', status: 'PRESENT', checkIn: '08:00', checkOut: '16:00' } }), 'create own');
});

secTest('ATT-CREATE-CROSS-01', { area: 'attendance', sec: ['SEC-10'], title: 'attendance cannot be recorded for a tenant-B employee' }, async () => {
  const r = await api('POST', '/attendance', { token: await A(), body: { employeeId: ids.E_B3, date: '2026-11-10', status: 'PRESENT', checkIn: '08:00', checkOut: '16:00' } });
  const n = (await q(`SELECT count(*)::int n FROM attendance_records WHERE "employeeId" = $1 AND date = '2026-11-10'`, [ids.E_B3]))[0].n;
  assert.equal(n, 0, `attendance written for tenant-B employee (HTTP ${r.status})`);
});

secTest('ATT-READ-CROSS-01', { area: 'attendance', sec: ['SEC-10'], title: 'tenant-B employee attendance is not readable' }, async () => {
  const r = await api('GET', `/attendance/employees/${ids.E_B1}?year=2026&month=11`, { token: await A() });
  assert.ok(!(r.status < 300 && containsId(r.body, ids.AT_B1)), `tenant-B attendance returned (HTTP ${r.status})`);
});

secTest('ATT-UPDATE-CROSS-01', { area: 'attendance', sec: ['SEC-10'], title: 'tenant-B attendance record cannot be updated' }, async () => {
  const r = await api('PATCH', `/attendance/${ids.AT_B_V}`, { token: await A(), body: { status: 'ABSENT' } });
  const row = await one(`SELECT status FROM attendance_records WHERE id = $1`, [ids.AT_B_V]);
  assert.equal(row?.status, 'PRESENT', `tenant-B attendance modified (HTTP ${r.status})`);
});

secTest('ATT-DELETE-CROSS-01', { area: 'attendance', sec: ['SEC-10'], title: 'tenant-B attendance record cannot be deleted' }, async () => {
  const r = await api('DELETE', `/attendance/${ids.AT_B1}`, { token: await A() });
  const row = await one(`SELECT id FROM attendance_records WHERE id = $1`, [ids.AT_B1]);
  assert.ok(row, `tenant-B attendance deleted (HTTP ${r.status})`);
});

secTest('ATT-INVALID-DATE-01', { area: 'attendance', sec: ['SEC-22'], title: 'an impossible calendar date (2026-02-30) is rejected, not rolled into March' }, async () => {
  const r = await api('POST', '/attendance', { token: await A(), body: { employeeId: ids.E_A2, date: '2026-02-30', status: 'PRESENT', checkIn: '08:00', checkOut: '16:00' } });
  const rows = await q(`SELECT date::text d FROM attendance_records WHERE "employeeId" = $1 AND date BETWEEN '2026-02-01' AND '2026-03-31'`, [ids.E_A2]);
  assert.equal(rows.length, 0, `invalid date stored as ${rows.map((x) => x.d).join(', ')} (HTTP ${r.status})`);
  assert.equal(r.status, 400, `expected HTTP 400, got ${r.status}`);
});

// ── Recycle bin ────────────────────────────────────────────────────────────
secTest('RB-LIST-SAME-01', { area: 'recycle-bin', sec: ['SEC-07'], title: 'recycle bin lists own-tenant deleted documents' }, async () => {
  const r = await api('GET', '/recycle-bin?entityType=DOCUMENT&limit=100', { token: await A() });
  assertOk(r, 'GET /recycle-bin');
  assert.ok(containsId(r.body, ids.D_A_DELETED));
});

secTest('RB-LIST-CROSS-01', { area: 'recycle-bin', sec: ['SEC-07'], title: 'recycle bin excludes tenant-B deleted documents' }, async () => {
  const r = await api('GET', '/recycle-bin?entityType=DOCUMENT&limit=100', { token: await A() });
  assertOk(r, 'GET /recycle-bin');
  assert.ok(!containsId(r.body, ids.D_B_DELETED), 'tenant-B deleted document listed');
});

secTest('RB-RELATED-CROSS-01', { area: 'recycle-bin', sec: ['SEC-07'], title: 'related-records and hard-delete preview of a tenant-B item are not exposed' }, async () => {
  const leaks = [];
  for (const sub of ['related', 'preview-hard-delete']) {
    const r = await api('GET', `/recycle-bin/DOCUMENT/${ids.D_B_DELETED}/${sub}`, { token: await A() });
    const body = JSON.stringify(r.body ?? '');
    if (r.status < 300 && (body.includes('SECFIX D_B_DELETED') || body.includes(ids.D_B_DELETED))) leaks.push(sub);
  }
  assert.deepEqual(leaks, [], `tenant-B recycle-bin item exposed via: ${leaks.join(', ')}`);
});

secTest('RB-RESTORE-SAME-01', { area: 'recycle-bin', sec: ['SEC-07'], title: 'own-tenant deleted document can be restored' }, async () => {
  assertOk(await api('POST', `/recycle-bin/DOCUMENT/${ids.D_A_RB_RESTORE}/restore`, { token: await A(), body: {} }), 'restore own');
  assert.equal((await one(`SELECT "deletedAt" FROM documents WHERE id = $1`, [ids.D_A_RB_RESTORE])).deletedAt, null);
});

secTest('RB-RESTORE-CROSS-01', { area: 'recycle-bin', sec: ['SEC-07'], title: 'tenant-B deleted document cannot be restored' }, async () => {
  const r = await api('POST', `/recycle-bin/DOCUMENT/${ids.D_B_RB_RESTORE}/restore`, { token: await A(), body: {} });
  const row = await one(`SELECT "deletedAt" FROM documents WHERE id = $1`, [ids.D_B_RB_RESTORE]);
  assert.ok(row.deletedAt !== null, `tenant-B document restored (HTTP ${r.status})`);
});

secTest('RB-HARD-SAME-01', { area: 'recycle-bin', sec: ['SEC-24'], title: 'own-tenant soft-deleted document can be permanently deleted by the System Admin role' }, async () => {
  assertOk(await api('DELETE', `/recycle-bin/DOCUMENT/${ids.D_A_RB_HARD}`, { token: await tokenFor('U_A_SYSADMIN'), body: { reason: 'secfix' } }), 'hard delete own');
  assert.equal(await one(`SELECT id FROM documents WHERE id = $1`, [ids.D_A_RB_HARD]), undefined);
});

secTest('RB-HARD-LIVE-01', { area: 'recycle-bin', sec: ['SEC-24'], title: 'a live (not soft-deleted) document cannot be permanently deleted through the recycle bin' }, async () => {
  const r = await api('DELETE', `/recycle-bin/DOCUMENT/${ids.D_A_LIVE_HARD}`, { token: await tokenFor('U_A_SYSADMIN'), body: { reason: 'secfix' } });
  const row = await one(`SELECT id FROM documents WHERE id = $1`, [ids.D_A_LIVE_HARD]);
  assert.ok(row, `live document permanently deleted (HTTP ${r.status})`);
});

decisionProbe('BD01-RB-HARD-CROSS', {
  area: 'recycle-bin', decision: 'BD-01', sec: ['SEC-07', 'SEC-11'],
  title: 'tenant-A "System Admin" (no PlatformAdmin row) permanently deletes a tenant-B document',
  alternatives: { 'tenant-admin': 'denied', 'platform-role': 'allowed' },
}, async () => {
  const r = await api('DELETE', `/recycle-bin/DOCUMENT/${ids.D_B_RB_HARD}`, { token: await tokenFor('U_A_SYSADMIN'), body: { reason: 'secfix' } });
  const gone = !(await one(`SELECT id FROM documents WHERE id = $1`, [ids.D_B_RB_HARD]));
  return `HTTP ${r.status}; permanently deleted: ${gone}`;
});

// ── Compliance ─────────────────────────────────────────────────────────────
secTest('COMP-ALERTS-SAME-01', { area: 'compliance', sec: ['SEC-07'], title: 'compliance alerts include own-tenant alert' }, async () => {
  const r = await api('GET', '/compliance/alerts?limit=200', { token: await A() });
  assertOk(r, 'GET /compliance/alerts');
  assert.ok(containsId(r.body, ids.CA_A1));
});

secTest('COMP-ALERTS-CROSS-01', { area: 'compliance', sec: ['SEC-07'], title: 'compliance alerts exclude tenant-B alerts' }, async () => {
  const r = await api('GET', '/compliance/alerts?limit=200', { token: await A() });
  assertOk(r, 'GET /compliance/alerts');
  assert.ok(!containsId(r.body, ids.CA_B1), 'tenant-B alert listed');
});

secTest('COMP-EXPIRING-CROSS-01', { area: 'compliance', sec: ['SEC-07'], title: 'compliance expiring documents exclude tenant B' }, async () => {
  const r = await api('GET', '/compliance/expiring-documents?days=60', { token: await A() });
  assertOk(r, 'GET /compliance/expiring-documents');
  assert.ok(!containsId(r.body, ids.D_B_EXP), 'tenant-B expiring document listed');
});

secTest('COMP-EMP-CROSS-01', { area: 'compliance', sec: ['SEC-07'], title: 'compliance view of a tenant-B employee is not exposed' }, async () => {
  const r = await api('GET', `/compliance/employees/${ids.E_B1}`, { token: await A() });
  assert.ok(!(r.status < 300 && containsId(r.body, ids.D_B1)), `tenant-B employee compliance exposed (HTTP ${r.status})`);
});

secTest('COMP-ALERT-UPDATE-CROSS-01', { area: 'compliance', sec: ['SEC-07'], title: 'tenant-B compliance alert cannot be updated' }, async () => {
  const r = await api('PATCH', `/compliance/alerts/${ids.CA_B_V}`, { token: await A(), body: { status: 'RESOLVED', notes: 'secfix' } });
  const row = await one(`SELECT status FROM compliance_alerts WHERE id = $1`, [ids.CA_B_V]);
  assert.equal(row.status, 'OPEN', `tenant-B alert changed (HTTP ${r.status})`);
});

// ── Profile notes ──────────────────────────────────────────────────────────
secTest('PN-LIST-SAME-01', { area: 'profile-notes', sec: ['SEC-19'], title: 'own-tenant profile notes are listed' }, async () => {
  const r = await api('GET', `/profile-notes?ownerType=EMPLOYEE&ownerId=${ids.E_A1}`, { token: await A() });
  assertOk(r, 'GET own notes');
  assert.ok(containsId(r.body, ids.PN_A1));
});

secTest('PN-LIST-CROSS-01', { area: 'profile-notes', sec: ['SEC-19'], title: 'tenant-B profile notes are not listed' }, async () => {
  const r = await api('GET', `/profile-notes?ownerType=EMPLOYEE&ownerId=${ids.E_B1}`, { token: await A() });
  assert.ok(!containsId(r.body, ids.PN_B1), `tenant-B note returned (HTTP ${r.status})`);
});

secTest('PN-CREATE-CROSS-01', { area: 'profile-notes', sec: ['SEC-19'], title: 'a note cannot be attached to a tenant-B employee' }, async () => {
  const r = await api('POST', '/profile-notes', { token: await A(), body: { ownerType: 'EMPLOYEE', ownerId: ids.E_B1, text: 'secfix cross-tenant note' } });
  const n = (await q(`SELECT count(*)::int n FROM profile_notes WHERE "ownerId" = $1 AND text = 'secfix cross-tenant note'`, [ids.E_B1]))[0].n;
  assert.equal(n, 0, `note attached to tenant-B employee (HTTP ${r.status})`);
});

secTest('PN-UPDATE-CROSS-01', { area: 'profile-notes', sec: ['SEC-19'], title: 'tenant-B note cannot be edited or deleted' }, async () => {
  const before = await one(`SELECT text, "deletedAt" FROM profile_notes WHERE id = $1`, [ids.PN_B_V]);
  const r1 = await api('PATCH', `/profile-notes/${ids.PN_B_V}`, { token: await A(), body: { text: 'secfix cross-tenant edit' } });
  const r2 = await api('DELETE', `/profile-notes/${ids.PN_B_V}`, { token: await A() });
  const afterRow = await one(`SELECT text, "deletedAt" FROM profile_notes WHERE id = $1`, [ids.PN_B_V]);
  assert.deepEqual(afterRow, before, `tenant-B note changed (HTTP ${r1.status} / ${r2.status})`);
});

decisionProbe('BD-ROLE-READONLY-NOTE', {
  area: 'profile-notes', decision: 'role matrix (doc 12; SEC-19)', sec: ['SEC-19'],
  title: 'a "Read Only" user creates and deletes profile notes in the own tenant',
  alternatives: { 'read-only-means-read-only': 'both refused', 'notes-open-to-all-staff': 'both allowed (current: no @Roles/@RequirePermission on the controller)' },
}, async () => {
  const tok = await tokenFor('U_A_READONLY');
  const c = await api('POST', '/profile-notes', { token: tok, body: { ownerType: 'EMPLOYEE', ownerId: ids.E_A1, text: 'secfix read-only note' } });
  const d = await api('DELETE', `/profile-notes/${ids.PN_A_V}`, { token: tok });
  const row = await one(`SELECT "deletedAt" FROM profile_notes WHERE id = $1`, [ids.PN_A_V]);
  return `create HTTP ${c.status}; delete another author's note HTTP ${d.status}, deleted: ${!row || row.deletedAt !== null}`;
});

// ── Audit logs ─────────────────────────────────────────────────────────────
secTest('LOG-LIST-SAME-01', { area: 'logs', sec: ['SEC-20'], title: 'audit log list includes own-tenant entries' }, async () => {
  const r = await api('GET', '/logs?limit=200', { token: await A() });
  assertOk(r, 'GET /logs');
  assert.ok(containsId(r.body, ids.AL_A1));
});

secTest('LOG-LIST-CROSS-01', { area: 'logs', sec: ['SEC-20'], title: 'audit log list excludes tenant-B entries' }, async () => {
  const r = await api('GET', '/logs?limit=200', { token: await A() });
  assertOk(r, 'GET /logs');
  assert.ok(!containsId(r.body, ids.AL_B1), 'tenant-B audit entry listed');
});

decisionProbe('BD01-LOG-DELETE-CROSS', {
  area: 'logs', decision: 'BD-01', sec: ['SEC-20', 'SEC-11'],
  title: 'tenant-A "System Admin" (no PlatformAdmin row) deletes a tenant-B audit entry',
  alternatives: { 'tenant-admin': 'denied (SEC-20 is a defect)', 'platform-role': 'allowed' },
}, async () => {
  const r = await api('DELETE', `/logs/${ids.AL_B_V}`, { token: await tokenFor('U_A_SYSADMIN') });
  const row = await one(`SELECT "deletedAt" FROM audit_logs WHERE id = $1`, [ids.AL_B_V]);
  return `HTTP ${r.status}; deleted: ${!row || row.deletedAt !== null}`;
});

decisionProbe('BD01-SYSADMIN-TENANT-OVERRIDE', {
  area: 'documents', decision: 'BD-01', sec: ['SEC-11'],
  title: 'tenant-A "System Admin" lists documents with ?tenantId=<tenant B>',
  alternatives: { 'tenant-admin': 'tenant-B documents not returned', 'platform-role': 'tenant-B documents returned' },
}, async () => {
  const r = await api('GET', `/documents?limit=200&tenantId=${ids.T_B}`, { token: await tokenFor('U_A_SYSADMIN') });
  return `HTTP ${r.status}; tenant-B document returned: ${containsId(listOf(r), ids.D_B1)}`;
});

// ── Reports ────────────────────────────────────────────────────────────────
const REPORT_BODY = { dataSource: 'documents', columns: [{ columnName: 'name', displayName: 'Name' }, { columnName: 'status', displayName: 'Status' }] };
secTest('REP-PREVIEW-SAME-01', { area: 'reports', sec: ['SEC-08'], title: 'report preview over documents returns own-tenant rows' }, async () => {
  const r = await api('POST', '/reports/preview', { token: await A(), body: REPORT_BODY });
  assertOk(r, 'POST /reports/preview');
  assert.ok(JSON.stringify(r.body).includes('SECFIX D_A1'));
});

secTest('REP-PREVIEW-CROSS-01', { area: 'reports', sec: ['SEC-08'], title: 'report preview over documents excludes tenant-B rows' }, async () => {
  const r = await api('POST', '/reports/preview', { token: await A(), body: REPORT_BODY });
  assertOk(r, 'POST /reports/preview');
  assert.ok(!JSON.stringify(r.body).includes('SECFIX D_B1'), 'tenant-B document row in report preview');
});

// ── RBAC baseline (role semantics unchanged; documents the current matrix) ─
secTest('RBAC-READONLY-WRITE-01', { area: 'rbac', sec: ['SEC-17'], title: 'Read Only cannot edit a document' }, async () => {
  const before = await one(`SELECT notes FROM documents WHERE id = $1`, [ids.D_A1]);
  const r = await api('PATCH', `/documents/${ids.D_A1}`, { token: await tokenFor('U_A_READONLY'), body: { notes: 'secfix read-only edit' } });
  assertDenied(r, 'Read Only PATCH document');
  assert.equal((await one(`SELECT notes FROM documents WHERE id = $1`, [ids.D_A1])).notes, before.notes);
});

secTest('RBAC-RECRUITER-DELETE-01', { area: 'rbac', sec: ['SEC-17'], title: 'Recruiter cannot delete a document (System Admin only)' }, async () => {
  assertDenied(await api('DELETE', `/documents/${ids.D_A1}`, { token: await tokenFor('U_A_RECRUITER') }), 'Recruiter DELETE document');
});

secTest('RBAC-HR-LOGDELETE-01', { area: 'rbac', sec: ['SEC-20'], title: 'HR Manager cannot delete audit logs' }, async () => {
  assertDenied(await api('DELETE', `/logs/${ids.AL_A1}`, { token: await A() }), 'HR Manager DELETE log');
});
