#!/usr/bin/env node
// Phase 7A-RBAC (§10 evidence): explicit change-set examples and dry-run (P4)
// reports, produced on a THROWAWAY local PostgreSQL cluster with synthetic
// data only. Run from backend/:
//
//   node ../docs/software2-improvements/evidence/phase7a-rbac/package-a/change-set-examples.mjs <outdir>
//
// Steps: release-install the schema → P1 fresh install (final matrix) →
// simulate a customized installation (one recorded custom grant and one
// recorded revocation through an approved change set, plus one grant and one
// revocation made outside every supported path = unknown history) → P4 report
// (dry run, read-only) → draft a change set (read-only) → apply it → P4 again
// → a replay and a stale set are refused. Every JSON written is sanitized
// (no host, port or password; ids are synthetic UUIDs of a deleted cluster).
import { writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const BACKEND = resolve(process.cwd());
const OUT = resolve(process.argv[2] || 'change-set-examples');
mkdirSync(OUT, { recursive: true });
const { startThrowawayCluster } = await import(join(BACKEND, 'scripts/release/lib/throwaway-pg.mjs'));
const { run: releaseRun, FIXTURE_BUILD } = await import(join(BACKEND, 'scripts/release/release-migrate.mjs'));
const { run: adminRun } = await import(join(BACKEND, 'scripts/permissions/permission-admin.mjs'));
const require = createRequire(join(BACKEND, 'package.json'));
const { Client } = require('pg');
const HEAD = spawnSync('git', ['-C', BACKEND, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();

const cluster = await startThrowawayCluster('csx');
const DB = 'p7_val_rbac_examples';
const scrub = (x) => JSON.parse(JSON.stringify(x).replace(/postgres(ql)?:\/\/[^"]*/g, '<loopback-url>'));
const save = (name, obj) => writeFileSync(join(OUT, name), JSON.stringify(scrub(obj), null, 2) + '\n');
const admin = (o) => adminRun({ url: cluster.url(DB), localOnly: true, env: { NODE_ENV: 'test' }, skipGitCheck: true, releaseSha: HEAD, ...o });
const must = (r, what) => { if (r.outcome !== 'OK') throw new Error(`${what}: ${JSON.stringify(r.refusal)}`); return r; };
try {
  cluster.psql('postgres', `CREATE DATABASE "${DB}"`);
  must(await releaseRun({ command: 'install', url: cluster.url(DB), localOnly: true, env: { NODE_ENV: 'test' }, fixtureBuild: FIXTURE_BUILD }), 'install');
  save('01-fresh-install.json', must(await admin({ command: 'fresh-install' }), 'fresh install'));

  // A customized installation: recorded changes (approved change set) ...
  const rec = must(await admin({ command: 'draft', id: 'EXAMPLE-CUSTOMIZATION-1', approvalRef: 'EXAMPLE-ONLY (synthetic)',
    entries: [
      { operation: 'GRANT', role: { name: 'Recruiter' }, permission: { name: 'reports:export' } },
      { operation: 'REVOKE', role: { name: 'HR Manager' }, permission: { name: 'logs:read' } },
    ] }), 'draft customization');
  save('02-change-set-customization.json', rec.result);
  save('03-apply-customization.json', must(await admin({ command: 'apply', changeSet: rec.result, checksum: rec.result.checksum }), 'apply customization'));
  // ... and changes made outside every supported path (unknown history).
  const c = new Client({ connectionString: cluster.url(DB) }); await c.connect();
  await c.query(`INSERT INTO role_permissions ("roleId","permissionId") SELECT r.id, p.id FROM roles r, permissions p WHERE r.name='Finance' AND p.name='vehicles:read'`);
  await c.query(`DELETE FROM role_permissions rp USING roles r, permissions p WHERE rp."roleId"=r.id AND rp."permissionId"=p.id AND r.name='Compliance Officer' AND p.name='agencies:read'`);
  await c.end();

  // Dry run: the read-only P4 report.
  save('04-dry-run-report-before.json', must(await admin({ command: 'report' }), 'report'));
  // Draft (read-only) a proposed change set restoring the unknown-history default and removing the unknown-origin grant.
  const d = must(await admin({ command: 'draft', id: 'EXAMPLE-PROPOSAL-1', approvalRef: 'EXAMPLE-ONLY (synthetic)',
    entries: [
      { operation: 'GRANT', role: { name: 'Compliance Officer' }, permission: { name: 'agencies:read' } },
      { operation: 'REVOKE', role: { name: 'Finance' }, permission: { name: 'vehicles:read' } },
    ] }), 'draft proposal');
  save('05-change-set-proposal.json', d.result);
  save('06-apply-proposal.json', must(await admin({ command: 'apply', changeSet: d.result, checksum: d.result.checksum }), 'apply proposal'));
  save('07-dry-run-report-after.json', must(await admin({ command: 'report' }), 'report after'));
  // Refusals: replay and stale.
  const replay = await admin({ command: 'apply', changeSet: d.result, checksum: d.result.checksum });
  const stale = must(await admin({ command: 'draft', id: 'EXAMPLE-STALE-1', approvalRef: 'EXAMPLE-ONLY (synthetic)',
    entries: [{ operation: 'GRANT', role: { name: 'Recruiter' }, permission: { name: 'finance:read' } }] }), 'draft stale');
  const c2 = new Client({ connectionString: cluster.url(DB) }); await c2.connect();
  await c2.query(`INSERT INTO role_permissions ("roleId","permissionId") SELECT r.id, p.id FROM roles r, permissions p WHERE r.name='Recruiter' AND p.name='vehicles:read'`);
  await c2.end();
  const staleApply = await admin({ command: 'apply', changeSet: stale.result, checksum: stale.result.checksum });
  save('08-refusals.json', { replay: { outcome: replay.outcome, refusal: replay.refusal }, staleAfterConcurrentChange: { outcome: staleApply.outcome, refusal: staleApply.refusal } });
  if (replay.refusal?.code !== 'CHANGE_SET_ALREADY_APPLIED' || staleApply.refusal?.code !== 'STALE_CHANGE_SET') throw new Error('expected refusals not observed');
  console.log(`OK: examples written to ${OUT}`);
} finally { cluster.stop(); }
