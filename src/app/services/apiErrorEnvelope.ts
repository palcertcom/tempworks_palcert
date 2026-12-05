/**
 * Phase 6 (F-1 / P6-LOCALIZED-ERRORS) — the structured error a failed API
 * request rejects with, and the parsing of the server's error envelope.
 *
 * The backend's I18nExceptionFilter answers every error with
 *   { statusCode, error, code, message, params?, fields?, timestamp, path }
 * where `code` is stable, `params` are safe interpolation values and
 * `fields` is the per-field validation list. This module keeps those parts
 * (instead of only `message`), validates their shape (a proxy, a crash page
 * or a malformed body must never reach the screen) and attaches the
 * user-visible `message` through a localizer that the i18n layer registers
 * (registerApiErrorLocalizer). It has no i18next dependency, so the request
 * loop does not pull the translation runtime in, and it can be checked in
 * isolation (scripts/api-error-localization-check.mjs).
 *
 * Never shown to the user: the raw response text, a stack trace, a
 * database message, a network library's message or a storage locator.
 * `serverMessage` is the server's canonical English text, kept for
 * diagnostics; the localizer decides whether it may be displayed.
 */

export interface ApiFieldError {
  field: string;
  code: string;
  message: string;
  params?: Record<string, string | number | boolean>;
}

export type ApiErrorKind = 'http' | 'network' | 'session';

export interface ApiError {
  /** Localized, safe to display. */
  message: string;
  /** HTTP status; 0 for a request that never got a response. */
  statusCode: number;
  /** HTTP status label, or a client marker (NetworkError, SessionChanged). */
  error?: string;
  /** Stable error code (`GROUP.KEY`); always set for errors built here. */
  code?: string;
  /** Safe interpolation values of the code. */
  params?: Record<string, string | number | boolean>;
  /** Per-field validation errors, when the server sent them. */
  fields?: ApiFieldError[];
  /** The request path the error belongs to (without the API origin). */
  path?: string;
  /** The server's canonical English text, if any (diagnostics only). */
  serverMessage?: string;
  kind?: ApiErrorKind;
}

/** Status-derived codes the server assigns when a handler threw plain text. */
export const STATUS_DEFAULT_CODES: Record<number, string> = {
  400: 'GENERIC.BAD_REQUEST',
  401: 'GENERIC.UNAUTHORIZED',
  403: 'GENERIC.FORBIDDEN',
  404: 'GENERIC.NOT_FOUND',
  409: 'GENERIC.CONFLICT',
  422: 'GENERIC.UNPROCESSABLE',
  429: 'GENERIC.RATE_LIMITED',
};
/**
 * The framework's own default texts (NestJS guards and built-in HTTP
 * exceptions, the throttler, an unknown route). They are not
 * developer-written messages, so they are never shown in place of the
 * localized generic message of the status.
 */
const FRAMEWORK_DEFAULT_TEXTS = new Set([
  'bad request', 'unauthorized', 'forbidden', 'forbidden resource', 'not found', 'conflict',
  'unprocessable entity', 'too many requests', 'throttlerexception: too many requests',
]);
export function isFrameworkDefaultText(text: string | undefined): boolean {
  if (!text) return false;
  const t = text.trim().toLowerCase();
  return FRAMEWORK_DEFAULT_TEXTS.has(t) || /^cannot (get|post|put|patch|delete|head|options) \//.test(t);
}

/**
 * A legacy handler's plain text that may be shown as is: the status's
 * generic code, below 500, controlled (not internal, not a framework default).
 */
export function keepsLegacyServerText(e: Pick<ApiError, 'code' | 'statusCode' | 'serverMessage'>): boolean {
  return !!e.code && STATUS_DEFAULT_CODES[e.statusCode] === e.code && e.statusCode < 500
    && !!e.serverMessage && !isFrameworkDefaultText(e.serverMessage);
}

export function codeForStatus(status: number): string {
  return STATUS_DEFAULT_CODES[status] ?? (status >= 500 || status === 0 ? 'GENERIC.UNEXPECTED' : 'GENERIC.BAD_REQUEST');
}

const CODE_RE = /^[A-Z][A-Z0-9_]*(\.[A-Z0-9_]+)+$/;
const PARAM_KEY_RE = /^[A-Za-z][A-Za-z0-9_]{0,40}$/;
const MAX_PARAMS = 20;
const MAX_TEXT = 300;
const MAX_FIELDS = 100;

/** A server text that is unsafe or useless to show: multi-line, a stack, SQL, a driver error, a locator. */
export function looksInternal(text: string): boolean {
  return /[\r\n]/.test(text)
    || /\bat\s+\S+\s+\(/.test(text)
    || /\b(prisma|postgres|sqlstate|ECONNREFUSED|ETIMEDOUT|stack|exception|TypeError|ReferenceError)\b/i.test(text)
    || /\b(SELECT|INSERT|UPDATE|DELETE)\b.+\b(FROM|INTO|SET|WHERE)\b/i.test(text)
    || /\b(s3|gs|file):\/\//i.test(text)
    || /\b[a-z0-9.-]+\.s3[.-][a-z0-9.-]*amazonaws\.com\b/i.test(text)
    || /\buploads\/[\w./-]+/i.test(text);
}

function safeText(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  if (!t || t.length > MAX_TEXT || looksInternal(t)) return undefined;
  return t;
}

/** Only flat, primitive, bounded interpolation values survive. */
export function safeParams(v: unknown): Record<string, string | number | boolean> | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const out: Record<string, string | number | boolean> = {};
  let n = 0;
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (n >= MAX_PARAMS || !PARAM_KEY_RE.test(k)) continue;
    if (typeof val === 'number' && Number.isFinite(val)) out[k] = val;
    else if (typeof val === 'boolean') out[k] = val;
    else if (typeof val === 'string') { const s = safeText(val); if (s !== undefined) out[k] = s; else continue; }
    else continue;
    n += 1;
  }
  return n ? out : undefined;
}

function safeFields(v: unknown): ApiFieldError[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: ApiFieldError[] = [];
  for (const f of v.slice(0, MAX_FIELDS)) {
    if (!f || typeof f !== 'object') continue;
    const r = f as Record<string, unknown>;
    if (typeof r.field !== 'string' || !/^[\w.[\]-]{1,120}$/.test(r.field)) continue;
    const code = typeof r.code === 'string' && CODE_RE.test(r.code) ? r.code : 'VALIDATION.INVALID';
    out.push({ field: r.field, code, message: safeText(r.message) ?? '', ...(safeParams(r.params) ? { params: safeParams(r.params) } : {}) });
  }
  return out.length ? out : undefined;
}

/**
 * Build the structured error from a non-2xx response's status and body
 * text. Never throws. A non-JSON or malformed body yields the status's
 * generic code.
 */
export function parseErrorResponse(status: number, statusText: string, bodyText: string, path: string): ApiError {
  let body: unknown = null;
  try { body = bodyText && bodyText.trim() ? JSON.parse(bodyText) : null; } catch { body = null; }
  const obj = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : null;
  const code = obj && typeof obj.code === 'string' && CODE_RE.test(obj.code) ? obj.code : codeForStatus(status);
  const rawMessage = obj ? (Array.isArray(obj.message) ? obj.message.filter((m) => typeof m === 'string').join(', ') : obj.message) : undefined;
  const params = obj ? safeParams(obj.params) : undefined;
  const fields = obj ? safeFields(obj.fields) : undefined;
  return finalizeApiError({
    statusCode: status,
    error: (obj && safeText(obj.error)) || safeText(statusText) || undefined,
    code,
    ...(params ? { params } : {}),
    ...(fields ? { fields } : {}),
    path: path.split('?')[0],
    serverMessage: safeText(rawMessage),
    kind: 'http',
    message: '',
  });
}

/** A request that never got a response (offline, DNS, TLS, CORS, server down). */
export function networkError(path: string, offline: boolean): ApiError {
  return finalizeApiError({
    statusCode: 0, error: 'NetworkError', code: offline ? 'NETWORK.OFFLINE' : 'NETWORK.UNREACHABLE',
    path: path.split('?')[0], kind: 'network', message: '',
  });
}

// ── Localization hook ────────────────────────────────────────────────────

export type ApiErrorLocalizer = (e: ApiError) => string;
let localizer: ApiErrorLocalizer | null = null;

/** Called once by the i18n layer (src/i18n/apiError.ts). */
export function registerApiErrorLocalizer(fn: ApiErrorLocalizer): void { localizer = fn; }

/** English last resort, used only when no localizer is registered or it fails. */
const ENGLISH_FALLBACK: Record<string, string> = {
  'NETWORK.OFFLINE': 'You appear to be offline. Check your network connection and try again.',
  'NETWORK.UNREACHABLE': 'Cannot reach the server. Please retry in a moment or contact support if the problem persists.',
  'GENERIC.UNEXPECTED': 'Something went wrong. Please try again.',
};

/** Attach the user-visible message. */
export function finalizeApiError(e: ApiError): ApiError {
  let message = '';
  try { message = localizer ? localizer(e) : ''; } catch { message = ''; }
  if (!message) {
    message = ENGLISH_FALLBACK[e.code ?? '']
      ?? (keepsLegacyServerText(e) ? e.serverMessage! : ENGLISH_FALLBACK[codeForStatus(e.statusCode)] ?? ENGLISH_FALLBACK['GENERIC.UNEXPECTED']);
  }
  e.message = message;
  return e;
}

/** True for an error built by apiFetch (structured envelope). */
export function isApiError(err: unknown): err is ApiError {
  return !!err && typeof err === 'object' && typeof (err as ApiError).statusCode === 'number' && typeof (err as ApiError).message === 'string';
}
