// Security checks shared by the test files. Each throws a SecurityViolation
// with a stable invariant name and structured details, so a declared defect
// can be matched by its specific signature (REV-010).
import { violation } from './harness.mjs';
import { containsId, ids } from './http.mjs';

export const labelOf = (id) => {
  if (id === null || id === undefined) return 'null';
  const k = Object.keys(ids).find((x) => ids[x] === id);
  return k || 'other';
};

// The response must not contain any of the listed foreign records.
export function noForeignData(r, labels, what, { body = r.body, invariant = 'NO_FOREIGN_DATA' } = {}) {
  const leaked = labels.filter((l) => containsId(body, ids[l]));
  violation(invariant, leaked.length === 0, `${what}: foreign record(s) returned: ${leaked.join(', ')} (HTTP ${r.status})`, { status: r.status, leaked });
}

// A foreign database row must be unchanged after a cross-tenant request.
export function rowUnchanged(before, after, status, what, invariant = 'FOREIGN_ROW_UNCHANGED') {
  const keys = [...new Set([...Object.keys(before || {}), ...Object.keys(after || {})])];
  const changed = after === undefined || after === null ? ['(row removed)']
    : keys.filter((k) => JSON.stringify(before?.[k]) !== JSON.stringify(after?.[k]));
  violation(invariant, changed.length === 0, `${what}: foreign row changed (${changed.join(', ')}); HTTP ${status}`, { status, changed });
}

// No row may have been created in a foreign scope.
export function noForeignWrite(created, status, what, invariant = 'NO_FOREIGN_WRITE') {
  violation(invariant, created === 0, `${what}: ${created} row(s) written (HTTP ${status})`, { status, created });
}
