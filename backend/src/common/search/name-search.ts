/**
 * Phase 2 (BD-15, BD-16, BD-29) — shared search normalisation and
 * person-name matching.
 *
 * Rules (BD-16, approved 2026-12-04):
 *   - case-insensitive (Prisma `mode: 'insensitive'`);
 *   - leading / trailing whitespace removed, repeated whitespace between
 *     words collapsed to one space;
 *   - partial matching (`contains`).
 * Accent / diacritic-insensitive matching is deferred (no PostgreSQL
 * extension, no migration).
 *
 * A person-name search matches when EVERY word of the term is contained in
 * one of the name fields (first / middle / last name). "John Smith",
 * "smith john", "jo sm" and "Smith" therefore all find John Smith; a full
 * name never needs to be stored as one column. Identifier fields (person
 * number, e-mail, …) are matched against the whole normalised term.
 *
 * These helpers only build Prisma `where` fragments. Callers AND them with
 * their authorization predicates; a search fragment is never assigned to a
 * top-level `OR`/`AND` key that already carries scope.
 */

/** Upper bound for the normalised term (longer input is truncated). */
export const MAX_SEARCH_LENGTH = 200;
/** Upper bound for the number of words used for name matching. */
export const MAX_SEARCH_TOKENS = 8;

/** BD-16 normalisation. Returns '' for empty / whitespace-only / non-string input. */
export function normalizeSearchTerm(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\s+/g, ' ').trim().slice(0, MAX_SEARCH_LENGTH).trim();
}

/** Words of a normalised term (at most MAX_SEARCH_TOKENS). */
export function searchTokens(term: string): string[] {
  const n = normalizeSearchTerm(term);
  return n ? n.split(' ').slice(0, MAX_SEARCH_TOKENS) : [];
}

const contains = (field: string, value: string) => ({ [field]: { contains: value, mode: 'insensitive' } });

/**
 * Prisma `where` fragment for a person record (Employee, Applicant, User…):
 *   (every word in some name field) OR (whole term in some identifier field).
 * Returns null for an empty term (no search).
 */
export function personSearchWhere(
  raw: unknown,
  opts: { nameFields: readonly string[]; identifierFields?: readonly string[] },
): Record<string, any> | null {
  const term = normalizeSearchTerm(raw);
  if (!term) return null;
  const tokens = searchTokens(term);
  const nameMatch = { AND: tokens.map((tok) => ({ OR: opts.nameFields.map((f) => contains(f, tok)) })) };
  const identifierMatches = (opts.identifierFields ?? []).map((f) => contains(f, term));
  return { OR: [nameMatch, ...identifierMatches] };
}

/** Whole-term `contains` over plain text fields (document name, number, …). Null for an empty term. */
export function textSearchWhere(raw: unknown, fields: readonly string[]): Record<string, any> | null {
  const term = normalizeSearchTerm(raw);
  if (!term) return null;
  return { OR: fields.map((f) => contains(f, term)) };
}

/** Field sets used by the person searches (one definition per model). */
export const EMPLOYEE_NAME_FIELDS = ['firstName', 'lastName'] as const;
/** BD-29: employee number and e-mail, plus the fields searched before Phase 2 (licence number). */
export const EMPLOYEE_IDENTIFIER_FIELDS = ['employeeNumber', 'email', 'licenseNumber'] as const;
export const APPLICANT_NAME_FIELDS = ['firstName', 'middleName', 'lastName'] as const;
export const APPLICANT_IDENTIFIER_FIELDS = ['email', 'leadNumber', 'candidateNumber'] as const;
export const USER_NAME_FIELDS = ['firstName', 'lastName'] as const;
