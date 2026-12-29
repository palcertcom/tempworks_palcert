import { IsIn, IsInt, IsOptional, IsString, Matches, MaxLength, Min } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * Phase 6 (TW-019 / BD-34) — note reminder payloads. The date and time are a
 * Europe/Bratislava wall-clock time (the only supported zone). On the
 * autumn DST change a time that occurs twice needs `disambiguation`; a time
 * skipped by the spring change is refused.
 */
export const REMINDER_DISAMBIGUATION = ['EARLIER', 'LATER'] as const;
export type ReminderDisambiguation = (typeof REMINDER_DISAMBIGUATION)[number];

export class CreateNoteReminderDto {
  @ApiProperty() @IsString() @MaxLength(64) assigneeId: string;
  @ApiProperty({ example: '2027-03-01' }) @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) date: string;
  @ApiProperty({ example: '09:00' }) @IsString() @Matches(/^\d{2}:\d{2}$/) time: string;
  @ApiPropertyOptional({ enum: REMINDER_DISAMBIGUATION }) @IsOptional() @IsIn(REMINDER_DISAMBIGUATION as unknown as string[]) disambiguation?: ReminderDisambiguation;
}

export class UpdateNoteReminderDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(64) assigneeId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) date?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Matches(/^\d{2}:\d{2}$/) time?: string;
  @ApiPropertyOptional({ enum: REMINDER_DISAMBIGUATION }) @IsOptional() @IsIn(REMINDER_DISAMBIGUATION as unknown as string[]) disambiguation?: ReminderDisambiguation;
  /** Optimistic concurrency: the version the caller saw (409 when it changed). */
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) version?: number;
}

export class CloseNoteReminderDto {
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) version?: number;
}

export class CancelNoteReminderDto extends CloseNoteReminderDto {
  @ApiPropertyOptional({ maxLength: 500 }) @IsOptional() @IsString() @MaxLength(500) reason?: string;
}
