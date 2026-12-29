import { Controller, Get, Header, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { PlatformOnly } from '../auth/tenant-authority';
import { PlatformFinancialReviewService } from './platform-financial-review.service';

/**
 * Phase 2B (PHASE2A-PD-1, approved 2026-12-19; doc 107 §5) — the independent,
 * read-only platform financial review API.
 *
 * Authorization (existing guards, no new role, permission or level):
 *   - JwtAuthGuard: an authenticated principal (live session).
 *   - @PlatformOnly('OPERATOR'): the authoritative platform principal of
 *     tenant-authority.ts — a live `platform_admins` row of level OPERATOR or
 *     SUPER, resolved per request (a revoked row denies the next request).
 *     SUPPORT is excluded. A role name, agency, client flag or tenant id never
 *     satisfies it (BD-01).
 *   - @RequirePermission('finance:read'): composed by AND (REV-081) — the
 *     effective finance:read permission of the principal's role in the
 *     selected tenant, resolved live (a revoked permission denies the next
 *     request).
 * Every request (page, filter, totals) passes the same guards; there is no
 * separate unauthenticated totals or detail path. Denials use the existing
 * guard responses (AUTH.PLATFORM_ADMIN_REQUIRED, AUTH.FORBIDDEN …), which
 * carry no financial data.
 *
 * The route lives outside `/finance` so it cannot collide with
 * `GET /finance/:id`.
 */
@ApiTags('Platform financial review')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('platform/financial-review')
export class PlatformFinancialReviewController {
  constructor(private readonly review: PlatformFinancialReviewService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @PlatformOnly('OPERATOR')
  @RequirePermission('finance:read')
  @ApiOperation({ summary: 'Platform-wide, read-only review of non-deleted financial records with stored vs derived tenant ownership (OPERATOR/SUPER + finance:read; audited)' })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'pageSize', required: false, description: '1–100, default 25' })
  @ApiQuery({ name: 'classification', required: false, description: 'ALL | MATCHING | INFERRED | CONFLICT | UNRESOLVED' })
  @ApiQuery({ name: 'tenantId', required: false, description: 'An existing tenant: rows whose stored or derived owner tenant is this tenant' })
  list(
    @CurrentUser() user: any,
    @Req() req: Request,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('classification') classification?: string,
    @Query('tenantId') tenantId?: string,
  ) {
    return this.review.review(
      { page, pageSize, classification, tenantId },
      { id: String(user?.id ?? ''), ip: req.ip ?? null, userAgent: (req.headers['user-agent'] as string | undefined) ?? null },
    );
  }
}
