// Phase 5 (A9) — classification of negative-control (mutation) evidence.
// PURE: unit-tested by selftest/mutation-evidence.selftest.mjs.
//
// A mutation is only CAUGHT by evidence that the guarded rule itself was
// exercised and found broken:
//   ASSERTION            a declared guarding test FAILED on an assertion or a
//                        SecurityViolation (outcome FAIL)
//   EXPECTED_CONSTRAINT  a declared guarding test was refused by a database
//                        constraint the control DECLARES as its second line
//                        of defence ({ testId, code }) — accepted only when
//                        declared, and only for that test and that code
//   INFRA                anything else that is not a pass: INFRA_ERROR,
//                        SETUP_ERROR, XPASS, BLOCKED, an undeclared refusal,
//                        a crash — NEVER accepted as evidence
// A run in which any test file failed to LOAD (syntax error, missing module
// — typically the mutation broke the build) or the test process did not
// exit normally is INVALID_RUN, whatever the outcomes say.
export const EVIDENCE = Object.freeze(['ASSERTION', 'EXPECTED_CONSTRAINT', 'INFRA']);

export function classifyEvidence(entry, constraintEvidence = []) {
  if (entry.outcome === 'FAIL') return 'ASSERTION';
  const declared = constraintEvidence.find((c) => c.testId === entry.id);
  if (declared && entry.violation === declared.code) return 'EXPECTED_CONSTRAINT';
  return 'INFRA';
}

/**
 * @param control  { expect: string[], constraintEvidence?: [{ testId, code }] }
 * @param run      { notPassing: [{ id, outcome, violation }], loadFailures, nodeTestExit, signal? }
 */
export function classifyControl(control, run) {
  const byId = new Map(run.notPassing.map((x) => [x.id, x]));
  const evidence = control.expect.filter((id) => byId.has(id)).map((id) => ({ id, outcome: byId.get(id).outcome, class: classifyEvidence(byId.get(id), control.constraintEvidence ?? []) }));
  const accepted = evidence.filter((e) => e.class !== 'INFRA');
  if ((run.loadFailures ?? 0) > 0 || run.signal || run.nodeTestExit === null || run.nodeTestExit === undefined) {
    return { verdict: 'INVALID_RUN', evidence, accepted: [], reason: 'a test file failed to load or the test process did not exit normally' };
  }
  if (!accepted.length) return { verdict: 'NOT_CAUGHT', evidence, accepted, reason: evidence.length ? 'only infrastructure / setup evidence (not accepted)' : 'every guarding test still passes' };
  return { verdict: 'CAUGHT', evidence, accepted, reason: accepted.map((e) => `${e.id}:${e.class}`).join(', ') };
}
