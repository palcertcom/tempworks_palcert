// Phase 7A (P7-MIG-01) — canonical catalog of the `public` schema, for
// comparing databases built by different paths (fresh install, upgrade,
// legacy recipe). Read-only: SELECTs on the system catalogs only.
//
// Captured: extensions; enum types with labels in order; tables with
// columns (type, nullability, default, identity), primary / unique / foreign
// key / check constraints (definition text), indexes (definition, validity,
// partial predicate included in the definition), triggers, RLS flags;
// sequences; views; functions (name + identity arguments + definition hash).
// Excluded: `_prisma_migrations` rows (history is compared separately) and
// object OIDs / owners / statistics.
import { createHash } from 'node:crypto';

const h = (s) => createHash('sha256').update(String(s)).digest('hex').slice(0, 16);

export async function readCatalog(c, { exclude = ['_prisma_migrations'] } = {}) {
  const q = async (sql, p = []) => (await c.query(sql, p)).rows;
  const cat = { extensions: {}, enums: {}, tables: {}, sequences: {}, views: {}, functions: {} };
  for (const r of await q(`SELECT extname, extversion FROM pg_extension WHERE extname <> 'plpgsql' ORDER BY 1`)) cat.extensions[r.extname] = true;
  for (const r of await q(`SELECT t.typname, array_agg(e.enumlabel::text ORDER BY e.enumsortorder) AS labels
                             FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid
                            WHERE t.typnamespace = 'public'::regnamespace GROUP BY 1 ORDER BY 1`)) cat.enums[r.typname] = r.labels;
  const tables = (await q(`SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity FROM pg_class c
                            WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','p') ORDER BY 1`)).filter((t) => !exclude.includes(t.relname));
  for (const t of tables) {
    const cols = await q(`SELECT a.attname, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull, pg_get_expr(d.adbin, d.adrelid) AS def, a.attidentity
                            FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
                           WHERE a.attrelid = ('public.' || quote_ident($1))::regclass AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attname`, [t.relname]);
    // contype 'n' (PostgreSQL 18 NOT NULL rows) excluded: nullability is part of each column definition.
    const cons = await q(`SELECT conname, contype::text, pg_get_constraintdef(oid) AS def, convalidated FROM pg_constraint
                           WHERE conrelid = ('public.' || quote_ident($1))::regclass AND contype <> 'n' ORDER BY 1`, [t.relname]);
    const idx = await q(`SELECT i.relname AS name, pg_get_indexdef(x.indexrelid) AS def, x.indisvalid FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid
                          WHERE x.indrelid = ('public.' || quote_ident($1))::regclass ORDER BY 1`, [t.relname]);
    const trg = await q(`SELECT tgname, pg_get_triggerdef(oid) AS def FROM pg_trigger WHERE tgrelid = ('public.' || quote_ident($1))::regclass AND NOT tgisinternal ORDER BY 1`, [t.relname]);
    cat.tables[t.relname] = {
      columns: Object.fromEntries(cols.map((x) => [x.attname, `${x.type}${x.attnotnull ? ' NOT NULL' : ''}${x.def !== null ? ` DEFAULT ${x.def}` : ''}${x.attidentity ? ` IDENTITY(${x.attidentity})` : ''}`])),
      // pg_get_constraintdef already ends in " NOT VALID" when unvalidated: never doubled (doc 100).
      constraints: Object.fromEntries(cons.map((x) => [x.conname, `${x.contype}:${x.def}${x.convalidated || / NOT VALID$/.test(x.def) ? '' : ' NOT VALID'}`])),
      indexes: Object.fromEntries(idx.map((x) => [x.name, `${x.def.replace(/ ON public\./, ' ON ')}${x.indisvalid ? '' : ' INVALID'}`])),
      triggers: Object.fromEntries(trg.map((x) => [x.tgname, x.def])),
      rls: `${t.relrowsecurity ? 'enabled' : 'off'}${t.relforcerowsecurity ? '+forced' : ''}`,
    };
  }
  for (const r of await q(`SELECT sequencename, data_type::text FROM pg_sequences WHERE schemaname = 'public' ORDER BY 1`)) cat.sequences[r.sequencename] = r.data_type;
  for (const r of await q(`SELECT viewname, definition FROM pg_views WHERE schemaname = 'public' ORDER BY 1`)) cat.views[r.viewname] = h(r.definition);
  for (const r of await q(`SELECT p.proname, pg_get_function_identity_arguments(p.oid) AS args, pg_get_functiondef(p.oid) AS def
                             FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prokind = 'f' ORDER BY 1, 2`)) cat.functions[`${r.proname}(${r.args})`] = h(r.def);
  return cat;
}

export const catalogHash = (cat) => createHash('sha256').update(JSON.stringify(cat)).digest('hex');

/** Differences between two catalogs: [{ path, a, b }] (a = left, b = right; null = absent). */
export function diffCatalogs(a, b) {
  const out = [];
  const walk = (x, y, path) => {
    const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
    if (isObj(x) && isObj(y)) {
      for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) walk(x[k], y[k], path ? `${path}.${k}` : k);
      return;
    }
    const sx = JSON.stringify(x ?? null); const sy = JSON.stringify(y ?? null);
    if (sx !== sy) out.push({ path, a: x ?? null, b: y ?? null });
  };
  walk(a, b, '');
  return out;
}

/** Only the differences whose path does not match one of the documented allowances. */
export function unexplained(diffs, allowances = []) {
  return diffs.filter((d) => !allowances.some((al) => al.path instanceof RegExp ? al.path.test(d.path) : al.path === d.path));
}
