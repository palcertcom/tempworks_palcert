import { BadRequestException } from '@nestjs/common';
import { looksLikeUnsafeSql } from '../saas/reports/sql-guards';
import type { UserFilter } from '../saas/reports/where-builder';

/**
 * Doc 104 RP-D9 (a): read a stored report filter for the tenant-safe runtime.
 *
 * Stored filters (`report_filters`, and the save / preview DTO) have the shape
 *   { fieldName, operator, value, value2?, valueType }
 * with the legacy engine's operator names. The safe composer takes
 *   { field, op, value | values }
 * with SQL operator names. The adapter used to read `columnName` / `field`
 * and pass `operator` through unchanged, so every stored filter failed in the
 * composer with an HTTP 500 (finding RP-8).
 *
 * The mapping follows how the legacy engine reads a stored filter:
 *   - the value is cast by `valueType` (number, boolean, date, else text);
 *   - `like` is a case-insensitive substring match, `%value%`;
 *   - `in` takes the comma-separated values, each trimmed;
 *   - `between` takes `value` and `value2`;
 *   - `is_null` and `is_not_null` take no value.
 *
 * Where the legacy engine would skip the filter silently or fail in the
 * database, this refuses the report with a 400 instead (fail closed: a
 * filter is never dropped, which would widen the result):
 *   REPORT.FILTER_FIELD_UNKNOWN        the source has no such field
 *   REPORT.FILTER_OPERATOR_UNSUPPORTED the operator is not one of the above
 *   REPORT.FILTER_VALUE_INVALID        a number or date that does not parse,
 *                                      `between` without `value2`, or a value
 *                                      the composer's guard would refuse
 *
 * Pure: no database access. Field names are checked against the source's
 * registry fields; the composer checks them again.
 */

export interface StoredReportFilter {
  fieldName?: string | null;
  operator?: string | null;
  value?: string | null;
  value2?: string | null;
  valueType?: string | null;
}

export const SAFE_FILTER_OPERATORS: Readonly<Record<string, UserFilter['op']>> = {
  eq: '=', ne: '!=', gt: '>', gte: '>=', lt: '<', lte: '<=',
  like: 'ILIKE', in: 'IN', between: 'BETWEEN', is_null: 'IS NULL', is_not_null: 'IS NOT NULL',
};

const invalidValue = (field: string) => new BadRequestException({
  code: 'REPORT.FILTER_VALUE_INVALID',
  message: `The filter on "${field}" has an invalid value.`,
  params: { field },
});

/** The stored value cast by `valueType`, as the legacy engine casts it; a value that does not parse is refused. */
function castStored(raw: unknown, valueType: string | null | undefined, field: string): unknown {
  const text = raw === null || raw === undefined ? '' : String(raw);
  let out: unknown;
  if (valueType === 'number') {
    out = Number(text);
    if (text.trim() === '' || !Number.isFinite(out as number)) throw invalidValue(field);
  } else if (valueType === 'boolean') {
    out = text === 'true';
  } else if (valueType === 'date') {
    out = new Date(text);
    if (text.trim() === '' || Number.isNaN((out as Date).getTime())) throw invalidValue(field);
  } else {
    out = text;
  }
  if (typeof out === 'string' && looksLikeUnsafeSql(out)) throw invalidValue(field);
  return out;
}

export function safeFiltersOf(stored: ReadonlyArray<StoredReportFilter> | null | undefined, fields: Readonly<Record<string, unknown>>): UserFilter[] {
  return (stored ?? []).map((f) => {
    const field = String(f?.fieldName ?? '');
    if (!field || !Object.prototype.hasOwnProperty.call(fields, field)) {
      throw new BadRequestException({
        code: 'REPORT.FILTER_FIELD_UNKNOWN',
        message: `The filter field "${field}" is not available for this data source.`,
        params: { field },
      });
    }
    const operator = String(f?.operator ?? '');
    const op = Object.prototype.hasOwnProperty.call(SAFE_FILTER_OPERATORS, operator) ? SAFE_FILTER_OPERATORS[operator] : undefined;
    if (!op) {
      throw new BadRequestException({
        code: 'REPORT.FILTER_OPERATOR_UNSUPPORTED',
        message: `The filter on "${field}" uses an operator that is not supported.`,
        params: { field, operator },
      });
    }
    switch (op) {
      case 'IS NULL':
      case 'IS NOT NULL':
        return { field, op };
      case 'ILIKE': {
        const text = f.value === null || f.value === undefined ? '' : String(f.value);
        if (looksLikeUnsafeSql(text)) throw invalidValue(field);
        return { field, op, value: `%${text}%` };
      }
      case 'IN':
        return { field, op, values: String(f.value ?? '').split(',').map((v) => castStored(v.trim(), f.valueType, field)) };
      case 'BETWEEN':
        if (f.value2 === null || f.value2 === undefined || f.value2 === '') throw invalidValue(field);
        return { field, op, values: [castStored(f.value, f.valueType, field), castStored(f.value2, f.valueType, field)] };
      default:
        return { field, op, value: castStored(f.value, f.valueType, field) };
    }
  });
}
