import { IsOptional, IsString, IsIn, MaxLength } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { PaginationDto } from '../../common/dto/pagination.dto';

/** Entity-type filter values (the persisted EntityType enum). */
// Phase 2 (BD-17): CANDIDATE is a virtual owner filter — an APPLICANT-owned
// document whose applicant has tier CANDIDATE; APPLICANT then means the
// applicants not classified as candidates (tier LEAD). No new entity type.
export const DOCUMENT_ENTITY_FILTERS = ['EMPLOYEE', 'APPLICANT', 'CANDIDATE', 'APPLICATION', 'AGENCY', 'USER', 'ATTENDANCE'] as const;

export class FilterDocumentsDto extends PaginationDto {
  /** Filter by document status */
  @ApiPropertyOptional({ enum: ['PENDING', 'VERIFIED', 'REJECTED', 'EXPIRED', 'EXPIRING_SOON'] })
  @IsOptional() @IsString()
  status?: string;

  /** Filter by document type UUID */
  @ApiPropertyOptional()
  @IsOptional() @IsString()
  documentTypeId?: string;

  /** Filter by entity type. Phase 2: validated (an unknown value is a 400, not a 500). */
  @ApiPropertyOptional({ enum: DOCUMENT_ENTITY_FILTERS })
  @IsOptional() @IsIn(DOCUMENT_ENTITY_FILTERS as unknown as string[])
  entityType?: string;

  /** Phase 2 (BD-15): owner name / person number (server-side, before pagination). */
  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(200)
  ownerSearch?: string;

  /** Phase 2: verifier name (server-side, before pagination). */
  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(200)
  verifierSearch?: string;

  /** Phase 2: compliance view (server-side, before pagination). */
  @ApiPropertyOptional({ enum: ['COMPLIANT', 'AT_RISK', 'PENDING', 'NON_COMPLIANT'] })
  @IsOptional() @IsIn(['COMPLIANT', 'AT_RISK', 'PENDING', 'NON_COMPLIANT'])
  compliance?: string;

  /** Filter by specific entity UUID — use with entityType for owner-based filtering */
  @ApiPropertyOptional()
  @IsOptional() @IsString()
  entityId?: string;

  /** Filter by business document ID (partial match) */
  @ApiPropertyOptional()
  @IsOptional() @IsString()
  docId?: string;

  /** Filter by physical document number printed on the document */
  @ApiPropertyOptional()
  @IsOptional() @IsString()
  documentNumber?: string;

  /** ISO date string — only return documents with issueDate >= this */
  @ApiPropertyOptional()
  @IsOptional() @IsString()
  issueDateFrom?: string;

  /** ISO date string — only return documents with issueDate <= this */
  @ApiPropertyOptional()
  @IsOptional() @IsString()
  issueDateTo?: string;

  /** ISO date string — only return documents with expiryDate >= this */
  @ApiPropertyOptional()
  @IsOptional() @IsString()
  expiryDateFrom?: string;

  /** ISO date string — only return documents with expiryDate <= this */
  @ApiPropertyOptional()
  @IsOptional() @IsString()
  expiryDateTo?: string;

  /** Filter by uploading user UUID */
  @ApiPropertyOptional()
  @IsOptional() @IsString()
  uploadedById?: string;

  /** Filter by verifying/rejecting user UUID */
  @ApiPropertyOptional()
  @IsOptional() @IsString()
  verifiedById?: string;

  /** Phase F2 (SPIKE-010) — SUPER USER tenant override. Non-SUPER
   *  callers' value is silently ignored by `buildSuperUserTenantWhere`. */
  @ApiPropertyOptional()
  @IsOptional() @IsString()
  tenantId?: string;

  /** Archive view: 'active' (default) hides archived documents,
   *  'archived' shows only archived, 'all' shows both. */
  @ApiPropertyOptional({ enum: ['active', 'archived', 'all'] })
  @IsOptional() @IsString()
  archived?: string;
}
