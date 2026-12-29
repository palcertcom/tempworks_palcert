// AO-1A analysis helpers (scratchpad; synthetic throwaway clusters only).
import { createHash } from 'node:crypto';

export const md5 = (s) => createHash('md5').update(String(s)).digest('hex');

/** Split a migration file into statements, keeping the comment block above each. */
export function splitSql(sql) {
  const out = []; let cur = ''; let comment = ''; let i = 0; const n = sql.length;
  let lineNo = 1; let startLine = null;
  const push = () => { const s = cur.trim(); if (s) out.push({ sql: s, comment: comment.trim(), line: startLine }); cur = ''; comment = ''; startLine = null; };
  while (i < n) {
    const ch = sql[i]; const two = sql.slice(i, i + 2);
    if (two === '--') { const e = sql.indexOf('\n', i); const end = e === -1 ? n : e; const txt = sql.slice(i, end); if (cur.trim()) cur += txt; else comment += txt.replace(/^--\s?/, '') + '\n'; i = end; continue; }
    if (two === '/*') { const e = sql.indexOf('*/', i + 2); const end = e === -1 ? n : e + 2; if (cur.trim()) cur += sql.slice(i, end); i = end; continue; }
    if (ch === '\n') { lineNo++; cur += ch; i++; continue; }
    if (!/\s/.test(ch) && startLine === null) startLine = lineNo;
    if (ch === "'") { let j = i + 1; while (j < n) { if (sql[j] === "'" && sql[j + 1] === "'") { j += 2; continue; } if (sql[j] === "'") break; j++; } const t = sql.slice(i, j + 1); lineNo += (t.match(/\n/g) ?? []).length; cur += t; i = j + 1; continue; }
    if (ch === '"') { const j = sql.indexOf('"', i + 1); cur += sql.slice(i, j + 1); i = j + 1; continue; }
    if (ch === '$') { const m = /^\$[A-Za-z_]*\$/.exec(sql.slice(i)); if (m) { const tag = m[0]; const j = sql.indexOf(tag, i + tag.length); const t = sql.slice(i, j + tag.length); lineNo += (t.match(/\n/g) ?? []).length; cur += t; i = j + tag.length; continue; } }
    if (ch === ';') { push(); i++; continue; }
    cur += ch; i++;
  }
  push();
  return out.filter((s) => !/^(BEGIN|COMMIT|START TRANSACTION)$/i.test(s.sql));
}

/** Complete catalog of the public schema as a flat map path → definition (exact text). */
export async function fullCatalog(c) {
  const q = async (sql, p = []) => (await c.query(sql, p)).rows;
  const m = {};
  const ns = `'public'::regnamespace`;
  for (const r of await q(`SELECT extname, extversion, n.nspname FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace`)) m[`ext:${r.extname}`] = `${r.extversion}@${r.nspname}`;
  for (const r of await q(`SELECT nspname, pg_get_userbyid(nspowner) AS o, nspacl::text AS a FROM pg_namespace WHERE nspname = 'public'`)) m[`schema:public`] = `owner=${r.o} acl=${r.a}`;
  for (const r of await q(`SELECT t.typname, t.typtype, pg_get_userbyid(t.typowner) AS o, t.typacl::text AS a,
        (SELECT string_agg(e.enumlabel, '|' ORDER BY e.enumsortorder) FROM pg_enum e WHERE e.enumtypid = t.oid) AS labels,
        (SELECT string_agg(e.enumsortorder::text, '|' ORDER BY e.enumsortorder) FROM pg_enum e WHERE e.enumtypid = t.oid) AS sortorders,
        format_type(t.typbasetype, t.typtypmod) AS base
      FROM pg_type t WHERE t.typnamespace = ${ns} AND t.typtype IN ('e','d') `)) {
    m[`type:${r.typname}`] = `${r.typtype === 'e' ? `enum(${r.labels})` : `domain(${r.base})`}`;
    m[`type:${r.typname}#owner`] = `${r.o} acl=${r.a}`;
  }
  for (const r of await q(`SELECT c.relname, c.relkind, pg_get_userbyid(c.relowner) AS o, c.relacl::text AS a, c.relpersistence, c.relrowsecurity, c.relforcerowsecurity, c.reloptions::text AS opts, c.relreplident
      FROM pg_class c WHERE c.relnamespace = ${ns} AND c.relkind IN ('r','p','v','m','S','f')`)) {
    m[`rel:${r.relname}`] = `kind=${r.relkind} persistence=${r.relpersistence} rls=${r.relrowsecurity}/${r.relforcerowsecurity} options=${r.opts} replident=${r.relreplident}`;
    m[`rel:${r.relname}#owner`] = `${r.o} acl=${r.a}`;
  }
  for (const r of await q(`SELECT c.relname, a.attname, a.attnum, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull, pg_get_expr(d.adbin, d.adrelid) AS def, a.attidentity, a.attgenerated,
        co.collname, a.attacl::text AS acl, a.attstattarget::text AS st, a.attstorage
      FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum LEFT JOIN pg_collation co ON co.oid = a.attcollation
     WHERE c.relnamespace = ${ns} AND c.relkind IN ('r','p','v','m','f') AND a.attnum > 0 AND NOT a.attisdropped`)) {
    m[`col:${r.relname}.${r.attname}`] = `${r.type}${r.attnotnull ? ' NOT NULL' : ''}${r.def !== null ? ` DEFAULT ${r.def}` : ''}${r.attidentity ? ` IDENTITY(${r.attidentity})` : ''}${r.attgenerated ? ` GENERATED(${r.attgenerated})` : ''} collate=${r.collname ?? '-'} storage=${r.attstorage}`;
    m[`col:${r.relname}.${r.attname}#attnum`] = String(r.attnum);
    if (r.acl) m[`col:${r.relname}.${r.attname}#acl`] = r.acl;
  }
  for (const r of await q(`SELECT c.relname, x.conname, x.contype, pg_get_constraintdef(x.oid) AS def, x.convalidated, x.condeferrable, x.condeferred, x.connoinherit, i.relname AS idx
      FROM pg_constraint x JOIN pg_class c ON c.oid = x.conrelid LEFT JOIN pg_class i ON i.oid = x.conindid WHERE c.relnamespace = ${ns} AND x.contype <> 'n'`)) {
    m[`con:${r.relname}.${r.conname}`] = `${r.contype}:${r.def}${r.convalidated ? '' : ' [NOT VALIDATED]'} deferrable=${r.condeferrable}/${r.condeferred} noinherit=${r.connoinherit}${r.contype === 'f' || !r.idx ? '' : ` index=${r.idx}`}`;
  }
  for (const r of await q(`SELECT i.relname AS name, c.relname AS tbl, pg_get_indexdef(x.indexrelid) AS def, x.indisvalid, x.indisready, x.indisunique, x.indisprimary, x.indnullsnotdistinct
      FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid JOIN pg_class c ON c.oid = x.indrelid WHERE c.relnamespace = ${ns}`)) {
    m[`idx:${r.name}`] = `${r.def} valid=${r.indisvalid}/${r.indisready}`;
  }
  for (const r of await q(`SELECT s.sequencename, s.data_type::text AS t, s.start_value, s.min_value, s.max_value, s.increment_by, s.cycle, s.cache_size,
        (SELECT d.refobjid::regclass::text || '.' || a.attname FROM pg_depend d JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
          WHERE d.objid = (quote_ident(s.schemaname) || '.' || quote_ident(s.sequencename))::regclass AND d.classid = 'pg_class'::regclass AND d.refclassid = 'pg_class'::regclass AND d.deptype IN ('a','i') LIMIT 1) AS owned
      FROM pg_sequences s WHERE s.schemaname = 'public'`)) {
    m[`seq:${r.sequencename}`] = `${r.t} start=${r.start_value} min=${r.min_value} max=${r.max_value} inc=${r.increment_by} cycle=${r.cycle} cache=${r.cache_size} owned=${r.owned}`;
  }
  for (const r of await q(`SELECT c.relname, t.tgname, pg_get_triggerdef(t.oid) AS def, t.tgenabled FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE c.relnamespace = ${ns} AND NOT t.tgisinternal`)) m[`trg:${r.relname}.${r.tgname}`] = `${r.def} enabled=${r.tgenabled}`;
  for (const r of await q(`SELECT viewname, definition FROM pg_views WHERE schemaname = 'public'`)) m[`view:${r.viewname}`] = r.definition;
  for (const r of await q(`SELECT p.oid, p.proname, pg_get_function_identity_arguments(p.oid) AS args, p.prokind, pg_get_userbyid(p.proowner) AS o, p.proacl::text AS a FROM pg_proc p WHERE p.pronamespace = ${ns}`)) {
    const def = r.prokind === 'a' ? 'aggregate' : (await q(`SELECT pg_get_functiondef($1) AS d`, [r.oid]))[0].d;
    m[`fn:${r.proname}(${r.args})`] = def; m[`fn:${r.proname}(${r.args})#owner`] = `${r.o} acl=${r.a}`;
  }
  for (const r of await q(`SELECT c.relname, p.polname, p.polcmd, p.polpermissive, pg_get_expr(p.polqual, p.polrelid) AS qual, pg_get_expr(p.polwithcheck, p.polrelid) AS wc, p.polroles::regrole[]::text AS roles FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid WHERE c.relnamespace = ${ns}`)) m[`policy:${r.relname}.${r.polname}`] = `${r.polcmd} ${r.polpermissive} roles=${r.roles} using=${r.qual} check=${r.wc}`;
  for (const r of await q(`SELECT schemaname, tablename, rulename, definition FROM pg_rules WHERE schemaname = 'public'`)) m[`rule:${r.tablename}.${r.rulename}`] = r.definition;
  for (const r of await q(`SELECT pg_get_userbyid(defaclrole) AS role, defaclobjtype, defaclacl::text AS a FROM pg_default_acl WHERE defaclnamespace IN (0, 'public'::regnamespace)`)) m[`defacl:${r.role}.${r.defaclobjtype}`] = r.a;
  return m;
}

export const SESSION_SETTINGS = [`SET TimeZone = 'UTC'`, `SET DateStyle = 'ISO, YMD'`, `SET IntervalStyle = 'postgres'`, `SET extra_float_digits = 3`, `SET bytea_output = 'hex'`];

/** Exact data fingerprint of the given columns of a table: count + md5 of every row's exact text (no projection, no rounding). */
export async function tableData(c, table, cols, { rows = false } = {}) {
  const qi = (n) => `"${String(n).replace(/"/g, '""')}"`;
  const expr = `ROW(${cols.map(qi).join(', ')})::text`;
  const r = (await c.query(`SELECT count(*)::bigint AS n, md5(coalesce(string_agg(r, E'\\n' ORDER BY r COLLATE "C"), '')) AS h FROM (SELECT ${expr} AS r FROM ${qi(table)}) s`)).rows[0];
  const out = { n: Number(r.n), h: r.h };
  if (rows) out.rows = (await c.query(`SELECT r FROM (SELECT ${expr} AS r FROM ${qi(table)}) s ORDER BY r COLLATE "C"`)).rows.map((x) => x.r);
  return out;
}

export function diffMaps(a, b) {
  const changes = [];
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (a[k] === b[k]) continue;
    changes.push({ path: k, before: a[k] ?? null, after: b[k] ?? null, kind: a[k] === undefined ? 'added' : b[k] === undefined ? 'removed' : 'modified' });
  }
  return changes.sort((x, y) => (x.path < y.path ? -1 : 1));
}
