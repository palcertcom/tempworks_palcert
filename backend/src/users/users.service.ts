import { Injectable, NotFoundException, ConflictException, ForbiddenException, BadRequestException } from '@nestjs/common';
import { assertIanaTimeZone, normalizeOwnLanguage, validateProfileNotificationPrefs } from './own-account-preferences';
import { contentMatchesDeclared } from '../common/storage/content-sniff';
import { guardString, guardBoolean, guardEnum, guardInt, guardStringArray } from '../common/validation/body-guards';
import * as bcrypt from 'bcryptjs';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../common/storage/storage.service';
import { AuditLogService } from '../logs/audit-log.service';
import { EmailService } from '../email/email.service';
import { AuthService } from '../auth/auth.service';
import { NotificationsService } from '../notifications/notifications.service';
import { NOTIF_EVENTS } from '../notifications/notification-events';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { UpdatePreferencesDto } from './dto/update-preferences.dto';
import { PaginationDto } from '../common/dto/pagination.dto';
import { PaginatedResponse } from '../common/dto/pagination-response.dto';
import { canReachTenantRecord } from '../auth/tenant-authority';
import { revalidateActorInTx } from '../auth/actor-revalidation';
import { adminTenantsOf, assertAdministrationKept, lockTenantMembers, relatedTenantsOf } from '../tenants/tenant-admin-invariant';
import { NewUserAssignment, NewUserAssignmentInput, NewUserCaller, resolveNewUserAssignment } from './new-user-assignment';
import { imageNotFound } from '../common/storage/personal-image';

// Fields that only System Admin / HR Manager can change
const ADMIN_ONLY_FIELDS: (keyof UpdateUserDto)[] = [
  'email', 'roleId', 'agencyId', 'status', 'firstName', 'lastName',
  'startDate', 'department', 'jobTitle',
];

// Directory responses may contain active members whose home agency belongs
// to another tenant. Keep the member, but do not disclose that agency.
// The extra tenant stamp is used for projection only, never returned.
function directoryAgency(row: any, platform: boolean, tenant: string | null | undefined) {
  const { tenantId, ...publicAgency } = row.agency ?? {};
  if (!platform && tenant !== undefined && (!tenant || tenantId !== tenant)) {
    return { ...row, agencyId: null, agency: null };
  }
  return { ...row, agency: row.agency ? publicAgency : null };
}

@Injectable()
export class UsersService {
  constructor(
    private prisma: PrismaService,
    private storage: StorageService,
    private auditLog: AuditLogService,
    private emailService: EmailService,
    private authService: AuthService,
    private notifications: NotificationsService,
  ) {}

  private async getRoleName(roleId: string): Promise<string | null> {
    const role = await this.prisma.role.findUnique({ where: { id: roleId }, select: { name: true } });
    return role?.name ?? null;
  }

  // ---------------------------------------------------------------------------
  // User number sequence
  // ---------------------------------------------------------------------------
  private async getNextUserNumber(): Promise<string> {
    // Use a raw upsert approach: find-or-create then increment atomically
    try {
      // Try to increment an existing sequence row
      const existing = await this.prisma.userNumberSequence.findFirst();
      if (existing) {
        const updated = await this.prisma.userNumberSequence.update({
          where: { id: existing.id },
          data: { current: { increment: 1 } },
        });
        const n = updated.current;
        return n > 9999 ? `U${n}` : `U${String(n).padStart(4, '0')}`;
      } else {
        // Seed the sequence: start at 1
        const created = await this.prisma.userNumberSequence.create({
          data: { current: 1 },
        });
        const n = created.current;
        return n > 9999 ? `U${n}` : `U${String(n).padStart(4, '0')}`;
      }
    } catch {
      // Fallback: use active user count + 1
      const count = await this.prisma.user.count({ where: { deletedAt: null } });
      const n = count + 1;
      return n > 9999 ? `U${n}` : `U${String(n).padStart(4, '0')}`;
    }
  }

  // ---------------------------------------------------------------------------
  // Full user select (no sensitive fields)
  // ---------------------------------------------------------------------------
  private get fullUserSelect() {
    return {
      id: true,
      userNumber: true,
      email: true,
      firstName: true,
      middleName: true,
      lastName: true,
      phone: true,
      dateOfBirth: true,
      gender: true,
      citizenship: true,
      addressLine1: true,
      addressLine2: true,
      city: true,
      country: true,
      postalCode: true,
      jobTitle: true,
      department: true,
      startDate: true,
      photoUrl: true,
      status: true,
      roleId: true,
      agencyId: true,
      preferredLanguage: true,
      timeZone: true,
      notificationPrefs: true,
      failedLoginAttempts: true,
      lockedAt: true,
      twoFactorEnabled: true,
      lastLoginAt: true,
      createdById: true,
      createdAt: true,
      updatedAt: true,
      // Agency-user approval state + per-user manager overrides. The
      // frontend needs these to decide whether Agency Manager sees
      // Edit / Delete buttons and whether Tempworks admin sees the
      // Approve / Allow-manager-edit / Allow-manager-delete controls.
      approvalStatus: true,
      approvedAt: true,
      approvedById: true,
      allowManagerView: true,
      allowManagerEdit: true,
      allowManagerDelete: true,
    };
  }

  // ---------------------------------------------------------------------------
  // Find all
  // ---------------------------------------------------------------------------
  async findAll(
    query: PaginationDto & { roleId?: string; agencyId?: string; status?: string; tenantId?: string },
    callerRole?: string,
    callerAgencyId?: string,
    callerAgencyIsSystem?: boolean,
    callerId?: string,
    directoryTenant?: string | null,
  ) {
    const { page = 1, limit = 20, search, sortBy = 'createdAt', sortOrder = 'desc', roleId, status } = query;
    const skip = (Number(page) - 1) * Number(limit);

    const where: any = { deletedAt: null };

    // External tenants (any user attached to an agency that isn't the
    // Tempworks root) can only see users inside their own agency —
    // regardless of role name. Tempworks-internal users retain the
    // historical "hide System Admin from non-admins" rule.
    const isExternalTenant = !!callerAgencyId && callerAgencyIsSystem !== true;
    if (isExternalTenant) {
      where.agencyId = callerAgencyId;
      // Hide approved users whose allowManagerView override was
      // turned off by a Tempworks admin. Pending users and those
      // with allowManagerView=true (the default) stay visible.
      // Phase 1.2: AND-ed so a search cannot replace the visibility rule.
      where.AND = [...(where.AND ?? []), {
        OR: [
          { approvalStatus: { not: 'APPROVED' } as any },
          { allowManagerView: true },
        ],
      }];
    } else {
      if (callerRole !== 'System Admin') {
        where.AND = [{ role: { name: { not: 'System Admin' } } }];
      }
      if (query.agencyId) where.agencyId = query.agencyId;
      // Phase 3.22 — tenant filter. Internal callers (System Admin /
      // PlatformAdmin) get the global view by default but can narrow
      // by tenant via the User Management screen's Tenant dropdown.
      // Match users whose agency.tenantId resolves to the chosen
      // tenant (primary attribution for tenant-scoped users) OR who
      // hold an active TenantMembership for it (covers SUPER /
      // multi-tenant members whose primary agency lives elsewhere).
      // TenantMembership has no `user` back-relation in the schema,
      // so we resolve the matching userIds in a separate query and
      // OR them into the where clause. Wrapped in AND so a
      // concurrent OR (search) composes cleanly.
      if (query.tenantId) {
        const memberRows = await this.prisma.tenantMembership.findMany({
          where: { tenantId: query.tenantId, status: 'ACTIVE' as any },
          select: { userId: true },
        });
        const memberUserIds = memberRows.map(r => r.userId);
        const tenantOr = {
          OR: [
            { agency: { tenantId: query.tenantId } },
            // Sentinel '__none__' keeps the IN clause non-empty when
            // there are zero memberships — Prisma's `in: []` short-
            // circuits to no match, which is the behaviour we want.
            { id: { in: memberUserIds.length > 0 ? memberUserIds : ['__none__'] } },
          ],
        };
        where.AND = [...(where.AND ?? []), tenantOr];
      }
    }

    if (search) {
      where.OR = [
        { firstName: { contains: search, mode: 'insensitive' } },
        { lastName: { contains: search, mode: 'insensitive' } },
        { email: { contains: search, mode: 'insensitive' } },
        { userNumber: { contains: search, mode: 'insensitive' } },
      ];
    }
    if (roleId) where.roleId = roleId;
    if (status) where.status = status;

    const [data, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        skip,
        take: Number(limit),
        orderBy: [{ [sortBy]: sortOrder }, { id: sortOrder }],
        select: {
          ...this.fullUserSelect,
          role: { select: { id: true, name: true } },
          agency: { select: { id: true, name: true, tenantId: true } },
        },
      }),
      this.prisma.user.count({ where }),
    ]);

    // Phase 3.14/3.15 — attach PlatformAdmin level for the badge in the
    // UI list. Visible only to SUPER PlatformAdmin viewers; for every
    // other caller the field is omitted entirely so the SUPER badge
    // does not leak through the list response.
    try {
      const callerPa = callerId
        ? await (this.prisma as any).platformAdmin.findUnique({
            where: { userId: callerId }, select: { level: true },
          })
        : null;
      if (callerPa?.level === 'SUPER') {
        const ids = data.map((u: any) => u.id);
        if (ids.length) {
          const pas = await (this.prisma as any).platformAdmin.findMany({
            where: { userId: { in: ids } },
            select: { userId: true, level: true },
          });
          const byId = new Map<string, string>(pas.map((p: any) => [p.userId, p.level]));
          for (const u of data as any[]) {
            u.platformAdmin = { level: byId.get(u.id) ?? 'NONE' };
          }
        }
      }
    } catch { /* table may not exist yet in some envs */ }

    return PaginatedResponse.create(
      data.map(row => directoryAgency(row, callerAgencyIsSystem === true, directoryTenant)),
      total, page, limit,
    );
  }

  // ---------------------------------------------------------------------------
  // Find one
  // ---------------------------------------------------------------------------
  async findOne(id: string, callerRole?: string, callerAgencyId?: string, callerAgencyIsSystem?: boolean, callerId?: string, directoryTenant?: string | null) {
    const user = await this.prisma.user.findFirst({
      where: { id, deletedAt: null },
      include: {
        role: { include: { permissions: { include: { permission: true } } } },
        agency: { select: { id: true, name: true, country: true, tenantId: true } },
      },
    });
    if (!user) throw new NotFoundException({ code: 'USER.NOT_FOUND', message: 'User not found' });

    // Phase 7A-RBAC (S-1): the principal reading ITS OWN account (GET
    // /users/me, OwnAccount) is not subject to the user-directory visibility
    // rules below — those decide which OTHER users a role may see. Without
    // this, a user whose role in the selected tenant differs from its home
    // role, or an approved agency user with allowManagerView=false, could
    // not read its own profile.
    const ownAccount = !!callerId && callerId === id;

    // Agency Managers can only view users inside their own agency
    if (!ownAccount && callerRole === 'Agency Manager' && user.agencyId !== callerAgencyId) {
      throw new NotFoundException({ code: 'USER.NOT_FOUND', message: 'User not found' });
    }

    if (!ownAccount && callerRole !== 'System Admin' && (user as any).role?.name === 'System Admin') {
      throw new NotFoundException({ code: 'USER.NOT_FOUND', message: 'User not found' });
    }

    // External-tenant caller viewing an APPROVED agency user needs the
    // allowManagerView override on (or the row to still be pending).
    // Tempworks-root users (agency.isSystem) bypass. Default of the
    // column is true so existing data keeps current visibility.
    const isExternalTenantCaller =
      callerRole !== 'System Admin' && callerAgencyIsSystem !== true;
    if (!ownAccount && isExternalTenantCaller && user.agencyId) {
      const approval = (user as any).approvalStatus;
      const allowView = (user as any).allowManagerView;
      if (approval === 'APPROVED' && allowView === false) {
        throw new NotFoundException({ code: 'USER.NOT_FOUND', message: 'User not found' });
      }
    }

    const { passwordHash, refreshToken, ...result } = user as any;

    // Phase 3.14/3.15 — enrich with PlatformAdmin level for the User
    // edit page's "Platform Admin Access" card. Only visible when the
    // caller is the target themself (so /users/me always works) OR
    // when the caller is a SUPER PlatformAdmin. For every other viewer
    // the field is omitted entirely.
    // @tenant-reviewed: phase311-platform-admin-grant-revoke
    try {
      const selfLookup = !!callerId && callerId === id;
      let allowed = selfLookup;
      if (!allowed && callerId) {
        const callerPa = await (this.prisma as any).platformAdmin.findUnique({
          where: { userId: callerId }, select: { level: true },
        });
        allowed = callerPa?.level === 'SUPER';
      }
      if (allowed) {
        const pa = await (this.prisma as any).platformAdmin.findUnique({
          where: { userId: id },
          select: { level: true, grantedAt: true, grantedBy: true },
        });
        (result as any).platformAdmin = pa ? pa : { level: 'NONE' };
      }
    } catch { /* table may not exist yet */ }

    return directoryAgency(result, callerAgencyIsSystem === true, directoryTenant);
  }

  // ---------------------------------------------------------------------------
  // Create user — sets PENDING status, empty password, sends activation email
  // ---------------------------------------------------------------------------
  /** Phase 7A-RBAC (D-03): the route requirement re-checked inside each user's transaction. */
  private static readonly CREATE_REQUIREMENT = { roles: ['System Admin', 'Agency Manager'], permissions: ['users:create'] } as const;
  private static readonly IMPORT_REQUIREMENT = { roles: ['System Admin', 'HR Manager'], permissions: ['users:create'] } as const;

  private static emailTaken(): ConflictException {
    return new ConflictException({ code: 'USER.EMAIL_EXISTS', message: 'User with this email already exists' });
  }

  /**
   * Phase 7A-RBAC (D-03): one new user = one transaction —
   *   1. re-validate the caller on this connection (active account, session
   *      tenant / platform level, same role, route requirement);
   *   2. resolve role, agency and the ONE target tenant (new-user-assignment);
   *   3. create the user;
   *   4. create its membership in that tenant;
   *   5. write the audit entry;
   *   6. commit.
   * Any failure (membership, audit, duplicate e-mail) rolls the user back.
   * Nothing external (e-mail, notification) happens inside.
   */
  private async createUserInTx(
    caller: NewUserCaller,
    requirement: { roles: readonly string[]; permissions: readonly string[] },
    input: NewUserAssignmentInput,
    buildData: (a: NewUserAssignment) => Record<string, any>,
    audit: (u: any, a: NewUserAssignment, membershipId: string) => Record<string, any>,
    before?: (tx: any, a: NewUserAssignment) => Promise<void>,
  ): Promise<any> {
    try {
      return await (this.prisma as any).$transaction(async (tx: any) => {
        await revalidateActorInTx(tx, caller, { requirement });
        const assignment = await resolveNewUserAssignment(tx, input, caller);
        if (before) await before(tx, assignment);
        const data = buildData(assignment);
        if (await tx.user.findFirst({ where: { email: data.email }, select: { id: true } })) throw UsersService.emailTaken();
        const user = await tx.user.create({
          data,
          include: { role: { select: { id: true, name: true } }, agency: { select: { id: true, name: true, tenantId: true } } },
        });
        const membership = await tx.tenantMembership.create({
          data: { userId: user.id, tenantId: assignment.tenantId, status: 'ACTIVE', invitedBy: caller.id ?? null, joinedAt: new Date() },
          select: { id: true },
        });
        await this.auditLog.logInTx(tx, {
          userId: caller.id ?? undefined,
          action: 'CREATE',
          entity: 'User',
          entityId: user.id,
          tenantId: assignment.tenantId,
          changes: { ...audit(user, assignment, membership.id), tenantId: assignment.tenantId, agencyId: assignment.agencyId, membershipId: membership.id },
        } as any);
        return user;
      }, { timeout: 20000 });
    } catch (err: any) {
      if (err?.code === 'P2002') throw UsersService.emailTaken(); // concurrent duplicate submission
      throw err;
    }
  }

  async create(dto: CreateUserDto, caller: NewUserCaller) {
    const callerRole = caller?.role ?? undefined;
    const callerAgencyId = caller?.agencyId ?? undefined;
    const actorId = caller?.id ?? undefined;

    if (callerRole === 'Agency Manager') {
      if (!callerAgencyId) throw new ForbiddenException({ code: 'USER.AGENCY_NOT_ASSIGNED', message: 'Agency Manager has no agency assigned' });
      // Force the new user into the caller's agency — payload-supplied
      // agencyId is ignored so a manager can't seed another tenant.
      dto.agencyId = callerAgencyId;

      // Force the role to the seeded "Agency User" role regardless of
      // what the client sent. Covers the case where the UI would have
      // posted a different roleId either deliberately or due to a stale
      // state.
      const agencyUserRole = await this.prisma.role.findFirst({ where: { name: 'Agency User', deletedAt: null } });
      if (!agencyUserRole) {
        throw new ForbiddenException({ code: 'USER.AGENCY_ROLE_MISSING', message: '"Agency User" role is not configured. Contact a System Administrator.' });
      }
      dto.roleId = agencyUserRole.id;
    }

    const normalizedEmail = dto.email.trim().toLowerCase();
    if (await this.prisma.user.findFirst({ where: { email: normalizedEmail }, select: { id: true } })) throw UsersService.emailTaken();

    // Generate user number (a sequence: a rolled-back creation leaves a gap)
    const userNumber = await this.getNextUserNumber();

    // Hash password if provided, otherwise empty hash (activated via email)
    let passwordHash = '';
    let initialStatus: string = dto.status || 'PENDING';
    if (dto.password) {
      passwordHash = await bcrypt.hash(dto.password, 12);
      if (!dto.status) initialStatus = 'ACTIVE';
    }

    // Agency Manager submissions land in PENDING_APPROVAL until a Tempworks
    // admin approves. Admin/HR-created users are approved immediately.
    const approvalStatus: 'PENDING_APPROVAL' | 'APPROVED' =
      callerRole === 'Agency Manager' ? 'PENDING_APPROVAL' : 'APPROVED';
    const approvedAt = approvalStatus === 'APPROVED' ? new Date() : null;
    const approvedById = approvalStatus === 'APPROVED' ? actorId ?? null : null;

    const user = await this.createUserInTx(
      caller,
      UsersService.CREATE_REQUIREMENT,
      { roleId: dto.roleId, agencyId: dto.agencyId },
      (a) => ({
        email: normalizedEmail,
        passwordHash,
        firstName: dto.firstName,
        middleName: dto.middleName,
        lastName: dto.lastName,
        phone: dto.phone,
        roleId: a.roleId,
        agencyId: a.agencyId,
        status: initialStatus as any,
        userNumber,
        createdById: actorId,
        approvalStatus: approvalStatus as any,
        approvedAt: approvedAt as any,
        approvedById: approvedById as any,
        // Profile fields
        dateOfBirth: dto.dateOfBirth ? new Date(dto.dateOfBirth) : undefined,
        gender: dto.gender as any,
        citizenship: dto.citizenship,
        addressLine1: dto.addressLine1,
        addressLine2: dto.addressLine2,
        city: dto.city,
        country: dto.country,
        postalCode: dto.postalCode,
        jobTitle: dto.jobTitle,
        department: dto.department,
        startDate: dto.startDate ? new Date(dto.startDate) : undefined,
        // Preferences
        preferredLanguage: dto.preferredLanguage,
        timeZone: dto.timeZone,
      }),
      (u) => ({
        email: u.email,
        role: u.role?.name,
        userNumber,
        firstName: u.firstName,
        lastName: u.lastName,
        status: u.status,
      }),
      async (tx, a) => {
        // Enforce max users per agency limit using per-agency setting (Agency Manager).
        if (callerRole !== 'Agency Manager' || !a.agencyId) return;
        const agency = await tx.agency.findUnique({ where: { id: a.agencyId }, select: { maxUsersPerAgency: true } });
        const maxUsers = (agency as any)?.maxUsersPerAgency ?? 10;
        const currentCount = await tx.user.count({ where: { agencyId: a.agencyId, deletedAt: null } });
        if (currentCount >= maxUsers) {
          throw new ForbiddenException({
            code: 'USER.AGENCY_MAX_USERS',
            message: `Agency has reached the maximum user limit of ${maxUsers}. Contact a System Administrator to increase the limit.`,
            params: { maxUsers },
          });
        }
      },
    );

    // Generate activation token and send email (fire-and-forget) only when no password was provided
    if (!dto.password) {
      try {
        const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
        const token = await this.authService.generateUserActivationToken(user.id);
        this.emailService
          .sendActivationEmail(
            user.email,
            `${user.firstName} ${user.lastName}`,
            token,
            frontendUrl,
          )
          .catch(() => undefined);
      } catch {
        // Activation email failure must not fail user creation
      }
    }

    const { passwordHash: ph, refreshToken, ...result } = user as any;
    return result;
  }

  // ---------------------------------------------------------------------------
  // Update
  // ---------------------------------------------------------------------------
  /** Phase 7A-RBAC (REV-082): the route requirements re-checked inside the account-change transaction. */
  private static readonly UPDATE_REQUIREMENT = { roles: ['System Admin', 'HR Manager'], permissions: ['users:update'] } as const;
  private static readonly DELETE_REQUIREMENT = { roles: ['System Admin'], permissions: ['users:delete'] } as const;
  /** Account fields whose change can take tenant administration away from the user. */
  private static readonly AUTHORITY_FIELDS = ['status', 'roleId', 'agencyId'] as const;

  private static userNotFound(): NotFoundException {
    return new NotFoundException({ code: 'USER.NOT_FOUND', message: 'User not found' });
  }

  /**
   * Phase 7A-RBAC (REV-082) — one /users/:id account change (update or soft
   * deletion) in ONE transaction, completing the approved D-01 protection:
   *
   *   1. when the change can affect tenant administration (deletion, or a
   *      change of status, role or agency): the D-01 membership lock of every
   *      tenant related to the target (home tenant + every membership
   *      tenant), in ascending tenant-id order, BEFORE any row lock;
   *   2. the actor and target user rows locked in ascending id order (actor
   *      FOR SHARE, target FOR UPDATE), so two account changes cannot wait
   *      on each other in a cycle;
   *   3. the actor re-validated (active account, session tenant / platform
   *      authority, same role, the route requirement against CURRENT grants);
   *   4. the target re-read and kept within the caller's tenant (a target of
   *      another company is not found); the tenants it administers read
   *      under the locks (if its related tenants changed since the lock set
   *      was computed, the transaction restarts with the new set);
   *   5. the mutation;
   *   6. the last-administrator invariant re-evaluated for every tenant the
   *      target no longer administers (TENANT.LAST_ADMINISTRATOR, rollback);
   *   7. the audit rows written with tx (an audit failure rolls back);
   *   8. commit.
   */
  private async inUserAccountTx<T>(
    targetId: string,
    caller: NewUserCaller,
    requirement: { roles: readonly string[]; permissions: readonly string[] },
    guardAdministration: boolean,
    fn: (tx: any, target: any, verifyAdministration: () => Promise<void>) => Promise<T>,
  ): Promise<T> {
    if (!caller?.id) throw new ForbiddenException({ code: 'AUTH.TENANT_ACCESS_REVOKED', message: 'Tenant access is no longer valid' });
    const actorId = String(caller.id);
    for (let attempt = 0; ; attempt++) {
      const lockHint = guardAdministration ? await relatedTenantsOf(this.prisma, targetId) : [];
      try {
        return await (this.prisma as any).$transaction(async (tx: any) => {
          const locked = guardAdministration ? await lockTenantMembers(tx, lockHint) : [];
          for (const [rowId, mode] of UsersService.rowLockOrder(actorId, targetId)) {
            if (mode === 'UPDATE') {
              await tx.$queryRaw(Prisma.sql`SELECT u."id" FROM "users" u WHERE u."id" = ${rowId} FOR UPDATE`); // @tenant-reviewed: phase7a-rbac REV-082 target account row lock
            } else {
              await tx.$queryRaw(Prisma.sql`SELECT u."id" FROM "users" u WHERE u."id" = ${rowId} FOR SHARE`); // @tenant-reviewed: phase7a-rbac REV-082 actor account row lock
            }
          }
          await revalidateActorInTx(tx, caller, { requirement });
          const target = await tx.user.findFirst({
            where: { id: targetId, deletedAt: null },
            include: { role: { select: { id: true, name: true } }, agency: { select: { id: true, tenantId: true } } },
          });
          if (!target || !canReachTenantRecord(caller, target.agency?.tenantId ?? null)) throw UsersService.userNotFound();
          let adminBefore: string[] = [];
          if (guardAdministration) {
            const related = await relatedTenantsOf(tx, targetId);
            if (related.some((t) => !locked.includes(t))) throw new UsersService.LockSetChanged();
            adminBefore = await adminTenantsOf(tx, targetId);
          }
          return fn(tx, target, async () => {
            if (guardAdministration) await assertAdministrationKept(tx, targetId, adminBefore);
          });
        }, { timeout: 20000 });
      } catch (err) {
        if (err instanceof UsersService.LockSetChanged && attempt < 2) continue;
        if (err instanceof UsersService.LockSetChanged) {
          throw new ConflictException({ code: 'USER.CONCURRENT_CHANGE', message: 'The user was changed at the same time; please retry' });
        }
        throw err;
      }
    }
  }

  private static LockSetChanged = class extends Error {};

  /** Actor (FOR SHARE) and target (FOR UPDATE) rows in ascending id order; one FOR UPDATE when they are the same. */
  private static rowLockOrder(actorId: string, targetId: string): Array<[string, 'SHARE' | 'UPDATE']> {
    if (actorId === targetId) return [[targetId, 'UPDATE']];
    const rows: Array<[string, 'SHARE' | 'UPDATE']> = [[actorId, 'SHARE'], [targetId, 'UPDATE']];
    return rows.sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0));
  }

  /** A target outside the caller's tenant is not found (the same rule as the /users/:id sub-resources). */
  private static assertReachable(caller: NewUserCaller, target: any): void {
    if (!canReachTenantRecord(caller, target?.agency?.tenantId ?? null)) throw UsersService.userNotFound();
  }

  async update(id: string, dto: UpdateUserDto, caller: NewUserCaller) {
    const callerRole = caller?.role ?? undefined;
    const callerAgencyIsSystem = caller?.agencyIsSystem;
    const actorId = caller?.id ?? undefined;
    const existing = await this.findOne(id, callerRole);
    const reach = await this.prisma.user.findFirst({ where: { id, deletedAt: null }, select: { agency: { select: { tenantId: true } } } });
    UsersService.assertReachable(caller, reach);

    if (callerRole !== 'System Admin' && existing.role?.name === 'System Admin') {
      throw new ForbiddenException({ code: 'USER.SYSTEM_ADMIN_ONLY_EDIT', message: 'Only System Admins can edit System Admin users' });
    }

    if (callerRole !== 'System Admin' && dto.roleId) {
      const roleName = await this.getRoleName(dto.roleId);
      if (roleName === 'System Admin') {
        throw new ForbiddenException({ code: 'USER.SYSTEM_ADMIN_ONLY_ASSIGN', message: 'Only System Admins can assign the System Admin role' });
      }
    }

    // Closing the strand-a-SUPER vector: a user who currently holds
    // any PlatformAdmin grant must keep the System Admin role. If the
    // update would move them off System Admin while a platform-admin
    // row exists, block it — otherwise we'd leave platform authority
    // (agencyIsSystem=true, cross-tenant bypass) attached to a
    // tenant-scoped role. The platform-admin grant must be revoked
    // first (Edit User → Platform Admin Access → NONE).
    if (dto.roleId && existing.role?.name === 'System Admin') {
      const newRoleName = await this.getRoleName(dto.roleId);
      if (newRoleName !== 'System Admin') {
        const pa = await (this.prisma as any).platformAdmin.findUnique({
          where: { userId: id }, select: { level: true },
        });
        if (pa) {
          throw new ForbiddenException({
            code: 'PLATFORM_ADMIN.ROLE_CHANGE_BLOCKED',
            message: 'Revoke this user\'s platform admin access before changing their role away from System Admin',
          });
        }
      }
    }

    // Any caller sitting in a non-system tenant agency is subject to
    // the approval gate: once a user has been approved by Tempworks,
    // the tenant can only edit them again if a Tempworks admin has
    // explicitly flipped allowManagerEdit on. System Admin + HR
    // Manager (and anyone else) inside the Tempworks root agency
    // bypass this check.
    const isExternalTenantCaller =
      callerRole !== 'System Admin' && callerAgencyIsSystem !== true;
    if (isExternalTenantCaller) {
      const approval = (existing as any).approvalStatus;
      const allow    = (existing as any).allowManagerEdit;
      if (approval === 'APPROVED' && !allow) {
        throw new ForbiddenException({ code: 'USER.PROFILE_LOCKED_EDIT', message: 'This user has been approved by Tempworks. Ask a System Administrator to enable edits for this user.' });
      }
    }

    // Strip admin-only fields if caller is not System Admin or HR Manager
    const isAdminOrHR = callerRole === 'System Admin' || callerRole === 'HR Manager';
    const updateData: any = { ...dto };
    if (!isAdminOrHR) {
      for (const field of ADMIN_ONLY_FIELDS) {
        delete updateData[field];
      }
    }

    // Convert date strings to Date objects
    if (updateData.dateOfBirth) updateData.dateOfBirth = new Date(updateData.dateOfBirth);
    if (updateData.startDate) updateData.startDate = new Date(updateData.startDate);

    // Phase 7A-RBAC (REV-082): a change of status, role or agency can take
    // tenant administration away from the user → the D-01 invariant applies.
    const guardAdministration = UsersService.AUTHORITY_FIELDS.some((f) => updateData[f] !== undefined);

    return this.inUserAccountTx(id, caller, UsersService.UPDATE_REQUIREMENT, guardAdministration, async (tx, current, verifyAdministration) => {
      if (callerRole !== 'System Admin' && current.role?.name === 'System Admin') {
        throw new ForbiddenException({ code: 'USER.SYSTEM_ADMIN_ONLY_EDIT', message: 'Only System Admins can edit System Admin users' });
      }
      // Agency reassignment stays inside the caller's company (platform callers: any company).
      if (updateData.agencyId !== undefined && updateData.agencyId !== null && updateData.agencyId !== current.agencyId) {
        const agencies: Array<{ id: string; tenantId: string | null }> = await tx.$queryRaw(Prisma.sql`
          SELECT g."id" AS "id", g."tenantId" AS "tenantId" FROM "agencies" g
           WHERE g."id" = ${String(updateData.agencyId)} AND g."deletedAt" IS NULL FOR SHARE`); // @tenant-reviewed: phase7a-rbac REV-082 agency reassignment scope
        if (!agencies[0]) throw new NotFoundException({ code: 'AGENCY.NOT_FOUND', message: 'Agency not found' });
        if (!canReachTenantRecord(caller, agencies[0].tenantId)) {
          throw new ForbiddenException({ code: 'AGENCY.CROSS_TENANT', message: 'The agency belongs to another tenant' });
        }
      }

      // If admin is moving the user out of ACTIVE, terminate every live session:
      // null the refresh token so it can never be exchanged again. The JWT
      // strategy already re-checks user.status on every request, so any
      // outstanding access tokens are rejected on the next API call.
      const statusChangedToNonActive =
        updateData.status !== undefined
        && updateData.status !== 'ACTIVE'
        && current.status !== updateData.status;
      if (statusChangedToNonActive) {
        updateData.refreshToken = null;
      }

      const user = await tx.user.update({
        where: { id },
        data: updateData,
        include: { role: { select: { id: true, name: true } }, agency: { select: { id: true, name: true } } },
      });

      await verifyAdministration();

      await this.auditLog.logInTx(tx, {
        userId: actorId,
        action: 'UPDATE',
        entity: 'User',
        entityId: id,
        changes: updateData,
      });

      if (statusChangedToNonActive) {
        await this.auditLog.logInTx(tx, {
          userId: actorId,
          action: 'SESSIONS_TERMINATED',
          entity: 'User',
          entityId: id,
          changes: { reason: `Status changed to ${updateData.status}`, previousStatus: current.status },
        });
      }

      const { passwordHash, refreshToken, ...result } = user as any;
      return result;
    });
  }

  // ---------------------------------------------------------------------------
  // Update profile (self-edit — restricted fields only)
  // ---------------------------------------------------------------------------
  async updateProfile(userId: string, dto: UpdateProfileDto, actorId?: string) {
    // Only allow the explicitly safe self-edit fields
    const safeData: any = {};
    if (dto.phone !== undefined) safeData.phone = dto.phone;
    if (dto.dateOfBirth !== undefined) safeData.dateOfBirth = new Date(dto.dateOfBirth);
    if (dto.gender !== undefined) safeData.gender = dto.gender;
    if (dto.citizenship !== undefined) safeData.citizenship = dto.citizenship;
    if (dto.addressLine1 !== undefined) safeData.addressLine1 = dto.addressLine1;
    if (dto.addressLine2 !== undefined) safeData.addressLine2 = dto.addressLine2;
    if (dto.city !== undefined) safeData.city = dto.city;
    if (dto.country !== undefined) safeData.country = dto.country;
    if (dto.postalCode !== undefined) safeData.postalCode = dto.postalCode;

    const user = await this.prisma.user.update({
      where: { id: userId },
      data: safeData,
      include: { role: { select: { id: true, name: true } } },
    });

    await this.auditLog.log({
      userId: actorId || userId,
      action: 'UPDATE_PROFILE',
      entity: 'User',
      entityId: userId,
      changes: safeData,
    });

    const { passwordHash, refreshToken, ...result } = user as any;
    return result;
  }

  // ---------------------------------------------------------------------------
  // Update preferences
  // ---------------------------------------------------------------------------
  async updatePreferences(userId: string, dto: UpdatePreferencesDto, actorId?: string) {
    // Phase 7A-RBAC (S-1): validated values only (own-account-preferences.ts).
    const updateData: any = {};
    if (dto.preferredLanguage !== undefined) updateData.preferredLanguage = normalizeOwnLanguage(dto.preferredLanguage);
    if (dto.timeZone !== undefined) updateData.timeZone = assertIanaTimeZone(dto.timeZone);
    if (dto.notificationPrefs !== undefined) updateData.notificationPrefs = validateProfileNotificationPrefs(dto.notificationPrefs);

    const user = await this.prisma.user.update({
      where: { id: userId },
      data: updateData,
      include: { role: { select: { id: true, name: true } } },
    });

    await this.auditLog.log({
      userId: actorId || userId,
      action: 'UPDATE_PREFERENCES',
      entity: 'User',
      entityId: userId,
      changes: updateData,
    });

    const { passwordHash, refreshToken, ...result } = user as any;
    return result;
  }

  // ---------------------------------------------------------------------------
  // Upload photo
  // ---------------------------------------------------------------------------
  async uploadPhoto(userId: string, file: Express.Multer.File, actorId?: string) {
    const existing = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { photoUrl: true },
    });
    if (!existing) throw new NotFoundException({ code: 'USER.NOT_FOUND', message: 'User not found' });

    // Phase 7A-RBAC (S-1): the bytes must really be an image of the declared
    // type (the multipart Content-Type is client-controlled).
    if (!contentMatchesDeclared(file?.buffer, file?.mimetype)) {
      throw new BadRequestException({ code: 'GENERIC.FILE_CONTENT_MISMATCH', message: 'The file content is not a supported image', params: { field: 'photo' } });
    }
    const upload = await this.storage.uploadFile(file.buffer, {
      keyPrefix: `users/${userId}/avatars`,
      contentType: file.mimetype,
      originalName: file.originalname,
      inline: true,
    });

    const user = await this.prisma.user.update({
      where: { id: userId },
      data: { photoUrl: upload.url },
      include: { role: { select: { id: true, name: true } } },
    });

    if (existing.photoUrl && existing.photoUrl !== upload.url) {
      await this.storage.deleteFileByUrlOrKey(existing.photoUrl);
    }

    await this.auditLog.log({
      userId: actorId,
      action: 'UPLOAD_PHOTO',
      entity: 'User',
      entityId: userId,
      changes: { photoUrl: upload.url },
    });

    const { passwordHash, refreshToken, ...result } = user as any;
    return result;
  }

  // ---------------------------------------------------------------------------
  // Phase 3.14 admin bootstrap — set or clear a user's PlatformAdmin level.
  // Used by the User edit page. Writes a PlatformAuditLog row (best-effort).
  // @tenant-reviewed: phase311-platform-admin-grant-revoke
  async setPlatformAdminLevel(
    targetUserId: string,
    level: 'NONE' | 'SUPPORT' | 'OPERATOR' | 'SUPER',
    reason: string,
    actorUserId?: string,
  ) {
    if (!['NONE', 'SUPPORT', 'OPERATOR', 'SUPER'].includes(level)) {
      throw new BadRequestException({ code: 'PLATFORM_ADMIN.INVALID_LEVEL' });
    }
    // Phase 7A (E3): checked BEFORE any write — a non-string reason used to
    // make the platform audit insert fail (caught, silently) AFTER the level
    // had changed, leaving a privilege change with no audit record.
    guardString(reason, 'reason', { optional: true, nullable: true, max: 1000 });
    if (!actorUserId) {
      throw new ForbiddenException({ code: 'PLATFORM_ADMIN.MISSING_ACTOR' });
    }
    const actorPa = await (this.prisma as any).platformAdmin.findUnique({
      where: { userId: actorUserId }, select: { level: true },
    });
    if (!actorPa || actorPa.level !== 'SUPER') {
      throw new ForbiddenException({ code: 'PLATFORM_ADMIN.ACTOR_NOT_SUPER' });
    }
    if (actorUserId === targetUserId && level === 'NONE') {
      throw new ForbiddenException({ code: 'PLATFORM_ADMIN.SELF_REVOKE_FORBIDDEN' });
    }
    const target = await this.prisma.user.findFirst({
      where: { id: targetUserId, deletedAt: null },
      select: { id: true, role: { select: { name: true } } },
    });
    if (!target) throw new NotFoundException({ code: 'USER.NOT_FOUND', message: 'User not found' });

    // Core rule: platform-admin authority (any non-NONE level) may
    // only be granted to a user holding the tenant-level System Admin
    // role. Every level sets agencyIsSystem=true and bypasses tenant
    // isolation, so granting it to a tenant/agency-scoped user would
    // be a cross-tenant escalation. Revoking (NONE) is always allowed.
    if (level !== 'NONE' && target.role?.name !== 'System Admin') {
      throw new ForbiddenException({
        code: 'PLATFORM_ADMIN.TARGET_NOT_SYSTEM_ADMIN',
        message: 'Platform admin access can only be granted to System Admin users',
      });
    }

    const existing = await (this.prisma as any).platformAdmin.findUnique({
      where: { userId: targetUserId }, select: { level: true },
    });

    let action = 'PLATFORM_ADMIN_GRANT_IDEMPOTENT';
    if (level === 'NONE') {
      if (!existing) action = 'PLATFORM_ADMIN_REVOKE_IDEMPOTENT';
      else {
        await (this.prisma as any).platformAdmin.delete({ where: { userId: targetUserId } });
        action = 'PLATFORM_ADMIN_REVOKED';
      }
    } else if (!existing) {
      await (this.prisma as any).platformAdmin.create({
        data: { userId: targetUserId, level: level as any, grantedBy: actorUserId ?? null },
      });
      action = 'PLATFORM_ADMIN_GRANTED';
    } else if (existing.level !== level) {
      await (this.prisma as any).platformAdmin.update({
        where: { userId: targetUserId },
        data: { level: level as any, grantedBy: actorUserId ?? null, grantedAt: new Date() },
      });
      action = 'PLATFORM_ADMIN_LEVEL_CHANGED';
    }

    try {
      await (this.prisma as any).platformAuditLog.create({
        data: {
          actorId: actorUserId ?? 'system',
          action, reason: reason || 'admin-ui',
          target: { targetUserId, previousLevel: existing?.level ?? null, newLevel: level === 'NONE' ? null : level },
        },
      });
    } catch { /* table may not exist yet in some envs */ }

    return { action, targetUserId, level };
  }

  // ---------------------------------------------------------------------------
  // Unlock user
  // ---------------------------------------------------------------------------
  async unlockUser(userId: string, actorId?: string) {
    const existing = await this.prisma.user.findFirst({ where: { id: userId, deletedAt: null } });
    if (!existing) throw new NotFoundException({ code: 'USER.NOT_FOUND', message: 'User not found' });

    const user = await this.prisma.user.update({
      where: { id: userId },
      data: { failedLoginAttempts: 0, lockedAt: null },
      include: { role: { select: { id: true, name: true } } },
    });

    await this.auditLog.log({
      userId: actorId,
      action: 'USER_UNLOCKED',
      entity: 'User',
      entityId: userId,
      changes: { failedLoginAttempts: 0, lockedAt: null },
    });

    const { passwordHash, refreshToken, ...result } = user as any;
    return result;
  }

  // ---------------------------------------------------------------------------
  // Grant/revoke permission override
  // ---------------------------------------------------------------------------
  async setPermissionOverride(userId: string, permission: unknown, granted: unknown, actorId?: string) {
    // Phase 7A (E3): `granted` must be a boolean (missing => the row was created
    // with the DB default while the audit said PERMISSION_REVOKED) and the
    // permission must exist in the permission catalogue.
    guardString(permission, 'permission', { max: 100, nonEmpty: true });
    guardBoolean(granted, 'granted');
    if (!(await this.prisma.permission.findUnique({ where: { name: permission as string }, select: { id: true } }))) {
      throw new BadRequestException({ code: 'VALIDATION.ENUM_INVALID', message: 'Unknown permission', params: { field: 'permission' } });
    }
    const user = await this.prisma.user.findFirst({ where: { id: userId, deletedAt: null } });
    if (!user) throw new NotFoundException({ code: 'USER.NOT_FOUND', message: 'User not found' });

    const override = await this.prisma.agencyUserPermission.upsert({
      where: { userId_permission: { userId, permission: permission as string } },
      create: { userId, permission: permission as string, granted: granted as boolean, grantedById: actorId },
      update: { granted: granted as boolean, grantedById: actorId },
    });

    await this.auditLog.log({
      userId: actorId,
      action: granted === true ? 'PERMISSION_GRANTED' : 'PERMISSION_REVOKED',
      entity: 'User',
      entityId: userId,
      changes: { permission, granted },
    });

    return override;
  }

  async removePermissionOverride(userId: string, permission: string, actorId?: string) {
    const user = await this.prisma.user.findFirst({ where: { id: userId, deletedAt: null } });
    if (!user) throw new NotFoundException({ code: 'USER.NOT_FOUND', message: 'User not found' });

    try {
      await this.prisma.agencyUserPermission.delete({
        where: { userId_permission: { userId, permission } },
      });
    } catch {
      throw new NotFoundException({ code: 'USER.PERMISSION_OVERRIDE_NOT_FOUND', message: 'Permission override not found' });
    }

    await this.auditLog.log({
      userId: actorId,
      action: 'PERMISSION_OVERRIDE_REMOVED',
      entity: 'User',
      entityId: userId,
      changes: { permission },
    });

    return { message: 'Permission override removed' };
  }

  async getUserPermissions(userId: string) {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      include: {
        role: { include: { permissions: { include: { permission: true } } } },
        permissionOverrides: true,
      },
    });
    if (!user) throw new NotFoundException({ code: 'USER.NOT_FOUND', message: 'User not found' });

    const rolePermissions = (user as any).role?.permissions?.map((rp: any) => ({
      permission: rp.permission?.name,
      source: 'role',
      granted: true,
    })) ?? [];

    const overrides = (user as any).permissionOverrides?.map((po: any) => ({
      permission: po.permission,
      source: 'override',
      granted: po.granted,
    })) ?? [];

    return { rolePermissions, overrides };
  }

  // ---------------------------------------------------------------------------
  // Remove (soft delete)
  // ---------------------------------------------------------------------------
  async remove(id: string, caller: NewUserCaller) {
    const callerRole = caller?.role ?? undefined;
    const callerAgencyIsSystem = caller?.agencyIsSystem;
    const actorId = caller?.id ?? undefined;
    const existing = await this.findOne(id, callerRole);
    const reach = await this.prisma.user.findFirst({ where: { id, deletedAt: null }, select: { agency: { select: { tenantId: true } } } });
    UsersService.assertReachable(caller, reach);

    if (callerRole !== 'System Admin' && existing.role?.name === 'System Admin') {
      throw new ForbiddenException({ code: 'USER.SYSTEM_ADMIN_ONLY_DELETE', message: 'Only System Admins can delete System Admin users' });
    }

    // Any caller sitting in a non-system tenant agency is subject to
    // the delete approval gate — Agency Manager, tenant HR Manager,
    // tenant Recruiter, etc. all need an explicit allowManagerDelete
    // override on an approved user.
    const isExternalTenantCaller =
      callerRole !== 'System Admin' && callerAgencyIsSystem !== true;
    if (isExternalTenantCaller) {
      const approval = (existing as any).approvalStatus;
      const allow    = (existing as any).allowManagerDelete;
      if (approval === 'APPROVED' && !allow) {
        throw new ForbiddenException({ code: 'USER.PROFILE_LOCKED_DELETE', message: 'This user has been approved by Tempworks. Ask a System Administrator to enable deletion for this user.' });
      }
    }

    // Phase 7A-RBAC (REV-082): a soft deletion takes administration away in
    // every tenant the user administers → the D-01 invariant applies.
    return this.inUserAccountTx(id, caller, UsersService.DELETE_REQUIREMENT, true, async (tx, current, verifyAdministration) => {
      await tx.user.update({ where: { id }, data: { deletedAt: new Date(), deletedBy: actorId ?? null } });
      await verifyAdministration();
      await this.auditLog.logInTx(tx, {
        userId: actorId,
        action: 'DELETE',
        entity: 'User',
        entityId: id,
        changes: { email: current.email },
      });
      return { message: 'User deleted successfully' };
    });
  }

  // ---------------------------------------------------------------------------
  // Bulk import (CSV)
  // ---------------------------------------------------------------------------
  /** Phase 7A (E3): upper bound of one bulk import request. */
  static readonly BULK_IMPORT_MAX_RECORDS = 500;
  private static readonly BULK_IMPORT_STRING_FIELDS = [
    'email', 'firstName', 'middleName', 'lastName', 'phone', 'roleId', 'agencyId',
    'dateOfBirth', 'gender', 'citizenship', 'jobTitle', 'department',
  ] as const;

  async bulkImport(
    records: unknown,
    caller: NewUserCaller,
  ): Promise<{ success: number; failed: number; errors: string[]; rows: Array<{ row: number; ok: boolean; userId?: string; code?: string }> }> {
    // Phase 7A (E3): a non-array body was a TypeError (500) and there was no
    // size cap. Phase 7A-RBAC (D-03): every row is ONE transaction with the
    // same assignment policy and membership creation as a single create; a
    // rejected row reports a controlled reason and changes nothing; the
    // import as a whole stays per-row (not all-or-nothing). Imported users
    // are PENDING without a password (no activation e-mail, as before).
    const actorId = caller?.id ?? undefined;
    if (!Array.isArray(records)) {
      throw new BadRequestException({ code: 'VALIDATION.ARRAY_EXPECTED', message: 'records must be a list', params: { field: 'records' } });
    }
    if (records.length > UsersService.BULK_IMPORT_MAX_RECORDS) {
      throw new BadRequestException({ code: 'VALIDATION.MAX_VALUE', message: `At most ${UsersService.BULK_IMPORT_MAX_RECORDS} records per import`, params: { field: 'records', max: UsersService.BULK_IMPORT_MAX_RECORDS } });
    }
    let success = 0;
    let failed = 0;
    const errors: string[] = [];
    const rows: Array<{ row: number; ok: boolean; userId?: string; code?: string }> = [];
    const reject = (i: number, code: string, message: string) => {
      failed++;
      errors.push(`Row ${i + 1}: ${message}`);
      rows.push({ row: i + 1, ok: false, code });
    };

    for (let i = 0; i < records.length; i++) {
      const record: any = records[i];

      if (!record || typeof record !== 'object' || Array.isArray(record)
        || UsersService.BULK_IMPORT_STRING_FIELDS.some((f) => record[f] !== undefined && record[f] !== null && typeof record[f] !== 'string')) {
        reject(i, 'VALIDATION.INVALID_RECORD', 'Invalid record (text values expected)');
        continue;
      }

      // Validate required fields
      if (!record.email || !record.firstName || !record.lastName || !record.roleId) {
        reject(i, 'VALIDATION.REQUIRED', 'Missing required fields (email, firstName, lastName, roleId)');
        continue;
      }

      const bulkEmail = record.email.trim().toLowerCase();
      try {
        const userNumber = await this.getNextUserNumber();
        const user = await this.createUserInTx(
          caller,
          UsersService.IMPORT_REQUIREMENT,
          { roleId: record.roleId, agencyId: record.agencyId, tenantId: record.tenantId },
          (a) => ({
            email: bulkEmail,
            passwordHash: '',
            firstName: record.firstName,
            middleName: record.middleName,
            lastName: record.lastName,
            phone: record.phone,
            roleId: a.roleId,
            agencyId: a.agencyId,
            status: 'PENDING',
            userNumber,
            createdById: actorId,
            dateOfBirth: record.dateOfBirth ? new Date(record.dateOfBirth) : undefined,
            gender: record.gender,
            citizenship: record.citizenship,
            jobTitle: record.jobTitle,
            department: record.department,
          }),
          (u) => ({ email: u.email, role: u.role?.name, userNumber, status: u.status, source: 'bulk-import', row: i + 1 }),
        );
        success++;
        rows.push({ row: i + 1, ok: true, userId: user.id });
      } catch (err: any) {
        const code: string = err?.response?.code ?? 'USER.IMPORT_ROW_FAILED';
        const known = typeof err?.getStatus === 'function' && err.getStatus() < 500;
        reject(i, known ? code : 'USER.IMPORT_ROW_FAILED',
          code === 'USER.EMAIL_EXISTS' ? `User with email ${record.email} already exists`
            : known ? String(err?.response?.message ?? code) : 'The user could not be created');
      }
    }

    if (success > 0) {
      await this.auditLog.log({
        userId: actorId,
        action: 'BULK_IMPORT',
        entity: 'User',
        entityId: 'bulk',
        changes: { success, failed, total: records.length },
      });
    }

    // Spec §4.11 — SYSTEM_BULK_JOB_RESULT auto-emit. The admin endpoint
    // (Stage 7) stays the manual lever; this fires automatically at
    // the tail of the real bulk-import flow so admins see the outcome
    // without polling. Success: NORMAL priority. Failure (any
    // skipped row): HIGH so the inbox surfaces it above routine
    // traffic.
    const ok = failed === 0;
    // Phase 1.3 (SEC-06): the result goes to the users of the importing
    // actor's (home) tenant — not to every user of every tenant. An actor
    // with no tenant (platform) is told alone.
    const importTenant = actorId
      ? ((await this.prisma.user.findUnique({ where: { id: actorId }, select: { agency: { select: { tenantId: true } } } }))?.agency?.tenantId ?? null)
      : null;
    const title = ok ? 'Bulk user import completed' : 'Bulk user import finished with errors';
    const body = ok
      ? `${success} user(s) imported successfully.`
      : `${success} imported, ${failed} failed. See system logs for row-level details.`;
    const i18n = {
      titleKey: 'events.systemBulkJobResult.title',
      messageKey: 'events.systemBulkJobResult.body',
      params: { jobId: 'bulk-users', success: ok, imported: success, failed, total: records.length },
    };
    const priority = ok ? 'NORMAL' : 'HIGH';
    if (importTenant) {
      this.notifications.notifyAllUsers(importTenant, NOTIF_EVENTS.SYSTEM_BULK_JOB_RESULT, title, body, 'SYSTEM', 'bulk-users', i18n, priority).catch(() => undefined);
    } else if (actorId) {
      this.notifications.notifyUsers([actorId], NOTIF_EVENTS.SYSTEM_BULK_JOB_RESULT, title, body, 'SYSTEM', 'bulk-users', i18n, priority).catch(() => undefined);
    }

    return { success, failed, errors, rows };
  }

  // ---------------------------------------------------------------------------
  // Bulk export
  // ---------------------------------------------------------------------------
  async bulkExport(query: any, callerRole?: string, callerAgencyId?: string): Promise<any[]> {
    const where: any = { deletedAt: null };

    if (callerRole === 'Agency Manager') {
      if (!callerAgencyId) throw new ForbiddenException({ code: 'USER.AGENCY_NOT_ASSIGNED', message: 'Agency Manager has no agency assigned' });
      where.agencyId = callerAgencyId;
    } else if (callerRole !== 'System Admin') {
      where.AND = [{ role: { name: { not: 'System Admin' } } }];
      if (query.agencyId) where.agencyId = query.agencyId;
    } else {
      if (query.agencyId) where.agencyId = query.agencyId;
    }

    if (query.search) {
      where.OR = [
        { firstName: { contains: query.search, mode: 'insensitive' } },
        { lastName: { contains: query.search, mode: 'insensitive' } },
        { email: { contains: query.search, mode: 'insensitive' } },
      ];
    }
    if (query.roleId) where.roleId = query.roleId;
    if (query.status) where.status = query.status;

    const users = await this.prisma.user.findMany({
      where,
      select: {
        ...this.fullUserSelect,
        role: { select: { id: true, name: true } },
        agency: { select: { id: true, name: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    // Ensure no sensitive fields leaked (already excluded via select)
    return users;
  }

  // ---------------------------------------------------------------------------
  // Agency user approval + manager override flags (Tempworks admin only)
  // ---------------------------------------------------------------------------
  async approveAgencyUser(id: string, actorId?: string) {
    const existing = await this.prisma.user.findFirst({ where: { id, deletedAt: null } });
    if (!existing) throw new NotFoundException({ code: 'USER.NOT_FOUND', message: 'User not found' });
    const user = await this.prisma.user.update({
      where: { id },
      data: {
        approvalStatus: 'APPROVED' as any,
        approvedById: actorId ?? null,
        approvedAt: new Date(),
      },
      include: { role: { select: { id: true, name: true } }, agency: { select: { id: true, name: true } } },
    });
    await this.auditLog.log({
      userId: actorId, action: 'APPROVE_AGENCY_USER', entity: 'User', entityId: id,
      changes: { previous: (existing as any).approvalStatus, next: 'APPROVED' },
    });
    const { passwordHash, refreshToken, ...result } = user as any;
    return result;
  }

  /**
   * Phase 1.2 (BD-01/BD-03) — by-id user administration reaches only users
   * whose home tenant is the caller's selected tenant (a platform principal
   * whose level covers the request reaches every tenant). The "System Admin"
   * role is a tenant administrator. A foreign user answers 404, like a
   * missing one.
   */
  /**
   * Phase 1.2 (BD-46): the stored avatar locator of `id`, for the
   * authenticated avatar route. Visible to the user itself and to principals
   * of the same tenant (the user's home tenant, or an ACTIVE membership of
   * the caller's selected tenant); platform principals reach every tenant.
   * Anything else is the generic image 404.
   */
  async avatarLocatorFor(caller: any, id: string): Promise<string | null> {
    const target = await this.prisma.user.findFirst({
      where: { id, deletedAt: null },
      select: { id: true, photoUrl: true, agency: { select: { tenantId: true } } },
    });
    if (!target) throw imageNotFound();
    if (caller?.id === target.id) return (target as any).photoUrl ?? null;
    if (canReachTenantRecord(caller, (target as any).agency?.tenantId ?? null)) return (target as any).photoUrl ?? null;
    const own = (caller?.tenantId ?? '').toString();
    if (own) {
      const m = await this.prisma.tenantMembership.findFirst({
        where: { userId: target.id, tenantId: own, status: 'ACTIVE' as any },
        select: { id: true },
      });
      if (m) return (target as any).photoUrl ?? null;
    }
    throw imageNotFound();
  }

  async assertUserReachable(caller: any, id: string): Promise<void> {
    const target = await this.prisma.user.findFirst({
      where: { id, deletedAt: null },
      select: { id: true, agency: { select: { tenantId: true } } },
    });
    if (!target || !canReachTenantRecord(caller, (target as any).agency?.tenantId ?? null)) {
      throw new NotFoundException({ code: 'USER.NOT_FOUND', message: 'User not found' });
    }
  }

  async setManagerOverride(
    id: string,
    flags: { allowManagerView?: boolean; allowManagerEdit?: boolean; allowManagerDelete?: boolean },
    actorId?: string,
  ) {
    // Phase 7A (E3): a non-boolean flag is refused (it was silently ignored,
    // so the caller was told the change succeeded when nothing changed).
    for (const f of ['allowManagerView', 'allowManagerEdit', 'allowManagerDelete'] as const) {
      guardBoolean((flags as any)?.[f], f, { optional: true });
    }
    const existing = await this.prisma.user.findFirst({ where: { id, deletedAt: null } });
    if (!existing) throw new NotFoundException({ code: 'USER.NOT_FOUND', message: 'User not found' });
    const data: any = {};
    if (typeof flags.allowManagerView === 'boolean')   data.allowManagerView   = flags.allowManagerView;
    if (typeof flags.allowManagerEdit === 'boolean')   data.allowManagerEdit   = flags.allowManagerEdit;
    if (typeof flags.allowManagerDelete === 'boolean') data.allowManagerDelete = flags.allowManagerDelete;
    const user = await this.prisma.user.update({
      where: { id }, data,
      include: { role: { select: { id: true, name: true } }, agency: { select: { id: true, name: true } } },
    });
    await this.auditLog.log({
      userId: actorId, action: 'SET_MANAGER_OVERRIDE', entity: 'User', entityId: id,
      changes: data,
    });
    const { passwordHash, refreshToken, ...result } = user as any;
    return result;
  }

  async getActivationLink(userId: string): Promise<{ url: string }> {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
    });
    if (!user) throw new NotFoundException({ code: 'USER.NOT_FOUND', message: 'User not found' });

    if (user.status !== 'PENDING' && user.status !== 'INACTIVE') {
      throw new BadRequestException({ code: 'AUTH.ACCOUNT_STATUS', message: 'Activation link is only available for PENDING or INACTIVE accounts' });
    }

    // Invalidate old unused tokens and generate a fresh one
    await this.prisma.activationToken.updateMany({
      where: { userId: user.id, usedAt: null },
      data: { usedAt: new Date() },
    });

    const token = await this.authService.generateUserActivationToken(userId);
    const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:5173';
    return { url: `${frontendUrl}/activate?token=${token}` };
  }
}
