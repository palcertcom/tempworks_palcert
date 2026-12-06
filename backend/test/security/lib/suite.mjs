// Result collection + reconciliation used by run.mjs and by the runner
// self-tests (so the self-tests exercise the exact code the runner uses).
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseResultLines, reconcile, nodeSummary } from './reconcile.mjs';

export function collectResults(dir) {
  const records = []; let malformed = 0; const files = [];
  if (existsSync(dir)) {
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.jsonl')).sort()) {
      files.push(f);
      const p = parseResultLines(readFileSync(join(dir, f), 'utf8'));
      records.push(...p.records); malformed += p.malformed;
    }
  }
  return { records, malformed, files };
}

export function evaluateRun({ manifest, expectations, nodeRun, resultsDir, fixture, postRunChecks = [] }) {
  const { records, malformed } = collectResults(resultsDir);
  const rec = reconcile({ manifest, results: records, expectations, nodeRun, fixture, malformedLines: malformed, postRunChecks });
  return { ...rec, records };
}

/**
 * Phase 7A (E4): the runner's final exit code after cleanup. A run whose
 * required cleanup failed (server group, fixture instance, lock) or whose
 * cleanup did not report at all is never a success; a safety refusal (2)
 * keeps its code.
 */
export function exitAfterCleanup(code, cleanup) {
  if (code !== 0) return code;
  if (!cleanup || !Array.isArray(cleanup.errors)) return 1;
  return cleanup.errors.length ? 1 : 0;
}

/** Phase 7A (E4): a self-test run passes only with tests run, none failed, skipped, todo or cancelled. */
export function selftestVerdict(r) {
  const s = nodeSummary(r?.stdout);
  const counts = { pass: s?.pass ?? NaN, fail: s?.fail ?? NaN, skipped: s?.skipped ?? NaN, todo: s?.todo ?? NaN, cancelled: s?.cancelled ?? NaN };
  const ok = !!s && r.status === 0 && !r.signal && !r.timedOut && !r.error && counts.fail === 0 && counts.pass > 0
    && !(counts.skipped > 0) && !(counts.todo > 0) && !(counts.cancelled > 0);
  return { ok, ...counts };
}
