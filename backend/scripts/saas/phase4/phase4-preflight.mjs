#!/usr/bin/env node
// Phase 4 — READ-ONLY preflight for the three authorized schema changes:
//
//   saas_tw006_contract_termination_document   (TW-006-SCHEMA)
//   saas_bd32_unified_profile_notes            (BD-32 / BD-30 / BD-33)
//   saas_tw005_document_procurement            (TW-005-SCHEMA)
//
//   node scripts/saas/phase4/phase4-preflight.mjs --db=<loopback postgres url> [--out=report.json]
//
// LOCAL / ISOLATED DATABASES ONLY (refuses any non-loopback host). Runs in a
// READ ONLY transaction that is rolled back; it never writes. Output: counts,
// object names and catalog definitions — never row content.
//
// Why a separate preflight: every migration is idempotent ("IF NOT EXISTS")
// so that it also runs on a `prisma db push` base. The other side of that
// property is that an object which already exists UNDER THE EXPECTED NAME
// BUT WITH ANOTHER SHAPE would be kept. The migrations verify most of their
// objects themselves and roll back, but not all of them (see BLOCKER codes
// marked "not detected by the migration itself" in doc 51 §4). This preflight
// checks every object and every row-level precondition, and is a mandatory
// step before any (separately authorized) application of these migrations.
//
// Exit code: 0 = no blockers, 1 = blockers found, 2 = usage / connection.
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(here, '..', '..', '..', 'package.json'));

// ── Expected shapes (exactly what the migrations create) ────────────────────
const COL = (name, type, nullable, udt = null) => ({ name, type, nullable, udt });
export const EXPECTED = {
  TW006: {
    table: 'employment_contracts',
    columns: [COL('terminationDocumentId', 'text', true)],
    indexes: { employment_contracts_terminationDocumentId_key: { unique: true, using: 'btree ("terminationDocumentId")' } },
    constraints: {
      employment_contracts_terminationDocumentId_fkey: 'FOREIGN KEY ("terminationDocumentId") REFERENCES documents(id) ON UPDATE CASCADE ON DELETE SET NULL',
      employment_contracts_termination_not_contract_doc_chk: 'CHECK ((("terminationDocumentId" IS NULL) OR ("documentId" IS NULL) OR ("terminationDocumentId" <> "documentId")))',
    },
  },
  BD32: {
    table: 'profile_notes',
    columns: [
      COL('deletedById', 'text', true), COL('isPrivate', 'boolean', false), COL('sourceType', 'text', false),
      COL('sourceStageNoteId', 'text', true), COL('workflowAssignmentId', 'text', true), COL('workflowProgressId', 'text', true),
      COL('workflowStageId', 'text', true), COL('workflowStageName', 'text', true),
      COL('originalOwnerType', 'USER-DEFINED', true, 'ProfileNoteOwner'), COL('originalOwnerId', 'text', true),
    ],
    extraTables: { profile_note_attachments: [COL('deletedAt', 'timestamp without time zone', true), COL('deletedById', 'text', true)] },
    indexes: {
      profile_notes_sourceStageNoteId_key: { unique: true, using: 'btree ("sourceStageNoteId")' },
      profile_notes_workflowProgressId_idx: { unique: false, using: 'btree ("workflowProgressId")' },
      profile_notes_originalOwnerType_originalOwnerId_idx: { unique: false, using: 'btree ("originalOwnerType", "originalOwnerId")' },
    },
    constraints: {
      profile_notes_source_type_chk: `CHECK (("sourceType" = ANY (ARRAY['PROFILE'::text, 'WORKFLOW_STAGE'::text])))`,
      profile_notes_stage_source_chk: `CHECK ((("sourceType" <> 'WORKFLOW_STAGE'::text) OR ("workflowProgressId" IS NOT NULL)))`,
      profile_notes_original_owner_chk: 'CHECK ((("originalOwnerType" IS NULL) = ("originalOwnerId" IS NULL)))',
    },
  },
  TW005: {
    table: 'document_procurements',
    columns: [
      COL('id', 'text', false), COL('tenantId', 'text', false), COL('ownerType', 'USER-DEFINED', false, 'EntityType'),
      COL('ownerId', 'text', false), COL('documentTypeId', 'text', false),
      COL('status', 'USER-DEFINED', false, 'DocumentProcurementStatus'), COL('note', 'text', true),
      COL('createdById', 'text', false), COL('updatedById', 'text', true),
      COL('createdAt', 'timestamp without time zone', false), COL('updatedAt', 'timestamp without time zone', false),
    ],
    indexes: {
      document_procurements_pkey: { unique: true, using: 'btree (id)' },
      document_procurements_ownerType_ownerId_documentTypeId_key: { unique: true, using: 'btree ("ownerType", "ownerId", "documentTypeId")' },
      document_procurements_tenantId_idx: { unique: false, using: 'btree ("tenantId")' },
    },
    constraints: {
      document_procurements_pkey: 'PRIMARY KEY (id)',
      document_procurements_documentTypeId_fkey: 'FOREIGN KEY ("documentTypeId") REFERENCES document_types(id) ON UPDATE CASCADE ON DELETE RESTRICT',
      document_procurements_owner_type_chk: `CHECK (("ownerType" = ANY (ARRAY['APPLICANT'::"EntityType", 'EMPLOYEE'::"EntityType"])))`,
    },
    enum: ['REQUESTED', 'APPLIED', 'IN_PROGRESS', 'RECEIVED', 'CANCELLED'],
  },
};
// DocumentStatus must stay exactly as it is (procurement states are not document states).
export const DOCUMENT_STATUS = ['PENDING', 'VERIFIED', 'REJECTED', 'EXPIRED', 'EXPIRING_SOON'];

const one = async (c, sql, p = []) => (await c.query(sql, p)).rows[0];
const all = async (c, sql, p = []) => (await c.query(sql, p)).rows;
const tableExists = async (c, t) => (await one(c, `SELECT to_regclass($1) IS NOT NULL AS x`, [`"${t}"`])).x;
const enumLabels = async (c, name) => (await all(c, `SELECT e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = $1 ORDER BY e.enumsortorder`, [name])).map((r) => r.enumlabel);
const typeExists = async (c, name) => (await one(c, `SELECT count(*)::int n FROM pg_type WHERE typname = $1`, [name])).n > 0;

async function columnBlockers(c, table, cols, code, out) {
  const rows = await all(c, `SELECT column_name, data_type, udt_name, is_nullable FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1`, [table]);
  const byName = new Map(rows.map((r) => [r.column_name, r]));
  for (const e of cols) {
    const r = byName.get(e.name);
    if (!r) continue; // absent: the migration creates it
    const ok = r.data_type === e.type && (r.is_nullable === 'YES') === e.nullable && (!e.udt || r.udt_name === e.udt);
    if (!ok) out.push({ code, object: `${table}.${e.name}`, found: `${r.data_type}${r.udt_name && r.data_type === 'USER-DEFINED' ? `(${r.udt_name})` : ''} ${r.is_nullable === 'YES' ? 'NULL' : 'NOT NULL'}`, expected: `${e.type}${e.udt ? `(${e.udt})` : ''} ${e.nullable ? 'NULL' : 'NOT NULL'}` });
  }
  return byName;
}
async function indexBlockers(c, table, indexes, out) {
  for (const [name, e] of Object.entries(indexes)) {
    const r = await one(c, `SELECT i.indexdef, x.indisunique AS u, ic.relname AS onrel FROM pg_indexes i JOIN pg_class ic ON ic.relname = i.indexname JOIN pg_index x ON x.indexrelid = ic.oid
                             WHERE i.schemaname = current_schema() AND i.indexname = $1`, [name]);
    if (!r) continue;
    const using = r.indexdef.replace(/^.* USING /, '');
    const onTable = new RegExp(` ON (\\w+\\.)?"?${table}"? USING `).test(r.indexdef);
    if (!onTable || r.u !== e.unique || using !== e.using) out.push({ code: 'INDEX_NAME_TAKEN_WITH_OTHER_DEFINITION', object: name, found: r.indexdef.replace(/ ON \w+\./, ' ON '), expected: `${e.unique ? 'UNIQUE ' : ''}${table} USING ${e.using}` });
  }
}
async function constraintBlockers(c, table, constraints, out) {
  for (const [name, def] of Object.entries(constraints)) {
    const rows = await all(c, `SELECT conrelid::regclass::text AS rel, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = $1`, [name]);
    for (const r of rows) {
      if (r.rel.replace(/^.*\./, '').replace(/"/g, '') !== table || r.def !== def) out.push({ code: 'CONSTRAINT_NAME_TAKEN_WITH_OTHER_DEFINITION', object: name, found: `${r.rel}: ${r.def}`, expected: `${table}: ${def}` });
    }
  }
}

async function tw006(c) {
  const E = EXPECTED.TW006; const blockers = []; const attention = [];
  for (const t of ['employment_contracts', 'documents']) if (!(await tableExists(c, t))) blockers.push({ code: 'TABLE_MISSING', object: t });
  if (blockers.length) return { blockers, attention, counts: {} };
  const cols = await columnBlockers(c, E.table, E.columns, 'COLUMN_EXISTS_WITH_OTHER_SHAPE', blockers);
  await indexBlockers(c, E.table, E.indexes, blockers);
  await constraintBlockers(c, E.table, E.constraints, blockers);
  const counts = { contracts: (await one(c, `SELECT count(*)::int n FROM employment_contracts`)).n, columnPresent: cols.has('terminationDocumentId') };
  if (cols.get('terminationDocumentId')?.data_type === 'text') {
    const r = await one(c, `SELECT
        count(*) FILTER (WHERE "terminationDocumentId" IS NOT NULL)::int linked,
        (SELECT count(*)::int FROM (SELECT 1 FROM employment_contracts WHERE "terminationDocumentId" IS NOT NULL GROUP BY "terminationDocumentId" HAVING count(*) > 1) d) duplicate_groups,
        count(*) FILTER (WHERE "terminationDocumentId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM documents d WHERE d.id = "terminationDocumentId"))::int dangling,
        count(*) FILTER (WHERE "terminationDocumentId" IS NOT NULL AND "terminationDocumentId" = "documentId")::int same_as_contract_document
      FROM employment_contracts`);
    counts.linked = r.linked;
    if (r.duplicate_groups) blockers.push({ code: 'DUPLICATE_TERMINATION_LINK', count: r.duplicate_groups });
    if (r.dangling) blockers.push({ code: 'DANGLING_TERMINATION_LINK', count: r.dangling });
    if (r.same_as_contract_document) blockers.push({ code: 'TERMINATION_EQUALS_CONTRACT_DOCUMENT', count: r.same_as_contract_document });
  }
  return { blockers, attention, counts };
}

async function bd32(c) {
  const E = EXPECTED.BD32; const blockers = []; const attention = [];
  for (const t of ['profile_notes', 'profile_note_attachments']) if (!(await tableExists(c, t))) blockers.push({ code: 'TABLE_MISSING', object: t });
  if (!(await typeExists(c, 'ProfileNoteOwner'))) blockers.push({ code: 'TYPE_MISSING', object: 'ProfileNoteOwner' });
  if (blockers.length) return { blockers, attention, counts: {} };
  const cols = await columnBlockers(c, E.table, E.columns, 'COLUMN_EXISTS_WITH_OTHER_SHAPE', blockers);
  for (const [t, list] of Object.entries(E.extraTables)) await columnBlockers(c, t, list, 'COLUMN_EXISTS_WITH_OTHER_SHAPE', blockers);
  await indexBlockers(c, E.table, E.indexes, blockers);
  await constraintBlockers(c, E.table, E.constraints, blockers);
  const counts = {
    profileNotes: (await one(c, `SELECT count(*)::int n FROM profile_notes`)).n,
    profileNotesDeleted: (await one(c, `SELECT count(*)::int n FROM profile_notes WHERE "deletedAt" IS NOT NULL`)).n,
    stageNotes: (await tableExists(c, 'candidate_stage_notes')) ? (await one(c, `SELECT count(*)::int n FROM candidate_stage_notes`)).n : null,
  };
  const has = (n) => cols.has(n) && !blockers.some((b) => b.object === `profile_notes.${n}`);
  if (has('sourceStageNoteId')) {
    const d = (await one(c, `SELECT count(*)::int n FROM (SELECT 1 FROM profile_notes WHERE "sourceStageNoteId" IS NOT NULL GROUP BY "sourceStageNoteId" HAVING count(*) > 1) d`)).n;
    if (d) blockers.push({ code: 'DUPLICATE_STAGE_NOTE_PROVENANCE', count: d });
  }
  if (has('sourceType')) {
    const n = (await one(c, `SELECT count(*)::int n FROM profile_notes WHERE "sourceType" NOT IN ('PROFILE', 'WORKFLOW_STAGE')`)).n;
    if (n) blockers.push({ code: 'UNKNOWN_SOURCE_TYPE', count: n });
    if (has('workflowProgressId')) {
      const m = (await one(c, `SELECT count(*)::int n FROM profile_notes WHERE "sourceType" = 'WORKFLOW_STAGE' AND "workflowProgressId" IS NULL`)).n;
      if (m) blockers.push({ code: 'STAGE_NOTE_WITHOUT_PROGRESS', count: m });
    }
  }
  if (has('originalOwnerType') && has('originalOwnerId')) {
    const n = (await one(c, `SELECT count(*)::int n FROM profile_notes WHERE ("originalOwnerType" IS NULL) <> ("originalOwnerId" IS NULL)`)).n;
    if (n) blockers.push({ code: 'ORIGINAL_OWNER_HALF_SET', count: n });
  }
  if (counts.stageNotes) attention.push({ code: 'STAGE_NOTES_NOT_YET_UNIFIED', count: counts.stageNotes, note: 'carried over only by the separate, reviewed backfill (scripts/saas/notes/stage-notes-backfill.mjs); never at start-up' });
  return { blockers, attention, counts };
}

async function tw005(c) {
  const E = EXPECTED.TW005; const blockers = []; const attention = [];
  for (const t of ['document_types']) if (!(await tableExists(c, t))) blockers.push({ code: 'TABLE_MISSING', object: t });
  const ds = await enumLabels(c, 'DocumentStatus');
  if (JSON.stringify(ds) !== JSON.stringify(DOCUMENT_STATUS)) blockers.push({ code: 'DOCUMENT_STATUS_CHANGED', found: ds, expected: DOCUMENT_STATUS });
  const et = await enumLabels(c, 'EntityType');
  if (!et.includes('APPLICANT') || !et.includes('EMPLOYEE')) blockers.push({ code: 'ENTITY_TYPE_INCOMPLETE', found: et });
  const ps = await enumLabels(c, 'DocumentProcurementStatus');
  if (ps.length && JSON.stringify(ps) !== JSON.stringify(E.enum)) blockers.push({ code: 'ENUM_EXISTS_WITH_OTHER_VALUES', object: 'DocumentProcurementStatus', found: ps, expected: E.enum });
  const exists = await tableExists(c, E.table);
  const counts = { tableExists: exists, enumExists: ps.length > 0, rows: 0 };
  if (!exists) {
    for (const n of [...Object.keys(E.indexes), ...Object.keys(E.constraints)]) {
      const r = await one(c, `SELECT (SELECT count(*)::int FROM pg_class WHERE relname = $1) + (SELECT count(*)::int FROM pg_constraint WHERE conname = $1) AS n`, [n]);
      if (r.n) blockers.push({ code: 'NAME_TAKEN_BY_ANOTHER_OBJECT', object: n });
    }
    return { blockers, attention, counts };
  }
  const cols = await columnBlockers(c, E.table, E.columns, 'COLUMN_EXISTS_WITH_OTHER_SHAPE', blockers);
  for (const e of E.columns) if (!cols.has(e.name)) blockers.push({ code: 'TABLE_EXISTS_WITHOUT_COLUMN', object: `${E.table}.${e.name}` });
  const extra = [...cols.keys()].filter((n) => !E.columns.some((e) => e.name === n));
  if (extra.length) blockers.push({ code: 'TABLE_EXISTS_WITH_EXTRA_COLUMNS', object: E.table, found: extra });
  await indexBlockers(c, E.table, E.indexes, blockers);
  await constraintBlockers(c, E.table, E.constraints, blockers);
  counts.rows = (await one(c, `SELECT count(*)::int n FROM document_procurements`)).n;
  if (!blockers.some((b) => b.code === 'COLUMN_EXISTS_WITH_OTHER_SHAPE' || b.code === 'TABLE_EXISTS_WITHOUT_COLUMN')) {
    const r = await one(c, `SELECT
        (SELECT count(*)::int FROM (SELECT 1 FROM document_procurements GROUP BY "ownerType", "ownerId", "documentTypeId" HAVING count(*) > 1) d) dup,
        count(*) FILTER (WHERE "ownerType"::text NOT IN ('APPLICANT', 'EMPLOYEE'))::int bad_owner,
        count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM document_types t WHERE t.id = "documentTypeId"))::int dangling
      FROM document_procurements`);
    if (r.dup) blockers.push({ code: 'DUPLICATE_PROCUREMENT_ROWS', count: r.dup });
    if (r.bad_owner) blockers.push({ code: 'PROCUREMENT_OWNER_TYPE_INVALID', count: r.bad_owner });
    if (r.dangling) blockers.push({ code: 'PROCUREMENT_DOCUMENT_TYPE_MISSING', count: r.dangling });
  }
  if (counts.rows) attention.push({ code: 'PROCUREMENT_ROWS_PRESENT', count: counts.rows });
  return { blockers, attention, counts };
}

/**
 * Read-only. The caller owns the connection; nothing is written.
 * `inTransaction`: the caller already holds a transaction (the guarded
 * executor's in-transaction re-check, Phase 7A L-2, with the tables locked);
 * the checks then run inside a savepoint that is rolled back.
 */
export async function runPreflight(c, { inTransaction = false } = {}) {
  await c.query(inTransaction ? 'SAVEPOINT phase4_preflight' : 'BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    const migrations = {
      saas_tw006_contract_termination_document: await tw006(c),
      saas_bd32_unified_profile_notes: await bd32(c),
      saas_tw005_document_procurement: await tw005(c),
    };
    for (const m of Object.values(migrations)) m.wouldSucceed = m.blockers.length === 0;
    return { generatedAt: new Date().toISOString(), migrations, allClear: Object.values(migrations).every((m) => m.wouldSucceed) };
  } finally { await c.query(inTransaction ? 'ROLLBACK TO SAVEPOINT phase4_preflight' : 'ROLLBACK'); }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
  const DB = arg('db');
  if (!DB) { console.error('usage: phase4-preflight.mjs --db=<loopback postgres url> [--out=file.json]'); process.exit(2); }
  if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(new URL(DB).hostname)) { console.error('refusing: only a loopback (local, isolated) database is allowed'); process.exit(2); }
  const { Client } = require('pg');
  const c = new Client({ connectionString: DB });
  await c.connect();
  try {
    const r = await runPreflight(c);
    const json = JSON.stringify(r, null, 2);
    if (arg('out')) writeFileSync(arg('out'), json);
    console.log(json);
    process.exitCode = r.allClear ? 0 : 1;
  } finally { await c.end(); }
}
