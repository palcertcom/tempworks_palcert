// Phase 2 functional acceptance tests — synthetic data helpers.
//
// The Phase 2 tests add their own synthetic people and documents to the
// fixture tenants (no real data; names are invented). Rows are copied from a
// fixture row of the same table with explicit overrides, so every NOT NULL
// column keeps a valid value without this file mirroring the schema. Ids are
// deterministic and inserts are idempotent (ON CONFLICT DO NOTHING), so a
// test file may call the seed functions repeatedly.
import { createHash } from 'node:crypto';
import { q, one } from './db.mjs';
import { ids } from './http.mjs';

/** Deterministic UUID for a Phase 2 label. */
export function p2id(label) {
  const h = createHash('sha256').update(`tw-phase2:${label}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const columnCache = new Map();
async function columnsOf(table) {
  if (!columnCache.has(table)) {
    const rows = await q(`SELECT attname AS name, format_type(atttypid, atttypmod) AS type
      FROM pg_attribute WHERE attrelid = $1::regclass AND attnum > 0 AND NOT attisdropped ORDER BY attnum`, [`"${table}"`]);
    columnCache.set(table, rows);
  }
  return columnCache.get(table);
}

/** Copy row `srcId` of `table` with `overrides` (column → value). Idempotent on `overrides.id`. */
export async function cloneRow(table, srcId, overrides) {
  const cols = await columnsOf(table);
  const params = [srcId];
  const select = cols.map(({ name, type }) => {
    if (Object.prototype.hasOwnProperty.call(overrides, name)) {
      params.push(overrides[name]);
      return `$${params.length}::${type}`;
    }
    return `"${name}"`;
  });
  const list = cols.map((c) => `"${c.name}"`).join(', ');
  const unknown = Object.keys(overrides).filter((k) => !cols.some((c) => c.name === k));
  if (unknown.length) throw new Error(`cloneRow(${table}): unknown column(s) ${unknown.join(', ')}`);
  await q(`INSERT INTO "${table}" (${list}) SELECT ${select.join(', ')} FROM "${table}" WHERE id = $1 ON CONFLICT (id) DO NOTHING`, params);
  return overrides.id;
}

const NOW = Date.now();
const DAY = 86_400_000;

/** Two distinct active document types (X: most documents, Y: one document). */
export async function docTypes() {
  const rows = await q(`SELECT id FROM document_types WHERE "deletedAt" IS NULL ORDER BY "createdAt", id LIMIT 2`);
  if (rows.length < 2) throw new Error('fixture has fewer than two document types');
  return { X: rows[0].id, Y: rows[1].id };
}

export async function employee(label, { tenant, agency, firstName, lastName, status = 'ACTIVE', deleted = false, extra = {} }) {
  return cloneRow('employees', tenant === 'B' ? ids.E_B1 : ids.E_A1, {
    id: p2id(label), firstName, lastName, status,
    email: `${label.toLowerCase().replace(/[^a-z0-9]/g, '.')}@phase2.test`,
    employeeNumber: `P2-${label}`,
    tenantId: ids[`T_${tenant}`], agencyId: ids[agency],
    deletedAt: deleted ? new Date(NOW - DAY) : null, updatedAt: new Date(),
    ...extra,
  });
}

export async function applicant(label, { tenant, agency, tier, firstName, lastName, middleName = null, deleted = false, extra = {} }) {
  return cloneRow('applicants', tenant === 'B' ? ids.AP_B_CAND : ids.AP_A_CAND, {
    id: p2id(label), tier, firstName, lastName, middleName,
    email: `${label.toLowerCase().replace(/[^a-z0-9]/g, '.')}@phase2.test`,
    tenantId: ids[`T_${tenant}`], agencyId: ids[agency],
    leadNumber: `P2L-${label}`, candidateNumber: tier === 'CANDIDATE' ? `P2C-${label}` : null,
    convertedToEmployeeId: null, employeeConvertedAt: null, currentWorkflowStageId: null,
    deletedAt: deleted ? new Date(NOW - DAY) : null, updatedAt: new Date(),
    ...extra,
  });
}

export async function document(label, { tenant, ownerId, ownerType = 'EMPLOYEE', typeId, status = 'PENDING', expiryDate = new Date(NOW + 400 * DAY), extra = {} }) {
  return cloneRow('documents', tenant === 'B' ? ids.D_B1 : ids.D_A1, {
    id: p2id(label), name: `P2DOC ${label}`, docId: null, documentNumber: `P2N-${label}`,
    entityType: ownerType, entityId: ownerId, documentTypeId: typeId, status,
    tenantId: ids[`T_${tenant}`], expiryDate, renewedFromId: null,
    deletedAt: null, deletedBy: null, archivedAt: null, archivedBy: null,
    verifiedById: status === 'VERIFIED' ? ids[tenant === 'B' ? 'U_B_HR' : 'U_A_HR'] : null,
    verifiedAt: status === 'VERIFIED' ? new Date(NOW - DAY) : null,
    updatedAt: new Date(),
    ...extra,
  });
}

export async function rowOf(table, id) {
  return one(`SELECT * FROM "${table}" WHERE id = $1`, [id]);
}

export const responseTotal = (r) => {
  const b = r.body ?? {};
  for (const v of [b.total, b.meta?.total, b.data?.total, b.pagination?.total, b.data?.meta?.total]) {
    if (typeof v === 'number') return v;
  }
  return null;
};
export const codeOf = (r) => r.body?.code ?? r.body?.error?.code ?? r.body?.message?.code ?? null;
