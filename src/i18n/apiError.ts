import i18n from './index';
import {
  codeForStatus,
  isApiError,
  keepsLegacyServerText,
  registerApiErrorLocalizer,
  type ApiError,
} from '../app/services/apiErrorEnvelope';

/** Look a `GROUP.KEY` code up in the `errors` namespace; '' when missing. */
function lookup(code: string, params?: Record<string, unknown>): string {
  const [group, key] = code.includes('.') ? code.split('.', 2) : ['generic', code];
  if (!group || !key) return '';
  const translated = i18n.t(`${group.toLowerCase()}.${key}`, { ns: 'errors', defaultValue: '', ...(params ?? {}) });
  return typeof translated === 'string' ? translated : '';
}

/**
 * Phase 6 (F-1) — the user-visible message of a structured API error, in
 * the active language:
 *
 *   1. A handler that threw plain text gets the status's generic code
 *      (GENERIC.BAD_REQUEST, …); its text is controlled, developer-written
 *      and locator-redacted by the server, so it is kept (4xx only) — the
 *      behaviour before F-1. Codes replace these texts over time. The
 *      framework's own default texts ("Forbidden resource" from a
 *      permission guard, "Not Found", …) are not kept: rule 3 applies.
 *   2. A code with a translation (in the active language, else English via
 *      i18next's fallback) → the translation, with the safe params.
 *   3. Anything else (an unknown code, a missing translation, a 5xx, a
 *      non-JSON or malformed body) → the localized generic message of the
 *      status. Internal text is never shown.
 */
export function localizeApiError(e: ApiError): string {
  const code = e.code;
  if (keepsLegacyServerText(e)) return e.serverMessage!;
  if (code) { const t = lookup(code, e.params); if (t) return t; }
  return lookup(codeForStatus(e.statusCode)) || lookup('GENERIC.UNEXPECTED') || 'Something went wrong.';
}

// apiFetch builds its errors through this localizer (no i18next import there).
registerApiErrorLocalizer(localizeApiError);

/**
 * Resolve a backend error response into a localized message.
 *
 * The backend's `I18nExceptionFilter` emits envelopes shaped
 * `{ statusCode, code, message, params? }`. An error thrown by apiFetch
 * carries them (Phase 6, F-1) and is localized by localizeApiError in the
 * CURRENT language. Other error shapes keep the earlier lookup: `code` in
 * the `errors` namespace, then their `message`, then a generic message.
 *
 * Use it everywhere a backend error is shown to the user. Pass the raw
 * thrown error object (the result of `await api.foo()` in a catch block).
 */
export function apiError(err: unknown, fallback?: string): string {
  if (!err) return fallback ?? i18n.t('generic.UNEXPECTED', { ns: 'errors', defaultValue: 'Something went wrong.' });
  if (isApiError(err) && err.code) return localizeApiError(err);

  const e = err as Record<string, any>;
  const code: string | undefined =
    typeof e.code === 'string' ? e.code :
    typeof e.body?.code === 'string' ? e.body.code :
    typeof e.response?.code === 'string' ? e.response.code :
    typeof e.response?.data?.code === 'string' ? e.response.data.code :
    undefined;

  const params: Record<string, unknown> | undefined =
    e.params && typeof e.params === 'object' ? e.params :
    e.body?.params && typeof e.body.params === 'object' ? e.body.params :
    e.response?.data?.params && typeof e.response.data.params === 'object' ? e.response.data.params :
    undefined;

  const englishFallback: string =
    typeof e.message === 'string' ? e.message :
    Array.isArray(e.message) ? e.message.join(', ') :
    typeof e.body?.message === 'string' ? e.body.message :
    typeof e.response?.data?.message === 'string' ? e.response.data.message :
    fallback ?? '';

  if (code) {
    const translated = lookup(code, params);
    if (translated) return translated;
  }

  if (englishFallback) return englishFallback;
  return i18n.t('generic.UNEXPECTED', { ns: 'errors', defaultValue: 'Something went wrong.' });
}

/**
 * Field-level validation envelope emitted by the backend's
 * `validationExceptionFactory`. The frontend renders these inline next to
 * each form input.
 */
export interface BackendFieldError {
  field: string;
  code: string;
  message: string;
  params?: Record<string, unknown>;
}

/**
 * Resolve the backend `fields[]` envelope into a `{ fieldPath: localizedString }`
 * dictionary. Skips non-validation errors and returns an empty object when
 * the envelope is absent — callers can spread the result into form state
 * without branching.
 *
 * Field paths are dotted (`address.zipCode`, `workHistory.0.role`) so
 * components attaching errors to nested form state can pluck them with the
 * same path they use to read the value.
 *
 * Translation lookup follows the same `<group>.<KEY>` convention as
 * `apiError()`: `errors.validation.<KEY>` with `params` interpolated.
 */
export function fieldErrors(err: unknown): Record<string, string> {
  const e = err as Record<string, any> | null | undefined;
  if (!e) return {};

  const list: BackendFieldError[] | undefined =
    Array.isArray(e.fields) ? e.fields :
    Array.isArray(e.body?.fields) ? e.body.fields :
    Array.isArray(e.response?.data?.fields) ? e.response.data.fields :
    undefined;

  if (!list) return {};

  const out: Record<string, string> = {};
  for (const f of list) {
    if (!f || typeof f.field !== 'string') continue;
    const code = typeof f.code === 'string' ? f.code : 'VALIDATION.INVALID';
    const [group, key] = code.includes('.') ? code.split('.', 2) : ['validation', code];
    const lookupKey = `${group.toLowerCase()}.${key}`;
    const translated = i18n.t(lookupKey, {
      ns: 'errors',
      defaultValue: '',
      ...(f.params ?? {}),
    });
    out[f.field] = (translated as string) || f.message || i18n.t('validation.INVALID', {
      ns: 'errors',
      defaultValue: 'This value is invalid.',
    });
  }
  return out;
}

/**
 * Convenience: returns true when the error is a validation envelope
 * (top-level `code === 'VALIDATION.FAILED'` and a non-empty `fields[]`).
 * Useful for branching between toast-style and inline-style rendering.
 */
export function isValidationError(err: unknown): boolean {
  const e = err as Record<string, any> | null | undefined;
  if (!e) return false;
  const code: string | undefined =
    typeof e.code === 'string' ? e.code :
    typeof e.body?.code === 'string' ? e.body.code :
    typeof e.response?.data?.code === 'string' ? e.response.data.code :
    undefined;
  if (code !== 'VALIDATION.FAILED') return false;
  const list =
    Array.isArray(e.fields) ? e.fields :
    Array.isArray(e.body?.fields) ? e.body.fields :
    Array.isArray(e.response?.data?.fields) ? e.response.data.fields :
    [];
  return list.length > 0;
}
