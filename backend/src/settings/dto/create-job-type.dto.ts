import { PartialType } from '@nestjs/swagger';
import { IsString, IsOptional, IsBoolean, IsArray, ArrayMaxSize } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreateJobTypeDto {
  @ApiProperty() @IsString() name: string;
  @ApiPropertyOptional() @IsOptional() @IsString() description?: string;
  /** Legacy: document type NAMES (resolved strictly to ids on write). */
  @ApiPropertyOptional() @IsOptional() @IsArray() @ArrayMaxSize(50) @IsString({ each: true }) requiredDocuments?: string[];
  /** Phase 6 (P6-DOCUMENT-TYPE-SCHEMA): required document types BY ID (preferred). */
  @ApiPropertyOptional() @IsOptional() @IsArray() @ArrayMaxSize(50) @IsString({ each: true }) requiredDocumentTypeIds?: string[];
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isActive?: boolean;
}

/** Phase 1.3 (SEC-21 inventory): validated update body — PATCH accepts only
 *  the documented fields (id, deletedAt, audit metadata are stripped). */
export class UpdateJobTypeDto extends PartialType(CreateJobTypeDto) {}
