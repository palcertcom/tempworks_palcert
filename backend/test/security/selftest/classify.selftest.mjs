// Harness self-tests (REV-010): the classifier can only report XFAIL for a
// SecurityViolation that matches the declared defect, and never for an
// infrastructure error, a fixture error or an unrelated assertion.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ACCEPTABLE, FixtureError, InfraError, OUTCOMES, SecurityViolation, classify, matchesExpectation } from '../lib/classify.mjs';
import { EXPECTED_FAILURES } from '../expectations.mjs';
import { MANIFEST } from '../manifest.mjs';
import { SECURITY_DIR } from '../lib/paths.mjs';

const EXP = { sec: 'SEC-X', invariant: 'NO_FOREIGN_DATA', signature: { status: [200], details: { leaked: ['D_B1'] } } };
const V = (inv = 'NO_FOREIGN_DATA', details = { status: 200, leaked: ['D_B1'] }) => new SecurityViolation(inv, 'violated', details);
const ok = { method: 'GET', path: '/x', status: 200 };
const assertionError = () => { try { assert.ok(false, 'unrelated'); } catch (e) { return e; } };

test('matching violation → XFAIL', () => assert.equal(classify({ expectation: EXP, error: V(), trace: [ok] }).outcome, 'XFAIL'));
test('violation without expectation → FAIL', () => assert.equal(classify({ error: V(), trace: [ok] }).outcome, 'FAIL'));
test('different invariant → FAIL', () => assert.equal(classify({ expectation: EXP, error: V('ACCESS_DENIED', { status: 200 }) }).outcome, 'FAIL'));
test('status outside the signature → FAIL', () => assert.equal(classify({ expectation: EXP, error: V('NO_FOREIGN_DATA', { status: 206, leaked: ['D_B1'] }) }).outcome, 'FAIL'));
test('different detail → FAIL', () => assert.equal(classify({ expectation: EXP, error: V('NO_FOREIGN_DATA', { status: 200, leaked: ['D_B2'] }) }).outcome, 'FAIL'));
test('includes: superset matches, subset does not', () => {
  const exp = { ...EXP, signature: { includes: { leaked: ['A', 'B'] } } };
  assert.equal(matchesExpectation(V('NO_FOREIGN_DATA', { leaked: ['A', 'B', 'C'] }), exp).ok, true);
  assert.equal(matchesExpectation(V('NO_FOREIGN_DATA', { leaked: ['A'] }), exp).ok, false);
  assert.equal(matchesExpectation(V('NO_FOREIGN_DATA', {}), exp).ok, false);
});
test('HTTP 500 anywhere in the trace → INFRA_ERROR even with a matching violation', () =>
  assert.equal(classify({ expectation: EXP, error: V(), trace: [ok, { method: 'GET', path: '/y', status: 500 }] }).outcome, 'INFRA_ERROR'));
test('HTTP 503 in a passing test → INFRA_ERROR', () => assert.equal(classify({ trace: [{ method: 'GET', path: '/y', status: 503 }] }).outcome, 'INFRA_ERROR'));
test('HTTP 429 after retries → INFRA_ERROR', () => assert.equal(classify({ expectation: EXP, error: V(), trace: [{ method: 'GET', path: '/y', status: 429 }] }).outcome, 'INFRA_ERROR'));
test('declared application 429 (app429) is not an infrastructure anomaly; an undeclared 429 still is', () => {
  assert.equal(classify({ trace: [{ method: 'POST', path: '/auth/2fa/resend', status: 429, code: 'AUTH.TWO_FACTOR_RESEND_LIMIT', app429: true }] }).outcome, 'PASS');
  assert.equal(classify({ trace: [{ method: 'POST', path: '/auth/2fa/resend', status: 429, code: 'AUTH.TWO_FACTOR_RESEND_LIMIT' }] }).outcome, 'INFRA_ERROR');
});
test('declared fail-closed 5xx (app5xx) is not an infrastructure anomaly; an undeclared 5xx still is', () => {
  assert.equal(classify({ trace: [{ method: 'POST', path: '/attendance', status: 503, code: 'ATTENDANCE.LOCK_STATE_UNAVAILABLE', app5xx: true }] }).outcome, 'PASS');
  assert.equal(classify({ trace: [{ method: 'POST', path: '/attendance', status: 503, code: 'ATTENDANCE.LOCK_STATE_UNAVAILABLE' }] }).outcome, 'INFRA_ERROR');
  assert.equal(classify({ trace: [{ method: 'POST', path: '/attendance', status: 503, code: 'ATTENDANCE.LOCK_STATE_UNAVAILABLE', app5xx: true }, { method: 'GET', path: '/y', status: 500 }] }).outcome, 'INFRA_ERROR');
});
test('malformed JSON → INFRA_ERROR', () => assert.equal(classify({ expectation: EXP, error: V(), trace: [{ ...ok, malformed: true }] }).outcome, 'INFRA_ERROR'));
test('network error → INFRA_ERROR', () => assert.equal(classify({ expectation: EXP, error: new InfraError('ECONNRESET'), trace: [{ method: 'GET', path: '/y', status: null, network: 'ECONNRESET' }] }).outcome, 'INFRA_ERROR'));
test('fixture error (missing record, failed positive setup) → SETUP_ERROR, never XFAIL', () =>
  assert.equal(classify({ expectation: EXP, error: new FixtureError('record missing'), trace: [ok] }).outcome, 'SETUP_ERROR'));
test('unrelated assertion in a test with a declared defect → FAIL, never XFAIL', () =>
  assert.equal(classify({ expectation: EXP, error: assertionError(), trace: [ok] }).outcome, 'FAIL'));
test('unrelated assertion without expectation → FAIL', () => assert.equal(classify({ error: assertionError(), trace: [ok] }).outcome, 'FAIL'));
test('declared defect not reproduced → XPASS', () => assert.equal(classify({ expectation: EXP, trace: [ok] }).outcome, 'XPASS'));
test('no error, no expectation → PASS', () => assert.equal(classify({ trace: [ok] }).outcome, 'PASS'));
test('TypeError in test code → SETUP_ERROR', () => assert.equal(classify({ expectation: EXP, error: new TypeError('x is undefined') }).outcome, 'SETUP_ERROR'));
test('decision probe: completes → OBSERVED; throws → SETUP_ERROR; 5xx → INFRA_ERROR', () => {
  assert.equal(classify({ kind: 'decision', trace: [ok] }).outcome, 'OBSERVED');
  assert.equal(classify({ kind: 'decision', error: new Error('boom') }).outcome, 'SETUP_ERROR');
  assert.equal(classify({ kind: 'decision', trace: [{ ...ok, status: 502 }] }).outcome, 'INFRA_ERROR');
});
test('blocked area → BLOCKED, not acceptable', () => {
  assert.equal(classify({ blocked: 'area blocked' }).outcome, 'BLOCKED');
  assert.ok(!ACCEPTABLE.includes('BLOCKED'));
});
test('only PASS, XFAIL and OBSERVED are acceptable', () => assert.deepEqual([...ACCEPTABLE].sort(), ['OBSERVED', 'PASS', 'XFAIL']));

// ── Expectation register integrity ─────────────────────────────────────────
const HELPER_DEFAULTS = { NO_FOREIGN_DATA: 'noForeignData(', FOREIGN_ROW_UNCHANGED: 'rowUnchanged(', NO_FOREIGN_WRITE: 'noForeignWrite(', ACCESS_DENIED: 'assertDenied(' };
test('every expectation is complete and defect-specific', () => {
  for (const [id, e] of Object.entries(EXPECTED_FAILURES)) {
    for (const k of ['sec', 'invariant', 'signature', 'evidence', 'reason', 'basis']) assert.ok(e[k], `${id}: missing ${k}`);
    assert.match(e.sec, /^SEC-\d+/, `${id}: sec must name a SEC-xx finding`);
    const s = e.signature;
    assert.ok(s.status || s.details || s.includes, `${id}: signature must constrain status, details or includes`);
    if (s.status) assert.ok(s.status.every((x) => x >= 200 && x < 500), `${id}: a 5xx can never be an expected signature`);
  }
});
test('every expectation names a manifest security test whose source can throw that invariant', () => {
  const byId = new Map(MANIFEST.map((m) => [m.id, m]));
  for (const [id, e] of Object.entries(EXPECTED_FAILURES)) {
    const m = byId.get(id);
    assert.ok(m, `${id}: not in the manifest`);
    assert.equal(m.kind, 'security', `${id}: expectation on a non-security test`);
    const src = readFileSync(join(SECURITY_DIR, 'tests', m.file), 'utf8');
    const direct = src.includes(`'${e.invariant}'`);
    const viaHelper = HELPER_DEFAULTS[e.invariant] && src.includes(HELPER_DEFAULTS[e.invariant]);
    assert.ok(direct || viaHelper, `${id}: invariant ${e.invariant} is never thrown in ${m.file}`);
  }
});
test('outcome vocabulary is closed', () => assert.deepEqual(OUTCOMES, ['PASS', 'XFAIL', 'FAIL', 'XPASS', 'SETUP_ERROR', 'INFRA_ERROR', 'OBSERVED', 'BLOCKED']));
