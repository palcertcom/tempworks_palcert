/**
 * Financial amount formatting for report exports (Excel, PDF, Word).
 *
 * Doc 105 §11.5 / §12: the exporters used to send a Prisma Decimal through
 * JSON.stringify, so an amount arrived as quoted text without its trailing
 * zeros ("\"0.1\"" for 0.10). This module is the one place that decides
 *
 *   - which report columns hold money (trusted registry metadata, never a
 *     guess from the value: a numeric value alone is not money), and
 *   - how a money value is written: exact decimal text at the column's
 *     declared scale, and a native Excel number only when that number is
 *     the same value at that scale.
 *
 * It is presentation only. It reads the value the report engine returned and
 * never changes it, the query, the stored data or the response of the run
 * endpoints. No float arithmetic is done on an amount: the text comes from
 * the Decimal itself (toFixed at a scale >= its own decimal places, which is
 * exact), and the Excel number is accepted only after the check below proves
 * that it round-trips to the same text.
 */
import { Prisma } from '@prisma/client';

/** How the amount is stored in the database. */
export type MoneyStorage = 'decimal' | 'float';

export interface MoneyColumnSpec {
  /** Decimal places shown for every amount (the stored scale for decimal). */
  scale: number;
  storage: MoneyStorage;
  /** Prisma model and field that hold the amount (read-only cross-check). */
  model: string;
  field: string;
}

const money = (storage: MoneyStorage, model: string, field: string): MoneyColumnSpec => Object.freeze({ scale: 2, storage, model, field });

/**
 * The monetary report columns, per report source and column key. Every key
 * here is a field of the source in both report registries (legacy
 * SOURCE_DEFS and TENANT_SAFE_SOURCES); `saas:validate` and the security
 * suite check that, and that the scale matches schema.prisma.
 *
 * finance and job_ads are Decimal(10,2). The maintenance cost columns are
 * Float (double precision) with no declared scale; they are money, so they
 * are shown with two decimals when the stored value has at most two, and
 * with every decimal it has otherwise (never rounded).
 *
 * Not in any report source (so not here): the amounts of other models
 * (salaryAgreed, amountPerEmployee, totalAmount, amount,
 * purchaseCost, unitCost, totalCost). Add a column here when a source
 * exposes one.
 */
export const MONETARY_REPORT_COLUMNS: Readonly<Record<string, Readonly<Record<string, MoneyColumnSpec>>>> = Object.freeze({
  finance: Object.freeze({
    companyDisbursedAmount:     money('decimal', 'FinancialRecord', 'companyDisbursedAmount'),
    employeeOrAgencyPaidAmount: money('decimal', 'FinancialRecord', 'employeeOrAgencyPaidAmount'),
    deductionAmount:            money('decimal', 'FinancialRecord', 'deductionAmount'),
  }),
  job_ads: Object.freeze({
    salaryMin: money('decimal', 'JobAd', 'salaryMin'),
    salaryMax: money('decimal', 'JobAd', 'salaryMax'),
  }),
  maintenance_records: Object.freeze({
    cost:      money('float', 'MaintenanceRecord', 'cost'),
    laborCost: money('float', 'MaintenanceRecord', 'laborCost'),
    partsCost: money('float', 'MaintenanceRecord', 'partsCost'),
  }),
});

/** A stored report column, as far as money classification needs it. */
export interface StoredReportColumn {
  columnName: string;
  isAggregated?: boolean | null;
  aggregationType?: string | null;
}

/**
 * The money spec of one export column, or null when the column is not money.
 * COUNT of an amount column is a counter, not an amount. SUM, AVG, MIN and
 * MAX of an amount are amounts (AVG may carry more decimals than the scale;
 * those are shown, never rounded).
 */
export function moneyColumnOf(dataSource: string | null | undefined, key: string, storedColumns?: readonly StoredReportColumn[] | null): MoneyColumnSpec | null {
  const spec = dataSource ? MONETARY_REPORT_COLUMNS[dataSource]?.[key] : undefined;
  if (!spec) return null;
  const stored = storedColumns?.find((c) => c?.columnName === key);
  if (stored?.isAggregated && String(stored.aggregationType ?? '').trim().toUpperCase() === 'COUNT') return null;
  return spec;
}

/**
 * Largest count of significant digits a double reproduces exactly for every
 * decimal (DBL_DIG). Excel stores numbers as doubles and shows 15 digits.
 */
export const EXCEL_EXACT_DIGITS = 15;

export type MoneyCell =
  /** NULL: an empty cell, never zero. */
  | { kind: 'blank' }
  /** Native number; `text` is the exact display, `numFmt` shows it in Excel. */
  | { kind: 'number'; value: number; text: string; numFmt: string; scale: number }
  /** Exact decimal text (no quotes): the value cannot be a number without loss. */
  | { kind: 'text'; text: string; reason: 'precision' | 'non-finite' }
  /** Not an amount value (e.g. unexpected type): the caller's usual formatting. */
  | { kind: 'other' };

const NUMERIC_TEXT = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;

/** The value as a Decimal, using Prisma's supported check (class name is Decimal2). */
function toDecimal(value: unknown): Prisma.Decimal | 'non-finite' | null {
  if (Prisma.Decimal.isDecimal(value)) return value as Prisma.Decimal;
  if (typeof value === 'number') return Number.isFinite(value) ? new Prisma.Decimal(String(value)) : 'non-finite';
  if (typeof value === 'bigint') return new Prisma.Decimal(value.toString());
  if (typeof value === 'string' && NUMERIC_TEXT.test(value.trim())) return new Prisma.Decimal(value.trim());
  return null;
}

/** Significant digits of a plain decimal text, trailing zeros included (they are shown). */
export function significantDigits(text: string): number {
  const digits = text.replace(/^[+-]/, '').replace('.', '').replace(/^0+/, '');
  return digits.length;
}

/**
 * How one money value is written. The text is exact: toFixed at a scale at
 * least the value's own decimal places adds zeros and never rounds. An Excel
 * number is used only when the text has at most 15 significant digits and
 * the number formats back to the same text at that scale; otherwise the cell
 * keeps the exact text (doc 105 §12.4, precision fallback).
 */
export function formatMoneyCell(value: unknown, spec: MoneyColumnSpec): MoneyCell {
  if (value === null || value === undefined) return { kind: 'blank' };
  let d = toDecimal(value);
  if (d === null) return { kind: 'other' };
  if (d === 'non-finite') return { kind: 'text', text: String(value), reason: 'non-finite' };
  if (!d.isFinite()) return { kind: 'text', text: d.toString(), reason: 'non-finite' };
  if (d.isZero()) d = new Prisma.Decimal(0); // -0 / -0.00 → 0.00
  const scale = Math.max(spec.scale, d.decimalPlaces());
  const text = d.toFixed(scale);
  if (significantDigits(text) <= EXCEL_EXACT_DIGITS) {
    const n = Number(text);
    if (Number.isFinite(n) && n.toFixed(scale) === text) {
      return { kind: 'number', value: n, text, numFmt: scale > 0 ? `0.${'0'.repeat(scale)}` : '0', scale };
    }
  }
  return { kind: 'text', text, reason: 'precision' };
}

/**
 * A font size (pt, in half-point steps) at which `text` fits `availablePt`,
 * for a renderer whose font metrics are not known here (Word: the font is the
 * reader's). Widths are estimated on the wide side (a digit 0.6 em, '.' 0.3 em,
 * '-' 0.4 em), so the amount stays on one line in any common font. Never
 * below `minPt`: an amount still wider than its cell then wraps, it is never
 * cut off.
 */
export function fitFontSize(text: string, availablePt: number, basePt: number, minPt: number): number {
  const em = [...text].reduce((t, c) => t + (c === '.' || c === ',' ? 0.3 : c === '-' ? 0.4 : 0.6), 0);
  if (em * basePt <= availablePt) return basePt;
  return Math.max(minPt, Math.floor((availablePt / em) * 2) / 2);
}

/** The exact display text of a money value ('' for NULL), as PDF and Word show it. */
export function moneyText(cell: MoneyCell): string | null {
  if (cell.kind === 'blank') return '';
  if (cell.kind === 'number' || cell.kind === 'text') return cell.text;
  return null;
}
