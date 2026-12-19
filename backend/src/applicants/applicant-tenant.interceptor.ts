import { CallHandler, ExecutionContext, Injectable, NestInterceptor, NotFoundException } from '@nestjs/common';
import { Observable } from 'rxjs';
import { PrismaService } from '../prisma/prisma.service';
import { hasPlatformAuthority, recordTenantOf } from '../auth/tenant-authority';

/**
 * Phase 7A-RBAC (E3 finding, BD-05) — session-tenant gate for every
 * `/applicants/:id…` route.
 *
 * With the TenantPrisma pilot off, `ApplicantsService.findOne()` and the
 * by-id mutations that pre-check through it carried no tenant predicate, so
 * a caller working in tenant A could read or change (and, with
 * `applicants:delete`, soft-delete) a tenant-B applicant by id. Employees
 * already apply this rule at the detail route; this applies the same rule
 * to every applicant route with an `:id` parameter, before the handler runs:
 *
 *   - platform authority for this request (REV-039 operation level) → the
 *     route's own behaviour is unchanged;
 *   - a caller with a selected tenant → the record's tenant (own stamp,
 *     else its agency's) must be that tenant (or one of the authorized
 *     aggregate tenants), otherwise 404 APPLICANT.NOT_FOUND — a record of
 *     another tenant is indistinguishable from a missing one;
 *   - a caller without a selected tenant (legacy, BD-45 pending) → the
 *     existing scoping is unchanged, as `sessionTenantRecordWhere` does;
 *   - an id that does not exist → the handler's own not-found answer.
 *
 * Interceptors run after JwtAuthGuard and RolesGuard, so `request.user`
 * carries the request-scoped `agencyIsSystem` and the selected tenant.
 */
@Injectable()
export class ApplicantTenantInterceptor implements NestInterceptor {
  constructor(private readonly prisma: PrismaService) {}

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    const req = context.switchToHttp().getRequest();
    const id: unknown = req?.params?.id;
    const user = req?.user;
    if (typeof id === 'string' && id && user && !hasPlatformAuthority(user)) {
      const allowed = Array.isArray(user.readTenants)
        ? user.readTenants.map((t: any) => t.tenantId)
        : [(user.tenantId ?? '').toString().trim()].filter(Boolean);
      if (allowed.length > 0) {
        const rec = await this.prisma.applicant.findUnique({ // @tenant-reviewed: phase7a-rbac-applicant-tenant-gate (tenant lookup only)
          where: { id },
          select: { tenantId: true, agency: { select: { tenantId: true } } },
        });
        if (rec && !allowed.includes(recordTenantOf(rec) ?? '')) {
          throw new NotFoundException({ code: 'APPLICANT.NOT_FOUND', message: `Applicant ${id} not found`, params: { id } });
        }
      }
    }
    return next.handle();
  }
}
