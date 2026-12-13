// Production schema reconciliation (doc 99) — shared helpers for
// scripts/release/build-reconciliation-spec.mjs (derives the reviewed spec)
// and scripts/release/reconcile-production-schema.mjs (plans / applies it).
//
// The comparison basis is the committed original-import baseline catalog
// (prisma/release/baseline/original-import-catalog.json): the state every
// release migration preflight and expected catalog was captured against.
import { createHash } from 'node:crypto';
import { diffCatalogs } from './catalog.mjs';

export const sha256 = (s) => createHash('sha256').update(s).digest('hex');

/** Deterministic JSON (object keys sorted) for hashing. */
export function canonicalJson(v) {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}

/**
 * Catalog differences live → baseline, without PostgreSQL 18's catalogued
 * NOT NULL constraints (contype 'n'): the baseline catalog was captured on a
 * server that does not record them, and nullability is part of every
 * column's definition string anyway.
 */
export function schemaDiff(live, baseline) {
  const isNotNull = (d) => /\.constraints\./.test(d.path) && ((typeof d.a === 'string' && d.a.startsWith('n:') && d.b === null) || (typeof d.b === 'string' && d.b.startsWith('n:') && d.a === null));
  return diffCatalogs(live, baseline).filter((d) => !isNotNull(d)).sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0));
}

/** Column definition string of catalog.mjs → parts. */
export function parseColumn(s) {
  const m = /^(.*?)( NOT NULL)?(?: DEFAULT (.*?))?(?: IDENTITY\((.)\))?$/.exec(s);
  if (!m) throw new Error(`unparseable column definition: ${s}`);
  return { type: m[1], notNull: !!m[2], def: m[3] ?? null, identity: m[4] ?? null };
}

export const qi = (n) => `"${String(n).replace(/"/g, '""')}"`;
export const ql = (s) => `'${String(s).replace(/'/g, "''")}'`;

/** "FOREIGN KEY (a, b) REFERENCES t(x, y) ..." → parts (identifiers as printed, already SQL-quoted where needed). */
export function parseForeignKey(def) {
  const m = /^f:FOREIGN KEY \((.+?)\) REFERENCES (\S+?)\((.+?)\)/.exec(def);
  if (!m) throw new Error(`unparseable foreign key: ${def}`);
  return { columns: m[1].split(', '), refTable: m[2], refColumns: m[3].split(', ') };
}

/** Key columns of a simple index definition (no expressions), else null. */
export function indexColumns(def) {
  const m = /USING \w+ \((.+)\)( WHERE .+)?$/.exec(def);
  if (!m || m[2]) return null;
  const cols = m[1].split(', ');
  return cols.every((c) => /^("([^"]|"")+"|[a-z_][a-z0-9_]*)$/.test(c)) ? cols : null;
}
export const unquote = (c) => (c.startsWith('"') ? c.slice(1, -1).replace(/""/g, '"') : c);

export const TIMESTAMP_TYPES = new Set(['timestamp without time zone', 'timestamp(3) without time zone', 'timestamp with time zone', 'timestamp(3) with time zone', 'timestamp(6) without time zone', 'timestamp(6) with time zone']);
export const withTimeZone = (t) => / with time zone$/.test(t);

/**
 * A database error reduced to what is safe to print and store as evidence (doc 99 §6.1):
 * the SQLSTATE and the message with every quoted fragment replaced, because PostgreSQL
 * quotes offending values there (e.g. `invalid input value for enum …: "x"`). The
 * error's DETAIL (which can contain key values) is never included. The subject of the
 * failure (check id, table, column, statement) is reported separately by the caller.
 */
export function safeError(e) {
  const message = String(e?.message ?? e).replace(/"(?:[^"]|"")*"/g, '"…"').replace(/'(?:[^']|'')*'/g, "'…'").slice(0, 300);
  return e?.code && /^[0-9A-Z]{5}$/.test(e.code) ? { sqlstate: e.code, message } : { message };
}
