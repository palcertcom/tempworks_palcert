#!/usr/bin/env node
// Phase 7A (BD-45, approved 2026-12-05) — READ-ONLY inventory of legacy
// accounts and agencies that are not linked to a company (tenant).
//
// Since BD-45 a principal without platform authority and without an
// authorized tenant association reaches no company function (RolesGuard:
// TENANT.ASSOCIATION_REQUIRED). This tool lists who is affected so the
// product owner can decide, case by case, what to do. It NEVER links,
// moves, deletes or edits anything: it runs one READ ONLY transaction with a
// bounded statement timeout and prints identifiers and counts only (no
// names, e-mail addresses or other personal data).
//
// It is intended for local and (in Phase 7B, by an operator, under that
// phase's own approval) read-only use. It refuses to run without an
// explicit DATABASE_URL and has no write mode.
//
// Usage:
//   DATABASE_URL=postgres://... node scripts/security/legacy-unlinked-inventory.mjs [--json] [--out FILE]
//
// Classes:
//   users.unlinked          ACTIVE/PENDING-like user, not deleted, no home
//                           tenant (agency missing or agency without tenant),
//                           no ACTIVE membership, no PlatformAdmin row —
//                           blocked by BD-45 at every company endpoint.
//   users.membershipOnly    no home tenant but >= 1 ACTIVE membership — can
//                           still choose a company (switch-tenant); listed
//                           for information.
//   users.platformOnly      no home tenant, no membership, PlatformAdmin row —
//                           unaffected for requests their level covers.
//   agencies.unlinked       agency, not deleted, tenantId NULL, with counts
//                           of attached users / employees / applicants.
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const BACKEND = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(join(BACKEND, 'package.json'));

const args = process.argv.slice(2);
const asJson = args.includes('--json');
const outIdx = args.indexOf('--out');
const outFile = outIdx >= 0 ? args[outIdx + 1] : null;

export const QUERIES = Object.freeze({
  users: `
    SELECT u.id, u.status::text AS status,
           (a.id IS NULL) AS "agencyMissing",
           (a.id IS NOT NULL AND a."tenantId" IS NULL) AS "agencyWithoutTenant",
           (SELECT count(*)::int FROM tenant_memberships m WHERE m."userId" = u.id AND m.status::text = 'ACTIVE') AS "activeMemberships",
           EXISTS (SELECT 1 FROM platform_admins p WHERE p."userId" = u.id) AS "platformAdmin"
      FROM users u
      LEFT JOIN agencies a ON a.id = u."agencyId"
     WHERE u."deletedAt" IS NULL
       AND (a.id IS NULL OR a."tenantId" IS NULL)
     ORDER BY u.id`,
  agencies: `
    SELECT a.id, a.status::text AS status,
           (SELECT count(*)::int FROM users u WHERE u."agencyId" = a.id AND u."deletedAt" IS NULL) AS users,
           (SELECT count(*)::int FROM employees e WHERE e."agencyId" = a.id AND e."deletedAt" IS NULL) AS employees,
           (SELECT count(*)::int FROM applicants p WHERE p."agencyId" = a.id AND p."deletedAt" IS NULL) AS applicants
      FROM agencies a
     WHERE a."deletedAt" IS NULL AND a."tenantId" IS NULL
     ORDER BY a.id`,
});

/** Classify the rows of QUERIES.users (exported for the unit test). */
export function classifyUsers(rows) {
  const out = { unlinked: [], membershipOnly: [], platformOnly: [] };
  for (const r of rows) {
    const entry = { id: r.id, status: r.status, reason: r.agencyMissing ? 'NO_AGENCY' : 'AGENCY_WITHOUT_TENANT', activeMemberships: r.activeMemberships };
    if (r.activeMemberships > 0) out.membershipOnly.push(entry);
    else if (r.platformAdmin) out.platformOnly.push(entry);
    else out.unlinked.push(entry);
  }
  return out;
}

export async function inventory(client) {
  await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    await client.query("SET LOCAL statement_timeout = '30s'");
    const users = classifyUsers((await client.query(QUERIES.users)).rows);
    const agencies = (await client.query(QUERIES.agencies)).rows;
    return {
      tool: 'legacy-unlinked-inventory',
      readOnly: true,
      generatedAt: new Date().toISOString(),
      summary: {
        usersUnlinked: users.unlinked.length,
        usersMembershipOnly: users.membershipOnly.length,
        usersPlatformOnly: users.platformOnly.length,
        agenciesUnlinked: agencies.length,
      },
      users,
      agencies,
      note: 'Report only. Nothing was linked, moved, deleted or changed. Any remediation needs a separate product-owner decision.',
    };
  } finally {
    await client.query('ROLLBACK');
  }
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) { console.error('DATABASE_URL is required (no default, no .env lookup).'); process.exit(2); }
  const { Client } = require('pg');
  const client = new Client({ connectionString: url, application_name: 'legacy-unlinked-inventory' });
  await client.connect();
  try {
    const r = await inventory(client);
    if (outFile) writeFileSync(outFile, JSON.stringify(r, null, 2) + '\n');
    if (asJson) console.log(JSON.stringify(r, null, 2));
    else console.log(JSON.stringify(r.summary));
  } finally {
    await client.end();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(`legacy-unlinked-inventory failed: ${e?.message ?? e}`); process.exit(1); });
}
