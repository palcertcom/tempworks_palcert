/**
 * `npm run db:sync-permissions` — Phase 7A-RBAC (D-07 / REV-078, approval 1.1).
 *
 * This command USED to delete every grant of each system role and re-insert
 * the code's default set, without a transaction: it re-granted revoked
 * permissions, removed customized grants and could leave roles half-written.
 * That behaviour is gone. The command is now the READ-ONLY reconciliation
 * report (P4): it compares each role's current grants with the approved
 * defaults (prisma/permissions/permission-catalog.json) and lists missing
 * defaults (recorded revocations vs unknown history), extra grants (recorded
 * custom grants vs unknown origin), holders and candidate entries. It runs in
 * a READ ONLY transaction and changes nothing — not even permission
 * definitions.
 *
 * Any change to an existing installation needs an approved, reviewed change
 * set applied with the local-only tool:
 *   node scripts/permissions/permission-admin.mjs apply --change-set=<file> --checksum=<sha256> --release-sha=<HEAD> --local-only
 * Every argument that used to mean "apply" is refused.
 *
 *   npm run db:sync-permissions                      # report to stdout
 *   npm run db:sync-permissions -- --out=report.json # report to a file
 */
import { Client } from 'pg';
import { writeFileSync } from 'fs';
import { join } from 'path';
import * as dotenv from 'dotenv';
import { resolvePoolSsl } from './pg-ssl';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const permissionCore = require('./permissions/permission-core.cjs');

dotenv.config({ path: join(__dirname, '../.env') });

const REFUSED_ARGS = ['--apply', '--force', '--sync', '--reset', '--write', '--yes'];

async function main() {
  const args = process.argv.slice(2);
  const refused = args.filter((a) => REFUSED_ARGS.includes(a.split('=')[0]));
  if (refused.length) {
    console.error(`REFUSED (${refused.join(', ')}): db:sync-permissions is a read-only report since Phase 7A-RBAC (D-07). ` +
      'Changes to an existing installation need an approved change set: scripts/permissions/permission-admin.mjs (local-only).');
    process.exit(3);
  }
  const unknown = args.filter((a) => !a.startsWith('--out='));
  if (unknown.length) { console.error(`unknown argument(s): ${unknown.join(' ')}`); process.exit(2); }
  const out = args.find((a) => a.startsWith('--out='))?.slice(6);

  const client = new Client({ connectionString: process.env.DATABASE_URL, ssl: resolvePoolSsl(process.env.DATABASE_URL) });
  await client.connect();
  try {
    const report = await permissionCore.reconcile(client, {});
    const text = JSON.stringify(report, null, 2);
    if (out) writeFileSync(out, text + '\n');
    else console.log(text);
    console.error(`Read-only reconciliation: ${report.summary.matching}/${report.summary.roles} catalog roles match; ` +
      `missing (unknown history) ${report.summary.missingUnknownHistory}, recorded revocations ${report.summary.recordedRevocations}, ` +
      `extra (unknown origin) ${report.summary.extraUnknownOrigin}, recorded custom grants ${report.summary.recordedCustomGrants}. Nothing was changed.`);
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error('Reconciliation report failed:', err?.code ?? '', err?.message ?? err);
  process.exit(1);
});
