import { IsEmail, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * POST /auth/login. Phase 1.1-A (SEC-01): a concrete, validated class. The
 * global ValidationPipe (whitelist) strips every other property, so a
 * client cannot supply tenantId or membershipId; the session tenant is
 * always resolved server-side.
 */
export class LoginDto {
  @ApiProperty({ example: 'admin@tempworks.com' })
  @IsEmail()
  email: string;

  @ApiProperty({ example: 'Admin@123456' })
  @IsString()
  @MinLength(6)
  password: string;

  /** Optional agency pin: login is refused if it does not match the user's agency. */
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  agencyId?: string;

  /** Tenant slug/domain, used only when TENANT_LOGIN_REQUIRED=true (routed to login-v2). */
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(255)
  company?: string;
}
