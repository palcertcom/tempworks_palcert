import { PlatformAction } from '../auth/tenant-authority';
import {
  Controller, Get, Header, Optional, Patch, Param, Body, Query, UseGuards,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth, ApiParam, ApiQuery } from '@nestjs/swagger';
import { ComplianceService } from './compliance.service';
import { UpdateAlertDto } from './dto/update-alert.dto';
import { PaginationDto } from '../common/dto/pagination.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { documentPrincipal } from '../documents/document-access.policy';

// The AO application provides a narrowly scoped writer. The ordinary
// application keeps its existing ComplianceService implementation.
export abstract class ManualExpiryScan {
  abstract generate(user: any): Promise<{ message: string; total: number }>;
}

@ApiTags('Compliance')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('compliance')
export class ComplianceController {
  constructor(
    private readonly complianceService: ComplianceService,
    @Optional() private readonly expiryScan?: ManualExpiryScan,
  ) {}

  @Get('dashboard')
  @Roles('System Admin', 'HR Manager', 'Compliance Officer', 'Recruiter', 'Finance', 'Read Only')
  @RequirePermission('compliance:read')
  @ApiOperation({ summary: 'Get compliance dashboard summary' })
  getDashboard(@CurrentUser() user: any) {
    return this.complianceService.getDashboard(documentPrincipal(user));
  }

  @Get('alerts')
  @Roles('System Admin', 'HR Manager', 'Compliance Officer', 'Recruiter', 'Read Only')
  @RequirePermission('compliance:read')
  @ApiOperation({ summary: 'Get compliance alerts with filtering' })
  @ApiQuery({ name: 'status', required: false })
  @ApiQuery({ name: 'severity', required: false })
  getAlerts(
    @Query() pagination: PaginationDto,
    @Query('status') status: string | undefined,
    @Query('severity') severity: string | undefined,
    @CurrentUser() user: any,
  ) {
    return this.complianceService.getAlerts(pagination, status, severity, documentPrincipal(user));
  }

  @Get('expiring-documents')
  @Roles('System Admin', 'HR Manager', 'Compliance Officer', 'Recruiter', 'Read Only')
  @RequirePermission('compliance:read')
  @ApiOperation({ summary: 'Get documents expiring within N days' })
  @ApiQuery({ name: 'days', required: false, description: 'Days threshold (default 30)' })
  getExpiringDocuments(@Query('days') days: number | undefined, @CurrentUser() user: any) {
    return this.complianceService.getExpiringDocuments(days || 30, documentPrincipal(user));
  }

  @Get('employees/:id')
  @Roles('System Admin', 'HR Manager', 'Compliance Officer', 'Recruiter', 'Read Only')
  @RequirePermission('compliance:read')
  @ApiOperation({ summary: 'Get compliance status for a specific employee' })
  @ApiParam({ name: 'id', description: 'Employee UUID' })
  getEmployeeCompliance(@Param('id') id: string, @CurrentUser() user: any) {
    return this.complianceService.getEmployeeCompliance(id, documentPrincipal(user));
  }

  // Phase 1.3 (REV-039): generating alerts writes rows although it is a GET; platform scope needs OPERATOR, not the GET default (SUPPORT).
  @PlatformAction('OPERATOR')
  @Get('generate-alerts')
  @Header('Cache-Control', 'private, no-store')
  @Roles('System Admin', 'HR Manager', 'Compliance Officer')
  @RequirePermission('compliance:read')
  @ApiOperation({ summary: 'Scan and generate new compliance alerts (admin)' })
  generateAlerts(@CurrentUser() user: any) {
    if (this.expiryScan) return this.expiryScan.generate(user);
    return this.complianceService.generateAlerts(documentPrincipal(user));
  }

  @Patch('alerts/:id')
  @Roles('System Admin', 'HR Manager', 'Compliance Officer')
  @RequirePermission('compliance:update')
  @ApiOperation({ summary: 'Update a compliance alert (acknowledge/resolve/dismiss)' })
  @ApiParam({ name: 'id', description: 'ComplianceAlert UUID' })
  updateAlert(@Param('id') id: string, @Body() dto: UpdateAlertDto, @CurrentUser() user: any) {
    return this.complianceService.updateAlert(id, dto, documentPrincipal(user));
  }
}
