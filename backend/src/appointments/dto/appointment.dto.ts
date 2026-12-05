import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * Phase 6 (TW-020 / BD-35) — appointment payloads.
 *
 * The date and time are a Europe/Bratislava wall-clock time (the only
 * supported zone); on the autumn DST change a time that occurs twice needs
 * a disambiguation, a time skipped by the spring change is refused. The
 * reminder is ONE optional explicit date and time (never an invented
 * offset) for the responsible user.
 *
 * Appointment types: a code from the provisional catalog below plus an
 * optional free-text detail. The catalog itself is a PENDING business
 * decision (doc 63): it is an application-level allowlist, not a schema
 * enum, so it can be changed without a migration.
 */
export const APPOINTMENT_TYPES = [
  'MEDICAL_EXAMINATION',
  'POLICE_REGISTRATION',
  'VISA_APPOINTMENT',
  'EMBASSY',
  'INTERVIEW',
  'TRAINING',
  'DOCUMENT_SUBMISSION',
  'OTHER',
] as const;
export type AppointmentType = (typeof APPOINTMENT_TYPES)[number];

export const APPOINTMENT_OWNER_TYPES = ['APPLICANT', 'EMPLOYEE'] as const;
export type AppointmentOwnerType = (typeof APPOINTMENT_OWNER_TYPES)[number];

export const APPOINTMENT_STATUSES = ['SCHEDULED', 'COMPLETED', 'CANCELLED'] as const;

export const APPOINTMENT_DISAMBIGUATION = ['EARLIER', 'LATER'] as const;
export type AppointmentDisambiguation = (typeof APPOINTMENT_DISAMBIGUATION)[number];

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{2}:\d{2}$/;
const KEY = /^[A-Za-z0-9_-]{8,100}$/;

export class CreateAppointmentDto {
  @ApiProperty({ enum: APPOINTMENT_OWNER_TYPES }) @IsIn(APPOINTMENT_OWNER_TYPES as unknown as string[]) ownerType: AppointmentOwnerType;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(64) ownerId: string;
  @ApiProperty({ enum: APPOINTMENT_TYPES }) @IsIn(APPOINTMENT_TYPES as unknown as string[]) type: AppointmentType;
  @ApiPropertyOptional({ maxLength: 120 }) @IsOptional() @IsString() @MaxLength(120) typeDetail?: string;
  @ApiProperty({ example: '2027-03-01' }) @IsString() @Matches(DATE) date: string;
  @ApiProperty({ example: '09:00' }) @IsString() @Matches(TIME) time: string;
  @ApiPropertyOptional({ enum: APPOINTMENT_DISAMBIGUATION }) @IsOptional() @IsIn(APPOINTMENT_DISAMBIGUATION as unknown as string[]) disambiguation?: AppointmentDisambiguation;
  @ApiPropertyOptional({ maxLength: 200 }) @IsOptional() @IsString() @MaxLength(200) location?: string;
  @ApiPropertyOptional({ maxLength: 2000 }) @IsOptional() @IsString() @MaxLength(2000) notes?: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(64) responsibleUserId: string;
  @ApiPropertyOptional({ example: '2027-02-28' }) @IsOptional() @IsString() @Matches(DATE) reminderDate?: string;
  @ApiPropertyOptional({ example: '16:00' }) @IsOptional() @IsString() @Matches(TIME) reminderTime?: string;
  @ApiPropertyOptional({ enum: APPOINTMENT_DISAMBIGUATION }) @IsOptional() @IsIn(APPOINTMENT_DISAMBIGUATION as unknown as string[]) reminderDisambiguation?: AppointmentDisambiguation;
  /** Client-generated key: a retried or double-submitted create returns the first appointment. */
  @ApiPropertyOptional({ minLength: 8, maxLength: 100 }) @IsOptional() @IsString() @Matches(KEY) idempotencyKey?: string;
}

export class UpdateAppointmentDto {
  /** Optimistic concurrency: the version the caller saw (409 when it changed). */
  @ApiProperty() @IsInt() @Min(1) version: number;
  @ApiPropertyOptional({ enum: APPOINTMENT_TYPES }) @IsOptional() @IsIn(APPOINTMENT_TYPES as unknown as string[]) type?: AppointmentType;
  /** null clears the detail. */
  @ApiPropertyOptional({ maxLength: 120, nullable: true }) @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(120) typeDetail?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsString() @Matches(DATE) date?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Matches(TIME) time?: string;
  @ApiPropertyOptional({ enum: APPOINTMENT_DISAMBIGUATION }) @IsOptional() @IsIn(APPOINTMENT_DISAMBIGUATION as unknown as string[]) disambiguation?: AppointmentDisambiguation;
  @ApiPropertyOptional({ maxLength: 200, nullable: true }) @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(200) location?: string | null;
  @ApiPropertyOptional({ maxLength: 2000, nullable: true }) @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(2000) notes?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(1) @MaxLength(64) responsibleUserId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Matches(DATE) reminderDate?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Matches(TIME) reminderTime?: string;
  @ApiPropertyOptional({ enum: APPOINTMENT_DISAMBIGUATION }) @IsOptional() @IsIn(APPOINTMENT_DISAMBIGUATION as unknown as string[]) reminderDisambiguation?: AppointmentDisambiguation;
  /** true removes the reminder (a pending one is never sent). */
  @ApiPropertyOptional() @IsOptional() @IsBoolean() clearReminder?: boolean;
}

export class CloseAppointmentDto {
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) version?: number;
}

export class CancelAppointmentDto extends CloseAppointmentDto {
  @ApiPropertyOptional({ maxLength: 500 }) @IsOptional() @IsString() @MaxLength(500) reason?: string;
}

export class ListAppointmentsQueryDto {
  @ApiPropertyOptional({ enum: APPOINTMENT_OWNER_TYPES }) @IsOptional() @IsIn(APPOINTMENT_OWNER_TYPES as unknown as string[]) ownerType?: AppointmentOwnerType;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(64) ownerId?: string;
  /** Europe/Bratislava calendar dates, inclusive. */
  @ApiPropertyOptional() @IsOptional() @IsString() @Matches(DATE) from?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Matches(DATE) to?: string;
  @ApiPropertyOptional({ enum: APPOINTMENT_TYPES }) @IsOptional() @IsIn(APPOINTMENT_TYPES as unknown as string[]) type?: AppointmentType;
  @ApiPropertyOptional({ enum: APPOINTMENT_STATUSES }) @IsOptional() @IsIn(APPOINTMENT_STATUSES as unknown as string[]) status?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(64) responsibleUserId?: string;
  /** Person name (first / last name, every word must match). */
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) search?: string;
  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100000) page?: number;
  @ApiPropertyOptional({ default: 25, maximum: 100 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
}
