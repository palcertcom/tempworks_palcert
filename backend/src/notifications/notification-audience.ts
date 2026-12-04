/**
 * Phase 1.3 (SEC-06) — notification recipient isolation.
 *
 * Every fan-out (upload, approval / rejection, expiring / expired documents,
 * workflow, scheduled checks) derives its audience from the tenant of the
 * entity the notification is ABOUT, never from a global role list:
 *
 *   1. resolveEntityTenant(): the owning tenant of the related entity
 *      (employee / applicant / document / vehicle / agency / workflow /
 *      compliance alert / attendance record). A person's own tenantId wins,
 *      then its agency's tenant (the same rule as the documents dashboard).
 *   2. tenantAudience(): the users who are CURRENT members of that tenant
 *      (ACTIVE membership, or home agency in the tenant without a membership
 *      row; SUSPENDED / REMOVED always excludes), whose role IN THAT TENANT
 *      matches the requested roles, and who hold the event's permission in
 *      that tenant (the effective permission set of the tenant role — a role
 *      held in another tenant grants nothing here, BD-05).
 *
 * Platform staff are NOT added to tenant audiences (BD-08 is pending: no new
 * semantics). A notification whose subject has no resolvable tenant is a
 * platform event: its role fan-out reaches only explicitly authorised
 * platform recipients (an active PlatformAdmin row), never every tenant's
 * users with that role name.
 */
import { resolveEffectivePermissions, resolveTenantRole } from '../auth/tenant-authority';
import { tenantMemberIds } from '../pipeline/workflow-access.policy';

type Db = any;

/** string = owning tenant; null = no tenant can be derived (platform / unknown subject). */
export async function resolveEntityTenant(
  db: Db,
  relatedEntity: string | null | undefined,
  relatedEntityId: string | null | undefined,
): Promise<string | null> {
  if (!relatedEntity || !relatedEntityId) return null;
  const id = String(relatedEntityId);
  const kind = String(relatedEntity).toUpperCase();
  const person = (row: any) => row?.tenantId ?? row?.agency?.tenantId ?? null;
  const sel = { tenantId: true, agency: { select: { tenantId: true } } };
  try {
    switch (kind) {
      case 'EMPLOYEE':
        return person(await db.employee.findUnique({ where: { id }, select: sel }));
      case 'APPLICANT':
      case 'APPLICATION':
      case 'CANDIDATE':
        return person(await db.applicant.findUnique({ where: { id }, select: sel }));
      case 'VEHICLE':
        return person(await db.vehicle.findUnique({ where: { id }, select: sel }));
      case 'AGENCY':
        return (await db.agency.findUnique({ where: { id }, select: { tenantId: true } }))?.tenantId ?? null;
      case 'WORKFLOW':
        return (await db.workflow.findUnique({ where: { id }, select: { tenantId: true } }))?.tenantId ?? null;
      case 'COMPLIANCEALERT':
        return (await db.complianceAlert.findUnique({ where: { id }, select: { tenantId: true } }))?.tenantId ?? null;
      case 'DOCUMENT': {
        const d = await db.document.findUnique({ where: { id }, select: { tenantId: true, entityType: true, entityId: true } });
        if (!d) return null;
        return d.tenantId ?? (d.entityType && d.entityType !== 'DOCUMENT' ? resolveEntityTenant(db, d.entityType, d.entityId) : null);
      }
      case 'ATTENDANCE': {
        const a = await db.attendanceRecord.findUnique({ where: { id }, select: { tenantId: true, employeeId: true } });
        return a?.tenantId ?? (a?.employeeId ? resolveEntityTenant(db, 'EMPLOYEE', a.employeeId) : null);
      }
      default:
        return null;
    }
  } catch {
    return null; // fail closed: an unresolvable subject is never broadcast
  }
}

export interface AudienceRequest {
  /** Role fan-out: only users whose role IN THE TENANT is one of these. */
  roles?: readonly string[];
  /** Explicit recipients: restricted to current tenant members. */
  userIds?: readonly string[];
  /** The event's required permission (null = membership is enough). */
  requiredPermission?: string | null;
}

/** Recipients of a tenant event (see file header). */
export async function tenantAudience(db: Db, tenantId: string, req: AudienceRequest): Promise<string[]> {
  if (!tenantId) return [];
  let candidates: string[];
  if (req.userIds) {
    candidates = [...new Set(req.userIds.filter((u) => typeof u === 'string' && u))];
  } else {
    const [home, viaMembership] = await Promise.all([
      db.user.findMany({ where: { status: 'ACTIVE', deletedAt: null, agency: { tenantId } }, select: { id: true } }),
      db.tenantMembership.findMany({ where: { tenantId, status: 'ACTIVE' }, select: { userId: true } }),
    ]);
    candidates = [...new Set<string>([...home.map((r: any) => r.id), ...viaMembership.map((m: any) => m.userId)])];
  }
  if (!candidates.length) return [];
  const members = [...(await tenantMemberIds(db, tenantId, candidates))];
  if (!members.length) return [];

  const [users, memberships] = await Promise.all([
    db.user.findMany({
      where: { id: { in: members } },
      select: { id: true, agencyId: true, role: { select: { id: true, name: true } }, agency: { select: { tenantId: true } } },
    }),
    db.tenantMembership.findMany({
      where: { tenantId, userId: { in: members }, status: 'ACTIVE' },
      select: { id: true, userId: true },
    }),
  ]);
  const membershipOf = new Map<string, string>(memberships.map((m: any) => [m.userId, m.id]));
  const roleFilter = req.roles ? new Set(req.roles) : null;
  const out: string[] = [];
  for (const u of users as any[]) {
    const tr = await resolveTenantRole(db, {
      userId: u.id,
      globalRole: u.role ?? null,
      homeTenantId: u.agency?.tenantId ?? null,
      sessionTenantId: tenantId,
      membershipId: membershipOf.get(u.id) ?? null,
      platformLevel: null, // platform authority never widens a tenant audience
      requiredPlatformLevel: 'SUPER',
    });
    if (roleFilter && (tr.source === 'none' || !roleFilter.has(tr.roleName))) continue;
    if (req.requiredPermission) {
      if (tr.source === 'none') continue;
      if (tr.roleName !== 'System Admin') {
        const perms = await resolveEffectivePermissions(db, { id: u.id, roleId: tr.roleId, roleSource: tr.source, agencyId: u.agencyId });
        if (!perms.has(req.requiredPermission)) continue;
      }
    }
    out.push(u.id);
  }
  return out;
}

/** Explicitly authorised platform recipients (BD-08 pending: PlatformAdmin rows only). */
export async function platformRecipientIds(db: Db, among?: readonly string[]): Promise<string[]> {
  const rows = await db.platformAdmin.findMany({
    where: among ? { userId: { in: [...among] } } : {},
    select: { userId: true },
  });
  const ids = rows.map((r: any) => r.userId);
  if (!ids.length) return [];
  const active = await db.user.findMany({ where: { id: { in: ids }, status: 'ACTIVE', deletedAt: null }, select: { id: true } });
  return active.map((u: any) => u.id);
}
