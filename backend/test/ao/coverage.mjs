// Reconcile every R2 diagnostic against the independent AO contract.
// The R2 result and its fail-closed semantics are never rewritten.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { references } = require('../../dist/src/ao/references');
export async function verifyCoverage(c, decisions, catalog, manifest, app) {
  const relations = references();
  const groups = {};
  const report = {};
  const schema = await c.query(
    `SELECT name, 1 FROM (SELECT migration_name AS name FROM _prisma_migrations) h`,
  );
  const applied = new Set(schema.rows.map((r) => r.name));
  const known = new Set(manifest.release.map((m) => m.name));
  for (const decision of decisions.filter((d) => d.phase !== 'cleared')) {
    const { code, object, action, target } = decision;
    const item = code + ' ' + object;
    const [t, k] = object.split('.');
    assert.ok(!report[item], item);
    let proof;
    switch (action) {
      case 'preserve':
        assert.ok(catalog[target], item);
        proof = 'original-definition-and-native-client';
        break;
      case 'development-only':
        assert.ok(known.has(object) && !applied.has(object) && applied.size === 13, item);
        proof = 'separate-history';
        break;
      case 'application-parent':
      case 'application-reference': {
        const r = relations.find((x) => x.child === t && x.child + '_' + x.col + '_fkey' === k);
        assert.ok(r && app.references.relations === relations.length, item);
        assert.ok(!catalog['con:' + object], item);
        proof = 'parent-guard/' + r.key;
        break;
      }
      case 'restrict':
        assert.match(catalog[target], /ON UPDATE RESTRICT ON DELETE RESTRICT/);
        proof = 'restrict-both-actions';
        break;
      case 'exclusive-note':
        assert.match(catalog[target], /num_nonnulls/);
        proof = 'one-note-reference';
        break;
      case 'nullable-no-default':
        assert.doesNotMatch(catalog[target], /NOT NULL|DEFAULT/);
        proof = 'nullable-read-fallback';
        break;
      case 'omit-old-index':
        assert.ok(!catalog['idx:' + k], item);
        if (k.endsWith('_key'))
          assert.match(catalog['idx:saas_phase1_seq_snapshot_unique'], /CREATE UNIQUE INDEX/);
        proof = k.endsWith('_key') ? 'preserved-unique-key' : 'old-index-set-preserved';
        break;
      case 'vehicle-side-table':
      case 'separate-storage':
        assert.ok(catalog['rel:' + target], item);
        assert.ok(!catalog['col:' + object] && !catalog['con:' + object] && !catalog['idx:' + k], item);
        proof = 'side-table/' + target;
        break;
      default:
        assert.fail(item);
    }
    groups[action] = (groups[action] ?? 0) + 1;
    report[item] = proof;
  }
  assert.equal(Object.keys(report).length, 228);
  return { groups, report };
}
