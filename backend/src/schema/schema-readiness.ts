// Phase 7A (L-1) — READ-ONLY schema readiness check.
//
// The application no longer changes the database schema at start-up (no
// `prisma migrate deploy` in the entrypoint, no start-up DDL, no "heal").
// Instead, before it listens, it checks — in a READ ONLY transaction, with
// SELECTs on the system catalogs only — that the database is exactly at the
// schema this release was built for, and refuses to start otherwise.
//
// Ready means ALL of:
//   * history: `_prisma_migrations` exists; every migration of the approved
//     release manifest (prisma/release/release-manifest.json: the 13
//     historical + the release migrations) has a finished, not rolled-back
//     row with the approved checksum; no row names an unknown migration (a
//     newer or foreign release); no known migration is left failed without a
//     later successful row;
//   * catalog, against prisma/release/expected-schema.json (the catalog of a
//     verified fresh install of this release):
//       - every expected table exists;
//       - every expected column exists with exactly the expected type,
//         nullability and default;
//       - every expected constraint (PK / FK / UNIQUE / CHECK) exists with
//         exactly the expected definition and is VALIDATED;
//       - every expected index exists with exactly the expected definition
//         (partial predicates included) and is VALID;
//       - every expected enum exists and contains the expected labels in the
//         expected relative order.
//   Objects the release does not know about (extra tables, columns, indexes,
//   enum labels) are reported but do not fail the check.
//
// It never writes, never retries a migration and has no bypass flag. Many
// instances may run it at the same time (read-only, no locks taken beyond
// catalog reads). The same module is used by scripts/release (release tool
// `status` / `verify`) so there is one definition of "ready".
import { readFileSync, existsSync } from 'fs';
import { join } from 'path';

export interface ReadinessFailure { code: string; object: string; expected?: unknown; found?: unknown }
export interface ReadinessResult {
  ready: boolean;
  failures: ReadinessFailure[];
  notes: { extraTables: number; extraColumns: number; extraIndexes: number; checkedTables: number; migrations: number };
}
export interface ReleaseManifest {
  historical: Array<{ name: string; checksum: string }>;
  release: Array<{ name: string; checksum: string }>;
}
type Catalog = {
  enums: Record<string, string[]>;
  tables: Record<string, { columns: Record<string, string>; constraints: Record<string, string>; indexes: Record<string, string> }>;
};
interface Queryable { query(sql: string, params?: unknown[]): Promise<{ rows: any[] }> }

/** Locate prisma/release from dist/src/schema (container, compiled) or src/schema (ts-node). */
export function releaseDir(): string {
  const candidates = [join(__dirname, '..', '..', '..', 'prisma', 'release'), join(__dirname, '..', '..', 'prisma', 'release')];
  const found = candidates.find((d) => existsSync(join(d, 'release-manifest.json')));
  if (!found) throw new Error('prisma/release/release-manifest.json not found');
  return found;
}
export function loadReleaseFiles(dir = releaseDir()): { manifest: ReleaseManifest; expected: Catalog } {
  return {
    manifest: JSON.parse(readFileSync(join(dir, 'release-manifest.json'), 'utf8')),
    expected: JSON.parse(readFileSync(join(dir, 'expected-schema.json'), 'utf8')),
  };
}

async function liveCatalog(c: Queryable, tables: string[]): Promise<Catalog> {
  const out: Catalog = { enums: {}, tables: {} };
  for (const r of (await c.query(`SELECT t.typname, array_agg(e.enumlabel::text ORDER BY e.enumsortorder) AS labels
                                    FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid
                                   WHERE t.typnamespace = 'public'::regnamespace GROUP BY 1`)).rows) out.enums[r.typname] = r.labels;
  const existing = new Set<string>((await c.query(`SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r','p')`)).rows.map((r) => r.relname));
  const cols = (await c.query(`SELECT c.relname AS t, a.attname, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull, pg_get_expr(d.adbin, d.adrelid) AS def, a.attidentity
                                 FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
                                 LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
                                WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','p') AND a.attnum > 0 AND NOT a.attisdropped`)).rows;
  const cons = (await c.query(`SELECT c.relname AS t, x.conname, x.contype::text AS contype, pg_get_constraintdef(x.oid) AS def, x.convalidated
                                 FROM pg_constraint x JOIN pg_class c ON c.oid = x.conrelid WHERE c.relnamespace = 'public'::regnamespace`)).rows;
  const idx = (await c.query(`SELECT c.relname AS t, i.relname AS name, pg_get_indexdef(x.indexrelid) AS def, x.indisvalid
                                FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid JOIN pg_class c ON c.oid = x.indrelid
                               WHERE c.relnamespace = 'public'::regnamespace`)).rows;
  for (const t of new Set([...tables, ...existing])) {
    if (!existing.has(t)) continue;
    out.tables[t] = { columns: {}, constraints: {}, indexes: {} };
  }
  // Same canonical strings as scripts/release/lib/catalog.mjs.
  for (const x of cols) if (out.tables[x.t]) out.tables[x.t].columns[x.attname] = `${x.type}${x.attnotnull ? ' NOT NULL' : ''}${x.def !== null ? ` DEFAULT ${x.def}` : ''}${x.attidentity ? ` IDENTITY(${x.attidentity})` : ''}`;
  for (const x of cons) if (out.tables[x.t]) out.tables[x.t].constraints[x.conname] = `${x.contype}:${x.def}${x.convalidated ? '' : ' NOT VALID'}`;
  for (const x of idx) if (out.tables[x.t]) out.tables[x.t].indexes[x.name] = `${String(x.def).replace(/ ON public\./, ' ON ')}${x.indisvalid ? '' : ' INVALID'}`;
  return out;
}

/**
 * Canonical text of a CHECK constraint definition, for comparison only.
 *
 * PostgreSQL flattens nested boolean groups of the same operator when an
 * expression is parsed again: a constraint created as
 * `CHECK (((a AND b) AND c))` is reported by pg_get_constraintdef as written,
 * but after pg_dump / pg_restore (which re-parses the dumped text) it reads
 * `CHECK ((a AND b AND c))`. Both are the same constraint. This function
 * removes exactly that difference and nothing else: it splits the expression
 * at top-level AND / OR (outside quotes and parentheses), flattens nested
 * groups of the same operator, drops redundant outer parentheses, and keeps
 * every atom's text verbatim. Operand order is NOT normalised, so a different
 * predicate, a different operand order or a changed literal still differs.
 */
export function canonicalCheck(def: string): string {
  const m = /^c:CHECK \((.*)\)( NOT VALID)?$/s.exec(def);
  if (!m) return def;
  return `c:CHECK ${canonExpr(m[1])}${m[2] ?? ''}`;
}

/** Index of the parenthesis that closes the one at `open`, or -1 (quotes respected). */
function closingParen(s: string, open: number): number {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    const ch = s[i];
    if (ch === "'" || ch === '"') { const j = s.indexOf(ch, i + 1); if (j < 0) return -1; i = j; continue; }
    if (ch === '(') depth++;
    else if (ch === ')') { depth--; if (depth === 0) return i; }
  }
  return -1;
}

function stripOuter(s: string): string {
  let t = s.trim();
  while (t.startsWith('(') && closingParen(t, 0) === t.length - 1) t = t.slice(1, -1).trim();
  return t;
}

/** Split at top-level ` AND ` / ` OR `; returns the operator (or null for an atom) and the parts. */
function splitTop(s: string): { op: 'AND' | 'OR' | null; parts: string[] } {
  const parts: string[] = [];
  let depth = 0; let start = 0; let op: 'AND' | 'OR' | null = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "'" || ch === '"') { const j = s.indexOf(ch, i + 1); if (j < 0) break; i = j; continue; }
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (depth === 0 && ch === ' ') {
      for (const kw of ['AND', 'OR'] as const) {
        if (s.startsWith(` ${kw} `, i)) {
          if (op && op !== kw) return { op: null, parts: [s] }; // mixed precedence: keep verbatim
          op = kw; parts.push(s.slice(start, i)); start = i + kw.length + 2; i = start - 1; break;
        }
      }
    }
  }
  if (!op) return { op: null, parts: [s] };
  parts.push(s.slice(start));
  return { op, parts };
}

function canonExpr(s: string): string {
  const inner = stripOuter(s);
  const { op, parts } = splitTop(inner);
  if (!op) return `(${inner})`;
  const flat: string[] = [];
  for (const p of parts) {
    const pi = stripOuter(p);
    const sub = splitTop(pi);
    if (sub.op === op) for (const q of sub.parts) flat.push(canonExpr(q)); // same operator: flatten
    else flat.push(canonExpr(pi));
  }
  // A nested flattened group may itself have yielded a same-operator group; re-flatten.
  const out: string[] = [];
  for (const f of flat) { const sub = splitTop(stripOuter(f)); if (sub.op === op) out.push(...sub.parts.map((q) => canonExpr(q))); else out.push(f); }
  return `(${out.join(` ${op} `)})`;
}

/** Ordered-subsequence check: every expected label present, in the expected relative order. */
function enumCompatible(expected: string[], found: string[] | undefined): boolean {
  if (!found) return false;
  let i = 0;
  for (const l of found) if (l === expected[i]) i++;
  return i === expected.length;
}

export async function checkSchemaReadiness(c: Queryable, manifest: ReleaseManifest, expected: Catalog): Promise<ReadinessResult> {
  const failures: ReadinessFailure[] = [];
  const notes = { extraTables: 0, extraColumns: 0, extraIndexes: 0, checkedTables: 0, migrations: 0 };

  // ── History ────────────────────────────────────────────────────────────
  const hasHistory = (await c.query(`SELECT to_regclass('public._prisma_migrations') IS NOT NULL AS h`)).rows[0].h;
  const wanted = new Map([...manifest.historical, ...manifest.release].map((m) => [m.name, m.checksum]));
  notes.migrations = wanted.size;
  if (!hasHistory) {
    failures.push({ code: 'HISTORY_MISSING', object: '_prisma_migrations' });
  } else {
    const rows = (await c.query(`SELECT migration_name AS name, checksum, finished_at IS NOT NULL AS finished, rolled_back_at IS NOT NULL AS rolled_back
                                   FROM public."_prisma_migrations"`)).rows;
    const applied = new Set<string>();
    for (const r of rows) {
      if (!wanted.has(r.name)) { failures.push({ code: 'UNKNOWN_MIGRATION_IN_HISTORY', object: r.name }); continue; }
      if (r.finished && !r.rolled_back) {
        if (r.checksum !== wanted.get(r.name)) failures.push({ code: 'MIGRATION_CHECKSUM_MISMATCH', object: r.name });
        else applied.add(r.name);
      }
    }
    for (const r of rows) if (wanted.has(r.name) && !r.finished && !r.rolled_back && !applied.has(r.name)) failures.push({ code: 'MIGRATION_FAILED_UNRESOLVED', object: r.name });
    for (const name of wanted.keys()) if (!applied.has(name) && !failures.some((f) => f.object === name)) failures.push({ code: 'MIGRATION_NOT_APPLIED', object: name });
  }

  // ── Catalog ────────────────────────────────────────────────────────────
  const live = await liveCatalog(c, Object.keys(expected.tables));
  for (const [e, labels] of Object.entries(expected.enums)) {
    if (!live.enums[e]) failures.push({ code: 'ENUM_MISSING', object: e });
    else if (!enumCompatible(labels, live.enums[e])) failures.push({ code: 'ENUM_INCOMPATIBLE', object: e, expected: labels, found: live.enums[e] });
  }
  for (const [t, exp] of Object.entries(expected.tables)) {
    const got = live.tables[t];
    if (!got) { failures.push({ code: 'TABLE_MISSING', object: t }); continue; }
    notes.checkedTables++;
    for (const [k, def] of Object.entries(exp.columns)) {
      if (got.columns[k] === undefined) failures.push({ code: 'COLUMN_MISSING', object: `${t}.${k}` });
      else if (got.columns[k] !== def) failures.push({ code: 'COLUMN_INCOMPATIBLE', object: `${t}.${k}`, expected: def, found: got.columns[k] });
    }
    for (const [k, def] of Object.entries(exp.constraints)) {
      const g = got.constraints[k];
      if (g === undefined) failures.push({ code: 'CONSTRAINT_MISSING', object: `${t}.${k}` });
      else if (g.endsWith(' NOT VALID') && !def.endsWith(' NOT VALID')) failures.push({ code: 'CONSTRAINT_NOT_VALIDATED', object: `${t}.${k}` });
      else if (g !== def && !(def.startsWith('c:') && g.startsWith('c:') && canonicalCheck(g) === canonicalCheck(def))) failures.push({ code: 'CONSTRAINT_INCOMPATIBLE', object: `${t}.${k}`, expected: def, found: g });
    }
    for (const [k, def] of Object.entries(exp.indexes)) {
      const g = got.indexes[k];
      if (g === undefined) failures.push({ code: 'INDEX_MISSING', object: `${t}.${k}` });
      else if (g.endsWith(' INVALID') && !def.endsWith(' INVALID')) failures.push({ code: 'INDEX_INVALID', object: `${t}.${k}` });
      else if (g !== def) failures.push({ code: 'INDEX_INCOMPATIBLE', object: `${t}.${k}`, expected: def, found: g });
    }
    notes.extraColumns += Object.keys(got.columns).filter((k) => exp.columns[k] === undefined).length;
    notes.extraIndexes += Object.keys(got.indexes).filter((k) => exp.indexes[k] === undefined).length;
  }
  notes.extraTables = Object.keys(live.tables).filter((t) => !expected.tables[t] && t !== '_prisma_migrations').length;
  return { ready: failures.length === 0, failures, notes };
}

/**
 * Run the check in a READ ONLY transaction with a bounded statement timeout.
 * `connect` returns a connected client (the caller owns its lifetime).
 */
export async function runReadOnlyReadiness(c: Queryable, files = loadReleaseFiles()): Promise<ReadinessResult> {
  await c.query('BEGIN TRANSACTION READ ONLY');
  try {
    await c.query(`SET LOCAL statement_timeout = '30s'`);
    await c.query(`SET LOCAL lock_timeout = '5s'`);
    return await checkSchemaReadiness(c, files.manifest, files.expected);
  } finally {
    await c.query('ROLLBACK').catch(() => undefined);
  }
}

/** One-line, credential-free summary for logs (object names only, never data). */
export function summarizeFailures(r: ReadinessResult, max = 15): string {
  const byCode = new Map<string, string[]>();
  for (const f of r.failures) byCode.set(f.code, [...(byCode.get(f.code) ?? []), f.object]);
  return [...byCode.entries()].map(([code, objs]) => `${code} (${objs.length}): ${objs.slice(0, max).join(', ')}${objs.length > max ? ', …' : ''}`).join('; ');
}
