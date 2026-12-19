// Phase 7A (NC-07) — application-level translation of the TW-006 database
// CHECK rejection (dist/src/contracts/contract-constraints.js): every shape in
// which the rejection can reach the service (Prisma known-request error with
// the database message, driver-adapter error with the constraint, raw pg
// error) is recognised, nothing else is, and the answer is a controlled 409
// with a stable, localized code — never an unexplained 500.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { BACKEND_DIR } from '../lib/paths.mjs';

const req = createRequire(join(BACKEND_DIR, 'package.json'));
const X = req(join(BACKEND_DIR, 'dist', 'src', 'contracts', 'contract-constraints.js'));
const NAME = 'employment_contracts_termination_not_contract_doc_chk';

test('the constraint name matches the migration', () => assert.equal(X.TERMINATION_NOT_CONTRACT_DOC_CHECK, NAME));

test('every error shape carrying the CHECK is recognised', () => {
  const shapes = [
    { code: '23514', constraint: NAME, message: `new row for relation "employment_contracts" violates check constraint "${NAME}"` }, // raw pg
    { code: 'P2004', message: 'A constraint failed on the database', meta: { database_error: `violates check constraint "${NAME}"` } }, // Prisma known
    { name: 'PrismaClientUnknownRequestError', message: `Error occurred during query execution: ... check constraint "${NAME}"` },
    { message: 'Invalid `prisma.employmentContract.update()` invocation', meta: { driverAdapterError: { cause: { kind: 'CheckViolation', constraint: NAME } } } },
    { message: 'wrapped', cause: { code: '23514', constraint: NAME } },
  ];
  for (const s of shapes) assert.equal(X.isTerminationDocumentCheckViolation(s), true, JSON.stringify(s));
});

test('other errors are not translated (they keep their own handling)', () => {
  for (const s of [null, undefined, 'x', {}, new Error('boom'),
    { code: '23514', constraint: 'some_other_check', message: 'violates check constraint "some_other_check"' },
    { code: 'P2002', message: 'Unique constraint failed on the fields: (`terminationDocumentId`)' },
    { code: '23505', constraint: 'employment_contracts_terminationDocumentId_key' }]) {
    assert.equal(X.isTerminationDocumentCheckViolation(s), false, String(JSON.stringify(s)));
  }
  const circular = { message: 'loop' }; circular.meta = circular;
  assert.equal(X.isTerminationDocumentCheckViolation(circular), false, 'a circular error object does not throw');
});

test('the answer is a controlled 409 with a stable code', () => {
  const e = X.terminationDocumentConflict();
  assert.equal(e.getStatus(), 409);
  assert.equal(e.getResponse().code, 'CONTRACT.TERMINATION_DOCUMENT_CONFLICT');
});
