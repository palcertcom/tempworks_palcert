// AO-1 Tier S catalog, based on the reviewed inventory in design 102 §11.2.
// Query definitions are shared by migration qualification and application admission.
import type { Client } from 'pg';
import { createHash } from 'node:crypto';
export const hash = (x: string) => createHash('sha256').update(x).digest('hex');
export const catalogDigest = (obj: Record<string, string>) =>
  hash(JSON.stringify(Object.entries(obj).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));
export async function fullCatalog(c: Client) {
  const q = async (sql: string, p: unknown[] = []) => (await c.query(sql, p)).rows;
  const m: Record<string, string> = {};
  const ns = `'public'::regnamespace`;
  for (const r of await q(
    `SELECT extname, extversion, n.nspname FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace`,
  ))
    m[`ext:${r.extname}`] = `${r.extversion}@${r.nspname}`;
  for (const r of await q(
    `SELECT nspname, pg_get_userbyid(nspowner) AS o, nspacl::text AS a FROM pg_namespace WHERE nspname = 'public'`,
  ))
    m[`schema:public`] = `owner=${r.o} acl=${r.a}`;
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
    m[`rel:${r.relname}`] =
      `kind=${r.relkind} persistence=${r.relpersistence} rls=${r.relrowsecurity}/${r.relforcerowsecurity} options=${r.opts} replident=${r.relreplident}`;
    m[`rel:${r.relname}#owner`] = `${r.o} acl=${r.a}`;
  }
  for (const r of await q(`SELECT c.relname, a.attname, a.attnum, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull, pg_get_expr(d.adbin, d.adrelid) AS def, a.attidentity, a.attgenerated,
        co.collname, a.attacl::text AS acl, a.attstattarget::text AS st, a.attstorage
      FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum LEFT JOIN pg_collation co ON co.oid = a.attcollation
     WHERE c.relnamespace = ${ns} AND c.relkind IN ('r','p','v','m','f') AND a.attnum > 0 AND NOT a.attisdropped`)) {
    m[`col:${r.relname}.${r.attname}`] =
      `${r.type}${r.attnotnull ? ' NOT NULL' : ''}${r.def !== null ? ` DEFAULT ${r.def}` : ''}${r.attidentity ? ` IDENTITY(${r.attidentity})` : ''}${r.attgenerated ? ` GENERATED(${r.attgenerated})` : ''} collate=${r.collname ?? '-'} storage=${r.attstorage}`;
    m[`col:${r.relname}.${r.attname}#attnum`] = String(r.attnum);
    if (r.acl) m[`col:${r.relname}.${r.attname}#acl`] = r.acl;
  }
  for (const r of await q(`SELECT c.relname, x.conname, x.contype, pg_get_constraintdef(x.oid) AS def, x.convalidated, x.condeferrable, x.condeferred, x.connoinherit, i.relname AS idx
      FROM pg_constraint x JOIN pg_class c ON c.oid = x.conrelid LEFT JOIN pg_class i ON i.oid = x.conindid WHERE c.relnamespace = ${ns} AND x.contype <> 'n'`)) {
    m[`con:${r.relname}.${r.conname}`] =
      `${r.contype}:${r.def}${r.convalidated ? '' : ' [NOT VALIDATED]'} deferrable=${r.condeferrable}/${r.condeferred} noinherit=${r.connoinherit}${r.contype === 'f' || !r.idx ? '' : ` index=${r.idx}`}`;
  }
  for (const r of await q(`SELECT i.relname AS name, c.relname AS tbl, pg_get_indexdef(x.indexrelid) AS def, x.indisvalid, x.indisready, x.indisunique, x.indisprimary, x.indnullsnotdistinct
      FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid JOIN pg_class c ON c.oid = x.indrelid WHERE c.relnamespace = ${ns}`)) {
    m[`idx:${r.name}`] = `${r.def} valid=${r.indisvalid}/${r.indisready}`;
  }
  for (const r of await q(`SELECT s.sequencename, s.data_type::text AS t, s.start_value, s.min_value, s.max_value, s.increment_by, s.cycle, s.cache_size,
        (SELECT d.refobjid::regclass::text || '.' || a.attname FROM pg_depend d JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
          WHERE d.objid = (quote_ident(s.schemaname) || '.' || quote_ident(s.sequencename))::regclass AND d.classid = 'pg_class'::regclass AND d.refclassid = 'pg_class'::regclass AND d.deptype IN ('a','i') LIMIT 1) AS owned
      FROM pg_sequences s WHERE s.schemaname = 'public'`)) {
    m[`seq:${r.sequencename}`] =
      `${r.t} start=${r.start_value} min=${r.min_value} max=${r.max_value} inc=${r.increment_by} cycle=${r.cycle} cache=${r.cache_size} owned=${r.owned}`;
  }
  for (const r of await q(
    `SELECT c.relname, t.tgname, pg_get_triggerdef(t.oid) AS def, t.tgenabled FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE c.relnamespace = ${ns} AND NOT t.tgisinternal`,
  ))
    m[`trg:${r.relname}.${r.tgname}`] = `${r.def} enabled=${r.tgenabled}`;
  for (const r of await q(`SELECT viewname, definition FROM pg_views WHERE schemaname = 'public'`))
    m[`view:${r.viewname}`] = r.definition;
  for (const r of await q(
    `SELECT p.oid, p.proname, pg_get_function_identity_arguments(p.oid) AS args, p.prokind, pg_get_userbyid(p.proowner) AS o, p.proacl::text AS a FROM pg_proc p WHERE p.pronamespace = ${ns}`,
  )) {
    const def =
      r.prokind === 'a' ? 'aggregate' : (await q(`SELECT pg_get_functiondef($1) AS d`, [r.oid]))[0].d;
    m[`fn:${r.proname}(${r.args})`] = def;
    m[`fn:${r.proname}(${r.args})#owner`] = `${r.o} acl=${r.a}`;
  }
  for (const r of await q(
    `SELECT c.relname, p.polname, p.polcmd, p.polpermissive, pg_get_expr(p.polqual, p.polrelid) AS qual, pg_get_expr(p.polwithcheck, p.polrelid) AS wc, p.polroles::regrole[]::text AS roles FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid WHERE c.relnamespace = ${ns}`,
  ))
    m[`policy:${r.relname}.${r.polname}`] =
      `${r.polcmd} ${r.polpermissive} roles=${r.roles} using=${r.qual} check=${r.wc}`;
  for (const r of await q(
    `SELECT schemaname, tablename, rulename, definition FROM pg_rules WHERE schemaname = 'public'`,
  ))
    m[`rule:${r.tablename}.${r.rulename}`] = r.definition;
  for (const r of await q(
    `SELECT pg_get_userbyid(defaclrole) AS role, defaclobjtype, defaclacl::text AS a FROM pg_default_acl WHERE defaclnamespace IN (0, 'public'::regnamespace)`,
  ))
    m[`defacl:${r.role}.${r.defaclobjtype}`] = r.a;
  return m;
}
const rows = async (c, sql, params?) => (await c.query(sql, params)).rows;

export async function catalog(c: Client) {
  const map = await fullCatalog(c);
  for (const { k, v } of await rows(
    c,
    `
    SELECT 'sort:'||t.typname||'.'||e.enumlabel AS k, e.enumsortorder::text AS v
    FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid WHERE t.typnamespace='public'::regnamespace
    UNION ALL
    SELECT 'attr:'||relname||'.'||attname, concat_ws('/',attcompression,attstattarget,atthasmissing)
    FROM pg_attribute JOIN pg_class ON attrelid=oid
    WHERE relnamespace='public'::regnamespace AND relkind='r' AND attnum>0 AND NOT attisdropped
    UNION ALL
    SELECT 'live:'||relname, indislive::text FROM pg_index JOIN pg_class ON indexrelid=oid
    WHERE relnamespace='public'::regnamespace
    UNION ALL
    SELECT 'comment:'||relname||'.'||objsubid, description FROM pg_description JOIN pg_class ON objoid=oid
    WHERE classoid='pg_class'::regclass AND relnamespace='public'::regnamespace
    UNION ALL
    SELECT 'notnull:'||relname||'.'||conname, pg_get_constraintdef(x.oid)
    FROM pg_constraint x JOIN pg_class r ON x.conrelid=r.oid
    WHERE r.relnamespace='public'::regnamespace AND x.contype='n'`,
  ))
    map[k] = v;
  // pg_dump/restore flattens the leading BETWEEN in this one check.
  // Preserve both exact bounds and every other character in its definition.
  const k = 'con:financial_batches.financial_batches_chk';
  if (map[k])
    map[k] = map[k].replace(
      'c:CHECK (((length("idempotencyKey") >= 8) AND (length("idempotencyKey") <= 100) AND ',
      'c:CHECK ((((length("idempotencyKey") >= 8) AND (length("idempotencyKey") <= 100)) AND ',
    );
  return map;
}
