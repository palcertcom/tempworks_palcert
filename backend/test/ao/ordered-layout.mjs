// A second empty lab DB created exclusively from the gate's synthetic fixture.
// No external SQL, catalog, row, URL or user-selectable digest is accepted.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { catalog, digest } from './identity.mjs';
const require = createRequire(import.meta.url);
const { positions, steps } = require('./ordered-18.json');
const { ordered18, layoutManifest, manifestHash } = require('../../dist/src/ao/admission');
const { Client } = require('pg');

export async function buildOrdered(cluster, target, build, baseline) {
  const db = 'canonical_seed';
  cluster.psql('postgres', 'CREATE DATABASE ' + db);
  const c = new Client({ connectionString: cluster.url(db) });
  await c.connect();
  let reference;
  try {
    await build(c);
    reference = await catalog(c);
    assert.equal(digest(reference), baseline.pre);
  } finally {
    await c.end();
  }

  const sql = execFileSync(join(cluster.BIN, 'pg_dump'), ['--no-owner', '--no-acl', db], {
    env: cluster.env(), encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
  });
  const changed = new Set();
  const expected = { ...reference };
  const fixture = sql.replace(/^CREATE TABLE public\.(\w+) \(\n([\s\S]*?)\n\);$/gm, (all, table, body) => {
    if (!Object.hasOwn(positions, table)) return all;
    assert.ok(!changed.has(table));
    changed.add(table);
    const lines = body.split(',\n');
    const order = positions[table];
    assert.deepEqual([...order].sort((a, b) => a - b), lines.map((_, i) => i + 1));
    const fields = order.map((from, to) => {
      const line = lines[from - 1];
      const column = /^\s+"?(\w+)"?\s+/.exec(line)[1];
      const key = 'col:' + table + '.' + column + '#attnum';
      assert.equal(reference[key], String(from));
      expected[key] = String(to + 1);
      return line;
    });
    return 'CREATE TABLE public.' + table + ' (\n' + fields.join(',\n') + '\n);';
  });
  assert.equal(changed.size, 24);
  assert.equal(Object.keys(expected).filter(k => expected[k] !== reference[k]).length, 440);
  assert.equal(digest(expected), ordered18.pre);
  const path = join(cluster.root, 'ordered-fixture.sql');
  writeFileSync(path, fixture, { flag: 'wx', mode: 0o600 });
  const run = cluster.psqlFile('tier_s', path);
  assert.equal(run.status, 0, run.err);
  const actual = await catalog(target);
  assert.deepEqual(actual, expected);
  assert.equal(steps.length, baseline.steps.length);
  assert.equal(steps.at(-1), ordered18.base);
  return { pre: ordered18.pre, steps, post: ordered18.base };
}

// Reject other permutations and catalog drift even when the column set matches.
export function checkOrderProof(raw, major, ordered) {
  const key = digest(raw);
  assert.equal(layoutManifest(key) === manifestHash, !ordered);
  assert.equal(key === ordered18.post, ordered);
  if (ordered) assert.equal(major, '18');
  const keys = Object.keys(raw).filter(k => k.startsWith('col:employees.') && k.endsWith('#attnum'));
  assert.ok(keys.length > 2);
  const [a,b] = keys;
  assert.throws(() => layoutManifest(digest({ ...raw, [a]: raw[b], [b]: raw[a] })), /AO_REFUSED_CATALOG/);
  assert.throws(() => layoutManifest(digest({ ...raw, 'rel:employees#owner': 'unexpected' })), /AO_REFUSED_CATALOG/);
  assert.throws(() => layoutManifest(digest({ ...raw, 'col:employees.id': 'unexpected' })), /AO_REFUSED_CATALOG/);
  return layoutManifest(key);
}
