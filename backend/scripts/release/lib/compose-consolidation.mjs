// Phase 7A (L-1 / P7-MIG-01) — compose the consolidation migration
// saas_p7a_1_startup_schema_consolidation from the VERBATIM start-up
// statements captured by capture-startup-ddl.mjs.
//
// Every captured statement is accounted for, in its original order, under a
// stable id S001…: kept verbatim, replaced by an equivalent guarded form, or
// excluded — never silently dropped:
//
//   KEEP       DDL / idempotent backfill, copied byte-for-byte
//   REPLACE    the applicants.email unique drop (a SELECT + per-row DROP in
//              the code) → one DO block with the same effect; the seed
//              INSERTs → set-based INSERTs with the same values and the same
//              "only when empty / only when the key is missing" guard, plus
//              "updatedAt" (FIX-01: the column is NOT NULL without a default
//              when the table was created by `prisma db push`)
//   LOOKUP     SELECTs whose only purpose was to drive the replaced logic
//   EXCLUDED   S…: the start-up DELETE of "phantom profile-photo" document
//              rows. A destructive data change does not belong in a schema
//              migration and historical data is preserved (Phase 7A rule).
//              It stops running at start-up; nothing replaces it.
//
// Writes migration.sql and objects.json (the objects the migration ensures,
// for the guarded executor's manifest) — run once, reviewed, committed:
//
//   node scripts/release/lib/compose-consolidation.mjs <revision>
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { captureStartupDdl } from './capture-startup-ddl.mjs';

const BACKEND = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
export const CONSOLIDATION = 'saas_p7a_1_startup_schema_consolidation';
const lit = (v) => (v === null || v === undefined ? 'NULL' : typeof v === 'number' ? String(v) : typeof v === 'boolean' ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
const norm = (s) => s.replace(/\s+/g, ' ').trim();

export function compose(ref) {
  const stmts = captureStartupDdl(ref).map((s, i) => ({ ...s, id: `S${String(i + 1).padStart(3, '0')}` }));
  if (stmts.some((s) => s.origin === 'LOGGER_ERROR')) throw new Error('capture logged an error');
  const trace = []; const out = [];
  const emit = (ids, how, sql, note) => { out.push(`-- [${ids.join(', ')}] ${how}${note ? ` — ${note}` : ''}\n${sql.trim().replace(/;?\s*$/, ';')}`); for (const id of ids) trace.push({ id, how, note: note ?? null }); };
  const isEmailUniqueLookup = (s) => /SELECT\s+(con\.conname|i\.relname AS indexname)/.test(s.sql) && /'applicants'/.test(s.sql) && /'email'/.test(s.sql);

  let i = 0;
  while (i < stmts.length) {
    const s = stmts[i];
    const n = norm(s.sql);
    // applicants.email unique constraint / index drop: lookup(s) + per-row DROP
    if (isEmailUniqueLookup(s)) {
      const group = [s];
      while (i + 1 < stmts.length && isEmailUniqueLookup(stmts[i + 1])) group.push(stmts[++i]);
      emit(group.map((g) => g.id), 'REPLACE', `DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT con.conname FROM pg_constraint con
             JOIN pg_class rel ON rel.oid = con.conrelid
             JOIN pg_attribute att ON att.attrelid = rel.oid AND att.attnum = ANY(con.conkey)
            WHERE rel.relname = 'applicants' AND rel.relnamespace = current_schema()::regnamespace
              AND att.attname = 'email' AND con.contype = 'u' LOOP
    EXECUTE format('ALTER TABLE "applicants" DROP CONSTRAINT %I', r.conname);
  END LOOP;
  FOR r IN SELECT i.relname AS indexname FROM pg_index ix
             JOIN pg_class t ON t.oid = ix.indrelid
             JOIN pg_class i ON i.oid = ix.indexrelid
             JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = ANY(ix.indkey)
            WHERE t.relname = 'applicants' AND t.relnamespace = current_schema()::regnamespace
              AND a.attname = 'email' AND ix.indisunique LOOP
    EXECUTE format('DROP INDEX IF EXISTS %I', r.indexname);
  END LOOP;
END $$`, 'applicants.email must not be unique (same effect as the start-up lookup + per-row DROP)');
      i++; continue;
    }
    // "seed once when empty" (finance_transaction_types, work_history_event_types)
    const cnt = n.match(/^SELECT COUNT\(\*\)::int AS c FROM "(\w+)"$/);
    if (cnt) {
      const table = cnt[1]; const group = [s]; const rows = [];
      let cols = null;
      while (i + 1 < stmts.length && norm(stmts[i + 1].sql).startsWith(`INSERT INTO "${table}"`)) {
        const ins = stmts[++i]; group.push(ins);
        cols = cols ?? norm(ins.sql).match(/INSERT INTO "\w+" \(id, ([^)]+)\)/)[1].split(',').map((x) => x.trim());
        rows.push(ins.params);
      }
      if (!rows.length) throw new Error(`count lookup on ${table} without seed`);
      const values = rows.map((r) => `    (${r.map(lit).join(', ')})`).join(',\n');
      const conflict = norm(group[1].sql).match(/ON CONFLICT \((\w+)\) DO NOTHING/)[1];
      emit(group.map((g) => g.id), 'REPLACE', `INSERT INTO "${table}" (id, ${cols.join(', ')}, "updatedAt")
SELECT gen_random_uuid()::text, ${cols.map((c) => `v.${c.replace(/"/g, '')}`).join(', ')}, now()
  FROM (VALUES
${values}
  ) AS v(${cols.map((c) => c.replace(/"/g, '')).join(', ')})
 WHERE NOT EXISTS (SELECT 1 FROM "${table}")
ON CONFLICT (${conflict}) DO NOTHING`, `seed the existing defaults once, only when the table is empty; "updatedAt" given explicitly (FIX-01)`);
      i++; continue;
    }
    // system_settings seed: lookup + insert when missing
    if (/^SELECT id FROM "system_settings" WHERE key = \$1$/.test(n)) {
      const ins = stmts[i + 1];
      if (!ins || !norm(ins.sql).startsWith('INSERT INTO "system_settings"')) throw new Error('system_settings lookup without insert');
      const [key, value, description] = ins.params;
      emit([s.id, ins.id], 'REPLACE', `INSERT INTO "system_settings" (id, key, value, category, description, "isPublic", "updatedAt")
SELECT gen_random_uuid()::text, ${lit(key)}, ${lit(value)}, 'vehicle', ${lit(description)}, false, now()
 WHERE NOT EXISTS (SELECT 1 FROM "system_settings" WHERE key = ${lit(key)})`, 'insert the existing default only when the key is missing');
      i += 2; continue;
    }
    if (/^DELETE FROM "documents" d USING "applicants" a/.test(n)) {
      trace.push({ id: s.id, how: 'EXCLUDED', note: 'start-up DELETE of "phantom profile-photo" document rows: destructive data change, not a schema step; historical data is preserved' });
      out.push(`-- [${s.id}] EXCLUDED — the former start-up DELETE of "phantom profile-photo" document rows is NOT\n--   carried over: historical data is preserved (Phase 7A). See doc 69.`);
      i++; continue;
    }
    if (/^SELECT /.test(n)) throw new Error(`unclassified lookup ${s.id}: ${n.slice(0, 80)}`);
    if (s.params) throw new Error(`parameterised statement ${s.id} not classified`);
    emit([s.id], 'KEEP', s.sql, s.origin);
    i++;
  }

  // Objects the migration ensures (for the guarded executor's manifest).
  const objects = { columns: [], indexes: [], constraints: [], enums: [] };
  const sqlAll = out.join('\n');
  for (const m of sqlAll.matchAll(/CREATE TABLE IF NOT EXISTS "(\w+)" \(([\s\S]*?)\n\s*\);?\s*$/gm)) {
    for (const line of m[2].split('\n')) {
      const c = line.match(/^\s*"(\w+)"\s+\S/);
      if (c) objects.columns.push([m[1], c[1]]);
    }
  }
  for (const m of sqlAll.matchAll(/ALTER TABLE "(\w+)"([\s\S]*?);/g)) {
    for (const c of m[2].matchAll(/ADD COLUMN IF NOT EXISTS "(\w+)"/g)) objects.columns.push([m[1], c[1]]);
    for (const c of m[2].matchAll(/ADD CONSTRAINT "(\w+)"/g)) objects.constraints.push([m[1], c[1]]);
  }
  for (const m of sqlAll.matchAll(/ALTER TABLE "(\w+)"\s+ADD CONSTRAINT "(\w+)"/g)) objects.constraints.push([m[1], m[2]]);
  for (const m of sqlAll.matchAll(/CREATE (?:UNIQUE )?INDEX IF NOT EXISTS "(\w+)"/g)) objects.indexes.push(m[1]);
  for (const m of sqlAll.matchAll(/CREATE TYPE "(\w+)"/g)) objects.enums.push(m[1]);
  for (const m of sqlAll.matchAll(/ALTER TYPE "(\w+)" ADD VALUE/g)) objects.enums.push(m[1]);
  for (const m of sqlAll.matchAll(/typname = '(\w+)' AND e\.enumlabel/g)) objects.enums.push(m[1]);
  const uniq = (arr) => [...new Map(arr.map((x) => [JSON.stringify(x), x])).values()];
  objects.columns = uniq(objects.columns); objects.constraints = uniq(objects.constraints); objects.indexes = uniq(objects.indexes); objects.enums = uniq(objects.enums);

  const header = `-- =============================================================================
-- ${CONSOLIDATION} — Phase 7A (L-1 / P7-MIG-01)
-- =============================================================================
-- Moves EVERY schema statement the application used to execute at start-up
-- (src/main.ts runStartupMigrations, PrismaService dropPolymorphicFkConstraints
-- and healAdditiveDrift — ${stmts.length} statements, captured verbatim from revision
-- ${ref} by scripts/release/lib/capture-startup-ddl.mjs) into one controlled
-- migration. From this release the application performs no DDL at start-up;
-- it only checks, read-only, that the schema is ready (src/schema/).
--
-- Order: runs FIRST among the release migrations — the later ones
-- (saas_sec35 … saas_twp6_5) were written for databases on which these
-- start-up statements had already run.
--
-- Idempotent: every statement is IF NOT EXISTS / guarded, so on a database
-- that already booted an earlier release it changes nothing; on a database
-- that never did (a fresh install from the baseline) it creates the objects.
--
-- Each block carries the ids of the captured statements it accounts for:
--   KEEP      copied byte-for-byte
--   REPLACE   same effect, set-based / guarded form (seeds keep the existing
--             values exactly; "updatedAt" is given explicitly — FIX-01)
--   EXCLUDED  not carried over (the destructive "phantom profile-photo"
--             DELETE; historical data is preserved)
-- Traceability table: docs/software2-improvements/69-*.md.
--
-- No down migration: removing these objects would drop columns that hold
-- data. Recovery is forward-only (doc 69) or a restore.
-- =============================================================================
BEGIN;
`;
  return { sql: `${header}\n${out.join('\n\n')}\n\nCOMMIT;\n`, objects, trace, captured: stmts.length };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const ref = process.argv[2] || 'HEAD';
  const r = compose(ref);
  const dir = join(BACKEND, 'prisma', 'migrations', CONSOLIDATION);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'migration.sql'), r.sql);
  const meta = join(BACKEND, 'scripts', 'saas', 'migrate', 'objects');
  mkdirSync(meta, { recursive: true });
  writeFileSync(join(meta, `${CONSOLIDATION}.json`), JSON.stringify({ objects: r.objects, trace: r.trace, capturedStatements: r.captured, sourceRevision: ref }, null, 1) + '\n');
  console.log(JSON.stringify({ captured: r.captured, kept: r.trace.filter((t) => t.how === 'KEEP').length, replaced: r.trace.filter((t) => t.how === 'REPLACE').length, excluded: r.trace.filter((t) => t.how === 'EXCLUDED').length, columns: r.objects.columns.length, indexes: r.objects.indexes.length, constraints: r.objects.constraints.length, enums: r.objects.enums.length }));
}
