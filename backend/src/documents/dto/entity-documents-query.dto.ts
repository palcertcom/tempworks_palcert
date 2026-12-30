import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';
import { PaginationDto } from '../../common/dto/pagination.dto';

const views = ['active', 'archived', 'all'] as const;

export class EntityDocumentsQueryDto extends PaginationDto {
  @ApiPropertyOptional({ enum: [...views] })
  @IsOptional()
  @IsIn(views)
  archived?: (typeof views)[number];
}
