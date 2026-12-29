// Validate each ordinary diagnostic against the operational contract.
// The physical schema, both histories and client source digests are
// checked separately by verifyAoSchema. Never modify a readiness result.
import { readFileSync } from 'node:fs';
import type { Client } from 'pg';
import { catalog, hash } from './catalog';
import { references } from './references';
const checksum = 'f0524a22f274fdcc7904ab768a8a9b67078a5120e17fde96edb7dffd9164a1f8';
export function readOperations(source: string): Record<string, [string, string, string]> {
  if (hash(source) !== checksum) throw Error('AO_R2_MAP_CHANGED');
  return JSON.parse(source);
}
export async function resolveOperations(c: Client, keys: string[]) {
  const operations = readOperations(readFileSync('prisma/release/ao/r2-operations.json', 'utf8'));
  const known = new Set(
    JSON.parse(readFileSync('prisma/release/release-manifest.json', 'utf8')).release.map((x: any) => x.name),
  );
  const physical = await catalog(c);
  const history = new Set(
    (await c.query('SELECT migration_name FROM _prisma_migrations')).rows.map((x) => x.migration_name),
  );
  const refs = references();
  if (keys.length !== Object.keys(operations).length || new Set(keys).size !== keys.length)
    throw Error('AO_R2_MAP_KEYS');
  const groups: Record<string, number> = {};
  const proofs: Record<string, string> = {};
  for (const key of [...keys].sort()) {
    const entry = operations[key];
    if (!entry) throw Error('AO_R2_MAP_KEY');
    const [action, target, proof] = entry;
    const object = key.split(' ')[1];
    const [table, name] = object.split('.');
    const def = physical[target];
    let valid = false;
    switch (action) {
      case 'preserve':
        valid = !!def;
        break;
      case 'development-only':
        valid = known.has(object) && !history.has(object) && history.size === 13;
        break;
      case 'application-reference':
      case 'application-parent':
        valid =
          !physical['con:' + object] &&
          refs.some(
            (r) =>
              r.child === table &&
              table + '_' + r.col + '_fkey' === name &&
              'parent-guard/' + r.key === proof,
          );
        break;
      case 'restrict':
        valid = !!def && def.includes('ON UPDATE RESTRICT ON DELETE RESTRICT');
        break;
      case 'exclusive-note':
        valid = !!def && def.includes('num_nonnulls');
        break;
      case 'nullable-no-default':
        valid = !!def && !/NOT NULL|DEFAULT/.test(def);
        break;
      case 'omit-old-index':
        valid =
          !physical['idx:' + name] &&
          (!name.endsWith('_key') ||
            /CREATE UNIQUE INDEX/.test(physical['idx:saas_phase1_seq_snapshot_unique']));
        break;
      case 'vehicle-side-table':
      case 'separate-storage':
        valid =
          !!physical['rel:' + target] &&
          !physical['col:' + object] &&
          !physical['con:' + object] &&
          !physical['idx:' + name];
        break;
    }
    if (!valid) throw Error('AO_R2_UNRESOLVED ' + key);
    groups[action] = (groups[action] ?? 0) + 1;
    proofs[key] = proof;
  }
  return {
    resolved: Object.keys(proofs).length,
    groups,
    proofDigest: hash(JSON.stringify(proofs)),
    mapDigest: checksum,
  };
}
