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
//
// Historical foreign-key exceptions (doc 100, decisions F-1 / F-8 / F-9): a
// foreign key that is NOT VALID is accepted ONLY when it is named in the
// approved, checksummed prisma/release/fk-validation-exceptions.json, its
// definition is exactly the expected one, its exception record (constraint
// comment) and the audit copy in tempworks_reconciliation.r1_fk_exceptions
// are present, consistent and bound to the approval, and every row that
// currently violates it is one of the recorded rows (row fingerprints). It is
// then reported in `validationPending` — never as validated — and the result
// is not `fullyValidated`. Anything else (another constraint, a new or
// changed violating row, a missing / altered record) is a failure as before.
import { createHash } from 'crypto';
import { readFileSync, existsSync } from 'fs';
import { join } from 'path';

export interface ReadinessFailure { code: string; object: string; expected?: unknown; found?: unknown; detail?: unknown }
export interface PendingValidation {
  constraint: string;
  table: string;
  validated: false;
  approval: string;
  recordedRows: number;
  liveRows: number;
  recordedMissingKeys: number;
  liveMissingKeys: number;
  liveRowsWithoutTenant: number;
  setDigest: string;
  planSha256: string;
  /** Whether the role running this check could alter the constraint, its comment or the audit copy (F-8: must be false in production). */
  modifiableByCurrentRole: { constraintAndComment: boolean; auditRecord: boolean };
}
export interface ReadinessResult {
  ready: boolean;
  /** ready AND no constraint pending validation. Never true while an exception is pending. */
  fullyValidated: boolean;
  failures: ReadinessFailure[];
  validationPending: PendingValidation[];
  notes: { extraTables: number; extraColumns: number; extraIndexes: number; checkedTables: number; migrations: number };
}
export interface ReleaseManifest {
  historical: Array<{ name: string; checksum: string }>;
  release: Array<{ name: string; checksum: string }>;
  fkValidationExceptions?: { file: string; sha256: string };
}
export interface FkException {
  constraint: string; table: string; column: string; refTable: string; refColumn: string; rowKey: string;
  tenantColumn: string | null; ownership: string[]; check: string; maxRows: number; maxMissingKeys: number;
}
export interface FkExceptionsFile {
  kind: string; version: number; format: string;
  approval: { reference: string; document: string; approvedOn: string; scope: string };
  exceptions: FkException[];
}
export interface FkExceptionRecord {
  format: string; constraint: string; table: string; column: string; refTable: string;
  definitionSha256: string; approval: string; releaseSha: string | null; specSha256: string; planSha256: string;
  rows: number; missingKeys: number; rowsWithoutTenant: number; setDigest: string; rowHashes: string[];
}

// ── Historical foreign-key exceptions: shared definitions (doc 100) ─────────
export const FK_EXCEPTION_FORMAT = 'tempworks:fk-exception:v1';
export const FK_EXCEPTION_COMMENT_PREFIX = `${FK_EXCEPTION_FORMAT} `;
export const FK_EXCEPTION_AUDIT_TABLE = 'tempworks_reconciliation.r1_fk_exceptions';
export const sha256hex = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');
/** Deterministic JSON (object keys sorted), identical to scripts/release/lib/reconciliation.mjs canonicalJson. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson((v as any)[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}
const qid = (n: string): string => `"${String(n).replace(/"/g, '""')}"`;
const qlit = (s: string): string => `'${String(s).replace(/'/g, "''")}'`;

/**
 * One row per CURRENT violation of the exception's foreign key:
 *   h  = sha256 over (format, constraint, row key, missing reference, ownership columns),
 *        each field length-prefixed (NULL distinct from every value) — collision resistant,
 *        deterministic, no identifier in clear;
 *   k  = the missing reference (used only for the distinct count, never reported);
 *   nt = the row has no tenant stamp (or the table has no tenant column).
 * A change of the row's identity, its missing reference or its ownership changes h.
 */
export function fkViolationRowsSql(e: FkException): string {
  const enc = (x: string) => `CASE WHEN ${x} IS NULL THEN 'n' ELSE 'v' || length(${x}::text) || ':' || ${x}::text END`;
  const fields = [qlit(FK_EXCEPTION_FORMAT), qlit(e.constraint), enc(`c.${qid(e.rowKey)}`), enc(`c.${qid(e.column)}`), ...e.ownership.map((o) => enc(`c.${qid(o)}`))];
  return `SELECT encode(sha256(convert_to(concat_ws('|', ${fields.join(', ')}), 'UTF8')), 'hex') AS h, c.${qid(e.column)}::text AS k, ${e.tenantColumn ? `(c.${qid(e.tenantColumn)} IS NULL)` : 'true'} AS nt
    FROM public.${qid(e.table)} c
   WHERE c.${qid(e.column)} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.${qid(e.refTable)} r WHERE r.${qid(e.refColumn)} = c.${qid(e.column)})`;
}
/** Aggregate of fkViolationRowsSql as one jsonb value `n` (counts and the set digest; no identifier). */
export function fkViolationSummarySql(e: FkException): string {
  return `SELECT jsonb_build_object('rows', count(*)::bigint, 'missingKeys', count(DISTINCT v.k)::bigint, 'rowsWithoutTenant', (count(*) FILTER (WHERE v.nt))::bigint,
            'setDigest', encode(sha256(convert_to(coalesce(string_agg(v.h, ',' ORDER BY v.h COLLATE "C"), ''), 'UTF8')), 'hex')) AS n
       FROM (${fkViolationRowsSql(e)}) v`;
}
/** Digest of a set of row hashes (sorted, comma-joined): equals setDigest of fkViolationSummarySql. */
export const fkSetDigest = (hashes: string[]): string => sha256hex([...hashes].sort().join(','));
export const fkRecordSha256 = (r: FkExceptionRecord): string => sha256hex(canonicalJson(r));

/** Structural and binding checks of an exception record; returns the problem or null. */
export function fkRecordProblem(r: any, e: FkException, file: FkExceptionsFile, expectedDefinition: string): string | null {
  if (!r || typeof r !== 'object') return 'record is not an object';
  const keys = ['format', 'constraint', 'table', 'column', 'refTable', 'definitionSha256', 'approval', 'releaseSha', 'specSha256', 'planSha256', 'rows', 'missingKeys', 'rowsWithoutTenant', 'setDigest', 'rowHashes'];
  if (Object.keys(r).sort().join(',') !== [...keys].sort().join(',')) return 'record fields differ from the format';
  if (r.format !== FK_EXCEPTION_FORMAT || file.format !== FK_EXCEPTION_FORMAT) return 'format';
  if (r.constraint !== e.constraint || r.table !== e.table || r.column !== e.column || r.refTable !== e.refTable) return 'subject';
  if (r.definitionSha256 !== sha256hex(expectedDefinition)) return 'definition';
  if (r.approval !== file.approval.reference) return 'approval';
  if (!/^[0-9a-f]{64}$/.test(r.specSha256 ?? '') || !/^[0-9a-f]{64}$/.test(r.planSha256 ?? '') || !(r.releaseSha === null || /^[0-9a-f]{40}$/.test(r.releaseSha))) return 'binding';
  if (!Array.isArray(r.rowHashes) || r.rowHashes.some((h: unknown) => typeof h !== 'string' || !/^[0-9a-f]{64}$/.test(h)) || new Set(r.rowHashes).size !== r.rowHashes.length) return 'row hashes';
  if (!Number.isInteger(r.rows) || r.rows !== r.rowHashes.length || r.rows < 1) return 'row count';
  if (r.rows > e.maxRows || !Number.isInteger(r.missingKeys) || r.missingKeys < 1 || r.missingKeys > e.maxMissingKeys || r.missingKeys > r.rows) return 'approved maximum exceeded';
  if (!Number.isInteger(r.rowsWithoutTenant) || r.rowsWithoutTenant < 0 || r.rowsWithoutTenant > r.rows) return 'tenant count';
  if (r.setDigest !== fkSetDigest(r.rowHashes)) return 'set digest';
  return null;
}
/** The approved exceptions file is well formed and names only foreign keys of the expected catalog. */
export function fkExceptionsFileProblem(file: FkExceptionsFile, expected: Catalog): string | null {
  if (!file || file.kind !== 'tempworks-fk-validation-exceptions' || file.version !== 1 || file.format !== FK_EXCEPTION_FORMAT || !file.approval?.reference || !Array.isArray(file.exceptions)) return 'file';
  const names = new Set<string>();
  for (const e of file.exceptions) {
    if (names.has(e.constraint)) return `duplicate ${e.constraint}`;
    names.add(e.constraint);
    const def = expected.tables[e.table]?.constraints?.[e.constraint];
    if (!def || !def.startsWith(`f:FOREIGN KEY (${qid(e.column)}) REFERENCES ${e.refTable}(${e.refColumn})`) || / NOT VALID$/.test(def)) return `not an expected foreign key: ${e.constraint}`;
    if (!Number.isInteger(e.maxRows) || e.maxRows < 1 || !Number.isInteger(e.maxMissingKeys) || e.maxMissingKeys < 1) return `maximum: ${e.constraint}`;
    for (const col of [e.rowKey, ...e.ownership, ...(e.tenantColumn ? [e.tenantColumn] : [])]) if (!expected.tables[e.table].columns[col]) return `column ${e.table}.${col}`;
  }
  return null;
}
type Catalog = {
  enums: Record<string, string[]>;
  tables: Record<string, { columns: Record<string, string>; constraints: Record<string, string>; indexes: Record<string, string> }>;
};
interface Queryable { query(sql: string, params?: unknown[]): Promise<{ rows: any[]; rowCount?: number | null }> }

/** Locate prisma/release from dist/src/schema (container, compiled) or src/schema (ts-node). */
export function releaseDir(): string {
  const candidates = [join(__dirname, '..', '..', '..', 'prisma', 'release'), join(__dirname, '..', '..', 'prisma', 'release')];
  const found = candidates.find((d) => existsSync(join(d, 'release-manifest.json')));
  if (!found) throw new Error('prisma/release/release-manifest.json not found');
  return found;
}
export interface ReleaseFiles { manifest: ReleaseManifest; expected: Catalog; fkExceptions?: { file: FkExceptionsFile | null; sha256: string | null } }
export function loadReleaseFiles(dir = releaseDir()): ReleaseFiles {
  const exPath = join(dir, 'fk-validation-exceptions.json');
  const exRaw = existsSync(exPath) ? readFileSync(exPath, 'utf8') : null;
  let exFile: FkExceptionsFile | null = null;
  try { exFile = exRaw === null ? null : JSON.parse(exRaw); } catch { exFile = null; }
  return {
    manifest: JSON.parse(readFileSync(join(dir, 'release-manifest.json'), 'utf8')),
    expected: JSON.parse(readFileSync(join(dir, 'expected-schema.json'), 'utf8')),
    fkExceptions: { file: exFile, sha256: exRaw === null ? null : sha256hex(exRaw) },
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
  // pg_get_constraintdef already ends in " NOT VALID" for an unvalidated constraint; the
  // suffix is added only where it is missing (never doubled).
  for (const x of cons) if (out.tables[x.t]) out.tables[x.t].constraints[x.conname] = `${x.contype}:${x.def}${x.convalidated || / NOT VALID$/.test(x.def) ? '' : ' NOT VALID'}`;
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

export async function checkSchemaReadiness(c: Queryable, manifest: ReleaseManifest, expected: Catalog, fkExceptions?: ReleaseFiles['fkExceptions']): Promise<ReadinessResult> {
  const failures: ReadinessFailure[] = [];
  const validationPending: PendingValidation[] = [];
  const notes = { extraTables: 0, extraColumns: 0, extraIndexes: 0, checkedTables: 0, migrations: 0 };

  // ── Approved exceptions file (F-1): bound to the approved manifest ─────────
  // Without a consistent file no NOT VALID constraint can ever be accepted.
  let exFile: FkExceptionsFile | null = null;
  if (manifest.fkValidationExceptions) {
    if (!fkExceptions?.file || fkExceptions.sha256 !== manifest.fkValidationExceptions.sha256) failures.push({ code: 'RELEASE_FILES_INCONSISTENT', object: manifest.fkValidationExceptions.file });
    else {
      const p = fkExceptionsFileProblem(fkExceptions.file, expected);
      if (p) failures.push({ code: 'RELEASE_FILES_INCONSISTENT', object: manifest.fkValidationExceptions.file, detail: p });
      else exFile = fkExceptions.file;
    }
  }
  const exByName = new Map((exFile?.exceptions ?? []).map((e) => [`${e.table}.${e.constraint}`, e]));
  const deferred: Array<{ table: string; name: string; def: string; e: FkException }> = [];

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
      else if (g.endsWith(' NOT VALID') && !def.endsWith(' NOT VALID')) {
        // Only an approved exception with exactly the expected definition is examined
        // further (below); every other unvalidated constraint fails as before.
        const e = exByName.get(`${t}.${k}`);
        if (!e) failures.push({ code: 'CONSTRAINT_NOT_VALIDATED', object: `${t}.${k}` });
        else if (g !== `${def} NOT VALID`) failures.push({ code: 'CONSTRAINT_INCOMPATIBLE', object: `${t}.${k}`, expected: `${def} NOT VALID`, found: g });
        else deferred.push({ table: t, name: k, def, e });
      }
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

  // ── Pending validation (approved historical exceptions only) ────────────
  if (deferred.length && exFile) {
    const auditReadable = (await c.query(`SELECT to_regclass('${FK_EXCEPTION_AUDIT_TABLE}') IS NOT NULL AS present,
        CASE WHEN to_regclass('${FK_EXCEPTION_AUDIT_TABLE}') IS NULL THEN false
             ELSE has_schema_privilege('tempworks_reconciliation', 'USAGE') AND has_table_privilege('${FK_EXCEPTION_AUDIT_TABLE}', 'SELECT') END AS readable,
        CASE WHEN to_regclass('${FK_EXCEPTION_AUDIT_TABLE}') IS NULL THEN false
             ELSE has_table_privilege('${FK_EXCEPTION_AUDIT_TABLE}', 'INSERT,UPDATE,DELETE,TRUNCATE') OR pg_has_role((SELECT relowner FROM pg_class WHERE oid = to_regclass('${FK_EXCEPTION_AUDIT_TABLE}')), 'USAGE') END AS writable`)).rows[0];
    const runsReadable = auditReadable.readable && (await c.query(`SELECT to_regclass('tempworks_reconciliation.r1_runs') IS NOT NULL AND has_table_privilege('tempworks_reconciliation.r1_runs', 'SELECT') AS ok`)).rows[0].ok;
    for (const d of deferred) {
      const object = `${d.table}.${d.name}`;
      const con = (await c.query(`SELECT obj_description(x.oid, 'pg_constraint') AS comment, pg_has_role(cl.relowner, 'USAGE') AS can_alter
                                    FROM pg_constraint x JOIN pg_class cl ON cl.oid = x.conrelid
                                   WHERE cl.relnamespace = 'public'::regnamespace AND cl.relname = $1 AND x.conname = $2`, [d.table, d.name])).rows[0];
      const comment: string | null = con?.comment ?? null;
      if (!comment || !comment.startsWith(FK_EXCEPTION_COMMENT_PREFIX)) { failures.push({ code: 'CONSTRAINT_EXCEPTION_RECORD_MISSING', object }); continue; }
      let record: FkExceptionRecord;
      try { record = JSON.parse(comment.slice(FK_EXCEPTION_COMMENT_PREFIX.length)); } catch { failures.push({ code: 'CONSTRAINT_EXCEPTION_RECORD_INVALID', object, detail: 'not JSON' }); continue; }
      // The comment must be exactly the canonical form of the record (no extra text, no reordering).
      if (comment !== FK_EXCEPTION_COMMENT_PREFIX + canonicalJson(record)) { failures.push({ code: 'CONSTRAINT_EXCEPTION_RECORD_INVALID', object, detail: 'not canonical' }); continue; }
      const problem = fkRecordProblem(record, d.e, exFile, d.def);
      if (problem) { failures.push({ code: 'CONSTRAINT_EXCEPTION_RECORD_INVALID', object, detail: problem }); continue; }
      // The audit copy must exist, be readable, unresolved and identical; the run it names must be recorded.
      if (!auditReadable.present || !auditReadable.readable || !runsReadable) { failures.push({ code: 'CONSTRAINT_EXCEPTION_AUDIT_UNREADABLE', object, detail: auditReadable.present ? 'no SELECT privilege for this role' : 'audit table missing' }); continue; }
      const audit = (await c.query(`SELECT record, record_sha256 FROM ${FK_EXCEPTION_AUDIT_TABLE} WHERE constraint_name = $1 AND table_name = $2 AND resolved_at IS NULL`, [d.name, d.table])).rows;
      if (audit.length !== 1 || audit[0].record_sha256 !== fkRecordSha256(record) || canonicalJson(audit[0].record) !== canonicalJson(record)) { failures.push({ code: 'CONSTRAINT_EXCEPTION_AUDIT_MISMATCH', object, detail: audit.length === 1 ? 'differs from the constraint record' : `${audit.length} open audit rows` }); continue; }
      const run = (await c.query(`SELECT 1 FROM tempworks_reconciliation.r1_runs WHERE plan_sha256 = $1 AND spec_sha256 = $2`, [record.planSha256, record.specSha256])).rowCount;
      if (!run) { failures.push({ code: 'CONSTRAINT_EXCEPTION_AUDIT_MISMATCH', object, detail: 'no reconciliation run with this plan' }); continue; }
      // Live violations must be a subset of the recorded rows (repaired rows may disappear; nothing may be added or changed).
      const live = (await c.query(fkViolationRowsSql(d.e))).rows as Array<{ h: string; k: string; nt: boolean }>;
      const recorded = new Set(record.rowHashes);
      const unrecorded = live.filter((r) => !recorded.has(r.h)).length;
      if (unrecorded) { failures.push({ code: 'CONSTRAINT_EXCEPTION_EXCEEDED', object, detail: { unrecordedViolations: unrecorded, liveViolations: live.length, recordedViolations: record.rows } }); continue; }
      validationPending.push({
        constraint: d.name, table: d.table, validated: false, approval: record.approval,
        recordedRows: record.rows, liveRows: live.length, recordedMissingKeys: record.missingKeys, liveMissingKeys: new Set(live.map((r) => r.k)).size,
        liveRowsWithoutTenant: live.filter((r) => r.nt).length, setDigest: record.setDigest, planSha256: record.planSha256,
        modifiableByCurrentRole: { constraintAndComment: !!con.can_alter, auditRecord: !!auditReadable.writable },
      });
    }
  }
  const ready = failures.length === 0;
  return { ready, fullyValidated: ready && validationPending.length === 0, failures, validationPending: ready ? validationPending : [], notes };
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
    return await checkSchemaReadiness(c, files.manifest, files.expected, files.fkExceptions);
  } finally {
    await c.query('ROLLBACK').catch(() => undefined);
  }
}

/** Structured, identifier-free description of pending validations for the start-up warning. */
export function summarizePending(r: ReadinessResult): { event: string; count: number; fullyValidated: false; constraints: Array<Record<string, unknown>> } | null {
  if (!r.validationPending.length) return null;
  return {
    event: 'schema.validation-pending', count: r.validationPending.length, fullyValidated: false,
    constraints: r.validationPending.map((p) => ({ constraint: p.constraint, table: p.table, validated: false, approval: p.approval, recordedRows: p.recordedRows, liveRows: p.liveRows, modifiableByCurrentRole: p.modifiableByCurrentRole })),
  };
}

/** One-line, credential-free summary for logs (object names only, never data). */
export function summarizeFailures(r: ReadinessResult, max = 15): string {
  const byCode = new Map<string, string[]>();
  for (const f of r.failures) byCode.set(f.code, [...(byCode.get(f.code) ?? []), f.object]);
  return [...byCode.entries()].map(([code, objs]) => `${code} (${objs.length}): ${objs.slice(0, max).join(', ')}${objs.length > max ? ', …' : ''}`).join('; ');
}
