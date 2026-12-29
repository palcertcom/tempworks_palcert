import { resolveOperations } from './resolve';
import { Client } from 'pg';
import { readFileSync } from 'node:fs';
import { runReadOnlyReadiness } from '../schema/schema-readiness';
import { verifyAoSchema } from './admission';
import { hash } from './catalog';

// Both entry points check their own schema. A build with
// physical AO mappings must satisfy BOTH the exact compatibility baseline
// and every catalog, checksum and migration-history invariant.
const lock = JSON.parse(readFileSync('prisma/release/ao/tier-s.lock.json', 'utf8'));
export function compareDiagnostics(found: string[]) {
  const expected: string[] = lock.final;
  const actual = [...found].sort();
  if (
    expected.length !== 228 ||
    new Set(expected).size !== 228 ||
    actual.length !== expected.length ||
    actual.some((k, i) => k !== expected[i])
  )
    throw Error('AO_R2_UNREVIEWED_DIFFERENCE');
  return { matched: actual.length, sha256: hash(JSON.stringify(actual)) };
}
export async function checkR2(c: Client, release = false) {
  await verifyAoSchema(c, release);
  const ordinary = await runReadOnlyReadiness(c);
  const keys = ordinary.failures.map((f) => f.code + ' ' + f.object);
  const report = compareDiagnostics(keys);
  return { ...report, ...(await resolveOperations(c, keys)) };
}
