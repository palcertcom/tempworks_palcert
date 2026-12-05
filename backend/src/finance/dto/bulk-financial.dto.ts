import { ArrayMaxSize, ArrayMinSize, IsArray, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';

/**
 * Phase 6 (TW-026 / BD-39, BD-40, BD-42) — bulk financial transaction
 * payloads: ONE existing transaction type, ONE effective date, ONE currency
 * and ONE amount applied to an explicit list of employees of the selected
 * tenant. Amounts are decimal STRINGS (at most 2 decimals) and are never
 * converted to floating point on the server. Per-employee amounts and CSV
 * import are out of scope (BD-40).
 */
export const MAX_BULK_FINANCE_EMPLOYEES = 200;
/** Request-shape bound (body size); the service refuses above MAX_BULK_FINANCE_EMPLOYEES with FINANCE.BULK_TOO_LARGE. */
const SHAPE_LIMIT = 1000;

export class BulkFinancialPreviewDto {
  @ApiProperty({ type: [String], description: `Explicitly selected employee ids (1–${MAX_BULK_FINANCE_EMPLOYEES})` })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(SHAPE_LIMIT) @IsString({ each: true }) @MinLength(1, { each: true }) @MaxLength(64, { each: true })
  employeeIds: string[];

  @ApiProperty({ description: 'An active configured transaction type (Settings → Finance → Transaction Types)' })
  @IsString() @MinLength(1) @MaxLength(200)
  transactionType: string;

  @ApiProperty({ example: '2027-03-15', description: 'Effective financial date (calendar date)' })
  @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/)
  transactionDate: string;

  @ApiProperty({ example: '125.50', description: 'Amount per employee (decimal string, > 0, at most 2 decimals)' })
  // The RAW body value is validated: a JSON number is refused (never
  // implicitly converted), so no floating-point value reaches the ledger.
  @Transform(({ obj, key }) => obj?.[key])
  @IsString() @Matches(/^\d{1,8}(\.\d{1,2})?$/)
  amount: string;

  @ApiProperty({ example: 'EUR' })
  @IsString() @Matches(/^[A-Z]{3}$/)
  currency: string;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional() @IsString() @MaxLength(500)
  description?: string;

  /** Optional explicit target tenant; must equal the session tenant. */
  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(64)
  tenantId?: string;
}

export class BulkFinancialConfirmDto extends BulkFinancialPreviewDto {
  /** The previewToken of the server preview the user confirmed (server-signed, REV-075). */
  @ApiProperty() @IsString() @MaxLength(160) @Matches(/^p2\.\d{10,16}\.[0-9a-f]{64}\.[A-Za-z0-9_-]{43}$/)
  previewToken: string;

  /** Client-generated per-confirmation key: a retried or concurrent submission commits at most one batch. */
  @ApiProperty({ minLength: 8, maxLength: 100 }) @IsString() @Matches(/^[A-Za-z0-9_-]{8,100}$/)
  idempotencyKey: string;
}
