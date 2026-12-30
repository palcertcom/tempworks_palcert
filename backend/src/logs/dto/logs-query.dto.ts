import { ApiPropertyOptional, PickType } from '@nestjs/swagger';
import { IsDateString, IsOptional, IsString, Matches } from 'class-validator';
import { PaginationDto } from '../../common/dto/pagination.dto';

export class LogListQueryDto extends PaginationDto {
  @ApiPropertyOptional()
  @IsOptional() @IsString() @Matches(/\S/)
  tenantId?: string;

  @ApiPropertyOptional()
  @IsOptional() @IsString()
  userId?: string;

  @ApiPropertyOptional()
  @IsOptional() @IsString()
  entity?: string;

  @ApiPropertyOptional()
  @IsOptional() @IsString()
  entityId?: string;

  @ApiPropertyOptional()
  @IsOptional() @IsString()
  action?: string;

  @ApiPropertyOptional()
  @IsOptional() @IsDateString()
  fromDate?: string;

  @ApiPropertyOptional()
  @IsOptional() @IsDateString()
  toDate?: string;
}

export class LogStatsQueryDto extends PickType(LogListQueryDto, ['tenantId'] as const) {}
