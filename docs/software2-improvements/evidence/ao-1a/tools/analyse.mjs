// AO-1A read-only analysis on a SYNTHETIC throwaway PostgreSQL cluster.
// Builds the production-shaped schema (committed baseline + exact inverse of
// the R1 spec = the observed production catalog), seeds synthetic rows,
// then executes the 14 release migrations statement by statement on a COPY,
// recording every catalog and data effect. Never connects to anything but the
// throwaway cluster; the restored production copy is not involved.
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { startThrowawayCluster } from '../../../../../backend/scripts/release/lib/throwaway-pg.mjs';
import { readCatalog, diffCatalogs } from '../../../../../backend/scripts/release/lib/catalog.mjs';
import { HISTORICAL_MIGRATIONS, RELEASE_MIGRATIONS, migrationChecksum, BACKEND } from '../../../../../backend/scripts/release/release-manifest.mjs';
import { loadSpec } from '../../../../../backend/scripts/release/reconcile-production-schema.mjs';
import { HISTORY_DDL, driftStatements, seed } from './fixture-lib.mjs';
import { splitSql, fullCatalog, tableData, diffMaps, SESSION_SETTINGS } from './lib.mjs';

const require = createRequire(join(BACKEND, 'package.json'));
const { Client } = require('pg');
const OUT = process.argv[2] ?? join(process.cwd(), 'ao-1a-out');
mkdirSync(OUT, { recursive: true });
const qi = (n) => `"${String(n).replace(/"/g, '""')}"`;
const cl = await startThrowawayCluster('ao1a');
const withDb = async (db, fn) => { const c = new Client({ connectionString: cl.url(db) }); await c.connect(); try { for (const s of SESSION_SETTINGS) await c.query(s); return await fn(c); } finally { await c.end(); } };
try {
  const version = cl.psql('postgres', 'SHOW server_version');
  console.log('server', version);
  const { spec, baseline } = loadSpec();
  cl.psql('postgres', 'CREATE DATABASE ao_prod');
  const fixture = {};
  await withDb('ao_prod', async (c) => {
    for (const f of ['original-import-baseline.sql', 'original-import-reference-data.sql']) await c.query(readFileSync(join(BACKEND, 'prisma', 'release', 'baseline', f), 'utf8'));
    await c.query(`SELECT pg_catalog.set_config('search_path', 'public', false)`);
    await c.query(HISTORY_DDL);
    for (const n of HISTORICAL_MIGRATIONS) await c.query(`INSERT INTO "_prisma_migrations" (id, checksum, finished_at, migration_name, logs, started_at, applied_steps_count) VALUES ($1, $2, now(), $3, 'synthetic AO-1A fixture', now(), 1)`, [randomUUID(), migrationChecksum(n), n]);
    await c.query('BEGIN');
    for (const s of await driftStatements(c, spec)) {
      if (typeof s === 'string') { await c.query(s); continue; }
      const ix = (await c.query(`SELECT 1 FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid WHERE i.relname = $1 AND x.indisunique`, [s.name])).rowCount;
      await c.query(ix ? `ALTER TABLE ${qi(s.table)} ADD CONSTRAINT ${qi(s.name)} UNIQUE USING INDEX ${qi(s.name)}` : `ALTER TABLE ${qi(s.table)} ADD CONSTRAINT ${qi(s.name)} ${s.def}`);
    }
    await c.query('COMMIT');
    // Catalog of the production-shaped schema BEFORE any data (the AO-1 compatibility baseline).
    fixture.catalogRaw = await readCatalog(c);
    fixture.full = await fullCatalog(c);
    // Synthetic rows (3 per table, microsecond timestamps), then one sparse row per table
    // (every nullable column NULL) so that NULL-targeted backfills are observable,
    // then orphan rows for the six historical relationships (doc 100 / §9).
    fixture.seed = await seed(c, spec, baseline);
    const tables = (await c.query(`SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND relname <> '_prisma_migrations' ORDER BY 1`)).rows.map((r) => r.relname);
    await c.query('BEGIN');
    fixture.sparse = { ok: [], failed: [] };
    for (const t of tables) {
      const cols = (await c.query(`SELECT a.attname, a.attnotnull, format_type(a.atttypid, a.atttypmod) AS type FROM pg_attribute a WHERE a.attrelid = ('public.' || quote_ident($1))::regclass AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`, [t])).rows;
      if (!cols.some((k) => k.attname === 'id')) continue;
      const sel = cols.map((k) => (k.attname === 'id' ? (k.type === 'uuid' ? 'gen_random_uuid()' : `'ao-sparse-' || ${'$t$' + t + '$t$'}`) : k.attnotnull ? qi(k.attname) : 'NULL'));
      try { await c.query(`SAVEPOINT s`); await c.query(`INSERT INTO ${qi(t)} (${cols.map((k) => qi(k.attname)).join(', ')}) SELECT ${sel.join(', ')} FROM ${qi(t)} ORDER BY 1 LIMIT 1`); await c.query('RELEASE SAVEPOINT s'); fixture.sparse.ok.push(t); }
      catch (e) { await c.query('ROLLBACK TO SAVEPOINT s').catch(() => {}); fixture.sparse.failed.push({ t, e: e.message.slice(0, 120) }); }
    }
    const orphans = [['attendance_records', 'employeeId', 3, 3], ['candidate_workflow_assignments', 'candidateId', 4, 4], ['employee_stage_approvals', 'employeeId', 3, 3], ['employee_workflow_assignments', 'employeeId', 3, 3], ['employment_contracts', 'documentId', 1, 1], ['employment_contracts', 'employeeId', 1, 1]];
    fixture.orphans = [];
    for (const [t, col, refs, parents] of orphans) {
      const ty = Object.fromEntries((await c.query(`SELECT a.attname, format_type(a.atttypid, a.atttypmod) AS type FROM pg_attribute a WHERE a.attrelid = ('public.' || quote_ident($1))::regclass AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`, [t])).rows.map((r) => [r.attname, r.type]));
      const cols = Object.keys(ty);
      const val = (k, v, hex) => (ty[k] === 'uuid' ? `'00000000-0000-4000-8000-${hex.padStart(12, '0')}'::uuid` : `'${v}'`);
      let n = 0; const errors = [];
      for (let i = 0; i < refs; i++) {
        const sel = cols.map((k) => (k === 'id' ? (ty.id === 'uuid' ? 'gen_random_uuid()' : `'ao-orphan-${t}-${col}-${i}'`) : k === col ? val(k, `ao-missing-${col}-${i % parents}`, `a0${col.length}${i % parents}`) : k === 'tenantId' ? 'NULL' : k === 'date' ? `date + ${1000 + i}` : qi(k)));
        try { await c.query('SAVEPOINT o'); await c.query(`INSERT INTO ${qi(t)} (${cols.map(qi).join(', ')}) SELECT ${sel.join(', ')} FROM ${qi(t)} WHERE id::text NOT LIKE 'ao-%' ORDER BY id LIMIT 1`); await c.query('RELEASE SAVEPOINT o'); n++; }
        catch (e) { await c.query('ROLLBACK TO SAVEPOINT o').catch(() => {}); errors.push(e.message.slice(0, 160)); }
      }
      fixture.orphans.push({ table: t, column: col, inserted: n, errors });
    }
    await c.query('COMMIT');
    fixture.tables = tables;
  });
  writeFileSync(join(OUT, 'prod-shaped-catalog.json'), JSON.stringify(fixture.catalogRaw, null, 1));
  writeFileSync(join(OUT, 'prod-shaped-full-catalog.json'), JSON.stringify(fixture.full, null, 1));
  writeFileSync(join(OUT, 'fixture.json'), JSON.stringify({ version, seed: fixture.seed, sparse: fixture.sparse, orphans: fixture.orphans, tables: fixture.tables.length }, null, 1));
  console.log('fixture', JSON.stringify({ tables: fixture.tables.length, seed: { rows: fixture.seed.rows, failures: fixture.seed.failures.length }, sparseOk: fixture.sparse.ok.length, sparseFailed: fixture.sparse.failed.length, orphans: fixture.orphans.map((o) => `${o.table}.${o.column}:${o.inserted}${o.errors.length ? ' ERR ' + o.errors[0] : ''}`) }));

  // Old (production-shaped) vs new (post-release expected catalog).
  const expected = JSON.parse(readFileSync(join(BACKEND, 'prisma', 'release', 'expected-schema.json'), 'utf8'));
  const oldNew = diffCatalogs({ enums: fixture.catalogRaw.enums, tables: fixture.catalogRaw.tables }, expected);
  writeFileSync(join(OUT, 'old-vs-new.json'), JSON.stringify(oldNew, null, 1));
  console.log('old-vs-new differences', oldNew.length);

  // Statement-by-statement execution of the 14 release migrations on a COPY.
  cl.psql('postgres', 'CREATE DATABASE ao_run TEMPLATE ao_prod');
  const results = [];
  await withDb('ao_run', async (c) => {
    const original = {};
    for (const t of fixture.tables) original[t] = Object.keys(fixture.catalogRaw.tables[t].columns);
    const snapData = async (rows = false) => { const d = {}; for (const t of fixture.tables) d[t] = await tableData(c, t, original[t], { rows }); return d; };
    const D0 = await snapData(true);
    writeFileSync(join(OUT, 'data-before.json'), JSON.stringify(Object.fromEntries(Object.entries(D0).map(([t, v]) => [t, { n: v.n, h: v.h }])), null, 1));
    let cat = await fullCatalog(c); let data = Object.fromEntries(Object.entries(D0).map(([t, v]) => [t, { n: v.n, h: v.h }]));
    for (const name of RELEASE_MIGRATIONS) {
      const stmts = splitSql(readFileSync(join(BACKEND, 'prisma', 'migrations', name, 'migration.sql'), 'utf8'));
      let k = 0;
      for (const s of stmts) {
        k++;
        const r = { migration: name, n: k, line: s.line, comment: s.comment.split('\n').filter((l) => /^\[|^[A-Z0-9-]+:|^\(/.test(l) || l.length < 160).slice(-3).join(' / ').slice(0, 300), sql: s.sql };
        try { const res = await c.query(s.sql); r.status = 'ok'; r.rowCount = Array.isArray(res) ? res.map((x) => x.rowCount) : res.rowCount; }
        catch (e) { r.status = 'error'; r.error = `${e.code} ${e.message}`.slice(0, 300); }
        const cat2 = await fullCatalog(c); r.catalog = diffMaps(cat, cat2); cat = cat2;
        const data2 = await snapData(); r.data = [];
        for (const t of fixture.tables) if (data[t].h !== data2[t].h || data[t].n !== data2[t].n) {
          const now = await tableData(c, t, original[t], { rows: true }); const before = new Set(D0[t].rows); const after = new Set(now.rows);
          r.data.push({ table: t, before: data[t].n, after: data2[t].n, rowsNotInOriginal: now.rows.filter((x) => !before.has(x)).length, originalRowsGone: D0[t].rows.filter((x) => !after.has(x)).length });
        }
        data = data2;
        results.push(r);
      }
      console.log(name, stmts.length, 'statements;', results.filter((x) => x.migration === name && x.status === 'error').length, 'errors');
    }
    const D1 = await snapData();
    const changed = fixture.tables.filter((t) => D0[t].h !== D1[t].h);
    writeFileSync(join(OUT, 'data-after-summary.json'), JSON.stringify({ changedTables: changed }, null, 1));
    writeFileSync(join(OUT, 'post-run-catalog.json'), JSON.stringify(await readCatalog(c), null, 1));
  });
  writeFileSync(join(OUT, 'statements.json'), JSON.stringify(results, null, 1));
  console.log('statements', results.length, 'errors', results.filter((r) => r.status === 'error').length);
} finally { cl.stop(); }
