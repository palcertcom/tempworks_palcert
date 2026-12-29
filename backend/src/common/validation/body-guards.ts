import { BadRequestException } from '@nestjs/common';
import { ErrorCodes } from '../errors/error-codes';

/**
 * Phase 7A (E3) — runtime guards for the remaining handlers whose body is
 * not a class DTO (intersection types, inline object types, `any`), so the
 * global ValidationPipe never sees a rule. Each guard throws the same coded,
 * localized 400 the ValidationPipe would (`VALIDATION.*`, `params.field`),
 * instead of letting a wrong-typed value reach Prisma or a string method and
 * surface as an unexplained 500.
 *
 * These are deliberately small: they check the TYPE and BOUNDS of a value a
 * handler already reads. Authorization stays where it is.
 */

function fail(code: string, field: string, message: string, extra: Record<string, unknown> = {}): never {
  throw new BadRequestException({ code, message, params: { field, ...extra } });
}

type Opt = { optional?: boolean; nullable?: boolean };

const absent = (v: unknown) => v === undefined;

/** A string of at most `max` characters (after the caller's own trimming, if any). */
export function guardString(v: unknown, field: string, opts: Opt & { max?: number; nonEmpty?: boolean } = {}): string | null | undefined {
  if (absent(v)) {
    if (opts.optional) return undefined;
    fail(ErrorCodes.VALIDATION.REQUIRED, field, `${field} is required`);
  }
  if (v === null) {
    if (opts.nullable) return null;
    fail(ErrorCodes.VALIDATION.STRING_EXPECTED, field, `${field} must be text`);
  }
  if (typeof v !== 'string') fail(ErrorCodes.VALIDATION.STRING_EXPECTED, field, `${field} must be text`);
  if (opts.nonEmpty && v.trim() === '') fail(ErrorCodes.VALIDATION.REQUIRED, field, `${field} is required`);
  if (opts.max !== undefined && v.length > opts.max) fail(ErrorCodes.VALIDATION.MAX_LENGTH, field, `${field} must be at most ${opts.max} characters`, { max: opts.max });
  return v;
}

export function guardBoolean(v: unknown, field: string, opts: Opt = {}): boolean | undefined {
  if (absent(v)) {
    if (opts.optional) return undefined;
    fail(ErrorCodes.VALIDATION.REQUIRED, field, `${field} is required`);
  }
  if (typeof v !== 'boolean') fail(ErrorCodes.VALIDATION.BOOLEAN_EXPECTED, field, `${field} must be true or false`);
  return v;
}

export function guardEnum<T extends string>(v: unknown, field: string, allowed: readonly T[], opts: Opt = {}): T | null | undefined {
  if (absent(v)) {
    if (opts.optional) return undefined;
    fail(ErrorCodes.VALIDATION.REQUIRED, field, `${field} is required`);
  }
  if (v === null && opts.nullable) return null;
  if (typeof v !== 'string' || !(allowed as readonly string[]).includes(v)) {
    fail(ErrorCodes.VALIDATION.ENUM_INVALID, field, `${field} must be one of ${allowed.join(', ')}`);
  }
  return v as T;
}

export function guardInt(v: unknown, field: string, opts: Opt & { min?: number; max?: number } = {}): number | null | undefined {
  if (absent(v)) {
    if (opts.optional) return undefined;
    fail(ErrorCodes.VALIDATION.REQUIRED, field, `${field} is required`);
  }
  if (v === null && opts.nullable) return null;
  if (typeof v !== 'number' || !Number.isInteger(v)) fail(ErrorCodes.VALIDATION.NUMBER_EXPECTED, field, `${field} must be a whole number`);
  if ((opts.min !== undefined && v < opts.min) || (opts.max !== undefined && v > opts.max)) {
    fail(ErrorCodes.VALIDATION.OUT_OF_RANGE, field, `${field} is out of range`, { min: opts.min, max: opts.max });
  }
  return v;
}

/** An array of strings, each at most `maxLength`, at most `maxItems` long. */
export function guardStringArray(v: unknown, field: string, opts: Opt & { maxItems: number; maxLength?: number }): string[] | undefined {
  if (absent(v)) {
    if (opts.optional) return undefined;
    fail(ErrorCodes.VALIDATION.REQUIRED, field, `${field} is required`);
  }
  if (!Array.isArray(v)) fail(ErrorCodes.VALIDATION.ARRAY_EXPECTED, field, `${field} must be a list`);
  if (v.length > opts.maxItems) fail(ErrorCodes.VALIDATION.MAX_VALUE, field, `${field} may contain at most ${opts.maxItems} entries`, { max: opts.maxItems });
  for (const item of v) {
    if (typeof item !== 'string') fail(ErrorCodes.VALIDATION.STRING_EXPECTED, field, `${field} must contain text values only`);
    if (opts.maxLength !== undefined && item.length > opts.maxLength) fail(ErrorCodes.VALIDATION.MAX_LENGTH, field, `${field} entries must be at most ${opts.maxLength} characters`, { max: opts.maxLength });
  }
  return v as string[];
}

/** A plain JSON object (not an array, not null). */
export function guardObject(v: unknown, field: string, opts: Opt = {}): Record<string, unknown> | undefined {
  if (absent(v)) {
    if (opts.optional) return undefined;
    fail(ErrorCodes.VALIDATION.REQUIRED, field, `${field} is required`);
  }
  if (v === null || typeof v !== 'object' || Array.isArray(v)) fail(ErrorCodes.VALIDATION.OBJECT_EXPECTED, field, `${field} must be an object`);
  return v as Record<string, unknown>;
}
