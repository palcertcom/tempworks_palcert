import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { parseColumn, parseForeignKey, qi, ql, unquote } from '../../../../../backend/scripts/release/lib/reconciliation.mjs';
export const HISTORY_DDL = `CREATE TABLE "_prisma_migrations" ("id" VARCHAR(36) PRIMARY KEY NOT NULL, "checksum" VARCHAR(64) NOT NULL, "finished_at" TIMESTAMPTZ, "migration_name" VARCHAR(255) NOT NULL, "logs" TEXT, "rolled_back_at" TIMESTAMPTZ, "started_at" TIMESTAMPTZ NOT NULL DEFAULT now(), "applied_steps_count" INTEGER NOT NULL DEFAULT 0)`;
export async function driftStatements(c, spec) {
  const out = [];
  const enumCols = async (e) => (await c.query(`SELECT c.relname AS t, a.attname AS col, pg_get_expr(d.adbin, d.adrelid) AS def FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
      LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum WHERE a.atttypid = (SELECT oid FROM pg_type WHERE typname = $1 AND typnamespace = 'public'::regnamespace)
      AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped ORDER BY 1, 2`, [e])).rows;
  const ops = spec.operations;
  for (const o of ops.filter((x) => x.kind === 'ADD_INDEX')) out.push(`DROP INDEX ${qi(o.object)}`);
  for (const o of ops.filter((x) => x.kind === 'ADD_FOREIGN_KEY' || x.kind === 'REPLACE_FOREIGN_KEY')) out.push(`ALTER TABLE ${qi(o.table)} DROP CONSTRAINT ${qi(o.object)}`);
  for (const o of ops.filter((x) => x.kind === 'ALTER_COLUMN')) {
    const a = parseColumn(o.after); const b = parseColumn(o.before); const at = `ALTER TABLE ${qi(o.table)} ALTER COLUMN ${qi(o.object)}`;
    if (a.type !== b.type) {
      const using = / with time zone$/.test(b.type) ? `${qi(o.object)} AT TIME ZONE 'UTC'` : /^timestamp/.test(b.type) ? qi(o.object) : b.type === 'uuid' ? `${qi(o.object)}::uuid` : `${qi(o.object)}::text`;
      if (a.def !== null) out.push(`${at} DROP DEFAULT`);
      out.push(`${at} TYPE ${b.type} USING ${using}`);
      if (b.def !== null) out.push(`${at} SET DEFAULT ${b.def}`);
    } else if (a.def !== b.def) out.push(b.def === null ? `${at} DROP DEFAULT` : `${at} SET DEFAULT ${b.def}`);
    if (a.notNull !== b.notNull) out.push(`${at} ${b.notNull ? 'SET' : 'DROP'} NOT NULL`);
  }
  for (const o of ops.filter((x) => x.kind === 'ENUM_REORDER' || x.kind === 'ENUM_ADD_VALUES')) {
    const old = `${o.object}__drift_previous`;
    out.push(`ALTER TYPE ${qi(o.object)} RENAME TO ${qi(old)}`, `CREATE TYPE ${qi(o.object)} AS ENUM (${o.before.map(ql).join(', ')})`);
    for (const k of await enumCols(o.object)) {
      if (k.def) out.push(`ALTER TABLE ${qi(k.t)} ALTER COLUMN ${qi(k.col)} DROP DEFAULT`);
      out.push(`ALTER TABLE ${qi(k.t)} ALTER COLUMN ${qi(k.col)} TYPE ${qi(o.object)} USING ${qi(k.col)}::text::${qi(o.object)}`);
      if (k.def) out.push(`ALTER TABLE ${qi(k.t)} ALTER COLUMN ${qi(k.col)} SET DEFAULT ${k.def}`);
    }
    out.push(`DROP TYPE ${qi(old)}`);
  }
  for (const o of ops.filter((x) => x.kind === 'RENAME_CONSTRAINT')) out.push(`ALTER TABLE ${qi(o.table)} RENAME CONSTRAINT ${qi(o.object)} TO ${qi(o.from)}`);
  for (const o of ops.filter((x) => x.kind === 'RENAME_INDEX')) out.push(`ALTER INDEX ${qi(o.object)} RENAME TO ${qi(o.from)}`);
  for (const o of ops.filter((x) => x.kind === 'REPLACE_FOREIGN_KEY')) out.push(`ALTER TABLE ${qi(o.table)} ADD CONSTRAINT ${qi(o.from)} ${o.before}`);
  for (const r of spec.retained) {
    const p = r.path.split('.');
    if (p[0] === 'enums') out.push(`CREATE TYPE ${qi(p[1])} AS ENUM (${r.observed.map(ql).join(', ')})`);
    else if (p[2] === 'indexes') out.push(r.observed);
    else if (p[2] === 'constraints' && r.observed.startsWith('f:')) out.push(`ALTER TABLE ${qi(p[1])} ADD CONSTRAINT ${qi(p[3])} ${r.observed.slice(2)}`);
    else if (p[2] === 'constraints' && r.observed.startsWith('u:')) out.push({ uniqueFromIndex: true, table: p[1], name: p[3], def: r.observed.slice(2) });
    else throw new Error(`cannot reproduce retained ${r.path}`);
  }
  return out;
}
const K = 3;
export async function seed(c, spec, baseline) {
  await c.query(`SET TimeZone = 'UTC'`);
  const tables = (await c.query(`SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND relname <> '_prisma_migrations' ORDER BY 1`)).rows.map((r) => r.relname);
  const cols = {}; const fks = {};
  for (const t of tables) {
    cols[t] = (await c.query(`SELECT a.attname AS n, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS nn, pg_get_expr(d.adbin, d.adrelid) AS def, t.typtype, t.typname
                                FROM pg_attribute a JOIN pg_type t ON t.oid = a.atttypid LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
                               WHERE a.attrelid = ('public.' || quote_ident($1))::regclass AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`, [t])).rows;
    fks[t] = {};
  }
  // Foreign keys: the live ones plus every one the baseline defines (the
  // seed must satisfy the constraints the reconciliation adds).
  const addFk = (t, def) => { const f = parseForeignKey(def); if (f.columns.length === 1) fks[t][unquote(f.columns[0])] = { ref: unquote(f.refTable), col: unquote(f.refColumns[0]) }; };
  for (const r of (await c.query(`SELECT c.relname AS t, 'f:' || pg_get_constraintdef(x.oid) AS d FROM pg_constraint x JOIN pg_class c ON c.oid = x.conrelid WHERE x.contype = 'f' AND c.relnamespace = 'public'::regnamespace`)).rows) addFk(r.t, r.d);
  for (const [t, v] of Object.entries(baseline.tables)) for (const d of Object.values(v.constraints)) if (d.startsWith('f:') && fks[t]) addFk(t, d);
  const enumLabels = {};
  for (const r of (await c.query(`SELECT t.typname, array_agg(e.enumlabel::text ORDER BY e.enumsortorder) AS l FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid WHERE t.typnamespace = 'public'::regnamespace GROUP BY 1`)).rows) enumLabels[r.typname] = r.l;
  const textToEnum = {}; for (const o of spec.operations.filter((x) => x.kind === 'ALTER_COLUMN' && /^text→/.test(x.conversion ?? ''))) textToEnum[`${o.table}.${o.object}`] = baseline.enums[o.conversion.slice(5)];
  // Order by required (NOT NULL) foreign keys.
  const order = []; const seen = new Set(); const visiting = new Set();
  const visit = (t) => { if (seen.has(t)) return; if (visiting.has(t)) throw new Error(`required FK cycle at ${t}`); visiting.add(t);
    for (const k of cols[t]) { const f = fks[t][k.n]; if (f && k.nn && f.ref !== t && cols[f.ref]) visit(f.ref); }
    visiting.delete(t); seen.add(t); order.push(t); };
  tables.forEach(visit);
  const keys = {}; // table → [{col: value}] for referenced columns
  const ts = (i, tz) => (i === 1 ? '2026-01-31 23:59:59.9996' : `2026-0${1 + i}-15 10:00:0${i}.${String(123456 + i * 111).padStart(6, '0')}`) + (tz ? '+00' : '');
  const valueFor = (t, k, i) => {
    const key = `${t}.${k.n}`;
    if (textToEnum[key]) return textToEnum[key][i % textToEnum[key].length];
    if (k.typtype === 'e') return enumLabels[k.typname][(i * 3) % enumLabels[k.typname].length];
    if (k.type === 'uuid') return randomUUID();
    if (/^timestamp/.test(k.type)) return ts(i, / with time zone$/.test(k.type));
    if (k.type === 'date') return `2026-01-${15 + i}`;
    if (k.type === 'boolean') return i % 2 === 0;
    if (/^(integer|bigint|smallint)$/.test(k.type)) return k.n === 'year' ? 2026 : k.n === 'month' ? i + 1 : i + 1;
    if (/^numeric|^double|^real/.test(k.type)) return `${1234 + i}.${i}5`;
    if (/^json/.test(k.type)) return JSON.stringify({ synthetic: i });
    if (/\[\]$/.test(k.type)) return '{}';
    if (k.type === 'bytea') return Buffer.from([i]);
    if (k.type === 'inet') return '127.0.0.1';
    if (k.type === 'interval') return '1 day';
    if (/^(text|character varying)/.test(k.type)) return k.n === 'id' ? `syn-${t}-${i}` : `syn-${k.n}-${t}-${i}`.slice(0, /\((\d+)\)/.exec(k.type)?.[1] ? Number(/\((\d+)\)/.exec(k.type)[1]) : 200);
    throw new Error(`no synthetic value for ${key} ${k.type}`);
  };
  const failures = [];
  for (const t of order) {
    keys[t] = [];
    for (let i = 0; i < K; i++) {
      const names = []; const params = [];
      for (const k of cols[t]) {
        const f = fks[t][k.n];
        let v;
        if (f) { if (!k.nn || f.ref === t || !keys[f.ref]?.length) continue; v = keys[f.ref][i % keys[f.ref].length][f.col]; }
        else if (k.def !== null && !/^timestamp/.test(k.type) && k.type !== 'uuid' && !textToEnum[`${t}.${k.n}`] && k.typtype !== 'e') continue;
        else v = valueFor(t, k, i);
        names.push(qi(k.n)); params.push(v);
      }
      if (!names.length && (await c.query(`SELECT 1 FROM ${qi(t)} LIMIT 1`)).rowCount) { keys[t].push((await c.query(`SELECT * FROM ${qi(t)} LIMIT 1`)).rows[0]); break; } // singleton already present
      try {
        const r = await c.query(names.length ? `INSERT INTO ${qi(t)} (${names.join(', ')}) VALUES (${params.map((_, j) => `$${j + 1}`).join(', ')}) RETURNING *` : `INSERT INTO ${qi(t)} DEFAULT VALUES RETURNING *`, params);
        keys[t].push(r.rows[0]);
      } catch (e) { failures.push({ table: t, row: i, error: String(e.message).slice(0, 200) }); }
    }
  }
  // Optional references (nullable FKs, self references), then ±infinity.
  for (const t of order) for (const k of cols[t]) {
    const f = fks[t][k.n];
    if (!f || k.nn || !keys[f.ref]?.length) continue;
    for (const [i, row] of keys[t].entries()) {
      const pk = Object.keys(row).includes('id') ? 'id' : null; if (!pk) continue;
      const target = keys[f.ref][(i + 1) % keys[f.ref].length][f.col];
      await c.query(`UPDATE ${qi(t)} SET ${qi(k.n)} = $1 WHERE id = $2`, [target, row.id]).catch((e) => failures.push({ table: t, column: k.n, error: String(e.message).slice(0, 200) }));
    }
  }
  const inf = await c.query(`UPDATE candidate_workflow_assignments SET "completedAt" = 'infinity' WHERE id = (SELECT min(id) FROM candidate_workflow_assignments)`).catch(() => ({ rowCount: 0 }));
  const counts = Object.fromEntries(order.map((t) => [t, keys[t].length]));
  return { failures, rows: Object.values(counts).reduce((a, b) => a + b, 0), tablesSeeded: Object.values(counts).filter((n) => n > 0).length, tables: order.length, infinity: inf.rowCount };
}

