import { Body, Controller, Get, Param, Patch, Post, Query, Request, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AppointmentsService } from './appointments.service';
import {
  APPOINTMENT_OWNER_TYPES, AppointmentOwnerType, CancelAppointmentDto, CloseAppointmentDto, CreateAppointmentDto,
  ListAppointmentsQueryDto, UpdateAppointmentDto,
} from './dto/appointment.dto';

/**
 * Phase 6 (TW-020 / BD-35) — appointments. Authorization (tenant scope of
 * the person, the person module's capability, responsible-user
 * eligibility, current membership) is decided per request and per
 * appointment in AppointmentsService.
 */
@ApiTags('Appointments')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard)
@Controller('appointments')
export class AppointmentsController {
  constructor(private readonly svc: AppointmentsService) {}

  @Get()
  @ApiOperation({ summary: 'Appointments of the selected organisation (filters, pagination)' })
  list(@Query() q: ListAppointmentsQueryDto, @Request() req: any) {
    return this.svc.list(q, req.user);
  }

  @Get('types')
  @ApiOperation({ summary: 'Appointment types (provisional catalog)' })
  types() {
    return this.svc.types();
  }

  @Get('person')
  @ApiOperation({ summary: 'Appointments of one person, with visa appointment dates (read-only)' })
  @ApiQuery({ name: 'ownerType', enum: APPOINTMENT_OWNER_TYPES })
  @ApiQuery({ name: 'ownerId' })
  forPerson(@Query('ownerType') ownerType: AppointmentOwnerType, @Query('ownerId') ownerId: string, @Request() req: any) {
    return this.svc.forPerson(ownerType, ownerId, req.user);
  }

  @Get('responsible-options')
  @ApiOperation({ summary: 'Users who may be responsible for an appointment' })
  @ApiQuery({ name: 'ownerType', enum: APPOINTMENT_OWNER_TYPES, required: false })
  @ApiQuery({ name: 'ownerId', required: false })
  responsibleOptions(@Query('ownerType') ownerType: string | undefined, @Query('ownerId') ownerId: string | undefined, @Request() req: any) {
    return this.svc.responsibleOptions(req.user, ownerType, ownerId);
  }

  @Post()
  @ApiOperation({ summary: 'Create an appointment (idempotent with idempotencyKey)' })
  create(@Body() dto: CreateAppointmentDto, @Request() req: any) {
    return this.svc.create(dto, req.user);
  }

  @Get(':id')
  @ApiOperation({ summary: 'One appointment' })
  get(@Param('id') id: string, @Request() req: any) {
    return this.svc.get(id, req.user);
  }

  @Get(':id/history')
  @ApiOperation({ summary: 'History of one appointment' })
  history(@Param('id') id: string, @Request() req: any) {
    return this.svc.history(id, req.user);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Edit, reschedule or reassign an appointment' })
  update(@Param('id') id: string, @Body() dto: UpdateAppointmentDto, @Request() req: any) {
    return this.svc.update(id, dto, req.user);
  }

  @Post(':id/complete')
  @ApiOperation({ summary: 'Complete an appointment' })
  complete(@Param('id') id: string, @Body() dto: CloseAppointmentDto, @Request() req: any) {
    return this.svc.complete(id, dto ?? {}, req.user);
  }

  @Post(':id/cancel')
  @ApiOperation({ summary: 'Cancel an appointment (kept with its history)' })
  cancel(@Param('id') id: string, @Body() dto: CancelAppointmentDto, @Request() req: any) {
    return this.svc.cancel(id, dto ?? {}, req.user);
  }
}
