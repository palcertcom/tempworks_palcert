import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { isSuperPlatformAdmin } from '../saas/platform-admin/super-tenant-edit';

interface CompanyProfileInput {
  name: string;
  legalName?: string;
  addressLine1?: string;
  addressLine2?: string;
  city?: string;
  postalCode?: string;
  country?: string;
  phone?: string;
  email?: string;
  vatNumber?: string;
  registrationNumber?: string;
  logoUrl?: string;
  footer?: string;
  isDefault?: boolean;
  /** SUPER-only — reassign profile to a specific tenant. Ignored for everyone else. */
  tenantId?: string | null;
}

/**
 * Company Export Profile = the company-details block printed on the
 * Excel timesheet header. Tenants may keep several profiles (own
 * holding co. + client cos.) and pick one at export time.
 */
@Injectable()
export class CompanyProfilesService {
  constructor(private readonly prisma: PrismaService) {}

  async list(callerTenantId?: string | null, requestedTenantId?: string | null, actorId?: string) {
    // SUPER may scope to any tenant via ?tenantId=… (and also see globals via
    // tenantId=__none__). Every other caller is locked to their own tenant.
    const where: any = { deletedAt: null };
    if (await isSuperPlatformAdmin(this.prisma, actorId)) {
      if (requestedTenantId === '__none__') where.tenantId = null;
      else if (requestedTenantId) where.tenantId = requestedTenantId;
      // omitted → all tenants (SUPER global view)
    } else if (callerTenantId) {
      where.tenantId = callerTenantId;
    }
    return (this.prisma as any).companyExportProfile.findMany({
      where,
      orderBy: [{ isDefault: 'desc' }, { name: 'asc' }],
    });
  }

  /**
   * Phase 1.3 — by-id access follows the list scope: a SUPER platform admin
   * reaches any profile; everyone else only the profiles of the SESSION
   * tenant (a foreign or tenant-less profile is the same 404 as a missing
   * one). Before Phase 1.3 get / update / remove had no tenant check.
   */
  async get(id: string, callerTenantId?: string | null, actorId?: string) {
    const profile = await (this.prisma as any).companyExportProfile.findUnique({ where: { id } });
    if (!profile || profile.deletedAt) {
      throw new NotFoundException('Company profile not found');
    }
    if (!(await isSuperPlatformAdmin(this.prisma, actorId)) && (!callerTenantId || profile.tenantId !== callerTenantId)) {
      throw new NotFoundException('Company profile not found');
    }
    return profile;
  }

  async create(rawDto: CompanyProfileInput, callerTenantId?: string | null, actorId?: string) {
    const dto = pickProfileFields(rawDto, true) as CompanyProfileInput; // Phase 1.3 (SEC-21): allowlist
    // Tenant policy:
    //   • SUPER may pick any existing tenant via dto.tenantId; absent →
    //     the caller's active tenant.
    //   • Everyone else: the row is pinned to the caller's active tenant.
    //     Any tenantId in the body is silently stripped (spoof guard).
    const { tenantId: requestedTenantId, ...rest } = dto;
    const isSuper = await isSuperPlatformAdmin(this.prisma, actorId);
    let tenantId: string | null = callerTenantId ?? null;
    if (isSuper && requestedTenantId !== undefined) {
      const trimmed = (requestedTenantId ?? '').toString().trim();
      if (trimmed) {
        const exists = await (this.prisma as any).tenant.findUnique({ where: { id: trimmed }, select: { id: true } });
        if (!exists) {
          throw new BadRequestException({ code: 'TENANT.NOT_FOUND', message: 'Selected tenant does not exist.', params: { tenantId: trimmed } });
        }
        tenantId = trimmed;
      } else {
        tenantId = null; // SUPER explicitly chose "no tenant"
      }
    }
    if (rest.isDefault) await this.clearDefault(tenantId);
    return (this.prisma as any).companyExportProfile.create({
      data: { ...rest, tenantId },
    });
  }

  async update(id: string, rawDto: Partial<CompanyProfileInput>, actorId?: string, callerTenantId?: string | null) {
    const existing = await this.get(id, callerTenantId, actorId);
    const dto = pickProfileFields(rawDto, false); // Phase 1.3 (SEC-21): allowlist
    const { tenantId: requestedTenantId, ...rest } = dto;
    // SUPER-only tenant reassignment; non-SUPER attempts are stripped.
    let nextTenantId: string | null | undefined;
    if (requestedTenantId !== undefined && await isSuperPlatformAdmin(this.prisma, actorId)) {
      const trimmed = (requestedTenantId ?? '').toString().trim();
      if (trimmed) {
        const exists = await (this.prisma as any).tenant.findUnique({ where: { id: trimmed }, select: { id: true } });
        if (!exists) {
          throw new BadRequestException({ code: 'TENANT.NOT_FOUND', message: 'Selected tenant does not exist.', params: { tenantId: trimmed } });
        }
        nextTenantId = trimmed;
      } else {
        nextTenantId = null;
      }
    }
    const effectiveTenantId = nextTenantId !== undefined ? nextTenantId : existing.tenantId;
    if (rest.isDefault) await this.clearDefault(effectiveTenantId);
    return (this.prisma as any).companyExportProfile.update({
      where: { id },
      data: { ...rest, ...(nextTenantId !== undefined ? { tenantId: nextTenantId } : {}) },
    });
  }

  async remove(id: string, callerTenantId?: string | null, actorId?: string) {
    await this.get(id, callerTenantId, actorId);
    return (this.prisma as any).companyExportProfile.update({
      where: { id },
      data: { deletedAt: new Date() },
    });
  }

  private async clearDefault(tenantId?: string | null) {
    await (this.prisma as any).companyExportProfile.updateMany({
      where: { tenantId: tenantId ?? null, isDefault: true, deletedAt: null },
      data: { isDefault: false },
    });
  }
}

/**
 * Phase 1.3 (SEC-21 inventory) — the writable profile fields. id, deletedAt,
 * timestamps and any other key are dropped; tenantId is passed on only to
 * the SUPER-only reassignment logic above. Values must be strings (or
 * null), isDefault a boolean; name is required on create.
 */
const PROFILE_STRING_FIELDS = ['name', 'legalName', 'addressLine1', 'addressLine2', 'city', 'postalCode', 'country', 'phone', 'email', 'vatNumber', 'registrationNumber', 'logoUrl', 'footer'] as const;
function pickProfileFields(raw: any, creating: boolean): Partial<CompanyProfileInput> {
  const bad = (field: string) => new BadRequestException({ code: 'COMPANY_PROFILE.INVALID_FIELD', message: 'Invalid company profile field', params: { field } });
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw bad('(body)');
  const out: any = {};
  for (const k of PROFILE_STRING_FIELDS) {
    if (!(k in raw) || raw[k] === undefined) continue;
    if (raw[k] !== null && typeof raw[k] !== 'string') throw bad(k);
    out[k] = raw[k];
  }
  if ('isDefault' in raw && raw.isDefault !== undefined) {
    if (typeof raw.isDefault !== 'boolean') throw bad('isDefault');
    out.isDefault = raw.isDefault;
  }
  if ('tenantId' in raw) out.tenantId = raw.tenantId;
  if (creating && (typeof out.name !== 'string' || !out.name.trim())) throw bad('name');
  if ('name' in out && out.name === null) throw bad('name');
  return out;
}
