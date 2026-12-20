// Runner self-tests (REV-009): the runner cannot report success for a
// missing, incomplete, malformed or unsuccessful execution. Uses the same
// functions run.mjs uses (lib/reconcile.mjs, lib/suite.mjs,
// lib/run-node-tests.mjs, lib/manifest.mjs) on fake suites.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { reconcile, distinctFindings, parseResultLines } from '../lib/reconcile.mjs';
import { evaluateRun, exitAfterCleanup, selftestVerdict } from '../lib/suite.mjs';
import { nodeSummary } from '../lib/reconcile.mjs';
import { runNodeTests } from '../lib/run-node-tests.mjs';
import { scanTests, diffManifest } from '../lib/manifest.mjs';
import { MANIFEST } from '../manifest.mjs';
import { WORK_DIR } from '../lib/paths.mjs';

const M = [{ id: 'T-1', file: 'a', kind: 'security' }, { id: 'T-2', file: 'a', kind: 'security' }, { id: 'P-1', file: 'a', kind: 'decision' }];
const EXP = { 'T-2': { sec: 'SEC-01', invariant: 'X' } };
const R = (id, outcome, kind = 'security') => ({ id, outcome, kind });
const GOOD = [R('T-1', 'PASS'), R('T-2', 'XFAIL'), R('P-1', 'OBSERVED', 'decision')];
const NODE_OK = { status: 0, signal: null, error: null, timedOut: false };
const FIX_OK = { status: 'ok', blockedAreas: [] };
const run = (o) => reconcile({ manifest: M, results: GOOD, expectations: EXP, nodeRun: NODE_OK, fixture: FIX_OK, ...o });
const codes = (r) => r.problems.map((p) => p.code);

test('baseline: complete, matching run is ok', () => { const r = run({}); assert.equal(r.ok, true, JSON.stringify(r.problems)); });
test('node exit ≠ 0 → not ok', () => assert.ok(codes(run({ nodeRun: { ...NODE_OK, status: 1 } })).includes('NODE_EXIT')));
test('node killed by signal → not ok', () => assert.ok(codes(run({ nodeRun: { ...NODE_OK, status: null, signal: 'SIGKILL' } })).includes('NODE_SIGNAL')));
test('node timeout → not ok', () => assert.ok(codes(run({ nodeRun: { ...NODE_OK, timedOut: true } })).includes('NODE_TIMEOUT')));
test('node cannot start → not ok', () => assert.ok(codes(run({ nodeRun: { status: null, signal: null, error: 'ENOENT' } })).includes('NODE_SPAWN_ERROR')));
test('node not run at all → not ok', () => assert.ok(codes(run({ nodeRun: null })).includes('NODE_NOT_RUN')));
test('no results → not ok', () => assert.ok(codes(run({ results: [] })).includes('NO_RESULTS')));
test('one expected test missing → not ok (by id, not by count)', () => {
  const r = run({ results: [R('T-1', 'PASS'), R('T-2', 'XFAIL'), R('X-9', 'OBSERVED', 'decision')] });
  assert.ok(codes(r).includes('RESULT_MISSING') && codes(r).includes('RESULT_UNEXPECTED'));
});
test('duplicate test id in results → not ok', () => assert.ok(codes(run({ results: [...GOOD, R('T-1', 'PASS')] })).includes('RESULT_DUPLICATE')));
test('duplicate test id in manifest → not ok', () => assert.ok(codes(run({ manifest: [...M, M[0]] })).includes('MANIFEST_DUPLICATE')));
test('empty manifest → not ok', () => assert.ok(codes(run({ manifest: [], results: [] })).includes('MANIFEST_EMPTY')));
test('unknown outcome → not ok', () => assert.ok(codes(run({ results: [R('T-1', 'GREEN'), GOOD[1], GOOD[2]] })).includes('OUTCOME_UNKNOWN')));
test('result without id → not ok', () => assert.ok(codes(run({ results: [...GOOD, { outcome: 'PASS' }] })).includes('RESULT_INVALID')));
test('malformed result lines → not ok', () => assert.ok(codes(run({ malformedLines: 1 })).includes('RESULT_MALFORMED')));
test('declared expected failure not executed → not ok', () => assert.ok(codes(run({ results: [GOOD[0], GOOD[2]] })).includes('EXPECTATION_NOT_EXECUTED')));
test('expectation for a test not in the manifest → not ok', () => assert.ok(codes(run({ expectations: { ...EXP, 'Z-1': {} } })).includes('EXPECTATION_UNKNOWN_TEST')));
test('expectation on a decision probe → not ok', () => assert.ok(codes(run({ expectations: { ...EXP, 'P-1': {} } })).includes('EXPECTATION_ON_PROBE')));
test('XFAIL without expectation → not ok', () => assert.ok(codes(run({ expectations: {} })).includes('XFAIL_UNDECLARED')));
for (const o of ['FAIL', 'XPASS', 'SETUP_ERROR', 'INFRA_ERROR', 'BLOCKED']) {
  test(`${o} → not ok`, () => assert.ok(codes(run({ results: [R('T-1', o), GOOD[1], GOOD[2]] })).includes(`OUTCOME_${o}`)));
}
test('kind mismatch → not ok', () => assert.ok(codes(run({ results: [GOOD[0], GOOD[1], R('P-1', 'OBSERVED', 'security')] })).includes('KIND_MISMATCH')));
test('fixture degraded / failed / unknown → not ok', () => {
  assert.ok(codes(run({ fixture: { status: 'degraded', blockedAreas: ['x'] } })).includes('FIXTURE_DEGRADED'));
  assert.ok(codes(run({ fixture: { status: 'failed' } })).includes('FIXTURE_FAILED'));
  assert.ok(codes(run({ fixture: null })).includes('FIXTURE_UNKNOWN'));
});
test('a failed post-run qualification check → not ok', () => assert.ok(codes(run({ postRunChecks: [{ ok: false, what: 'x', from: 'B3', areas: ['attendance'] }] })).includes('QUALIFICATION_INVALID')));
test('qualified fixture with valid post-run checks → ok', () => assert.equal(run({ fixture: { status: 'qualified', blockedAreas: [] }, postRunChecks: [{ ok: true }] }).ok, true));
test('parseResultLines counts malformed lines', () => { const p = parseResultLines('{"id":"a"}\n{bad\n\n'); assert.equal(p.records.length, 1); assert.equal(p.malformed, 1); });
test('distinct findings: several XFAIL tests of one SEC count once', () => {
  const d = distinctFindings([R('a', 'XFAIL'), R('b', 'XFAIL'), R('c', 'PASS')], { a: { sec: 'SEC-05' }, b: { sec: 'SEC-02/SEC-05' } });
  assert.deepEqual(d.map((x) => x.sec), ['SEC-02', 'SEC-05']);
});

// ── Manifest ────────────────────────────────────────────────────────────────
test('committed manifest matches the static scan of tests/*.test.mjs', () => {
  const { tests, problems } = scanTests();
  assert.deepEqual(problems, []);
  const d = diffManifest(MANIFEST, tests);
  assert.deepEqual(d, { onlyInManifest: [], onlyInFiles: [] });
});
test('manifest scan rejects dynamic ids and duplicates', () => {
  const dir = mkdtempSync(join(WORK_DIR, 'selftest-manifest-'));
  try {
    writeFileSync(join(dir, 'x.test.mjs'), "secTest(`DYN-${n}`, {}, () => {});\nsecTest('DUP-1', {}, () => {});\nsecTest('DUP-1', {}, () => {});\nconst id='V'; secTest(id, {}, () => {});\n");
    const { problems } = scanTests(dir);
    assert.ok(problems.some((p) => /dynamic/.test(p)), 'template literal id not rejected');
    assert.ok(problems.some((p) => /duplicate/.test(p)), 'duplicate id not rejected');
    assert.ok(problems.some((p) => /literal id/.test(p)), 'variable id not rejected');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ── Process handling and end-to-end evaluation on fake suites ─────────────
const ENV = { PATH: process.env.PATH, HOME: WORK_DIR };
function fakeSuite(name, body) {
  const dir = mkdtempSync(join(WORK_DIR, `selftest-${name}-`));
  const results = join(dir, 'results'); mkdirSync(results);
  const file = join(dir, 'fake.test.mjs');
  writeFileSync(file, `import { test } from 'node:test';\nimport { appendFileSync } from 'node:fs';\nconst emit = (o) => appendFileSync(${JSON.stringify(join(results, 'r.jsonl'))}, (typeof o === 'string' ? o : JSON.stringify(o)) + '\\n');\n${body}\n`);
  return { dir, results, file };
}
const evalFake = async (s, extra = {}) => {
  const nodeRun = await runNodeTests({ files: [s.file], cwd: s.dir, env: ENV, timeoutMs: 20_000, graceMs: 1000, ...extra });
  return { nodeRun, ev: evaluateRun({ manifest: M, expectations: EXP, nodeRun, resultsDir: s.results, fixture: FIX_OK }) };
};
const GOOD_BODY = "test('a', () => { emit({id:'T-1',outcome:'PASS',kind:'security'}); emit({id:'T-2',outcome:'XFAIL',kind:'security'}); emit({id:'P-1',outcome:'OBSERVED',kind:'decision'}); });";

test('e2e: complete fake suite → ok', async () => {
  const s = fakeSuite('ok', GOOD_BODY);
  try { const { nodeRun, ev } = await evalFake(s); assert.equal(nodeRun.status, 0); assert.equal(ev.ok, true, JSON.stringify(ev.problems)); }
  finally { rmSync(s.dir, { recursive: true, force: true }); }
});
test('e2e: suite that stops early (one result missing) → not ok', async () => {
  const s = fakeSuite('incomplete', "test('a', () => { emit({id:'T-1',outcome:'PASS',kind:'security'}); emit({id:'P-1',outcome:'OBSERVED',kind:'decision'}); });");
  try { const { ev } = await evalFake(s); assert.equal(ev.ok, false); assert.ok(codes(ev).includes('RESULT_MISSING')); }
  finally { rmSync(s.dir, { recursive: true, force: true }); }
});
test('e2e: process crashes after writing every result → not ok', async () => {
  const s = fakeSuite('crash', `${GOOD_BODY}\ntest('b', () => { process.exit(3); });`);
  try { const { nodeRun, ev } = await evalFake(s); assert.notEqual(nodeRun.status, 0); assert.equal(ev.ok, false); }
  finally { rmSync(s.dir, { recursive: true, force: true }); }
});
test('e2e: hanging suite is killed on timeout and reported → not ok', async () => {
  const s = fakeSuite('hang', `${GOOD_BODY}\ntest('b', () => new Promise(() => { setInterval(() => {}, 1000); }));`);
  try {
    const { nodeRun, ev } = await evalFake(s, { timeoutMs: 3000 });
    assert.equal(nodeRun.timedOut, true); assert.equal(ev.ok, false); assert.ok(codes(ev).includes('NODE_TIMEOUT'));
  } finally { rmSync(s.dir, { recursive: true, force: true }); }
});
test('e2e: suite terminated by a signal → not ok', async () => {
  const s = fakeSuite('signal', `${GOOD_BODY}\ntest('b', () => { process.kill(process.pid, 'SIGKILL'); });`);
  try { const { nodeRun, ev } = await evalFake(s); assert.ok(nodeRun.signal || nodeRun.status !== 0); assert.equal(ev.ok, false); }
  finally { rmSync(s.dir, { recursive: true, force: true }); }
});
test('e2e: node cannot start → not ok', async () => {
  const s = fakeSuite('nostart', GOOD_BODY);
  try {
    const { nodeRun, ev } = await evalFake(s, { execPath: join(s.dir, 'no-such-node') });
    assert.ok(nodeRun.error); assert.equal(ev.ok, false); assert.ok(codes(ev).includes('NODE_SPAWN_ERROR') && codes(ev).includes('NO_RESULTS'));
  } finally { rmSync(s.dir, { recursive: true, force: true }); }
});
test('e2e: malformed result line → not ok', async () => {
  const s = fakeSuite('malformed', `${GOOD_BODY}\ntest('b', () => { emit('{not json'); });`);
  try { const { ev } = await evalFake(s); assert.ok(codes(ev).includes('RESULT_MALFORMED')); }
  finally { rmSync(s.dir, { recursive: true, force: true }); }
});
test('e2e: duplicate result → not ok', async () => {
  const s = fakeSuite('dup', `${GOOD_BODY}\ntest('b', () => { emit({id:'T-1',outcome:'PASS',kind:'security'}); });`);
  try { const { ev } = await evalFake(s); assert.ok(codes(ev).includes('RESULT_DUPLICATE')); }
  finally { rmSync(s.dir, { recursive: true, force: true }); }
});
test('e2e: node exits 0 but produced no results → not ok', async () => {
  const s = fakeSuite('empty', "test('a', () => {});");
  try { const { nodeRun, ev } = await evalFake(s); assert.equal(nodeRun.status, 0); assert.equal(ev.ok, false); assert.ok(codes(ev).includes('NO_RESULTS')); }
  finally { rmSync(s.dir, { recursive: true, force: true }); }
});

// ── Phase 5 (A9) additional runner self-tests ──────────────────────────────
test('result for a test that is not in the manifest → not ok (RESULT_UNEXPECTED)', () => assert.ok(codes(run({ results: [...GOOD, R('Z-9', 'PASS')] })).includes('RESULT_UNEXPECTED')));
test('a test present in the files but missing from the manifest is reported (onlyInFiles)', () => {
  const d = diffManifest([{ id: 'T-1', file: 'a', kind: 'security' }], [{ id: 'T-1', file: 'a', kind: 'security' }, { id: 'T-NEW', file: 'b', kind: 'security' }]);
  assert.deepEqual(d, { onlyInManifest: [], onlyInFiles: ['T-NEW|b|security'] });
});
test('SETUP_ERROR / INFRA_ERROR alongside node exit 0 are never success', () => {
  for (const o of ['SETUP_ERROR', 'INFRA_ERROR']) {
    const r = run({ results: [R('T-1', o), GOOD[1], GOOD[2]] });
    assert.equal(r.ok, false); assert.equal(r.counts.PASS, 0, `${o} counted as PASS`);
  }
});
test('e2e: a syntax-invalid test file → not ok (exit ≠ 0, no results)', async () => {
  const s = fakeSuite('syntax', "test('a', () => { emit({id:'T-1',outcome:'PASS',kind:'security'}) ;; ) );");
  try { const { nodeRun, ev } = await evalFake(s); assert.notEqual(nodeRun.status, 0); assert.equal(ev.ok, false); assert.ok(codes(ev).includes('NODE_EXIT') && codes(ev).includes('NO_RESULTS')); }
  finally { rmSync(s.dir, { recursive: true, force: true }); }
});
test('e2e: a file that imports a missing module never starts its tests → not ok', async () => {
  const s = fakeSuite('nomodule', `import './no-such-module.mjs';\n${GOOD_BODY}`);
  try { const { nodeRun, ev } = await evalFake(s); assert.notEqual(nodeRun.status, 0); assert.equal(ev.ok, false); assert.ok(codes(ev).includes('NO_RESULTS')); }
  finally { rmSync(s.dir, { recursive: true, force: true }); }
});
test('e2e: failing setup hook (before) → its tests produce no result → not ok', async () => {
  const s = fakeSuite('setup', `import { before } from 'node:test';\nbefore(() => { throw new Error('setup failed'); });\n${GOOD_BODY}`);
  try { const { nodeRun, ev } = await evalFake(s); assert.notEqual(nodeRun.status, 0); assert.equal(ev.ok, false); }
  finally { rmSync(s.dir, { recursive: true, force: true }); }
});
test('e2e: node passes but the suite reports INFRA_ERROR → not ok', async () => {
  const s = fakeSuite('infra', "test('a', () => { emit({id:'T-1',outcome:'INFRA_ERROR',kind:'security'}); emit({id:'T-2',outcome:'XFAIL',kind:'security'}); emit({id:'P-1',outcome:'OBSERVED',kind:'decision'}); });");
  try { const { nodeRun, ev } = await evalFake(s); assert.equal(nodeRun.status, 0); assert.equal(ev.ok, false); assert.ok(codes(ev).includes('OUTCOME_INFRA_ERROR')); }
  finally { rmSync(s.dir, { recursive: true, force: true }); }
});
test('e2e: unexpected outcome value → not ok', async () => {
  const s = fakeSuite('unexpected', "test('a', () => { emit({id:'T-1',outcome:'MAYBE',kind:'security'}); emit({id:'T-2',outcome:'XFAIL',kind:'security'}); emit({id:'P-1',outcome:'OBSERVED',kind:'decision'}); });");
  try { const { ev } = await evalFake(s); assert.equal(ev.ok, false); assert.ok(codes(ev).includes('OUTCOME_UNKNOWN')); }
  finally { rmSync(s.dir, { recursive: true, force: true }); }
});
test('e2e: extra result id not in the manifest → not ok', async () => {
  const s = fakeSuite('extra', `${GOOD_BODY}\ntest('b', () => { emit({id:'Z-9',outcome:'PASS',kind:'security'}); });`);
  try { const { ev } = await evalFake(s); assert.ok(codes(ev).includes('RESULT_UNEXPECTED')); }
  finally { rmSync(s.dir, { recursive: true, force: true }); }
});

// ── Phase 7A (E4): skipped / todo / cancelled tests and cleanup failures ───
const SUMMARY = (o = {}) => ['tests', 'suites', 'pass', 'fail', 'cancelled', 'skipped', 'todo'].map((k) => `ℹ ${k} ${o[k] ?? (k === 'tests' || k === 'pass' ? 3 : 0)}`).join('\n') + '\nℹ duration_ms 12.5\n';
test('node summary is parsed (spec and TAP prefixes); no summary → null', () => {
  assert.deepEqual(nodeSummary(SUMMARY({ skipped: 2 })).skipped, 2);
  assert.equal(nodeSummary('# tests 4\n# pass 4\n').pass, 4);
  assert.equal(nodeSummary('no summary here'), null);
  assert.equal(nodeSummary(undefined), null);
});
for (const [k, code] of [['skipped', 'NODE_SKIPPED'], ['todo', 'NODE_TODO'], ['cancelled', 'NODE_CANCELLED'], ['fail', 'NODE_FAILED_TESTS']]) {
  test(`a ${k} node test with exit 0 → not ok (${code})`, () => assert.ok(codes(run({ nodeRun: { ...NODE_OK, stdout: SUMMARY({ [k]: 1 }) } })).includes(code)));
}
test('output without a run summary → not ok (NODE_SUMMARY_MISSING)', () => assert.ok(codes(run({ nodeRun: { ...NODE_OK, stdout: 'partial output' } })).includes('NODE_SUMMARY_MISSING')));
test('a clean summary keeps a complete run ok', () => assert.equal(run({ nodeRun: { ...NODE_OK, stdout: SUMMARY() } }).ok, true));
test('e2e: a test that calls t.skip() after writing its result → not ok (NODE_SKIPPED)', async () => {
  const s = fakeSuite('skip', GOOD_BODY + "\ntest('b', (t) => { t.skip('silently'); });");
  try { const { nodeRun, ev } = await evalFake(s); assert.equal(nodeRun.status, 0, 'node itself exits 0 for a skipped test'); assert.ok(codes(ev).includes('NODE_SKIPPED'), JSON.stringify(ev.problems)); }
  finally { rmSync(s.dir, { recursive: true, force: true }); }
});
test('e2e: test.skip / test.todo declarations → not ok', async () => {
  const s = fakeSuite('todo', GOOD_BODY + "\ntest.skip('c', () => {});\ntest.todo('d');");
  try { const { ev } = await evalFake(s); assert.ok(codes(ev).includes('NODE_SKIPPED') && codes(ev).includes('NODE_TODO'), JSON.stringify(ev.problems)); }
  finally { rmSync(s.dir, { recursive: true, force: true }); }
});
test('e2e: a subtest cancelled by its parent → not ok', async () => {
  const s = fakeSuite('cancel', GOOD_BODY + "\ntest('e', (t) => { t.test('never awaited', async () => { await new Promise((r) => setTimeout(r, 200)); }); });");
  try { const { ev } = await evalFake(s); assert.equal(ev.ok, false, JSON.stringify(ev.problems)); }
  finally { rmSync(s.dir, { recursive: true, force: true }); }
});
test('cleanup exit rule: a failed or silent cleanup turns success into failure; failures and safety refusals keep their code', () => {
  assert.equal(exitAfterCleanup(0, { errors: [] }), 0);
  assert.equal(exitAfterCleanup(0, { errors: ['instance stop exit 1'] }), 1);
  assert.equal(exitAfterCleanup(0, undefined), 1, 'cleanup that did not report');
  assert.equal(exitAfterCleanup(0, { reason: 'x' }), 1, 'cleanup without an error list');
  assert.equal(exitAfterCleanup(1, { errors: [] }), 1);
  assert.equal(exitAfterCleanup(2, { errors: ['lock'] }), 2, 'a safety refusal keeps exit 2');
});
test('self-test verdict: skipped / todo / cancelled / no summary are failures', () => {
  const R0 = { status: 0, signal: null, timedOut: false, error: null };
  assert.equal(selftestVerdict({ ...R0, stdout: SUMMARY() }).ok, true);
  for (const k of ['skipped', 'todo', 'cancelled', 'fail']) assert.equal(selftestVerdict({ ...R0, stdout: SUMMARY({ [k]: 1 }) }).ok, false, k);
  assert.equal(selftestVerdict({ ...R0, stdout: SUMMARY({ pass: 0, tests: 0 }) }).ok, false, 'no test passed');
  assert.equal(selftestVerdict({ ...R0, stdout: 'crashed' }).ok, false, 'no summary');
  assert.equal(selftestVerdict({ ...R0, status: 1, stdout: SUMMARY() }).ok, false, 'exit 1');
});
