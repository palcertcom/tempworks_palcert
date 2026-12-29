#!/usr/bin/env node
// Phase 6 (P6-DOCUMENT-TYPE-SCHEMA) — reconciliation of the NAME-based
// required-document configuration into stable references
// (document_requirement_refs). Local synthetic databases only.
//
//   Read-only report (any loopback database; runs in a READ ONLY transaction):
//     node scripts/saas/document-type-refs/reconcile.mjs --db=<url> --report [--out=report.json]
//
//   Idempotent local data migration (guarded like the migration executor:
//   --local-only, loopback host, disposable database name, not production):
//     node scripts/saas/document-type-refs/reconcile.mjs --db=<url> --apply --local-only [--out=report.json]
//
//   --only=KIND:ID[,KIND:ID…] limits either mode to the named sources
//   (KIND = JOB_TYPE | JOB_AD | STAGE_TEMPLATE), e.g. to pilot a few records.
//
// Rules (the same classifier as the application, document-requirement-refs.ts):
//   * every historical entry is PRESERVED: the name lists are read, never
//     changed; every entry becomes one reference row that keeps the
//     original value (legacyValue) and its source;
//   * an entry that is a document type id, or matches exactly ONE live type
//     case-insensitively, is RESOLVED to that id; one matching only a
//     soft-deleted type is TYPE_DELETED (id kept, fails closed); several
//     live matches → AMBIGUOUS, no match → UNRESOLVED (no id, fails closed);
//     a job ad value that is not a JSON list of strings → one MALFORMED row;
//   * two entries of one source resolving to the same type → one reference
//     (the first position); the folded entry is reported (DUPLICATE);
//   * a source that already has reference rows (configured by id, or
//     reconciled earlier) is SKIPPED — the run is idempotent and never
//     overrides configuration made by id;
//   * conflicting tenant ownership is reported: people whose job ad belongs
//     to another tenant (the resolver refuses their transitions), and ads
//     without a tenant.
// Nothing is guessed; nothing is removed.
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BACKEND, checkEnvironmentStatic } from '../migrate/guarded-executor.mjs';

const require = createRequire(join(BACKEND, 'package.json'));
const { Client } = require('pg');
const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const flag = (n) => process.argv.includes(`--${n}`);

const norm = (s) => String(s ?? '').trim().toLowerCase();

export function parseNameList(raw) {
  if (raw === null || raw === undefined) return [];
  if (Array.isArray(raw)) return raw.every((x) => typeof x === 'string') ? raw : null;
  if (typeof raw !== 'string') return null;
  if (!raw.trim()) return [];
  try { const v = JSON.parse(raw); if (v === null) return []; return Array.isArray(v) && v.every((x) => typeof x === 'string') ? v : null; } catch { return null; }
}

export function typeIndex(types) {
  const byId = new Map(); const live = new Map(); const deleted = new Map();
  for (const t of types) {
    byId.set(t.id, t);
    const k = norm(t.name);
    if (t.deletedAt) { deleted.set(k, t); continue; }
    live.set(k, [...(live.get(k) ?? []), t]);
  }
  return { byId, live, deleted };
}

export function classify(idx, raw) {
  const e = String(raw ?? '').trim();
  const byId = idx.byId.get(e);
  if (byId) return byId.deletedAt ? { resolution: 'TYPE_DELETED', type: byId } : { resolution: 'RESOLVED', type: byId };
  const l = idx.live.get(norm(e)) ?? [];
  if (l.length === 1) return { resolution: 'RESOLVED', type: l[0] };
  if (l.length > 1) return { resolution: 'AMBIGUOUS', type: null, candidates: l.map((t) => t.id) };
  const d = idx.deleted.get(norm(e));
  if (d) return { resolution: 'TYPE_DELETED', type: d };
  return { resolution: 'UNRESOLVED', type: null };
}

const FK = { JOB_TYPE: 'jobTypeId', JOB_AD: 'jobAdId', STAGE_TEMPLATE: 'stageTemplateId' };

/** The planned reference rows of every source, plus the findings. Read-only. */
export async function plan(c, only = null) {
  const types = (await c.query(`SELECT id, name, "deletedAt" FROM document_types`)).rows;
  const idx = typeIndex(types);
  const haveRefs = new Set((await c.query(`SELECT DISTINCT "sourceKind" || ':' || "sourceId" k FROM document_requirement_refs`)).rows.map((r) => r.k));
  const sources = [
    ...(await c.query(`SELECT id, name AS label, "requiredDocuments" AS raw FROM job_types ORDER BY id`)).rows.map((r) => ({ kind: 'JOB_TYPE', ...r })),
    ...(await c.query(`SELECT id, title AS label, "requiredDocuments" AS raw, "tenantId" FROM job_ads ORDER BY id`)).rows.map((r) => ({ kind: 'JOB_AD', ...r })),
    ...(await c.query(`SELECT id, name AS label, "requirementsDocuments" AS raw FROM stage_templates ORDER BY id`)).rows.map((r) => ({ kind: 'STAGE_TEMPLATE', ...r })),
  ].filter((s) => !only || only.has(`${s.kind}:${s.id}`));
  const rows = []; const findings = []; const summary = { sources: 0, skippedAlreadyReferenced: 0, entries: 0, RESOLVED: 0, TYPE_DELETED: 0, AMBIGUOUS: 0, UNRESOLVED: 0, MALFORMED: 0, DUPLICATE: 0 };
  for (const s of sources) {
    const list = parseNameList(s.raw);
    if (list !== null && !list.some((x) => String(x).trim())) continue; // nothing configured
    summary.sources += 1;
    if (haveRefs.has(`${s.kind}:${s.id}`)) { summary.skippedAlreadyReferenced += 1; findings.push({ kind: s.kind, sourceId: s.id, code: 'ALREADY_REFERENCED' }); continue; }
    const base = { sourceKind: s.kind, sourceId: s.id, [FK[s.kind]]: s.id };
    if (list === null) {
      summary.entries += 1; summary.MALFORMED += 1;
      rows.push({ ...base, documentTypeId: null, resolution: 'MALFORMED', unresolvedKey: '#malformed', legacyValue: String(s.raw), position: 0 });
      findings.push({ kind: s.kind, sourceId: s.id, code: 'MALFORMED' });
      continue;
    }
    const seenType = new Set(); const seenKey = new Set(); let pos = 0;
    for (const entry of list) {
      const value = String(entry ?? '');
      if (!value.trim()) continue;
      summary.entries += 1;
      const c = classify(idx, value);
      if (c.type) {
        if (seenType.has(c.type.id)) { summary.DUPLICATE += 1; findings.push({ kind: s.kind, sourceId: s.id, code: 'DUPLICATE', value, documentTypeId: c.type.id }); continue; }
        seenType.add(c.type.id);
        rows.push({ ...base, documentTypeId: c.type.id, resolution: c.resolution, unresolvedKey: null, legacyValue: value, position: pos++ });
      } else {
        const key = norm(value);
        if (seenKey.has(key)) { summary.DUPLICATE += 1; findings.push({ kind: s.kind, sourceId: s.id, code: 'DUPLICATE', value }); continue; }
        seenKey.add(key);
        rows.push({ ...base, documentTypeId: null, resolution: c.resolution, unresolvedKey: key, legacyValue: value, position: pos++ });
      }
      summary[c.resolution] += 1;
      if (c.resolution !== 'RESOLVED') findings.push({ kind: s.kind, sourceId: s.id, code: c.resolution, value, ...(c.type ? { documentTypeId: c.type.id } : {}), ...(c.candidates ? { candidates: c.candidates } : {}) });
    }
  }
  // Conflicting tenant ownership around the job-ad source.
  const inScope = (adId) => !only || only.has(`JOB_AD:${adId}`);
  const adNoTenant = (await c.query(`SELECT id FROM job_ads WHERE "tenantId" IS NULL ORDER BY id`)).rows.filter((r) => inScope(r.id));
  for (const r of adNoTenant) findings.push({ kind: 'JOB_AD', sourceId: r.id, code: 'AD_WITHOUT_TENANT' });
  const crossTenant = (await c.query(`
    SELECT a.id AS "applicantId", a."jobAdId" FROM applicants a JOIN job_ads j ON j.id = a."jobAdId"
     WHERE a."tenantId" IS NOT NULL AND j."tenantId" IS NOT NULL AND a."tenantId" <> j."tenantId" ORDER BY a.id`)).rows.filter((r) => inScope(r.jobAdId));
  for (const r of crossTenant) findings.push({ kind: 'JOB_AD', sourceId: r.jobAdId, code: 'PERSON_TENANT_CONFLICT', applicantId: r.applicantId });
  summary.tenantConflicts = crossTenant.length;
  summary.adsWithoutTenant = adNoTenant.length;
  return { rows, findings, summary };
}

async function main() {
  const url = arg('db');
  if (!url || (!flag('report') && !flag('apply'))) {
    console.error('usage: reconcile.mjs --db=<loopback url> (--report | --apply --local-only) [--out=file] [--allow-db=<name>]');
    process.exit(2);
  }
  const apply = flag('apply');
  const onlyArg = arg('only');
  const only = onlyArg ? new Set(onlyArg.split(',').map((x) => x.trim()).filter(Boolean)) : null;
  if (only && [...only].some((x) => !/^(JOB_TYPE|JOB_AD|STAGE_TEMPLATE):[A-Za-z0-9_-]{1,64}$/.test(x))) {
    console.error('--only expects KIND:ID[,KIND:ID…]'); process.exit(2);
  }
  // Both modes are local: the guarded executor's environment rules.
  checkEnvironmentStatic({ url, localOnly: apply ? flag('local-only') : true, allowDb: arg('allow-db'), env: process.env });
  const c = new Client({ connectionString: url });
  await c.connect();
  let out;
  try {
    if (!apply) {
      await c.query('BEGIN TRANSACTION READ ONLY');
      const p = await plan(c, only);
      await c.query('ROLLBACK');
      out = { mode: 'REPORT', ...p, rows: undefined, plannedReferences: p.rows.length };
    } else {
      await c.query('BEGIN');
      await c.query(`SELECT pg_advisory_xact_lock(hashtextextended('tempworks.document-type-refs.reconcile', 0))`);
      const before = (await c.query(`SELECT md5(string_agg(md5(x::text), '' ORDER BY x.id)) h FROM (SELECT id, "requiredDocuments"::text r FROM job_types UNION ALL SELECT id, "requiredDocuments" FROM job_ads UNION ALL SELECT id, "requirementsDocuments"::text FROM stage_templates) x`)).rows[0].h;
      const p = await plan(c, only);
      let inserted = 0;
      for (const r of p.rows) {
        const res = await c.query(
          `INSERT INTO document_requirement_refs (id, "sourceKind", "sourceId", "jobTypeId", "jobAdId", "stageTemplateId", "documentTypeId", resolution, "unresolvedKey", "legacyValue", origin, position)
           VALUES (gen_random_uuid()::text, $1, $2, $3, $4, $5, $6, $7, $8, $9, 'RECONCILIATION', $10) ON CONFLICT DO NOTHING`,
          [r.sourceKind, r.sourceId, r.jobTypeId ?? null, r.jobAdId ?? null, r.stageTemplateId ?? null, r.documentTypeId, r.resolution, r.unresolvedKey, r.legacyValue, r.position]);
        inserted += res.rowCount;
      }
      const after = (await c.query(`SELECT md5(string_agg(md5(x::text), '' ORDER BY x.id)) h FROM (SELECT id, "requiredDocuments"::text r FROM job_types UNION ALL SELECT id, "requiredDocuments" FROM job_ads UNION ALL SELECT id, "requirementsDocuments"::text FROM stage_templates) x`)).rows[0].h;
      if (before !== after) throw new Error('historical name lists changed during reconciliation; rolled back');
      await c.query('COMMIT');
      out = { mode: 'APPLY', ...p, rows: undefined, plannedReferences: p.rows.length, inserted, historicalValuesUnchanged: true };
    }
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    await c.end();
  }
  if (arg('out')) writeFileSync(arg('out'), JSON.stringify(out, null, 2));
  console.log(JSON.stringify({ mode: out.mode, summary: out.summary, plannedReferences: out.plannedReferences, inserted: out.inserted ?? 0, findings: out.findings.length }, null, 2));
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e.code ? (e.message && e.message !== e.code ? `${e.code}: ${e.message}` : e.code) : e); process.exitCode = 1; });
