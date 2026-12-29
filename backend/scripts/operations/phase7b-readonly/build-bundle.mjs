#!/usr/bin/env node
// Phase 7B operator toolkit — build the SANITIZED evidence bundle (README §8).
//
//   node build-bundle.mjs --out=<evidence dir> [--input=<operator-input.json>]
//
// Reads only the sanitized parts (<out>/parts/{db,provider,storage}.json) and
// the operator input file; never the raw area. Writes <out>/sanitized/:
//   run.json        toolkit revision, evidence class, parts, determination
//   preflight.json  target identity (fingerprint, pseudonyms) + privilege verdict
//   items.json      items 1 – 36 with status, basis, method, facts
//   7b-NN.json      one file per item (doc 74 §0 rule 5)
//   SUMMARY.md      human-readable table
//   manifest.json   sha256 of every file above
// The determination is a PROPOSAL for the reviewer; synthetic evidence always
// leaves Phase 7B BLOCKED.
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Refusal, TOOLKIT_NAME, TOOLKIT_VERSION, toolkitRevision, evidenceDir, readJson, sha256, parseArgs, BASELINE_REVISION, RELEASE_REVISION } from './lib/core.mjs';
import { evaluate, totals, ITEMS } from './lib/items.mjs';

const INPUT_KIND = 'tempworks-phase7b-operator-input';

/** Only the attested facts the evaluator needs; free text is truncated, holder lists become counts. */
export function sanitizeInput(inp) {
  if (!inp) return null;
  if (inp.kind !== INPUT_KIND || inp.version !== 1) throw new Refusal('OPERATOR_INPUT_KIND', { expected: `${INPUT_KIND} v1` });
  const s = (v, n = 80) => (v === undefined || v === null ? v : String(v).slice(0, n));
  const plan = {};
  for (const [k, v] of Object.entries(inp.explicitGrantPlan ?? {})) plan[k] = { decided: v?.decided === true, holders: Array.isArray(v?.holders) ? v.holders.map(() => 'redacted') : [] };
  return {
    kind: INPUT_KIND, version: 1,
    attestedBy: s(inp.attestedBy, 40), attestedAt: s(inp.attestedAt, 30),
    deployedRevision: inp.deployedRevision?.sha ? { sha: s(inp.deployedRevision.sha, 40), method: s(inp.deployedRevision.method, 60) } : null,
    provider: { name: s(inp.provider?.name, 40), confirmed: inp.provider?.confirmed === true },
    config: Object.fromEntries(Object.entries(inp.config ?? {}).filter(([, v]) => typeof v === 'boolean' || v === null)),
    topology: { T01_proxyChain: s(inp.topology?.T01_proxyChain, 200), T02_trustProxy: s(inp.topology?.T02_trustProxy, 40), T03_instances: inp.topology?.T03_instances ?? null, T04_sharedThrottleStore: inp.topology?.T04_sharedThrottleStore ?? null },
    explicitGrantPlan: plan,
    grantIntentDecisions: { recorded: inp.grantIntentDecisions?.recorded === true, reference: s(inp.grantIntentDecisions?.reference, 80) },
    backups: { maxAgeHours: Number(inp.backups?.maxAgeHours ?? 48) },
    cdn: { formerlyPublicObjectsMayBeCached: inp.cdn?.formerlyPublicObjectsMayBeCached ?? null },
  };
}

export function determination(evidenceClass, items, partsPresent) {
  if (evidenceClass !== 'OPERATIONAL_READ_ONLY') return { value: 'PHASE_7B_BLOCKED', note: 'synthetic evidence never completes Phase 7B: it only demonstrates the toolkit' };
  const applicable = items.filter((i) => !['DEFERRED_BY_AUTHORIZATION', 'NOT_EXECUTED', 'NOT_APPLICABLE'].includes(i.status));
  const observed = applicable.filter((i) => i.status === 'VERIFIED' || i.status === 'FINDING');
  if (!observed.length) return { value: 'PHASE_7B_BLOCKED', note: 'no item observed' };
  if (observed.length === applicable.length && partsPresent.db) return { value: 'PHASE_7B_COMPLETED_PROPOSED', note: 'every applicable item observed (VERIFIED or FINDING); proposal for the reviewer' };
  return { value: 'PHASE_7B_PARTIALLY_COMPLETED_PROPOSED', note: `${observed.length} of ${applicable.length} applicable item(s) observed; proposal for the reviewer` };
}

function summaryMd(run, items) {
  const t = totals(items);
  const lines = [
    `# Phase 7B read-only assessment — sanitized summary`, '',
    `- Evidence class: **${run.evidenceClass}**`,
    `- Determination (proposal for the reviewer): **${run.determination.value}** — ${run.determination.note}`,
    `- Toolkit: ${run.toolkit.name} v${run.toolkit.version}, revision \`${run.toolkit.revision}\``,
    `- Built: ${run.builtAt}`,
    `- Parts: ${Object.entries(run.parts).map(([k, v]) => `${k} ${v ? (v.complete ? 'complete' : 'incomplete') : 'absent'}`).join('; ')}`,
    `- Totals: ${Object.entries(t).map(([k, v]) => `${k} ${v}`).join(', ')}`, '',
    '| # | Item | Status | Basis | Reason |', '|---|---|---|---|---|',
    ...items.map((i) => `| ${i.item} | ${i.title} | ${i.status}${i.restorePart ? ` (restore: ${i.restorePart})` : ''} | ${i.basis.join(', ')} | ${(i.reasons ?? []).join('; ').replace(/\|/g, '/')} |`),
    '', '## Manual input still required', '',
    ...(items.flatMap((i) => (i.manualInputRequired ?? []).map((m) => `- item ${i.item}: ${m}`)).length ? items.flatMap((i) => (i.manualInputRequired ?? []).map((m) => `- item ${i.item}: ${m}`)) : ['- none']),
    '', 'Counts, catalog facts, permission names and pseudonymous identifiers only. Pseudonyms are keyed per assessment; the key and the map stay in the operator\'s raw area.', '',
  ];
  return lines.join('\n');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const out = evidenceDir(args.out);
  const load = (f) => (existsSync(join(out, 'parts', f)) ? readJson(join(out, 'parts', f)) : null);
  const db = load('db.json'); const provider = load('provider.json'); const storage = load('storage.json');
  const inputPath = args.input ?? join(out, 'operator-input.json');
  const input = existsSync(inputPath) ? sanitizeInput(readJson(inputPath)) : null;
  if (!db && !provider && !storage) throw new Refusal('NO_PARTS', { note: 'run assess-db / provider / storage first' });
  const classes = [db, provider, storage].filter(Boolean).map((x) => x.evidenceClass);
  const evidenceClass = classes.every((c) => c === 'OPERATIONAL_READ_ONLY') ? 'OPERATIONAL_READ_ONLY' : 'SYNTHETIC_LOCAL';
  const items = evaluate({ db: db && !db.refused ? db : db ? { ...db, queries: {} } : null, provider, storage, input });
  const partsPresent = { db: db ? { complete: !!db.complete, refused: !!db.refused, skipped: db.skipped ?? [] } : null, provider: provider ? { complete: !!provider.complete } : null, storage: storage ? { complete: !!storage.complete } : null, operatorInput: input ? { present: true } : null };
  const run = {
    kind: 'tempworks-phase7b-sanitized-bundle', version: 1,
    toolkit: { name: TOOLKIT_NAME, version: TOOLKIT_VERSION, revision: toolkitRevision() },
    baselineRevision: BASELINE_REVISION, releaseRevision: RELEASE_REVISION,
    evidenceClass, builtAt: new Date().toISOString(),
    dbRun: db ? { startedAt: db.startedAt, finishedAt: db.finishedAt, toolkitRevision: db.toolkit?.revision } : null,
    parts: partsPresent, totals: totals(items),
    determination: determination(evidenceClass, items, partsPresent),
  };
  const dir = join(out, 'sanitized');
  if (existsSync(dir)) for (const f of readdirSync(dir)) rmSync(join(dir, f), { force: true });
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const files = {};
  const put = (name, content) => { const text = typeof content === 'string' ? content : JSON.stringify(content, null, 2) + '\n'; writeFileSync(join(dir, name), text, { mode: 0o600 }); files[name] = sha256(text); };
  put('run.json', run);
  put('preflight.json', db ? { evidenceClass, identity: db.identity, preflight: db.preflight, refused: !!db.refused, schema: db.schema ?? null, queries: Object.fromEntries(Object.entries(db.queries ?? {}).map(([k, v]) => [k, { items: v.items, status: v.status, ms: v.ms, parts: v.parts }])) } : { evidenceClass, database: 'not assessed' });
  put('items.json', { evidenceClass, items });
  if (input) put('operator-input.sanitized.json', input);
  for (const i of items) put(`${i.id}.json`, { evidenceClass, toolkitRevision: run.toolkit.revision, ...i });
  put('SUMMARY.md', summaryMd(run, items));
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ kind: 'tempworks-phase7b-bundle-manifest', version: 1, evidenceClass, files }, null, 2) + '\n', { mode: 0o600 });
  process.stdout.write(`bundle: ${dir}\n  ${Object.entries(run.totals).map(([k, v]) => `${k} ${v}`).join(', ')}\n  determination (proposal): ${run.determination.value}\n`);
  return 0;
}

if (process.argv[1] && process.argv[1].endsWith('build-bundle.mjs')) {
  main().then((c) => { process.exitCode = c; }).catch((e) => { process.stdout.write(`${e instanceof Refusal ? 'REFUSED' : 'ERROR'}: ${e.code ?? ''} ${JSON.stringify(e.detail ?? String(e.message ?? '').slice(0, 200))}\n`); process.exitCode = e instanceof Refusal ? 3 : 4; });
}
export { ITEMS };
