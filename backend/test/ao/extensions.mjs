import { readFileSync } from 'node:fs';
import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
import { layout, fingerprint, sha } from './identity.mjs';
const require = createRequire(import.meta.url);
const { ordered18 } = require('../../dist/src/ao/admission');
const { catalog, catalogDigest } = require('../../dist/src/ao/catalog');
const read = (name) => readFileSync('prisma/release/ao/' + name, 'utf8');
const tables = [
  'ao_catalog',
  'ao_preferences',
  'ao_contract_files',
  'ao_reopenings',
  'ao_agenda',
  'ao_events',
];
export async function installExtensions(c, major, exceptions) {
  const {
    rows: [target],
  } = await c.query("SELECT current_database() AS db, inet_server_addr()=inet '127.0.0.1' AS local");
  assert.ok(target.local && target.db === 'ao_lab_' + major);
  const current = catalogDigest(await catalog(c));
  const ordered = major === '18' && [ordered18.base, ordered18.post].includes(current);
  const base = ordered ? ordered18.base : JSON.parse(read('tier-s.lock.json'))[major].post;
  const before = await catalog(c);
  const fn = 'extensions/004-customer.sql',
    sql = read(fn);
  const cmds = sql
    .split(';')
    .map((x) => x.trim())
    .filter(Boolean);
  assert.equal(cmds.length, 8);
  assert.deepEqual(
    cmds.flatMap((x) => x.match(/^CREATE TABLE (ao_\w+) /)?.[1] ?? []),
    tables,
  );
  assert.ok(
    cmds.every(
      (x) =>
        /^CREATE (TABLE ao_|UNIQUE INDEX ao_\w+ ON ao_)/.test(x) &&
        !/\b(REFERENCES|ALTER|DROP|TRIGGER|DELETE|UPDATE|INSERT|SELECT|GRANT|REVOKE|COPY|EXECUTE)\b/i.test(x),
    ),
  );
  const expected = JSON.parse(read('extensions/lock.json'))[major];
  if (ordered) expected.post = ordered18.post;
  assert.equal(expected.sql, sha(sql));
  const history = await c.query(
    `SELECT "sqlSha256", "specSha256", "statementCount",status FROM release_migration_history WHERE id=$1 AND "releaseId"='AO1-S'`,
    [fn],
  );
  if (catalogDigest(before) === expected.post) {
    assert.deepEqual(history.rows, [
      {
        sqlSha256: expected.sql,
        specSha256: sha(read('extensions/lock.json')),
        statementCount: expected.count,
        status: 'APPLIED',
      },
    ]);
    return { replay: 'verified-no-op' };
  }
  assert.equal(history.rowCount, 0);
  assert.equal(catalogDigest(before), base);
  const old = await layout(c);
  const data = await fingerprint(c, old, exceptions);
  await c.query('BEGIN');
  try {
    for (const sql of cmds) {
      await c.query(sql);
      const now = await catalog(c);
      for (const [key, v] of Object.entries(before)) assert.equal(now[key], v, key);
      assert.deepEqual(await fingerprint(c, old, exceptions), data);
    }
    const post = catalogDigest(await catalog(c));
    const details = { sql: sha(sql), post, count: cmds.length };

    assert.deepEqual(details, expected);
    await c.query(
      `INSERT INTO release_migration_history(id,"releaseId","migrationName","sqlSha256","specSha256","gateEvidenceSha256","executedBy","startedAt","finishedAt",status,"statementCount")
    VALUES($1,'AO1-S',$1,$2,$3,$4,'lab',transaction_timestamp(),clock_timestamp(),'APPLIED',$5)`,
      [fn, details.sql, sha(read('extensions/lock.json')), base, cmds.length],
    );
    await c.query('COMMIT');
    return { ...details, base, oldTables: Object.keys(old).length, tables };
  } catch (err) {
    await c.query('ROLLBACK');
    throw err;
  }
}
