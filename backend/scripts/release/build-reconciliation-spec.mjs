#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// build-reconciliation-spec.mjs — doc 99. Derives the REVIEWED production
// schema reconciliation spec from
//   (a) a LOCAL database restored from the production schema-only dump
//       (observed catalog; no data needed, none read), and
//   (b) the committed original-import baseline catalog
//       (prisma/release/baseline/original-import-catalog.json).
//
//   node scripts/release/build-reconciliation-spec.mjs --observed-db=<loopback url> \
//        --dump-sha256=<sha256 of the schema-only dump> --out=<spec.json>
//
// Rule (doc 99 §3): every object the baseline defines must exist with the
// baseline definition; production-only objects are RETAINED unchanged. An
// object that exists under another name with the same definition is RENAMED,
// never recreated. Only the kinds below are supported; anything else stops
// the generator (no guessing):
//   ENUM_ADD_VALUES · ENUM_REORDER · ALTER_COLUMN (timestamp precision / time
//   zone, uuid→text, text→enum, default, nullability) · RENAME_CONSTRAINT ·
//   RENAME_INDEX · REPLACE_FOREIGN_KEY (action / name) · ADD_FOREIGN_KEY ·
//   ADD_INDEX.
// The generated spec is committed and reviewed; the reconciliation tool
// executes ONLY its statements, after its checks.
// ─────────────────────────────────────────────────────────────────────────────
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCatalog } from './lib/catalog.mjs';
import { schemaDiff, parseColumn, parseForeignKey, indexColumns, unquote, qi, ql, sha256, TIMESTAMP_TYPES, withTimeZone } from './lib/reconciliation.mjs';
import { BACKEND } from './release-manifest.mjs';
import { checkEnvironmentStatic } from '../saas/migrate/guarded-executor.mjs';
import { readinessModule } from './lib/readiness-check.mjs';

const require = createRequire(join(BACKEND, 'package.json'));
const { Client } = require('pg');
const BASELINE_FILE = 'prisma/release/baseline/original-import-catalog.json';
export const EXCEPTIONS_FILE = 'prisma/release/fk-validation-exceptions.json';
export const ARCHIVE_SCHEMA = 'tempworks_reconciliation';

/**
 * Doc 100 (F-1): the approved historical foreign-key exceptions. For each one,
 * the ADD_FOREIGN_KEY operation carries the alternative NOT VALID statement and
 * its orphan check is reported (bounded by the approved maxima) instead of
 * blocking; an `orphan-set` check reports the counts and the set digest of the
 * exact violating rows, which enter planSha256. Every other check is unchanged.
 */
function applyExceptions(ops, checks, exceptions, expected, baseline) {
  if (!exceptions) return;
  const R = readinessModule();
  const p = R.fkExceptionsFileProblem(exceptions, expected);
  if (p) throw new Error(`fk-validation-exceptions.json: ${p}`);
  for (const e of exceptions.exceptions) {
    const k = checks.find((x) => x.id === e.check);
    const o = k && ops.find((x) => x.id === k.operation);
    if (!k || k.kind !== 'orphans' || !o || o.kind !== 'ADD_FOREIGN_KEY' || o.table !== e.table || o.object !== e.constraint) throw new Error(`exception ${e.constraint}: check ${e.check} is not the orphan check of its ADD_FOREIGN_KEY operation`);
    const def = `f:${o.after}`;
    if (def !== expected.tables[e.table].constraints[e.constraint] || def !== baseline.tables[e.table].constraints[e.constraint]) throw new Error(`exception ${e.constraint}: definition differs between spec, baseline and expected catalog`);
    if (o.statements.length !== 1 || o.statements[0] !== `ALTER TABLE ${qi(e.table)} ADD CONSTRAINT ${qi(e.constraint)} ${o.after}`) throw new Error(`exception ${e.constraint}: unexpected statement`);
    k.expect = 'exception'; k.exception = e.constraint; k.maxRows = e.maxRows;
    o.exception = { constraint: e.constraint, approval: exceptions.approval.reference, maxRows: e.maxRows, maxMissingKeys: e.maxMissingKeys, definitionSha256: R.sha256hex(def),
      notValidStatements: [`${o.statements[0]} NOT VALID`],
      note: 'Applied instead of `statements` only when the approved plan reports violating rows for this constraint; the constraint then stays NOT VALID with an exception record (doc 100).' };
    checks.push({ id: `${o.id}/orphan-set/${e.table}(${e.column})`, operation: o.id, kind: 'orphan-set', table: e.table, columns: [e.column], exception: e.constraint, maxRows: e.maxRows, maxMissingKeys: e.maxMissingKeys,
      description: `${e.table}(${e.column}) → ${e.refTable}: approved historical exception ${exceptions.approval.reference} — rows, distinct missing references, rows without tenant and the digest of the exact violating rows (no identifier)`,
      sql: R.fkViolationSummarySql(e), expect: 'exception-set' });
  }
}

export function buildSpec({ observed, baseline, dumpSha256, baselineSha256, serverVersion = null, id = 'production-r1', exceptions = null, exceptionsSha256 = null, expected = null }) {
  const diffs = schemaDiff(observed, baseline);
  const byPath = new Map(diffs.map((d) => [d.path, d]));
  const consumed = new Map(); // path → op id
  const ops = []; const checks = []; const archiveInserts = []; const renamedExtras = new Map(); // old path → new path
  const lock = new Set();
  const take = (path, opId) => { if (!byPath.has(path)) throw new Error(`internal: ${path} not a difference`); if (consumed.has(path)) throw new Error(`internal: ${path} consumed twice`); consumed.set(path, opId); };
  let n = 0;
  const op = (kind, table, object, extra) => { const o = { id: `R1-${String(++n).padStart(3, '0')}`, kind, table, object, ...extra }; ops.push(o); if (table) lock.add(table); return o; };
  // Every check names its subject (table + column(s) or index) and has a unique id
  // `<operation>/<kind>/<subject>` (doc 99 §6.1): an operation can carry several checks of
  // one kind (an enum used by two columns; several unique keys; several foreign keys).
  const check = (o, kind, subject, description, sql, expect) => {
    const name = subject.index ?? (subject.columns ? `${subject.table}(${subject.columns.join(',')})` : `${subject.table}.${subject.column}`);
    checks.push({ id: `${o.id}/${kind}/${name}`, operation: o.id, kind, ...subject, description, sql, expect });
  };
  const parts = (p) => p.split('.');
  const tableOf = (t) => baseline.tables[t];

  // ── enums ────────────────────────────────────────────────────────────────
  const enumColumns = (e) => {
    const out = [];
    for (const [t, v] of Object.entries(observed.tables)) for (const [c, s] of Object.entries(v.columns)) {
      const pc = parseColumn(s);
      if (pc.type === qi(e) || pc.type === e) out.push({ table: t, column: c, def: pc.def });
      else if (pc.type === `${qi(e)}[]` || pc.type === `${e}[]`) throw new Error(`enum array column not supported: ${t}.${c}`);
    }
    return out;
  };
  for (const d of diffs.filter((x) => x.path.startsWith('enums.'))) {
    const e = parts(d.path)[1];
    if (d.a && !d.b) continue; // production-only enum: retained
    if (!d.a || !d.b) throw new Error(`unsupported enum difference ${d.path}`);
    const a = d.a; const b = d.b;
    const sameSet = a.length === b.length && [...a].sort().join('\u0000') === [...b].sort().join('\u0000');
    let i = 0; for (const l of b) if (a[i] === l) i++;
    const subsequence = i === a.length;
    if (subsequence) {
      const o = op('ENUM_ADD_VALUES', null, e, { before: a, after: b, phase: 4 });
      take(d.path, o.id);
      o.statements = [];
      for (let k = 0; k < b.length; k++) if (!a.includes(b[k])) o.statements.push(k === 0 ? `ALTER TYPE ${qi(e)} ADD VALUE ${ql(b[k])} BEFORE ${ql(b[1])}` : `ALTER TYPE ${qi(e)} ADD VALUE ${ql(b[k])} AFTER ${ql(b[k - 1])}`);
      o.added = b.filter((l) => !a.includes(l));
    } else if (sameSet) {
      const cols = enumColumns(e);
      const o = op('ENUM_REORDER', null, e, { before: a, after: b, phase: 4, columns: cols.map((c) => `${c.table}.${c.column}`) });
      take(d.path, o.id);
      const old = `${e}__r1_previous`;
      o.statements = [`ALTER TYPE ${qi(e)} RENAME TO ${qi(old)}`, `CREATE TYPE ${qi(e)} AS ENUM (${b.map(ql).join(', ')})`];
      for (const c of cols) {
        lock.add(c.table);
        if (c.def !== null) o.statements.push(`ALTER TABLE ${qi(c.table)} ALTER COLUMN ${qi(c.column)} DROP DEFAULT`);
        o.statements.push(`ALTER TABLE ${qi(c.table)} ALTER COLUMN ${qi(c.column)} TYPE ${qi(e)} USING ${qi(c.column)}::text::${qi(e)}`);
        if (c.def !== null) o.statements.push(`ALTER TABLE ${qi(c.table)} ALTER COLUMN ${qi(c.column)} SET DEFAULT ${c.def}`);
        check(o, 'enum-values', { table: c.table, column: c.column }, `${c.table}.${c.column}: values outside the target labels`, `SELECT count(*)::bigint AS n FROM ${qi(c.table)} WHERE ${qi(c.column)} IS NOT NULL AND ${qi(c.column)}::text NOT IN (${b.map(ql).join(', ')})`, 'zero');
        // Report only. NULL is not a label: counted separately (a JSON key cannot be NULL;
        // doc 99 §6.1). Empty table → labels {}, nulls 0, total 0.
        check(o, 'rows', { table: c.table, column: c.column }, `${c.table}.${c.column}: rows per label, NULLs counted separately (sort order of these labels changes)`,
          `SELECT jsonb_build_object('labels', coalesce(jsonb_object_agg(v, k) FILTER (WHERE v IS NOT NULL), '{}'::jsonb), 'nulls', coalesce(sum(k) FILTER (WHERE v IS NULL), 0)::bigint, 'total', coalesce(sum(k), 0)::bigint) AS n FROM (SELECT ${qi(c.column)}::text AS v, count(*)::bigint AS k FROM ${qi(c.table)} GROUP BY 1) s`, 'report');
      }
      o.statements.push(`DROP TYPE ${qi(old)}`);
    } else throw new Error(`unsupported enum difference ${d.path}: ${JSON.stringify(a)} → ${JSON.stringify(b)}`);
  }

  // ── columns ──────────────────────────────────────────────────────────────
  for (const d of diffs.filter((x) => /^tables\.[^.]+\.columns\./.test(x.path))) {
    const [, t, , c] = parts(d.path);
    if (!d.a || !d.b) throw new Error(`unsupported column difference (added/removed) ${d.path}`);
    const a = parseColumn(d.a); const b = parseColumn(d.b);
    if (a.identity || b.identity) throw new Error(`identity column not supported: ${d.path}`);
    const o = op('ALTER_COLUMN', t, c, { before: d.a, after: d.b, phase: 5, statements: [] });
    take(d.path, o.id);
    const at = `ALTER TABLE ${qi(t)} ALTER COLUMN ${qi(c)}`;
    if (a.type !== b.type) {
      let using; let sub = null;
      if (TIMESTAMP_TYPES.has(a.type) && b.type === 'timestamp(3) without time zone') {
        o.conversion = withTimeZone(a.type) ? 'timestamptz→timestamp(3) (UTC wall clock, milliseconds)' : 'timestamp→timestamp(3) (milliseconds)';
        const src = withTimeZone(a.type) ? `(${qi(c)} AT TIME ZONE 'UTC')` : qi(c);
        using = `date_trunc('milliseconds', ${src})::timestamp(3) without time zone`;
        sub = `${qi(c)} IS NOT NULL AND isfinite(${qi(c)}) AND ${qi(c)} <> date_trunc('milliseconds', ${qi(c)})`;
        o.precisionLoss = !/\(3\)/.test(a.type);
      } else if (a.type === 'uuid' && b.type === 'text') { using = `${qi(c)}::text`; o.conversion = 'uuid→text (canonical lower-case hyphenated form)'; }
      else if (a.type === 'text' && /^"[^"]+"$/.test(b.type)) {
        const e = unquote(b.type); const labels = baseline.enums[e];
        if (!labels) throw new Error(`target enum ${e} unknown`);
        using = `${qi(c)}::${b.type}`; o.conversion = `text→${e}`;
        check(o, 'enum-values', { table: t, column: c }, `${t}.${c}: values that are not ${e} labels`, `SELECT count(*)::bigint AS n FROM ${qi(t)} WHERE ${qi(c)} IS NOT NULL AND ${qi(c)} NOT IN (${labels.map(ql).join(', ')})`, 'zero');
      } else throw new Error(`unsupported type change ${d.path}: ${a.type} → ${b.type}`);
      if (a.def !== null) o.statements.push(`${at} DROP DEFAULT`);
      o.statements.push(`${at} TYPE ${b.type} USING ${using}`);
      if (b.def !== null) o.statements.push(`${at} SET DEFAULT ${b.def}`);
      if (sub) {
        check(o, 'sub-millisecond', { table: t, column: c }, `${t}.${c}: values with sub-millisecond digits (truncated to the millisecond; originals archived)`, `SELECT count(*)::bigint AS n FROM ${qi(t)} WHERE ${sub}`, 'report');
        if (withTimeZone(a.type)) check(o, 'non-finite', { table: t, column: c }, `${t}.${c}: ±infinity values (kept as ±infinity)`, `SELECT count(*)::bigint AS n FROM ${qi(t)} WHERE ${qi(c)} IS NOT NULL AND NOT isfinite(${qi(c)})`, 'report');
        // Unique keys containing the column must stay unique after truncation.
        for (const [iname, idef] of Object.entries(tableOf(t).indexes)) {
          if (!/^CREATE UNIQUE INDEX/.test(idef)) continue;
          const cols = indexColumns(idef);
          if (!cols || !cols.map(unquote).includes(c)) continue;
          const expr = cols.map((k) => (unquote(k) === c ? `date_trunc('milliseconds', ${withTimeZone(a.type) ? `(${qi(c)} AT TIME ZONE 'UTC')` : qi(c)})` : k));
          check(o, 'unique-after-truncation', { table: t, columns: cols.map(unquote), index: iname }, `${iname}: key groups that would collide after truncation`, `SELECT count(*)::bigint AS n FROM (SELECT 1 FROM ${qi(t)} WHERE ${cols.map((k) => `${k} IS NOT NULL`).join(' AND ')} GROUP BY ${expr.join(', ')} HAVING count(*) > 1) g`, 'zero');
        }
        const pk = Object.entries(observed.tables[t].constraints).find(([, v]) => v.startsWith('p:'));
        const key = pk ? /PRIMARY KEY \((.+)\)/.exec(pk[1])[1].split(', ') : null;
        const rowKey = key ? `jsonb_build_object(${key.map((k) => `${ql(unquote(k))}, ${k}`).join(', ')})` : `to_jsonb(${qi(t)}.*)`;
        archiveInserts.push({ operation: o.id, sql: `INSERT INTO ${qi(ARCHIVE_SCHEMA)}.r1_precision_archive (operation, table_name, column_name, row_key, ${withTimeZone(a.type) ? 'original_timestamptz' : 'original_timestamp'}) SELECT ${ql(o.id)}, ${ql(t)}, ${ql(c)}, ${rowKey}, ${qi(c)} FROM ${qi(t)} WHERE ${sub}` });
      }
    } else if (a.def !== b.def) o.statements.push(b.def === null ? `${at} DROP DEFAULT` : `${at} SET DEFAULT ${b.def}`);
    if (a.type !== b.type && a.def === b.def && a.def !== null) { /* default re-set above */ }
    if (a.notNull !== b.notNull) {
      o.statements.push(`${at} ${b.notNull ? 'SET' : 'DROP'} NOT NULL`);
      if (b.notNull) check(o, 'nulls', { table: t, column: c }, `${t}.${c}: NULL values (SET NOT NULL refuses; no backfill is performed)`, `SELECT count(*)::bigint AS n FROM ${qi(t)} WHERE ${qi(c)} IS NULL`, 'zero');
    }
    if (a.def !== b.def) o.defaultChange = { before: a.def, after: b.def };
    if (a.notNull !== b.notNull) o.nullabilityChange = { before: a.notNull ? 'NOT NULL' : 'NULL', after: b.notNull ? 'NOT NULL' : 'NULL' };
    if (!o.statements.length) throw new Error(`no statement for ${d.path}`);
  }

  // ── constraints ──────────────────────────────────────────────────────────
  const noAction = (s) => s.replace(/ ON UPDATE (CASCADE|RESTRICT|SET NULL|SET DEFAULT|NO ACTION)/, '').replace(/ ON DELETE (CASCADE|RESTRICT|SET NULL|SET DEFAULT|NO ACTION)/, '');
  const conDiffs = diffs.filter((x) => /^tables\.[^.]+\.constraints\./.test(x.path));
  const extraCon = (t) => conDiffs.filter((x) => parts(x.path)[1] === t && x.a && !x.b && !consumed.has(x.path));
  const orphanCheck = (o, t, def) => {
    const fk = parseForeignKey(def);
    check(o, 'orphans', { table: t, columns: fk.columns.map(unquote) }, `${t}(${fk.columns.join(', ')}) → ${fk.refTable}: rows referencing a missing row (no cleanup is performed)`,
      `SELECT count(*)::bigint AS n FROM ${qi(t)} c WHERE ${fk.columns.map((k) => `c.${k} IS NOT NULL`).join(' AND ')} AND NOT EXISTS (SELECT 1 FROM ${fk.refTable} r WHERE ${fk.columns.map((k, i) => `r.${fk.refColumns[i]} = c.${k}`).join(' AND ')})`, 'zero');
  };
  for (const d of conDiffs.filter((x) => !x.a && x.b)) {
    const [, t, , name] = parts(d.path);
    const exact = extraCon(t).filter((x) => x.a === d.b);
    const sameCols = d.b.startsWith('f:') ? extraCon(t).filter((x) => x.a.startsWith('f:') && noAction(x.a) === noAction(d.b)) : [];
    if (exact.length === 1) {
      const old = parts(exact[0].path)[3];
      const o = op('RENAME_CONSTRAINT', t, name, { from: old, before: d.b, after: d.b, phase: 3, statements: [`ALTER TABLE ${qi(t)} RENAME CONSTRAINT ${qi(old)} TO ${qi(name)}`] });
      take(d.path, o.id); take(exact[0].path, o.id);
      if (/^[pux]:/.test(d.b)) { // the backing index is renamed with it
        const oi = `tables.${t}.indexes.${old}`; const ni = `tables.${t}.indexes.${name}`;
        if (byPath.has(oi)) take(oi, o.id);
        if (byPath.has(ni)) take(ni, o.id);
      }
    } else if (sameCols.length === 1) {
      const old = parts(sameCols[0].path)[3];
      const o = op('REPLACE_FOREIGN_KEY', t, name, { from: old, before: sameCols[0].a.slice(2), after: d.b.slice(2), phase: 6, dropPhase: 2,
        dropStatements: [`ALTER TABLE ${qi(t)} DROP CONSTRAINT ${qi(old)}`], statements: [`ALTER TABLE ${qi(t)} ADD CONSTRAINT ${qi(name)} ${d.b.slice(2)}`] });
      take(d.path, o.id); take(sameCols[0].path, o.id);
      lock.add(parseForeignKey(d.b).refTable.replace(/"/g, ''));
      orphanCheck(o, t, d.b);
    } else if (d.b.startsWith('f:')) {
      const o = op('ADD_FOREIGN_KEY', t, name, { before: null, after: d.b.slice(2), phase: 6, statements: [`ALTER TABLE ${qi(t)} ADD CONSTRAINT ${qi(name)} ${d.b.slice(2)}`] });
      take(d.path, o.id);
      lock.add(parseForeignKey(d.b).refTable.replace(/"/g, ''));
      orphanCheck(o, t, d.b);
    } else throw new Error(`unsupported missing constraint ${d.path}: ${d.b}`);
  }
  for (const d of conDiffs.filter((x) => x.a && x.b)) {
    const [, t, , name] = parts(d.path);
    if (!d.a.startsWith('f:') || !d.b.startsWith('f:') || noAction(d.a) !== noAction(d.b)) throw new Error(`unsupported constraint change ${d.path}: ${d.a} → ${d.b}`);
    const o = op('REPLACE_FOREIGN_KEY', t, name, { from: name, before: d.a.slice(2), after: d.b.slice(2), phase: 6, dropPhase: 2,
      dropStatements: [`ALTER TABLE ${qi(t)} DROP CONSTRAINT ${qi(name)}`], statements: [`ALTER TABLE ${qi(t)} ADD CONSTRAINT ${qi(name)} ${d.b.slice(2)}`] });
    take(d.path, o.id);
    lock.add(parseForeignKey(d.b).refTable.replace(/"/g, ''));
    orphanCheck(o, t, d.b);
  }

  // ── indexes ──────────────────────────────────────────────────────────────
  const idxDiffs = diffs.filter((x) => /^tables\.[^.]+\.indexes\./.test(x.path));
  const stripName = (def, nm) => def.replace(`INDEX ${nm} `, 'INDEX X ').replace(`INDEX ${qi(nm)} `, 'INDEX X ');
  for (const d of idxDiffs.filter((x) => !x.a && x.b && !consumed.has(x.path))) {
    const [, t, , name] = parts(d.path);
    const same = idxDiffs.filter((x) => parts(x.path)[1] === t && x.a && !x.b && !consumed.has(x.path) && stripName(x.a, parts(x.path)[3]) === stripName(d.b, name));
    if (same.length === 1) {
      const old = parts(same[0].path)[3];
      const o = op('RENAME_INDEX', t, name, { from: old, before: same[0].a, after: d.b, phase: 3, statements: [`ALTER INDEX ${qi(old)} RENAME TO ${qi(name)}`] });
      take(d.path, o.id); take(same[0].path, o.id);
      // A constraint backed by the index is renamed with it (PostgreSQL); a
      // production-only constraint stays production-only, under the new name.
      const oc = `tables.${t}.constraints.${old}`;
      if (byPath.has(oc) && !consumed.has(oc)) { renamedExtras.set(oc, `tables.${t}.constraints.${name}`); o.alsoRenames = { constraint: old, to: name }; }
    } else {
      const o = op('ADD_INDEX', t, name, { before: null, after: d.b, phase: 6, statements: [d.b] });
      take(d.path, o.id);
      if (/^CREATE UNIQUE INDEX/.test(d.b)) {
        const cols = indexColumns(d.b);
        if (!cols) throw new Error(`unique index with expressions not supported: ${d.path}`);
        check(o, 'duplicates', { table: t, columns: cols.map(unquote), index: name }, `${name}: duplicate key groups`, `SELECT count(*)::bigint AS n FROM (SELECT 1 FROM ${qi(t)} WHERE ${cols.map((k) => `${k} IS NOT NULL`).join(' AND ')} GROUP BY ${cols.join(', ')} HAVING count(*) > 1) g`, 'zero');
      }
    }
  }
  for (const d of idxDiffs.filter((x) => x.a && x.b)) throw new Error(`unsupported index change ${d.path}`);

  // ── retained production-only objects ─────────────────────────────────────
  const retained = [];
  for (const d of diffs) {
    if (consumed.has(d.path)) continue;
    if (!(d.a && d.b === null)) throw new Error(`unhandled difference ${d.path}`);
    retained.push({ path: d.path, observed: d.a, afterPath: renamedExtras.get(d.path) ?? d.path });
  }
  for (const o of ops) if (!o.statements?.length) throw new Error(`op without statements ${o.id}`);
  applyExceptions(ops, checks, exceptions, expected, baseline);
  const dupIds = checks.map((k) => k.id).filter((id, i, a) => a.indexOf(id) !== i);
  if (dupIds.length) throw new Error(`duplicate check ids: ${[...new Set(dupIds)].join(', ')}`);

  const differencesBefore = diffs.map((d) => ({ path: d.path, observed: d.a, baseline: d.b, disposition: consumed.get(d.path) ?? 'RETAINED' }));
  const differencesAfter = retained.map((r) => ({ path: r.afterPath, live: r.observed, baseline: null })).sort((x, y) => (x.path < y.path ? -1 : 1));
  const archive = {
    schema: ARCHIVE_SCHEMA,
    ddl: [
      `CREATE SCHEMA ${qi(ARCHIVE_SCHEMA)}`,
      `CREATE TABLE ${qi(ARCHIVE_SCHEMA)}.r1_runs (spec_sha256 text NOT NULL, plan_sha256 text PRIMARY KEY, release_sha text, applied_at timestamptz NOT NULL DEFAULT now(), evidence jsonb NOT NULL)`,
      `CREATE TABLE ${qi(ARCHIVE_SCHEMA)}.r1_precision_archive (operation text NOT NULL, table_name text NOT NULL, column_name text NOT NULL, row_key jsonb NOT NULL, original_timestamptz timestamptz, original_timestamp timestamp, CHECK ((original_timestamptz IS NULL) <> (original_timestamp IS NULL)))`,
      ...(exceptions ? [`CREATE TABLE ${qi(ARCHIVE_SCHEMA)}.r1_fk_exceptions (constraint_name text NOT NULL, table_name text NOT NULL, plan_sha256 text NOT NULL REFERENCES ${qi(ARCHIVE_SCHEMA)}.r1_runs (plan_sha256) DEFERRABLE INITIALLY DEFERRED, record jsonb NOT NULL, record_sha256 text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), resolved_at timestamptz, resolution jsonb, PRIMARY KEY (constraint_name, record_sha256))`] : []),
    ],
    inserts: archiveInserts,
  };
  const counts = {}; for (const o of ops) counts[o.kind] = (counts[o.kind] ?? 0) + 1;
  return {
    kind: 'tempworks-production-schema-reconciliation', version: 1, id,
    purpose: 'Bring a production database that predates the release baseline onto the original-import baseline definitions (doc 99), so that the 14 release migrations run unchanged through release-migrate. Local restored copy only.',
    source: { observedSchemaDumpSha256: dumpSha256, observedServerVersion: serverVersion, baselineCatalog: BASELINE_FILE, baselineCatalogSha256: baselineSha256, generator: 'backend/scripts/release/build-reconciliation-spec.mjs',
      ...(exceptions ? { fkValidationExceptions: EXCEPTIONS_FILE, fkValidationExceptionsSha256: exceptionsSha256 } : {}) },
    rule: 'Every object the baseline defines must exist with the baseline definition; production-only objects are retained unchanged; an object present under another name with the same definition is renamed, never recreated.',
    summary: { differences: diffs.length, reconciled: diffs.length - retained.length, retained: retained.length, operations: ops.length, byKind: counts, checks: checks.length },
    lockTables: [...lock].sort(),
    differencesBefore, differencesAfter, retained, archive, checks, operations: ops,
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
  const url = arg('observed-db'); const out = arg('out'); const dump = arg('dump-sha256');
  if (!url || !out || !/^[0-9a-f]{64}$/.test(dump ?? '')) { console.error('usage: build-reconciliation-spec.mjs --observed-db=<loopback url> --dump-sha256=<sha256> --out=<file> --local-only'); process.exit(2); }
  checkEnvironmentStatic({ url, localOnly: process.argv.includes('--local-only'), allowDb: arg('allow-db'), env: process.env });
  const c = new Client({ connectionString: url }); await c.connect();
  let observed; let serverVersion;
  try {
    await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    observed = await readCatalog(c);
    serverVersion = (await c.query(`SELECT current_setting('server_version') AS v`)).rows[0].v;
    await c.query('ROLLBACK');
  } finally { await c.end(); }
  const raw = readFileSync(join(BACKEND, BASELINE_FILE), 'utf8');
  const exRaw = readFileSync(join(BACKEND, EXCEPTIONS_FILE), 'utf8');
  const expected = JSON.parse(readFileSync(join(BACKEND, 'prisma', 'release', 'expected-schema.json'), 'utf8'));
  const spec = buildSpec({ observed, baseline: JSON.parse(raw), dumpSha256: dump, baselineSha256: sha256(raw), serverVersion, exceptions: JSON.parse(exRaw), exceptionsSha256: sha256(exRaw), expected });
  writeFileSync(out, JSON.stringify(spec, null, 1) + '\n');
  console.log(JSON.stringify(spec.summary, null, 1));
}
