// Build only from buildOrdered's throwaway SQL. No external input, provider access
// or updates to an existing installation. Reproduce the historical catalog at creation.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
export const fastDefaults = {
  agencies: 'isDefault',
  employees: 'profileLocked',
  maintenance_types: 'intervalMode',
  notifications: 'priority',
  reports: 'visibility',
  system_backups: 'fileMissing',
};
export function buildManaged(cluster) {
  assert.equal(new URL(cluster.url('tier_s')).hostname, '127.0.0.1');
  const dump = readFileSync(join(cluster.root, 'ordered-fixture.sql'), 'utf8');
  const seen = new Set();
  const fixture = dump.replace(/^CREATE TABLE public\.(\w+) \(\n([\s\S]*?)\n\);$/gm, (all, table, body) => {
    if (!Object.hasOwn(fastDefaults, table)) return all;
    const lines = body.split(',\n');
    const at = lines.findIndex(
      (line) => line.trim().split(' ')[0].replaceAll('"', '') === fastDefaults[table],
    );
    assert.ok(at > 0 && lines[at].includes(' DEFAULT '), table);
    const tail = lines.splice(at);
    let gap = '';
    if (table === 'agencies') {
      assert.equal(at, 27);
      assert.match(lines.at(-1), /"tenantId"/);
      lines.splice(26, 0, '    disposable_fixture_gap boolean');
      // This column only exists in the temporary fixture before loading test rows.
      gap = '\nALTER TABLE public.agencies DROP COLUMN disposable_fixture_gap;';
    }
    seen.add(table);
    return (
      'CREATE TABLE public.' +
      table +
      ' (\n' +
      lines.join(',\n') +
      '\n);' +
      gap +
      tail.map((line) => '\nALTER TABLE public.' + table + ' ADD COLUMN ' + line.trim() + ';').join('')
    );
  });
  assert.equal(seen.size, 6);
  cluster.psql('postgres', 'CREATE ROLE doadmin NOLOGIN');
  cluster.psql('postgres', 'CREATE DATABASE managed_seed OWNER doadmin');
  const path = join(cluster.root, 'managed-fixture.sql');
  writeFileSync(path, 'SET ROLE doadmin;\n' + fixture, { flag: 'wx', mode: 0o600 });
  const result = cluster.psqlFile('managed_seed', path);
  assert.equal(result.status, 0, result.err);
}
