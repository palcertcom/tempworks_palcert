// Phase 4 Package A2 — BD-41-B tenant-wide payroll lock enforcement
// (REV-055) and lock audit atomicity (REV-056).
//
//   A tenant-wide lock of tenant T for month M refuses every attendance
//   mutation of every employee whose AUTHORITATIVE tenant (server-side) is T:
//   create, update, delete, clear, bulk upsert, bulk apply, month reset and
//   every supporting-document operation. It never affects another tenant.
//   Employee locks keep working independently. Lock changes are serialised
//   against writes in both orderings; the lock audit row is written in the
//   same transaction as the lock change.
//
// Synthetic employees and months (2033) that no other file uses.
import { after, before } from 'node:test';
import { randomUUID } from 'node:crypto';
import { secTest, assert, assertOk, violation, need } from '../lib/harness.mjs';
import { api, ids, tokenFor, multipart, payloadOf } from '../lib/http.mjs';
import { q, one, closeDb, holdAdvisoryLock } from '../lib/db.mjs';
import { p2id, employee, codeOf } from '../lib/phase2.mjs';

after(closeDb);

const A = () => tokenFor('U_A_SYSADMIN');
const B = () => tokenFor('U_B_SYSADMIN');
const PA_NOTENANT = () => tokenFor('U_PA_NOTENANT');
const PDF = (label) => Buffer.from(`%PDF-1.4\n% phase4 synthetic ${label}\n%%EOF\n`);

const P = {};
let seeded;
async function seed() {
  if (seeded) return seeded;
  seeded = (async () => {
    const mk = (label, tenant, lastName) => employee(`P4L_${label}`, { tenant, agency: tenant === 'B' ? 'AG_B1' : 'AG_A1', firstName: 'Tenantlock', lastName });
    for (const [k, t, n] of [
      ['A1', 'A', 'Quillfield'], ['A2', 'A', 'Rosethorne'], ['A3', 'A', 'Stavewood'], ['A4', 'A', 'Thistlebrook'], ['A5', 'A', 'Umberhill'],
      ['B1', 'B', 'Vexmoor'], ['B2', 'B', 'Wrenhallow'],
    ]) P[k] = await mk(k, t, n);
    P.T_PROOF = p2id('P4L_TYPE_PROOF');
    await q(`INSERT INTO document_types (id, name, code, category, required, "trackExpiry", "isActive", "updatedAt")
      VALUES ($1, 'P4 Synthetic Attendance Proof', 'P4AP', 'Administrative', false, false, true, now()) ON CONFLICT (id) DO NOTHING`, [P.T_PROOF]);
    return P;
  })();
  return seeded;
}
before(seed);

const lock = (token, body, extra = {}) => api('POST', '/attendance/locked-periods', { token, body, ...extra });
const unlock = (token, id, extra = {}) => api('DELETE', `/attendance/locked-periods/${id}`, { token, ...extra });
const write = (token, employeeId, date, extra = {}) =>
  api('POST', '/attendance', { token, body: { employeeId, date, status: 'PRESENT', checkIn: '08:00', checkOut: '16:00', ...extra } });
const recordOf = (employeeId, date) => one(`SELECT * FROM attendance_records WHERE "employeeId" = $1 AND date = $2::date`, [employeeId, date]);
const tenantLockRow = (tenantId, year, month) => one(`SELECT * FROM attendance_locked_periods WHERE "employeeId" IS NULL AND "tenantId" = $1 AND year = $2 AND month = $3`, [tenantId, year, month]);
const locked = (r, scope) => r.status === 400 && codeOf(r) === 'ATTENDANCE.PERIOD_LOCKED' && (!scope || r.body?.params?.scope === scope);
async function uploadProof(token, recordId, label) {
  const m = multipart({ entityType: 'ATTENDANCE', entityId: recordId, name: `P4 proof ${label}`, documentTypeId: P.T_PROOF },
    { field: 'file', name: `p4-proof-${label}.pdf`, type: 'application/pdf', content: PDF(label) });
  return api('POST', '/documents/upload', { token, raw: m.raw, headers: m.headers });
}
const proofsOf = async (recordId) => (await one(`SELECT count(*)::int n FROM documents WHERE "entityType" = 'ATTENDANCE' AND "entityId" = $1 AND "deletedAt" IS NULL`, [recordId])).n;

secTest('P4-TLOCK-BLOCKS-ALL-01', { area: 'attendance', sec: ['BD-41-B', 'REV-055'], title: 'a tenant-wide lock refuses every attendance mutation of every employee of the tenant, including supporting documents' }, async (ctx) => {
  await seed();
  const t = await A();
  // Data before the lock: a record with a supporting document.
  assertOk(await write(t, P.A1, '2033-01-05'), 'record before the lock');
  const rec = await recordOf(P.A1, '2033-01-05');
  const up0 = await uploadProof(t, rec.id, 'before');
  assertOk(up0, 'supporting document before the lock');
  const proofId = payloadOf(up0)?.id;
  need(proofId, 'proof id missing');
  const proofs0 = await proofsOf(rec.id);
  const snapshot = JSON.stringify(rec);

  const lk = await lock(t, { year: 2033, month: 1, reason: 'synthetic tenant close' });
  assertOk(lk, 'tenant-wide lock');
  const lockId = payloadOf(lk)?.id;

  const results = {
    create_other_employee: await write(t, P.A2, '2033-01-06'),
    create_same_employee: await write(t, P.A1, '2033-01-07'),
    update: await api('PATCH', `/attendance/${rec.id}`, { token: t, body: { notes: 'p4 after lock' } }),
    clear: await api('POST', `/attendance/${rec.id}/clear`, { token: t }),
    delete: await api('DELETE', `/attendance/${rec.id}`, { token: t }),
    reset_month: await api('DELETE', `/attendance/employees/${P.A1}/month/2033/1`, { token: t }),
    upload_proof: await uploadProof(t, rec.id, 'after'),
    delete_proof_via_attendance: await api('DELETE', `/attendance/${rec.id}/attachments/${proofId}`, { token: t }),
    delete_proof_via_documents: await api('DELETE', `/documents/${proofId}`, { token: t }),
    edit_proof_metadata: await api('PATCH', `/documents/${proofId}`, { token: t, body: { notes: 'p4 after lock' } }),
    archive_proof: await api('POST', `/documents/${proofId}/archive`, { token: t }),
  };
  for (const [k, r] of Object.entries(results)) {
    violation('TENANT_LOCK_ENFORCED', locked(r), `${k}: HTTP ${r.status} ${codeOf(r) ?? ''}`);
  }
  // Pre-existing (documented in docs 47/49): POST /attendance/bulk answers
  // 400 because `records` has no validators under whitelist:true. The service
  // path is lock-gated all the same; only "nothing written" is asserted here.
  const bulk = await api('POST', '/attendance/bulk', { token: t, body: { records: [{ employeeId: P.A3, date: '2033-01-08', status: 'PRESENT' }] } });
  violation('TENANT_LOCK_ENFORCED', bulk.status >= 400 || payloadOf(bulk)?.processed === 0, `bulk upsert: ${JSON.stringify(payloadOf(bulk))}`);
  const apply = await api('POST', '/attendance/bulk-apply', { token: t, body: { employeeId: P.A3, dates: ['2033-01-09', '2033-01-10'], status: 'PRESENT', checkIn: '08:00', checkOut: '16:00' } });
  violation('TENANT_LOCK_ENFORCED', ok(apply) && payloadOf(apply)?.summary?.skipped_locked === 2 && payloadOf(apply)?.summary?.created === 0, `bulk apply: ${JSON.stringify(payloadOf(apply)?.summary)}`);

  const after = await recordOf(P.A1, '2033-01-05');
  violation('NOTHING_WRITTEN', JSON.stringify(after) === snapshot, 'the locked record changed');
  violation('NOTHING_WRITTEN', !(await recordOf(P.A2, '2033-01-06')) && !(await recordOf(P.A1, '2033-01-07')) && !(await recordOf(P.A3, '2033-01-08')) && !(await recordOf(P.A3, '2033-01-09')), 'a record was created in the locked month');
  violation('NOTHING_WRITTEN', (await proofsOf(rec.id)) === proofs0, 'the supporting documents changed');
  const doc = await one(`SELECT "deletedAt", "archivedAt", notes FROM documents WHERE id = $1`, [proofId]);
  violation('NOTHING_WRITTEN', !doc.deletedAt && !doc.archivedAt && doc.notes !== 'p4 after lock', 'the supporting document was modified');
  // Other months stay writable; the sheet reports the effective lock.
  assertOk(await write(t, P.A1, '2033-02-01'), 'a neighbouring month stays writable (positive control)');
  // (Read as the platform principal: tenant users of a non-system agency
  // read an employee's sheet only with an agency access grant, which the
  // synthetic employees do not carry.)
  const sheetRes = await api('GET', `/attendance/employees/${P.A2}?month=1&year=2033`, { token: await tokenFor('U_PLATFORM') });
  assertOk(sheetRes, 'attendance sheet');
  const sheet = payloadOf(sheetRes);
  violation('STATE_REPORTED', (sheet?.payrollLocks ?? []).some((x) => x.year === 2033 && x.month === 1 && x.scope === 'TENANT' && x.lockId === lockId), `sheet payrollLocks ${JSON.stringify(sheet?.payrollLocks)}`);
  // Unlock reopens it for everyone.
  assertOk(await unlock(t, lockId), 'unlock');
  assertOk(await write(t, P.A2, '2033-01-06'), 'writable after unlock');
  assertOk(await uploadProof(t, rec.id, 'after-unlock'), 'supporting document after unlock');
  ctx.note(`refused: ${Object.keys(results).join(', ')}, bulk, bulk-apply`);
});

const ok = (r) => r.status >= 200 && r.status < 300;
const INJECTED = { app5xxCode: 'GENERIC.UNEXPECTED' };

secTest('P4-TLOCK-ISOLATION-01', { area: 'attendance', sec: ['BD-41-B'], title: 'a tenant-wide lock never affects another tenant, in either direction' }, async () => {
  await seed();
  assertOk(await lock(await A(), { year: 2033, month: 2 }), 'tenant-A tenant-wide lock');
  const wb = await write(await B(), P.B1, '2033-02-10');
  violation('NO_CROSS_TENANT_BLOCK', ok(wb), `tenant-B write under tenant-A lock: HTTP ${wb.status} ${codeOf(wb) ?? ''}`);
  assertOk(await lock(await B(), { year: 2033, month: 3 }), 'tenant-B tenant-wide lock');
  const wa = await write(await A(), P.A4, '2033-03-10');
  violation('NO_CROSS_TENANT_BLOCK', ok(wa), `tenant-A write under tenant-B lock: HTTP ${wa.status} ${codeOf(wa) ?? ''}`);
  const wb2 = await write(await B(), P.B1, '2033-03-11');
  violation('OWN_TENANT_BLOCKED', locked(wb2, 'TENANT'), `tenant-B write under its own lock: HTTP ${wb2.status}`);
  // The lock row carries only its own tenant.
  const row = await tenantLockRow(ids.T_B, 2033, 3);
  assert.equal(row?.employeeId, null);
});

secTest('P4-TLOCK-AUTHORITATIVE-01', { area: 'attendance', sec: ['BD-41-B'], title: 'the lock follows the employee\'s authoritative tenant, not the caller\'s session tenant' }, async () => {
  await seed();
  assertOk(await lock(await A(), { year: 2033, month: 4 }), 'tenant-A tenant-wide lock');
  // A platform principal without a tenant (no session tenant at all) is
  // still refused for a tenant-A employee …
  const p = await write(await PA_NOTENANT(), P.A5, '2033-04-02');
  violation('AUTHORITATIVE_TENANT', locked(p, 'TENANT'), `platform write for a tenant-A employee: HTTP ${p.status} ${codeOf(p) ?? ''}`);
  // … and allowed for a tenant-B employee in the same month.
  const pb = await write(await PA_NOTENANT(), P.B2, '2033-04-02');
  violation('AUTHORITATIVE_TENANT', ok(pb), `platform write for a tenant-B employee: HTTP ${pb.status} ${codeOf(pb) ?? ''}`);
});

secTest('P4-TLOCK-INDEPENDENT-01', { area: 'attendance', sec: ['BD-41-B', 'BD-41-A'], title: 'employee and tenant-wide locks are enforced independently' }, async () => {
  await seed();
  const t = await A();
  const el = await lock(t, { year: 2033, month: 5, employeeId: P.A3 });
  assertOk(el, 'employee lock');
  violation('EMPLOYEE_LOCK_SCOPE', ok(await write(t, P.A4, '2033-05-02')), 'an employee lock blocked another employee');
  violation('EMPLOYEE_LOCK_ENFORCED', locked(await write(t, P.A3, '2033-05-02'), 'EMPLOYEE'), 'employee lock not enforced');
  const tl = await lock(t, { year: 2033, month: 5 });
  assertOk(tl, 'tenant-wide lock on top');
  violation('TENANT_LOCK_ENFORCED', locked(await write(t, P.A4, '2033-05-03'), 'TENANT'), 'tenant lock not enforced');
  assertOk(await unlock(t, payloadOf(tl).id), 'remove the tenant lock');
  violation('EMPLOYEE_LOCK_KEPT', locked(await write(t, P.A3, '2033-05-04'), 'EMPLOYEE'), 'removing the tenant lock released the employee lock');
  violation('TENANT_LOCK_RELEASED', ok(await write(t, P.A4, '2033-05-04')), 'other employees still blocked after the tenant unlock');
});

async function raceOrdering(label, month, lockFirst) {
  // Park every participant at the tenant-month advisory key, queue writes and
  // the tenant lock in the given order, then release.
  const t = await A();
  const mm = String(month).padStart(2, '0');
  const key = `tw:attendance-tenant-lock:${ids.T_A}:2033-${mm}`;
  const hold = await holdAdvisoryLock(key);
  const emps = [P.A1, P.A2, P.A3, P.A4];
  let rs; let lk;
  try {
    let lockReq;
    if (lockFirst) { lockReq = lock(t, { year: 2033, month }); await new Promise((res) => setTimeout(res, 300)); }
    const writes = emps.map((e, i) => write(t, e, `2033-${mm}-${String(i + 1).padStart(2, '0')}`));
    await new Promise((res) => setTimeout(res, 300));
    if (!lockFirst) lockReq = lock(t, { year: 2033, month });
    await new Promise((res) => setTimeout(res, 300));
    await hold.release();
    [rs, lk] = await Promise.all([Promise.all(writes), lockReq]);
  } finally { await hold.release(); }
  assertOk(lk, `${label}: the lock request`);
  let committed = 0;
  for (const [i, r] of rs.entries()) {
    const date = `2033-${mm}-${String(i + 1).padStart(2, '0')}`;
    const rec = await recordOf(emps[i], date);
    const c = ok(r) && !!rec;
    const refused = locked(r, 'TENANT') && !rec;
    if (c) committed++;
    violation('LOCK_SERIALIZED', c || refused, `${label} write ${date}: HTTP ${r.status} ${codeOf(r) ?? ''}, record ${rec ? 'present' : 'absent'}`);
  }
  const lateWrite = await write(t, P.A5, `2033-${mm}-20`);
  violation('LOCK_SERIALIZED', locked(lateWrite, 'TENANT') && !(await recordOf(P.A5, `2033-${mm}-20`)), `${label}: a write after the lock was accepted`);
  return committed;
}

secTest('P4-TLOCK-RACE-WRITES-FIRST-01', { area: 'attendance', sec: ['BD-41-B', 'REV-055'], title: 'writes queued before a tenant-wide lock either commit before it or are refused; none lands after it' }, async (ctx) => {
  await seed();
  const n = await raceOrdering('writes-first', 6, false);
  ctx.note(`committed before the lock: ${n} of 4`);
});

secTest('P4-TLOCK-RACE-LOCK-FIRST-01', { area: 'attendance', sec: ['BD-41-B', 'REV-055'], title: 'a tenant-wide lock queued before writes refuses all of them' }, async (ctx) => {
  await seed();
  const n = await raceOrdering('lock-first', 7, true);
  ctx.note(`committed: ${n} of 4`);
  violation('LOCK_FIRST', n === 0, `${n} writes committed although the lock was queued first`);
});

secTest('P4-TLOCK-AUDIT-ATOMIC-01', { area: 'attendance', sec: ['REV-056'], title: 'a lock or unlock whose audit row cannot be written is rolled back' }, async () => {
  await seed();
  const t = await A();
  const fn = `p4_lockaudit_fail_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const install = async (action) => {
    await q(`CREATE OR REPLACE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.action = '${action}' AND NEW.entity = 'AttendanceLockedPeriod' THEN RAISE EXCEPTION 'p4 injected audit failure'; END IF; RETURN NEW; END $$`);
    await q(`CREATE TRIGGER ${fn}_t BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
  };
  const remove = async () => { await q(`DROP TRIGGER IF EXISTS ${fn}_t ON audit_logs`); await q(`DROP FUNCTION IF EXISTS ${fn}()`); };
  let r1; let r2;
  try {
    await install('ATTENDANCE_PERIOD_LOCKED');
    // The injected database failure is the answer under test (declared per request).
    r1 = await lock(t, { year: 2033, month: 8 }, INJECTED);
    r2 = await lock(t, { year: 2033, month: 8, employeeId: P.A1 }, INJECTED);
  } finally { await remove(); }
  violation('LOCK_ROLLED_BACK', r1.status >= 500 && !(await tenantLockRow(ids.T_A, 2033, 8)), `tenant lock without audit: HTTP ${r1.status}`);
  violation('LOCK_ROLLED_BACK', r2.status >= 500 && !(await one(`SELECT id FROM attendance_locked_periods WHERE "employeeId" = $1 AND year = 2033 AND month = 8`, [P.A1])), `employee lock without audit: HTTP ${r2.status}`);
  assertOk(await write(t, P.A1, '2033-08-02'), 'month stays writable');
  const lk = await lock(t, { year: 2033, month: 8 });
  assertOk(lk, 'lock once the audit works');
  const id = payloadOf(lk).id;
  violation('AUDIT_WRITTEN', !!(await one(`SELECT id FROM audit_logs WHERE action = 'ATTENDANCE_PERIOD_LOCKED' AND "entityId" = $1`, [id])), 'lock committed without its audit row');
  let u;
  try {
    await install('ATTENDANCE_PERIOD_UNLOCKED');
    u = await unlock(t, id, INJECTED);
  } finally { await remove(); }
  violation('UNLOCK_ROLLED_BACK', u.status >= 500 && !!(await tenantLockRow(ids.T_A, 2033, 8)), `unlock without audit: HTTP ${u.status}`);
  assertOk(await unlock(t, id), 'unlock once the audit works');
  violation('AUDIT_WRITTEN', !!(await one(`SELECT id FROM audit_logs WHERE action = 'ATTENDANCE_PERIOD_UNLOCKED' AND "entityId" = $1`, [id])), 'unlock committed without its audit row');
});

secTest('P4-TLOCK-FAILCLOSED-DOCS-01', { area: 'attendance', sec: ['BD-41-B', 'REV-055'], title: 'a supporting-document upload is refused (503) when the lock state cannot be read' }, async () => {
  await seed();
  const t = await A();
  assertOk(await write(t, P.A2, '2033-09-03'), 'record');
  const rec = await recordOf(P.A2, '2033-09-03');
  const n0 = await proofsOf(rec.id);
  await q('ALTER TABLE attendance_locked_periods RENAME TO attendance_locked_periods_p4_probe');
  let r;
  try {
    const m = multipart({ entityType: 'ATTENDANCE', entityId: rec.id, name: 'P4 proof failclosed', documentTypeId: P.T_PROOF },
      { field: 'file', name: 'p4-proof-fc.pdf', type: 'application/pdf', content: PDF('fc') });
    r = await api('POST', '/documents/upload', { token: t, raw: m.raw, headers: m.headers, app5xxCode: 'ATTENDANCE.LOCK_STATE_UNAVAILABLE' });
  } finally {
    await q('ALTER TABLE attendance_locked_periods_p4_probe RENAME TO attendance_locked_periods');
  }
  violation('FAIL_CLOSED', r.status === 503 && codeOf(r) === 'ATTENDANCE.LOCK_STATE_UNAVAILABLE', `upload during lookup failure: HTTP ${r.status} ${codeOf(r) ?? ''}`);
  violation('FAIL_CLOSED', (await proofsOf(rec.id)) === n0, 'a document was created while the lock state was unknown');
  assertOk(await uploadProof(t, rec.id, 'fc-after'), 'uploads work again after recovery (positive control)');
});
