import { BadRequestException } from '@nestjs/common';
import { moneyColumnOf } from '../../../reports/report-money-format';
import {
  aggregateOf, assertReportShapeValid, groupedOrderTerms, ShapeColumn, ShapeSort,
} from '../../../reports/report-shape';
import { SourceDef } from '../source-def.types';
import { colRef, ident } from '../sql-guards';
import { UserFilter } from '../where-builder';

/** Phase 2C. Shape rules are shared with the default engine. This layer
 * checks the stricter registry and currency constraints before emitting SQL. */
export function reportProjection(
  def: SourceDef,
  requested: (string | ShapeColumn)[] | undefined,
  sorting: ShapeSort[],
  filters: UserFilter[],
) {
  const columns: ShapeColumn[] = (requested?.length ? requested : Object.keys(def.fields))
    .map(c => typeof c === 'string' ? { columnName: c } : c);
  const known = (name: string) => typeof name === 'string' && Object.prototype.hasOwnProperty.call(def.fields, name);
  const seen = new Set<string>();
  const invalid = (column: string) => new BadRequestException({
    code: 'REPORT.AGGREGATION_INVALID', message: 'Invalid or ambiguous aggregation.', params: { column },
  });
  for (const c of columns) {
    const key = c?.columnName;
    if (!known(key) || (def.exportFields && !def.exportFields.includes(key))) {
      const column = String(key).slice(0, 80);
      throw new BadRequestException({
        code: 'REPORT.COLUMN_UNKNOWN', message: 'Unknown report column.', params: { column },
      });
    }
    // Two output expressions cannot share a key in a JSON object.
    if (seen.has(key) || (c.isGrouped && c.isAggregated && c.aggregationType)) throw invalid(key);
    seen.add(key);
  }
  const shape = assertReportShapeValid(columns, sorting, def.fields);
  if (shape !== 'plain') {
    for (const s of sorting) {
      if (!known(s.columnName) || !seen.has(s.columnName) ||
          (s.direction !== 'ASC' && s.direction !== 'DESC') ||
          (def.sortFields && !def.sortFields.includes(s.columnName))) {
        throw new BadRequestException({
          code: 'REPORT.SORT_NOT_GROUPED', message: 'Invalid grouped sort.', params: { column: s.columnName },
        });
      }
    }
  }

  const currencyScoped = columns.some(c => c.columnName === 'currency' && c.isGrouped)
    || filters.some(f => f.field === 'currency' && f.op === '=' && typeof f.value === 'string' && /^[A-Z]{3}$/.test(f.value));
  const keys: string[] = [];
  const expressions = columns.map(c => {
    const key = c.columnName;
    const f = def.fields[key];
    const ref = colRef(f.alias, f.dbCol);
    if (c.isGrouped) keys.push(ref);
    if (!c.isAggregated || !c.aggregationType) return ref + ' AS ' + ident(key);

    const fn = aggregateOf(c);
    const numeric = f.type === 'number' || f.type === 'decimal';
    if (fn !== 'COUNT' && !numeric &&
        (fn === 'SUM' || fn === 'AVG' || f.type === 'boolean' || f.type === 'uuid')) throw invalid(key);
    // COUNT(field) counts non-null values. No amount crosses a currency
    // boundary, even when the requested operation is MIN or MAX.
    if (!currencyScoped && moneyColumnOf(def.key, key, columns)) {
      throw new BadRequestException({
        code: 'REPORT.TENANT_SAFE_GROUPING_UNSUPPORTED',
        message: 'Group by currency or filter on one currency before aggregating amounts.',
      });
    }
    return fn + '(' + ref + ') AS ' + ident(key);
  });
  return {
    columns: columns.map(c => c.columnName),
    shape, select: expressions.join(', '),
    groupBy: keys.length ? ' GROUP BY ' + keys.join(', ') : '',
    // Every alias and field above was validated by colRef. The shared
    // order builder uses these same registry identifiers, never a heading.
    order: shape === 'grouped' ? groupedOrderTerms(columns, sorting, def.fields) : [],
  };
}
