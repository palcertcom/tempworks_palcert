// Phase 3 Package A — SEC-35 tenant-isolated payroll locks (BD-41-A).
//
// Production mode (tenant pilot OFF). Every test uses its own synthetic
// employees (invented names) and its own months, so the file does not depend
// on, or disturb, the attendance rows other files use.
//
//   isolation       a tenant cannot lock, list, remove or be blocked by
//                   another tenant's locks; lock identity is not disclosed
//   functionality   own locks protect every attendance write path; several
//                   employees of one tenant and both tenants lock the same
//                   month independently; duplicates are refused
//   concurrency     parallel lock requests; writes racing a lock; a
//                   membership revoked while a write waits
//   fail closed     a lock lookup failure refuses the write
//   legacy rows     unstamped, conflicting and legacy-global rows are
//                   enforced / shown / removable without being attributed
//   platform        an authorized platform principal keeps working
//   audit           actor and tenant on lock / unlock audit rows
import { after, before } from 'node:test';
import { randomUUID } from 'node:crypto';
import { secTest, assert, assertOk, violation, need } from '../lib/harness.mjs';
import { api, ids, tokenFor, login, listOf, payloadOf } from '../lib/http.mjs';
import { q, one, closeDb, holdAdvisoryLock } from '../lib/db.mjs';
import { employee, codeOf } from '../lib/phase2.mjs';

after(closeDb);

const A = () => tokenFor('U_A_SYSADMIN');
const B = () => tokenFor('U_B_SYSADMIN');
const PLATFORM = () => tokenFor('U_PLATFORM');           // PlatformAdmin SUPER
const PA_NOTENANT = () => tokenFor('U_PA_NOTENANT');     // PlatformAdmin OPERATOR, no tenant

const P = {};
let seeded;
async function seed() {
  if (seeded) return seeded;
  seeded = (async () => {
    const mk = (label, tenant, lastName) => employee(`P3L_${label}`, { tenant, agency: tenant === 'B' ? 'AG_B1' : 'AG_A1', firstName: 'Paylock', lastName });
    for (const [k, t, n] of [
      ['A1', 'A', 'Alderwick'], ['A2', 'A', 'Brightmoor'], ['A3', 'A', 'Calloway'], ['A4', 'A', 'Dunmere'], ['A5', 'A', 'Elsworth'],
      ['A6', 'A', 'Fenwick'], ['A7', 'A', 'Garroway'], ['A8', 'A', 'Hollister'], ['A9', 'A', 'Ivanhoe'],
      ['B1', 'B', 'Jarrowby'], ['B2', 'B', 'Kestrelton'], ['B3', 'B', 'Lindqvane'], ['B4', 'B', 'Morrowfield'],
    ]) P[k] = await mk(k, t, n);
    return P;
  })();
  return seeded;
}
before(seed);

const lock = async (token, body) => api('POST', '/attendance/locked-periods', { token, body });
const unlock = async (token, id) => api('DELETE', `/attendance/locked-periods/${id}`, { token });
const locks = async (token) => api('GET', '/attendance/locked-periods', { token });
const write = async (token, employeeId, date, extra = {}) =>
  api('POST', '/attendance', { token, body: { employeeId, date, status: 'PRESENT', checkIn: '08:00', checkOut: '16:00', ...extra } });
const recordOf = (employeeId, date) => one(`SELECT * FROM attendance_records WHERE "employeeId" = $1 AND date = $2::date`, [employeeId, date]);
const lockRows = (employeeId, year, month) => q(`SELECT * FROM attendance_locked_periods WHERE "employeeId" = $1 AND year = $2 AND month = $3`, [employeeId, year, month]);
const idOf = (r) => payloadOf(r)?.id;
const listed = (r) => listOf(r);
async function insertLock({ year, month, tenantId = null, employeeId = null, lockedById = null, reason = null }) {
  const id = randomUUID();
  await q(`INSERT INTO attendance_locked_periods (id, year, month, "tenantId", "employeeId", "lockedById", reason) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [id, year, month, tenantId, employeeId, lockedById, reason]);
  return id;
}

// ── Isolation ────────────────────────────────────────────────────────────────

secTest('PAY-LOCK-CROSS-LOCK-01', { area: 'attendance', sec: ['SEC-35'], title: 'tenant A cannot lock a tenant-B employee; its own employee lock is stamped with tenant A' }, async () => {
  await seed();
  const foreign = await lock(await A(), { year: 2031, month: 1, employeeId: P.B1 });
  violation('NO_FOREIGN_LOCK', foreign.status === 404 || foreign.status === 403, `a tenant-B employee lock answered ${foreign.status}`);
  violation('NO_FOREIGN_LOCK', (await lockRows(P.B1, 2031, 1)).length === 0, 'a lock row exists for the tenant-B employee');
  const own = await lock(await A(), { year: 2031, month: 1, employeeId: P.A1, reason: 'Synthetic payroll close' });
  assertOk(own, 'own employee lock');
  const row = (await lockRows(P.A1, 2031, 1))[0];
  need(row, 'own lock row missing');
  assert.equal(row.tenantId, ids.T_A, 'the lock carries the employee owner tenant (server-resolved)');
  assert.equal(row.lockedById, ids.U_A_SYSADMIN, 'locked by the caller');
});

secTest('PAY-LOCK-CROSS-LIST-01', { area: 'attendance', sec: ['SEC-35'], title: 'tenant B does not see tenant A\'s locks; tenant A sees its own with its own user' }, async () => {
  await seed();
  const r = await lock(await A(), { year: 2031, month: 2, employeeId: P.A2, reason: 'A-only reason text' });
  assertOk(r, 'own lock');
  const id = idOf(r);
  const b = await locks(await B());
  assertOk(b, 'tenant-B list');
  const raw = JSON.stringify(b.body);
  violation('NO_FOREIGN_DATA', !raw.includes(id) && !raw.includes(P.A2) && !raw.includes('A-only reason text'), 'tenant B sees a tenant-A lock');
  violation('NO_FOREIGN_IDENTITY', !raw.includes(ids.U_A_SYSADMIN) && !raw.includes(ids.EMAIL.U_A_SYSADMIN), 'tenant B sees tenant A\'s locking user');
  const a = await locks(await A());
  assertOk(a, 'tenant-A list');
  const mine = listed(a).find((x) => x.id === id);
  need(mine, 'own lock not listed for tenant A');
  assert.equal(mine.attribution, 'TENANT');
  assert.equal(mine.manageable, true);
  assert.equal(mine.lockedBy?.id, ids.U_A_SYSADMIN, 'own locking user shown inside the tenant');
  assert.ok(!('email' in (mine.lockedBy ?? {})), 'no e-mail address in the lock list');
  assert.ok(!('tenantId' in mine), 'no tenant id in a tenant view');
});

secTest('PAY-LOCK-CROSS-UNLOCK-01', { area: 'attendance', sec: ['SEC-35'], title: 'tenant B cannot remove tenant A\'s lock' }, async () => {
  await seed();
  const r = await lock(await A(), { year: 2031, month: 3, employeeId: P.A3 });
  assertOk(r, 'own lock');
  const id = idOf(r);
  const d = await unlock(await B(), id);
  violation('NO_FOREIGN_UNLOCK', d.status === 404 || d.status === 403, `foreign unlock answered ${d.status}`);
  violation('NO_FOREIGN_UNLOCK', (await lockRows(P.A3, 2031, 3)).length === 1, 'the tenant-A lock was removed by tenant B');
  // The same request with an id that does not exist answers the same (no oracle).
  const ghost = await unlock(await B(), randomUUID());
  assert.equal(ghost.status, d.status, 'foreign and unknown ids are indistinguishable');
});

secTest('PAY-LOCK-CROSS-BLOCK-01', { area: 'attendance', sec: ['SEC-35'], title: 'tenant A cannot block tenant B attendance (employee or tenant-wide lock)' }, async () => {
  await seed();
  // A tries the employee of B: refused (above); A's tenant-wide record for the month.
  assertOk(await lock(await A(), { year: 2031, month: 4 }), 'tenant-A tenant-wide record');
  const tw = await one(`SELECT * FROM attendance_locked_periods WHERE "employeeId" IS NULL AND year = 2031 AND month = 4 AND "tenantId" = $1`, [ids.T_A]);
  need(tw, 'tenant-wide record missing');
  await lock(await A(), { year: 2031, month: 4, employeeId: P.B1 });
  const w = await write(await B(), P.B1, '2031-04-10');
  violation('NO_CROSS_TENANT_BLOCK', w.status === 201 || w.status === 200, `tenant-B attendance blocked: HTTP ${w.status} ${codeOf(w) ?? ''}`);
  assert.ok(await recordOf(P.B1, '2031-04-10'), 'tenant-B record written');
});

// ── Functionality ────────────────────────────────────────────────────────────

secTest('PAY-LOCK-OWN-PROTECT-01', { area: 'attendance', sec: ['SEC-35'], title: 'an own employee lock refuses create, update, delete, reset, bulk and bulk-apply; other employees stay writable' }, async () => {
  await seed();
  const t = await A();
  const pre = await write(t, P.A4, '2031-05-05');
  assertOk(pre, 'record before the lock');
  const rec = await recordOf(P.A4, '2031-05-05');
  assertOk(await lock(t, { year: 2031, month: 5, employeeId: P.A4 }), 'lock');
  const locked = (r) => r.status === 400 && codeOf(r) === 'ATTENDANCE.PERIOD_LOCKED';
  const c = await write(t, P.A4, '2031-05-06');
  violation('LOCK_ENFORCED', locked(c), `create in a locked month: HTTP ${c.status} ${codeOf(c) ?? ''}`);
  const u = await api('PATCH', `/attendance/${rec.id}`, { token: t, body: { notes: 'edit after lock' } });
  violation('LOCK_ENFORCED', locked(u), `update in a locked month: HTTP ${u.status}`);
  const d = await api('DELETE', `/attendance/${rec.id}`, { token: t });
  violation('LOCK_ENFORCED', locked(d), `delete in a locked month: HTTP ${d.status}`);
  const cl = await api('POST', `/attendance/${rec.id}/clear`, { token: t });
  violation('LOCK_ENFORCED', locked(cl), `clear in a locked month: HTTP ${cl.status}`);
  const reset = await api('DELETE', `/attendance/employees/${P.A4}/month/2031/5`, { token: t });
  violation('LOCK_ENFORCED', locked(reset), `month reset in a locked month: HTTP ${reset.status}`);
  // POST /attendance/bulk is unreachable over HTTP (BD-42 pending: its DTO has
  // no validators under whitelist:true, so `records` is stripped → 400). The
  // service path is lock-gated all the same; here only "nothing written" is
  // asserted, whatever the HTTP answer.
  const bulk = await api('POST', '/attendance/bulk', { token: t, body: { records: [{ employeeId: P.A4, date: '2031-05-07', status: 'PRESENT' }] } });
  violation('LOCK_ENFORCED', bulk.status >= 400 || payloadOf(bulk)?.processed === 0, `bulk answered: ${JSON.stringify(payloadOf(bulk))}`);
  violation('LOCK_ENFORCED', !(await recordOf(P.A4, '2031-05-07')), 'bulk wrote into a locked month');
  const ba = await api('POST', '/attendance/bulk-apply', { token: t, body: { employeeId: P.A4, status: 'PRESENT', dates: ['2031-05-08'] } });
  violation('LOCK_ENFORCED', payloadOf(ba)?.summary?.skipped_locked === 1, `bulk-apply: ${JSON.stringify(payloadOf(ba)?.summary)}`);
  const after = await recordOf(P.A4, '2031-05-05');
  violation('LOCK_ENFORCED', after && after.notes === rec.notes && !(await recordOf(P.A4, '2031-05-06')) && !(await recordOf(P.A4, '2031-05-07')) && !(await recordOf(P.A4, '2031-05-08')),
    'a locked month changed');
  const other = await write(t, P.A5, '2031-05-06');
  assertOk(other, 'another employee of the same tenant is not locked (positive control)');
  const nextMonth = await write(t, P.A4, '2031-06-01');
  assertOk(nextMonth, 'the next month of the locked employee is writable (positive control)');
});

secTest('PAY-LOCK-MULTI-EMPLOYEE-01', { area: 'attendance', sec: ['SEC-35', 'BD-41-A'], title: 'several employees of one tenant can be locked in the same month' }, async () => {
  await seed();
  const t = await A();
  for (const e of [P.A6, P.A7, P.A8]) assertOk(await lock(t, { year: 2031, month: 7, employeeId: e }), 'employee lock in a shared month');
  const n = (await one(`SELECT count(*)::int AS n FROM attendance_locked_periods WHERE "tenantId" = $1 AND year = 2031 AND month = 7 AND "employeeId" IS NOT NULL`, [ids.T_A])).n;
  assert.equal(n, 3, 'three independent employee locks');
});

secTest('PAY-LOCK-TENANTS-INDEPENDENT-01', { area: 'attendance', sec: ['SEC-35', 'BD-41-A'], title: 'tenant A and tenant B lock the same month independently' }, async () => {
  await seed();
  assertOk(await lock(await A(), { year: 2031, month: 8, employeeId: P.A6 }), 'tenant-A employee lock');
  assertOk(await lock(await B(), { year: 2031, month: 8, employeeId: P.B2 }), 'tenant-B employee lock, same month');
  assertOk(await lock(await A(), { year: 2031, month: 8 }), 'tenant-A tenant-wide record');
  assertOk(await lock(await B(), { year: 2031, month: 8 }), 'tenant-B tenant-wide record, same month');
  // Phase 4 (BD-41-B, approved 2026-12-05): tenant B's own tenant-wide lock
  // now blocks every tenant-B employee for the month (before Phase 4 this
  // write was expected to succeed). Tenant A's lock never decides it: an
  // unlocked month of tenant B stays writable.
  const w = await write(await B(), P.B3, '2031-08-03');
  violation('OWN_TENANT_LOCK_ENFORCED', w.status === 400 && codeOf(w) === 'ATTENDANCE.PERIOD_LOCKED', `tenant-B write under its own tenant-wide lock: HTTP ${w.status} ${codeOf(w) ?? ''}`);
  assertOk(await write(await B(), P.B3, '2031-09-03'), 'an unlocked tenant-B month stays writable');
});

secTest('PAY-LOCK-DUPLICATE-01', { area: 'attendance', sec: ['SEC-35'], title: 'a duplicate lock is refused (409) and the database refuses a second employee-month row' }, async () => {
  await seed();
  const t = await A();
  assertOk(await lock(t, { year: 2031, month: 9, employeeId: P.A9 }), 'first lock');
  const dup = await lock(t, { year: 2031, month: 9, employeeId: P.A9 });
  violation('NO_DUPLICATE_LOCK', dup.status === 409 && codeOf(dup) === 'ATTENDANCE.PERIOD_ALREADY_LOCKED', `duplicate: HTTP ${dup.status} ${codeOf(dup) ?? ''}`);
  const twDup1 = await lock(t, { year: 2031, month: 9 });
  assertOk(twDup1, 'tenant-wide record');
  const twDup2 = await lock(t, { year: 2031, month: 9 });
  violation('NO_DUPLICATE_LOCK', twDup2.status === 409, `duplicate tenant-wide record: HTTP ${twDup2.status}`);
  let dbRefused = false;
  try { await insertLock({ year: 2031, month: 9, employeeId: P.A9, tenantId: null }); } catch (e) { dbRefused = /duplicate key|unique/i.test(e.message); }
  violation('NO_DUPLICATE_LOCK', dbRefused, 'the database accepted a second (unstamped) lock row for the same employee and month');
  assert.equal((await lockRows(P.A9, 2031, 9)).length, 1);
});

// ── Concurrency ──────────────────────────────────────────────────────────────

secTest('PAY-LOCK-CONCURRENT-LOCKS-01', { area: 'attendance', sec: ['SEC-35'], title: 'parallel lock requests for one employee-month create exactly one lock' }, async () => {
  await seed();
  const t = await A();
  const rs = await Promise.all(Array.from({ length: 8 }, () => lock(t, { year: 2031, month: 10, employeeId: P.A1 })));
  const ok = rs.filter((r) => r.status === 201 || r.status === 200).length;
  const conflict = rs.filter((r) => r.status === 409).length;
  violation('LOCK_ATOMIC', ok === 1 && conflict === 7, `outcomes ${rs.map((r) => r.status).join(',')}`);
  assert.equal((await lockRows(P.A1, 2031, 10)).length, 1, 'one row');
});

secTest('PAY-LOCK-CONCURRENT-WRITES-01', { area: 'attendance', sec: ['SEC-35'], title: 'attendance writes racing a lock are either committed before it or refused; none lands after it' }, async () => {
  await seed();
  const t = await A();
  // Park every request of this employee-month at the server's advisory lock,
  // queue the writes and the lock together, then let them run.
  const key = `tw:attendance-lock:${P.A2}:2031-11`;
  const hold = await holdAdvisoryLock(key);
  let rs; let lk;
  try {
    const writes = Array.from({ length: 4 }, (_, i) => write(t, P.A2, `2031-11-${String(i + 1).padStart(2, '0')}`));
    await new Promise((res) => setTimeout(res, 300));
    const lockReq = lock(t, { year: 2031, month: 11, employeeId: P.A2 });
    const later = Array.from({ length: 4 }, (_, i) => new Promise((res) => setTimeout(res, 150)).then(() => write(t, P.A2, `2031-11-${String(i + 11).padStart(2, '0')}`)));
    await new Promise((res) => setTimeout(res, 600));
    await hold.release();
    [rs, lk] = await Promise.all([Promise.all([...writes, ...later]), lockReq]);
  } finally { await hold.release(); }
  assertOk(lk, 'the lock request');
  for (const [i, r] of rs.entries()) {
    const date = `2031-11-${String(i < 4 ? i + 1 : i + 7).padStart(2, '0')}`;
    const rec = await recordOf(P.A2, date);
    const committed = (r.status === 201 || r.status === 200) && !!rec;
    const refused = r.status === 400 && codeOf(r) === 'ATTENDANCE.PERIOD_LOCKED' && !rec;
    violation('LOCK_SERIALIZED', committed || refused, `write ${date}: HTTP ${r.status} ${codeOf(r) ?? ''}, record ${rec ? 'present' : 'absent'}`);
  }
  const after = await write(t, P.A2, '2031-11-28');
  violation('LOCK_SERIALIZED', after.status === 400 && !(await recordOf(P.A2, '2031-11-28')), 'a write after the lock was accepted');
});

secTest('PAY-LOCK-REVOKED-RACE-01', { area: 'attendance', sec: ['SEC-35', 'SEC-12'], title: 'a membership revoked while a write waits refuses the write; a revoked member is denied' }, async () => {
  await seed();
  const t = await tokenFor('U_B_HR');
  try {
    const key = `tw:attendance-lock:${P.B4}:2031-12`;
    const hold = await holdAdvisoryLock(key);
    let r;
    try {
      const pending = write(t, P.B4, '2031-12-02');
      await new Promise((res) => setTimeout(res, 400));
      await q(`UPDATE tenant_memberships SET status = 'REMOVED' WHERE id = $1`, [ids.TM_U_B_HR_B]);
      await hold.release();
      r = await pending;
    } finally { await hold.release(); }
    violation('REVOCATION_SERIALIZED', r.status === 403 || r.status === 401, `write after revocation: HTTP ${r.status}`);
    violation('REVOCATION_SERIALIZED', !(await recordOf(P.B4, '2031-12-02')), 'the write landed after the membership was removed');
    const l = await lock(t, { year: 2031, month: 12, employeeId: P.B4 });
    violation('REVOKED_DENIED', l.status === 401 || l.status === 403, `lock by a revoked member: HTTP ${l.status}`);
    const g = await locks(t);
    violation('REVOKED_DENIED', g.status === 401 || g.status === 403, `list by a revoked member: HTTP ${g.status}`);
  } finally {
    await q(`UPDATE tenant_memberships SET status = 'ACTIVE' WHERE id = $1`, [ids.TM_U_B_HR_B]);
  }
});

// ── Fail closed ──────────────────────────────────────────────────────────────

secTest('PAY-LOCK-LOOKUP-FAILURE-01', { area: 'attendance', sec: ['SEC-35'], title: 'when the lock state cannot be read, attendance writes are refused (503) and nothing is written' }, async () => {
  await seed();
  const t = await A();
  const pre = await write(t, P.A3, '2032-01-05');
  assertOk(pre, 'record before the failure');
  const rec = await recordOf(P.A3, '2032-01-05');
  // Fixture-level step (documented): the lock table is made unreadable for a
  // moment so every lock lookup fails, then restored.
  await q('ALTER TABLE attendance_locked_periods RENAME TO attendance_locked_periods_sec35_probe');
  let c; let u; let d;
  try {
    // The 503 is the fail-closed answer under test (declared by exact code);
    // any other 5xx is still an infrastructure anomaly.
    const failClosed = { app5xxCode: 'ATTENDANCE.LOCK_STATE_UNAVAILABLE' };
    c = await api('POST', '/attendance', { token: t, body: { employeeId: P.A3, date: '2032-01-06', status: 'PRESENT', checkIn: '08:00', checkOut: '16:00' }, ...failClosed });
    u = await api('PATCH', `/attendance/${rec.id}`, { token: t, body: { notes: 'during failure' }, ...failClosed });
    d = await api('DELETE', `/attendance/${rec.id}`, { token: t, ...failClosed });
  } finally {
    await q('ALTER TABLE attendance_locked_periods_sec35_probe RENAME TO attendance_locked_periods');
  }
  const unavailable = (r) => r.status === 503 && codeOf(r) === 'ATTENDANCE.LOCK_STATE_UNAVAILABLE';
  violation('FAIL_CLOSED', unavailable(c), `create during lookup failure: HTTP ${c.status} ${codeOf(c) ?? ''}`);
  violation('FAIL_CLOSED', unavailable(u), `update during lookup failure: HTTP ${u.status} ${codeOf(u) ?? ''}`);
  violation('FAIL_CLOSED', unavailable(d), `delete during lookup failure: HTTP ${d.status} ${codeOf(d) ?? ''}`);
  const now = await recordOf(P.A3, '2032-01-05');
  violation('FAIL_CLOSED', !(await recordOf(P.A3, '2032-01-06')) && now && now.notes === rec.notes, 'a write landed while the lock state was unknown');
  assertOk(await write(t, P.A3, '2032-01-07'), 'writes work again after recovery (positive control)');
});

// ── Tenantless callers ───────────────────────────────────────────────────────

secTest('PAY-LOCK-TENANTLESS-01', { area: 'attendance', sec: ['SEC-35', 'BD-45'], title: 'a principal without a tenant cannot list, create or remove locks' }, async () => {
  await seed();
  const l = await login('U_NOTENANT_ADMIN');
  if (!l.accessToken) return; // the login itself is refused: fail closed
  const g = await locks(l.accessToken);
  violation('TENANT_REQUIRED', g.status === 403, `list: HTTP ${g.status}`);
  const c = await lock(l.accessToken, { year: 2032, month: 2 });
  violation('TENANT_REQUIRED', c.status === 403, `tenant-wide create: HTTP ${c.status}`);
  const e = await lock(l.accessToken, { year: 2032, month: 2, employeeId: P.A1 });
  violation('TENANT_REQUIRED', e.status === 403 || e.status === 404, `employee lock: HTTP ${e.status}`);
  violation('TENANT_REQUIRED', (await lockRows(P.A1, 2032, 2)).length === 0, 'a lock was created by a tenantless principal');
});

// ── Legacy rows ──────────────────────────────────────────────────────────────

secTest('PAY-LOCK-LEGACY-ROWS-01', { area: 'attendance', sec: ['SEC-35', 'BD-41'], title: 'unstamped employee locks are enforced and managed by the employee\'s tenant without being re-stamped; legacy global rows stay hidden' }, async () => {
  await seed();
  const legacy = await insertLock({ year: 2032, month: 3, employeeId: P.A5, lockedById: ids.U_A_SYSADMIN, reason: 'legacy close' });
  const global = await insertLock({ year: 2032, month: 4, lockedById: ids.U_PLATFORM, reason: 'legacy global' });
  const t = await A();
  const w = await write(t, P.A5, '2032-03-03');
  violation('LEGACY_LOCK_ENFORCED', w.status === 400 && codeOf(w) === 'ATTENDANCE.PERIOD_LOCKED', `write under a legacy unstamped lock: HTTP ${w.status}`);
  const la = listed(await locks(t));
  const mine = la.find((x) => x.id === legacy);
  need(mine, 'the legacy lock of a tenant-A employee is not listed for tenant A');
  assert.equal(mine.attribution, 'LEGACY');
  assert.equal(mine.manageable, true);
  violation('NO_ATTRIBUTION', (await one('SELECT "tenantId" FROM attendance_locked_periods WHERE id = $1', [legacy])).tenantId === null, 'listing re-stamped the legacy row');
  const lb = JSON.stringify((await locks(await B())).body);
  violation('NO_FOREIGN_DATA', !lb.includes(legacy) && !lb.includes(global), 'tenant B sees tenant A\'s legacy lock or a legacy global row');
  violation('NO_ATTRIBUTION', !la.some((x) => x.id === global), 'a legacy global row is shown to a tenant');
  const wg = await write(t, P.A6, '2032-04-02');
  assertOk(wg, 'a legacy global row does not block employee writes (Phase 2C semantics, BD-41 remainder pending)');
  const u = await unlock(t, legacy);
  assertOk(u, 'the employee\'s tenant removes its legacy unstamped lock');
  assertOk(await write(t, P.A5, '2032-03-04'), 'writable after removal');
  const gp = await unlock(t, global);
  violation('NO_ATTRIBUTION', gp.status === 404, `tenant removal of a legacy global row: HTTP ${gp.status}`);
  const pl = listed(await locks(await PLATFORM()));
  assert.ok(pl.some((x) => x.id === global && x.scope === 'LEGACY_GLOBAL'), 'the platform sees the legacy global row');
  assertOk(await unlock(await PLATFORM(), global), 'the platform removes the legacy global row');
});

secTest('PAY-LOCK-CONFLICT-ROWS-01', { area: 'attendance', sec: ['SEC-35'], title: 'a foreign-stamped lock on an employee stays enforced, discloses nothing and only the platform removes it' }, async () => {
  await seed();
  // Historical row: stamped tenant A, on a tenant-B employee (what the old
  // code allowed with the pilot on).
  const bad = await insertLock({ year: 2032, month: 5, employeeId: P.B3, tenantId: ids.T_A, lockedById: ids.U_A_SYSADMIN, reason: 'tenant A private reason' });
  const lb = listed(await locks(await B()));
  const row = lb.find((x) => x.id === bad);
  need(row, 'tenant B does not see the lock that blocks its employee');
  assert.equal(row.attribution, 'CONFLICT');
  assert.equal(row.manageable, false);
  violation('NO_FOREIGN_DATA', row.reason === null && row.lockedBy === null && !('tenantId' in row), `foreign data in the conflicting row: ${JSON.stringify(row)}`);
  const wb = await write(await B(), P.B3, '2032-05-04');
  violation('FAIL_CLOSED', wb.status === 400 && codeOf(wb) === 'ATTENDANCE.PERIOD_LOCKED', `write under a conflicting lock: HTTP ${wb.status}`);
  const ub = await unlock(await B(), bad);
  violation('NO_ATTRIBUTION', ub.status === 404, `tenant B removed a lock stamped for tenant A: HTTP ${ub.status}`);
  const la = listed(await locks(await A()));
  violation('NO_FOREIGN_DATA', !la.some((x) => x.id === bad), 'tenant A still sees a lock on a tenant-B employee');
  const ua = await unlock(await A(), bad);
  violation('NO_FOREIGN_UNLOCK', ua.status === 404, `tenant A removed a lock on a tenant-B employee: HTTP ${ua.status}`);
  assertOk(await unlock(await PLATFORM(), bad), 'the platform resolves the conflicting row');
  assertOk(await write(await B(), P.B3, '2032-05-05'), 'tenant B writable after the platform removal');
});

// ── Platform ─────────────────────────────────────────────────────────────────

secTest('PAY-LOCK-PLATFORM-01', { area: 'attendance', sec: ['SEC-35', 'BD-01'], title: 'an authorized platform principal locks (stamped with the employee tenant), lists every tenant and unlocks' }, async () => {
  await seed();
  const c = await lock(await PA_NOTENANT(), { year: 2032, month: 6, employeeId: P.B1 });
  assertOk(c, 'platform OPERATOR without a tenant locks a tenant-B employee');
  const row = (await lockRows(P.B1, 2032, 6))[0];
  assert.equal(row?.tenantId, ids.T_B, 'stamped with the employee owner tenant, not the caller');
  const tw = await lock(await PA_NOTENANT(), { year: 2032, month: 6 });
  violation('NO_AMBIGUOUS_SCOPE', tw.status === 403, `tenant-wide lock without a tenant: HTTP ${tw.status}`);
  const pl = listed(await locks(await PLATFORM()));
  const seen = pl.find((x) => x.id === row.id);
  need(seen, 'platform list misses a tenant-B lock');
  assert.equal(seen.tenantId, ids.T_B, 'the platform view carries the tenant');
  const lb = listed(await locks(await B()));
  const tenantView = lb.find((x) => x.id === row.id);
  assert.ok(tenantView && tenantView.lockedBy === null, 'tenant B sees the lock, but not the platform user who created it');
  assertOk(await unlock(await PLATFORM(), row.id), 'platform SUPER unlocks');
});

// ── Audit ────────────────────────────────────────────────────────────────────

secTest('PAY-LOCK-AUDIT-01', { area: 'attendance', sec: ['SEC-35', 'SEC-30'], title: 'lock and unlock audit rows carry the actor and the lock\'s tenant' }, async () => {
  await seed();
  const r = await lock(await B(), { year: 2032, month: 7, employeeId: P.B2 });
  assertOk(r, 'lock');
  const id = idOf(r);
  const u = await unlock(await B(), id);
  assertOk(u, 'unlock');
  const rows = await q(`SELECT action, "userId", "tenantId" FROM audit_logs WHERE "entityId" = $1 ORDER BY "createdAt"`, [id]);
  const lockRow = rows.find((x) => x.action === 'ATTENDANCE_PERIOD_LOCKED');
  const unlockRow = rows.find((x) => x.action === 'ATTENDANCE_PERIOD_UNLOCKED');
  violation('AUDIT_ATTRIBUTION', lockRow?.userId === ids.U_B_SYSADMIN && lockRow?.tenantId === ids.T_B, `lock audit ${JSON.stringify(lockRow)}`);
  violation('AUDIT_ATTRIBUTION', unlockRow?.userId === ids.U_B_SYSADMIN && unlockRow?.tenantId === ids.T_B, `unlock audit ${JSON.stringify(unlockRow)}`);
});

secTest('PAY-LOCK-FINANCE-ROLE-01', { area: 'attendance', sec: ['SEC-35'], title: 'the Finance role keeps its existing lock capability inside its tenant' }, async () => {
  await seed();
  const t = await tokenFor('U_A_FINANCE');
  const r = await lock(t, { year: 2032, month: 8, employeeId: P.A7 });
  assertOk(r, 'Finance locks an own-tenant employee');
  assertOk(await unlock(t, idOf(r)), 'Finance unlocks it');
  const f = await lock(t, { year: 2032, month: 8, employeeId: P.B1 });
  violation('NO_FOREIGN_LOCK', f.status === 404 || f.status === 403, `Finance foreign lock: HTTP ${f.status}`);
});
