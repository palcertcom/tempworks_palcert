// Phase 2A (doc 106 §7): the report service of the historical application
// reference 1a0280f, loaded for an in-process comparison on the synthetic
// fixture. The source is read from git history (never from a deployment),
// transpiled into the git-ignored work directory, and its relative imports
// are pointed at the helpers of the current build (the same names; the
// helpers it uses — Prisma client, feature flags, translations, date format —
// do not decide which rows a report returns). Its own SQL composition, source
// registry and access checks are the historical ones, unchanged. It runs
// with its feature-flag stub OFF, against the disposable fixture database.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, posix } from 'node:path';
import { BACKEND_DIR, DIST_DIR, WORK_DIR, backendRequire } from './paths.mjs';

export const HISTORICAL_REF = '1a0280f';
const PATH_IN_REPO = 'backend/src/reports/reports.service.ts';

export function loadHistoricalReportsService() {
  const source = execFileSync('git', ['show', `${HISTORICAL_REF}:${PATH_IN_REPO}`], { cwd: BACKEND_DIR, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  const blob = execFileSync('git', ['rev-parse', `${HISTORICAL_REF}:${PATH_IN_REPO}`], { cwd: BACKEND_DIR, encoding: 'utf8' }).trim();
  const commit = execFileSync('git', ['rev-parse', `${HISTORICAL_REF}^{commit}`], { cwd: BACKEND_DIR, encoding: 'utf8' }).trim();
  const ts = backendRequire('typescript');
  const out = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021, experimentalDecorators: true, emitDecoratorMetadata: false, esModuleInterop: true },
    fileName: 'reports.service.ts',
  }).outputText;
  const rewired = out.replace(/require\("(\.{1,2}\/[^"]+)"\)/g, (_, rel) => {
    const target = posix.normalize(posix.join('src/reports', rel));
    return `require(${JSON.stringify(join(DIST_DIR, target))})`;
  });
  const dir = join(WORK_DIR, 'phase2a');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'historical-reports.service.cjs');
  writeFileSync(file, rewired);
  const req = createRequire(join(dirname(file), 'x.cjs'));
  const mod = req(file);
  return {
    ReportsService: mod.ReportsService,
    provenance: { ref: HISTORICAL_REF, commit, path: PATH_IN_REPO, blob, sourceSha256: createHash('sha256').update(source).digest('hex'), lines: source.split('\n').length },
  };
}
