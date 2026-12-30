import { Controller, Get, Delete, Query, Param, UseGuards, HttpCode, HttpStatus } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiQuery } from '@nestjs/swagger';
import { LogsService } from './logs.service';
import { LogListQueryDto, LogStatsQueryDto } from './dto/logs-query.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { PlatformOnly } from '../auth/tenant-authority';

@ApiTags('Logs')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('logs')
export class LogsController {
  constructor(private readonly logsService: LogsService) {}

  @Get()
  @Roles('System Admin', 'HR Manager', 'Compliance Officer', 'Recruiter', 'Finance', 'Read Only')
  @RequirePermission('logs:read')
  @ApiOperation({ summary: 'Get audit logs – scoped to the caller\'s visibility' })
  findAll(@Query() query: LogListQueryDto, @CurrentUser() caller: any) {
    return this.logsService.findAll(
      query,
      query,
      { role: caller.role, userId: caller.id, agencyId: caller.agencyId, agencyIsSystem: caller.agencyIsSystem, sessionTenantId: caller.tenantId ?? null },
    );
  }

  @Get('stats')
  @Roles('System Admin', 'HR Manager', 'Compliance Officer', 'Recruiter', 'Finance', 'Read Only')
  @RequirePermission('logs:read')
  @ApiOperation({ summary: 'Get audit log statistics – scoped to the caller\'s visibility' })
  getStats(@CurrentUser() caller: any, @Query() { tenantId }: LogStatsQueryDto) {
    return this.logsService.getStats(
      { role: caller.role, userId: caller.id, agencyId: caller.agencyId, agencyIsSystem: caller.agencyIsSystem, tenantId, sessionTenantId: caller.tenantId ?? null },
    );
  }

  /** Clear all logs, optionally filtered by date range or entity. System Admin only. */
  @Delete()
  @Roles('System Admin')
  // Phase 1.2 (BD-01): clears audit entries of EVERY tenant.
  @PlatformOnly('SUPER')
  @RequirePermission('logs:delete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Clear audit logs (System Admin only)' })
  @ApiQuery({ name: 'fromDate', required: false })
  @ApiQuery({ name: 'toDate', required: false })
  @ApiQuery({ name: 'entity', required: false })
  clearLogs(
    @Query('fromDate') fromDate?: string,
    @Query('toDate') toDate?: string,
    @Query('entity') entity?: string,
  ) {
    return this.logsService.clearLogs({ fromDate, toDate, entity });
  }

  /** Delete a single log entry. System Admin only. */
  @Delete(':id')
  @Roles('System Admin')
  @RequirePermission('logs:delete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Delete a single log entry (System Admin only)' })
  deleteOne(@Param('id') id: string, @CurrentUser() caller: any) {
    return this.logsService.deleteOne(id, caller);
  }
}
