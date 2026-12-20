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
 *
 * Phase 5 (REV-063) — FAIL CLOSED on invalid configuration. A requirement is
 * never dropped because its configuration is broken; instead the broken
 * entry becomes a requirement in state MISSING with a configuration reason,
 * and the summary is not complete (`invalid` > 0) — a transition is refused
 * with a localized error naming what an authorized user must correct:
 *   TYPE_DELETED            a stage requirement (or a reference) points to a
 *                           soft-deleted document type;
 *   TYPE_MISSING            a stage requirement row whose document type no
 *                           longer exists;
 *   UNRESOLVED              a name that matches no live document type;
 *   AMBIGUOUS               a name that matches more than one live document
 *                           type case-insensitively (never guessed);
 *   INVALID_CONFIGURATION   a job ad's requiredDocuments cannot be parsed as
 *                           a JSON list of strings;
 *   SOURCE_MISSING          the person, or the stage, references a job type /
 *                           job ad / stage / stage template that does not
 *                           exist at all (a soft-deleted job type or job ad is
 *                           still read: its requirements keep applying);
 *   SOURCE_TENANT_CONFLICT  the job ad, or the stage's workflow, belongs to
 *                           another tenant than the person.
 * A genuinely empty requirement set (no source configures anything) is
 * complete.
 *
 * Phase 5 (P4-DOCUMENT-TYPE-ID, approved 2026-12-05) — documentTypeId is the
 * canonical identity. Stage requirements are stored by id. In the
 * name-based lists (JobType.requiredDocuments, JobAd.requiredDocuments,
 * StageTemplate.requirementsDocuments) an entry that equals a document type
 * id is resolved BY ID (stable across renames); any other entry is a legacy
 * name, still supported, and reported when unresolved / ambiguous / deleted.
 *
 * Phase 6 (P6-DOCUMENT-TYPE-SCHEMA) — those three sources now have STABLE
 * references (document_requirement_refs, document-requirement-refs.ts). A
 * source that has reference rows is resolved from them only, by id: renaming
 * or translating a document type never changes the requirement, and an
 * unresolved row (UNRESOLVED / AMBIGUOUS / MALFORMED, or a referenced type
 * soft-deleted since) fails closed with its reason. A source without
 * reference rows keeps the name rules above (same classifier). This stays
 * the one resolver: no consumer resolves requirements by itself.
 */
import { isExpiredAt } from './document-expiry';
import { classifyEntry, loadTypeIndex, parseNameList, refsOfSources, type RefRow, type TypeIndex } from './document-requirement-refs';

export type RequirementSourceKind = 'STAGE' | 'STAGE_TEMPLATE' | 'JOB_TYPE' | 'JOB_AD';
export type RequirementState = 'SATISFIED' | 'IN_REVIEW' | 'MISSING';
export type RequirementMissingReason =
  | 'NONE' | 'REJECTED' | 'EXPIRED' | 'UNRESOLVED'
  // Phase 5 (REV-063): configuration reasons (fail closed).
  | 'TYPE_DELETED' | 'TYPE_MISSING' | 'AMBIGUOUS' | 'INVALID_CONFIGURATION' | 'SOURCE_MISSING' | 'SOURCE_TENANT_CONFLICT';

/** Reasons that mean the CONFIGURATION is invalid (not the person's documents). */
export const CONFIGURATION_REASONS: ReadonlySet<RequirementMissingReason> = new Set<RequirementMissingReason>([
  'UNRESOLVED', 'TYPE_DELETED', 'TYPE_MISSING', 'AMBIGUOUS', 'INVALID_CONFIGURATION', 'SOURCE_MISSING', 'SOURCE_TENANT_CONFLICT',
]);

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
  /** Requirements whose configuration is invalid (REV-063); never complete while > 0. */
  invalid: number;
  /** Every requirement SATISFIED (vacuously true with no requirements). */
  complete: boolean;
}

export const subjectKey = (s: { kind: string; id: string }) => `${s.kind}:${s.id}`;

/** Parse a name list. `null` means the stored value is malformed (fail closed, REV-063). */
const parseNames = parseNameList;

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
          select: { stageId: true, documentTypeId: true, documentType: { select: { id: true, name: true, category: true, deletedAt: true } } },
        })
      : [],
    stageIds.length ? db.workflowStage.findMany({ where: { id: { in: stageIds } }, select: { id: true, name: true, workflow: { select: { tenantId: true } } } }) : [],
    // REV-063: a soft-deleted job type / job ad is still read (its requirements keep applying).
    jobTypeIds.length
      ? db.jobType.findMany({ where: { id: { in: jobTypeIds } }, select: { id: true, name: true, requiredDocuments: true } })
      : [],
    jobAdIds.length
      ? db.jobAd.findMany({ where: { id: { in: jobAdIds } }, select: { id: true, title: true, requiredDocuments: true, tenantId: true } })
      : [],
    templateIds.length
      ? db.stageTemplate.findMany({ where: { id: { in: templateIds } }, select: { id: true, name: true, requirementsDocuments: true } })
      : [],
  ]);

  // Phase 6: stable references of the name-based sources (by id).
  const [tplRefs, jtRefs, adRefs] = await Promise.all([
    refsOfSources(db, 'STAGE_TEMPLATE', templates.map((t: any) => t.id)),
    refsOfSources(db, 'JOB_TYPE', jobTypes.map((j: any) => j.id)),
    refsOfSources(db, 'JOB_AD', jobAds.map((a: any) => a.id)),
  ]);
  // Name / id → document type (only when a source without references has a name list).
  const anyNames = templates.some((t: any) => !tplRefs.has(t.id) && (t.requirementsDocuments ?? []).length)
    || jobTypes.some((j: any) => !jtRefs.has(j.id) && (j.requiredDocuments ?? []).length)
    || jobAds.some((a: any) => !adRefs.has(a.id) && (parseNames(a.requiredDocuments) ?? ['?']).length);
  const typeIndex: TypeIndex | null = anyNames ? await loadTypeIndex(db) : null;
  const stageName = new Map<string, string>(stages.map((s: any) => [s.id, s.name]));
  const stageById = new Map<string, any>(stages.map((s: any) => [s.id, s]));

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
  /** A requirement that cannot be resolved, with its configuration reason (REV-063). */
  const addInvalid = (m: Map<string, ResolvedRequirement>, key: string, label: string, reason: RequirementMissingReason, src: RequirementSource) => {
    let r = m.get(key);
    if (!r) { r = blank(key, null, label, null); r.reason = reason; m.set(key, r); }
    if (!r.sources.some((x) => x.kind === src.kind && x.id === src.id)) r.sources.push(src);
  };
  const addByName = (m: Map<string, ResolvedRequirement>, rawName: string, src: RequirementSource) => {
    const name = String(rawName ?? '').trim();
    if (!name || !typeIndex) return;
    // P4-DOCUMENT-TYPE-ID: an entry equal to a document type id is resolved by id (classifyEntry).
    const c = classifyEntry(typeIndex, name);
    if (c.resolution === 'RESOLVED') add(m, c.type.id, c.type.name, c.type.category ?? null, src);
    else if (c.resolution === 'TYPE_DELETED') addInvalid(m, `deleted:${c.type.id}`, c.type.name, 'TYPE_DELETED', src);
    else if (c.resolution === 'AMBIGUOUS') addInvalid(m, `ambiguous:${norm(name)}`, name, 'AMBIGUOUS', src);
    else add(m, null, name, null, src); // UNRESOLVED (reason set by blank())
  };
  /** Phase 6: a source with reference rows — by id; unresolved rows fail closed. */
  const addByRefs = (m: Map<string, ResolvedRequirement>, refs: RefRow[], src: RequirementSource) => {
    for (const r of refs) {
      const t = r.documentType;
      if (t) {
        if (t.deletedAt) addInvalid(m, `deleted:${t.id}`, t.name, 'TYPE_DELETED', src);
        else add(m, t.id, t.name, t.category ?? null, src);
        continue;
      }
      const label = String(r.legacyValue ?? '').trim();
      if (r.resolution === 'AMBIGUOUS') addInvalid(m, `ambiguous:${norm(label)}`, label, 'AMBIGUOUS', src);
      else if (r.resolution === 'MALFORMED') addInvalid(m, `source:${src.kind}:${src.id}`, src.label, 'INVALID_CONFIGURATION', src);
      else add(m, null, label || '?', null, src); // UNRESOLVED
    }
  };

  for (const s of subjects) {
    const m = new Map<string, ResolvedRequirement>();
    if (s.stageId) {
      const st = stageById.get(s.stageId);
      const src: RequirementSource = { kind: 'STAGE', id: s.stageId, label: stageName.get(s.stageId) ?? '' };
      if (!st) {
        addInvalid(m, `source:STAGE:${s.stageId}`, '', 'SOURCE_MISSING', src);
      } else if (st.workflow?.tenantId && s.tenantId && st.workflow.tenantId !== s.tenantId) {
        // Another tenant's stage: flagged, but its name is never disclosed.
        addInvalid(m, `source:STAGE:${s.stageId}`, '', 'SOURCE_TENANT_CONFLICT', { ...src, label: '' });
      } else {
        for (const r of stageReqs) {
          if (r.stageId !== s.stageId) continue;
          if (!r.documentType) { addInvalid(m, `missing:${r.documentTypeId}`, '', 'TYPE_MISSING', src); continue; }
          if (r.documentType.deletedAt) { addInvalid(m, `deleted:${r.documentType.id}`, r.documentType.name, 'TYPE_DELETED', src); continue; }
          add(m, r.documentType.id, r.documentType.name, r.documentType.category ?? null, src);
        }
      }
    }
    if (s.stageTemplateId) {
      const tpl = templates.find((t: any) => t.id === s.stageTemplateId);
      const src: RequirementSource = { kind: 'STAGE_TEMPLATE', id: s.stageTemplateId, label: tpl?.name ?? '' };
      if (!tpl) addInvalid(m, `source:STAGE_TEMPLATE:${s.stageTemplateId}`, '', 'SOURCE_MISSING', src);
      else if (tplRefs.has(tpl.id)) addByRefs(m, tplRefs.get(tpl.id)!, src);
      else for (const n of tpl.requirementsDocuments ?? []) addByName(m, n, src);
    }
    if (s.jobTypeId) {
      const jt = jobTypes.find((j: any) => j.id === s.jobTypeId);
      const src: RequirementSource = { kind: 'JOB_TYPE', id: s.jobTypeId, label: jt?.name ?? '' };
      if (!jt) addInvalid(m, `source:JOB_TYPE:${s.jobTypeId}`, '', 'SOURCE_MISSING', src);
      else if (jtRefs.has(jt.id)) addByRefs(m, jtRefs.get(jt.id)!, src);
      else for (const n of jt.requiredDocuments ?? []) addByName(m, n, src);
    }
    if (s.jobAdId) {
      const ad = jobAds.find((a: any) => a.id === s.jobAdId);
      const src: RequirementSource = { kind: 'JOB_AD', id: s.jobAdId, label: ad?.title ?? '' };
      if (!ad) {
        addInvalid(m, `source:JOB_AD:${s.jobAdId}`, '', 'SOURCE_MISSING', src);
      } else if (ad.tenantId && s.tenantId && ad.tenantId !== s.tenantId) {
        // REV-063: an ad of ANOTHER tenant is a configuration conflict (fail closed), not "no requirements".
        // Its title is another tenant's data: flagged, never disclosed.
        addInvalid(m, `source:JOB_AD:${ad.id}`, '', 'SOURCE_TENANT_CONFLICT', { ...src, label: '' });
      } else if (adRefs.has(ad.id)) {
        addByRefs(m, adRefs.get(ad.id)!, src);
      } else {
        const names = parseNames(ad.requiredDocuments);
        if (names === null) addInvalid(m, `source:JOB_AD:${ad.id}`, ad.title, 'INVALID_CONFIGURATION', src);
        else for (const n of names) addByName(m, n, src);
      }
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
    const invalid = requirements.filter((r) => r.state === 'MISSING' && r.reason !== null && CONFIGURATION_REASONS.has(r.reason)).length;
    out.set(subjectKey(s), {
      requirements, total: requirements.length, satisfied, inReview,
      missing: requirements.length - satisfied - inReview,
      invalid,
      complete: satisfied === requirements.length && invalid === 0,
    });
  }
  return out;
}
