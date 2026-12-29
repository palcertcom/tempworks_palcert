/**
 * Phase 5 (REV-061 / REV-062) — ONE tenant-attribution rule for notes.
 *
 * A note is attributed to a tenant through several independent records. A
 * COALESCE of them only picks the first non-null value and hides a conflict,
 * so it is not proof of ownership. This module compares EVERY available
 * attribution instead:
 *
 *   profile_notes row (unified store)
 *     - the note's own stamp (tenantId)
 *     - the current owner: applicant / candidate (its stamp and its agency's)
 *       or employee (its stamp and its agency's)
 *     - for an applicant owner that was converted: the employee it became
 *     - the original owner recorded by a lifecycle conversion (BD-33)
 *     - the workflow assignment named in its provenance, and that
 *       assignment's workflow definition (a NULL-tenant workflow is a global
 *       template and carries no attribution, BD-06)
 *
 *   candidate_stage_notes row (historical stage note, legacy table)
 *     - the assignment's stamp and its workflow definition's tenant
 *     - the candidate (stamp and agency)
 *     - the employee the candidate was converted into (stamp and agency)
 *
 * A note is CONSISTENT when all non-null attributions name the same tenant;
 * that tenant is its AUTHORITATIVE tenant (NULL only when no record carries
 * any stamp — a legacy unstamped note). An inconsistent note is treated as
 * foreign everywhere: it is not listed, not readable or changeable through a
 * direct endpoint, its attachments are not served, it is not carried over by
 * conversion or the backfill, and it is reported by the read-only
 * reconciliation report (scripts/saas/notes/note-attribution-report.sql)
 * for a separately approved remediation (BD-09). Nothing is re-stamped.
 *
 * The SQL fragments are shared by every reader so list, direct access,
 * carry-over and backfill can never disagree.
 */
import { Prisma } from '@prisma/client';

const id = (alias: string) => Prisma.raw(`"${alias.replace(/"/g, '')}"`);

/** The attribution values of a profile_notes row aliased `pn` (one VALUES row each). */
export function profileNoteAttributionValues(alias = 'pn'): Prisma.Sql {
  const pn = id(alias);
  const appOwner = Prisma.sql`${pn}."ownerType" IN ('APPLICANT', 'CANDIDATE')`;
  const empOwner = Prisma.sql`${pn}."ownerType" = 'EMPLOYEE'`;
  const appOrig = Prisma.sql`${pn}."originalOwnerType" IN ('APPLICANT', 'CANDIDATE')`;
  const empOrig = Prisma.sql`${pn}."originalOwnerType" = 'EMPLOYEE'`;
  return Prisma.sql`(VALUES
      (${pn}."tenantId"),
      ((SELECT x."tenantId" FROM "applicants" x WHERE ${appOwner} AND x."id" = ${pn}."ownerId")),
      ((SELECT g."tenantId" FROM "applicants" x JOIN "agencies" g ON g."id" = x."agencyId" WHERE ${appOwner} AND x."id" = ${pn}."ownerId")),
      ((SELECT e."tenantId" FROM "applicants" x JOIN "employees" e ON e."id" = x."convertedToEmployeeId" WHERE ${appOwner} AND x."id" = ${pn}."ownerId")),
      ((SELECT e."tenantId" FROM "employees" e WHERE ${empOwner} AND e."id" = ${pn}."ownerId")),
      ((SELECT g."tenantId" FROM "employees" e JOIN "agencies" g ON g."id" = e."agencyId" WHERE ${empOwner} AND e."id" = ${pn}."ownerId")),
      ((SELECT x."tenantId" FROM "applicants" x WHERE ${appOrig} AND x."id" = ${pn}."originalOwnerId")),
      ((SELECT g."tenantId" FROM "applicants" x JOIN "agencies" g ON g."id" = x."agencyId" WHERE ${appOrig} AND x."id" = ${pn}."originalOwnerId")),
      ((SELECT e."tenantId" FROM "employees" e WHERE ${empOrig} AND e."id" = ${pn}."originalOwnerId")),
      ((SELECT a."tenantId" FROM "candidate_workflow_assignments" a WHERE a."id" = ${pn}."workflowAssignmentId")),
      ((SELECT w."tenantId" FROM "candidate_workflow_assignments" a JOIN "workflows" w ON w."id" = a."workflowId" WHERE a."id" = ${pn}."workflowAssignmentId"))
    ) AS attr(t)`;
}

/** The attribution values of a candidate_stage_notes row through its assignment `a` and candidate `ap`. */
export function stageNoteAttributionValues(assignmentAlias = 'a'): Prisma.Sql {
  const a = id(assignmentAlias);
  return Prisma.sql`(VALUES
      (${a}."tenantId"),
      ((SELECT w."tenantId" FROM "workflows" w WHERE w."id" = ${a}."workflowId")),
      ((SELECT x."tenantId" FROM "applicants" x WHERE x."id" = ${a}."candidateId")),
      ((SELECT g."tenantId" FROM "applicants" x JOIN "agencies" g ON g."id" = x."agencyId" WHERE x."id" = ${a}."candidateId")),
      ((SELECT e."tenantId" FROM "applicants" x JOIN "employees" e ON e."id" = x."convertedToEmployeeId" WHERE x."id" = ${a}."candidateId")),
      ((SELECT g."tenantId" FROM "applicants" x JOIN "employees" e ON e."id" = x."convertedToEmployeeId" JOIN "agencies" g ON g."id" = e."agencyId" WHERE x."id" = ${a}."candidateId"))
    ) AS attr(t)`;
}

/** SQL boolean: every non-null attribution names one tenant. */
export function consistentSql(values: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`((SELECT count(DISTINCT attr.t) FROM ${values}) <= 1)`;
}

/** SQL text: the authoritative tenant (meaningful only when consistent). */
export function authoritativeSql(values: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(SELECT min(attr.t) FROM ${values})`;
}

/**
 * SQL boolean: consistent AND attributed to `tenantId`. With `tenantId` null
 * (platform scope) only consistency is required.
 */
export function attributedToSql(values: Prisma.Sql, tenantId: string | null): Prisma.Sql {
  if (!tenantId) return consistentSql(values);
  return Prisma.sql`(${consistentSql(values)} AND ${authoritativeSql(values)} = ${tenantId}::text)`;
}

export interface NoteAttribution {
  consistent: boolean;
  tenantId: string | null;
}

/** Attribution of one profile note (null when the note does not exist). */
export async function profileNoteAttribution(db: any, noteId: string): Promise<NoteAttribution | null> {
  const v = profileNoteAttributionValues('pn');
  const rows: Array<{ consistent: boolean; tenantId: string | null }> = await db.$queryRaw(Prisma.sql`
    SELECT ${consistentSql(v)} AS "consistent", ${authoritativeSql(v)} AS "tenantId"
      FROM "profile_notes" pn WHERE pn."id" = ${noteId}`);
  if (!rows.length) return null;
  return { consistent: !!rows[0].consistent, tenantId: rows[0].tenantId ?? null };
}

/** Attribution of one historical stage note (null when it does not exist). */
export async function stageNoteAttribution(db: any, stageNoteId: string): Promise<NoteAttribution | null> {
  const v = stageNoteAttributionValues('a');
  const rows: Array<{ consistent: boolean; tenantId: string | null }> = await db.$queryRaw(Prisma.sql`
    SELECT ${consistentSql(v)} AS "consistent", ${authoritativeSql(v)} AS "tenantId"
      FROM "candidate_stage_notes" sn
      JOIN "candidate_stage_progress" p ON p."id" = sn."progressId"
      JOIN "candidate_workflow_assignments" a ON a."id" = p."assignmentId"
     WHERE sn."id" = ${stageNoteId}`);
  if (!rows.length) return null;
  return { consistent: !!rows[0].consistent, tenantId: rows[0].tenantId ?? null };
}

/**
 * A note belongs to the owner the caller was authorized for: its attribution
 * is consistent and, when the owner has a tenant, names exactly that tenant.
 */
export function attributionMatches(attr: NoteAttribution | null, ownerTenant: string | null): boolean {
  if (!attr || !attr.consistent) return false;
  return !ownerTenant || attr.tenantId === ownerTenant;
}
