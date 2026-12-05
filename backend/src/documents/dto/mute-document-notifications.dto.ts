import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';

/** Phase 5 (TW-023, BD-38): the reason is mandatory and audited. */
export class MuteDocumentNotificationsDto {
  @ApiProperty({ minLength: 1, maxLength: 500, example: 'Employee is leaving; no renewal will be requested' })
  @IsString() @MinLength(1) @MaxLength(500)
  reason: string;
}
