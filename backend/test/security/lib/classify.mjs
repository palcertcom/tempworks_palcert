// Outcome classification for one test (REV-010). PURE: no I/O, no globals,
// so it is unit-tested directly by selftest/classify.selftest.mjs.
//
// Error classes thrown by tests:
//   SecurityViolation  the security invariant a test checks does not hold.
//                      Carries a stable `invariant` name and structured
//                      `details` (HTTP status of the governing request, the
//                      leaked/changed items, …). This is the ONLY error that
//                      can ever be counted as a reproduced defect (XFAIL).
//   FixtureError       a precondition of the test is not met (missing seed
//                      record, positive setup step refused, positive control
//                      cannot discriminate). Never a security result.
//   InfraError         the transport or the server misbehaved: network error,
//                      timeout, HTTP 5xx, HTTP 429 after retries, malformed
//                      JSON. Never a security result.
//   AssertionError     any other assertion (positive-path checks). A failing
//                      one is an unexpected failure (FAIL), never an XFAIL.
//
// Outcomes:
//   PASS         the test completed and no defect is declared for it
//   XFAIL        a SecurityViolation was thrown AND it matches the declared
//                expectation (same invariant, status within the declared
//                set, every declared detail equal); nothing else qualifies
//   FAIL         unexpected failure: an undeclared SecurityViolation, a
//                SecurityViolation that does not match the declared signature,
//                or any failing AssertionError
//   XPASS        a defect is declared but the test completed without violation
//   SETUP_ERROR  FixtureError, or an unclassified exception in the test code
//   INFRA_ERROR  InfraError, or any infrastructure anomaly anywhere in the
//                test's request trace (even if the test itself "passed")
//   OBSERVED     a decision probe completed (business decision pending)
//   BLOCKED      not evaluated: the fixture marked the test's area BLOCKED
// Only PASS, XFAIL and OBSERVED are acceptable for a successful run.

export const OUTCOMES = Object.freeze(['PASS', 'XFAIL', 'FAIL', 'XPASS', 'SETUP_ERROR', 'INFRA_ERROR', 'OBSERVED', 'BLOCKED']);
export const ACCEPTABLE = Object.freeze(['PASS', 'XFAIL', 'OBSERVED']);

export class SecurityViolation extends Error {
  constructor(invariant, message, details = {}) {
    super(`[${invariant}] ${message}`);
    this.name = 'SecurityViolation';
    this.invariant = invariant;
    this.details = details;
  }
}
export class FixtureError extends Error {
  constructor(msg) { super(msg); this.name = 'FixtureError'; this.fixture = true; }
}
export class InfraError extends Error {
  constructor(msg, details = {}) { super(msg); this.name = 'InfraError'; this.infra = true; this.details = details; }
}

const isAssertion = (e) => e && (e.name === 'AssertionError' || e.code === 'ERR_ASSERTION');
const isViolation = (e) => e && e.name === 'SecurityViolation' && typeof e.invariant === 'string';
const isFixture = (e) => e && (e.name === 'FixtureError' || e.fixture === true);
const isInfra = (e) => e && (e.name === 'InfraError' || e.infra === true);

function deepEqual(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

// Does a thrown SecurityViolation match a declared expectation?
export function matchesExpectation(err, exp) {
  if (!isViolation(err) || !exp) return { ok: false, why: 'not a security violation' };
  if (err.invariant !== exp.invariant) return { ok: false, why: `invariant ${err.invariant} ≠ declared ${exp.invariant}` };
  const d = err.details || {};
  const sig = exp.signature || {};
  if (sig.status && !sig.status.includes(d.status)) return { ok: false, why: `HTTP ${d.status} not in declared ${JSON.stringify(sig.status)}` };
  for (const [k, v] of Object.entries(sig.details || {})) {
    if (!deepEqual(d[k], v)) return { ok: false, why: `detail ${k}=${JSON.stringify(d[k])} ≠ declared ${JSON.stringify(v)}` };
  }
  // `includes`: the detail array must contain at least the declared items
  // (used where the full set depends on unrelated rows, e.g. seed users).
  for (const [k, v] of Object.entries(sig.includes || {})) {
    if (!Array.isArray(d[k]) || !v.every((x) => d[k].includes(x))) {
      return { ok: false, why: `detail ${k}=${JSON.stringify(d[k])} does not include declared ${JSON.stringify(v)}` };
    }
  }
  return { ok: true };
}

// One infrastructure anomaly in a trace entry? (entries come from lib/http.mjs)
export function infraAnomaly(entry) {
  if (!entry || typeof entry !== 'object') return null;
  if (entry.network) return `network error on ${entry.method} ${entry.path}: ${entry.network}`;
  if (entry.status >= 500 && !entry.app5xx) return `HTTP ${entry.status} on ${entry.method} ${entry.path}`;
  if (entry.status === 429 && !entry.app429) return `HTTP 429 (throttled after retries) on ${entry.method} ${entry.path}`;
  if (entry.malformed) return `malformed JSON response on ${entry.method} ${entry.path}`;
  return null;
}

// classify({ kind: 'security'|'decision', expectation, error, trace, blocked })
export function classify({ kind = 'security', expectation = null, error = null, trace = [], blocked = null } = {}) {
  if (blocked) return { outcome: 'BLOCKED', reason: blocked };
  const anomalies = trace.map(infraAnomaly).filter(Boolean);
  if (isInfra(error)) return { outcome: 'INFRA_ERROR', reason: error.message };
  if (anomalies.length) return { outcome: 'INFRA_ERROR', reason: anomalies.join('; ') };
  if (kind === 'decision') {
    if (!error) return { outcome: 'OBSERVED', reason: null };
    return { outcome: 'SETUP_ERROR', reason: `decision probe did not complete: ${error.message}` };
  }
  if (!error) return expectation
    ? { outcome: 'XPASS', reason: `declared defect not reproduced (${expectation.sec}: ${expectation.invariant})` }
    : { outcome: 'PASS', reason: null };
  if (isFixture(error)) return { outcome: 'SETUP_ERROR', reason: error.message };
  if (isViolation(error)) {
    if (!expectation) return { outcome: 'FAIL', reason: `undeclared security violation: ${error.message}` };
    const m = matchesExpectation(error, expectation);
    if (m.ok) return { outcome: 'XFAIL', reason: `${expectation.sec}: ${expectation.invariant} reproduced` };
    return { outcome: 'FAIL', reason: `security violation does not match the declared defect (${m.why}): ${error.message}` };
  }
  if (isAssertion(error)) {
    return { outcome: 'FAIL', reason: expectation ? `unrelated assertion failed in a test with a declared defect: ${error.message}` : error.message };
  }
  return { outcome: 'SETUP_ERROR', reason: `unclassified exception (${error.name || 'Error'}): ${error.message}` };
}
