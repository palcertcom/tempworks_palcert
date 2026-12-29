import { BadRequestException } from '@nestjs/common';

/**
 * Doc 104 RP-D3: the shape of a report and the rules a grouped or
 * aggregate-only report must satisfy.
 *
 *   - plain:      no grouped and no aggregated column (one output row per
 *                 row of FROM … WHERE; doc 104 step 1).
 *   - grouped:    at least one grouped column.
 *   - aggregate:  no grouped column, at least one aggregated column
 *                 (exactly one output row).
 *
 * A column counts as aggregated when `isAggregated` is set AND it has an
 * aggregation type, exactly as the engine has always built its SELECT.
 * Columns and sort keys whose field is not in the source registry are
 * skipped, as the engine has always skipped them.
 *
 * Nothing here reads or writes the database. A stored report that breaks a
 * rule is refused when it runs; its rows are never rewritten.
 */

export type ReportShape = 'plain' | 'grouped' | 'aggregate';

/** The aggregate functions the engine may emit. A stored value outside this
 *  list is refused instead of being interpolated into SQL. */
export const REPORT_AGGREGATES = ['COUNT', 'SUM', 'AVG', 'MIN', 'MAX'] as const;

export interface ShapeField { alias: string; dbCol: string }
export interface ShapeColumn {
  columnName: string;
  displayName?: string | null;
  isGrouped?: boolean | null;
  isAggregated?: boolean | null;
  aggregationType?: string | null;
}
export interface ShapeSort { columnName: string; direction?: string | null }

const isAggregatedColumn = (c: ShapeColumn) => !!(c.isAggregated && c.aggregationType);
const columnLabel = (c: ShapeColumn) => (c.displayName && String(c.displayName).trim()) || c.columnName;

/** The aggregate function of an aggregated column, from the allow-list only. */
export function aggregateOf(c: ShapeColumn): string {
  const fn = String(c.aggregationType ?? '').trim().toUpperCase();
  if (!(REPORT_AGGREGATES as readonly string[]).includes(fn)) {
    throw new BadRequestException({
      code: 'REPORT.AGGREGATION_INVALID',
      message: `Column "${columnLabel(c)}" has an unsupported aggregation.`,
      params: { column: columnLabel(c) },
    });
  }
  return fn;
}

export function reportShape(columns: ShapeColumn[], fields: Record<string, ShapeField>): ReportShape {
  const known = columns.filter((c) => fields[c.columnName]);
  if (known.some((c) => c.isGrouped)) return 'grouped';
  if (known.some(isAggregatedColumn)) return 'aggregate';
  return 'plain';
}

/**
 * Throw a 400 when a grouped or aggregate-only report cannot be run
 * correctly. Plain reports are not restricted. Returns the shape.
 */
export function assertReportShapeValid(
  columns: ShapeColumn[],
  sorting: ShapeSort[],
  fields: Record<string, ShapeField>,
): ReportShape {
  const known = columns.filter((c) => fields[c.columnName]);
  // Every aggregation type the SQL would contain comes from the allow-list.
  for (const c of known) if (isAggregatedColumn(c)) aggregateOf(c);
  const shape = reportShape(columns, fields);
  if (shape === 'plain') return shape;

  for (const c of known) {
    if (!c.isGrouped && !isAggregatedColumn(c)) {
      throw new BadRequestException({
        code: 'REPORT.GROUPING_INVALID',
        message: `Column "${columnLabel(c)}" must be grouped or aggregated in a grouped or summary report.`,
        params: { column: columnLabel(c) },
      });
    }
  }
  for (const s of sorting) {
    if (!fields[s.columnName]) continue;
    const c = known.find((k) => k.columnName === s.columnName);
    if (!c || (!c.isGrouped && !isAggregatedColumn(c))) {
      const label = c ? columnLabel(c) : s.columnName;
      throw new BadRequestException({
        code: 'REPORT.SORT_NOT_GROUPED',
        message: `A grouped or summary report can only be sorted by a grouped or aggregated column; "${label}" is neither.`,
        params: { column: label },
      });
    }
  }
  return shape;
}

/**
 * ORDER BY terms of a grouped report (call after `assertReportShapeValid`).
 * Sort keys first: a grouped column by its column reference, an aggregated
 * column by its aggregate expression (never by the output alias, which can
 * collide with an input column name). Then every grouped column in GROUP BY
 * order: GROUP BY yields one row per distinct tuple of the grouped columns
 * (NULL is one group), so the tuple makes the order total. The row-key
 * direction follows the first sort key; ASC when the report has none.
 * Identifiers come from the source registry only.
 */
export function groupedOrderTerms(
  columns: ShapeColumn[],
  sorting: ShapeSort[],
  fields: Record<string, ShapeField>,
): string[] {
  const ref = (name: string) => `${fields[name].alias}."${fields[name].dbCol}"`;
  const known = columns.filter((c) => fields[c.columnName]);
  const dir = (s: ShapeSort) => (s.direction === 'DESC' ? 'DESC' : 'ASC');
  const sorts = sorting.filter((s) => fields[s.columnName]);
  const terms = sorts.map((s) => {
    const c = known.find((k) => k.columnName === s.columnName)!;
    const expr = isAggregatedColumn(c) ? `${aggregateOf(c)}(${ref(c.columnName)})` : ref(c.columnName);
    return `${expr} ${dir(s)}`;
  });
  const keyDir = sorts.length ? dir(sorts[0]) : 'ASC';
  for (const c of known.filter((k) => k.isGrouped)) terms.push(`${ref(c.columnName)} ${keyDir}`);
  return terms;
}
