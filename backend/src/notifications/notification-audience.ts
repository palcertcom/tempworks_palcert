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

/**
 * Phase 2 Package E (REV-046) — explicit subject resolution.
 *
 * The audience of a notification depends on WHAT it is about. Resolution
 * distinguishes:
 *   PLATFORM       no subject (or a platform subject such as a system
 *                  backup): BD-08 rules — the caller's scope tenant, else
 *                  only explicitly authorised platform recipients;
 *   RESOLVED       the subject exists and its tenant is unambiguous;
 *   MISSING        a subject id was given but the record does not exist;
 *   MISSING_OWNER  the record exists but its owner (person, vehicle,
 *                  employee…) cannot be found / carries no tenant;
 *   CONFLICT       the stored tenant and the owner's tenant disagree;
 *   LOOKUP_FAILED  the lookup itself failed (database error);
 *   UNSUPPORTED    an unknown subject kind with an id.
 * Every outcome other than PLATFORM / RESOLVED fails closed: nobody is
 * notified (and no fallback tenant is borrowed).
 */
export type SubjectResolution =
  | { status: 'PLATFORM' }
  | { status: 'RESOLVED'; tenantId: string }
  | { status: 'MISSING' | 'MISSING_OWNER' | 'CONFLICT' | 'LOOKUP_FAILED' | 'UNSUPPORTED'; kind: string };

/** Subject kinds that are platform events, never tenant-owned. */
const PLATFORM_KINDS = new Set(['SYSTEM', 'SYSTEMBACKUP', 'PLATFORM']);

type Partial2 = { stamped: string | null; owner: string | null } | 'MISSING';

function decide(kind: string, r: Partial2): SubjectResolution {
  if (r === 'MISSING') return { status: 'MISSING', kind };
  const { stamped, owner } = r;
  if (stamped && owner && stamped !== owner) return { status: 'CONFLICT', kind };
  const t = stamped ?? owner;
  return t ? { status: 'RESOLVED', tenantId: t } : { status: 'MISSING_OWNER', kind };
}

export async function resolveSubject(
  db: Db,
  relatedEntity: string | null | undefined,
  relatedEntityId: string | null | undefined,
  depth = 0,
): Promise<SubjectResolution> {
  if (!relatedEntity || !relatedEntityId) return { status: 'PLATFORM' };
  const id = String(relatedEntityId);
  const kind = String(relatedEntity).toUpperCase().replace(/[^A-Z]/g, '');
  if (PLATFORM_KINDS.has(kind)) return { status: 'PLATFORM' };
  if (depth > 2) return { status: 'MISSING_OWNER', kind };
  const sel = { tenantId: true, agency: { select: { tenantId: true } } };
  const person = (row: any): Partial2 => (row ? { stamped: row.tenantId ?? null, owner: row.agency?.tenantId ?? null } : 'MISSING');
  /** A child row: its own stamp vs the tenant of what owns it. */
  const child = async (stamped: string | null, ownerKind: string, ownerId: string | null): Promise<SubjectResolution> => {
    if (!ownerId) return decide(kind, { stamped, owner: null });
    const o = await resolveSubject(db, ownerKind, ownerId, depth + 1);
    if (o.status === 'RESOLVED') return decide(kind, { stamped, owner: o.tenantId });
    if (o.status === 'CONFLICT' || o.status === 'LOOKUP_FAILED') return { status: o.status, kind };
    // The owner is missing or tenant-less: the child's own stamp cannot be
    // confirmed by its ownership.
    return { status: 'MISSING_OWNER', kind };
  };
  try {
    switch (kind) {
      case 'EMPLOYEE':
        return decide(kind, person(await db.employee.findUnique({ where: { id }, select: sel })));
      case 'APPLICANT':
      case 'APPLICATION':
      case 'CANDIDATE':
        return decide(kind, person(await db.applicant.findUnique({ where: { id }, select: sel })));
      case 'VEHICLE':
        return decide(kind, person(await db.vehicle.findUnique({ where: { id }, select: sel })));
      case 'AGENCY': {
        const a = await db.agency.findUnique({ where: { id }, select: { tenantId: true } });
        return decide(kind, a ? { stamped: a.tenantId ?? null, owner: null } : 'MISSING');
      }
      case 'WORKFLOW': {
        const w = await db.workflow.findUnique({ where: { id }, select: { tenantId: true } });
        if (!w) return { status: 'MISSING', kind };
        // A global workflow template (no tenant) is a platform resource.
        return w.tenantId ? { status: 'RESOLVED', tenantId: w.tenantId } : { status: 'PLATFORM' };
      }
      case 'COMPLIANCEALERT': {
        const c = await db.complianceAlert.findUnique({ where: { id }, select: { tenantId: true, entityType: true, entityId: true } });
        if (!c) return { status: 'MISSING', kind };
        return c.entityType && c.entityId ? child(c.tenantId ?? null, String(c.entityType), c.entityId) : decide(kind, { stamped: c.tenantId ?? null, owner: null });
      }
      case 'DOCUMENT': {
        const d = await db.document.findUnique({ where: { id }, select: { tenantId: true, entityType: true, entityId: true } });
        if (!d) return { status: 'MISSING', kind };
        return child(d.tenantId ?? null, String(d.entityType ?? ''), d.entityId ?? null);
      }
      case 'ATTENDANCE': {
        const a = await db.attendanceRecord.findUnique({ where: { id }, select: { tenantId: true, employeeId: true } });
        if (!a) return { status: 'MISSING', kind };
        return child(a.tenantId ?? null, 'EMPLOYEE', a.employeeId ?? null);
      }
      case 'MAINTENANCERECORD': {
        const m = await db.maintenanceRecord.findUnique({ where: { id }, select: { tenantId: true, vehicleId: true } });
        if (!m) return { status: 'MISSING', kind };
        return child(m.tenantId ?? null, 'VEHICLE', m.vehicleId ?? null);
      }
      default:
        return { status: 'UNSUPPORTED', kind };
    }
  } catch {
    return { status: 'LOOKUP_FAILED', kind }; // fail closed: never broadcast on an error
  }
}

/** string = owning tenant; null = anything but an unambiguous tenant (see resolveSubject). */
export async function resolveEntityTenant(
  db: Db,
  relatedEntity: string | null | undefined,
  relatedEntityId: string | null | undefined,
): Promise<string | null> {
  const r = await resolveSubject(db, relatedEntity, relatedEntityId);
  return r.status === 'RESOLVED' ? r.tenantId : null;
}

export interface AudienceRequest {
  /** Role fan-out: only users whose role IN THE TENANT is one of these. */
  roles?: readonly string[];
  /** Explicit recipients: restricted to current tenant members. */
  userIds?: readonly string[];
  /** The event's required permission (null = membership is enough). */
  requiredPermission?: string | null;
  /** Users whose role IN THE TENANT is one of these are left out (Phase 6, TW-020). */
  excludeRoles?: readonly string[];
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
    if (req.excludeRoles && tr.source !== 'none' && req.excludeRoles.includes(tr.roleName)) continue;
    if (req.requiredPermission) {
      if (tr.source === 'none') continue;
      // Phase 7A (BD-07): the permission is required of every role, System Admin included.
      const perms = await resolveEffectivePermissions(db, { id: u.id, roleId: tr.roleId, roleSource: tr.source, agencyId: u.agencyId });
      if (!perms.has(req.requiredPermission)) continue;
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
