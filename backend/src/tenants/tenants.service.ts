import {
  Injectable, BadRequestException, ConflictException, ForbiddenException, NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { RevalidationCaller, revalidateActorInTx } from '../auth/actor-revalidation';
import {
  TenantRoleSource, authorizedTenantRoles, hasPlatformAuthority, resolveEffectivePermissions, tenantRoleSatisfies,
} from '../auth/tenant-authority';
import { CreateTenantDto } from './dto/create-tenant.dto';
import { UpdateTenantDto } from './dto/update-tenant.dto';

// Phase 3.15 — Tenant Management Module.
// Branding-scoped operational metadata is stored on the existing Tenant
// `branding Json?` column to avoid a schema migration. Soft-delete is
// represented by status=INACTIVE with branding.deletedAt set; archive
// is status=SUSPENDED with branding.archivedAt set.
// @tenant-reviewed: phase315-tenant-management-module

type BrandingBlob = {
  logoUrl?: string;
  primaryColor?: string;
  timezone?: string;
  locale?: string;
  contactEmail?: string;
  contactPhone?: string;
  address?: string;
  notes?: string;
  planId?: string;
  featureFlags?: Record<string, boolean>;
  onboardingStatus?: string;
  archivedAt?: string | null;
  deletedAt?: string | null;
};

const BRANDING_KEYS: (keyof BrandingBlob)[] = [
  'logoUrl', 'primaryColor', 'timezone', 'locale',
  'contactEmail', 'contactPhone', 'address', 'notes',
  'planId', 'featureFlags', 'onboardingStatus',
  'archivedAt', 'deletedAt',
];

function pickBrandingFromDto(dto: Partial<CreateTenantDto>): BrandingBlob {
  const out: BrandingBlob = {};
  for (const k of BRANDING_KEYS) {
    const v = (dto as any)[k];
    if (v !== undefined) (out as any)[k] = v;
  }
  return out;
}

/** Phase 7A-RBAC (D-01): the request principal of a membership mutation. */
export type MembershipCaller = RevalidationCaller & { roleSource?: TenantRoleSource };

@Injectable()
export class TenantsService {
  constructor(private readonly prisma: PrismaService) {}

  // ─── Audit helper ──────────────────────────────────────────────────────────
  private async emitAudit(args: {
    actorId: string;
    action: string;
    reason?: string;
    tenantId: string;
    previous?: Record<string, unknown>;
    next?: Record<string, unknown>;
  }): Promise<void> {
    try {
      await (this.prisma as any).platformAuditLog.create({
        data: {
          actorId: args.actorId,
          action: args.action,
          reason: args.reason ?? 'tenant-mgmt-ui',
          tenantId: args.tenantId,
          target: {
            tenantId: args.tenantId,
            previous: args.previous ?? null,
            next: args.next ?? null,
          } as any,
        },
      });
    } catch { /* platform_audit_logs may not exist in some envs */ }
  }

  // ─── Mapping ───────────────────────────────────────────────────────────────
  private shape(t: any) {
    const b = (t.branding ?? {}) as BrandingBlob;
    return {
      id: t.id,
      name: t.name,
      slug: t.slug,
      customDomain: t.customDomain ?? null,
      status: t.status,
      region: t.region,
      planId: t.planId ?? b.planId ?? null,
      createdAt: t.createdAt,
      updatedAt: t.updatedAt,
      logoUrl: b.logoUrl ?? null,
      primaryColor: b.primaryColor ?? null,
      timezone: b.timezone ?? null,
      locale: b.locale ?? null,
      contactEmail: b.contactEmail ?? null,
      contactPhone: b.contactPhone ?? null,
      address: b.address ?? null,
      notes: b.notes ?? null,
      featureFlags: b.featureFlags ?? {},
      onboardingStatus: b.onboardingStatus ?? null,
      archivedAt: b.archivedAt ?? null,
      deletedAt: b.deletedAt ?? null,
    };
  }

  // ─── Reads ─────────────────────────────────────────────────────────────────
  async list(query: {
    page?: number; limit?: number;
    search?: string; status?: string;
    includeDeleted?: boolean;
  }) {
    const page = Math.max(1, Number(query.page ?? 1));
    const limit = Math.min(200, Math.max(1, Number(query.limit ?? 20)));
    const skip = (page - 1) * limit;

    const where: any = {};
    if (query.search) {
      where.OR = [
        { name: { contains: query.search, mode: 'insensitive' } },
        { slug: { contains: query.search, mode: 'insensitive' } },
        { customDomain: { contains: query.search, mode: 'insensitive' } },
      ];
    }
    if (query.status) where.status = query.status;

    const [rows, total] = await Promise.all([
      (this.prisma as any).tenant.findMany({ where, skip, take: limit, orderBy: { createdAt: 'desc' } }),
      (this.prisma as any).tenant.count({ where }),
    ]);

    const includeDeleted = !!query.includeDeleted;
    const filtered = includeDeleted
      ? rows
      : rows.filter((r: any) => !((r.branding as any)?.deletedAt));

    return {
      data: filtered.map((r: any) => this.shape(r)),
      meta: {
        total,
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    };
  }

  async findOne(id: string) {
    const t = await (this.prisma as any).tenant.findUnique({ where: { id } });
    if (!t) throw new NotFoundException({ code: 'TENANT.NOT_FOUND' });
    return this.shape(t);
  }

  async stats(id: string) {
    const t = await (this.prisma as any).tenant.findUnique({ where: { id }, select: { id: true } });
    if (!t) throw new NotFoundException({ code: 'TENANT.NOT_FOUND' });

    // Count operational entities scoped to the tenant. Each query is
    // wrapped in a try/catch because a couple of pilot tables may not
    // exist in every environment.
    const counters: Record<string, number> = {};
    const safeCount = async (key: string, fn: () => Promise<number>) => {
      try { counters[key] = await fn(); } catch { counters[key] = 0; }
    };
    await Promise.all([
      safeCount('agencies', () => (this.prisma as any).agency.count({ where: { tenantId: id } })),
      safeCount('users', () => (this.prisma as any).user.count({
        where: { agency: { tenantId: id }, deletedAt: null },
      })),
      safeCount('employees', () => (this.prisma as any).employee.count({
        where: { tenantId: id },
      })),
      safeCount('applicants', () => (this.prisma as any).applicant.count({
        where: { tenantId: id },
      })),
      safeCount('documents', () => (this.prisma as any).document.count({
        where: { tenantId: id },
      })),
      safeCount('memberships', () => (this.prisma as any).tenantMembership.count({
        where: { tenantId: id, status: 'ACTIVE' },
      })),
    ]);
    return { tenantId: id, ...counters };
  }

  // ─── Mutations ─────────────────────────────────────────────────────────────
  async create(dto: CreateTenantDto, actorId: string) {
    const slug = dto.slug.trim().toLowerCase();
    if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(slug)) {
      throw new BadRequestException({ code: 'TENANT.SLUG_INVALID' });
    }
    const existing = await (this.prisma as any).tenant.findUnique({ where: { slug } });
    if (existing) throw new ConflictException({ code: 'TENANT.SLUG_TAKEN' });

    if (dto.customDomain) {
      const dom = dto.customDomain.trim().toLowerCase();
      const existsDom = await (this.prisma as any).tenant.findUnique({ where: { customDomain: dom } });
      if (existsDom) throw new ConflictException({ code: 'TENANT.DOMAIN_TAKEN' });
    }

    const branding = pickBrandingFromDto(dto);
    const created = await (this.prisma as any).tenant.create({
      data: {
        slug,
        name: dto.name,
        customDomain: dto.customDomain ? dto.customDomain.trim().toLowerCase() : null,
        status: dto.status ?? 'ACTIVE',
        region: dto.region ?? 'eu',
        planId: dto.planId ?? null,
        branding: branding as any,
      },
    });
    await this.emitAudit({
      actorId, action: 'TENANT_CREATED', tenantId: created.id,
      next: { slug: created.slug, name: created.name, status: created.status },
    });
    return this.shape(created);
  }

  async update(
    id: string,
    dto: UpdateTenantDto,
    actorId: string,
    actorLevel: 'SUPPORT' | 'OPERATOR' | 'SUPER',
  ) {
    const t = await (this.prisma as any).tenant.findUnique({ where: { id } });
    if (!t) throw new NotFoundException({ code: 'TENANT.NOT_FOUND' });

    if (actorLevel === 'SUPPORT') {
      throw new ForbiddenException({ code: 'TENANT.READ_ONLY' });
    }

    const prevBranding = (t.branding ?? {}) as BrandingBlob;
    const data: any = {};
    let domainChanged = false;

    if (dto.name !== undefined) data.name = dto.name;
    if (dto.region !== undefined) data.region = dto.region;
    if (dto.planId !== undefined) data.planId = dto.planId || null;

    if (dto.status !== undefined) data.status = dto.status;

    if (dto.slug !== undefined && dto.slug.toLowerCase() !== t.slug) {
      if (actorLevel !== 'SUPER') {
        throw new ForbiddenException({ code: 'TENANT.SLUG_IMMUTABLE_BELOW_SUPER' });
      }
      const slug = dto.slug.trim().toLowerCase();
      if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(slug)) {
        throw new BadRequestException({ code: 'TENANT.SLUG_INVALID' });
      }
      const exists = await (this.prisma as any).tenant.findFirst({
        where: { slug, NOT: { id } }, select: { id: true },
      });
      if (exists) throw new ConflictException({ code: 'TENANT.SLUG_TAKEN' });
      data.slug = slug;
    }

    if (dto.customDomain !== undefined) {
      const dom = dto.customDomain ? dto.customDomain.trim().toLowerCase() : null;
      if (dom !== t.customDomain) {
        if (dom) {
          const exists = await (this.prisma as any).tenant.findFirst({
            where: { customDomain: dom, NOT: { id } }, select: { id: true },
          });
          if (exists) throw new ConflictException({ code: 'TENANT.DOMAIN_TAKEN' });
        }
        data.customDomain = dom;
        domainChanged = true;
      }
    }

    // Merge branding-scoped fields onto the existing blob.
    const newBranding: BrandingBlob = { ...prevBranding };
    let brandingChanged = false;
    for (const k of BRANDING_KEYS) {
      if ((dto as any)[k] !== undefined) {
        (newBranding as any)[k] = (dto as any)[k];
        brandingChanged = true;
      }
    }
    if (brandingChanged) data.branding = newBranding as any;

    const updated = await (this.prisma as any).tenant.update({ where: { id }, data });

    await this.emitAudit({
      actorId, action: 'TENANT_UPDATED', tenantId: id,
      previous: { name: t.name, slug: t.slug, status: t.status, customDomain: t.customDomain },
      next:     { name: updated.name, slug: updated.slug, status: updated.status, customDomain: updated.customDomain },
    });
    if (data.status !== undefined && data.status !== t.status) {
      await this.emitAudit({ actorId, action: 'TENANT_STATUS_CHANGED', tenantId: id, previous: { status: t.status }, next: { status: data.status } });
    }
    if (domainChanged) {
      await this.emitAudit({ actorId, action: 'TENANT_DOMAIN_UPDATED', tenantId: id, previous: { customDomain: t.customDomain }, next: { customDomain: data.customDomain } });
    }

    return this.shape(updated);
  }

  async archive(id: string, actorId: string) {
    const t = await (this.prisma as any).tenant.findUnique({ where: { id } });
    if (!t) throw new NotFoundException({ code: 'TENANT.NOT_FOUND' });
    const branding = { ...(t.branding ?? {}), archivedAt: new Date().toISOString() };
    const updated = await (this.prisma as any).tenant.update({
      where: { id }, data: { status: 'SUSPENDED', branding: branding as any },
    });
    await this.emitAudit({ actorId, action: 'TENANT_ARCHIVED', tenantId: id, previous: { status: t.status }, next: { status: 'SUSPENDED' } });
    return this.shape(updated);
  }

  async activate(id: string, actorId: string) {
    const t = await (this.prisma as any).tenant.findUnique({ where: { id } });
    if (!t) throw new NotFoundException({ code: 'TENANT.NOT_FOUND' });
    const branding = { ...(t.branding ?? {}), archivedAt: null, deletedAt: null };
    const updated = await (this.prisma as any).tenant.update({
      where: { id }, data: { status: 'ACTIVE', branding: branding as any },
    });
    await this.emitAudit({ actorId, action: 'TENANT_STATUS_CHANGED', tenantId: id, previous: { status: t.status }, next: { status: 'ACTIVE' } });
    return this.shape(updated);
  }

  async softDelete(id: string, actorId: string, opts: { force?: boolean }) {
    const t = await (this.prisma as any).tenant.findUnique({ where: { id } });
    if (!t) throw new NotFoundException({ code: 'TENANT.NOT_FOUND' });

    // Block delete if tenant still has active membership unless explicit force.
    if (!opts.force) {
      const activeMembers = await (this.prisma as any).tenantMembership.count({
        where: { tenantId: id, status: 'ACTIVE' },
      }).catch(() => 0);
      if (activeMembers > 0) {
        throw new ConflictException({ code: 'TENANT.HAS_ACTIVE_MEMBERS', count: activeMembers });
      }
    }

    const branding = { ...(t.branding ?? {}), deletedAt: new Date().toISOString() };
    const updated = await (this.prisma as any).tenant.update({
      where: { id }, data: { status: 'INACTIVE', branding: branding as any },
    });
    await this.emitAudit({ actorId, action: 'TENANT_DELETED', tenantId: id, previous: { status: t.status }, next: { status: 'INACTIVE', deletedAt: branding.deletedAt } });
    return this.shape(updated);
  }

  async restore(id: string, actorId: string) {
    const t = await (this.prisma as any).tenant.findUnique({ where: { id } });
    if (!t) throw new NotFoundException({ code: 'TENANT.NOT_FOUND' });
    const branding = { ...(t.branding ?? {}), deletedAt: null, archivedAt: null };
    const updated = await (this.prisma as any).tenant.update({
      where: { id }, data: { status: 'ACTIVE', branding: branding as any },
    });
    await this.emitAudit({ actorId, action: 'TENANT_RESTORED', tenantId: id, previous: { status: t.status }, next: { status: 'ACTIVE' } });
    return this.shape(updated);
  }

  // ─── Phase 3.17 — TenantMembership management ─────────────────────────────
  // One User can belong to many Tenants. The membership row is what
  // gates /auth/login-v2 + /auth/switch-tenant.
  // @tenant-reviewed: phase317-multi-tenant-login

  async listMemberships(tenantId: string) {
    const t = await (this.prisma as any).tenant.findUnique({ where: { id: tenantId }, select: { id: true } });
    if (!t) throw new NotFoundException({ code: 'TENANT.NOT_FOUND' });
    const rows = await (this.prisma as any).tenantMembership.findMany({
      where: { tenantId },
      select: {
        id: true, status: true, joinedAt: true, invitedAt: true,
        userId: true,
      },
      orderBy: { joinedAt: 'desc' },
    });
    const userIds = rows.map((r: any) => r.userId);
    // Phase 1.2 (BD-05): the tenant-specific role of each membership, and
    // whether this tenant is the user's home tenant (where the user's own
    // role applies). A foreign membership without a tenant role grants
    // entry only (tenant-authority.ts).
    const membershipIds = rows.map((r: any) => r.id);
    const [membershipRoles, homeRows] = await Promise.all([
      membershipIds.length
        ? (this.prisma as any).membershipRole.findMany({
            where: { membershipId: { in: membershipIds } }, select: { membershipId: true, roleId: true },
          })
        : [],
      userIds.length
        ? (this.prisma as any).user.findMany({
            where: { id: { in: userIds } },
            select: { id: true, role: { select: { id: true, name: true } }, agency: { select: { tenantId: true } } },
          })
        : [],
    ]);
    const roleIds = [...new Set<string>(membershipRoles.map((m: any) => m.roleId))];
    const roleRows = roleIds.length
      ? await (this.prisma as any).role.findMany({ where: { id: { in: roleIds } }, select: { id: true, name: true } })
      : [];
    const roleName = new Map<string, string>(roleRows.map((r: any) => [r.id, r.name]));
    const tenantRoleBy = new Map<string, any[]>();
    for (const m of membershipRoles) {
      const list = tenantRoleBy.get(m.membershipId) ?? [];
      list.push({ id: m.roleId, name: roleName.get(m.roleId) ?? null });
      tenantRoleBy.set(m.membershipId, list);
    }
    const homeBy = new Map<string, any>(homeRows.map((u: any) => [u.id, u]));
    const [users, platformAdmins] = await Promise.all([
      userIds.length
        ? (this.prisma as any).user.findMany({
            where: { id: { in: userIds } },
            select: { id: true, email: true, firstName: true, lastName: true, status: true },
          })
        : [],
      userIds.length
        ? (this.prisma as any).platformAdmin.findMany({
            where: { userId: { in: userIds } },
            select: { userId: true, level: true },
          }).catch(() => [])
        : [],
    ]);
    const userById = new Map<string, any>(users.map((u: any) => [u.id, u]));
    const paById   = new Map<string, string>(platformAdmins.map((p: any) => [p.userId, p.level]));
    return rows.map((r: any) => ({
      ...r,
      user: userById.get(r.userId) ?? null,
      // Phase 3.17 — surface the row's PlatformAdmin level so the UI
      // can hide the revoke action for SUPER users (only another SUPER
      // can remove them; the backend re-checks this on revoke).
      platformAdminLevel: paById.get(r.userId) ?? null,
      // Phase 1.2 (BD-05)
      isHomeTenant: homeBy.get(r.userId)?.agency?.tenantId === tenantId,
      homeRole: homeBy.get(r.userId)?.agency?.tenantId === tenantId ? (homeBy.get(r.userId)?.role ?? null) : null,
      tenantRole: (tenantRoleBy.get(r.id) ?? [])[0] ?? null,
    }));
  }

  // ─── Phase 7A-RBAC (D-01) — membership administration ─────────────────────
  //
  // Every membership mutation (grant, revoke, tenant-role change) runs in ONE
  // transaction that:
  //   1. serializes all membership changes of the tenant (advisory lock
  //      'tempworks:tenant-members:<tenantId>'), so the last-administrator
  //      invariant is evaluated against committed state only;
  //   2. re-validates the caller on the same connection (revalidateActorInTx):
  //      active account, current membership / session tenant (tenant caller)
  //      or PlatformAdmin level SUPER (platform caller), the same role, and
  //      the requirement System Admin AND tenants:manage-members against the
  //      CURRENT grants (a revocation or downgrade that committed first wins);
  //   3. applies the guardrails (no self-modification, PlatformAdmin
  //      hierarchy, no role escalation, last active administrator);
  //   4. writes the platform audit row with tx — an audit failure rolls the
  //      membership change back (no swallowed audit error on this path).
  //
  // "Active tenant administrator" (D-01 review): an ACTIVE, non-deleted user
  // whose effective role IN THIS TENANT (authorizedTenantRoles: ACTIVE
  // membership in an ACTIVE tenant, or the home tenant) is System Admin AND
  // who holds tenants:manage-members there — i.e. someone who can still
  // perform membership administration. There is no platform recovery
  // exception: a platform caller is bound by the same invariant.

  private static readonly MEMBERS_REQUIREMENT = { roles: ['System Admin'], permissions: ['tenants:manage-members'] } as const;

  private async inMembershipTx<T>(
    tenantId: string,
    caller: MembershipCaller,
    fn: (tx: any, ctx: { platform: boolean; callerPerms: Set<string> }) => Promise<T>,
  ): Promise<T> {
    const platform = hasPlatformAuthority(caller);
    if (!platform && (caller?.tenantId ?? null) !== tenantId) {
      throw new ForbiddenException({ code: 'TENANT.NOT_A_MEMBER' });
    }
    return (this.prisma as any).$transaction(async (tx: any) => {
      const lockKey = `tempworks:tenant-members:${tenantId}`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`; // @tenant-reviewed: phase7a-rbac D-01 per-tenant membership lock
      await revalidateActorInTx(tx, caller, {
        requirement: TenantsService.MEMBERS_REQUIREMENT,
        platformLevel: 'SUPER',
        ...(platform ? {} : { recordTenantId: tenantId }),
      });
      const t = await tx.tenant.findUnique({ where: { id: tenantId }, select: { id: true } });
      if (!t) throw new NotFoundException({ code: 'TENANT.NOT_FOUND' });
      const callerPerms = await resolveEffectivePermissions(tx, {
        roleId: caller.roleId ?? null, roleSource: caller.roleSource, agencyId: caller.agencyId ?? null,
      });
      return fn(tx, { platform, callerPerms });
    }, { timeout: 20000 });
  }

  /** The role a user holds in `tenantId` right now (same rules as a session there), or null. */
  private async tenantRoleOf(tx: any, userId: string, tenantId: string) {
    const roles = await authorizedTenantRoles(tx, userId);
    return roles.find((r) => r.tenantId === tenantId) ?? null;
  }

  private async isActiveTenantAdmin(tx: any, userId: string, tenantId: string): Promise<boolean> {
    const role = await this.tenantRoleOf(tx, userId, tenantId);
    if (!role) return false;
    const u = await tx.user.findFirst({ where: { id: userId, deletedAt: null, status: 'ACTIVE' }, select: { agencyId: true } });
    if (!u) return false;
    return tenantRoleSatisfies(tx, role, u.agencyId ?? null, TenantsService.MEMBERS_REQUIREMENT);
  }

  /** Number of active tenant administrators of `tenantId` as this transaction sees it. */
  private async countActiveTenantAdmins(tx: any, tenantId: string): Promise<number> {
    // Candidates: active users of the tenant (ACTIVE membership, or the home
    // tenant without a membership row) whose tenant or own role is named
    // System Admin; each is then confirmed with the authoritative resolver.
    const rows: Array<{ id: string }> = await tx.$queryRaw(Prisma.sql`
      SELECT DISTINCT u."id" AS "id"
        FROM "users" u
        LEFT JOIN "agencies" g ON g."id" = u."agencyId"
        LEFT JOIN "tenant_memberships" m ON m."userId" = u."id" AND m."tenantId" = ${tenantId}
       WHERE u."deletedAt" IS NULL AND u."status"::text = 'ACTIVE'
         AND (m."status"::text = 'ACTIVE' OR (m."id" IS NULL AND g."tenantId" = ${tenantId}))
         AND EXISTS (
           SELECT 1 FROM "roles" r
            WHERE r."deletedAt" IS NULL AND r."name" = 'System Admin'
              AND (r."id" = u."roleId" OR r."id" IN (SELECT mr."roleId" FROM "membership_roles" mr WHERE mr."membershipId" = m."id"))
         )`); // @tenant-reviewed: phase7a-rbac D-01 last-administrator count (one tenant)
    let n = 0;
    for (const r of rows) if (await this.isActiveTenantAdmin(tx, r.id, tenantId)) n++;
    return n;
  }

  private async assertNotLastAdmin(tx: any, tenantId: string, wasAdmin: boolean): Promise<void> {
    if (!wasAdmin) return;
    if ((await this.countActiveTenantAdmins(tx, tenantId)) === 0) {
      throw new ConflictException({
        code: 'TENANT.LAST_ADMINISTRATOR',
        message: 'The last active administrator of this company cannot be removed or demoted',
      });
    }
  }

  /** No escalation: a caller never hands out a permission it does not hold itself. */
  private async assertNoEscalation(tx: any, roleId: string | null, callerPerms: Set<string>): Promise<void> {
    if (!roleId) return;
    const grants = await resolveEffectivePermissions(tx, { roleId, roleSource: 'membership', agencyId: null });
    const missing = [...grants].filter((p) => !callerPerms.has(p));
    if (missing.length) {
      throw new ForbiddenException({
        code: 'TENANT.ROLE_ASSIGNMENT_FORBIDDEN',
        message: 'This role grants permissions you do not hold',
        missingPermissions: missing.length,
      });
    }
  }

  private async assertHierarchy(tx: any, targetUserId: string, actorId: string, code: string): Promise<void> {
    // Phase 3.17 hierarchy, kept: only a SUPER PlatformAdmin changes the
    // tenant access of a SUPER PlatformAdmin.
    const [targetPa, actorPa] = await Promise.all([
      tx.platformAdmin.findUnique({ where: { userId: targetUserId }, select: { level: true } }),
      tx.platformAdmin.findUnique({ where: { userId: actorId }, select: { level: true } }),
    ]);
    if (targetPa?.level === 'SUPER' && actorPa?.level !== 'SUPER') throw new ForbiddenException({ code });
  }

  private async membershipState(tx: any, userId: string, tenantId: string) {
    const m = await tx.tenantMembership.findUnique({
      where: { userId_tenantId: { userId, tenantId } }, select: { id: true, status: true },
    });
    const roleRows: Array<{ roleId: string }> = m
      ? await tx.membershipRole.findMany({ where: { membershipId: m.id }, select: { roleId: true } })
      : [];
    const effective = await this.tenantRoleOf(tx, userId, tenantId);
    return {
      membership: m,
      state: {
        status: m?.status ?? null,
        tenantRoleIds: roleRows.map((r) => r.roleId),
        effectiveRole: effective ? { id: effective.roleId, name: effective.roleName, source: effective.source } : null,
      },
    };
  }

  private async auditInTx(tx: any, a: {
    actorId: string; action: string; tenantId: string; targetUserId: string; platform: boolean;
    previous: Record<string, unknown> | null; next: Record<string, unknown> | null; reason?: string;
  }): Promise<void> {
    await tx.platformAuditLog.create({
      data: {
        actorId: a.actorId,
        action: a.action,
        reason: a.reason ?? 'tenant-mgmt-ui',
        tenantId: a.tenantId,
        target: {
          tenantId: a.tenantId,
          targetUserId: a.targetUserId,
          authority: a.platform ? 'PLATFORM' : 'TENANT_ADMIN',
          previous: a.previous,
          next: a.next,
        } as any,
      },
    });
  }

  /**
   * Phase 1.2 (BD-05) — assign (or clear, roleId = null) the role a member
   * holds IN THIS TENANT. Stored in the existing MembershipRole table (no
   * schema change). One role per membership; a tenant role replaces any
   * previous one. Granting platform authority is NOT possible here
   * (PlatformAdmin rows are managed separately by a platform SUPER).
   * Phase 7A-RBAC (D-01): see the transaction contract above.
   */
  async setMembershipRole(tenantId: string, userId: string, roleId: string | null, caller: MembershipCaller) {
    const actorId = String(caller?.id ?? '');
    if (userId === actorId) throw new ForbiddenException({ code: 'TENANT.SELF_MODIFICATION_FORBIDDEN' });
    return this.inMembershipTx(tenantId, caller, async (tx, { platform, callerPerms }) => {
      const before = await this.membershipState(tx, userId, tenantId);
      if (!before.membership) throw new NotFoundException({ code: 'TENANT.MEMBERSHIP_NOT_FOUND' });
      await this.assertHierarchy(tx, userId, actorId, 'TENANT.SUPER_ROLE_CHANGE_REQUIRES_SUPER');
      let role: { id: string; name: string } | null = null;
      if (roleId) {
        role = await tx.role.findFirst({ where: { id: roleId, deletedAt: null }, select: { id: true, name: true } });
        if (!role) throw new NotFoundException({ code: 'ROLE.NOT_FOUND', message: 'Role not found' });
        await this.assertNoEscalation(tx, role.id, callerPerms);
      }
      const wasAdmin = await this.isActiveTenantAdmin(tx, userId, tenantId);
      await tx.membershipRole.deleteMany({ where: { membershipId: before.membership.id } });
      if (role) await tx.membershipRole.create({ data: { membershipId: before.membership.id, roleId: role.id } });
      const after = await this.membershipState(tx, userId, tenantId);
      // Clearing a tenant role can expose the home role: no escalation either.
      if (!role && after.state.effectiveRole?.id && after.state.effectiveRole.id !== before.state.effectiveRole?.id) {
        await this.assertNoEscalation(tx, after.state.effectiveRole.id, callerPerms);
      }
      await this.assertNotLastAdmin(tx, tenantId, wasAdmin);
      await this.auditInTx(tx, {
        actorId, action: 'TENANT_MEMBERSHIP_ROLE_SET', tenantId, targetUserId: userId, platform,
        previous: { userId, membershipId: before.membership.id, ...before.state },
        next: { userId, membershipId: before.membership.id, roleId: role?.id ?? null, roleName: role?.name ?? null, ...after.state },
      });
      return { membershipId: before.membership.id, tenantRole: role };
    });
  }

  async grantMembership(tenantId: string, userId: string, caller: MembershipCaller) {
    const actorId = String(caller?.id ?? '');
    if (userId === actorId) throw new ForbiddenException({ code: 'TENANT.SELF_MODIFICATION_FORBIDDEN' });
    return this.inMembershipTx(tenantId, caller, async (tx, { platform, callerPerms }) => {
      const u = await tx.user.findFirst({ where: { id: userId, deletedAt: null }, select: { id: true, email: true } });
      if (!u) throw new NotFoundException({ code: 'USER.NOT_FOUND' });
      const before = await this.membershipState(tx, userId, tenantId);
      let row: any;
      let action = 'TENANT_MEMBERSHIP_GRANT_IDEMPOTENT';
      if (before.membership && before.membership.status === 'ACTIVE') {
        row = before.membership;
      } else if (before.membership) {
        await this.assertHierarchy(tx, userId, actorId, 'TENANT.SUPER_REVOKE_REQUIRES_SUPER');
        row = await tx.tenantMembership.update({
          where: { id: before.membership.id },
          data: { status: 'ACTIVE', joinedAt: new Date() },
        });
        action = 'TENANT_MEMBERSHIP_REACTIVATED';
      } else {
        row = await tx.tenantMembership.create({
          data: { userId, tenantId, status: 'ACTIVE', invitedBy: actorId, joinedAt: new Date() },
        });
        action = 'TENANT_MEMBERSHIP_GRANTED';
      }
      const after = await this.membershipState(tx, userId, tenantId);
      // A reactivated membership restores its tenant role (or the home role):
      // the caller must hold every permission that role grants.
      if (after.state.effectiveRole?.id && after.state.effectiveRole.id !== before.state.effectiveRole?.id) {
        await this.assertNoEscalation(tx, after.state.effectiveRole.id, callerPerms);
      }
      await this.auditInTx(tx, {
        actorId, action, tenantId, targetUserId: userId, platform,
        previous: before.membership ? { userId, membershipId: before.membership.id, ...before.state } : null,
        next: { userId, email: u.email, membershipId: row.id, ...after.state },
      });
      return row;
    });
  }

  async revokeMembership(tenantId: string, userId: string, caller: MembershipCaller) {
    const actorId = String(caller?.id ?? '');
    // Nobody removes their own membership (a SUPER would lock itself out; a
    // tenant admin would bypass the last-administrator guard).
    if (userId === actorId) throw new ForbiddenException({ code: 'TENANT.SELF_REVOKE_FORBIDDEN' });
    return this.inMembershipTx(tenantId, caller, async (tx, { platform }) => {
      const before = await this.membershipState(tx, userId, tenantId);
      if (!before.membership) throw new NotFoundException({ code: 'TENANT.MEMBERSHIP_NOT_FOUND' });
      // Phase 3.17 — protect SUPER PlatformAdmins. Only another SUPER can
      // revoke a SUPER user's tenant membership.
      await this.assertHierarchy(tx, userId, actorId, 'TENANT.SUPER_REVOKE_REQUIRES_SUPER');
      const wasAdmin = await this.isActiveTenantAdmin(tx, userId, tenantId);
      const updated = await tx.tenantMembership.update({ where: { id: before.membership.id }, data: { status: 'REMOVED' } });
      await this.assertNotLastAdmin(tx, tenantId, wasAdmin);
      const after = await this.membershipState(tx, userId, tenantId);
      await this.auditInTx(tx, {
        actorId, action: 'TENANT_MEMBERSHIP_REVOKED', tenantId, targetUserId: userId, platform,
        previous: { userId, membershipId: before.membership.id, ...before.state },
        next: { userId, membershipId: before.membership.id, ...after.state },
      });
      return updated;
    });
  }
}
