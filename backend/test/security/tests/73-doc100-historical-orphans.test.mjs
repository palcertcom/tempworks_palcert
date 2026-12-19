// Doc 100 (F-2 … F-7, approved 2026-12-13) — historical orphan records.
//
// The production database keeps rows whose parent no longer exists, behind
// six NOT VALID foreign keys (prisma/release/fk-validation-exceptions.json).
// This file reproduces that state on the synthetic fixture: for the duration
// of the file the affected constraints are re-created NOT VALID (exactly the
// reconciled production shape) with synthetic orphan rows; `after` removes
// the synthetic rows and validates the constraints again.
//
//   F-2  permanent deletion refused for an employee with attendance, contracts
//        or financial records — recycle bin and System Admin cleanup — and
//        concurrency-safe (a dependent created concurrently is never lost);
//   F-3  a foreign-key refusal is HTTP 409 with a localized code, no SQL;
//   F-4  report rows / totals exclude orphans; their count and hours are
//        separate; a tenant sees only its own stamped orphans; unstamped
//        orphans only reach platform callers;
//   F-5  attachment changes on orphan attendance follow the payroll locks of
//        the record's own tenant stamp and date, and fail closed without one;
//   F-6  workflow records of a missing person: platform-only, labelled,
//        read-only (409 business error, never 500).
// Synthetic data only; months 2042.
import { after, before } from 'node:test';
import { secTest, violation, need, assertOk } from '../lib/harness.mjs';
import { api, ids, tokenFor, payloadOf, multipart, containsId } from '../lib/http.mjs';
import { q, one, closeDb, txClient } from '../lib/db.mjs';
import { employee, cloneRow, p2id, codeOf } from '../lib/phase2.mjs';

const A = () => tokenFor('U_A_SYSADMIN');
const A_FIN = () => tokenFor('U_A_FINANCE');   // finance:create
const B = () => tokenFor('U_B_SYSADMIN');
const PLAT = () => tokenFor('U_PLATFORM');
const PDF = (label) => Buffer.from(`%PDF-1.4\n% doc100 synthetic ${label}\n%%EOF\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const status = (r) => `HTTP ${r.status} ${codeOf(r) ?? ''}`.trim();
const ok = (r) => r.status >= 200 && r.status < 300;
const noSqlLeak = (r) => !/fkey|constraint|violates|SELECT |DELETE |INSERT |23503|23001|P2003/i.test(JSON.stringify(r.body ?? ''));

// Constraints re-created NOT VALID for this file (the production shape).
const FKS = [
  ['attendance_records', 'attendance_records_employeeId_fkey'],
  ['candidate_workflow_assignments', 'candidate_workflow_assignments_candidateId_fkey'],
  ['employee_workflow_assignments', 'employee_workflow_assignments_employeeId_fkey'],
];
const S = {};       // synthetic ids
const created = { attendance: [], documents: [], locks: [], cwa: [], csp: [], ewa: [] };

async function asNotValid(table, conname, insert) {
  const row = await one(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = $1 AND conrelid = $2::regclass`, [conname, `"${table}"`]);
  need(row, `constraint ${conname} missing from the fixture`);
  const def = row.def.replace(/\s+NOT VALID\s*$/i, '');
  await q(`ALTER TABLE "${table}" DROP CONSTRAINT "${conname}"`);
  try { await insert(); } finally { await q(`ALTER TABLE "${table}" ADD CONSTRAINT "${conname}" ${def} NOT VALID`); }
}

let seeded;
async function seed() {
  if (seeded) return seeded;
  seeded = (async () => {
    const mk = (label, tenant, lastName, deleted = false) => employee(`D100_${label}`, { tenant, agency: tenant === 'B' ? 'AG_B1' : 'AG_A1', firstName: 'Orphanguard', lastName, deleted });
    // F-2 subjects (soft-deleted, i.e. in the recycle bin).
    S.E_ATT = await mk('ATT', 'A', 'Ashcombe', true);
    S.E_CON = await mk('CON', 'A', 'Birchley', true);
    S.E_FIN = await mk('FIN', 'A', 'Coldwater', true);
    S.E_FREE = await mk('FREE', 'A', 'Dunmore', true);
    S.E_RACE = await mk('RACE', 'A', 'Elmstead', true);
    S.E_APPT = await mk('APPT', 'A', 'Fernhill', true);
    S.E_FINRACE = await mk('FINRACE', 'A', 'Gorsedale');
    const att = (label, employeeId, tenantId, date, hours) => cloneRow('attendance_records', ids.AT_A1, { id: p2id(label), employeeId, tenantId, date, workingHours: hours, updatedAt: new Date() });
    await att('D100_AT_E_ATT', S.E_ATT, ids.T_A, '2042-01-05', 8);
    await cloneRow('employment_contracts', ids.C_A1, { id: p2id('D100_C_E_CON'), employeeId: S.E_CON, documentId: null, updatedAt: new Date() });
    const fr = (await one(`SELECT id FROM financial_records ORDER BY "createdAt", id LIMIT 1`)).id;
    await cloneRow('financial_records', fr, { id: p2id('D100_FR_E_FIN'), entityType: 'EMPLOYEE', entityId: S.E_FIN, tenantId: ids.T_A, deletedAt: new Date(), updatedAt: new Date() });
    await q(`INSERT INTO appointments (id, "tenantId", "ownerType", "employeeId", type, "startsAt", "localDate", "localTime", "responsibleUserId", "createdById")
      VALUES ($1, $2, 'EMPLOYEE', $3, 'MEETING', '2042-05-01T08:00:00Z', '2042-05-01', '10:00', $4, $4) ON CONFLICT (id) DO NOTHING`, [p2id('D100_APPT'), ids.T_A, S.E_APPT, ids.U_A_HR]);

    // Orphans: attendance (stamped A, unstamped, stamped B) + one live record, March 2042.
    S.MISSING_E1 = p2id('D100_MISSING_EMPLOYEE_1');
    S.MISSING_E2 = p2id('D100_MISSING_EMPLOYEE_2');
    S.MISSING_C1 = p2id('D100_MISSING_CANDIDATE_1');
    await asNotValid('attendance_records', 'attendance_records_employeeId_fkey', async () => {
      S.O_A = await att('D100_O_A', S.MISSING_E1, ids.T_A, '2042-03-10', 8);
      S.O_NULL = await att('D100_O_NULL', S.MISSING_E1, null, '2042-03-11', 6.5);
      S.O_B = await att('D100_O_B', S.MISSING_E2, ids.T_B, '2042-03-12', 4);
    });
    S.LIVE_A = await att('D100_LIVE_A', ids.E_A1, ids.T_A, '2042-03-13', 7);
    created.attendance.push(S.O_A, S.O_NULL, S.O_B, S.LIVE_A, p2id('D100_AT_E_ATT'));
    const doc = (label, entityId, tenantId) => cloneRow('documents', ids.D_C_ATT_A, { id: p2id(label), entityId, tenantId, name: `D100 ${label}`, deletedAt: null, updatedAt: new Date() });
    S.D_O_A = await doc('D100_D_O_A', S.O_A, ids.T_A);
    S.D_O_NULL = await doc('D100_D_O_NULL', S.O_NULL, null);
    created.documents.push(S.D_O_A, S.D_O_NULL);

    // Workflow orphans (F-6): a candidate assignment + progress, an employee assignment.
    await asNotValid('candidate_workflow_assignments', 'candidate_workflow_assignments_candidateId_fkey', async () => {
      S.CWA = await cloneRow('candidate_workflow_assignments', ids.ASG_A_FREE, { id: p2id('D100_CWA'), candidateId: S.MISSING_C1, workflowId: ids.WF_A_FREE, status: 'ACTIVE', completedAt: null, tenantId: ids.T_A });
    });
    // State pinned: the source row may have been advanced or completed by earlier files of the suite.
    S.CSP = await cloneRow('candidate_stage_progress', ids.ASG_A_FREE_P1, { id: p2id('D100_CSP'), assignmentId: S.CWA, stageId: ids.WF_A_FREE_S1, status: 'ACTIVE', completedAt: null, updatedAt: new Date() });
    created.cwa.push(S.CWA); created.csp.push(S.CSP);
    await asNotValid('employee_workflow_assignments', 'employee_workflow_assignments_employeeId_fkey', async () => {
      await q(`INSERT INTO employee_workflow_assignments (id, "employeeId", "workflowId", "currentStageId", status, "tenantId")
        VALUES ($1, $2, $3, $4, 'ACTIVE', $5) ON CONFLICT (id) DO NOTHING`, [p2id('D100_EWA'), S.MISSING_E1, ids.WF_A, ids.WF_A_S1, ids.T_A]);
    });
    S.EWA = p2id('D100_EWA');
    created.ewa.push(S.EWA);
    return S;
  })();
  return seeded;
}
before(seed);

after(async () => {
  try {
    for (const id of created.locks) await q(`DELETE FROM attendance_locked_periods WHERE id = $1`, [id]);
    await q(`DELETE FROM documents WHERE id = ANY($1::text[])`, [created.documents]);
    await q(`DELETE FROM candidate_stage_progress WHERE id = ANY($1::text[])`, [created.csp]);
    await q(`DELETE FROM candidate_workflow_assignments WHERE id = ANY($1::text[])`, [created.cwa]);
    await q(`DELETE FROM employee_workflow_assignments WHERE id = ANY($1::text[])`, [created.ewa]);
    await q(`DELETE FROM attendance_records WHERE id = ANY($1::text[])`, [[S.O_A, S.O_NULL, S.O_B, S.LIVE_A].filter(Boolean)]);
    // Leave the fixture as built: every constraint validated again.
    for (const [table, conname] of FKS) await q(`ALTER TABLE "${table}" VALIDATE CONSTRAINT "${conname}"`);
  } finally { await closeDb(); }
});

// Column list for an in-transaction copy of an attendance row (id, employeeId, date replaced).
const ATT_COLS = { list: '', select: '' };
before(async () => {
  const cols = (await q(`SELECT attname AS n FROM pg_attribute WHERE attrelid = '"attendance_records"'::regclass AND attnum > 0 AND NOT attisdropped ORDER BY attnum`)).map((r) => r.n);
  ATT_COLS.list = cols.map((c) => `"${c}"`).join(', ');
  ATT_COLS.select = cols.map((c) => (c === 'id' ? '$2' : c === 'employeeId' ? '$3' : c === 'date' ? '$4::date' : `"${c}"`)).join(', ');
});

const exists = async (table, id) => !!(await one(`SELECT 1 AS x FROM "${table}" WHERE id = $1`, [id]));
const hardDelete = async (id, token) => api('DELETE', `/recycle-bin/EMPLOYEE/${id}`, { token: token ?? await A(), body: { reason: 'doc100 synthetic' } });

// ── F-2 / F-3 ───────────────────────────────────────────────────────────────

secTest('D100-F2-HISTORY-01', { area: 'recycle-bin', sec: ['DOC100-F2', 'DOC100-F3'], title: 'permanent deletion of an employee with attendance, a contract or a (soft-deleted) financial record is refused with 409; nothing is removed' }, async () => {
  await seed();
  for (const [label, id, table, child] of [
    ['attendance', S.E_ATT, 'attendance_records', p2id('D100_AT_E_ATT')],
    ['contract', S.E_CON, 'employment_contracts', p2id('D100_C_E_CON')],
    ['financial', S.E_FIN, 'financial_records', p2id('D100_FR_E_FIN')],
  ]) {
    const r = await hardDelete(id);
    violation('HISTORY_PROTECTED', r.status === 409 && codeOf(r) === 'EMPLOYEE.PERMANENT_DELETE_PROTECTED_HISTORY', `${label}: ${status(r)}`);
    violation('NO_SQL_DETAIL', noSqlLeak(r), `${label}: database detail in the response`);
    violation('NOTHING_REMOVED', await exists('employees', id) && await exists(table, child), `${label}: employee or ${table} row removed`);
  }
  const prev = await api('GET', `/recycle-bin/EMPLOYEE/${S.E_ATT}/preview-hard-delete`, { token: await A() });
  violation('PREVIEW_BLOCKED', ok(prev) && JSON.stringify(prev.body).includes('blocked'), `preview: ${status(prev)} ${JSON.stringify(prev.body).slice(0, 200)}`);
});

secTest('D100-F2-NOHISTORY-01', { area: 'recycle-bin', sec: ['DOC100-F2'], title: 'positive control: an employee without historical records can still be permanently deleted' }, async () => {
  await seed();
  const r = await hardDelete(S.E_FREE);
  assertOk(r, 'hard delete of an employee without history');
  violation('DELETED', !(await exists('employees', S.E_FREE)), 'employee still present after a successful permanent delete');
});

secTest('D100-F3-FK-409-01', { area: 'recycle-bin', sec: ['DOC100-F3'], title: 'a delete refused by an ON DELETE RESTRICT foreign key (an appointment) is HTTP 409 GENERIC.REFERENCED_RECORDS without database detail' }, async () => {
  await seed();
  const r = await hardDelete(S.E_APPT);
  violation('FK_IS_409', r.status === 409 && codeOf(r) === 'GENERIC.REFERENCED_RECORDS', status(r));
  violation('NO_SQL_DETAIL', noSqlLeak(r), 'database detail in the response');
  violation('NOTHING_REMOVED', await exists('employees', S.E_APPT) && await exists('appointments', p2id('D100_APPT')), 'employee or appointment removed');
});

secTest('D100-F2-RACE-ATTENDANCE-01', { area: 'recycle-bin', sec: ['DOC100-F2'], title: 'concurrency: attendance inserted (uncommitted) before the permanent delete — the delete waits on the employee row, then refuses; the attendance survives' }, async () => {
  await seed();
  const recId = p2id('D100_RACE_AT');
  const tx = await txClient();
  let pending;
  try {
    // A copy of a fixture attendance row for the subject, in the open transaction.
    await tx.query(`INSERT INTO attendance_records (${ATT_COLS.list}) SELECT ${ATT_COLS.select} FROM attendance_records WHERE id = $1`, [ids.AT_A1, recId, S.E_RACE, '2042-04-01']);
    pending = hardDelete(S.E_RACE);
    const parked = await tx.waitForWaiter(15_000);
    need(parked, 'the permanent delete did not wait on the employee row');
    await tx.commit();
  } catch (e) { await tx.rollback(); throw e; }
  const r = await pending;
  violation('RACE_REFUSED', r.status === 409 && codeOf(r) === 'EMPLOYEE.PERMANENT_DELETE_PROTECTED_HISTORY', status(r));
  violation('ATTENDANCE_KEPT', await exists('attendance_records', recId) && await exists('employees', S.E_RACE), 'the concurrently created attendance (or the employee) was removed');
  created.attendance.push(recId);
});

secTest('D100-F2-RACE-FINANCE-01', { area: 'finance', sec: ['DOC100-F2'], title: 'concurrency: a financial record created while the employee is being deleted waits, then is refused (no financial record of a missing employee)' }, async () => {
  await seed();
  const tx = await txClient();
  let pending;
  try {
    await tx.query(`SELECT 1 FROM employees WHERE id = $1 FOR UPDATE`, [S.E_FINRACE]);
    await tx.query(`DELETE FROM employees WHERE id = $1`, [S.E_FINRACE]);
    pending = api('POST', '/finance', { token: await A_FIN(), body: { entityType: 'EMPLOYEE', entityId: S.E_FINRACE, transactionDate: '2042-02-03', transactionType: 'Cash Advance', companyDisbursedAmount: 5, currency: 'EUR' } });
    const early = await Promise.race([pending.then((r) => r), tx.waitForWaiter(15_000).then(() => null)]);
    need(!early, `the finance write did not wait on the employee row (${early ? `${status(early)} ${JSON.stringify(early.body).slice(0, 300)}` : ''})`);
    await tx.commit();
  } catch (e) { await tx.rollback(); throw e; }
  const r = await pending;
  const n = (await one(`SELECT count(*)::int n FROM financial_records WHERE "entityType" = 'EMPLOYEE' AND "entityId" = $1`, [S.E_FINRACE])).n;
  violation('NO_ORPHAN_FINANCE', r.status === 404 && n === 0, `${status(r)}, financial records of the deleted employee: ${n}`);
  violation('NOT_500', r.status < 500, status(r));
});

secTest('D100-F2-CLEANUP-01', { area: 'recycle-bin', sec: ['DOC100-F2'], title: 'System Admin database cleanup is refused (409) while employees with historical records exist; nothing is deleted' }, async () => {
  await seed();
  const count = async () => (await one(`SELECT (SELECT count(*) FROM employees)::int e, (SELECT count(*) FROM attendance_records)::int a, (SELECT count(*) FROM applicants)::int ap, (SELECT count(*) FROM documents)::int d`));
  const before0 = await count();
  need(before0.a > 0, 'fixture has no attendance');
  const r = await api('POST', '/recycle-bin/cleanup/execute', { token: await PLAT(), body: { confirmPhrase: 'CLEAN DATABASE' } });
  const after0 = await count();
  violation('CLEANUP_REFUSED', r.status === 409 && codeOf(r) === 'RECYCLE_BIN.CLEANUP_PROTECTED_HISTORY', status(r));
  violation('NOTHING_DELETED', JSON.stringify(before0) === JSON.stringify(after0), `before ${JSON.stringify(before0)} after ${JSON.stringify(after0)}`);
});

// ── F-4 reports ─────────────────────────────────────────────────────────────

const REPORT = { dataSource: 'attendance', columns: [{ columnName: 'id', displayName: 'ID' }, { columnName: 'date', displayName: 'Date' }, { columnName: 'workingHours', displayName: 'Hours' }],
  filters: [{ fieldName: 'date', operator: 'between', value: '2042-03-01', value2: '2042-03-31', valueType: 'date' }] };
const EXPORT_EXCEL = 'excel';
const preview = async (token) => api('POST', '/reports/preview', { token, body: REPORT });
const rowIds = (r) => (payloadOf(r)?.rows ?? []).map((x) => x.id);

secTest('D100-F4-REPORT-TENANT-01', { area: 'reports', sec: ['DOC100-F4'], title: 'attendance report (tenant A): orphans excluded from rows and totals; only tenant A\'s stamped orphan in the separate summary; no unstamped or foreign orphan' }, async () => {
  await seed();
  const r = await preview(await A());
  assertOk(r, 'tenant A attendance preview');
  const p = payloadOf(r);
  const got = rowIds(r);
  violation('ORPHANS_EXCLUDED', !got.includes(S.O_A) && !got.includes(S.O_NULL) && !got.includes(S.O_B), `orphan rows in the report: ${got.join(',')}`);
  violation('LIVE_INCLUDED', got.includes(S.LIVE_A) && p.total === got.length, `live row missing or total ${p.total} ≠ rows ${got.length}`);
  const h = p.historicalOrphans;
  violation('SEPARATE_TOTALS', h && h.count === 1 && h.workingHours === 8 && typeof h.explanation === 'string', `historicalOrphans ${JSON.stringify(h)}`);
  violation('NO_UNOWNED_EXPOSURE', h && h.withoutTenantOwnership === undefined, 'unstamped-orphan figure exposed to a tenant user');
  const rb = await preview(await B());
  assertOk(rb, 'tenant B attendance preview');
  const hb = payloadOf(rb).historicalOrphans;
  violation('TENANT_ISOLATED', !rowIds(rb).includes(S.LIVE_A) && hb?.count === 1 && hb?.workingHours === 4, `tenant B: rows ${rowIds(rb).join(',')} orphans ${JSON.stringify(hb)}`);
});

secTest('D100-F4-REPORT-PLATFORM-01', { area: 'reports', sec: ['DOC100-F4'], title: 'attendance report (platform): every orphan counted separately, unstamped ones flagged; never in the rows' }, async () => {
  await seed();
  const r = await preview(await PLAT());
  assertOk(r, 'platform attendance preview');
  const p = payloadOf(r);
  const got = rowIds(r);
  violation('ORPHANS_EXCLUDED', ![S.O_A, S.O_NULL, S.O_B].some((x) => got.includes(x)), `orphan rows in the report: ${got.join(',')}`);
  const h = p.historicalOrphans;
  violation('ALL_ORPHANS_SEPARATE', h && h.count === 3 && h.workingHours === 18.5 && h.withoutTenantOwnership === 1, `historicalOrphans ${JSON.stringify(h)}`);
});

secTest('D100-F4-REPORT-EXPORT-01', { area: 'reports', sec: ['DOC100-F4'], title: 'attendance report export (Excel, tenant A): orphan rows absent, separate historical-orphan section present' }, async () => {
  await seed();
  const c = await api('POST', '/reports', { token: await A(), body: { name: 'D100 attendance export', ...REPORT } });
  assertOk(c, 'save report');
  const id = payloadOf(c)?.id;
  need(id, 'report id');
  const x = await api('POST', `/reports/${id}/export`, { token: await A(), body: { format: EXPORT_EXCEL } });
  const buf = x.buffer;
  violation('EXPORT_OK', ok(x) && buf.length > 0, status(x));
  const { backendRequire } = await import('../lib/paths.mjs');
  const ExcelJS = backendRequire('exceljs');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  const text = [];
  wb.worksheets[0].eachRow((row) => row.eachCell((cell) => text.push(String(cell.value ?? ''))));
  const all = text.join('\n');
  violation('ORPHANS_EXCLUDED', ![S.O_A, S.O_NULL, S.O_B].some((o) => all.includes(o)) && all.includes(S.LIVE_A), 'orphan id in the export, or the live row missing');
  violation('SEPARATE_SECTION', /historical orphan/i.test(all) && /1 attendance record/.test(all), 'no separate historical-orphan section in the export');
});

// ── F-5 payroll locks on orphan attendance attachments ──────────────────────

const editDoc = async (token, id) => api('PATCH', `/documents/${id}`, { token, body: { notes: `doc100 ${Date.now()}` } });
const docNotes = async (id) => (await one(`SELECT notes, "deletedAt" FROM documents WHERE id = $1`, [id]));
const locked = (r) => r.status === 400 && codeOf(r) === 'ATTENDANCE.PERIOD_LOCKED';

secTest('D100-F5-ORPHAN-LOCK-01', { area: 'attendance', sec: ['DOC100-F5'], title: 'an attachment of an orphan attendance record follows the tenant lock of the record\'s own stamp and date (locked: refused for tenant and platform users; unlocked: allowed)' }, async () => {
  await seed();
  const lk = await api('POST', '/attendance/locked-periods', { token: await A(), body: { year: 2042, month: 3, reason: 'doc100 synthetic close' } });
  assertOk(lk, 'tenant-wide lock 2042-03');
  const lockId = payloadOf(lk)?.id;
  created.locks.push(lockId);
  const before0 = await docNotes(S.D_O_A);
  const m = multipart({ entityType: 'ATTENDANCE', entityId: S.O_A, name: 'D100 upload to locked orphan', documentTypeId: ids.DOCTYPE_PASSPORT },
    { field: 'file', name: 'o.pdf', type: 'application/pdf', content: PDF('o') });
  const attempts = {
    tenant_edit: await editDoc(await A(), S.D_O_A),
    tenant_delete: await api('DELETE', `/documents/${S.D_O_A}`, { token: await A() }),
    tenant_archive: await api('POST', `/documents/${S.D_O_A}/archive`, { token: await A() }),
    tenant_upload: await api('POST', '/documents/upload', { token: await A(), raw: m.raw, headers: m.headers }),
    platform_edit: await editDoc(await PLAT(), S.D_O_A),
    platform_delete: await api('DELETE', `/documents/${S.D_O_A}`, { token: await PLAT() }),
  };
  for (const [k, r] of Object.entries(attempts)) violation('LOCK_ENFORCED', !ok(r) && r.status < 500, `${k}: ${status(r)}`);
  violation('LOCK_ENFORCED', locked(attempts.tenant_edit) && locked(attempts.platform_edit), `edit refusals: ${status(attempts.tenant_edit)} / ${status(attempts.platform_edit)}`);
  violation('UNCHANGED', JSON.stringify(await docNotes(S.D_O_A)) === JSON.stringify(before0), 'locked orphan attachment changed');
  const uploads = (await one(`SELECT count(*)::int n FROM documents WHERE name = 'D100 upload to locked orphan'`)).n;
  violation('NO_UPLOAD', uploads === 0, `${uploads} attachment(s) added to a locked orphan record`);

  assertOk(await api('DELETE', `/attendance/locked-periods/${lockId}`, { token: await A() }), 'unlock');
  const after0 = await editDoc(await A(), S.D_O_A);
  violation('UNLOCKED_ALLOWED', ok(after0), `unlocked period: ${status(after0)}`);
});

secTest('D100-F5-ORPHAN-LEGACY-LOCK-01', { area: 'attendance', sec: ['DOC100-F5'], title: 'a legacy global lock (no tenant, no employee) also protects a stamped orphan record\'s attachment' }, async () => {
  await seed();
  const id = p2id('D100_LEGACY_LOCK');
  await q(`INSERT INTO attendance_locked_periods (id, "employeeId", "tenantId", year, month, reason, "lockedById") VALUES ($1, NULL, NULL, 2042, 3, 'doc100 legacy', $2) ON CONFLICT (id) DO NOTHING`, [id, ids.U_A_SYSADMIN]);
  created.locks.push(id);
  try {
    const r = await editDoc(await A(), S.D_O_A);
    violation('LEGACY_LOCK_ENFORCED', locked(r), status(r));
  } finally { await q(`DELETE FROM attendance_locked_periods WHERE id = $1`, [id]); }
});

secTest('D100-F5-ORPHAN-UNOWNED-01', { area: 'attendance', sec: ['DOC100-F5', 'DOC100-F4'], title: 'an attachment of an orphan record without a tenant stamp: invisible to tenant users, fails closed (409) for the platform, never changed' }, async () => {
  await seed();
  const before0 = await docNotes(S.D_O_NULL);
  const t = await editDoc(await A(), S.D_O_NULL);
  violation('NOT_EXPOSED', !ok(t) && t.status < 500, `tenant user: ${status(t)}`);
  const tr = await api('GET', `/documents/${S.D_O_NULL}`, { token: await A() });
  violation('NOT_EXPOSED', !ok(tr) || !containsId(tr.body, S.D_O_NULL), `tenant read: ${status(tr)}`);
  const p = await editDoc(await PLAT(), S.D_O_NULL);
  violation('FAIL_CLOSED', p.status === 409 && codeOf(p) === 'ATTENDANCE.HISTORICAL_RECORD_LOCK_UNVERIFIABLE', `platform: ${status(p)}`);
  violation('UNCHANGED', JSON.stringify(await docNotes(S.D_O_NULL)) === JSON.stringify(before0), 'unowned orphan attachment changed');
});

secTest('D100-F5-ORPHAN-CROSS-01', { area: 'attendance', sec: ['DOC100-F5'], title: 'cross-tenant: tenant B cannot touch tenant A\'s orphan attachment or record; attendance API on an orphan record fails closed' }, async () => {
  await seed();
  const before0 = await docNotes(S.D_O_A);
  for (const [k, r] of Object.entries({
    b_edit: await editDoc(await B(), S.D_O_A),
    b_delete: await api('DELETE', `/documents/${S.D_O_A}`, { token: await B() }),
    a_record_edit: await api('PATCH', `/attendance/${S.O_A}`, { token: await A(), body: { notes: 'doc100' } }),
    a_record_delete: await api('DELETE', `/attendance/${S.O_A}`, { token: await A() }),
    a_attachment_via_attendance: await api('DELETE', `/attendance/${S.O_A}/attachments/${S.D_O_A}`, { token: await A() }),
  })) violation('REFUSED', !ok(r) && r.status < 500, `${k}: ${status(r)}`);
  violation('UNCHANGED', JSON.stringify(await docNotes(S.D_O_A)) === JSON.stringify(before0) && await exists('attendance_records', S.O_A), 'orphan record or attachment changed');
});

// ── F-6 workflow ────────────────────────────────────────────────────────────

const boardCards = (r) => (payloadOf(r)?.columns ?? []).flatMap((c) => c.candidates ?? []);

secTest('D100-F6-BOARD-01', { area: 'workflow', sec: ['DOC100-F6'], title: 'workflow board: a card of a missing candidate is hidden from tenant users and shown to the platform labelled, without a profile link' }, async () => {
  await seed();
  const t = await api('GET', `/workflows/${ids.WF_A_FREE}/board`, { token: await A() });
  assertOk(t, 'tenant board');
  violation('NOT_EXPOSED', !boardCards(t).some((c) => c.progressId === S.CSP), 'orphan card shown to a tenant user');
  const p = await api('GET', `/workflows/${ids.WF_A_FREE}/board`, { token: await PLAT() });
  assertOk(p, 'platform board');
  const card = boardCards(p).find((c) => c.progressId === S.CSP);
  violation('LABELLED', card && card.personMissing === true && card.personLabel === 'DELETED_CANDIDATE' && card.profileLink === null && card.candidate === null, `platform card ${JSON.stringify(card)}`);
  const d = await api('GET', `/workflows/stages/${ids.WF_A_FREE_S1}/details`, { token: await PLAT() });
  assertOk(d, 'platform stage details');
  const person = (payloadOf(d)?.people ?? []).find((x) => x.progressId === S.CSP);
  violation('NO_BROKEN_LINK', person && person.personMissing === true && person.profileLink === null, `stage-details entry ${JSON.stringify(person)}`);
});

secTest('D100-F6-MUTATION-01', { area: 'workflow', sec: ['DOC100-F6'], title: 'person-dependent workflow operations on a missing candidate / employee: 409 WORKFLOW.PERSON_MISSING for the platform, not found for tenants, never 500; nothing written' }, async () => {
  await seed();
  const snap = async () => JSON.stringify(await q(`SELECT id, status, "updatedAt" FROM candidate_stage_progress WHERE "assignmentId" = $1 ORDER BY id`, [S.CWA]))
    + JSON.stringify(await q(`SELECT count(*)::int n FROM employee_stage_approvals WHERE "employeeId" = $1`, [S.MISSING_E1]))
    + JSON.stringify(await q(`SELECT id FROM candidate_workflow_assignments WHERE id = $1`, [S.CWA]))
    + JSON.stringify(await q(`SELECT id FROM employee_workflow_assignments WHERE id = $1`, [S.EWA]));
  const before0 = await snap();
  const ops = (tok) => [
    ['advance', () => api('POST', `/workflows/assignments/${S.CWA}/advance`, { token: tok, body: { stageId: ids.WF_A_FREE_S2 } })],
    ['complete', () => api('POST', `/workflows/progress/${S.CSP}/complete`, { token: tok })],
    ['note', () => api('POST', `/workflows/progress/${S.CSP}/notes`, { token: tok, body: { content: 'doc100 note' } })],
    ['approve_progress', () => api('POST', `/workflows/progress/${S.CSP}/approve`, { token: tok, body: { decision: 'APPROVED' } })],
    ['remove_candidate_assignment', () => api('DELETE', `/workflows/candidate/${S.MISSING_C1}/assignments/${S.CWA}`, { token: tok })],
    ['approve_employee_stage', () => api('POST', `/workflows/employee/${S.MISSING_E1}/stages/${ids.WF_A_S1}/approve`, { token: tok, body: { notes: 'doc100' } })],
    ['remove_employee_workflow', () => api('DELETE', `/workflows/employee/${S.MISSING_E1}/assignments/${ids.WF_A}`, { token: tok })],
  ];
  for (const [k, f] of ops(await PLAT())) {
    const r = await f();
    violation('BUSINESS_ERROR', r.status === 409 && codeOf(r) === 'WORKFLOW.PERSON_MISSING', `platform ${k}: ${status(r)}`);
  }
  for (const [k, f] of ops(await A())) {
    const r = await f();
    violation('NOT_EXPOSED', !ok(r) && r.status < 500 && codeOf(r) !== 'WORKFLOW.PERSON_MISSING', `tenant ${k}: ${status(r)}`);
  }
  violation('NOTHING_WRITTEN', (await snap()) === before0, 'an orphan workflow row was written or removed');
});
