import { PartialType } from '@nestjs/swagger';
import { IsString, IsOptional, IsBoolean, IsArray } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreateJobTypeDto {
  @ApiProperty() @IsString() name: string;
  @ApiPropertyOptional() @IsOptional() @IsString() description?: string;
  @ApiPropertyOptional() @IsOptional() @IsArray() @IsString({ each: true }) requiredDocuments?: string[];
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isActive?: boolean;
}

/** Phase 1.3 (SEC-21 inventory): validated update body — PATCH accepts only
 *  the documented fields (id, deletedAt, audit metadata are stripped). */
export class UpdateJobTypeDto extends PartialType(CreateJobTypeDto) {}
