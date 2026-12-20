import { IsString, MaxLength, Matches } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

/** Phase 2 (BD-24): returning a decided document to PENDING requires a reason. */
export class RevertVerificationDto {
  @ApiProperty({ description: 'Why the verification decision is withdrawn (mandatory, audited)', maxLength: 1000 })
  @IsString()
  @MaxLength(1000)
  @Matches(/\S/, { message: 'reason must not be empty' })
  reason: string;
}
