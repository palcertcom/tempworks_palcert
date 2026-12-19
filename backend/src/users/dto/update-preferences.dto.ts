import { IsOptional, IsString, MaxLength } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

/**
 * Own preferences (Phase 7A-RBAC S-1). Shape only here; the values are
 * validated by `validateOwnPreferences` (users/own-account-preferences.ts):
 * one of the six supported languages, a valid IANA time zone, and the
 * fixed profile notification-toggle structure (known keys, booleans only).
 */
export class UpdatePreferencesDto {
  @ApiPropertyOptional({ description: 'One of the six supported languages: en, ar, de, sk, ru, tr (or its English name)' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  preferredLanguage?: string;

  @ApiPropertyOptional({ description: 'IANA time zone, e.g. Europe/Berlin' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  timeZone?: string;

  @ApiPropertyOptional({ description: 'Profile notification toggles: known keys, boolean values' })
  @IsOptional()
  notificationPrefs?: Record<string, unknown>;
}
