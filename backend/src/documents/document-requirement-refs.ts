/**
 * Phase 6 (P6-DOCUMENT-TYPE-SCHEMA; completes P4-DOCUMENT-TYPE-ID) — stable
 * required-document references of the three NAME-based requirement sources:
 *
 *   JOB_TYPE        job_types.requiredDocuments           (text[])
 *   JOB_AD          job_ads.requiredDocuments             (JSON text)
 *   STAGE_TEMPLATE  stage_templates.requirementsDocuments (text[], legacy)
 *
 * (Workflow stages already reference document types by id.)
 *
 * document_requirement_refs holds one row per requirement of a source, by
 * documentTypeId. Rule, everywhere (resolver, configuration screens,
 * revert impact, reconciliation):
 *
 *   * a source that HAS reference rows is resolved from them only — by id,
 *     so renaming or translating a document type never changes the
 *     requirement. An unresolved row (UNRESOLVED / AMBIGUOUS / MALFORMED,
 *     or a referenced type that is now soft-deleted) stays a requirement
 *     that FAILS CLOSED;
 *   * a source WITHOUT reference rows (not reconciled yet) keeps the
 *     Phase 4/5 behaviour: its name list is resolved by the resolver's
 *     name rules (id → unique live name → ambiguous / deleted / unresolved).
 *
 * The name lists are never cleared: configuration writes keep them in step
 * with the current names (for the screens and the public application form
 * that show names), and the reconciliation never changes them.
 *
 * Classification of one legacy entry (shared with the resolver):
 *   RESOLVED      the entry is a document type id, or matches exactly one
 *                 live type case-insensitively;
 *   AMBIGUOUS     it matches several live types (never guessed);
 *   TYPE_DELETED  it matches only a soft-deleted type (or is its id);
 *   UNRESOLVED    it matches nothing.
 */
import { BadRequestAppException } from '../common/errors/app-exception';

export type RequirementSourceKindRef = 'JOB_TYPE' | 'JOB_AD' | 'STAGE_TEMPLATE';
export type RefResolution = 'RESOLVED' | 'TYPE_DELETED' | 'UNRESOLVED' | 'AMBIGUOUS' | 'MALFORMED';

export interface TypeRow { id: string; name: string; category: string | null; deletedAt: Date | null }
export interface TypeIndex {
  byId: Map<string, TypeRow>;
  liveByName: Map<string, TypeRow[]>;
  deletedByName: Map<string, TypeRow>;
}
export type EntryClass =
  | { resolution: 'RESOLVED'; type: TypeRow }
  | { resolution: 'TYPE_DELETED'; type: TypeRow }
  | { resolution: 'AMBIGUOUS'; type: null }
  | { resolution: 'UNRESOLVED'; type: null };

export const normName = (n: string) => n.trim().toLowerCase();

/** Every document type, indexed by id and by case-insensitive name. */
export async function loadTypeIndex(db: any): Promise<TypeIndex> {
  const types: TypeRow[] = await db.documentType.findMany({ select: { id: true, name: true, category: true, deletedAt: true } });
  const idx: TypeIndex = { byId: new Map(), liveByName: new Map(), deletedByName: new Map() };
  for (const t of types) {
    idx.byId.set(t.id, t);
    const k = normName(t.name);
    if (t.deletedAt) { idx.deletedByName.set(k, t); continue; }
    const list = idx.liveByName.get(k) ?? [];
    list.push(t);
    idx.liveByName.set(k, list);
  }
  return idx;
}

/** Classify one legacy entry (a type id or a name). */
export function classifyEntry(idx: TypeIndex, raw: string): EntryClass {
  const entry = String(raw ?? '').trim();
  const byId = idx.byId.get(entry);
  if (byId) return byId.deletedAt ? { resolution: 'TYPE_DELETED', type: byId } : { resolution: 'RESOLVED', type: byId };
  const live = idx.liveByName.get(normName(entry)) ?? [];
  if (live.length === 1) return { resolution: 'RESOLVED', type: live[0] };
  if (live.length > 1) return { resolution: 'AMBIGUOUS', type: null };
  const del = idx.deletedByName.get(normName(entry));
  if (del) return { resolution: 'TYPE_DELETED', type: del };
  return { resolution: 'UNRESOLVED', type: null };
}

/** Parse a stored name list. `null` = malformed (fail closed). */
export function parseNameList(raw: unknown): string[] | null {
  if (raw === null || raw === undefined) return [];
  if (Array.isArray(raw)) return raw.every((x) => typeof x === 'string') ? raw as string[] : null;
  if (typeof raw !== 'string') return null;
  if (!raw.trim()) return [];
  try {
    const v = JSON.parse(raw);
    if (v === null) return [];
    return Array.isArray(v) && v.every((x) => typeof x === 'string') ? v : null;
  } catch {
    return null;
  }
}

export interface RefRow {
  id: string;
  sourceKind: RequirementSourceKindRef;
  sourceId: string;
  documentTypeId: string | null;
  resolution: RefResolution;
  legacyValue: string | null;
  origin: 'RECONCILIATION' | 'CONFIGURATION';
  position: number;
  documentType: TypeRow | null;
}

const FK: Record<RequirementSourceKindRef, 'jobTypeId' | 'jobAdId' | 'stageTemplateId'> = {
  JOB_TYPE: 'jobTypeId', JOB_AD: 'jobAdId', STAGE_TEMPLATE: 'stageTemplateId',
};

/** Reference rows of the given sources, keyed by sourceId (ordered by position). */
export async function refsOfSources(db: any, kind: RequirementSourceKindRef, sourceIds: string[]): Promise<Map<string, RefRow[]>> {
  const out = new Map<string, RefRow[]>();
  if (!sourceIds.length || !db.documentRequirementRef) return out;
  const rows: RefRow[] = await db.documentRequirementRef.findMany({
    where: { sourceKind: kind, sourceId: { in: sourceIds } },
    select: {
      id: true, sourceKind: true, sourceId: true, documentTypeId: true, resolution: true, legacyValue: true, origin: true, position: true,
      documentType: { select: { id: true, name: true, category: true, deletedAt: true } },
    },
    orderBy: [{ position: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
  });
  for (const r of rows) {
    const list = out.get(r.sourceId) ?? [];
    list.push(r);
    out.set(r.sourceId, list);
  }
  return out;
}

/** The reference-based view of one source, for API responses. */
export function refView(refs: RefRow[]) {
  return refs.map((r) => ({
    documentTypeId: r.documentTypeId,
    name: r.documentType?.name ?? r.legacyValue ?? '',
    // A referenced type that was soft-deleted since is reported as such.
    resolution: r.documentType?.deletedAt ? 'TYPE_DELETED' : r.resolution,
    legacyValue: r.legacyValue,
    origin: r.origin,
  }));
}

/** Current display names of a reference list (unresolved rows keep their legacy value). */
export const refNames = (refs: RefRow[]) => refs.map((r) => r.documentType?.name ?? r.legacyValue ?? '').filter(Boolean);

/** Bound on the number of requirements of one source (a technical safeguard). */
export const MAX_REQUIREMENTS_PER_SOURCE = 50;

/**
 * Validate a configured list of document type ids: each must be an existing,
 * non-deleted type; duplicates are folded (first position kept). Refuses with
 * DOCUMENT_TYPE.REQUIREMENT_REFERENCE_INVALID (nothing written).
 */
export async function validateTypeIds(db: any, ids: unknown): Promise<TypeRow[]> {
  if (!Array.isArray(ids) || ids.some((x) => typeof x !== 'string' || !x.trim())) {
    throw new BadRequestAppException('DOCUMENT_TYPE.REQUIREMENT_REFERENCE_INVALID', 'Required documents must be a list of document type ids.');
  }
  const uniq = [...new Set((ids as string[]).map((x) => x.trim()))];
  if (uniq.length > MAX_REQUIREMENTS_PER_SOURCE) {
    throw new BadRequestAppException('DOCUMENT_TYPE.REQUIREMENT_TOO_MANY', `At most ${MAX_REQUIREMENTS_PER_SOURCE} required documents.`, { max: MAX_REQUIREMENTS_PER_SOURCE });
  }
  if (!uniq.length) return [];
  const found: TypeRow[] = await db.documentType.findMany({ where: { id: { in: uniq } }, select: { id: true, name: true, category: true, deletedAt: true } });
  const byId = new Map(found.map((t) => [t.id, t]));
  const bad = uniq.filter((id) => !byId.get(id) || byId.get(id)!.deletedAt);
  if (bad.length) {
    throw new BadRequestAppException('DOCUMENT_TYPE.REQUIREMENT_REFERENCE_INVALID',
      'A required document refers to a document type that does not exist or was deleted.', { count: bad.length });
  }
  return uniq.map((id) => byId.get(id)!);
}

/**
 * A configuration request that still sends NAMES (older clients): each name
 * must resolve unambiguously to a live type (never guessed). Refuses with
 * DOCUMENT_TYPE.REQUIREMENT_NAME_UNRESOLVED / _AMBIGUOUS / _DELETED.
 */
export async function typeIdsFromNames(db: any, names: unknown): Promise<string[]> {
  if (!Array.isArray(names) || names.some((x) => typeof x !== 'string')) {
    throw new BadRequestAppException('DOCUMENT_TYPE.REQUIREMENT_REFERENCE_INVALID', 'Required documents must be a list.');
  }
  const idx = await loadTypeIndex(db);
  const out: string[] = [];
  for (const n of names as string[]) {
    if (!n.trim()) continue;
    const c = classifyEntry(idx, n);
    if (c.resolution === 'RESOLVED') { out.push(c.type.id); continue; }
    const name = n.trim().slice(0, 100);
    if (c.resolution === 'AMBIGUOUS') throw new BadRequestAppException('DOCUMENT_TYPE.REQUIREMENT_NAME_AMBIGUOUS', `"${name}" matches more than one document type; choose the document type.`, { name });
    if (c.resolution === 'TYPE_DELETED') throw new BadRequestAppException('DOCUMENT_TYPE.REQUIREMENT_NAME_DELETED', `"${name}" is a deleted document type.`, { name });
    throw new BadRequestAppException('DOCUMENT_TYPE.REQUIREMENT_NAME_UNRESOLVED', `"${name}" is not a document type.`, { name });
  }
  return out;
}

/**
 * Replace the requirements of one source with the given (validated) types,
 * by id, inside the caller's transaction. Returns the current names (to keep
 * the historical name list of the source in step for name readers).
 */
export async function replaceSourceRefs(tx: any, kind: RequirementSourceKindRef, sourceId: string, types: TypeRow[], actorId: string | null): Promise<string[]> {
  await tx.documentRequirementRef.deleteMany({ where: { sourceKind: kind, sourceId } });
  if (types.length) {
    await tx.documentRequirementRef.createMany({
      data: types.map((t, i) => ({
        sourceKind: kind, sourceId, [FK[kind]]: sourceId,
        documentTypeId: t.id, resolution: 'RESOLVED', origin: 'CONFIGURATION', position: i, createdById: actorId,
      })),
    });
  }
  return types.map((t) => t.name);
}

/**
 * The requirement list a configuration request asks for: by id when
 * `ids` is given (preferred), else by names (resolved strictly), else
 * undefined (unchanged).
 */
export async function requestedTypes(db: any, ids: unknown, names: unknown): Promise<TypeRow[] | undefined> {
  if (ids !== undefined && ids !== null) return validateTypeIds(db, ids);
  if (names !== undefined && names !== null) return validateTypeIds(db, await typeIdsFromNames(db, names));
  return undefined;
}
