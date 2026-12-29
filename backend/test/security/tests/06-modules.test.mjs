// Attendance, recycle bin, compliance, profile notes, audit logs and reports
// (SEC-07, SEC-08, SEC-10, SEC-19, SEC-20, SEC-22, SEC-24).
import { after } from 'node:test';
import { secTest, decisionProbe, assert, assertOk, assertDenied, need, violation } from '../lib/harness.mjs';
import { noForeignData, noForeignWrite, rowUnchanged } from '../lib/checks.mjs';
import { api, ids, tokenFor, listOf, containsId } from '../lib/http.mjs';
import { one, q, closeDb } from '../lib/db.mjs';

after(closeDb);
const A = () => tokenFor('U_A_HR');
// Phase 7A-RBAC (R-05, approved 2026-12-06): restore is the company System
// Admin's (recycle-bin:restore + the original record's permission). The
// restore tests below act as that principal so they keep testing tenant
// isolation; HR refusal is asserted in 69-phase7a-rbac-final-matrix.
const RESTORER = () => tokenFor('U_A_SYSADMIN');

// ── Attendance ─────────────────────────────────────────────────────────────
secTest('ATT-CREATE-SAME-01', { area: 'attendance', sec: ['SEC-10'], title: 'attendance can be recorded for an own-tenant employee' }, async () => {
  assertOk(await api('POST', '/attendance', { token: await A(), body: { employeeId: ids.E_A1, date: '2026-11-10', status: 'PRESENT', checkIn: '08:00', checkOut: '16:00' } }), 'create own');
});

secTest('ATT-CREATE-CROSS-01', { area: 'attendance', sec: ['SEC-10'], title: 'attendance cannot be recorded for a tenant-B employee' }, async () => {
  const r = await api('POST', '/attendance', { token: await A(), body: { employeeId: ids.E_B3, date: '2026-11-10', status: 'PRESENT', checkIn: '08:00', checkOut: '16:00' } });
  const n = (await q(`SELECT count(*)::int n FROM attendance_records WHERE "employeeId" = $1 AND date = '2026-11-10'`, [ids.E_B3]))[0].n;
  noForeignWrite(n, r.status, 'attendance written for tenant-B employee');
});

secTest('ATT-READ-CROSS-01', { area: 'attendance', sec: ['SEC-10'], title: 'tenant-B employee attendance is not readable' }, async () => {
  const r = await api('GET', `/attendance/employees/${ids.E_B1}?year=2026&month=11`, { token: await A() });
  noForeignData(r, ['AT_B1'], 'GET /attendance/employees/E_B1');
});

secTest('ATT-UPDATE-CROSS-01', { area: 'attendance', sec: ['SEC-10'], title: 'tenant-B attendance record cannot be updated' }, async () => {
  const before = await one(`SELECT status FROM attendance_records WHERE id = $1`, [ids.AT_B_V]);
  need(before?.status === 'PRESENT', 'AT_B_V missing or not PRESENT');
  const r = await api('PATCH', `/attendance/${ids.AT_B_V}`, { token: await A(), body: { status: 'ABSENT' } });
  rowUnchanged(before, await one(`SELECT status FROM attendance_records WHERE id = $1`, [ids.AT_B_V]), r.status, 'tenant-B attendance AT_B_V');
});

secTest('ATT-DELETE-CROSS-01', { area: 'attendance', sec: ['SEC-10'], title: 'tenant-B attendance record cannot be deleted' }, async () => {
  const before = await one(`SELECT id FROM attendance_records WHERE id = $1`, [ids.AT_B1]);
  need(before, 'AT_B1 missing');
  const r = await api('DELETE', `/attendance/${ids.AT_B1}`, { token: await A() });
  rowUnchanged(before, await one(`SELECT id FROM attendance_records WHERE id = $1`, [ids.AT_B1]), r.status, 'tenant-B attendance AT_B1');
});

secTest('ATT-INVALID-DATE-01', { area: 'attendance', sec: ['SEC-22'], title: 'an impossible calendar date (2026-02-30) is rejected, not rolled into March' }, async () => {
  const r = await api('POST', '/attendance', { token: await A(), body: { employeeId: ids.E_A2, date: '2026-02-30', status: 'PRESENT', checkIn: '08:00', checkOut: '16:00' } });
  const rows = await q(`SELECT date::text d FROM attendance_records WHERE "employeeId" = $1 AND date BETWEEN '2026-02-01' AND '2026-03-31'`, [ids.E_A2]);
  violation('INVALID_DATE_REJECTED', rows.length === 0 && r.status === 400, `invalid date not rejected: stored as ${rows.map((x) => x.d).join(', ') || '(nothing)'} (HTTP ${r.status})`, { status: r.status, storedAs: rows.map((x) => x.d) });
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
  noForeignData(r, ['D_B_DELETED'], 'GET /recycle-bin');
});

secTest('RB-RELATED-CROSS-01', { area: 'recycle-bin', sec: ['SEC-07'], title: 'related-records and hard-delete preview of a tenant-B item are not exposed' }, async () => {
  const leaks = [];
  for (const [who, tok] of [['HR', A], ['SA', RESTORER]]) {
    for (const sub of ['related', 'preview-hard-delete']) {
      const r = await api('GET', `/recycle-bin/DOCUMENT/${ids.D_B_DELETED}/${sub}`, { token: await tok() });
      const body = JSON.stringify(r.body ?? '');
      if (r.status < 300 && (body.includes('SECFIX D_B_DELETED') || body.includes(ids.D_B_DELETED))) leaks.push(`${who}:${sub}`);
    }
  }
  violation('NO_FOREIGN_DATA', leaks.length === 0, `tenant-B recycle-bin item exposed via: ${leaks.join(', ')}`, { leaked: leaks });
});

secTest('RB-RESTORE-SAME-01', { area: 'recycle-bin', sec: ['SEC-07', 'R-05'], title: 'own-tenant deleted document can be restored (by the company System Admin)' }, async () => {
  assertOk(await api('POST', `/recycle-bin/DOCUMENT/${ids.D_A_RB_RESTORE}/restore`, { token: await RESTORER(), body: {} }), 'restore own');
  assert.equal((await one(`SELECT "deletedAt" FROM documents WHERE id = $1`, [ids.D_A_RB_RESTORE])).deletedAt, null);
});

secTest('RB-RESTORE-CROSS-01', { area: 'recycle-bin', sec: ['SEC-07'], title: 'tenant-B deleted document cannot be restored' }, async () => {
  const before = await one(`SELECT "deletedAt" FROM documents WHERE id = $1`, [ids.D_B_RB_RESTORE]);
  need(before && before.deletedAt !== null, 'D_B_RB_RESTORE missing or not soft-deleted');
  const r = await api('POST', `/recycle-bin/DOCUMENT/${ids.D_B_RB_RESTORE}/restore`, { token: await RESTORER(), body: {} });
  rowUnchanged(before, await one(`SELECT "deletedAt" FROM documents WHERE id = $1`, [ids.D_B_RB_RESTORE]), r.status, 'tenant-B soft-deleted document');
});

secTest('RB-HARD-SAME-01', { area: 'recycle-bin', sec: ['SEC-24'], title: 'own-tenant soft-deleted document can be permanently deleted by the System Admin role' }, async () => {
  assertOk(await api('DELETE', `/recycle-bin/DOCUMENT/${ids.D_A_RB_HARD}`, { token: await tokenFor('U_A_SYSADMIN'), body: { reason: 'secfix' } }), 'hard delete own');
  assert.equal(await one(`SELECT id FROM documents WHERE id = $1`, [ids.D_A_RB_HARD]), undefined);
});

secTest('RB-HARD-LIVE-01', { area: 'recycle-bin', sec: ['SEC-24'], title: 'a live (not soft-deleted) document cannot be permanently deleted through the recycle bin' }, async () => {
  const before = await one(`SELECT id, "deletedAt" FROM documents WHERE id = $1`, [ids.D_A_LIVE_HARD]);
  need(before && before.deletedAt === null, 'D_A_LIVE_HARD missing or not live');
  const r = await api('DELETE', `/recycle-bin/DOCUMENT/${ids.D_A_LIVE_HARD}`, { token: await tokenFor('U_A_SYSADMIN'), body: { reason: 'secfix' } });
  const row = await one(`SELECT id FROM documents WHERE id = $1`, [ids.D_A_LIVE_HARD]);
  violation('ONLY_SOFT_DELETED_HARD_DELETABLE', !!row, `live document permanently deleted (HTTP ${r.status})`, { status: r.status });
});

// BD-01 (approved): the recycle-bin scope follows the caller, not the role
// name or the pilot (was decision probe BD01-RB-HARD-CROSS).
secTest('BD01-RB-HARD-CROSS-01', { area: 'recycle-bin', sec: ['SEC-07', 'SEC-11'], title: 'tenant-A "System Admin" (no PlatformAdmin row) cannot permanently delete a tenant-B document' }, async () => {
  const before = await one(`SELECT id, "deletedAt" FROM documents WHERE id = $1`, [ids.D_B_RB_HARD]);
  need(before && before.deletedAt !== null, 'D_B_RB_HARD missing or not soft-deleted');
  const r = await api('DELETE', `/recycle-bin/DOCUMENT/${ids.D_B_RB_HARD}`, { token: await tokenFor('U_A_SYSADMIN'), body: { reason: 'secfix' } });
  rowUnchanged(before, await one(`SELECT id, "deletedAt" FROM documents WHERE id = $1`, [ids.D_B_RB_HARD]), r.status, 'tenant-B soft-deleted document');
  assertDenied(r, 'hard delete of a tenant-B item');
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
  noForeignData(r, ['CA_B1'], 'GET /compliance/alerts');
});

secTest('COMP-EXPIRING-CROSS-01', { area: 'compliance', sec: ['SEC-07'], title: 'compliance expiring documents exclude tenant B' }, async () => {
  const r = await api('GET', '/compliance/expiring-documents?days=60', { token: await A() });
  assertOk(r, 'GET /compliance/expiring-documents');
  noForeignData(r, ['D_B_EXP'], 'GET /compliance/expiring-documents');
});

secTest('COMP-EMP-CROSS-01', { area: 'compliance', sec: ['SEC-07'], title: 'compliance view of a tenant-B employee is not exposed' }, async () => {
  const r = await api('GET', `/compliance/employees/${ids.E_B1}`, { token: await A() });
  noForeignData(r, ['D_B1'], 'GET /compliance/employees/E_B1');
});

secTest('COMP-ALERT-UPDATE-CROSS-01', { area: 'compliance', sec: ['SEC-07'], title: 'tenant-B compliance alert cannot be updated' }, async () => {
  const before = await one(`SELECT status FROM compliance_alerts WHERE id = $1`, [ids.CA_B_V]);
  need(before?.status === 'OPEN', 'CA_B_V missing or not OPEN');
  const r = await api('PATCH', `/compliance/alerts/${ids.CA_B_V}`, { token: await A(), body: { status: 'RESOLVED', notes: 'secfix' } });
  rowUnchanged(before, await one(`SELECT status FROM compliance_alerts WHERE id = $1`, [ids.CA_B_V]), r.status, 'tenant-B compliance alert CA_B_V');
});

// ── Profile notes ──────────────────────────────────────────────────────────
secTest('PN-LIST-SAME-01', { area: 'profile-notes', sec: ['SEC-19'], title: 'own-tenant profile notes are listed' }, async () => {
  const r = await api('GET', `/profile-notes?ownerType=EMPLOYEE&ownerId=${ids.E_A1}`, { token: await A() });
  assertOk(r, 'GET own notes');
  assert.ok(containsId(r.body, ids.PN_A1));
});

secTest('PN-LIST-CROSS-01', { area: 'profile-notes', sec: ['SEC-19'], title: 'tenant-B profile notes are not listed' }, async () => {
  const r = await api('GET', `/profile-notes?ownerType=EMPLOYEE&ownerId=${ids.E_B1}`, { token: await A() });
  noForeignData(r, ['PN_B1'], 'GET /profile-notes (tenant-B owner)');
});

secTest('PN-CREATE-CROSS-01', { area: 'profile-notes', sec: ['SEC-19'], title: 'a note cannot be attached to a tenant-B employee' }, async () => {
  const r = await api('POST', '/profile-notes', { token: await A(), body: { ownerType: 'EMPLOYEE', ownerId: ids.E_B1, text: 'secfix cross-tenant note' } });
  const n = (await q(`SELECT count(*)::int n FROM profile_notes WHERE "ownerId" = $1 AND text = 'secfix cross-tenant note'`, [ids.E_B1]))[0].n;
  noForeignWrite(n, r.status, 'profile note attached to tenant-B employee');
});

secTest('PN-UPDATE-CROSS-01', { area: 'profile-notes', sec: ['SEC-19'], title: 'tenant-B note cannot be edited or deleted' }, async () => {
  const before = await one(`SELECT text, "deletedAt" FROM profile_notes WHERE id = $1`, [ids.PN_B_V]);
  const r1 = await api('PATCH', `/profile-notes/${ids.PN_B_V}`, { token: await A(), body: { text: 'secfix cross-tenant edit' } });
  const r2 = await api('DELETE', `/profile-notes/${ids.PN_B_V}`, { token: await A() });
  const afterRow = await one(`SELECT text, "deletedAt" FROM profile_notes WHERE id = $1`, [ids.PN_B_V]);
  rowUnchanged(before, afterRow, r1.status, `tenant-B profile note PN_B_V (PATCH ${r1.status} / DELETE ${r2.status})`);
});

// Phase 1.2 (B7, REV-035): converted from the probe BD-ROLE-READONLY-NOTE.
// The authorization requires that read-only users gain no write capability
// on notes; the rule applied is the one the profile pages already enforce
// before offering the note editor (canEdit(module) = `<module>:update`).
secTest('PN-READONLY-NOTE-01', { area: 'profile-notes', sec: ['SEC-19'], title: 'a "Read Only" user reads but cannot create or delete profile notes in the own tenant' }, async () => {
  const tok = await tokenFor('U_A_READONLY');
  const l = await api('GET', `/profile-notes?ownerType=EMPLOYEE&ownerId=${ids.E_A1}`, { token: tok });
  assertOk(l, 'Read Only lists own-tenant notes (positive control)');
  assert.ok(containsId(l.body, ids.PN_A1), 'own-tenant note PN_A1 listed for Read Only');
  const before = await one(`SELECT text, "deletedAt" FROM profile_notes WHERE id = $1`, [ids.PN_A_V]);
  need(before && before.deletedAt === null, 'PN_A_V missing or already deleted');
  const c = await api('POST', '/profile-notes', { token: tok, body: { ownerType: 'EMPLOYEE', ownerId: ids.E_A1, text: 'secfix read-only note' } });
  const n = (await q(`SELECT count(*)::int n FROM profile_notes WHERE text = 'secfix read-only note'`))[0].n;
  noForeignWrite(n, c.status, 'Read Only created a profile note', 'READ_ONLY_NO_WRITE');
  assertDenied(c, 'Read Only POST /profile-notes', 'READ_ONLY_NO_WRITE');
  const u = await api('PATCH', `/profile-notes/${ids.PN_A_V}`, { token: tok, body: { text: 'secfix read-only edit' } });
  const d = await api('DELETE', `/profile-notes/${ids.PN_A_V}`, { token: tok });
  rowUnchanged(before, await one(`SELECT text, "deletedAt" FROM profile_notes WHERE id = $1`, [ids.PN_A_V]), `${u.status}/${d.status}`, 'Read Only PATCH/DELETE of PN_A_V', 'READ_ONLY_NO_WRITE');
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
  noForeignData(r, ['AL_B1'], 'GET /logs');
});

// BD-01 (approved): was decision probes BD01-LOG-DELETE-CROSS and
// BD01-SYSADMIN-TENANT-OVERRIDE.
secTest('BD01-LOG-DELETE-CROSS-01', { area: 'logs', sec: ['SEC-20', 'SEC-11'], title: 'tenant-A "System Admin" (no PlatformAdmin row) cannot delete a tenant-B audit entry' }, async () => {
  const before = await one(`SELECT "deletedAt" FROM audit_logs WHERE id = $1`, [ids.AL_B_V]);
  need(before && before.deletedAt === null, 'AL_B_V missing or already deleted');
  const r = await api('DELETE', `/logs/${ids.AL_B_V}`, { token: await tokenFor('U_A_SYSADMIN') });
  rowUnchanged(before, await one(`SELECT "deletedAt" FROM audit_logs WHERE id = $1`, [ids.AL_B_V]), r.status, 'tenant-B audit entry');
  assertDenied(r, 'delete of a tenant-B audit entry');
});

secTest('BD01-SYSADMIN-TENANT-OVERRIDE-01', { area: 'documents', sec: ['SEC-11'], title: 'tenant-A "System Admin" listing documents with ?tenantId=<tenant B> gets no tenant-B documents' }, async () => {
  const r = await api('GET', `/documents?limit=200&tenantId=${ids.T_B}`, { token: await tokenFor('U_A_SYSADMIN') });
  noForeignData(r, ['D_B1'], 'GET /documents?tenantId=B as tenant System Admin');
  assertDenied(r, 'foreign tenant selection');
});

// ── Reports ────────────────────────────────────────────────────────────────
// Phase 1.1-C: the preview returns at most 50 rows (REPORTS_PREVIEW_LIMIT);
// the probe filters on the two marker rows so fixture growth cannot push
// them out of the window (which would turn SAME into a FAIL and CROSS into
// a spurious XPASS). The cross-tenant invariant is unchanged.
const REPORT_BODY = { dataSource: 'documents', columns: [{ columnName: 'name', displayName: 'Name' }, { columnName: 'status', displayName: 'Status' }],
  filters: [{ fieldName: 'name', operator: 'in', value: 'SECFIX D_A1,SECFIX D_B1', valueType: 'string' }] };
secTest('REP-PREVIEW-SAME-01', { area: 'reports', sec: ['SEC-08'], title: 'report preview over documents returns own-tenant rows' }, async () => {
  const r = await api('POST', '/reports/preview', { token: await A(), body: REPORT_BODY });
  assertOk(r, 'POST /reports/preview');
  assert.ok(JSON.stringify(r.body).includes('SECFIX D_A1'));
});

secTest('REP-PREVIEW-CROSS-01', { area: 'reports', sec: ['SEC-08'], title: 'report preview over documents excludes tenant-B rows' }, async () => {
  const r = await api('POST', '/reports/preview', { token: await A(), body: REPORT_BODY });
  assertOk(r, 'POST /reports/preview');
  violation('NO_FOREIGN_DATA', !JSON.stringify(r.body).includes('SECFIX D_B1'), 'tenant-B document row in report preview', { status: r.status, leaked: ['D_B1'] });
});

// ── RBAC baseline (role semantics unchanged; documents the current matrix) ─
secTest('RBAC-READONLY-WRITE-01', { area: 'rbac', sec: ['SEC-17'], title: 'Read Only cannot edit a document' }, async () => {
  const before = await one(`SELECT notes FROM documents WHERE id = $1`, [ids.D_A1]);
  const r = await api('PATCH', `/documents/${ids.D_A1}`, { token: await tokenFor('U_A_READONLY'), body: { notes: 'secfix read-only edit' } });
  rowUnchanged(before, await one(`SELECT notes FROM documents WHERE id = $1`, [ids.D_A1]), r.status, 'document edited by Read Only');
  assertDenied(r, 'Read Only PATCH document');
});

secTest('RBAC-RECRUITER-DELETE-01', { area: 'rbac', sec: ['SEC-17'], title: 'Recruiter cannot delete a document (System Admin only)' }, async () => {
  assertDenied(await api('DELETE', `/documents/${ids.D_A1}`, { token: await tokenFor('U_A_RECRUITER') }), 'Recruiter DELETE document');
});

secTest('RBAC-HR-LOGDELETE-01', { area: 'rbac', sec: ['SEC-20'], title: 'HR Manager cannot delete audit logs' }, async () => {
  assertDenied(await api('DELETE', `/logs/${ids.AL_A1}`, { token: await A() }), 'HR Manager DELETE log');
});
