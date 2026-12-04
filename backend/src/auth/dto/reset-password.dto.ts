import { IsString, MaxLength, MinLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

/**
 * POST /auth/reset-password. Phase 1.1-B: concrete, validated body (was an
 * inline type). The password rules are applied by the service so the
 * existing localized error codes (AUTH.PASSWORD_*) are unchanged.
 */
export class ResetPasswordDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  token: string;

  @ApiProperty({ minLength: 8 })
  @IsString()
  @MaxLength(256)
  newPassword: string;
}

/** POST /auth/activate. Phase 1.1-B: concrete, validated body. */
export class ActivateAccountDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  token: string;

  @ApiProperty({ minLength: 8 })
  @IsString()
  @MaxLength(256)
  password: string;
}
