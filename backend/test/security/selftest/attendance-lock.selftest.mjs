// Phase 3 Package A (SEC-35, BD-41-A) — component test of the payroll-lock
// policy (src/attendance/attendance-lock.policy.ts) and of the service's
// fail-closed lock lookup (compiled to dist). Fake in-memory objects stand in
// for Prisma; no network, no database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { BACKEND_DIR } from '../lib/paths.mjs';

const req = createRequire(join(BACKEND_DIR, 'package.json'));
const policy = req(join(BACKEND_DIR, 'dist', 'src', 'attendance', 'attendance-lock.policy.js'));
const { AttendanceService } = req(join(BACKEND_DIR, 'dist', 'src', 'attendance', 'attendance.service.js'));
const { lockScopeOf, lockAttribution, tenantMayManage, employeeMonthLockKey, distinctMonths, monthOf } = policy;

const emp = (tenantId) => ({ employeeId: 'e1', tenantId });
const tw = (tenantId) => ({ employeeId: null, tenantId });

test('lock scope', () => {
  assert.equal(lockScopeOf(emp('TA')), 'EMPLOYEE');
  assert.equal(lockScopeOf(emp(null)), 'EMPLOYEE');
  assert.equal(lockScopeOf(tw('TA')), 'TENANT');
  assert.equal(lockScopeOf(tw(null)), 'LEGACY_GLOBAL');
});

test('employee lock attribution seen from tenant A', () => {
  assert.equal(lockAttribution(emp('TA'), 'TA', 'TA'), 'TENANT');
  assert.equal(lockAttribution(emp(null), 'TA', 'TA'), 'LEGACY');
  assert.equal(lockAttribution(emp('TB'), 'TA', 'TA'), 'CONFLICT');      // foreign stamp on A's employee: enforced, not manageable
  assert.equal(lockAttribution(emp('TA'), 'TA', 'TB'), 'FOREIGN');       // stamped A, employee now B's: B's business
  assert.equal(lockAttribution(emp('TB'), 'TA', 'TB'), 'FOREIGN');
  assert.equal(lockAttribution(emp(null), 'TA', 'TB'), 'FOREIGN');       // legacy row of B's employee
  assert.equal(lockAttribution(emp(null), 'TA', null), 'FOREIGN');       // owner unknown: never guessed
  assert.equal(lockAttribution(emp('TA'), 'TA', null), 'TENANT');        // employee gone: own stamp still own
  assert.equal(lockAttribution(emp('TA'), 'TA', 'TA', true), 'FOREIGN'); // employee owner conflict: platform only
  assert.equal(lockAttribution(emp(null), 'TA', 'TA', true), 'FOREIGN');
});

test('tenant-wide and legacy global rows', () => {
  assert.equal(lockAttribution(tw('TA'), 'TA', null), 'TENANT');
  assert.equal(lockAttribution(tw('TB'), 'TA', null), 'FOREIGN');
  assert.equal(lockAttribution(tw(null), 'TA', null), 'FOREIGN');        // legacy global: never attributed to a tenant
});

test('no tenant → everything FOREIGN (fail closed)', () => {
  for (const t of [null, undefined, '', '   ']) {
    assert.equal(lockAttribution(emp('TA'), t, 'TA'), 'FOREIGN');
    assert.equal(lockAttribution(emp(null), t, null), 'FOREIGN');
    assert.equal(lockAttribution(tw('TA'), t, null), 'FOREIGN');
  }
});

test('only TENANT and LEGACY are manageable by a tenant', () => {
  assert.deepEqual(['TENANT', 'LEGACY', 'CONFLICT', 'FOREIGN'].map(tenantMayManage), [true, true, false, false]);
});

test('advisory key and month helpers', () => {
  assert.equal(employeeMonthLockKey('e1', 2031, 5), 'tw:attendance-lock:e1:2031-05');
  assert.notEqual(employeeMonthLockKey('e1', 2031, 5), employeeMonthLockKey('e2', 2031, 5));
  assert.deepEqual(distinctMonths([{ year: 2032, month: 1 }, { year: 2031, month: 12 }, { year: 2032, month: 1 }]), [{ year: 2031, month: 12 }, { year: 2032, month: 1 }]);
  assert.deepEqual(monthOf('2031-02-28T00:00:00.000Z'), { year: 2031, month: 2 });
});

function service(findMany, owners = { e1: { tenantId: 'TA', agency: { tenantId: 'TA' } } }) {
  const employee = {
    findMany: typeof owners === 'function' ? owners
      : async ({ where }) => where.id.in.filter((id) => owners[id]).map((id) => ({ id, ...owners[id] })),
  };
  const prisma = { attendanceLockedPeriod: { findMany }, employee };
  const svc = new AttendanceService(prisma, {}, { write: async () => {} });
  svc.logger = { error() {}, warn() {}, log() {} };
  return svc;
}

test('lock lookup failure refuses the write (503 LOCK_STATE_UNAVAILABLE), never reads as unlocked', async () => {
  const svc = service(async () => { throw Object.assign(new Error('relation does not exist'), { code: 'P2021' }); });
  await assert.rejects(() => svc.isPeriodLocked(2031, 1, 'e1'), (e) => e.getStatus() === 503 && e.getResponse().code === 'ATTENDANCE.LOCK_STATE_UNAVAILABLE');
});

test('lock lookup matches every tenant stamp of the employee-month, plus the owner tenant-wide lock (BD-41-B)', async () => {
  let where = null;
  const svc = service(async (args) => { where = args.where; return [{ employeeId: 'e1' }]; });
  assert.equal(await svc.isPeriodLocked(2031, 1, 'e1'), true);
  // Employee lock: no tenant filter (a foreign or NULL stamp still blocks).
  // Tenant-wide lock: only the employee's authoritative tenant, resolved server-side.
  assert.deepEqual(where, { year: 2031, month: 1, OR: [{ employeeId: 'e1' }, { employeeId: null, tenantId: 'TA' }] });
  const tenantOnly = service(async () => [{ employeeId: null }]);
  assert.equal(await tenantOnly.isPeriodLocked(2031, 1, 'e1'), true);  // BD-41-B: a tenant-wide lock blocks the tenant's employees
  const none = service(async () => []);
  assert.equal(await none.isPeriodLocked(2031, 1, 'e1'), false);
  assert.equal(await none.isPeriodLocked(2031, 1, null), false);   // no employee: nothing to check
  // Agency tenant when the employee carries no own stamp.
  let w2 = null;
  const viaAgency = service(async (args) => { w2 = args.where; return []; }, { e1: { tenantId: null, agency: { tenantId: 'TB' } } });
  await viaAgency.isPeriodLocked(2031, 1, 'e1');
  assert.deepEqual(w2.OR, [{ employeeId: 'e1' }, { employeeId: null, tenantId: 'TB' }]);
  // Owner unknown: only employee locks can match; no tenant is ever guessed.
  let w3 = null;
  const unknown = service(async (args) => { w3 = args.where; return []; }, {});
  await unknown.isPeriodLocked(2031, 1, 'e1');
  assert.deepEqual(w3.OR, [{ employeeId: 'e1' }]);
  // Owner lookup failure fails closed like the lock lookup.
  const broken = service(async () => [], async () => { throw new Error('db down'); });
  await assert.rejects(() => broken.isPeriodLocked(2031, 1, 'e1'), (e) => e.getStatus() === 503 && e.getResponse().code === 'ATTENDANCE.LOCK_STATE_UNAVAILABLE');
});

test('lock management without a caller is refused', async () => {
  const svc = service(async () => []);
  for (const call of [() => svc.listLockedPeriods(undefined), () => svc.lockPeriod({ year: 2031, month: 1 }, undefined), () => svc.unlockPeriod('x', undefined)]) {
    await assert.rejects(call, (e) => e.getStatus() === 403 && e.getResponse().code === 'ATTENDANCE.CALLER_REQUIRED');
  }
});
