import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { ArrayMaxSize, ArrayNotEmpty, ArrayUnique, IsArray, IsIn, IsString, Matches, MaxLength } from 'class-validator';

export class DocumentCountsQueryDto {
  @ApiProperty({ enum: ['EMPLOYEE', 'APPLICANT'] })
  @IsIn(['EMPLOYEE', 'APPLICANT'])
  entityType: 'EMPLOYEE' | 'APPLICANT';

  @ApiProperty({ type: String, description: 'Up to 80 comma-separated owner IDs' })
  @Transform(({ value }) => typeof value === 'string' ? value.split(',') : null)
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(80)
  @ArrayUnique()
  @IsString({ each: true })
  @MaxLength(128, { each: true })
  @Matches(/^[a-zA-Z0-9_.:-]+$/, { each: true })
  ids: string[];
}
