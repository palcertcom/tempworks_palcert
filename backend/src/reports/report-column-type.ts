/**
 * Doc 105 PR-06 (a), approved 2026-12-18: the column types a tenant-safe report
 * returns in its response metadata (`columns[].type`) are the legacy engine's.
 *
 * The safe registry keeps its more precise internal types ('uuid', 'decimal'):
 * the filter validation, the SQL and the row values use them, and they are not
 * changed here. Only the type label in the response is the legacy one, so a
 * screen or export that reads `columns[].type` sees the same metadata from both
 * engines. Row values (UUID strings, decimal amounts) pass through untouched.
 *
 * The legacy registry's own type for the column wins. A column the legacy
 * registry does not know (none today: every safe field is a legacy field) falls
 * back to the legacy name of the safe type.
 */
const SAFE_TO_LEGACY_TYPE: Readonly<Record<string, string>> = Object.freeze({
  uuid: 'string',
  decimal: 'number',
});

export function responseColumnType(safeType: string | null | undefined, legacyType?: string | null): string {
  if (typeof legacyType === 'string' && legacyType) return legacyType;
  const t = typeof safeType === 'string' && safeType ? safeType : 'string';
  return SAFE_TO_LEGACY_TYPE[t] ?? t;
}
