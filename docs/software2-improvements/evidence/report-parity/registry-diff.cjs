// Doc 105 (parity review): compare the legacy report registry (SOURCE_DEFS in
// backend/src/reports/reports.service.ts) with the tenant-safe registry
// (TENANT_SAFE_SOURCES, compiled build) source by source and field by field.
//
// Run from backend/ after `npm run build`:
//   node ../docs/software2-improvements/evidence/report-parity/registry-diff.cjs
// Reads source files and the build only: no database, no network.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ts = require(path.resolve('node_modules/typescript'));

// 1. The legacy registry: a self-contained object literal, extracted and evaluated.
const svc = fs.readFileSync(path.resolve('src/reports/reports.service.ts'), 'utf8');
const start = svc.indexOf('const SOURCE_DEFS: Record<string, SourceDef> = {');
if (start < 0) throw new Error('SOURCE_DEFS not found');
const end = svc.indexOf('\n};\n', start);
const literal = svc.slice(start, end + 3).replace('const SOURCE_DEFS: Record<string, SourceDef> =', 'SOURCE_DEFS =');
const js = ts.transpileModule(literal, { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
const box = {};
vm.runInNewContext(js, box);
const LEGACY = box.SOURCE_DEFS;

// 2. The safe registry from the build.
const { TENANT_SAFE_SOURCES: SAFE } = require(path.resolve('dist/src/saas/reports/runtime/report-sources.js'));
const { REPORT_SOURCE_PERMISSION } = require(path.resolve('dist/src/reports/reports.service.js'));

const out = [];
const p = (s = '') => out.push(s);
const keys = [...new Set([...Object.keys(LEGACY), ...Object.keys(SAFE)])].sort();
const counts = { sources: keys.length, ready: 0, disabled: 0, onlyLegacy: 0, onlySafe: 0 };
const all = { missingInSafe: [], extraInSafe: [], colDiff: [], typeDiff: [], hideDiff: [], structural: [], restrictions: [], defaults: [] };

for (const k of keys) {
  const L = LEGACY[k];
  const m = SAFE[k];
  if (!L) { counts.onlySafe++; p(`${k}: only in the safe registry`); continue; }
  if (!m) { counts.onlyLegacy++; p(`${k}: only in the legacy registry`); continue; }
  if (m.status !== 'READY') { counts.disabled++; p(`${k}: DISABLED in the safe registry: ${m.reason}`); continue; }
  counts.ready++;
  const S = m.def;
  const lines = [];
  for (const prop of ['label', 'group', 'primaryTable', 'primaryAlias', 'softDelete']) {
    if (JSON.stringify(L[prop]) !== JSON.stringify(S[prop])) { lines.push(`  ${prop}: legacy ${JSON.stringify(L[prop])} / safe ${JSON.stringify(S[prop])}`); all.structural.push(`${k}.${prop}`); }
  }
  const lj = (L.joins ?? []).map((j) => `${j.joinType} ${j.table} ${j.alias}`);
  const sj = (S.tenantAwareJoins ?? []).map((j) => `${j.joinType} ${j.table} ${j.alias}${j.kind === 'catalog' ? ' (catalog)' : ''}`);
  if (lj.join('|') !== sj.map((x) => x.replace(' (catalog)', '')).join('|')) { lines.push(`  joins: legacy [${lj.join('; ')}] / safe [${sj.join('; ')}]`); all.structural.push(`${k}.joins`); }
  else if (lj.length) lines.push(`  joins (same tables/aliases): ${sj.join('; ')}`);
  for (const j of L.joins ?? []) lines.push(`    legacy ON ${j.alias}: ${j.on.replace(/\s+/g, ' ')}`);
  for (const j of S.tenantAwareJoins ?? []) lines.push(`    safe   ON ${j.alias}: ${JSON.stringify(j.structuredOn ?? j.on)}`);
  const lf = Object.keys(L.fields), sf = Object.keys(S.fields);
  const missing = lf.filter((f) => !sf.includes(f));
  const extra = sf.filter((f) => !lf.includes(f));
  if (missing.length) { lines.push(`  fields only in legacy: ${missing.join(', ')}`); all.missingInSafe.push(...missing.map((f) => `${k}.${f}`)); }
  if (extra.length) { lines.push(`  fields only in safe: ${extra.join(', ')}`); all.extraInSafe.push(...extra.map((f) => `${k}.${f}`)); }
  for (const f of lf.filter((x) => sf.includes(x))) {
    const a = L.fields[f], b = S.fields[f];
    if (a.alias !== b.alias || a.dbCol !== b.dbCol) { lines.push(`  ${f}: column legacy ${a.alias}.${a.dbCol} / safe ${b.alias}.${b.dbCol}`); all.colDiff.push(`${k}.${f}`); }
    if (a.type !== b.type) { lines.push(`  ${f}: type legacy ${a.type} / safe ${b.type}`); all.typeDiff.push(`${k}.${f} (${a.type}/${b.type})`); }
    if (a.label !== b.label) lines.push(`  ${f}: label legacy ${JSON.stringify(a.label)} / safe ${JSON.stringify(b.label)}`);
    if (!!a.hideByDefault !== !!b.hideByDefault) { lines.push(`  ${f}: hideByDefault legacy ${!!a.hideByDefault} / safe ${!!b.hideByDefault}`); all.hideDiff.push(`${k}.${f}`); }
  }
  if (JSON.stringify(L.defaultColumns ?? null) !== JSON.stringify(S.defaultColumns ?? null)) { lines.push(`  defaultColumns: legacy ${JSON.stringify(L.defaultColumns ?? null)} / safe ${JSON.stringify(S.defaultColumns ?? null)}`); all.defaults.push(`${k}.defaultColumns`); }
  for (const r of ['allowedFilterFields', 'sortFields', 'exportFields', 'defaultSort', 'platformAdminOnly']) {
    if (S[r] !== undefined) { lines.push(`  safe-only restriction ${r}: ${JSON.stringify(S[r])}`); all.restrictions.push(`${k}.${r}`); }
  }
  lines.push(`  scope: safe tenantColumn ${S.primaryAlias}.${S.tenantColumn}, agencyColumn ${S.agencyColumn ? S.primaryAlias + '.' + S.agencyColumn : 'none'}; legacy permission ${REPORT_SOURCE_PERMISSION[k] ?? 'none'}`);
  p(`${k}: READY`);
  for (const l of lines) p(l);
}
p();
p(`SUMMARY sources ${counts.sources}, READY ${counts.ready}, DISABLED ${counts.disabled}, only legacy ${counts.onlyLegacy}, only safe ${counts.onlySafe}`);
for (const [k, v] of Object.entries(all)) p(`SUMMARY ${k} (${v.length}): ${v.join(', ') || '-'}`);
process.stdout.write(out.join('\n') + '\n');
