// Local pilot, §4 path 1 (compatibility): does the release candidate start
// on the production-shaped synthetic database (doc 102 Tier S), and does its
// start change the schema or the data?
//
// Tier S is rebuilt from committed project definitions only: the original
// import baseline and reference data, the 13 historical _prisma_migrations
// rows, and the exact inverse of the committed R1 spec (production-r1.json,
// driftStatements), seeded with synthetic rows. No dump, no restored copy, no
// existing database. R1 is NOT run and the 14 release migrations are NOT
// applied. No schema-synchronisation command is used.
//
// Steps: build Tier S on a throwaway cluster (loopback, random port, deleted
// afterwards) -> fingerprint (catalog + per-table row hash) -> start the
// built API (dist) against it with a generated, test-only configuration ->
// record how it ends -> fingerprint again -> compare.
//   node test/pilot/tier-s-boot.mjs <out-dir>
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { startThrowawayCluster } from '../../scripts/release/lib/throwaway-pg.mjs';
import { HISTORICAL_MIGRATIONS, migrationChecksum, BACKEND } from '../../scripts/release/release-manifest.mjs';
import { loadSpec } from '../../scripts/release/reconcile-production-schema.mjs';
import { HISTORY_DDL, driftStatements, seed } from '../../../docs/software2-improvements/evidence/ao-1a/tools/fixture-lib.mjs';
import { fullCatalog, tableData, diffMaps, SESSION_SETTINGS, md5 } from '../../../docs/software2-improvements/evidence/ao-1a/tools/lib.mjs';
import { GUARD } from '../security/lib/server.mjs';

const require = createRequire(join(BACKEND, 'package.json'));
const { Client } = require('pg');
const OUT = resolve(process.argv[2] || join(process.cwd(), 'tier-s-boot-out'));
mkdirSync(OUT, { recursive: true });
const qi = (n) => `"${String(n).replace(/"/g, '""')}"`;
const report = { startedAt: new Date().toISOString(), migrationsApplied: 0, r1Run: false };
const cl = await startThrowawayCluster('pilot-tiers');
const withDb = async (fn) => { const c = new Client({ connectionString: cl.url('tier_s') }); await c.connect(); try { for (const s of SESSION_SETTINGS) await c.query(s); return await fn(c); } finally { await c.end(); } };
async function fingerprint(c) {
  const full = await fullCatalog(c);
  const tables = (await c.query(`SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' ORDER BY 1`)).rows.map((r) => r.relname);
  const data = {};
  for (const t of tables) {
    const cols = (await c.query(`SELECT attname FROM pg_attribute WHERE attrelid = ('public.' || quote_ident($1))::regclass AND attnum > 0 AND NOT attisdropped ORDER BY attnum`, [t])).rows.map((r) => r.attname);
    const d = await tableData(c, t, cols); data[t] = `${d.n}:${d.h}`;
  }
  const catalog = Object.fromEntries(Object.entries(full).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
  return { tables: tables.length, catalog, data, catalogHash: md5(JSON.stringify(catalog)), dataHash: md5(JSON.stringify(data)) };
}
const home = mkdtempSync(join(tmpdir(), 'tiers-home-'));
try {
  report.server = cl.psql('postgres', 'SHOW server_version').out?.trim?.() ?? String(cl.psql('postgres', 'SHOW server_version'));
  const { spec, baseline } = loadSpec();
  cl.psql('postgres', 'CREATE DATABASE tier_s');
  const before = await withDb(async (c) => {
    for (const f of ['original-import-baseline.sql', 'original-import-reference-data.sql']) await c.query(require('node:fs').readFileSync(join(BACKEND, 'prisma', 'release', 'baseline', f), 'utf8'));
    await c.query(`SELECT pg_catalog.set_config('search_path', 'public', false)`);
    await c.query(HISTORY_DDL);
    for (const n of HISTORICAL_MIGRATIONS) await c.query(`INSERT INTO "_prisma_migrations" (id, checksum, finished_at, migration_name, logs, started_at, applied_steps_count) VALUES (gen_random_uuid()::text, $1, now(), $2, 'synthetic Tier S (pilot)', now(), 1)`, [migrationChecksum(n), n]);
    await c.query('BEGIN');
    for (const s of await driftStatements(c, spec)) {
      if (typeof s === 'string') { await c.query(s); continue; }
      const ix = (await c.query(`SELECT 1 FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid WHERE i.relname = $1 AND x.indisunique`, [s.name])).rowCount;
      await c.query(ix ? `ALTER TABLE ${qi(s.table)} ADD CONSTRAINT ${qi(s.name)} UNIQUE USING INDEX ${qi(s.name)}` : `ALTER TABLE ${qi(s.table)} ADD CONSTRAINT ${qi(s.name)} ${s.def}`);
    }
    await c.query('COMMIT');
    report.seed = await seed(c, spec, baseline).then((x) => (x && typeof x === 'object' ? { keys: Object.keys(x).length } : x)).catch((e) => ({ error: e.message }));
    report.historyRows = Number((await c.query('SELECT count(*) FROM "_prisma_migrations"')).rows[0].count);
    return fingerprint(c);
  });
  report.before = { tables: before.tables, catalogHash: before.catalogHash, dataHash: before.dataHash };

  // Start the built API on Tier S. Test-only generated secrets; no pilot flag.
  const s = () => randomBytes(32).toString('hex');
  const env = {
    PATH: process.env.PATH, HOME: home, TZ: 'UTC', NODE_ENV: 'production', PORT: '39181',
    DATABASE_URL: cl.url('tier_s'), JWT_SECRET: s(), JWT_REFRESH_SECRET: s(), JWT_REFRESH_DIGEST_SECRET: s(), FINANCE_PREVIEW_SECRET: s(),
    UPLOAD_STORAGE_DRIVER: 'local', FRONTEND_URL: 'http://127.0.0.1:5173', NODE_OPTIONS: `--require ${GUARD}`,
    SECFIX_EGRESS_LOG: join(home, 'egress.log'), SECFIX_EGRESS_ROLE: 'server',
  };
  const cwd = mkdtempSync(join(tmpdir(), 'tiers-cwd-'));
  const child = spawn(process.execPath, [join(BACKEND, 'dist', 'src', 'main.js')], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
  const ended = await new Promise((done) => {
    const t = setTimeout(() => done({ timeout: true }), 90_000);
    child.on('exit', (code, sig) => { clearTimeout(t); done({ code, sig }); });
  });
  let listening = false;
  if (ended.timeout) { try { listening = (await fetch('http://127.0.0.1:39181/api/v1/auth/me')).status > 0; } catch { /* */ } child.kill('SIGKILL'); }
  rmSync(cwd, { recursive: true, force: true });
  const redact = (x) => cl.redact(x).replace(/[0-9a-f]{64}/g, '<secret>');
  report.boot = { ...ended, listening, outputTail: redact(out).split('\n').filter(Boolean).slice(-25) };
  report.boot.refusedOnSchema = /schema|migration|not start|readiness/i.test(out) && ended.code !== 0 && !ended.timeout;

  const after = await withDb(fingerprint);
  report.after = { tables: after.tables, catalogHash: after.catalogHash, dataHash: after.dataHash };
  report.catalogChanges = diffMaps(before.catalog, after.catalog).length;
  report.dataChanges = diffMaps(before.data, after.data).length;
  report.unchanged = report.catalogChanges === 0 && report.dataChanges === 0;
} catch (e) {
  report.error = cl.redact(e.stack);
} finally {
  cl.stop();
  rmSync(home, { recursive: true, force: true });
  report.clusterRemoved = true;
}
writeFileSync(join(OUT, 'tier-s-boot.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ server: report.server, tables: report.before?.tables, historyRows: report.historyRows, boot: { code: report.boot?.code, refusedOnSchema: report.boot?.refusedOnSchema, listening: report.boot?.listening }, unchanged: report.unchanged, error: report.error?.split('\n')[0] }));
console.log((report.boot?.outputTail ?? []).slice(-8).join('\n'));
process.exitCode = report.error ? 2 : 0;
