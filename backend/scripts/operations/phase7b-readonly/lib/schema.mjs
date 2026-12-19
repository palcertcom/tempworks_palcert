// Phase 7B operator toolkit — schema awareness (README §5).
//
// Before any data query, the toolkit reads which tables and columns exist in
// the `public` schema (catalog SELECTs only). A query names what it needs in
// `requires` ("table" or "table.column"); when something is absent the query
// is NOT sent and its result is ABSENT_OBJECT with the missing names. Optional
// columns (e.g. ones a release migration adds) are tested with `has()` while
// the SQL is built. Nothing is ever created.
import { roTx } from './core.mjs';

export async function readSchema(c, { timeoutMs } = {}) {
  return roTx(c, async () => {
    const rows = (await c.query(`
      SELECT c.relname AS t, a.attname AS col
        FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
       WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','p','v','m')`)).rows;
    const tables = new Map();
    for (const r of rows) { if (!tables.has(r.t)) tables.set(r.t, new Set()); tables.get(r.t).add(r.col); }
    return schemaOf(tables);
  }, { timeoutMs });
}

/** Build the schema helper from a Map(table → Set(columns)) (also used by the tests). */
export function schemaOf(tables) {
  const has = (ref) => {
    const [t, col] = String(ref).split('.');
    const cols = tables.get(t);
    return !!cols && (col === undefined || cols.has(col));
  };
  return {
    tables,
    has,
    missing: (refs = []) => refs.filter((r) => !has(r)),
    tableCount: tables.size,
  };
}
