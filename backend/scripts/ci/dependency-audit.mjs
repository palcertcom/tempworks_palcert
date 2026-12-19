#!/usr/bin/env node
// Phase 7A (E6, gate step 15) — dependency audit gate.
//
//   node backend/scripts/ci/dependency-audit.mjs [--evidence=<dir>]
//
// Runs `npm audit --json` for the frontend (repository root) and the backend,
// full tree and runtime tree (--omit=dev). Fails when:
//   * an audit cannot run or returns unparsable output (never "no findings");
//   * the frontend has any advisory (it had none after BD-14);
//   * the retired Multer 1.x line returns, including its unreported LTS prereleases;
//   * the backend has an advisory that is NOT in dependency-residuals.json
//     (new, or a fixed one that came back), or a listed one got more severe.
// Every listed residual is PRINTED as OPEN: the gate does not accept them, it
// makes sure nothing new hides among them. The registry is the only network
// access (npm's own); nothing is installed or changed.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const BACKEND = resolve(HERE, '..', '..');
const ROOT = resolve(BACKEND, '..');
const arg = (k) => process.argv.slice(2).find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=');
const EVIDENCE = resolve(arg('evidence') ?? join(BACKEND, 'test', 'security', '.work', 'evidence', 'dependency-audit'));
mkdirSync(EVIDENCE, { recursive: true });
const RANK = { info: 0, low: 1, moderate: 2, high: 3, critical: 4 };
const listed = JSON.parse(readFileSync(join(HERE, 'dependency-residuals.json'), 'utf8'));
const allowed = new Map(listed.residuals.map((r) => [r.advisory, r]));

function audit(cwd, label, omitDev) {
  const r = spawnSync('npm', ['audit', '--json', ...(omitDev ? ['--omit=dev'] : [])], { cwd, encoding: 'utf8', timeout: 5 * 60_000, maxBuffer: 64 * 1024 * 1024 });
  writeFileSync(join(EVIDENCE, `${label}.json`), r.stdout ?? '');
  let j;
  try { j = JSON.parse(r.stdout); } catch { throw new Error(`${label}: npm audit output is not JSON (exit ${r.status}, ${r.error?.code ?? ''}): ${String(r.stderr).slice(0, 400)}`); }
  if (j.error) throw new Error(`${label}: npm audit failed: ${JSON.stringify(j.error).slice(0, 400)}`);
  if (!j.metadata?.vulnerabilities) throw new Error(`${label}: npm audit returned no metadata`);
  const advisories = new Map();
  for (const [pkg, v] of Object.entries(j.vulnerabilities ?? {})) {
    for (const via of v.via) if (typeof via === 'object' && via.url) {
      const id = via.url.split('/').pop();
      advisories.set(id, { advisory: id, package: via.name, severity: via.severity, range: via.range, through: pkg });
    }
  }
  return { label, totals: j.metadata.vulnerabilities, advisories };
}

const problems = [];
// npm audit missed 1.4.5-lts.2. Check the resolved lock tree, including nested
// packages and npm aliases, independently of the registry's advisory ranges.
const lock = JSON.parse(readFileSync(join(BACKEND, 'package-lock.json'), 'utf8'));
for (const [path, pkg] of Object.entries(lock.packages)) {
  if ((path.endsWith('node_modules/multer') || pkg.name === 'multer') && /^1\./.test(pkg.version)) {
    problems.push(`backend: retired multer ${pkg.version} at ${path} (BD-14)`);
  }
}
const runs = [];
try {
  for (const [cwd, ws] of [[ROOT, 'frontend'], [BACKEND, 'backend']]) {
    for (const omitDev of [false, true]) runs.push({ ws, ...audit(cwd, `${ws}-${omitDev ? 'runtime' : 'full'}`, omitDev) });
  }
} catch (e) { problems.push(e.message); }

for (const r of runs) {
  const t = r.totals;
  console.log(`${r.label.padEnd(17)} total ${t.total} (critical ${t.critical}, high ${t.high}, moderate ${t.moderate}, low ${t.low})`);
  for (const a of r.advisories.values()) {
    if (r.ws === 'frontend') { problems.push(`${r.label}: ${a.advisory} ${a.package} (${a.severity}) — the frontend must stay free of advisories`); continue; }
    const l = allowed.get(a.advisory);
    if (!l) problems.push(`${r.label}: NEW advisory ${a.advisory} ${a.package} ${a.range} (${a.severity}) — not in dependency-residuals.json`);
    else if (RANK[a.severity] > RANK[l.severity]) problems.push(`${r.label}: ${a.advisory} ${a.package} is now ${a.severity} (listed as ${l.severity})`);
  }
}
const seen = new Set(runs.filter((r) => r.ws === 'backend').flatMap((r) => [...r.advisories.keys()]));
console.log(`\nOPEN residuals (documented, not accepted — doc 110): ${listed.residuals.filter((r) => seen.has(r.advisory)).length} of ${listed.residuals.length} still reported`);
for (const r of listed.residuals) console.log(`  ${seen.has(r.advisory) ? 'OPEN ' : 'GONE '} ${r.severity.padEnd(8)} ${r.status.padEnd(13)} ${r.package} ${r.advisory}`);
for (const m of listed.manual ?? []) console.log(`  OPEN  ${m.severity.padEnd(8)} ${m.status.padEnd(13)} ${m.package} (${m.note})`);
const gone = listed.residuals.filter((r) => runs.length && !seen.has(r.advisory));
if (gone.length) console.log(`\n${gone.length} listed residual(s) no longer reported: remove them from dependency-residuals.json once confirmed.`);
writeFileSync(join(EVIDENCE, 'summary.json'), JSON.stringify({ at: new Date().toISOString(), totals: Object.fromEntries(runs.map((r) => [r.label, r.totals])), problems, openResiduals: [...seen], gone: gone.map((g) => g.advisory) }, null, 2));
if (problems.length) { console.log('\nFAILED:'); for (const p of problems) console.log(`  ${p}`); process.exit(1); }
console.log('\ndependency audit gate: OK (no undocumented advisory)');
