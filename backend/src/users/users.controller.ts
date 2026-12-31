import { PlatformAction } from '../auth/tenant-authority';
import { Controller, Get, Post, Body, Patch, Put, Param, Delete, Query, UseGuards, UploadedFile, UseInterceptors, BadRequestException, Res, Optional } from '@nestjs/common';
import type { Response } from 'express';
import { StorageService } from '../common/storage/storage.service';
import { sendPersonalImage } from '../common/storage/personal-image';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryUpload, IMAGE_MIME } from '../common/storage/multer.config';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth, ApiQuery, ApiConsumes } from '@nestjs/swagger';
import { UsersService } from './users.service';
import { NewUserCaller } from './new-user-assignment';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { UpdatePreferencesDto } from './dto/update-preferences.dto';
import { PaginationDto } from '../common/dto/pagination.dto';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { OwnAccount } from '../auth/decorators/own-account.decorator';

/**
 * Issues a fresh activation link. The production (AO-1) application supplies
 * one that writes through its qualified writer; the read-only legacy reader
 * cannot store a token. Without a provider the legacy service issues it.
 */
export abstract class ActivationLinkIssuer {
  abstract issue(caller: any, userId: string): Promise<{ url: string }>;
}

/** Phase 7A-RBAC (D-03): the request principal a user creation re-validates in its transaction. */
function newUserCaller(u: any): NewUserCaller {
  return {
    id: u?.id ?? null, role: u?.role ?? null, tenantId: u?.tenantId ?? null, membershipId: u?.membershipId ?? null,
    agencyId: u?.agencyId ?? null, agencyIsSystem: u?.agencyIsSystem === true,
    requiredPlatformLevel: u?.requiredPlatformLevel ?? null, roleId: u?.roleId ?? null, roleSource: u?.roleSource,
  };
}

@ApiTags('Users')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('users')
export class UsersController {
  constructor(
    private usersService: UsersService,
    private readonly storage: StorageService,
    @Optional() private readonly activationLinks?: ActivationLinkIssuer,
  ) {}

  // ── Bulk operations (must be defined before :id routes) ─────────────────────

  @Post('bulk-import')
  @Roles('System Admin', 'HR Manager')
  @RequirePermission('users:create')
  @ApiOperation({ summary: 'Bulk import users from CSV records' })
  bulkImport(@Body() dto: { records?: unknown }, @CurrentUser() caller: any) {
    return this.usersService.bulkImport(dto?.records, newUserCaller(caller));
  }

  @Get('bulk-export')
  @Roles('System Admin', 'HR Manager')
  @RequirePermission('users:read')
  @ApiOperation({ summary: 'Bulk export users (no pagination)' })
  bulkExport(@Query() query: any, @CurrentUser() caller: any) {
    return this.usersService.bulkExport(query, caller?.role, caller?.agencyId);
  }

  // ── Self-update routes (must be before :id) ──────────────────────────────────

  @Get('me')
  @OwnAccount()
  @ApiOperation({ summary: 'Get current user profile' })
  getMe(@CurrentUser() caller: any) {
    // Pass the caller's own role + agency so the agency-scoping and
    // "hide System Admin from non-admins" checks in findOne don't reject
    // a user looking at their own profile.
    return this.usersService.findOne(caller.id, caller.role, caller.agencyId, caller.agencyIsSystem, caller.id);
  }

  @Patch('profile')
  @OwnAccount()
  @ApiOperation({ summary: 'Update own profile (restricted fields only)' })
  updateProfile(@CurrentUser('id') userId: string, @Body() dto: UpdateProfileDto) {
    return this.usersService.updateProfile(userId, dto, userId);
  }

  @Patch('preferences')
  @OwnAccount()
  @ApiOperation({ summary: 'Update own preferences (language, timezone, notifications)' })
  updatePreferences(@CurrentUser('id') userId: string, @Body() dto: UpdatePreferencesDto) {
    return this.usersService.updatePreferences(userId, dto, userId);
  }

  // Legacy self-profile update route, kept as a compatible ALIAS of
  // PATCH /users/profile: the same OwnAccount policy and the same field
  // allowlist (Phase 7A-RBAC S-1).
  @Patch('me/profile')
  @OwnAccount()
  @ApiOperation({ summary: 'Update current user profile (legacy route)' })
  updateMeProfile(@CurrentUser('id') userId: string, @Body() dto: UpdateProfileDto) {
    return this.usersService.updateProfile(userId, dto, userId);
  }

  // ── List ──────────────────────────────────────────────────────────────────────

  @Get()
  @Roles('System Admin', 'HR Manager', 'Read Only', 'Agency Manager')
  @RequirePermission('users:read')
  @ApiOperation({ summary: 'List users (Agency Manager sees only own-agency users)' })
  @ApiQuery({ name: 'roleId', required: false })
  @ApiQuery({ name: 'status', required: false })
  findAll(
    @Query() query: PaginationDto & { roleId?: string; status?: string; tenantId?: string; agencyId?: string },
    @CurrentUser() caller: any,
  ) {
    return this.usersService.findAll(query, caller?.role, caller?.agencyId, caller?.agencyIsSystem, caller?.id, caller?.tenantId ?? null);
  }

  // ── Single user ───────────────────────────────────────────────────────────────

  @Get(':id')
  @Roles('System Admin', 'HR Manager', 'Agency Manager')
  @RequirePermission('users:read')
  @ApiOperation({ summary: 'Get user by ID (Agency Manager limited to own-agency users)' })
  findOne(@Param('id') id: string, @CurrentUser() caller: any) {
    return this.usersService.findOne(id, caller?.role, caller?.agencyId, caller?.agencyIsSystem, caller?.id, caller?.tenantId ?? null);
  }

  @Post()
  @Roles('System Admin', 'Agency Manager')
  @RequirePermission('users:create')
  @ApiOperation({ summary: 'Create new user (Agency Manager scoped to own agency with max-users limit)' })
  @ApiResponse({ status: 201, description: 'User created successfully' })
  create(@Body() dto: CreateUserDto, @CurrentUser() caller: any) {
    return this.usersService.create(dto, newUserCaller(caller));
  }

  @Patch(':id')
  @Roles('System Admin', 'HR Manager')
  @RequirePermission('users:update')
  @ApiOperation({
    summary:
      'Update user. Agency Manager / tenant roles reach this via users:update ' +
      '— the service enforces the approval + allowManagerEdit override gate.',
  })
  update(@Param('id') id: string, @Body() dto: UpdateUserDto, @CurrentUser() caller: any) {
    return this.usersService.update(id, dto, newUserCaller(caller));
  }

  // Phase 3.11/3.14 bootstrap — System Admin / existing PlatformAdmin can set
  // the platform-admin level for any user directly. Upserts platform_admins on
  // SUPPORT|OPERATOR|SUPER and deletes the row on NONE. Self-revoke forbidden.
  // @tenant-reviewed: phase311-platform-admin-grant-revoke
  @Put(':id/platform-admin-level')
  @Roles('System Admin')
  setPlatformAdminLevel(
    @Param('id') targetUserId: string,
    @Body() body: { level: 'NONE' | 'SUPPORT' | 'OPERATOR' | 'SUPER'; reason?: string },
    @CurrentUser() caller: any,
  ) {
    return this.usersService.setPlatformAdminLevel(targetUserId, body.level, body.reason ?? 'admin-ui', caller?.id);
  }

  @Delete(':id')
  @Roles('System Admin')
  @RequirePermission('users:delete')
  @ApiOperation({
    summary:
      'Delete user (soft delete). Tenant roles reach this via users:delete ' +
      '— the service enforces the approval + allowManagerDelete override gate.',
  })
  remove(@Param('id') id: string, @CurrentUser() caller: any) {
    return this.usersService.remove(id, newUserCaller(caller));
  }

  // ── Photo upload ──────────────────────────────────────────────────────────────

  // Phase 1.2 (BD-46): user avatars are private. The caller's own avatar and
  // avatars of users in the caller's tenant; image-only safe reader.
  @Get(':id/avatar')
  @ApiOperation({ summary: 'User avatar (private image bytes)' })
  async avatar(@Param('id') id: string, @CurrentUser() caller: any, @Res() res: Response) {
    const locator = await this.usersService.avatarLocatorFor(caller, id);
    await sendPersonalImage(res, this.storage, locator, 'user avatar');
  }

  // Phase 7A-RBAC (S-1): own photo — OwnAccount; image types only, 5 MB,
  // content checked by magic bytes, private storage (BD-46).
  @Post('me/photo')
  @OwnAccount()
  @ApiOperation({ summary: 'Upload own profile photo' })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('photo', memoryUpload({
    mimeTypes: IMAGE_MIME,
    maxBytes: 5 * 1024 * 1024,
  })))
  async uploadOwnPhoto(
    @UploadedFile() file: Express.Multer.File,
    @CurrentUser('id') actorId: string,
  ) {
    if (!file) throw new BadRequestException({ code: 'GENERIC.FILE_REQUIRED', message: 'No file uploaded' });
    return this.usersService.uploadPhoto(actorId, file, actorId);
  }

  // Admin/HR can upload photo for any user
  @Post(':id/photo')
  @Roles('System Admin', 'HR Manager')
  @RequirePermission('users:create')
  @ApiOperation({ summary: 'Upload user profile photo' })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('photo', memoryUpload({
    mimeTypes: IMAGE_MIME,
    maxBytes: 5 * 1024 * 1024,
  })))
  async uploadPhoto(
    @Param('id') id: string,
    @UploadedFile() file: Express.Multer.File,
    @CurrentUser('id') actorId: string,
  ) {
    if (!file) throw new BadRequestException({ code: 'GENERIC.FILE_REQUIRED', message: 'No file uploaded' });
    return this.usersService.uploadPhoto(id, file, actorId);
  }

  // ── Unlock user ───────────────────────────────────────────────────────────────

  @Post(':id/unlock')
  @Roles('System Admin', 'HR Manager')
  @RequirePermission('users:create')
  @ApiOperation({ summary: 'Unlock a locked user account' })
  unlockUser(@Param('id') id: string, @CurrentUser('id') actorId: string) {
    return this.usersService.unlockUser(id, actorId);
  }

  // ── Agency user approval + manager override (admin only) ────────────────────

  // Phase 1.3 (REV-039): approving a user is an operational change.
  @PlatformAction('OPERATOR')
  @Post(':id/approve')
  @Roles('System Admin', 'HR Manager')
  @RequirePermission('users:create')
  @ApiOperation({ summary: 'Approve an agency-created user so they enter operational status' })
  approveAgencyUser(@Param('id') id: string, @CurrentUser('id') actorId: string) {
    return this.usersService.approveAgencyUser(id, actorId);
  }

  @Post(':id/manager-override')
  @Roles('System Admin')
  @RequirePermission('users:create')
  @ApiOperation({
    summary:
      'Grant or revoke the owning Agency Manager\'s ability to edit/delete an approved user. ' +
      'System Admin only. Body: { allowManagerEdit?: boolean, allowManagerDelete?: boolean }',
  })
  async setManagerOverride(
    @Param('id') id: string,
    @Body() dto: { allowManagerView?: boolean; allowManagerEdit?: boolean; allowManagerDelete?: boolean },
    @CurrentUser('id') actorId: string,
    @CurrentUser() caller: any,
  ) {
    await this.usersService.assertUserReachable(caller, id);
    return this.usersService.setManagerOverride(id, dto ?? {}, actorId);
  }

  // ── Activation link (for PENDING users without SMTP) ─────────────────────────

  @Get(':id/activation-link')
  @Roles('System Admin', 'HR Manager')
  @RequirePermission('users:read')
  @ApiOperation({ summary: 'Generate a fresh activation link for a PENDING/INACTIVE user' })
  async getActivationLink(@Param('id') id: string, @CurrentUser() caller: any) {
    await this.usersService.assertUserReachable(caller, id);
    if (this.activationLinks) return this.activationLinks.issue(caller, id);
    return this.usersService.getActivationLink(id);
  }

  // ── Permission overrides ──────────────────────────────────────────────────────

  @Get(':id/permissions')
  @Roles('System Admin', 'HR Manager')
  @RequirePermission('users:read')
  @ApiOperation({ summary: 'Get user role permissions + overrides' })
  async getUserPermissions(@Param('id') id: string, @CurrentUser() caller: any) {
    await this.usersService.assertUserReachable(caller, id);
    return this.usersService.getUserPermissions(id);
  }

  @Post(':id/permissions')
  @Roles('System Admin')
  @RequirePermission('users:create')
  @ApiOperation({ summary: 'Grant or revoke a permission override for a user' })
  async setPermission(
    @Param('id') id: string,
    @Body() dto: { permission?: unknown; granted?: unknown },
    @CurrentUser('id') actorId: string,
    @CurrentUser() caller: any,
  ) {
    await this.usersService.assertUserReachable(caller, id);
    return this.usersService.setPermissionOverride(id, dto?.permission, dto?.granted, actorId);
  }

  @Delete(':id/permissions/:permission')
  @Roles('System Admin')
  @RequirePermission('users:delete')
  @ApiOperation({ summary: 'Remove a permission override for a user' })
  async removePermission(
    @Param('id') id: string,
    @Param('permission') permission: string,
    @CurrentUser('id') actorId: string,
    @CurrentUser() caller: any,
  ) {
    await this.usersService.assertUserReachable(caller, id);
    return this.usersService.removePermissionOverride(id, permission, actorId);
  }
}
