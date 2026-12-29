import { BadRequestException, Body, Controller, Get, Put, Query, Request, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { DocumentProcurementService } from './document-procurement.service';
import { SetDocumentProcurementDto } from './dto/set-procurement.dto';

/** Phase 4 (TW-005-SCHEMA / BD-20): procurement tracking, separate from verification. */
@ApiTags('Document Procurement')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('document-procurements')
export class DocumentProcurementController {
  constructor(private readonly svc: DocumentProcurementService) {}

  @Get()
  @RequirePermission('documents:read')
  @ApiOperation({ summary: 'Procurement states of one applicant / candidate or employee' })
  @ApiQuery({ name: 'ownerType', enum: ['APPLICANT', 'EMPLOYEE'] })
  @ApiQuery({ name: 'ownerId' })
  list(@Query('ownerType') ownerType: string, @Query('ownerId') ownerId: string, @Request() req: any) {
    if (!ownerType || !ownerId) throw new BadRequestException({ code: 'PROCUREMENT.OWNER_REQUIRED', message: 'ownerType and ownerId are required' });
    return this.svc.list(ownerType, ownerId, req.user);
  }

  @Get('requirements')
  @RequirePermission('documents:read')
  @ApiOperation({ summary: 'Required documents of one applicant / candidate or employee (stage ∪ job type ∪ job ad, with provenance and state)' })
  @ApiQuery({ name: 'ownerType', enum: ['APPLICANT', 'EMPLOYEE'] })
  @ApiQuery({ name: 'ownerId' })
  requirements(@Query('ownerType') ownerType: string, @Query('ownerId') ownerId: string, @Request() req: any) {
    if (!ownerType || !ownerId) throw new BadRequestException({ code: 'PROCUREMENT.OWNER_REQUIRED', message: 'ownerType and ownerId are required' });
    return this.svc.requirements(ownerType, ownerId, req.user);
  }

  @Put()
  @RequirePermission('documents:update')
  @ApiOperation({ summary: 'Record the procurement state of a required document (never verifies a document)' })
  set(@Body() dto: SetDocumentProcurementDto, @Request() req: any) {
    return this.svc.set(dto, req.user);
  }
}
