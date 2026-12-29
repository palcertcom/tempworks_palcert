// Phase 4 test helpers — synthetic workflows, document types, job types and
// job ads written straight to the disposable fixture database.
import { q } from './db.mjs';
import { ids } from './http.mjs';
import { p2id } from './phase2.mjs';

/** A synthetic document type (name unique). */
export async function docType(label, name = `P4 Synthetic ${label}`) {
  const id = p2id(label);
  await q(`INSERT INTO document_types (id, name, code, category, "updatedAt") VALUES ($1, $2, $3, 'IDENTITY', now())
           ON CONFLICT (id) DO NOTHING`, [id, name, label.replace(/[^A-Z0-9]/gi, '').slice(-4).toUpperCase()]);
  return { id, name };
}

/** A synthetic job type (global) requiring the given document-type names. */
export async function jobType(label, names) {
  const id = p2id(label);
  await q(`INSERT INTO job_types (id, name, "requiredDocuments", "updatedAt") VALUES ($1, $2, $3::text[], now())
           ON CONFLICT (id) DO NOTHING`, [id, `P4 Synthetic Job ${label}`, names]);
  return id;
}

/** A synthetic job ad of a tenant ('A' | 'B' | null = global) requiring the given names. */
export async function jobAd(label, tenant, names) {
  const id = p2id(label);
  await q(`INSERT INTO job_ads (id, title, slug, category, description, city, country, "requiredDocuments", "tenantId", "updatedAt")
           VALUES ($1, $2, $3, 'Synthetic', 'p4 synthetic ad', 'Testville', 'Testland', $4, $5, now())
           ON CONFLICT (id) DO NOTHING`,
    [id, `P4 Synthetic Ad ${label}`, `p4-synthetic-${label.toLowerCase().replace(/[^a-z0-9]/g, '-')}`, JSON.stringify(names), tenant ? ids[`T_${tenant}`] : null]);
  return id;
}

/**
 * A synthetic workflow of `tenant` with ordered stages:
 *   [{ name, requiresApproval, requiredDocs: [typeId], approvers: [userLabel], responsible: [userLabel], isActive, isFinal }]
 * Returns { id, stages: [stageId…] }.
 */
export async function workflowWith(label, tenant, stages) {
  const id = p2id(label);
  await q(`INSERT INTO workflows (id, name, "tenantId", "createdById", "updatedAt") VALUES ($1, $2, $3, $4, now())`,
    [id, `P4 Synthetic ${label}`, tenant ? ids[`T_${tenant}`] : null, tenant ? ids[`U_${tenant}_HR`] : null]);
  const out = [];
  for (const [i, s] of stages.entries()) {
    const sid = p2id(`${label}_S${i + 1}`);
    await q(`INSERT INTO workflow_stages (id, "workflowId", name, "order", "requiresApproval", "isFinal", "isActive", "updatedAt")
             VALUES ($1, $2, $3, $4, $5, $6, $7, now())`,
      [sid, id, s.name ?? `Stage ${i + 1}`, i + 1, !!s.requiresApproval, !!s.isFinal, s.isActive ?? true]);
    for (const t of s.requiredDocs ?? []) {
      await q(`INSERT INTO workflow_stage_required_docs (id, "stageId", "documentTypeId", "isRequired") VALUES ($1, $2, $3, $4)`,
        [p2id(`${label}_S${i + 1}_RD_${t.slice(0, 8)}`), sid, t, true]);
    }
    for (const t of s.optionalDocs ?? []) {
      await q(`INSERT INTO workflow_stage_required_docs (id, "stageId", "documentTypeId", "isRequired") VALUES ($1, $2, $3, false)`,
        [p2id(`${label}_S${i + 1}_OD_${t.slice(0, 8)}`), sid, t]);
    }
    for (const u of s.approvers ?? []) await q(`INSERT INTO workflow_stage_users ("stageId", "userId", role) VALUES ($1, $2, 'APPROVER')`, [sid, ids[u]]);
    for (const u of s.responsible ?? []) await q(`INSERT INTO workflow_stage_users ("stageId", "userId", role) VALUES ($1, $2, 'RESPONSIBLE')`, [sid, ids[u]]);
    out.push(sid);
  }
  return { id, stages: out };
}

/** Today's calendar date in Europe/Bratislava as a UTC-midnight Date (the date-only storage convention). */
export function bratislavaDay(addDays = 0) {
  const d = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Bratislava', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + addDays);
  return t;
}
