#!/usr/bin/env node
// Phase 7A (P7-MIG-01) — build the ORIGINAL-IMPORT BASELINE.
//
// The baseline is the schema that the original imported code (revision
// 63527e8) produces with ITS OWN recipe, reconstructed in a throwaway local
// PostgreSQL cluster:
//
//   prisma db push (63527e8 schema) → 63527e8 hand-written SQL →
//   the 13 historical folder migrations of 63527e8 (each recorded only when
//   its SQL succeeded, or — saas_phase249 only, MIG-02 — when every declared
//   postcondition holds after a statement-by-statement re-run) →
//   63527e8 start-up DDL (runStartupMigrations + PrismaService heal)
//
// Output (backend/prisma/release/baseline/):
//   original-import-baseline.sql   pg_dump --schema-only, without
//                                  _prisma_migrations, owners and ACLs
//   original-import-reference-data.sql  rows the recipe itself inserts
//                                  (lookup / reference data), data-only
//   original-import-catalog.json   canonical catalog (lib/catalog.mjs)
//   baseline.json                  provenance: source revision, the 13
//                                  historical migrations with sha256 of their
//                                  migration.sql (must equal the files in the
//                                  working tree), dump hashes, catalog hash,
//                                  recipe report, known defects
//
// It is NOT claimed to equal any production catalog. Whether a production
// database matches it is a Phase 7B read-only fact (doc 74).
//
//   node scripts/release/build-baseline.mjs [--check-reproducible] [--verify-only]
//     --check-reproducible   build twice, fail unless the catalog hashes match
//     --verify-only          rebuild and compare with the committed files; write nothing
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { startThrowawayCluster } from './lib/throwaway-pg.mjs';
import { buildRecipeDb } from './lib/recipe-db.mjs';
import { readCatalog, catalogHash, diffCatalogs } from './lib/catalog.mjs';
import { MIGRATION_POSTCONDITIONS } from '../../test/security/fixture/postconditions.mjs';
import { BASELINE_REVISION, HISTORICAL_MIGRATIONS } from './release-manifest.mjs';

const BACKEND = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = join(BACKEND, 'prisma', 'release', 'baseline');
const WORK = join(BACKEND, '.release-work');
const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const args = new Set(process.argv.slice(2));

function normaliseDump(s) {
  // pg_dump writes its own version and a random \restrict key (PG ≥ 17.6);
  // neither is part of the schema.
  return s.split('\n')
    .filter((l) => !/^-- Dumped (from|by) /.test(l) && !/^\\(un)?restrict /.test(l))
    // `--schema=public` also dumps the schema itself; every database already
    // has it, so the baseline creates objects IN public, not public.
    .filter((l) => !/^(CREATE SCHEMA public;|COMMENT ON SCHEMA public IS .*;)$/.test(l))
    .join('\n');
}

async function buildOnce(tag) {
  const c = await startThrowawayCluster(`baseline-${tag}`);
  try {
    const report = buildRecipeDb(c, 'b0', {
      ref: BASELINE_REVISION, work: join(WORK, `baseline-${tag}`),
      folders: HISTORICAL_MIGRATIONS, postconditions: MIGRATION_POSTCONDITIONS,
    });
    const notRecorded = report.folder.filter((f) => !f.recorded);
    if (notRecorded.length) throw new Error(`historical migrations not reproducible: ${notRecorded.map((f) => f.name).join(', ')}`);
    const dumpArgs = ['-d', 'b0', '--no-owner', '--no-acl', '--exclude-table=_prisma_migrations', '--schema=public'];
    const schema = spawnSync(join(c.BIN, 'pg_dump'), ['--schema-only', ...dumpArgs], { env: c.env(), encoding: 'utf8', maxBuffer: 1 << 28 });
    if (schema.status !== 0) throw new Error(`pg_dump: ${schema.stderr}`);
    const client = new pg.Client({ connectionString: c.url('b0') });
    await client.connect();
    let catalog; const seeded = [];
    try {
      catalog = await readCatalog(client);
      const tables = (await client.query(`SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND relname <> '_prisma_migrations' ORDER BY 1`)).rows.map((r) => r.relname);
      for (const t of tables) {
        const n = Number((await client.query(`SELECT count(*)::int AS n FROM "${t}"`)).rows[0].n);
        if (n > 0) seeded.push({ table: t, rows: n });
      }
    } finally { await client.end(); }
    // Reference data, written deterministically: generated identifiers and
    // timestamps are not part of the recipe's content, so they are emitted as
    // gen_random_uuid()::text / now() and rows are ordered by their natural key.
    let data = '';
    if (seeded.length) {
      const c2 = new pg.Client({ connectionString: c.url('b0') });
      await c2.connect();
      try {
        const lines = [];
        for (const { table } of seeded) {
          const cols = (await c2.query(`SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type, pg_get_expr(d.adbin, d.adrelid) AS def
                                          FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
                                         WHERE a.attrelid = ('public.' || quote_ident($1))::regclass AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`, [table])).rows;
          const gen = (col) => (col.name === 'id' && col.type === 'text') ? 'gen_random_uuid()::text' : /^timestamp/.test(col.type) && /^(createdAt|updatedAt)$/.test(col.name) ? 'now()' : null;
          const keyCol = ['name', 'key', 'id'].find((k) => cols.some((x) => x.name === k));
          const exprs = cols.map((col) => gen(col) ? `'${gen(col).replace(/'/g, "''")}'` : `quote_nullable("${col.name}"::text) || '::${col.type.replace(/'/g, "''")}'`);
          const rows = (await c2.query(`SELECT concat_ws(', ', ${exprs.join(', ')}) AS v FROM "${table}" ORDER BY "${keyCol}"::text`)).rows;
          for (const r of rows) lines.push(`INSERT INTO public."${table}" (${cols.map((x) => `"${x.name}"`).join(', ')}) VALUES (${r.v}) ON CONFLICT DO NOTHING;`);
        }
        data = lines.join('\n') + '\n';
      } finally { await c2.end(); }
    }
    return { report, schema: normaliseDump(schema.stdout), data, catalog, seeded };
  } finally { c.stop(); }
}

async function main() {
  mkdirSync(WORK, { recursive: true });
  const a = await buildOnce('a');
  let reproducible = null;
  if (args.has('--check-reproducible')) {
    const b = await buildOnce('b');
    const d = diffCatalogs(a.catalog, b.catalog);
    reproducible = { catalogHashA: catalogHash(a.catalog), catalogHashB: catalogHash(b.catalog), diffs: d.length, schemaDumpEqual: a.schema === b.schema, referenceDataEqual: a.data === b.data };
    if (d.length || !reproducible.schemaDumpEqual || !reproducible.referenceDataEqual) { console.error(JSON.stringify(reproducible, null, 2)); throw new Error('baseline build is NOT reproducible'); }
  }
  const historical = HISTORICAL_MIGRATIONS.map((name) => {
    const file = join(BACKEND, 'prisma', 'migrations', name, 'migration.sql');
    const atRef = spawnSync('git', ['show', `${BASELINE_REVISION}:backend/prisma/migrations/${name}/migration.sql`], { encoding: 'utf8', maxBuffer: 1 << 26 });
    if (atRef.status !== 0) throw new Error(`${name} missing at ${BASELINE_REVISION}`);
    const now = readFileSync(file, 'utf8');
    if (sha256(now) !== sha256(atRef.stdout)) throw new Error(`MIGRATION_REWRITTEN: ${name} differs from ${BASELINE_REVISION}`);
    const r = a.report.folder.find((f) => f.name === name);
    return { name, sha256: sha256(now), howVerified: r.how };
  });
  const meta = {
    kind: 'tempworks-original-import-baseline',
    version: 1,
    sourceRevision: BASELINE_REVISION,
    recipe: 'prisma db push → prisma/run-all-migrations.ts → 13 historical folder migrations → runStartupMigrations + PrismaService heal (all as of sourceRevision)',
    historicalMigrations: historical,
    schemaSqlSha256: sha256(a.schema),
    referenceDataSqlSha256: sha256(a.data),
    referenceDataTables: a.seeded,
    catalogSha256: catalogHash(a.catalog),
    tables: Object.keys(a.catalog.tables).length,
    enums: Object.keys(a.catalog.enums).length,
    recipeReport: {
      handWrittenSql: a.report.steps.find((s) => /hand-written/.test(s.step)),
      startup: a.report.boot,
    },
    knownDefects: [
      'FIX-01: the source revision\'s start-up seed of finance_transaction_types omits "updatedAt" (NOT NULL, no default) and fails on an empty table; the remaining start-up steps after it do not run. The baseline records that outcome; the consolidation migration saas_p7a_1_startup_schema_consolidation completes them.',
      'MIG-02: saas_phase249 conflicts with an index created by `prisma db push`; it is recorded only because every declared postcondition holds (test/security/fixture/postconditions.mjs).',
    ],
    notClaimed: 'Equality with any production catalog. That is a Phase 7B read-only verification (doc 74).',
    reproducibility: reproducible,
  };
  if (args.has('--verify-only')) {
    const committed = JSON.parse(readFileSync(join(OUT, 'baseline.json'), 'utf8'));
    const ok = committed.catalogSha256 === meta.catalogSha256 && committed.schemaSqlSha256 === meta.schemaSqlSha256 && committed.referenceDataSqlSha256 === meta.referenceDataSqlSha256;
    console.log(JSON.stringify({ verify: ok ? 'MATCH' : 'MISMATCH', committed: committed.catalogSha256, rebuilt: meta.catalogSha256 }));
    process.exit(ok ? 0 : 1);
  }
  mkdirSync(OUT, { recursive: true });
  const header = (what) => `-- TempWorks original-import baseline (${what}).\n-- GENERATED by backend/scripts/release/build-baseline.mjs from revision ${BASELINE_REVISION}. Do not edit;\n-- regenerate and compare (baseline.json). Applied only by scripts/release/release-migrate.mjs install.\n`;
  writeFileSync(join(OUT, 'original-import-baseline.sql'), header('schema') + a.schema);
  writeFileSync(join(OUT, 'original-import-reference-data.sql'), header('reference data inserted by the recipe') + a.data);
  writeFileSync(join(OUT, 'original-import-catalog.json'), JSON.stringify(a.catalog, null, 1) + '\n');
  writeFileSync(join(OUT, 'baseline.json'), JSON.stringify(meta, null, 2) + '\n');
  console.log(JSON.stringify({ written: OUT.replace(BACKEND, '<repo>/backend'), catalogSha256: meta.catalogSha256, tables: meta.tables, seeded: a.seeded.length, reproducible }));
  rmSync(WORK, { recursive: true, force: true });
}

main().catch((e) => { console.error(`build-baseline: ${e.message}`); process.exit(1); });
