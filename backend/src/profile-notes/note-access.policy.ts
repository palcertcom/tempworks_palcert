/**
 * Phase 4 (BD-30, BD-32, BD-33) — the ONE note authorization policy, used by
 * every note and note-attachment endpoint (profile notes, workflow stage
 * notes, the workflow board, stage details and lifecycle conversions).
 *
 * A principal may act on a note only when ALL of these hold:
 *   1. Tenant scope: the note's owner (employee / applicant / candidate) is
 *      reachable in the caller's selected tenant — decided by the caller
 *      (ProfileNotesService.authorize / the workflow assignment scope).
 *   2. Action permission: the owner module's `:read` / `:update` (or the
 *      workflow capability on workflow endpoints) — decided by the caller.
 *   3. This policy:
 *        read    a non-private note: any principal that passed 1 and 2;
 *                a PRIVATE note: its author, or an authorized administrator
 *                of the note's OWNING tenant;
 *        modify  (edit, soft-delete, attachment add / remove): the author,
 *                or an authorized administrator of the owning tenant — for
 *                private and non-private notes alike.
 * "Authorized administrator of the owning tenant" = the principal holds the
 * tenant "System Admin" role IN THAT TENANT (an ACTIVE membership in an
 * ACTIVE tenant, resolved by authorizedTenantRoles). Platform authority, a
 * role in another tenant, or the ability to read ordinary workflow data do
 * NOT grant access to private notes (no implicit master-tenant authority).
 * A note without a tenant has no tenant administrator: only its author.
 * A private note the caller may not read is reported as not found.
 */
import { Prisma } from '@prisma/client';
import { authorizedTenantRoles } from '../auth/tenant-authority';

export const NOTE_ADMIN_ROLE = 'System Admin';

export interface NoteFacts {
  createdById?: string | null;
  authorId?: string | null;
  isPrivate?: boolean | null;
  tenantId?: string | null;
}

/** Tenants in which `userId` is an authorized note administrator. */
export async function noteAdminTenants(db: any, userId: string | null | undefined): Promise<string[]> {
  if (!userId) return [];
  const roles = await authorizedTenantRoles(db, userId).catch(() => []);
  return roles.filter((r) => r.roleName === NOTE_ADMIN_ROLE).map((r) => r.tenantId);
}

const authorOf = (n: NoteFacts) => n.createdById ?? n.authorId ?? null;

export function mayReadNote(n: NoteFacts, callerId: string | null | undefined, adminTenants: readonly string[]): boolean {
  if (!n.isPrivate) return true;
  return mayModifyNote(n, callerId, adminTenants);
}

export function mayModifyNote(n: NoteFacts, callerId: string | null | undefined, adminTenants: readonly string[]): boolean {
  if (callerId && authorOf(n) === callerId) return true;
  return !!n.tenantId && adminTenants.includes(n.tenantId);
}

/** Prisma `where` fragment: profile notes the caller may read (privacy only). */
export function profileNotePrivacyWhere(callerId: string, adminTenants: readonly string[]): Prisma.ProfileNoteWhereInput {
  return {
    OR: [
      { isPrivate: false },
      { createdById: callerId },
      ...(adminTenants.length ? [{ tenantId: { in: [...adminTenants] } }] : []),
    ],
  } as any;
}

/** Prisma `where` fragment for legacy candidate_stage_notes (tenant = assignment tenant). */
export function legacyStageNotePrivacyWhere(callerId: string, adminTenants: readonly string[]): any {
  return {
    OR: [
      { isPrivate: false },
      { authorId: callerId },
      ...(adminTenants.length ? [{ progress: { assignment: { tenantId: { in: [...adminTenants] } } } }] : []),
    ],
  };
}
