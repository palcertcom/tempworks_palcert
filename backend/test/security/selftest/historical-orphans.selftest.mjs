// Doc 100 (F-3 / F-6 / F-7) — component tests of the pure helpers (compiled to
// dist): foreign-key error recognition (409 only for 23503 / 23001 / P2003,
// never for other database failures), the destructive-operations freeze
// (off by default, fail closed on an unknown value), the employee history
// error, and the workflow missing-person helpers. No network, no database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { BACKEND_DIR } from '../lib/paths.mjs';

const req = createRequire(join(BACKEND_DIR, 'package.json'));
const dist = (...p) => req(join(BACKEND_DIR, 'dist', 'src', ...p));
const { foreignKeyViolationOf, referencedRecordsConflict, REFERENCED_RECORDS_CODE } = dist('common', 'errors', 'referential-integrity.js');
const { destructiveOperationsFrozen, assertDestructiveOperationsAllowed, FREEZE_ENV } = dist('common', 'destructive-operations-freeze.js');
const { employeeHistoryProtectedError, EMPLOYEE_HISTORY_PROTECTED_CODE } = dist('employees', 'employee-history-protection.js');
const { workflowPersonMissingError, missingPersonLabel, personRowVisible, WORKFLOW_PERSON_MISSING_CODE } = dist('pipeline', 'workflow-orphan.js');

// Error shapes as Prisma 7 + @prisma/adapter-pg produce them (verified on PG 18).
const adapter = (originalCode) => ({ name: 'DriverAdapterError', cause: { originalCode, kind: 'postgres' } });
const prismaKnown = (code, originalCode) => Object.assign(new Error('x'), { name: 'PrismaClientKnownRequestError', code, meta: { driverAdapterError: adapter(originalCode) } });

test('F-3: foreign-key failures are recognised', () => {
  assert.equal(foreignKeyViolationOf(prismaKnown('P2003', '23001')), 'P2003');            // model delete, ON DELETE RESTRICT
  assert.equal(foreignKeyViolationOf(prismaKnown('P2003', '23503')), 'P2003');            // model insert, missing parent
  assert.equal(foreignKeyViolationOf(prismaKnown('P2010', '23001')), '23001');            // raw query, RESTRICT
  assert.equal(foreignKeyViolationOf(prismaKnown('P2010', '23503')), '23503');            // raw query, FK
  assert.equal(foreignKeyViolationOf(Object.assign(new Error('x'), adapter('23503'))), '23503');
  assert.equal(foreignKeyViolationOf(Object.assign(new Error('fk'), { code: '23503', severity: 'ERROR' })), '23503'); // node-postgres
});

test('F-3: other database failures are NOT turned into 409', () => {
  assert.equal(foreignKeyViolationOf(prismaKnown('P2010', '22012')), null);               // division by zero
  assert.equal(foreignKeyViolationOf(prismaKnown('P2010', '23505')), null);               // unique violation
  assert.equal(foreignKeyViolationOf(prismaKnown('P2002', '23505')), null);
  assert.equal(foreignKeyViolationOf(prismaKnown('P2025', undefined)), null);             // record not found
  assert.equal(foreignKeyViolationOf(Object.assign(new Error('x'), { code: '40001', severity: 'ERROR' })), null);
  assert.equal(foreignKeyViolationOf(Object.assign(new Error('x'), { code: '23503' })), null); // no severity: not a pg error
  assert.equal(foreignKeyViolationOf(new Error('23503')), null);
  assert.equal(foreignKeyViolationOf(null), null);
  assert.equal(foreignKeyViolationOf('23503'), null);
});

test('F-3: the 409 carries a fixed code and message, no database detail', () => {
  const e = referencedRecordsConflict();
  assert.equal(e.getStatus(), 409);
  const body = e.getResponse();
  assert.equal(body.code, REFERENCED_RECORDS_CODE);
  assert.doesNotMatch(JSON.stringify(body), /fkey|constraint|SELECT|DELETE|23503|23001|employeeId/i);
});

test('F-7: the freeze is off by default and fails closed on an unknown value', () => {
  assert.equal(destructiveOperationsFrozen({}), false);
  for (const v of ['', 'false', '0', ' FALSE ']) assert.equal(destructiveOperationsFrozen({ [FREEZE_ENV]: v }), false, v);
  for (const v of ['true', '1', 'TRUE', 'yes', 'on', 'garbage']) assert.equal(destructiveOperationsFrozen({ [FREEZE_ENV]: v }), true, v);
  assert.doesNotThrow(() => assertDestructiveOperationsAllowed('permanent-delete', {}));
  for (const op of ['permanent-delete', 'database-cleanup']) {
    assert.throws(() => assertDestructiveOperationsAllowed(op, { [FREEZE_ENV]: 'true' }), (e) => e.getStatus() === 409 && e.getResponse().code === 'GENERIC.DESTRUCTIVE_OPERATIONS_FROZEN' && e.getResponse().params.operation === op);
  }
});

test('F-2: the history error is a 409 with counts only', () => {
  const e = employeeHistoryProtectedError({ attendance: 3, contracts: 1, financial: 0 });
  assert.equal(e.getStatus(), 409);
  assert.equal(e.getResponse().code, EMPLOYEE_HISTORY_PROTECTED_CODE);
  assert.deepEqual(e.getResponse().params, { attendance: 3, contracts: 1, financial: 0 });
});

test('F-6: missing persons — business error, label without link, platform-only visibility', () => {
  for (const kind of ['CANDIDATE', 'EMPLOYEE']) {
    const e = workflowPersonMissingError(kind);
    assert.equal(e.getStatus(), 409);
    assert.equal(e.getResponse().code, WORKFLOW_PERSON_MISSING_CODE);
    const l = missingPersonLabel(kind);
    assert.equal(l.personMissing, true);
    assert.equal(l.profileLink, null);
    assert.equal(l.personLabel, kind === 'CANDIDATE' ? 'DELETED_CANDIDATE' : 'DELETED_EMPLOYEE');
  }
  assert.equal(personRowVisible(null, false), false);
  assert.equal(personRowVisible(undefined, false), false);
  assert.equal(personRowVisible(null, true), true);
  assert.equal(personRowVisible({ id: 'x' }, false), true);
});
