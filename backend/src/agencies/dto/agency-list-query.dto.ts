import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, Matches } from 'class-validator';
import { PaginationDto } from '../../common/dto/pagination.dto';

export class AgencyListQueryDto extends PaginationDto {
  @ApiPropertyOptional({ description: 'Filter agencies by an authorized tenant' })
  @IsOptional()
  @IsString()
  @Matches(/\S/)
  tenantId?: string;
}
