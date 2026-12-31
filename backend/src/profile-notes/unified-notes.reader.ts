/**
 * Phase 4 (BD-30 / BD-32) — the ONE batched reader of a candidate's notes for
 * workflow read paths (the board, the stage-detail view, a candidate's
 * assignments and the board's "View All").
 *
 * Sources, in one query:
 *   * profile_notes owned by the candidate (owner type APPLICANT or CANDIDATE):
 *     workflow stage notes (sourceType WORKFLOW_STAGE, written by the
 *     pipeline since Phase 4 or carried over by the stage-note backfill) and
 *     — only when the caller holds `applicants:read` — the candidate's
 *     profile notes (sourceType PROFILE);
 *   * historical candidate_stage_notes that have NOT been carried over yet
 *     (no profile_notes row names them in sourceStageNoteId), so a
 *     carried-over note is returned exactly once.
 *
 * Tenant scope and note permissions are applied INSIDE the query, before
 * the per-candidate limit (BD-30): a note is a candidate's only when the
 * candidate is in the caller's scope (the caller passes ids it already
 * scoped) AND every tenant attribution of the note names the scope tenant
 * (Phase 5, REV-061 / REV-062: note-attribution.ts — a COALESCE of the
 * attributions is not proof of ownership; a conflicting note is excluded);
 * private notes are kept only for their author and System Admins of the
 * note's owning tenant (note-access.policy.ts). Soft-deleted notes are
 * never returned. Chronological order: newest first, ties by id.
 */
import { Prisma } from '@prisma/client';
import { mayModifyNote } from './note-access.policy';
import { attributedToSql, authoritativeSql, profileNoteAttributionValues, stageNoteAttributionValues } from './note-attribution';
import { isAoProjection } from '../ao/legacy-fields';

export interface NoteReaderPrincipal {
  /** The caller's user id (privacy). */
  userId: string | null;
  /** Tenants in which the caller is a note administrator (noteAdminTenants). */
  adminTenants: readonly string[];
  /** Scope tenant; null = platform scope (every tenant the caller passed ids for). */
  tenantId: string | null;
  /** Caller may read candidate profile notes (`applicants:read`). */
  includeProfileNotes: boolean;
}

export interface UnifiedCandidateNote {
  id: string;
  candidateId: string;
  progressId: string | null;
  stageId: string | null;
  stageName: string | null;
  content: string;
  isPrivate: boolean;
  authorId: string | null;
  author: { id: string; firstName: string; lastName: string } | null;
  createdAt: Date;
  updatedAt: Date;
  sourceType: 'PROFILE' | 'WORKFLOW_STAGE';
  legacyStageNote: boolean;
  tenantId: string | null;
  editable: boolean;
}

type By = { candidateIds: string[] } | { progressIds: string[] };

/**
 * Notes grouped by candidate (or by progress), newest first. `limit` caps
 * each group AFTER the scope and privacy filters; `null` returns every
 * readable note. `totals` gives the full readable count per group.
 */
export async function readCandidateNotes(
  db: any, by: By, who: NoteReaderPrincipal, limit: number | null,
): Promise<{ groups: Map<string, UnifiedCandidateNote[]>; totals: Map<string, number> }> {
  const groups = new Map<string, UnifiedCandidateNote[]>();
  const totals = new Map<string, number>();
  const byCandidate = 'candidateIds' in by;
  const ids = byCandidate ? by.candidateIds : by.progressIds;
  if (!ids.length) return { groups, totals };

  const caller = who.userId ?? '';
  const admin = [...who.adminTenants];
  const tenant = who.tenantId;

  const pnScope = byCandidate
    ? Prisma.sql`pn."ownerType" IN ('APPLICANT', 'CANDIDATE') AND pn."ownerId" = ANY(${ids}::text[])`
    : Prisma.sql`pn."ownerType" IN ('APPLICANT', 'CANDIDATE') AND pn."workflowProgressId" = ANY(${ids}::text[])`;
  const snScope = byCandidate
    ? Prisma.sql`a."candidateId" = ANY(${ids}::text[])`
    : Prisma.sql`sn."progressId" = ANY(${ids}::text[])`;
  const pnTenant = Prisma.sql`AND ${attributedToSql(profileNoteAttributionValues('pn'), tenant)}`;
  const snAttr = stageNoteAttributionValues('a');
  const snTenant = Prisma.sql`AND ${attributedToSql(snAttr, tenant)}`;
  const kinds = who.includeProfileNotes ? Prisma.empty : Prisma.sql`AND pn."sourceType" = 'WORKFLOW_STAGE'`;
  const lim = limit === null ? Prisma.empty : Prisma.sql`WHERE x."rn" <= ${limit}`;
  const key = byCandidate ? Prisma.sql`n."candidateId"` : Prisma.sql`n."progressId"`;

  // The AO production schema has no profile_notes."isPrivate": every row
  // there is public, and private notes live in the additive table
  // private_profile_notes (author, or tenant note administrators when the
  // visibility allows it). The ordinary schema keeps its column.
  const ao = isAoProjection(db);
  const pnPrivate = ao ? Prisma.sql`false AS "isPrivate"` : Prisma.sql`pn."isPrivate"`;
  const pnVisible = ao
    ? Prisma.empty
    : Prisma.sql`AND (pn."isPrivate" = false OR pn."createdById" = ${caller} OR pn."tenantId" = ANY(${admin}::text[]))`;
  const ppScope = byCandidate
    ? Prisma.sql`pp."ownerType" IN ('APPLICANT', 'CANDIDATE') AND pp."ownerId" = ANY(${ids}::text[])`
    : Prisma.sql`pp."ownerType" IN ('APPLICANT', 'CANDIDATE') AND pp."workflowProgressId" = ANY(${ids}::text[])`;
  const ppKinds = who.includeProfileNotes ? Prisma.empty : Prisma.sql`AND pp."sourceType" = 'WORKFLOW_STAGE'`;
  const ppTenant = tenant === null ? Prisma.empty : Prisma.sql`AND pp."tenantId" = ${tenant}`;
  const privateNotes = ao
    ? Prisma.sql`
      UNION ALL
      SELECT pp."id", pp."ownerId", pp."workflowProgressId", pp."workflowStageId", pp."workflowStageName",
             pp."text", true, pp."authorId", pp."createdAt", pp."updatedAt", pp."sourceType", false, pp."tenantId"
        FROM "private_profile_notes" pp
       WHERE pp."deletedAt" IS NULL AND ${ppScope} ${ppKinds} ${ppTenant}
         AND (pp."authorId" = ${caller}
              OR (pp."visibility" = 'AUTHOR_AND_TENANT_ADMINS' AND pp."tenantId" = ANY(${admin}::text[])))`
    : Prisma.empty;
  const privateCarried = ao
    ? Prisma.sql`AND NOT EXISTS (SELECT 1 FROM "private_profile_notes" c WHERE c."sourceStageNoteId" = sn."id")`
    : Prisma.empty;

  const rows: any[] = await db.$queryRaw(Prisma.sql`
    WITH notes AS (
      SELECT pn."id", pn."ownerId" AS "candidateId", pn."workflowProgressId" AS "progressId",
             pn."workflowStageId" AS "stageId", pn."workflowStageName" AS "stageName",
             pn."text" AS "content", ${pnPrivate}, pn."createdById" AS "authorId",
             pn."createdAt", pn."updatedAt", coalesce(pn."sourceType"::text, 'PROFILE') AS "sourceType", false AS "legacy", pn."tenantId"
        FROM "profile_notes" pn
       WHERE pn."deletedAt" IS NULL AND ${pnScope} ${kinds} ${pnTenant} ${pnVisible}
      ${privateNotes}
      UNION ALL
      SELECT sn."id", a."candidateId", sn."progressId", p."stageId", s."name",
             sn."content", sn."isPrivate", sn."authorId",
             sn."createdAt", sn."updatedAt", 'WORKFLOW_STAGE', true,
             ${authoritativeSql(snAttr)}
        FROM "candidate_stage_notes" sn
        JOIN "candidate_stage_progress" p ON p."id" = sn."progressId"
        JOIN "candidate_workflow_assignments" a ON a."id" = p."assignmentId"
        JOIN "applicants" ap ON ap."id" = a."candidateId"
        LEFT JOIN "agencies" ag ON ag."id" = ap."agencyId"
        LEFT JOIN "workflow_stages" s ON s."id" = p."stageId"
       WHERE sn."deletedAt" IS NULL AND ${snScope} ${snTenant}
         AND NOT EXISTS (SELECT 1 FROM "profile_notes" c WHERE c."sourceStageNoteId" = sn."id") ${privateCarried}
         AND (sn."isPrivate" = false OR sn."authorId" = ${caller}
              OR ${authoritativeSql(snAttr)} = ANY(${admin}::text[]))
    )
    SELECT x.*, u."firstName" AS "authorFirstName", u."lastName" AS "authorLastName"
      FROM (
        SELECT n.*, ${key} AS "groupKey",
               row_number() OVER (PARTITION BY ${key} ORDER BY n."createdAt" DESC, n."id" DESC) AS "rn",
               count(*) OVER (PARTITION BY ${key}) AS "total"
          FROM notes n
      ) x
      LEFT JOIN "users" u ON u."id" = x."authorId"
      ${lim}
     ORDER BY x."groupKey", x."rn"`);

  for (const r of rows) {
    const k = String(r.groupKey);
    if (!k || k === 'null') continue;
    const note: UnifiedCandidateNote = {
      id: r.id,
      candidateId: r.candidateId,
      progressId: r.progressId ?? null,
      stageId: r.stageId ?? null,
      stageName: r.stageName ?? null,
      content: r.content,
      isPrivate: !!r.isPrivate,
      authorId: r.authorId ?? null,
      author: r.authorId ? { id: r.authorId, firstName: r.authorFirstName ?? '', lastName: r.authorLastName ?? '' } : null,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      sourceType: r.sourceType === 'PROFILE' ? 'PROFILE' : 'WORKFLOW_STAGE',
      legacyStageNote: !!r.legacy,
      tenantId: r.tenantId ?? null,
      editable: false,
    };
    // May the caller change (soft-delete; edit text for unified rows) this note?
    note.editable = mayModifyNote({ createdById: note.authorId, isPrivate: note.isPrivate, tenantId: note.tenantId }, who.userId, who.adminTenants);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(note);
    totals.set(k, Number(r.total));
  }
  return { groups, totals };
}
