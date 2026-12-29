/**
 * Phase 6 (P6-DOCUMENT-TYPE-SCHEMA) — required-document configuration by
 * document type ID.
 *
 * Configuration screens (job types, job ads) select document types by id and
 * send `requiredDocumentTypeIds`; the backend stores stable references, so a
 * later rename or translation of a document type never changes the
 * requirement. Names are display only.
 *
 * Opening an existing configuration:
 *   * a source WITH references (`requiredDocumentRefs` is a list) — the
 *     selected ids are `requiredDocumentTypeIds`; reconciled entries that
 *     could not be resolved (no id, or a deleted type) are reported, never
 *     guessed;
 *   * a source WITHOUT references (legacy name list, `requiredDocumentRefs`
 *     null/absent) — each name is matched to the document type list only when
 *     it is a type id or matches exactly ONE type case-insensitively; any
 *     other entry is reported as unresolved.
 * Saving sends the selected ids only; reported entries are replaced by the
 * selection (the screen says so before saving).
 */
export interface DocTypeOption { id: string; name: string }

export type UnresolvedKind = 'UNRESOLVED' | 'AMBIGUOUS' | 'TYPE_DELETED' | 'MALFORMED';

export interface RequirementRefView {
  documentTypeId: string | null;
  name: string;
  resolution: string;
  legacyValue: string | null;
}

export interface RequirementSource {
  requiredDocuments?: unknown;
  requiredDocumentTypeIds?: string[] | null;
  requiredDocumentRefs?: RequirementRefView[] | null;
}

export interface UnresolvedEntry { value: string; kind: UnresolvedKind }

export interface RequirementSelection {
  ids: string[];
  unresolved: UnresolvedEntry[];
  /** Selected types that are not in the option list (e.g. inactive), so they stay visible. */
  extraOptions: DocTypeOption[];
}

const norm = (s: string) => s.trim().toLowerCase();

function nameList(raw: unknown): string[] | null {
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

export function initialRequirementSelection(src: RequirementSource | null | undefined, options: DocTypeOption[]): RequirementSelection {
  const out: RequirementSelection = { ids: [], unresolved: [], extraOptions: [] };
  if (!src) return out;
  const byId = new Map(options.map((o) => [o.id, o]));
  const addId = (id: string, name?: string) => {
    if (out.ids.includes(id)) return;
    out.ids.push(id);
    if (!byId.has(id) && !out.extraOptions.some((o) => o.id === id)) out.extraOptions.push({ id, name: name || id });
  };

  if (Array.isArray(src.requiredDocumentRefs)) {
    for (const r of src.requiredDocumentRefs) {
      if (r.documentTypeId && r.resolution !== 'TYPE_DELETED') addId(r.documentTypeId, r.name);
      else out.unresolved.push({ value: r.legacyValue || r.name || '', kind: (r.resolution as UnresolvedKind) || 'UNRESOLVED' });
    }
    return out;
  }

  const list = nameList(src.requiredDocuments);
  if (list === null) {
    out.unresolved.push({ value: String(src.requiredDocuments ?? ''), kind: 'MALFORMED' });
    return out;
  }
  const seen = new Set<string>();
  for (const entry of list) {
    if (!entry.trim()) continue;
    const exact = byId.get(entry.trim());
    if (exact) { addId(exact.id); continue; }
    const matches = options.filter((o) => norm(o.name) === norm(entry));
    if (matches.length === 1) { addId(matches[0].id); continue; }
    const key = norm(entry);
    if (seen.has(key)) continue;
    seen.add(key);
    out.unresolved.push({ value: entry, kind: matches.length > 1 ? 'AMBIGUOUS' : 'UNRESOLVED' });
  }
  return out;
}

/** Unresolved entries of a source as returned by the API (for list badges). */
export function unresolvedOf(src: RequirementSource | null | undefined): UnresolvedEntry[] {
  if (!src || !Array.isArray(src.requiredDocumentRefs)) return [];
  return src.requiredDocumentRefs
    .filter((r) => !r.documentTypeId || r.resolution === 'TYPE_DELETED')
    .map((r) => ({ value: r.legacyValue || r.name || '', kind: (r.resolution as UnresolvedKind) || 'UNRESOLVED' }));
}

export function toggleId(ids: string[], id: string): string[] {
  return ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];
}
