// Outcome accounting for the security suite, on top of node:test.
//
// Every test asserts the SECURE (or explicitly specified) behaviour. Its
// assertions are never weakened to make a run green. Known defects are
// declared up front in ../expectations.mjs, so a run reports:
//
//   PASS         secure behaviour observed, as expected
//   XFAIL        expected failure: a known defect was REPRODUCED (assertion failed)
//   FAIL         unexpected security assertion failure (new finding or regression)
//   XPASS        a declared defect was NOT reproduced (assertion passed)
//   SETUP_ERROR  the test could not run (fixture/setup problem, not a
//                security assertion); never counted as pass or as XFAIL
//   OBSERVED     business-decision-dependent behaviour: recorded against the
//                labelled alternatives of a pending decision, never pass/fail
//
// node:test sees XFAIL / OBSERVED as passing subtests (with a diagnostic) and
// FAIL / XPASS / SETUP_ERROR as failing ones, so its own exit code is honest
// too. The runner re-derives the totals from the JSON results.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { WORK_DIR } from './paths.mjs';
import { EXPECTED_FAILURES } from '../expectations.mjs';
import { trace } from './http.mjs';

const RESULTS_DIR = join(WORK_DIR, 'results');
mkdirSync(RESULTS_DIR, { recursive: true });
const RESULTS_FILE = join(RESULTS_DIR, `${process.pid}.jsonl`);

export class FixtureError extends Error {
  constructor(msg) { super(msg); this.name = 'FixtureError'; this.fixture = true; }
}

function record(entry) {
  appendFileSync(RESULTS_FILE, JSON.stringify({ ...entry, at: new Date().toISOString() }) + '\n');
}

function isAssertion(err) {
  return err && (err.name === 'AssertionError' || err.code === 'ERR_ASSERTION');
}

// secTest('DOC-READ-CROSS-01', { sec: ['SEC-05'], area: 'documents', title }, async (ctx) => {...})
export function secTest(id, meta, fn) {
  const expected = EXPECTED_FAILURES[id];
  test(`${id} ${meta.title}`, async (t) => {
    const ctx = { t, notes: [], note(s) { this.notes.push(String(s).slice(0, 400)); } };
    trace.length = 0;
    let outcome; let error;
    try {
      await fn(ctx);
      outcome = expected ? 'XPASS' : 'PASS';
    } catch (err) {
      error = err;
      if (err?.fixture || !isAssertion(err)) outcome = 'SETUP_ERROR';
      else outcome = expected ? 'XFAIL' : 'FAIL';
    }
    record({
      id, outcome, kind: 'security', area: meta.area, title: meta.title, sec: meta.sec || [],
      expectedFailure: expected || null,
      error: error ? String(error.message || error).slice(0, 700) : null, notes: ctx.notes, requests: trace.slice(0, 12),
    });
    if (outcome === 'XFAIL') { t.diagnostic(`XFAIL (known defect reproduced: ${expected.sec}) — ${String(error.message).slice(0, 200)}`); return; }
    if (outcome === 'XPASS') throw new Error(`XPASS: declared defect not reproduced (${expected.sec}): ${expected.reason}`);
    if (outcome === 'SETUP_ERROR') throw new Error(`SETUP_ERROR: ${error?.message}`);
    if (outcome === 'FAIL') throw error;
  });
}

// Decision-dependent behaviour: run the probe, record what the system does
// and which labelled alternative it matches. Never pass/fail.
// decisionProbe('BD01-SYSADMIN-CROSS-TENANT', { decision: 'BD-01', alternatives: {...} }, async (ctx) => 'label')
export function decisionProbe(id, meta, fn) {
  test(`${id} [decision ${meta.decision}] ${meta.title}`, async (t) => {
    const ctx = { t, notes: [], note(s) { this.notes.push(String(s).slice(0, 400)); } };
    trace.length = 0;
    let observed; let error;
    try { observed = await fn(ctx); } catch (err) { error = err; }
    const outcome = error ? 'SETUP_ERROR' : 'OBSERVED';
    record({
      id, outcome, kind: 'decision', area: meta.area, title: meta.title, sec: meta.sec || [], decision: meta.decision,
      alternatives: meta.alternatives, observed: observed ?? null,
      error: error ? String(error.message || error).slice(0, 700) : null, notes: ctx.notes, requests: trace.slice(0, 12),
    });
    if (error) throw new Error(`SETUP_ERROR: ${error.message}`);
    t.diagnostic(`OBSERVED ${meta.decision}: ${observed}`);
  });
}

// Fixture precondition: throws FixtureError (=> SETUP_ERROR), never an assertion.
export function need(cond, msg) { if (!cond) throw new FixtureError(msg); }

export function assertDenied(r, msg) {
  assert.ok([401, 403, 404].includes(r.status), `${msg}: expected 401/403/404, got HTTP ${r.status}`);
}
export function assertOk(r, msg) {
  need(r.status !== 429, `${msg}: throttled (429)`);
  need(r.status < 500, `${msg}: server error HTTP ${r.status} ${JSON.stringify(r.body ?? '').slice(0, 200)}`);
  // A positive request rejected by input validation means the TEST INPUT or
  // fixture is wrong, not that access control worked or failed.
  need(r.status !== 400 && r.status !== 422, `${msg}: request rejected by validation (HTTP ${r.status}) — test input/fixture problem: ${JSON.stringify(r.body ?? '').slice(0, 200)}`);
  assert.ok(r.status >= 200 && r.status < 300, `${msg}: expected 2xx, got HTTP ${r.status} ${JSON.stringify(r.body ?? '').slice(0, 200)}`);
}

export { assert };
