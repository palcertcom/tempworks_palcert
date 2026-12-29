// Shared by the two isolated runners. No external connection or dump input.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  HISTORICAL_MIGRATIONS,
  migrationChecksum,
  BACKEND,
} from '../../scripts/release/release-manifest.mjs';
import { loadSpec } from '../../scripts/release/reconcile-production-schema.mjs';
import {
  HISTORY_DDL,
  driftStatements,
  seed,
} from '../../../docs/software2-improvements/evidence/ao-1a/tools/fixture-lib.mjs';
import { SESSION_SETTINGS } from '../../../docs/software2-improvements/evidence/ao-1a/tools/lib.mjs';
import { qi } from './identity.mjs';
export async function buildSynthetic(c, exceptions) {
  const {
    rows: [id],
  } = await c.query('SELECT current_database() db, host(inet_server_addr()) addr');
  assert.equal(id.addr, '127.0.0.1');
  assert.ok(['tier_s', 'canonical_seed', 'ao_lab_16', 'ao_lab_18'].includes(id.db));
  const { spec, baseline } = loadSpec();
  // Only fixture construction may introduce drift and historical synthetic rows.
  for (const f of ['original-import-baseline.sql', 'original-import-reference-data.sql'])
    await c.query(readFileSync(join(BACKEND, 'prisma', 'release', 'baseline', f), 'utf8'));
  await c.query(`SELECT pg_catalog.set_config('search_path', 'public', false)`);
  await c.query(HISTORY_DDL);
  for (const n of HISTORICAL_MIGRATIONS)
    await c.query(
      `INSERT INTO "_prisma_migrations" (id, checksum, finished_at, migration_name, logs, started_at, applied_steps_count) VALUES (gen_random_uuid()::text, $1, now(), $2, 'synthetic Tier S (pilot)', now(), 1)`,
      [migrationChecksum(n), n],
    );
  await c.query('BEGIN');
  for (const s of await driftStatements(c, spec)) {
    if (typeof s === 'string') {
      await c.query(s);
      continue;
    }
    const ix = (
      await c.query(
        `SELECT 1 FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid WHERE i.relname = $1 AND x.indisunique`,
        [s.name],
      )
    ).rowCount;
    await c.query(
      ix
        ? `ALTER TABLE ${qi(s.table)} ADD CONSTRAINT ${qi(s.name)} UNIQUE USING INDEX ${qi(s.name)}`
        : `ALTER TABLE ${qi(s.table)} ADD CONSTRAINT ${qi(s.name)} ${s.def}`,
    );
  }
  await c.query('COMMIT');

  const seeded = await seed(c, spec, baseline);
  assert.deepEqual(seeded.failures, []);
  assert.equal(seeded.tablesSeeded, 87);
  for (const e of exceptions) {
    const col = qi(e.column),
      table = qi(e.table);
    await c.query(`UPDATE ${table} SET ${col}=$1 WHERE id::text=(SELECT min(id::text) FROM ${table})`, [
      'fixture-missing-' + e.column,
    ]);
  }
  for (const sql of [...SESSION_SETTINGS, 'SET standard_conforming_strings=on', "SET client_encoding='UTF8'"])
    await c.query(sql);
}
