// Result collection + reconciliation used by run.mjs and by the runner
// self-tests (so the self-tests exercise the exact code the runner uses).
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseResultLines, reconcile } from './reconcile.mjs';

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
