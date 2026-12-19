import { IsString, MaxLength, MinLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

/** POST /auth/switch-tenant (Phase 1.1-A, SEC-01/SEC-12). */
export class SwitchTenantDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  tenantId: string;
}

/** POST /auth/2fa/verify (Phase 1.1-A). */
export class TwoFactorVerifyDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  challengeId: string;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(20)
  code: string;
}

/** POST /auth/2fa/resend (Phase 1.1-A). */
export class TwoFactorResendDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  challengeId: string;
}
