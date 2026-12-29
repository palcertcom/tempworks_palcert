import { PartialType } from '@nestjs/swagger';
import { IsString, IsOptional, IsBoolean, IsInt, Min, Max, IsArray, ArrayMaxSize } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';

export class CreateDocumentTypeDto {
  @ApiProperty() @IsString() name: string;
  @ApiPropertyOptional() @IsOptional() @IsString() description?: string;
  @ApiProperty({ example: 'Identity' }) @IsString() category: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() required?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() trackExpiry?: boolean;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) renewalPeriodDays?: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isActive?: boolean;
  /** Phase 5 (BD-37): per-type reminder intervals; null or [] = inherit the global default. */
  @ApiPropertyOptional({ type: [Number], example: [90, 30, 7] })
  @IsOptional() @IsArray() @ArrayMaxSize(6) @IsInt({ each: true }) @Min(1, { each: true }) @Max(365, { each: true })
  expiryReminderDays?: number[] | null;
}

/** Phase 5 (BD-37): the global reminder intervals; null resets to the built-in [60, 30, 14, 7]. */
export class SetReminderDaysDto {
  @ApiPropertyOptional({ type: [Number], example: [60, 30, 14, 7], nullable: true })
  @IsOptional() @IsArray() @ArrayMaxSize(6) @IsInt({ each: true }) @Min(1, { each: true }) @Max(365, { each: true })
  days?: number[] | null;
}

/** Phase 1.3 (SEC-21 inventory): validated update body — PATCH accepts only
 *  the documented fields (id, deletedAt, audit metadata are stripped). */
export class UpdateDocumentTypeDto extends PartialType(CreateDocumentTypeDto) {}
