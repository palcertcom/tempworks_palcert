import { BadRequestException, Body, Controller, Get, Param, Patch, Post, Query, Request, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { NoteRemindersService } from './note-reminders.service';
import { NOTE_OWNERS, NoteOwner } from './dto/profile-note.dto';
import { CancelNoteReminderDto, CloseNoteReminderDto, CreateNoteReminderDto, UpdateNoteReminderDto } from './dto/note-reminder.dto';

/**
 * Phase 6 (TW-019 / BD-34) — note reminders. Authorization is decided per
 * note and per reminder in NoteRemindersService (note policy, owner-module
 * capability, creator / assignee / owning-tenant admin).
 */
@ApiTags('Profile Notes')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard)
@Controller('profile-notes')
export class NoteRemindersController {
  constructor(private readonly svc: NoteRemindersService) {}

  @Get('reminders')
  @ApiOperation({ summary: 'Reminders of every readable note of one profile' })
  @ApiQuery({ name: 'ownerType', enum: NOTE_OWNERS })
  @ApiQuery({ name: 'ownerId' })
  listForOwner(@Query('ownerType') ownerType: NoteOwner, @Query('ownerId') ownerId: string, @Request() req: any) {
    if (!ownerType || !ownerId) throw new BadRequestException('ownerType and ownerId are required');
    return this.svc.listForOwner(ownerType, ownerId, req.user);
  }

  @Get('reminders/:id/history')
  @ApiOperation({ summary: 'History of one note reminder' })
  history(@Param('id') id: string, @Request() req: any) {
    return this.svc.history(id, req.user);
  }

  @Patch('reminders/:id')
  @ApiOperation({ summary: 'Reschedule and / or reassign a note reminder' })
  update(@Param('id') id: string, @Body() dto: UpdateNoteReminderDto, @Request() req: any) {
    return this.svc.update(id, dto, req.user);
  }

  @Post('reminders/:id/complete')
  @ApiOperation({ summary: 'Complete a note reminder' })
  complete(@Param('id') id: string, @Body() dto: CloseNoteReminderDto, @Request() req: any) {
    return this.svc.complete(id, dto ?? {}, req.user);
  }

  @Post('reminders/:id/cancel')
  @ApiOperation({ summary: 'Cancel a note reminder' })
  cancel(@Param('id') id: string, @Body() dto: CancelNoteReminderDto, @Request() req: any) {
    return this.svc.cancel(id, dto ?? {}, req.user);
  }

  @Get(':noteId/reminders')
  @ApiOperation({ summary: 'Reminders of one note' })
  listForNote(@Param('noteId') noteId: string, @Request() req: any) {
    return this.svc.listForNote(noteId, req.user);
  }

  @Get(':noteId/reminder-assignees')
  @ApiOperation({ summary: 'Users who may be assigned a reminder on this note' })
  assignees(@Param('noteId') noteId: string, @Request() req: any) {
    return this.svc.assignees(noteId, req.user);
  }

  @Post(':noteId/reminders')
  @ApiOperation({ summary: 'Create a note reminder (one assignee, Europe/Bratislava date and time)' })
  create(@Param('noteId') noteId: string, @Body() dto: CreateNoteReminderDto, @Request() req: any) {
    return this.svc.create(noteId, dto, req.user);
  }
}
