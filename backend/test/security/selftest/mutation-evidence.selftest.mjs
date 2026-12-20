// Phase 5 (A9) — mutation evidence classes: only an assertion failure or a
// DECLARED expected constraint counts; infrastructure noise never does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyControl, classifyEvidence } from '../lib/mutation-evidence.mjs';

const C = { expect: ['T-1', 'T-2'] };
const ok = { loadFailures: 0, nodeTestExit: 1 };

test('assertion failure of a declared guarding test → CAUGHT (ASSERTION)', () => {
  const r = classifyControl(C, { ...ok, notPassing: [{ id: 'T-1', outcome: 'FAIL', violation: 'X' }] });
  assert.equal(r.verdict, 'CAUGHT'); assert.equal(r.accepted[0].class, 'ASSERTION');
});
test('INFRA_ERROR only → NOT_CAUGHT (infra is never evidence)', () => {
  const r = classifyControl(C, { ...ok, notPassing: [{ id: 'T-1', outcome: 'INFRA_ERROR' }] });
  assert.equal(r.verdict, 'NOT_CAUGHT'); assert.equal(r.evidence[0].class, 'INFRA');
});
test('SETUP_ERROR only → NOT_CAUGHT', () => assert.equal(classifyControl(C, { ...ok, notPassing: [{ id: 'T-2', outcome: 'SETUP_ERROR' }] }).verdict, 'NOT_CAUGHT'));
test('XPASS / BLOCKED → NOT_CAUGHT', () => {
  assert.equal(classifyControl(C, { ...ok, notPassing: [{ id: 'T-1', outcome: 'XPASS' }] }).verdict, 'NOT_CAUGHT');
  assert.equal(classifyControl(C, { ...ok, notPassing: [{ id: 'T-1', outcome: 'BLOCKED' }] }).verdict, 'NOT_CAUGHT');
});
test('a failure of a test that is NOT declared as guarding → NOT_CAUGHT', () => assert.equal(classifyControl(C, { ...ok, notPassing: [{ id: 'Z-9', outcome: 'FAIL' }] }).verdict, 'NOT_CAUGHT'));
test('nothing failing → NOT_CAUGHT', () => assert.equal(classifyControl(C, { ...ok, notPassing: [] }).verdict, 'NOT_CAUGHT'));
test('declared constraint refusal on the declared test with the declared code → CAUGHT (EXPECTED_CONSTRAINT)', () => {
  const c = { ...C, constraintEvidence: [{ testId: 'T-2', code: 'DB_CHECK_23514' }] };
  const r = classifyControl(c, { ...ok, notPassing: [{ id: 'T-2', outcome: 'INFRA_ERROR', violation: 'DB_CHECK_23514' }] });
  assert.equal(r.verdict, 'CAUGHT'); assert.equal(r.accepted[0].class, 'EXPECTED_CONSTRAINT');
});
test('constraint refusal with another code, or on another test → not accepted', () => {
  const c = { ...C, constraintEvidence: [{ testId: 'T-2', code: 'DB_CHECK_23514' }] };
  assert.equal(classifyControl(c, { ...ok, notPassing: [{ id: 'T-2', outcome: 'INFRA_ERROR', violation: 'DB_UNIQUE_23505' }] }).verdict, 'NOT_CAUGHT');
  assert.equal(classifyControl(c, { ...ok, notPassing: [{ id: 'T-1', outcome: 'INFRA_ERROR', violation: 'DB_CHECK_23514' }] }).verdict, 'NOT_CAUGHT');
});
test('a load failure (syntax error / missing module) makes the run INVALID even with assertion failures', () => {
  const r = classifyControl(C, { loadFailures: 1, nodeTestExit: 1, notPassing: [{ id: 'T-1', outcome: 'FAIL' }] });
  assert.equal(r.verdict, 'INVALID_RUN'); assert.equal(r.accepted.length, 0);
});
test('a test process killed by a signal / without exit status is INVALID_RUN', () => {
  assert.equal(classifyControl(C, { loadFailures: 0, nodeTestExit: null, signal: 'SIGKILL', notPassing: [{ id: 'T-1', outcome: 'FAIL' }] }).verdict, 'INVALID_RUN');
  assert.equal(classifyControl(C, { loadFailures: 0, nodeTestExit: undefined, notPassing: [{ id: 'T-1', outcome: 'FAIL' }] }).verdict, 'INVALID_RUN');
});
test('classifyEvidence: FAIL is ASSERTION; everything else without a declaration is INFRA', () => {
  assert.equal(classifyEvidence({ id: 'a', outcome: 'FAIL' }), 'ASSERTION');
  for (const o of ['INFRA_ERROR', 'SETUP_ERROR', 'XPASS', 'BLOCKED']) assert.equal(classifyEvidence({ id: 'a', outcome: o }), 'INFRA');
});
