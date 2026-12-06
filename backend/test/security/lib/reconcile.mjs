// Reconciliation of a suite run (REV-009). PURE: everything it needs is passed
// in, so selftest/runner.selftest.mjs can prove that no missing, incomplete,
// malformed or unsuccessful execution can ever be reported as a success.
//
// reconcile({ manifest, results, expectations, nodeRun, fixture })
//   manifest      [{ id, file, kind }]  — the committed, deterministic list
//   results       parsed JSON-lines result records (may contain junk objects)
//   expectations  EXPECTED_FAILURES object
//   nodeRun       { status, signal, error, timedOut } of the node --test child
//   fixture       fixture-build.json content (status, blockedAreas, …) or null
//   malformedLines number of result lines that were not valid JSON
// → { ok, problems: [...], counts, byId, missing, unexpected, duplicates }
import { ACCEPTABLE, OUTCOMES } from './classify.mjs';

/**
 * Phase 7A (E4): the counters of node's run summary (`ℹ tests 12`, `ℹ skipped 0`,
 * …; `#` with the TAP reporter). null when the output carries no summary —
 * the run did not complete.
 */
export function nodeSummary(stdout) {
  if (typeof stdout !== 'string') return null;
  const out = {};
  for (const m of stdout.matchAll(/^(?:ℹ|#) (tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) ([\d.]+)$/gm)) out[m[1]] = Number(m[2]);
  return out.tests === undefined ? null : out;
}

export function reconcile({ manifest, results, expectations, nodeRun, fixture, malformedLines = 0, postRunChecks = [] }) {
  const problems = [];
  const add = (code, msg) => problems.push({ code, msg });

  // 1. The node --test process itself.
  if (!nodeRun) add('NODE_NOT_RUN', 'node --test was not executed');
  else {
    if (nodeRun.error) add('NODE_SPAWN_ERROR', `node --test could not start: ${nodeRun.error}`);
    if (nodeRun.timedOut) add('NODE_TIMEOUT', 'node --test exceeded the time limit and was killed');
    if (nodeRun.signal) add('NODE_SIGNAL', `node --test terminated by signal ${nodeRun.signal}`);
    if (nodeRun.status !== 0) add('NODE_EXIT', `node --test exit status ${nodeRun.status}`);
    // Phase 7A (E4): node exits 0 when a test is skipped, left as todo or
    // cancelled — none of those executed its checks, so none is success.
    // (Checked whenever the run's output is known.)
    if (typeof nodeRun.stdout === 'string') {
      const s = nodeSummary(nodeRun.stdout);
      if (!s) add('NODE_SUMMARY_MISSING', 'node --test printed no run summary: the execution did not complete');
      else {
        if (s.skipped > 0) add('NODE_SKIPPED', `${s.skipped} test(s) skipped`);
        if (s.todo > 0) add('NODE_TODO', `${s.todo} test(s) marked todo`);
        if (s.cancelled > 0) add('NODE_CANCELLED', `${s.cancelled} test(s) cancelled`);
        if (s.fail > 0) add('NODE_FAILED_TESTS', `${s.fail} node test(s) failed`);
      }
    }
  }

  // 2. Fixture status (REV-014).
  if (!fixture) add('FIXTURE_UNKNOWN', 'fixture-build.json missing or unreadable');
  else if (fixture.status === 'failed') add('FIXTURE_FAILED', 'fixture build failed');
  else if (fixture.status === 'degraded') add('FIXTURE_DEGRADED', `fixture degraded; blocked areas: ${(fixture.blockedAreas || []).join(', ')}`);
  else if (!['ok', 'qualified'].includes(fixture.status)) add('FIXTURE_STATUS', `unknown fixture status ${fixture.status}`);
  for (const c of postRunChecks) if (!c.ok) add('QUALIFICATION_INVALID', `post-run check failed: ${c.what} (from ${c.from}); areas ${c.areas?.join(', ')} are BLOCKED`);

  // 3. Manifest sanity.
  const manifestIds = new Set();
  for (const m of manifest) {
    if (!m || typeof m.id !== 'string' || !m.id) { add('MANIFEST_INVALID', `invalid manifest entry ${JSON.stringify(m)}`); continue; }
    if (manifestIds.has(m.id)) add('MANIFEST_DUPLICATE', `duplicate id in manifest: ${m.id}`);
    manifestIds.add(m.id);
  }
  if (manifest.length === 0) add('MANIFEST_EMPTY', 'manifest is empty');

  // 4. Results.
  if (malformedLines > 0) add('RESULT_MALFORMED', `${malformedLines} result line(s) are not valid JSON`);
  if (!results || results.length === 0) add('NO_RESULTS', 'no results were produced');
  const byId = new Map();
  const duplicates = [];
  for (const r of results || []) {
    if (!r || typeof r !== 'object' || typeof r.id !== 'string') { add('RESULT_INVALID', `result without an id: ${JSON.stringify(r).slice(0, 120)}`); continue; }
    if (!OUTCOMES.includes(r.outcome)) add('OUTCOME_UNKNOWN', `${r.id}: unknown outcome ${JSON.stringify(r.outcome)}`);
    if (byId.has(r.id)) { duplicates.push(r.id); add('RESULT_DUPLICATE', `${r.id}: reported more than once`); continue; }
    byId.set(r.id, r);
  }
  const missing = [...manifestIds].filter((id) => !byId.has(id));
  for (const id of missing) add('RESULT_MISSING', `${id}: in the manifest but produced no result`);
  const unexpected = [...byId.keys()].filter((id) => !manifestIds.has(id));
  for (const id of unexpected) add('RESULT_UNEXPECTED', `${id}: result for a test that is not in the manifest`);

  // 5. Kinds and expectations.
  const manifestById = new Map(manifest.filter((m) => m && m.id).map((m) => [m.id, m]));
  for (const [id, r] of byId) {
    const m = manifestById.get(id);
    if (m && r.kind !== m.kind) add('KIND_MISMATCH', `${id}: result kind ${r.kind} ≠ manifest kind ${m.kind}`);
    if (r.outcome === 'XFAIL' && !expectations[id]) add('XFAIL_UNDECLARED', `${id}: XFAIL without a declared expectation`);
  }
  for (const id of Object.keys(expectations)) {
    if (!manifestIds.has(id)) add('EXPECTATION_UNKNOWN_TEST', `${id}: expectation for a test that is not in the manifest`);
    else if (manifestById.get(id).kind !== 'security') add('EXPECTATION_ON_PROBE', `${id}: expectations apply only to security tests`);
    else if (!byId.has(id)) add('EXPECTATION_NOT_EXECUTED', `${id}: declared expected failure was not executed`);
  }

  // 6. Outcomes.
  const counts = Object.fromEntries(OUTCOMES.map((o) => [o, 0]));
  for (const r of byId.values()) if (OUTCOMES.includes(r.outcome)) counts[r.outcome] += 1;
  for (const r of byId.values()) {
    if (OUTCOMES.includes(r.outcome) && !ACCEPTABLE.includes(r.outcome)) add(`OUTCOME_${r.outcome}`, `${r.id}: ${r.outcome} — ${String(r.reason ?? '').slice(0, 200)}`);
  }

  return { ok: problems.length === 0, problems, counts, byId, missing, unexpected, duplicates };
}

// Distinct findings behind XFAIL outcomes (REV-010: XFAIL count ≠ vulnerability count).
export function distinctFindings(results, expectations) {
  const map = new Map();
  for (const r of results) {
    if (r.outcome !== 'XFAIL') continue;
    const sec = String(expectations[r.id]?.sec ?? '?');
    for (const s of sec.split('/').map((x) => x.trim().replace(/\s.*$/, ''))) {
      if (!map.has(s)) map.set(s, []);
      map.get(s).push(r.id);
    }
  }
  return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true })).map(([sec, tests]) => ({ sec, tests }));
}

// Parse JSON-lines text; returns { records, malformed }.
export function parseResultLines(text) {
  const records = []; let malformed = 0;
  for (const line of String(text).split('\n')) {
    if (!line.trim()) continue;
    try { records.push(JSON.parse(line)); } catch { malformed += 1; }
  }
  return { records, malformed };
}
