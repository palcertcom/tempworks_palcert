import { ToolsRoutes } from './tools';
import { StageRoutes } from './workflow';

import {
  Controller,
  Module,
  DynamicModule,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  Header,
  Headers,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { PassportModule } from '@nestjs/passport';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { PrismaService } from '../prisma/prisma.service';
import { AUTH_CONFIG, AuthConfig } from '../auth/auth-config';
import { JwtStrategy } from '../auth/strategies/jwt.strategy';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { PlatformAdminAccessService } from '../saas/platform-admin/platform-admin-access.service';
import { PilotPrismaAccessor } from '../saas/prisma/pilot-prisma.accessor';
import { TenantPrismaService } from '../saas/prisma/tenant-prisma.service';
import { TenantAuditLogService } from '../saas/audit/tenant-audit-log.service';
import { FeatureFlagsService } from '../saas/feature-flags/feature-flags.service';
import { CreateProfileNoteDto, UpdateProfileNoteDto, NoteOwner } from '../profile-notes/dto/profile-note.dto';

import { AoAdmission } from './admission';
import { AoNotes } from './notes';
import { AoSideTables } from './side-tables';
import { Actor, AoAccess } from './access';

import { GuardedAttendance, PayrollRoutes } from './attendance';
@Controller()
class CompatibleRoutes {
  constructor(
    private notes: AoNotes,
    private side: AoSideTables,
  ) {}
  @Get('profile-notes')
  @Header('Cache-Control', 'private, no-store')
  list(@CurrentUser() u: Actor, @Query('ownerType') type: NoteOwner, @Query('ownerId') id: string) {
    return this.notes.list(u, type, id);
  }
  @Get('profile-notes/reminders')
  @Header('Cache-Control', 'private, no-store')
  reminders(@CurrentUser() u: Actor, @Query('ownerType') type: NoteOwner, @Query('ownerId') id: string) {
    return this.notes.reminders(u, type, id);
  }
  @Get('profile-notes/reminders/:id/history')
  @Header('Cache-Control', 'private, no-store')
  history(@CurrentUser() u: Actor, @Param('id') id: string) {
    return this.notes.reminderHistory(u, id);
  }
  @Post('profile-notes')
  add(@CurrentUser() u: Actor, @Body() d: CreateProfileNoteDto) {
    return this.notes.create(u, d);
  }
  @Patch('profile-notes/:id')
  edit(@CurrentUser() u: Actor, @Param('id') id: string, @Body() d: UpdateProfileNoteDto) {
    return this.notes.change(u, id, d);
  }
  @Delete('profile-notes/:id')
  remove(@CurrentUser() u: Actor, @Param('id') id: string) {
    return this.notes.change(u, id, null);
  }
  @Get('employees/:employeeId/contracts')
  @RequirePermission('employees:read')
  contracts(@CurrentUser() u: Actor, @Param('employeeId') id: string) {
    return this.side.contracts(u, id);
  }
  @Get('notifications')
  @Header('Cache-Control', 'private, no-store')
  notifications(
    @CurrentUser() u: Actor,
    @Query() query: Record<string, string>,
    @Headers('accept-language') language?: string,
  ) {
    return this.side.inbox(u, query, language);
  }
  @Get('notifications/unread-count')
  @Header('Cache-Control', 'private, no-store')
  unreadCount(@CurrentUser() u: Actor) {
    return this.side.unreadCount(u);
  }
}

// Explicitly scoped AO candidate and protected fallback. No automatic
// registration in AppModule, background workers, restores or deployment switch.
@Module({})
export class AoApplication {
  static async admit(lease: AoAdmission, db: PrismaService, config: AuthConfig): Promise<DynamicModule> {
    if (lease.kind !== 'NEW') throw new Error('AO_NEW_BUILD_ONLY');
    await lease.start();
    return {
      module: AoApplication,
      imports: [PassportModule, ThrottlerModule.forRoot([{ ttl: 60000, limit: 100 }])],
      controllers: [ToolsRoutes, StageRoutes, PayrollRoutes, CompatibleRoutes],
      providers: [
        { provide: AoAdmission, useValue: lease },
        { provide: PrismaService, useValue: db },
        { provide: AUTH_CONFIG, useValue: config },
        FeatureFlagsService,
        TenantPrismaService,
        PilotPrismaAccessor,
        TenantAuditLogService,
        PlatformAdminAccessService,
        JwtStrategy,
        AoAccess,
        AoNotes,
        AoSideTables,
        GuardedAttendance,
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        { provide: APP_GUARD, useClass: JwtAuthGuard },
        { provide: APP_GUARD, useClass: RolesGuard },
      ],
    };
  }
}
