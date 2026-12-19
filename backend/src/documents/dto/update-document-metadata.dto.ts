import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength, ValidateIf,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * Phase 1.1-B (SEC-02, SEC-21 document paths) — the ONLY fields
 * `PATCH /documents/:id` may change. Everything else on a Document is
 * protected and changes only through a dedicated operation:
 *
 *   owner / tenant (entityType, entityId, tenantId) ........ never (upload sets them from the owner)
 *   status, verifiedById, verifiedAt, rejectionReason ...... POST /documents/:id/verify
 *   fileUrl, mimeType, fileSize .......................... POST /documents/:id/renew (new file)
 *   archivedAt, archivedBy ............................... POST /documents/:id/archive | /unarchive
 *   deletedAt, deletedBy, deletionReason ................. DELETE /documents/:id, recycle-bin restore
 *   docId, uploadedById, renewedFromId, createdAt ......... never
 *
 * A request naming any other field is rejected with 400
 * DOCUMENT.FIELD_NOT_EDITABLE by the controller (the global pipe would
 * otherwise drop it silently). Empty strings for the two dates are an
 * intentional clear (EditDocument.tsx sends '' for "no expiry").
 * No property initialisers: absent keys must stay absent (`in` checks).
 */
export const DOCUMENT_EDITABLE_FIELDS = [
  'name', 'documentTypeId', 'issueDate', 'expiryDate', 'issueCountry', 'issuer', 'documentNumber', 'notes',
] as const;

const clearable = (_o: unknown, v: unknown) => v !== '' && v !== null;

export class UpdateDocumentMetadataDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @IsNotEmpty() @MaxLength(500)
  name?: string;

  @ApiPropertyOptional({ description: 'DocumentType UUID' }) @IsOptional() @IsUUID()
  documentTypeId?: string;

  @ApiPropertyOptional({ description: "ISO date; '' or null clears" }) @IsOptional() @ValidateIf(clearable) @IsDateString()
  issueDate?: string | null;

  @ApiPropertyOptional({ description: "ISO date; '' or null clears" }) @IsOptional() @ValidateIf(clearable) @IsDateString()
  expiryDate?: string | null;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200)
  issueCountry?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500)
  issuer?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200)
  documentNumber?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(20000)
  notes?: string;
}

/** `POST /documents/bulk-download` body (was an unvalidated inline type). */
export class BulkDownloadDto {
  @ApiProperty({ type: [String] })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @IsUUID('all', { each: true })
  ids: string[];
}

/** `POST /documents/type-permissions/:documentTypeId/:roleId` body (was an unvalidated inline type). */
export class DocTypePermissionDto {
  @ApiPropertyOptional() @IsOptional() @IsBoolean() canUpload?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() canView?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() canEdit?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() canDelete?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() canRenew?: boolean;
}
