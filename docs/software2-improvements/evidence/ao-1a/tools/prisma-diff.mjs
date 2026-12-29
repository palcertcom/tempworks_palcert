import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { startThrowawayCluster } from '../../../../../backend/scripts/release/lib/throwaway-pg.mjs';
import { HISTORICAL_MIGRATIONS, migrationChecksum, BACKEND } from '../../../../../backend/scripts/release/release-manifest.mjs';
import { loadSpec } from '../../../../../backend/scripts/release/reconcile-production-schema.mjs';
import { HISTORY_DDL, driftStatements } from './fixture-lib.mjs';
const require = createRequire(join(BACKEND, 'package.json'));
const { Client } = require('pg');
const qi = (n) => `"${String(n).replace(/"/g, '""')}"`;
const OUT = process.argv[2] ?? join(process.cwd(), 'ao-1a-out');
const cl = await startThrowawayCluster('ao1a-prisma');
try {
  const { spec } = loadSpec();
  cl.psql('postgres', 'CREATE DATABASE ao_prod');
  const c = new Client({ connectionString: cl.url('ao_prod') }); await c.connect();
  for (const f of ['original-import-baseline.sql', 'original-import-reference-data.sql']) await c.query(readFileSync(join(BACKEND, 'prisma', 'release', 'baseline', f), 'utf8'));
  await c.query(`SELECT pg_catalog.set_config('search_path', 'public', false)`);
  await c.query(HISTORY_DDL);
  for (const n of HISTORICAL_MIGRATIONS) await c.query(`INSERT INTO "_prisma_migrations" (id, checksum, finished_at, migration_name, logs, started_at, applied_steps_count) VALUES ($1, $2, now(), $3, 'synthetic', now(), 1)`, [randomUUID(), migrationChecksum(n), n]);
  await c.query('BEGIN');
  for (const s of await driftStatements(c, spec)) {
    if (typeof s === 'string') { await c.query(s); continue; }
    const ix = (await c.query(`SELECT 1 FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid WHERE i.relname = $1 AND x.indisunique`, [s.name])).rowCount;
    await c.query(ix ? `ALTER TABLE ${qi(s.table)} ADD CONSTRAINT ${qi(s.name)} UNIQUE USING INDEX ${qi(s.name)}` : `ALTER TABLE ${qi(s.table)} ADD CONSTRAINT ${qi(s.name)} ${s.def}`);
  }
  await c.query('COMMIT'); await c.end();
  const cfg = join(cl.root, 'prisma.config.mjs');
  writeFileSync(cfg, `export default { schema: ${JSON.stringify(join(BACKEND, 'prisma', 'schema.prisma'))}, datasource: { url: process.env.AO_URL } };\n`);
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, AO_URL: cl.url('ao_prod'), PRISMA_HIDE_UPDATE_MESSAGE: '1', CHECKPOINT_DISABLE: '1' };
  for (const [name, args] of [['prisma-diff-prod-to-schema.sql', ['--from-config-datasource', '--to-schema', join(BACKEND, 'prisma', 'schema.prisma'), '--script']], ['prisma-diff-prod-to-schema.txt', ['--from-config-datasource', '--to-schema', join(BACKEND, 'prisma', 'schema.prisma')]]]) {
    const r = spawnSync(join(BACKEND, 'node_modules', '.bin', 'prisma'), ['migrate', 'diff', '--config', cfg, ...args], { env, encoding: 'utf8', cwd: cl.root });
    writeFileSync(join(OUT, name), cl.redact(r.stdout));
    console.log(name, r.status, cl.redact(r.stderr).slice(0, 600));
  }
} finally { cl.stop(); }
