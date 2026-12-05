/**
 * Phase 4 (BD-20, approved 2026-12-05) — the ONE resolver of a person's
 * required documents and of whether each requirement is satisfied.
 *
 * Requirements = the UNION, without duplicates, of
 *   * the current workflow stage's required document types
 *     (workflow_stage_required_docs, isRequired = true) — or, for the legacy
 *     stage-template pipeline, the template's requirementsDocuments names,
 *   * the person's job type (JobType.requiredDocuments, document-type names),
 *   * the person's job ad (JobAd.requiredDocuments, JSON list of names; only an
 *     ad of the person's tenant or a global ad).
 * Names are matched to document types case-insensitively (document type
 * names are unique). A name that matches no live document type is kept as an
 * UNRESOLVED requirement and is shown missing — it is never dropped silently.
 * Each requirement carries its provenance (every source that requires it).
 *
 * State of a requirement:
 *   SATISFIED  a VERIFIED document of that type that is owned by the person
 *              (entityType / entityId), of the person's tenant (or unstamped),
 *              not expired (Europe/Bratislava rule, document-expiry.ts; a
 *              stored EXPIRED status also counts as expired), not archived
 *              and not soft-deleted;
 *   IN_REVIEW  no satisfying document but a live PENDING one (in review —
 *              it does NOT satisfy);
 *   MISSING    otherwise, with the reason: NONE (nothing on file), REJECTED,
 *              EXPIRED, or UNRESOLVED (the name matches no document type).
 * Archived or deleted documents never count. Procurement tracking
 * (document_procurements, TW-005) is attached for information only: no
 * procurement state ever verifies or satisfies a requirement.
 *
 * Every consumer (stage details, the transition gate, the legacy employee
 * stage gate, the board) calls this function, so they agree by construction.
 */
import { isExpiredAt } from './document-expiry';

export type RequirementSourceKind = 'STAGE' | 'STAGE_TEMPLATE' | 'JOB_TYPE' | 'JOB_AD';
export type RequirementState = 'SATISFIED' | 'IN_REVIEW' | 'MISSING';
export type RequirementMissingReason = 'NONE' | 'REJECTED' | 'EXPIRED' | 'UNRESOLVED';

export interface RequirementSubject {
  kind: 'APPLICANT' | 'EMPLOYEE';
  id: string;
  /** Effective tenant of the person (personTenantOf); null = unstamped. */
  tenantId: string | null;
  jobTypeId?: string | null;
  jobAdId?: string | null;
  /** Current workflow stage (or the stage the gate is checking). */
  stageId?: string | null;
  /** Legacy stage template (StageTemplate.requirementsDocuments, names). */
  stageTemplateId?: string | null;
}

export interface RequirementSource { kind: RequirementSourceKind; id: string; label: string }

export interface ResolvedRequirement {
  /** documentTypeId, or `name:<lower-case name>` for an unresolved name. */
  key: string;
  documentTypeId: string | null;
  documentTypeName: string;
  category: string | null;
  sources: RequirementSource[];
  state: RequirementState;
  reason: RequirementMissingReason | null;
  /** The satisfying (or in-review) document, when there is one. */
  documentId: string | null;
  expiryDate: Date | null;
  /** Information only — never affects `state`. */
  procurement: { status: string; updatedAt: Date } | null;
}

export interface RequirementSummary {
  requirements: ResolvedRequirement[];
  total: number;
  satisfied: number;
  inReview: number;
  missing: number;
  /** Every requirement SATISFIED (vacuously true with no requirements). */
  complete: boolean;
}

export const subjectKey = (s: { kind: string; id: string }) => `${s.kind}:${s.id}`;

function parseNames(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map(String);
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

const norm = (n: string) => n.trim().toLowerCase();

/**
 * Resolve the requirements of every subject in one batch (a fixed number of
 * queries whatever the number of subjects). Keyed by subjectKey(subject).
 */
export async function resolveRequiredDocuments(
  db: any, subjects: RequirementSubject[], opts: { now?: Date } = {},
): Promise<Map<string, RequirementSummary>> {
  const now = opts.now ?? new Date();
  const out = new Map<string, RequirementSummary>();
  if (!subjects.length) return out;

  const uniq = <T>(xs: (T | null | undefined)[]) => [...new Set(xs.filter((x): x is T => !!x))];
  const stageIds = uniq(subjects.map((s) => s.stageId));
  const jobTypeIds = uniq(subjects.map((s) => s.jobTypeId));
  const jobAdIds = uniq(subjects.map((s) => s.jobAdId));
  const templateIds = uniq(subjects.map((s) => s.stageTemplateId));

  const [stageReqs, stages, jobTypes, jobAds, templates] = await Promise.all([
    stageIds.length
      ? db.workflowStageRequiredDoc.findMany({
          where: { stageId: { in: stageIds }, isRequired: true },
          select: { stageId: true, documentType: { select: { id: true, name: true, category: true, deletedAt: true } } },
        })
      : [],
    stageIds.length ? db.workflowStage.findMany({ where: { id: { in: stageIds } }, select: { id: true, name: true } }) : [],
    jobTypeIds.length
      ? db.jobType.findMany({ where: { id: { in: jobTypeIds }, deletedAt: null }, select: { id: true, name: true, requiredDocuments: true } })
      : [],
    jobAdIds.length
      ? db.jobAd.findMany({ where: { id: { in: jobAdIds }, deletedAt: null }, select: { id: true, title: true, requiredDocuments: true, tenantId: true } })
      : [],
    templateIds.length
      ? db.stageTemplate.findMany({ where: { id: { in: templateIds } }, select: { id: true, name: true, requirementsDocuments: true } })
      : [],
  ]);

  // Name → document type (only when some name-based requirement exists).
  const anyNames = templates.some((t: any) => (t.requirementsDocuments ?? []).length) || jobTypes.some((j: any) => (j.requiredDocuments ?? []).length) || jobAds.some((a: any) => parseNames(a.requiredDocuments).length);
  const typeByName = new Map<string, { id: string; name: string; category: string | null }>();
  if (anyNames) {
    const types = await db.documentType.findMany({ where: { deletedAt: null }, select: { id: true, name: true, category: true } });
    for (const t of types) typeByName.set(norm(t.name), t);
  }
  const stageName = new Map<string, string>(stages.map((s: any) => [s.id, s.name]));

  // Requirements per subject (union, provenance kept).
  const reqsOf = new Map<string, Map<string, ResolvedRequirement>>();
  const blank = (key: string, typeId: string | null, name: string, category: string | null): ResolvedRequirement => ({
    key, documentTypeId: typeId, documentTypeName: name, category, sources: [],
    state: 'MISSING', reason: typeId ? 'NONE' : 'UNRESOLVED', documentId: null, expiryDate: null, procurement: null,
  });
  const add = (m: Map<string, ResolvedRequirement>, typeId: string | null, name: string, category: string | null, src: RequirementSource) => {
    const key = typeId ?? `name:${norm(name)}`;
    let r = m.get(key);
    if (!r) { r = blank(key, typeId, name, category); m.set(key, r); }
    if (!r.sources.some((x) => x.kind === src.kind && x.id === src.id)) r.sources.push(src);
  };
  const addByName = (m: Map<string, ResolvedRequirement>, rawName: string, src: RequirementSource) => {
    const name = String(rawName ?? '').trim();
    if (!name) return;
    const t = typeByName.get(norm(name));
    add(m, t?.id ?? null, t?.name ?? name, t?.category ?? null, src);
  };

  for (const s of subjects) {
    const m = new Map<string, ResolvedRequirement>();
    if (s.stageId) {
      for (const r of stageReqs) {
        if (r.stageId !== s.stageId || !r.documentType || r.documentType.deletedAt) continue;
        add(m, r.documentType.id, r.documentType.name, r.documentType.category ?? null,
          { kind: 'STAGE', id: s.stageId, label: stageName.get(s.stageId) ?? '' });
      }
    }
    const tpl = s.stageTemplateId ? templates.find((t: any) => t.id === s.stageTemplateId) : null;
    if (tpl) for (const n of tpl.requirementsDocuments ?? []) addByName(m, n, { kind: 'STAGE_TEMPLATE', id: tpl.id, label: tpl.name });
    const jt = s.jobTypeId ? jobTypes.find((j: any) => j.id === s.jobTypeId) : null;
    if (jt) for (const n of jt.requiredDocuments ?? []) addByName(m, n, { kind: 'JOB_TYPE', id: jt.id, label: jt.name });
    const ad = s.jobAdId ? jobAds.find((a: any) => a.id === s.jobAdId) : null;
    // An ad of ANOTHER tenant never imposes requirements on this person.
    if (ad && (!ad.tenantId || !s.tenantId || ad.tenantId === s.tenantId)) {
      for (const n of parseNames(ad.requiredDocuments)) addByName(m, n, { kind: 'JOB_AD', id: ad.id, label: ad.title });
    }
    reqsOf.set(subjectKey(s), m);
  }

  // Documents and procurement rows of the required types, owner-bound.
  const typeIds = uniq([...reqsOf.values()].flatMap((m) => [...m.values()].map((r) => r.documentTypeId)));
  const owners = (kind: 'APPLICANT' | 'EMPLOYEE') => uniq(subjects.filter((s) => s.kind === kind).map((s) => s.id));
  const ownerOr = (['APPLICANT', 'EMPLOYEE'] as const)
    .map((k) => ({ k, ids: owners(k) }))
    .filter((x) => x.ids.length)
    .map((x) => ({ entityType: x.k, entityId: { in: x.ids } }));
  const [docs, procs] = typeIds.length && ownerOr.length
    ? await Promise.all([
        db.document.findMany({
          // Archived and deleted documents never count (ACTIVE_DOCUMENT_WHERE).
          where: { OR: ownerOr, documentTypeId: { in: typeIds }, deletedAt: null, archivedAt: null },
          select: { id: true, entityType: true, entityId: true, documentTypeId: true, status: true, expiryDate: true, tenantId: true, createdAt: true },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        }),
        db.documentProcurement
          ? db.documentProcurement.findMany({
              where: { OR: ownerOr.map((o) => ({ ownerType: o.entityType, ownerId: o.entityId })), documentTypeId: { in: typeIds } },
              select: { ownerType: true, ownerId: true, documentTypeId: true, status: true, updatedAt: true, tenantId: true },
            })
          : [],
      ])
    : [[], []];

  for (const s of subjects) {
    const m = reqsOf.get(subjectKey(s))!;
    const inTenant = (t: string | null) => t === null || t === s.tenantId;
    const mine = docs.filter((d: any) => d.entityType === s.kind && d.entityId === s.id && inTenant(d.tenantId ?? null));
    for (const r of m.values()) {
      if (!r.documentTypeId) continue; // UNRESOLVED stays MISSING
      const ofType = mine.filter((d: any) => d.documentTypeId === r.documentTypeId);
      const expired = (d: any) => d.status === 'EXPIRED' || isExpiredAt(d.expiryDate, now);
      const ok = ofType.find((d: any) => d.status === 'VERIFIED' && !expired(d));
      const pending = ofType.find((d: any) => d.status === 'PENDING' && !expired(d));
      if (ok) {
        Object.assign(r, { state: 'SATISFIED', reason: null, documentId: ok.id, expiryDate: ok.expiryDate ?? null });
      } else if (pending) {
        Object.assign(r, { state: 'IN_REVIEW', reason: null, documentId: pending.id, expiryDate: pending.expiryDate ?? null });
      } else {
        // Most recent document decides the reason shown.
        const latest = ofType[0];
        r.state = 'MISSING';
        r.reason = !latest ? 'NONE' : expired(latest) ? 'EXPIRED' : latest.status === 'REJECTED' ? 'REJECTED' : 'NONE';
        r.documentId = latest?.id ?? null;
        r.expiryDate = latest?.expiryDate ?? null;
      }
      const p = procs.find((x: any) => x.ownerType === s.kind && x.ownerId === s.id && x.documentTypeId === r.documentTypeId && inTenant(x.tenantId ?? null));
      r.procurement = p ? { status: p.status, updatedAt: p.updatedAt } : null;
    }
    const requirements = [...m.values()];
    const satisfied = requirements.filter((r) => r.state === 'SATISFIED').length;
    const inReview = requirements.filter((r) => r.state === 'IN_REVIEW').length;
    out.set(subjectKey(s), {
      requirements, total: requirements.length, satisfied, inReview,
      missing: requirements.length - satisfied - inReview,
      complete: satisfied === requirements.length,
    });
  }
  return out;
}
