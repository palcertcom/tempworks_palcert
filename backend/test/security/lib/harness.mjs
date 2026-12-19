// Outcome accounting for the security suite, on top of node:test (REV-010).
//
// Every test asserts the SECURE (or explicitly specified) behaviour; the
// assertions are never weakened to make a run green. The security check of a
// test throws a SecurityViolation naming the violated invariant; a known
// defect is declared in ../expectations.mjs with that invariant and its
// expected failure signature. Classification is done by the pure
// lib/classify.mjs (see there for the outcome definitions):
//
//   PASS / XFAIL / OBSERVED                          acceptable
//   FAIL / XPASS / SETUP_ERROR / INFRA_ERROR / BLOCKED  not acceptable
//
// node:test sees acceptable outcomes as passing subtests (with a diagnostic)
// and every other outcome as a failing one, so its own exit code is honest
// too. The runner re-derives everything from the JSON results and reconciles
// them against the committed manifest.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EVIDENCE_DIR, WORK_DIR } from './paths.mjs';
import { EXPECTED_FAILURES } from '../expectations.mjs';
import { trace } from './http.mjs';
import { ACCEPTABLE, FixtureError, InfraError, SecurityViolation, classify } from './classify.mjs';

export { FixtureError, InfraError, SecurityViolation };

const RESULTS_DIR = process.env.SECFIX_RESULTS_DIR || join(WORK_DIR, 'results');
mkdirSync(RESULTS_DIR, { recursive: true });
const RESULTS_FILE = join(RESULTS_DIR, `${process.pid}.jsonl`);

// Fixture status (REV-014): areas BLOCKED by the build are not evaluated;
// areas QUALIFIED carry the qualification into every result.
function fixtureStatus() {
  const f = join(EVIDENCE_DIR, 'fixture-build.json');
  if (process.env.SECFIX_SELFTEST === '1' || !existsSync(f)) return { blockedAreas: [], qualifiedAreas: [], qualifications: [] };
  try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return { blockedAreas: ['*'], qualifiedAreas: [], qualifications: [] }; }
}
const FIXTURE = fixtureStatus();
function blockedReason(area) {
  if (FIXTURE.blockedAreas?.includes('*')) return 'fixture-build.json unreadable';
  if (FIXTURE.blockedAreas?.includes(area)) return `fixture area "${area}" BLOCKED: ${FIXTURE.qualifications.filter((q) => q.status === 'unsatisfied' && q.affectedAreas.includes(area)).map((q) => q.id).join(', ')}`;
  return null;
}
function qualificationsFor(area) {
  if (!FIXTURE.qualifiedAreas?.includes(area)) return [];
  return FIXTURE.qualifications.filter((q) => q.status !== 'unsatisfied' && q.affectedAreas.includes(area)).map((q) => q.id);
}

function record(entry) {
  appendFileSync(RESULTS_FILE, JSON.stringify({ ...entry, at: new Date().toISOString() }) + '\n');
}
const errInfo = (e) => (e ? {
  name: e.name, message: String(e.message || e).slice(0, 700),
  ...(e.invariant ? { invariant: e.invariant, details: e.details } : {}),
} : null);

function makeCtx(t) {
  return { t, notes: [], note(s) { this.notes.push(String(s).slice(0, 400)); } };
}

async function runOne(id, kind, meta, fn, t) {
  const ctx = makeCtx(t);
  trace.length = 0;
  const expectation = kind === 'security' ? (EXPECTED_FAILURES[id] || null) : null;
  const blocked = blockedReason(meta.area);
  let error = null; let observed;
  if (!blocked) {
    try { observed = await fn(ctx); } catch (err) { error = err; }
  }
  const { outcome, reason } = classify({ kind, expectation, error, trace: [...trace], blocked });
  record({
    id, outcome, reason, kind, area: meta.area, title: meta.title, sec: meta.sec || [],
    ...(kind === 'decision' ? { decision: meta.decision, alternatives: meta.alternatives, observed: observed ?? null } : {}),
    expectedFailure: expectation ? { sec: expectation.sec, invariant: expectation.invariant } : null,
    qualifiedBy: qualificationsFor(meta.area),
    error: errInfo(error), notes: ctx.notes, requests: trace.slice(0, 16).map((x) => x.text),
  });
  if (ACCEPTABLE.includes(outcome)) { t.diagnostic(`${outcome}${reason ? ' — ' + String(reason).slice(0, 200) : ''}`); return; }
  throw new Error(`${outcome}: ${reason}`);
}

// secTest('DOC-READ-CROSS-01', { sec: ['SEC-05'], area: 'documents', title }, async (ctx) => {...})
export function secTest(id, meta, fn) {
  test(`${id} ${meta.title}`, (t) => runOne(id, 'security', meta, fn, t));
}

// Decision-dependent behaviour: run the probe, record what the system does and
// which labelled alternative it matches. Never pass/fail.
export function decisionProbe(id, meta, fn) {
  test(`${id} [decision ${meta.decision}] ${meta.title}`, (t) => runOne(id, 'decision', meta, fn, t));
}

// ── Assertion helpers ────────────────────────────────────────────────────────
// Fixture precondition: throws FixtureError (=> SETUP_ERROR), never an assertion.
export function need(cond, msg) { if (!cond) throw new FixtureError(msg); }

// The security check of a test: throws a SecurityViolation when `cond` is false.
export function violation(invariant, cond, message, details = {}) {
  if (!cond) throw new SecurityViolation(invariant, message, details);
}

// The request must be refused (401/403/404). Status ≥ 500 is caught by the
// trace rule (INFRA_ERROR) before this matters.
export function assertDenied(r, label, invariant = 'ACCESS_DENIED') {
  violation(invariant, [401, 403, 404].includes(r.status), `${label}: expected 401/403/404, got HTTP ${r.status}`, { status: r.status });
}

// A POSITIVE path that must work (same-tenant controls).
export function assertOk(r, msg) {
  // A positive request rejected by input validation means the TEST INPUT or
  // fixture is wrong, not that access control worked or failed.
  need(r.status !== 400 && r.status !== 422, `${msg}: request rejected by validation (HTTP ${r.status}) — test input/fixture problem: ${JSON.stringify(r.body ?? '').slice(0, 200)}`);
  assert.ok(r.status >= 200 && r.status < 300, `${msg}: expected 2xx, got HTTP ${r.status} ${JSON.stringify(r.body ?? '').slice(0, 200)}`);
}

// A SETUP step of a negative test (e.g. the victim's own login): if it fails
// the test cannot say anything about security, so it is a SETUP_ERROR.
export function setupOk(r, msg) {
  need(r.status >= 200 && r.status < 300, `setup step "${msg}" failed with HTTP ${r.status} ${JSON.stringify(r.body ?? '').slice(0, 160)}`);
}

export { assert };
