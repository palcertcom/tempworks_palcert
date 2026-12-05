import { IsDateString, IsOptional, IsString, IsUUID, ValidateIf } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreateContractDto {
  @ApiProperty({ description: 'Contract effective start date (ISO)' })
  @IsDateString()
  startDate: string;

  @ApiPropertyOptional({ description: 'Contract end date (ISO); null/omitted = open-ended' })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null && v !== '')
  @IsDateString()
  endDate?: string | null;

  @ApiPropertyOptional({ description: 'Contract type, e.g. Full-time, Fixed-term, Part-time' })
  @IsOptional()
  @IsString()
  contractType?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  notes?: string;

  @ApiPropertyOptional({ description: 'Link this contract to an existing document' })
  @IsOptional()
  @IsUUID()
  documentId?: string;
}

export class UpdateContractDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  startDate?: string;

  @ApiPropertyOptional({ description: 'Pass null to clear (open-ended)' })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null && v !== '')
  @IsDateString()
  endDate?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  contractType?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  notes?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  documentId?: string;
}

/**
 * Phase 3 (TW-006, BD-21) — end a contract, optionally filing a
 * termination document. The termination document is created as its own
 * Document record; the contract keeps its original contract document.
 */
export class EndContractDto {
  @ApiProperty({ description: 'Effective employment end date (ISO)' })
  @IsDateString()
  endDate: string;

  @ApiPropertyOptional({ description: 'Document type for the termination document (must not be a contract type). Omitted = the active type whose name identifies it as a termination document.' })
  @IsOptional()
  @IsUUID()
  documentTypeId?: string;
}
