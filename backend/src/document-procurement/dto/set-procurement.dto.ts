import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

/** BD-20 approved procurement states (separate from DocumentStatus). */
export const PROCUREMENT_STATUSES = ['REQUESTED', 'APPLIED', 'IN_PROGRESS', 'RECEIVED', 'CANCELLED'] as const;
export type ProcurementStatus = typeof PROCUREMENT_STATUSES[number];
export const PROCUREMENT_OWNER_TYPES = ['APPLICANT', 'EMPLOYEE'] as const;

export class SetDocumentProcurementDto {
  @ApiProperty({ enum: PROCUREMENT_OWNER_TYPES }) @IsIn(PROCUREMENT_OWNER_TYPES as unknown as string[]) ownerType: 'APPLICANT' | 'EMPLOYEE';
  @ApiProperty() @IsString() ownerId: string;
  @ApiProperty() @IsUUID() documentTypeId: string;
  @ApiProperty({ enum: PROCUREMENT_STATUSES }) @IsIn(PROCUREMENT_STATUSES as unknown as string[]) status: ProcurementStatus;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(2000) note?: string;
}
