/**
 * Phase 4 (BD-32 / BD-33) — carry historical workflow stage notes
 * (candidate_stage_notes) into the unified profile_notes store inside the
 * caller's transaction, for ONE candidate or ONE assignment. The same
 * mapping as scripts/saas/notes/stage-notes-backfill.mjs (INSERT_SQL):
 * content, author, timestamps, soft-delete mark, privacy, the AUTHORITATIVE
 * tenant (Phase 5, REV-062: every attribution — assignment, workflow
 * definition, candidate, its agency, the converted employee and its agency —
 * must name one tenant; see note-attribution.ts), assignment / progress /
 * stage ids and the stage name are kept; each stage note becomes at most one profile note
 * (UNIQUE sourceStageNoteId, ON CONFLICT DO NOTHING); the source row is never
 * changed. A candidate already converted to an employee gets the note on the
 * employee, with the candidate kept as the original owner.
 *
 * Stage notes without an existing author cannot be carried (a profile note
 * requires an author; none is invented): they are returned as `authorless`
 * and stay in the legacy table, where the readers still show them.
 * Stage notes with CONFLICTING attribution are never carried (REV-062):
 * they are returned as `conflicting`, stay unchanged in the legacy table,
 * are hidden by every reader, and are listed by the read-only
 * reconciliation report (scripts/saas/notes/note-attribution-report.sql)
 * for a separately approved remediation (BD-09).
 */
import { isAoProjection } from '../ao/legacy-fields';
import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { authoritativeSql, consistentSql, stageNoteAttributionValues } from './note-attribution';

export async function carryOverStageNotes(
  tx: any, by: { candidateId: string } | { assignmentId: string },
): Promise<{ carried: number; authorless: number; conflicting: number }> {
  const attr = stageNoteAttributionValues('a');
  const filter = 'candidateId' in by
    ? Prisma.sql`a."candidateId" = ${by.candidateId}`
    : Prisma.sql`a."id" = ${by.assignmentId}`;
  // Serialise with a concurrent soft delete of the same stage notes.
  const projection = isAoProjection(tx);
  const locked = await tx.$queryRaw(Prisma.sql`
    SELECT n."id", n."isPrivate" FROM "candidate_stage_notes" n
      JOIN "candidate_stage_progress" p ON p."id" = n."progressId"
      JOIN "candidate_workflow_assignments" a ON a."id" = p."assignmentId"
     WHERE ${filter} FOR UPDATE OF n`);
  // Never allow a cascade to erase a private note or copy it into the public store.
  if (projection && locked.some((row: { isPrivate: boolean }) => row.isPrivate !== false)) {
    throw new ConflictException('AO_PRIVATE_STAGE_NOTE');
  }
  const carried: number = await tx.$executeRaw(Prisma.sql`
    INSERT INTO "profile_notes" ("id", "ownerType", "ownerId", "text", "category", "priority", "status", "tenantId",
      "createdById", "createdAt", "updatedAt", "deletedAt", ${projection ? Prisma.empty : Prisma.sql`"isPrivate",`} "sourceType", "sourceStageNoteId",
      "workflowAssignmentId", "workflowProgressId", "workflowStageId", "workflowStageName", "originalOwnerType", "originalOwnerId")
    SELECT gen_random_uuid()::text,
           CASE WHEN e."id" IS NOT NULL THEN 'EMPLOYEE' ELSE 'CANDIDATE' END::"ProfileNoteOwner",
           COALESCE(e."id", a."candidateId"),
           n."content", 'GENERAL', 'MEDIUM', 'OPEN',
           ${authoritativeSql(attr)},
           n."authorId", n."createdAt", n."updatedAt", n."deletedAt", ${projection ? Prisma.empty : Prisma.sql`n."isPrivate",`} 'WORKFLOW_STAGE', n."id",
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
     WHERE ${filter} AND ${consistentSql(attr)}
    ON CONFLICT ("sourceStageNoteId") DO NOTHING`);
  const rest: Array<{ n: number }> = await tx.$queryRaw(Prisma.sql`
    SELECT count(*)::int AS n FROM "candidate_stage_notes" n
      JOIN "candidate_stage_progress" p ON p."id" = n."progressId"
      JOIN "candidate_workflow_assignments" a ON a."id" = p."assignmentId"
      LEFT JOIN "users" u ON u."id" = n."authorId"
     WHERE ${filter} AND u."id" IS NULL`);
  const conflicts: Array<{ n: number }> = await tx.$queryRaw(Prisma.sql`
    SELECT count(*)::int AS n FROM "candidate_stage_notes" n
      JOIN "candidate_stage_progress" p ON p."id" = n."progressId"
      JOIN "candidate_workflow_assignments" a ON a."id" = p."assignmentId"
     WHERE ${filter} AND NOT ${consistentSql(attr)}
       AND NOT EXISTS (SELECT 1 FROM "profile_notes" c WHERE c."sourceStageNoteId" = n."id")`);
  return { carried: Number(carried), authorless: Number(rest[0]?.n ?? 0), conflicting: Number(conflicts[0]?.n ?? 0) };
}
