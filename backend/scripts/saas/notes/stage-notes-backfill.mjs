#!/usr/bin/env node
// Phase 4 (BD-32) — carry the historical workflow stage notes
// (candidate_stage_notes) into the unified profile_notes store.
//
//   node scripts/saas/notes/stage-notes-backfill.mjs --db=<postgres url> [--apply] [--out=report.json]
//
// LOCAL / ISOLATED SYNTHETIC DATABASES ONLY. Production backfills are not
// authorized: the script refuses any non-loopback host. Without --apply it
// only reports (read-only transaction, rolled back).
//
// Rules:
//   * candidate_stage_notes is never changed or deleted (the source stays).
//   * Each stage note becomes at most ONE profile note: profile_notes
//     ."sourceStageNoteId" is UNIQUE and the insert is ON CONFLICT DO
//     NOTHING, so a re-run inserts nothing (idempotent) and the application's
//     union view never shows a note twice.
//   * Preserved: content, author, createdAt, updatedAt, soft-delete mark,
//     privacy, the AUTHORITATIVE tenant, the workflow assignment / progress /
//     stage ids and the stage name.
//   * Phase 5 (REV-062): the tenant is no longer a COALESCE. Every
//     attribution — the assignment, its workflow definition (a NULL-tenant
//     workflow is a global template and carries none), the candidate, its
//     agency, the employee it was converted into and that employee's agency —
//     must name ONE tenant (the same rule as src/profile-notes/
//     note-attribution.ts). A stage note with conflicting attribution is NOT
//     carried: it is reported (conflicting ids), stays unchanged in the legacy
//     table and is hidden by every reader; remediation is BD-09 (pending).
//   * Owner: the candidate (ownerType CANDIDATE). When the candidate was
//     already converted to an existing employee, the note goes to that
//     employee and the candidate is kept as the original owner (BD-33).
//   * Not migratable (reported, left in the legacy table and still shown by
//     the union view): stage notes without an existing author (profile notes
//     require an author; no author is ever invented).
// Output: counts and ids only — never note text.
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(here, '..', '..', '..', 'package.json'));
const { Client } = require('pg');

const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const DB = arg('db');
const APPLY = process.argv.includes('--apply');
const OUT = arg('out');
if (!DB) { console.error('usage: stage-notes-backfill.mjs --db=<loopback postgres url> [--apply] [--out=file.json]'); process.exit(2); }
const host = new URL(DB).hostname;
if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host)) { console.error('refusing: only a loopback (local, isolated) database is allowed'); process.exit(2); }

// Mirrors stageNoteAttributionValues('a') in src/profile-notes/note-attribution.ts.
export const ATTR_VALUES = `(VALUES
      (a."tenantId"),
      ((SELECT w."tenantId" FROM "workflows" w WHERE w."id" = a."workflowId")),
      ((SELECT x."tenantId" FROM "applicants" x WHERE x."id" = a."candidateId")),
      ((SELECT g."tenantId" FROM "applicants" x JOIN "agencies" g ON g."id" = x."agencyId" WHERE x."id" = a."candidateId")),
      ((SELECT e."tenantId" FROM "applicants" x JOIN "employees" e ON e."id" = x."convertedToEmployeeId" WHERE x."id" = a."candidateId")),
      ((SELECT g."tenantId" FROM "applicants" x JOIN "employees" e ON e."id" = x."convertedToEmployeeId" JOIN "agencies" g ON g."id" = e."agencyId" WHERE x."id" = a."candidateId"))
    ) AS attr(t)`;
export const CONSISTENT_SQL = `((SELECT count(DISTINCT attr.t) FROM ${ATTR_VALUES}) <= 1)`;
export const AUTHORITATIVE_SQL = `(SELECT min(attr.t) FROM ${ATTR_VALUES})`;

export const CANDIDATES_SQL = `
  SELECT n."id" AS stage_note_id, n."authorId" AS author_id, n."deletedAt" IS NOT NULL AS deleted,
         (u."id" IS NOT NULL) AS author_exists,
         ${AUTHORITATIVE_SQL} AS tenant_id,
         ${CONSISTENT_SQL} AS consistent,
         (e."id" IS NOT NULL) AS converted,
         (pn."id" IS NOT NULL) AS already_migrated
    FROM "candidate_stage_notes" n
    JOIN "candidate_stage_progress" p ON p."id" = n."progressId"
    JOIN "candidate_workflow_assignments" a ON a."id" = p."assignmentId"
    LEFT JOIN "applicants" ap ON ap."id" = a."candidateId"
    LEFT JOIN "employees" e ON e."id" = ap."convertedToEmployeeId"
    LEFT JOIN "users" u ON u."id" = n."authorId"
    LEFT JOIN "profile_notes" pn ON pn."sourceStageNoteId" = n."id"`;

export const INSERT_SQL = `
  INSERT INTO "profile_notes" ("id", "ownerType", "ownerId", "text", "category", "priority", "status", "tenantId",
    "createdById", "createdAt", "updatedAt", "deletedAt", "isPrivate", "sourceType", "sourceStageNoteId",
    "workflowAssignmentId", "workflowProgressId", "workflowStageId", "workflowStageName", "originalOwnerType", "originalOwnerId")
  SELECT gen_random_uuid()::text,
         CASE WHEN e."id" IS NOT NULL THEN 'EMPLOYEE' ELSE 'CANDIDATE' END::"ProfileNoteOwner",
         COALESCE(e."id", a."candidateId"),
         n."content", 'GENERAL', 'MEDIUM', 'OPEN',
         ${AUTHORITATIVE_SQL},
         n."authorId", n."createdAt", n."updatedAt", n."deletedAt", n."isPrivate", 'WORKFLOW_STAGE', n."id",
         a."id", p."id", p."stageId", s."name",
         CASE WHEN e."id" IS NOT NULL THEN 'CANDIDATE'::"ProfileNoteOwner" END,
         CASE WHEN e."id" IS NOT NULL THEN a."candidateId" END
    FROM "candidate_stage_notes" n
    JOIN "candidate_stage_progress" p ON p."id" = n."progressId"
    JOIN "candidate_workflow_assignments" a ON a."id" = p."assignmentId"
    JOIN "users" u ON u."id" = n."authorId"
    LEFT JOIN "applicants" ap ON ap."id" = a."candidateId"
    LEFT JOIN "employees" e ON e."id" = ap."convertedToEmployeeId"
    LEFT JOIN "workflow_stages" s ON s."id" = p."stageId"
   WHERE ${CONSISTENT_SQL}
  ON CONFLICT ("sourceStageNoteId") DO NOTHING`;

async function report(c) {
  const rows = (await c.query(CANDIDATES_SQL)).rows;
  const counts = {
    stageNotes: rows.length,
    softDeleted: rows.filter((r) => r.deleted).length,
    alreadyMigrated: rows.filter((r) => r.already_migrated).length,
    toMigrate: rows.filter((r) => !r.already_migrated && r.author_exists && r.consistent).length,
    toEmployeeOwner: rows.filter((r) => !r.already_migrated && r.author_exists && r.consistent && r.converted).length,
    notMigratableNoAuthor: rows.filter((r) => !r.author_exists).length,
    notMigratableConflicting: rows.filter((r) => !r.already_migrated && !r.consistent).length,
    tenantUnresolved: rows.filter((r) => r.consistent && !r.tenant_id).length,
  };
  const notMigratable = rows.filter((r) => !r.author_exists).map((r) => r.stage_note_id);
  const conflicting = rows.filter((r) => !r.already_migrated && !r.consistent).map((r) => r.stage_note_id);
  const profileNotes = (await c.query(`SELECT count(*)::int n, count(*) FILTER (WHERE "sourceType" = 'WORKFLOW_STAGE')::int stage FROM "profile_notes"`)).rows[0];
  const dup = (await c.query(`SELECT count(*)::int n FROM (SELECT "sourceStageNoteId" FROM "profile_notes" WHERE "sourceStageNoteId" IS NOT NULL GROUP BY 1 HAVING count(*) > 1) d`)).rows[0].n;
  return { counts, notMigratable, conflicting, profileNotes, duplicateProvenance: dup };
}

const c = new Client({ connectionString: DB });
await c.connect();
const out = { mode: APPLY ? 'apply' : 'dry-run', at: new Date().toISOString() };
try {
  // Preflight: the unified columns must exist (migration saas_bd32_unified_profile_notes).
  const cols = (await c.query(`SELECT count(*)::int n FROM information_schema.columns WHERE table_name = 'profile_notes' AND column_name IN ('sourceStageNoteId','isPrivate','sourceType')`)).rows[0].n;
  if (cols !== 3) throw new Error('preflight: migration saas_bd32_unified_profile_notes is not applied');
  const idx = (await c.query(`SELECT count(*)::int n FROM pg_indexes WHERE tablename = 'profile_notes' AND indexname = 'profile_notes_sourceStageNoteId_key' AND indexdef LIKE 'CREATE UNIQUE INDEX%'`)).rows[0].n;
  if (idx !== 1) throw new Error('preflight: unique provenance index missing; refusing (duplicates would be possible)');
  await c.query(APPLY ? 'BEGIN' : 'BEGIN TRANSACTION READ ONLY');
  out.before = await report(c);
  if (APPLY) {
    // Concurrent application writes to candidate_stage_notes (a soft delete
    // racing the copy) wait until this transaction ends, so a note deleted
    // during the run can never be copied as live.
    await c.query('LOCK TABLE "candidate_stage_notes" IN SHARE MODE');
    const sourceBefore = (await c.query(`SELECT count(*)::int n, md5(string_agg("id" || coalesce("content",'') || coalesce("deletedAt"::text,''), '|' ORDER BY "id")) h FROM "candidate_stage_notes"`)).rows[0];
    const r = await c.query(INSERT_SQL);
    out.inserted = r.rowCount;
    out.after = await report(c);
    const sourceAfter = (await c.query(`SELECT count(*)::int n, md5(string_agg("id" || coalesce("content",'') || coalesce("deletedAt"::text,''), '|' ORDER BY "id")) h FROM "candidate_stage_notes"`)).rows[0];
    out.sourceUnchanged = sourceBefore.n === sourceAfter.n && sourceBefore.h === sourceAfter.h;
    if (!out.sourceUnchanged || out.after.duplicateProvenance !== 0) throw new Error('postcondition failed; rolled back');
    await c.query('COMMIT');
  } else {
    await c.query('ROLLBACK');
  }
} catch (e) {
  await c.query('ROLLBACK').catch(() => {});
  out.error = e.message;
  process.exitCode = 1;
} finally {
  await c.end();
}
const json = JSON.stringify(out, null, 2);
if (OUT) writeFileSync(OUT, json);
console.log(json);
