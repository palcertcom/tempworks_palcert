#!/usr/bin/env node
// SEC-35 — read-only preflight report runner.
//
//   node scripts/saas/sec35/attendance-lock-preflight.mjs --db=<postgres url> [--out=<file.json>]
//
// Executes scripts/saas/sec35/attendance-lock-preflight.sql inside
// `BEGIN READ ONLY` (PostgreSQL rejects any write in such a transaction) and
// ROLLBACK. Prints a summary and, with --out, writes the full JSON report.
// It decides nothing and changes nothing; resolving blockers is an operator
// decision (doc 47 §4). The database URL is never printed.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(here, '..', '..', '..', 'package.json'));
const { Client } = require('pg');

const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

/** Split the SQL file into statements (no statement in it contains a semicolon in a literal). */
export function statementsOf(sql) {
  return sql.split('\n').filter((l) => !/^\s*--/.test(l)).join('\n')
    .split(/;\s*(?:\n|$)/).map((s) => s.trim()).filter(Boolean);
}

export async function runPreflight(client) {
  const sql = readFileSync(join(here, 'attendance-lock-preflight.sql'), 'utf8');
  const report = { generatedAt: new Date().toISOString(), sections: {} };
  await client.query('BEGIN READ ONLY');
  try {
    await client.query("SET LOCAL statement_timeout = '60s'");
    for (const stmt of statementsOf(sql)) {
      if (!/^select\b/i.test(stmt)) throw new Error('preflight refuses a non-SELECT statement');
      const { rows } = await client.query(stmt);
      for (const r of rows) {
        const { section, ...rest } = r;
        (report.sections[section] ??= []).push(rest);
      }
      const name = (stmt.match(/'(S\d+_[a-z_]+)'/) || [])[1];
      if (name) report.sections[name] ??= [];
    }
  } finally {
    await client.query('ROLLBACK');
  }
  const n = (k) => report.sections[k]?.length ?? 0;
  report.blockers = {
    duplicateEmployeeMonth: n('S2_duplicate_employee_month'),
    duplicateTenantMonth: n('S3_duplicate_tenant_month'),
    duplicateLegacyGlobalMonth: n('S4_duplicate_legacy_global_month'),
  };
  report.migrationWouldSucceed = Object.values(report.blockers).every((v) => v === 0);
  report.attention = {
    missingEmployee: n('S5_missing_employee'),
    deletedEmployee: n('S6_deleted_employee'),
    nonConsistentAttributionRows: n('S8_attribution_rows'),
    tenantWideUnknownTenant: n('S9_tenant_wide_unknown_tenant'),
    legacyGlobal: n('S10_legacy_global'),
  };
  return report;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const url = arg('db') ?? process.env.DATABASE_URL;
  if (!url) { console.error('usage: attendance-lock-preflight.mjs --db=<postgres url> [--out=<file.json>]'); process.exit(2); }
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const report = await runPreflight(client);
    const out = arg('out');
    if (out) writeFileSync(out, JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ blockers: report.blockers, migrationWouldSucceed: report.migrationWouldSucceed, attention: report.attention,
      kinds: report.sections.S1_kinds, attribution: report.sections.S7_attribution }, null, 2));
  } finally {
    await client.end();
  }
}
