#!/usr/bin/env node
// Phase 7B operator toolkit — validate a sanitized bundle before it leaves the
// operator's computer (README §9). Exit 0 = valid; 1 = invalid (each problem
// printed with file and rule, never with the matched text).
//
//   node validate-bundle.mjs --bundle=<out>/sanitized [--probe-env=NAME[,NAME…]]
//
// Checks:
//   S  structure — manifest present; every listed file exists with the
//      recorded sha256; no unlisted file; items 1 – 36 each exactly once;
//      valid statuses and bases; per-item files agree with items.json.
//   R  rules — item 22 restore part and item 36 DEFERRED_BY_AUTHORIZATION;
//      item 33 NOT_EXECUTED; a VERIFIED or FINDING item has an OBSERVED or
//      MANUAL_ATTESTATION basis; no item is VERIFIED on PROJECTION /
//      APPROXIMATION alone; synthetic evidence → PHASE_7B_BLOCKED; the
//      determination is a proposal value.
//   C  content — no e-mail address, connection string, URL, IP address
//      (other than loopback), credential-looking key/value, AWS / DO /
//      JWT / PEM token, provider-encrypted value, raw cuid / UUID database
//      identifier; with --probe-env, the VALUE of each named environment
//      variable (e.g. the password) appears in no file.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const STATUSES = ['VERIFIED', 'FINDING', 'BLOCKED', 'NOT_APPLICABLE', 'DEFERRED_BY_AUTHORIZATION', 'NOT_EXECUTED'];
const BASES = ['OBSERVED', 'MANUAL_ATTESTATION', 'PROJECTION', 'APPROXIMATION', 'NOT_OBSERVED'];
const DETERMINATIONS = ['PHASE_7B_BLOCKED', 'PHASE_7B_PARTIALLY_COMPLETED_PROPOSED', 'PHASE_7B_COMPLETED_PROPOSED'];

export const CONTENT_RULES = [
  ['EMAIL', /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/],
  ['CONNECTION_STRING', /\b(postgres(ql)?|mysql|mongodb(\+srv)?|redis):\/\//i],
  ['URL', /\bhttps?:\/\/[^\s"')]+/i],
  ['IPV4', /\b(?!127\.0\.0\.1\b)(?!0\.0\.0\.0\b)(\d{1,3}\.){3}\d{1,3}\b/],
  ['CREDENTIAL_KEY_VALUE', /"(password|passwd|pwd|secret|secretKey|secret_access_key|accessKey|access_key|apiKey|api_key|token|privateKey|connectionString)"\s*:\s*"[^"]+"/i],
  ['AWS_ACCESS_KEY', /\b(AKIA|ASIA)[A-Z0-9]{16}\b/],
  ['DO_TOKEN', /\bdo[po]_v1_[a-f0-9]{20,}/i],
  ['SPACES_KEY', /\bDO[0-9A-Z]{18}\b/],
  ['JWT', /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\./],
  ['PEM', /-----BEGIN [A-Z ]*(PRIVATE KEY|CERTIFICATE)-----/],
  ['PROVIDER_ENCRYPTED_VALUE', /EV\[\d+:/],
  ['UUID', /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i],
  ['CUID', /\bc[a-z0-9]{24}\b/],
  ['KNOWN_SYNTHETIC_SECRET', /Seed!2026Dev/],
];

const sha = (b) => createHash('sha256').update(b).digest('hex');

export function validateBundle(dir, { probeValues = [] } = {}) {
  const problems = [];
  const bad = (rule, file, detail = '') => problems.push({ rule, file, detail });
  if (!existsSync(join(dir, 'manifest.json'))) { bad('S-MANIFEST', 'manifest.json', 'missing'); return problems; }
  let manifest; try { manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')); } catch { bad('S-MANIFEST', 'manifest.json', 'unparseable'); return problems; }
  const listed = manifest.files ?? {};
  const onDisk = readdirSync(dir).filter((f) => f !== 'manifest.json');
  for (const f of onDisk) if (!(f in listed)) bad('S-UNLISTED-FILE', f);
  for (const [f, h] of Object.entries(listed)) {
    if (!existsSync(join(dir, f))) { bad('S-MISSING-FILE', f); continue; }
    if (sha(readFileSync(join(dir, f))) !== h) bad('S-CHECKSUM', f, 'content differs from the manifest');
  }
  // Content scan (every file, manifest included).
  for (const f of [...onDisk, 'manifest.json']) {
    const text = readFileSync(join(dir, f), 'utf8');
    for (const [rule, re] of CONTENT_RULES) { const m = re.exec(text); if (m) bad(`C-${rule}`, f, `at offset ${m.index}`); }
    for (const v of probeValues) if (v && v.length >= 4 && text.includes(v)) bad('C-PROBE-VALUE', f, 'the value of a probed environment variable appears');
  }
  // Structure and rules.
  const read = (f) => { try { return JSON.parse(readFileSync(join(dir, f), 'utf8')); } catch { bad('S-UNPARSEABLE', f); return null; } };
  const run = existsSync(join(dir, 'run.json')) ? read('run.json') : (bad('S-MISSING-FILE', 'run.json'), null);
  const itemsDoc = existsSync(join(dir, 'items.json')) ? read('items.json') : (bad('S-MISSING-FILE', 'items.json'), null);
  const items = itemsDoc?.items ?? [];
  const nums = items.map((i) => i.item).sort((a, b) => a - b);
  for (let n = 1; n <= 36; n++) if (nums.filter((x) => x === n).length !== 1) bad('S-ITEM-SET', 'items.json', `item ${n} present ${nums.filter((x) => x === n).length} time(s)`);
  for (const i of items) {
    if (!STATUSES.includes(i.status)) bad('S-STATUS', 'items.json', `item ${i.item}: ${i.status}`);
    for (const b of i.basis ?? []) if (!BASES.includes(b)) bad('S-BASIS', 'items.json', `item ${i.item}: ${b}`);
    if (['VERIFIED', 'FINDING'].includes(i.status) && !(i.basis ?? []).some((b) => b === 'OBSERVED' || b === 'MANUAL_ATTESTATION')) bad('R-BASIS', 'items.json', `item ${i.item} ${i.status} without an observed or attested basis`);
    if (i.status === 'VERIFIED' && (i.basis ?? []).every((b) => b === 'PROJECTION' || b === 'APPROXIMATION' || b === 'PROJECTION_WITH_ASSUMPTION')) bad('R-PROJECTION-VERIFIED', 'items.json', `item ${i.item}`);
    const f = `${i.id}.json`;
    if (!existsSync(join(dir, f))) bad('S-ITEM-FILE', f, 'missing');
    else { const x = read(f); if (x && (x.status !== i.status || x.item !== i.item)) bad('S-ITEM-FILE', f, 'differs from items.json'); }
  }
  const byN = Object.fromEntries(items.map((i) => [i.item, i]));
  if (byN[22] && byN[22].restorePart !== 'DEFERRED_BY_AUTHORIZATION') bad('R-ITEM22-RESTORE', 'items.json', 'restore part must stay DEFERRED_BY_AUTHORIZATION');
  if (byN[36] && byN[36].status !== 'DEFERRED_BY_AUTHORIZATION') bad('R-ITEM36', 'items.json', 'must be DEFERRED_BY_AUTHORIZATION');
  if (byN[33] && byN[33].status !== 'NOT_EXECUTED') bad('R-ITEM33', 'items.json', 'must be NOT_EXECUTED (reviewer document)');
  if (byN[29] && byN[29].status === 'VERIFIED' && !(byN[29].basis ?? []).includes('OBSERVED')) bad('R-ITEM29', 'items.json', 'VERIFIED needs the deployed (observed) semantics');
  if (run) {
    if (!DETERMINATIONS.includes(run.determination?.value)) bad('R-DETERMINATION', 'run.json', String(run.determination?.value));
    if (run.evidenceClass !== 'OPERATIONAL_READ_ONLY' && run.determination?.value !== 'PHASE_7B_BLOCKED') bad('R-SYNTHETIC-DETERMINATION', 'run.json', 'synthetic evidence must leave Phase 7B BLOCKED');
    if (itemsDoc && itemsDoc.evidenceClass !== run.evidenceClass) bad('S-EVIDENCE-CLASS', 'items.json', 'differs from run.json');
    if (manifest.evidenceClass !== run.evidenceClass) bad('S-EVIDENCE-CLASS', 'manifest.json', 'differs from run.json');
  }
  return problems;
}

function main() {
  const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
  const dir = arg('bundle');
  if (!dir) { process.stdout.write('usage: validate-bundle.mjs --bundle=<out>/sanitized [--probe-env=NAME,...]\n'); return 4; }
  const names = (arg('probe-env') ?? '').split(',').filter(Boolean);
  const probeValues = names.map((n) => process.env[n]).filter(Boolean);
  for (const n of names) delete process.env[n];
  const problems = validateBundle(resolve(dir), { probeValues });
  if (!problems.length) { process.stdout.write(`bundle VALID: ${resolve(dir)}${names.length ? ` (probed ${names.length} value(s))` : ''}\n`); return 0; }
  process.stdout.write(`bundle INVALID — ${problems.length} problem(s):\n${problems.map((p) => `  ${p.rule}  ${p.file}  ${p.detail}`).join('\n')}\n`);
  return 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main();
