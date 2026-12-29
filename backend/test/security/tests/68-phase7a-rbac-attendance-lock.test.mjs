// Phase 7A-RBAC Package D — R-02 (approved 2026-12-06): payroll-period
// locking is the explicit-only permission attendance:lock.
//
//   - POST / DELETE /attendance/locked-periods (employee-specific and
//     tenant-wide) need a lock role (System Admin, Finance, HR Manager) AND
//     attendance:lock. attendance:create never implies lock; attendance:delete
//     never implies unlock.
//   - attendance:lock is in the catalog's explicitOnly list: no default role
//     (System Admin included) receives it, and the sync never grants it.
//   - The requirement is re-checked inside the lock transaction (B4), so a
//     revocation that commits while the change waits refuses it.
//   - Locks of another tenant stay out of reach; enforcement of an existing
//     lock on attendance writes is unchanged.
//
// The security fixture (Profile A) grants attendance:lock EXPLICITLY to the
// three lock roles (seed-security FIXTURE_EXPLICIT_GRANTS); each test below
// removes / restores grants around itself. Synthetic employees, months 2041.
import { after, before } from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { secTest, assertOk, violation, need } from '../lib/harness.mjs';
import { api, ids, tokenFor, payloadOf } from '../lib/http.mjs';
import { q, one, closeDb, holdAdvisoryLock } from '../lib/db.mjs';
import { employee, codeOf } from '../lib/phase2.mjs';
import { BACKEND_DIR } from '../lib/paths.mjs';

after(async () => {
  // Leave the fixture as seeded, whatever a test did.
  for (const r of ['HR Manager', 'Finance', 'System Admin']) await grant(r, 'attendance:lock');
  await closeDb();
});

const HR = () => tokenFor('U_A_HR');
const FIN = () => tokenFor('U_A_FINANCE');
const ADMIN = () => tokenFor('U_A_SYSADMIN');
const B_ADMIN = () => tokenFor('U_B_SYSADMIN');
const RECRUITER = () => tokenFor('U_A_RECRUITER');

const roleId = async (name) => (await one(`SELECT id FROM roles WHERE name = $1 AND "deletedAt" IS NULL`, [name])).id;
async function grant(role, perm) {
  await q(`INSERT INTO role_permissions ("roleId", "permissionId") SELECT $1, id FROM permissions WHERE name = $2 ON CONFLICT DO NOTHING`, [await roleId(role), perm]);
}
async function revoke(role, perm) {
  await q(`DELETE FROM role_permissions WHERE "roleId" = $1 AND "permissionId" = (SELECT id FROM permissions WHERE name = $2)`, [await roleId(role), perm]);
}
const holds = async (role, perm) => !!(await one(`SELECT 1 AS x FROM role_permissions rp JOIN permissions p ON p.id = rp."permissionId" WHERE rp."roleId" = $1 AND p.name = $2`, [await roleId(role), perm]));

const lock = (token, body) => api('POST', '/attendance/locked-periods', { token, body });
const unlock = (token, id) => api('DELETE', `/attendance/locked-periods/${id}`, { token });
const list = (token) => api('GET', '/attendance/locked-periods', { token });
const write = (token, employeeId, date) => api('POST', '/attendance', { token, body: { employeeId, date, status: 'PRESENT', checkIn: '08:00', checkOut: '16:00' } });
const lockRow = (id) => one(`SELECT * FROM attendance_locked_periods WHERE id = $1`, [id]);
const empLock = (employeeId, year, month) => one(`SELECT * FROM attendance_locked_periods WHERE "employeeId" = $1 AND year = $2 AND month = $3`, [employeeId, year, month]);
const tenantLock = (tenantId, year, month) => one(`SELECT * FROM attendance_locked_periods WHERE "employeeId" IS NULL AND "tenantId" = $1 AND year = $2 AND month = $3`, [tenantId, year, month]);
// RolesGuard refusals carry no service code; the error filter labels them GENERIC.FORBIDDEN.
const refused = (r) => r.status === 403 && ['GENERIC.FORBIDDEN', 'AUTH.CAPABILITY_REVOKED', undefined, null].includes(codeOf(r));
const ok = (r) => r.status >= 200 && r.status < 300;

const P = {};
let seeded;
async function seed() {
  if (seeded) return seeded;
  seeded = (async () => {
    const mk = (label, tenant, lastName) => employee(`P7AR_LK_${label}`, { tenant, agency: tenant === 'B' ? 'AG_B1' : 'AG_A1', firstName: 'Lockperm', lastName });
    P.A1 = await mk('A1', 'A', 'Arrowmere');
    P.A2 = await mk('A2', 'A', 'Bramblecote');
    P.A3 = await mk('A3', 'A', 'Cindervale');
    P.B1 = await mk('B1', 'B', 'Dunmarsh');
    return P;
  })();
  return seeded;
}
before(seed);

secTest('P7AR-R02-EXPLICIT-ONLY-01', { area: 'attendance', sec: ['R-02', 'D-02'], title: 'attendance:lock is registered, explicit-only, and in no default role of the catalog (System Admin included)' }, async () => {
  const cat = JSON.parse(readFileSync(join(BACKEND_DIR, 'prisma/permissions/permission-catalog.json'), 'utf8'));
  violation('REGISTERED', cat.permissions.some((p) => p.name === 'attendance:lock'), 'attendance:lock missing from the catalog');
  violation('EXPLICIT_ONLY', (cat.explicitOnly ?? []).includes('attendance:lock'), 'attendance:lock is not explicit-only');
  const defaults = cat.roles.filter((r) => (r.permissions ?? []).includes('attendance:lock')).map((r) => r.name);
  violation('NO_DEFAULT_GRANT', defaults.length === 0, `default roles holding attendance:lock: ${defaults.join(', ')}`);
  violation('REGISTERED', !!(await one(`SELECT 1 AS x FROM permissions WHERE name = 'attendance:lock'`)), 'attendance:lock not in the permissions table');
});

secTest('P7AR-R02-CREATE-NOT-LOCK-01', { area: 'attendance', sec: ['R-02', 'BD-07'], title: 'attendance:create alone cannot lock (employee-specific or tenant-wide); attendance:delete alone cannot unlock' }, async () => {
  await seed();
  // An existing lock to try to remove, recorded while the grant is present.
  const pre = await lock(await HR(), { year: 2041, month: 1, employeeId: P.A1, reason: 'p7ar r02 pre' });
  assertOk(pre, 'setup lock with the grant');
  const preId = payloadOf(pre)?.id;
  need(preId, 'setup lock id missing');
  try {
    await revoke('HR Manager', 'attendance:lock');
    await revoke('Finance', 'attendance:lock');
    need(await holds('HR Manager', 'attendance:create'), 'fixture: HR Manager should hold attendance:create');
    need(await holds('Finance', 'attendance:delete'), 'fixture: Finance should hold attendance:delete');
    const emp = await lock(await HR(), { year: 2041, month: 2, employeeId: P.A1 });
    violation('CREATE_NOT_LOCK', refused(emp) && !(await empLock(P.A1, 2041, 2)), `HR with attendance:create, no lock → employee lock HTTP ${emp.status} ${codeOf(emp) ?? ''}`);
    const ten = await lock(await HR(), { year: 2041, month: 2 });
    violation('CREATE_NOT_LOCK', refused(ten) && !(await tenantLock(ids.T_A, 2041, 2)), `HR with attendance:create, no lock → tenant-wide lock HTTP ${ten.status} ${codeOf(ten) ?? ''}`);
    const un = await unlock(await FIN(), preId);
    violation('DELETE_NOT_UNLOCK', refused(un) && !!(await lockRow(preId)), `Finance with attendance:delete, no lock → unlock HTTP ${un.status} ${codeOf(un) ?? ''}`);
    // The lock UI's read stays available with attendance:read.
    assertOk(await list(await HR()), 'reading the locked periods needs attendance:read only');
  } finally {
    await grant('HR Manager', 'attendance:lock');
    await grant('Finance', 'attendance:lock');
  }
  assertOk(await unlock(await HR(), preId), 'cleanup unlock with the grant');
});

secTest('P7AR-R02-HR-FINANCE-WITH-LOCK-01', { area: 'attendance', sec: ['R-02'], title: 'HR Manager and Finance holding attendance:lock lock and unlock employee-specific and tenant-wide periods' }, async () => {
  await seed();
  for (const [label, tok, m] of [['HR Manager', HR, 3], ['Finance', FIN, 4]]) {
    need(await holds(label, 'attendance:lock'), `fixture: ${label} should hold the explicit attendance:lock grant`);
    const e = await lock(await tok(), { year: 2041, month: m, employeeId: P.A2 });
    assertOk(e, `${label} employee lock`);
    violation('LOCK_ALLOWED', !!(await empLock(P.A2, 2041, m)), `${label}: employee lock row missing`);
    const t = await lock(await tok(), { year: 2041, month: m });
    assertOk(t, `${label} tenant-wide lock`);
    violation('LOCK_ALLOWED', !!(await tenantLock(ids.T_A, 2041, m)), `${label}: tenant-wide lock row missing`);
    assertOk(await unlock(await tok(), payloadOf(e).id), `${label} employee unlock`);
    assertOk(await unlock(await tok(), payloadOf(t).id), `${label} tenant-wide unlock`);
    violation('UNLOCK_ALLOWED', !(await empLock(P.A2, 2041, m)) && !(await tenantLock(ids.T_A, 2041, m)), `${label}: a lock row survived the unlock`);
  }
});

secTest('P7AR-R02-ADMIN-WITHOUT-GRANT-01', { area: 'attendance', sec: ['R-02', 'BD-07'], title: 'a System Admin without the explicit attendance:lock grant is refused; a role outside the lock roles is refused even with the grant' }, async () => {
  await seed();
  try {
    await revoke('System Admin', 'attendance:lock');
    const r = await lock(await ADMIN(), { year: 2041, month: 5, employeeId: P.A1 });
    violation('ADMIN_NEEDS_GRANT', refused(r) && !(await empLock(P.A1, 2041, 5)), `System Admin without the grant → HTTP ${r.status} ${codeOf(r) ?? ''}`);
    const t = await lock(await ADMIN(), { year: 2041, month: 5 });
    violation('ADMIN_NEEDS_GRANT', refused(t) && !(await tenantLock(ids.T_A, 2041, 5)), `System Admin without the grant, tenant-wide → HTTP ${t.status} ${codeOf(t) ?? ''}`);
  } finally { await grant('System Admin', 'attendance:lock'); }
  try {
    await grant('Recruiter', 'attendance:lock');
    const r = await lock(await RECRUITER(), { year: 2041, month: 5, employeeId: P.A1 });
    violation('ROLE_AND_PERMISSION', refused(r) && !(await empLock(P.A1, 2041, 5)), `Recruiter with the grant → HTTP ${r.status} ${codeOf(r) ?? ''}`);
  } finally { await revoke('Recruiter', 'attendance:lock'); }
  // Positive control: restored grant works.
  const ok1 = await lock(await ADMIN(), { year: 2041, month: 5, employeeId: P.A1 });
  assertOk(ok1, 'System Admin with the restored grant');
  assertOk(await unlock(await ADMIN(), payloadOf(ok1).id), 'cleanup');
});

secTest('P7AR-R02-REVOCATION-01', { area: 'attendance', sec: ['R-02', 'B4'], title: 'revoking attendance:lock refuses the next lock change, and a change waiting in its transaction when the revocation commits' }, async () => {
  await seed();
  // Next request after the revocation.
  try {
    await revoke('Finance', 'attendance:lock');
    const r = await lock(await FIN(), { year: 2041, month: 6, employeeId: P.A3 });
    violation('REVOCATION_EFFECTIVE', refused(r) && !(await empLock(P.A3, 2041, 6)), `after revocation → HTTP ${r.status} ${codeOf(r) ?? ''}`);
  } finally { await grant('Finance', 'attendance:lock'); }
  // In flight: the tenant-wide lock change parks on its tenant-month key
  // (after passing the guard); the revocation commits; the key is released.
  const key = `tw:attendance-tenant-lock:${ids.T_A}:2041-07`;
  const hold = await holdAdvisoryLock(key);
  let r;
  try {
    const pending = lock(await FIN(), { year: 2041, month: 7 });
    await new Promise((res) => setTimeout(res, 600));
    await revoke('Finance', 'attendance:lock');
    await hold.release();
    r = await pending;
  } finally {
    await hold.release();
    await grant('Finance', 'attendance:lock');
  }
  violation('REVALIDATED_IN_TX', r.status === 403 && codeOf(r) === 'AUTH.CAPABILITY_REVOKED' && !(await tenantLock(ids.T_A, 2041, 7)), `in-flight lock after revocation → HTTP ${r.status} ${codeOf(r) ?? ''}`);
});

secTest('P7AR-R02-FOREIGN-LOCK-01', { area: 'attendance', sec: ['R-02', 'SEC-35'], title: 'a holder of attendance:lock cannot see or remove a lock of another tenant, nor lock another tenant\'s employee' }, async () => {
  await seed();
  const b = await lock(await B_ADMIN(), { year: 2041, month: 8, employeeId: P.B1 });
  assertOk(b, 'tenant-B lock (setup)');
  const bId = payloadOf(b).id;
  try {
    const seen = (payloadOf(await list(await HR())) ?? []).some?.((x) => x.id === bId);
    violation('FOREIGN_INVISIBLE', !seen, 'tenant A lists a tenant-B lock');
    const un = await unlock(await HR(), bId);
    violation('FOREIGN_UNREACHABLE', !ok(un) && !!(await lockRow(bId)), `unlock of a tenant-B lock from tenant A → HTTP ${un.status} ${codeOf(un) ?? ''}`);
    const lk = await lock(await HR(), { year: 2041, month: 9, employeeId: P.B1 });
    violation('FOREIGN_UNREACHABLE', !ok(lk) && !(await empLock(P.B1, 2041, 9)), `lock of a tenant-B employee from tenant A → HTTP ${lk.status} ${codeOf(lk) ?? ''}`);
  } finally { assertOk(await unlock(await B_ADMIN(), bId), 'cleanup tenant-B unlock'); }
});

secTest('P7AR-R02-ENFORCEMENT-01', { area: 'attendance', sec: ['R-02', 'BD-41-B'], title: 'a lock recorded with attendance:lock still refuses attendance writes of the locked month, also after the grant is revoked' }, async () => {
  await seed();
  const e = await lock(await HR(), { year: 2041, month: 10, employeeId: P.A3 });
  assertOk(e, 'employee lock');
  try {
    await revoke('HR Manager', 'attendance:lock');
    const w = await write(await HR(), P.A3, '2041-10-03');
    violation('ENFORCED', w.status === 400 && codeOf(w) === 'ATTENDANCE.PERIOD_LOCKED', `write in the locked month → HTTP ${w.status} ${codeOf(w) ?? ''}`);
    assertOk(await write(await HR(), P.A3, '2041-11-03'), 'a neighbouring month stays writable with attendance:create alone (positive control)');
  } finally { await grant('HR Manager', 'attendance:lock'); }
  assertOk(await unlock(await HR(), payloadOf(e).id), 'cleanup');
});
