#!/usr/bin/env node
/**
 * Phase 6 (F-1 / P6-LOCALIZED-ERRORS) — behavioural check of the API error
 * localization, on the REAL modules:
 *
 *   src/app/services/apiErrorEnvelope.ts   envelope parsing, sanitization
 *   src/i18n/apiError.ts                   localizer (registered on import)
 *   src/app/services/api.ts                apiFetch, with a stubbed fetch
 *
 * They are bundled with esbuild (already present as Vite's dependency; no
 * package change). `src/i18n/index` is replaced by an i18next instance
 * loaded with the shipped errors.json of the six locales (en, ar, de, sk,
 * ru, tr) — the same catalogs the app loads.
 *
 *   node scripts/api-error-localization-check.mjs
 *
 * Exit 0 only when every check passes.
 */
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const LANGS = ['en', 'ar', 'de', 'sk', 'ru', 'tr'];
const catalog = (l) => JSON.parse(readFileSync(join(ROOT, 'src', 'i18n', 'locales', l, 'errors.json'), 'utf8'));
const CATALOGS = Object.fromEntries(LANGS.map((l) => [l, catalog(l)]));
const keyOf = (code) => { const [g, k] = code.split('.', 2); return [g.toLowerCase(), k]; };
const raw = (l, code) => { const [g, k] = keyOf(code); return CATALOGS[l]?.[g]?.[k]; };

// The representative errors the authorization names (auth, documents,
// workflow transitions, applicant conversion, payroll locks,
// notifications, financial transactions).
const REPRESENTATIVE = [
  ['AUTH.INVALID_CREDENTIALS', 401, undefined],
  ['AUTH.PLATFORM_AUTHORITY_REVOKED', 403, undefined],
  ['DOCUMENT.RENEWAL_FILE_REQUIRED', 400, undefined],
  ['WORKFLOW.REQUIRED_DOCUMENTS_MISSING', 409, undefined],
  ['APPLICANT.CONVERT_MISSING_NATIONALITY', 400, undefined],
  ['ATTENDANCE.PERIOD_LOCKED', 409, { month: 3, year: 2027 }],
  ['NOTIFICATIONS.DIGEST_SEND_ALL_RUNNING', 409, undefined],
  ...(raw('en', 'FINANCE.PERIOD_LOCKED') ? [['FINANCE.PERIOD_LOCKED', 400, { month: 3, year: 2027 }]] : []),
  ...(raw('en', 'FINANCE.BULK_AMOUNT_INVALID') ? [['FINANCE.BULK_AMOUNT_INVALID', 400, undefined]] : []),
];

const tmp = mkdtempSync(join(tmpdir(), 'f1-check-'));
const results = [];
const check = (name, ok, detail) => { results.push({ name, ok: !!ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`); };

try {
  // Test i18n instance replacing src/i18n/index.ts.
  writeFileSync(join(tmp, 'i18n-test.ts'), `
    import i18n from 'i18next';
    const resources = ${JSON.stringify(Object.fromEntries(LANGS.map((l) => [l, { errors: CATALOGS[l] }])))};
    i18n.init({ resources, lng: 'en', fallbackLng: 'en', ns: ['errors'], defaultNS: 'errors', interpolation: { escapeValue: false }, returnNull: false, initImmediate: false });
    export default i18n;
  `);
  writeFileSync(join(tmp, 'entry.ts'), `
    export * as envelope from ${JSON.stringify(join(ROOT, 'src/app/services/apiErrorEnvelope.ts'))};
    export * as localize from ${JSON.stringify(join(ROOT, 'src/i18n/apiError.ts'))};
    export * as api from ${JSON.stringify(join(ROOT, 'src/app/services/api.ts'))};
    export { default as i18n } from ${JSON.stringify(join(tmp, 'i18n-test.ts'))};
  `);
  const out = join(tmp, 'bundle.mjs');
  await build({
    entryPoints: [join(tmp, 'entry.ts')], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'error',
    nodePaths: [join(ROOT, 'node_modules')],
    define: { 'import.meta.env': JSON.stringify({ VITE_API_URL: 'http://api.invalid/api/v1' }) },
    plugins: [{
      name: 'i18n-index',
      setup(b) {
        b.onResolve({ filter: /^\.\/index$/ }, (a) => a.importer.endsWith(join('src', 'i18n', 'apiError.ts')) ? { path: join(tmp, 'i18n-test.ts') } : undefined);
      },
    }],
  });

  // Minimal browser globals for api.ts (no window: its listeners are guarded).
  const store = new Map();
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k), clear: () => store.clear(), key: () => null, get length() { return store.size; } };
  globalThis.sessionStorage = globalThis.localStorage;
  Object.defineProperty(globalThis, 'navigator', { value: { language: 'en', onLine: true }, configurable: true, writable: true });

  const m = await import(pathToFileURL(out).href);
  const { envelope, localize, api, i18n } = m;
  const setLang = async (l) => { await i18n.changeLanguage(l); store.set('tempworks.lang', l); };

  // ── 1. Representative codes in the six languages ────────────────────────
  for (const l of LANGS) {
    await setLang(l);
    for (const [code, status, params] of REPRESENTATIVE) {
      const body = JSON.stringify({ statusCode: status, error: 'x', code, message: 'Canonical English text', ...(params ? { params } : {}), path: '/x' });
      const e = envelope.parseErrorResponse(status, 'x', body, '/x?y=1');
      let expected = raw(l, code) ?? raw('en', code);
      for (const [k, v] of Object.entries(params ?? {})) expected = expected.replaceAll(`{{${k}}}`, String(v));
      check(`[${l}] ${code} → localized catalog text`, e.message === expected && e.code === code && e.statusCode === status && e.path === '/x', { got: e.message, expected });
      if (l !== 'en') check(`[${l}] ${code} is not the English text`, e.message !== (raw('en', code) ?? '').replace(/\{\{(\w+)\}\}/g, (_, k) => String(params?.[k])), { got: e.message });
      check(`[${l}] ${code}: apiError() of the thrown error equals its message`, localize.apiError(e) === e.message);
    }
  }
  await setLang('ar');
  const arLocked = envelope.parseErrorResponse(409, 'Conflict', JSON.stringify({ code: 'ATTENDANCE.PERIOD_LOCKED', message: 'locked', params: { month: 3, year: 2027 } }), '/attendance');
  check('[ar] Arabic text is right-to-left script (contains Arabic letters)', /[؀-ۿ]/.test(arLocked.message));
  check('[ar] params are interpolated into the Arabic message', arLocked.message.includes('3') && arLocked.message.includes('2027'));

  // ── 2. Fallbacks ─────────────────────────────────────────────────────────
  await setLang('de');
  const unknown = envelope.parseErrorResponse(403, 'Forbidden', JSON.stringify({ code: 'SOMETHING.NEVER_DEFINED', message: 'Internal detail: tenant 42 lacks row' }), '/x');
  check('unknown code → localized generic of the status (de), server text not shown', unknown.message === raw('de', 'GENERIC.FORBIDDEN') && !unknown.message.includes('Internal'), unknown.message);
  // missing translation in the active language → English catalog text
  const arCat = i18n.getResourceBundle('ar', 'errors');
  const saved = arCat.document.RENEWAL_FILE_REQUIRED;
  delete arCat.document.RENEWAL_FILE_REQUIRED;
  await setLang('ar');
  const missing = envelope.parseErrorResponse(400, 'Bad Request', JSON.stringify({ code: 'DOCUMENT.RENEWAL_FILE_REQUIRED', message: 'x' }), '/x');
  check('missing translation (ar) → English catalog text', missing.message === raw('en', 'DOCUMENT.RENEWAL_FILE_REQUIRED'), missing.message);
  arCat.document.RENEWAL_FILE_REQUIRED = saved;
  // missing in every language → generic of the status
  await setLang('sk');
  const nowhere = envelope.parseErrorResponse(409, 'Conflict', JSON.stringify({ code: 'DOCUMENT.NO_SUCH_KEY_ANYWHERE', message: 'x' }), '/x');
  check('code without any translation → localized generic of the status (sk)', nowhere.message === raw('sk', 'GENERIC.CONFLICT'), nowhere.message);
  // legacy plain-text handler (status-derived code): its controlled text is kept
  const legacy = envelope.parseErrorResponse(400, 'Bad Request', JSON.stringify({ code: 'GENERIC.BAD_REQUEST', message: 'Employee already has an active contract' }), '/x');
  check('legacy plain-text 4xx (GENERIC.BAD_REQUEST) keeps the controlled server text', legacy.message === 'Employee already has an active contract');
  const legacyStack = envelope.parseErrorResponse(400, 'Bad Request', JSON.stringify({ code: 'GENERIC.BAD_REQUEST', message: 'TypeError: x is undefined\n    at Foo (/app/dist/a.js:1:2)' }), '/x');
  check('legacy text that looks internal (stack) → localized generic', legacyStack.message === raw('sk', 'GENERIC.BAD_REQUEST') && legacyStack.serverMessage === undefined, legacyStack.message);
  // framework default texts (a permission guard's "Forbidden resource", …) are not developer-written → localized generic
  for (const lang of ['ar', 'de']) {
    await setLang(lang);
    for (const [status, text, code] of [[403, 'Forbidden resource', 'GENERIC.FORBIDDEN'], [404, 'Cannot GET /api/v1/nope', 'GENERIC.NOT_FOUND'], [401, 'Unauthorized', 'GENERIC.UNAUTHORIZED'], [429, 'ThrottlerException: Too Many Requests', 'GENERIC.RATE_LIMITED']]) {
      const fw = envelope.parseErrorResponse(status, 'x', JSON.stringify({ code, message: text }), '/x');
      check(`[${lang}] framework default text "${text}" (${status}) → localized ${code}`, fw.message === raw(lang, code) && fw.message !== text, fw.message);
    }
  }
  await setLang('sk');
  const fiveHundred = envelope.parseErrorResponse(500, 'Internal Server Error', JSON.stringify({ code: 'GENERIC.UNEXPECTED', message: 'Internal server error' }), '/x');
  check('5xx → localized "unexpected"', fiveHundred.message === raw('sk', 'GENERIC.UNEXPECTED'));

  // ── 3. Malformed / non-JSON payloads ─────────────────────────────────────
  await setLang('ru');
  const html = envelope.parseErrorResponse(502, 'Bad Gateway', '<html><body>nginx upstream 10.0.0.5:3000 timed out</body></html>', '/x');
  check('non-JSON 502 body → GENERIC.UNEXPECTED, localized (ru), body not shown', html.code === 'GENERIC.UNEXPECTED' && html.message === raw('ru', 'GENERIC.UNEXPECTED') && !html.message.includes('nginx'), html);
  const notObj = envelope.parseErrorResponse(404, 'Not Found', '["a","b"]', '/x');
  check('JSON array body → status code generic (ru NOT_FOUND)', notObj.code === 'GENERIC.NOT_FOUND' && notObj.message === raw('ru', 'GENERIC.NOT_FOUND'));
  const badCode = envelope.parseErrorResponse(409, 'Conflict', JSON.stringify({ code: 12, message: { nested: true }, params: 'x', fields: 'y' }), '/x');
  check('wrong-typed code/message/params/fields → generic, no params, no fields', badCode.code === 'GENERIC.CONFLICT' && badCode.params === undefined && badCode.fields === undefined && badCode.message === raw('ru', 'GENERIC.CONFLICT'));
  const injected = envelope.parseErrorResponse(400, 'Bad Request', JSON.stringify({ code: 'AUTH.ACCOUNT_STATUS', message: 'x', params: { status: 'SELECT * FROM users WHERE 1', nested: { a: 1 }, ok: 'LOCKED', 'bad key': 1, loc: 'uploads/tenant-a/secret.pdf' } }), '/x');
  check('unsafe params (SQL text, nested object, bad key, storage locator) are dropped; safe ones kept', JSON.stringify(injected.params) === JSON.stringify({ ok: 'LOCKED' }), injected.params);
  const empty = envelope.parseErrorResponse(401, 'Unauthorized', '', '/x');
  check('empty body → GENERIC.UNAUTHORIZED localized', empty.code === 'GENERIC.UNAUTHORIZED' && empty.message === raw('ru', 'GENERIC.UNAUTHORIZED'));
  const withFields = envelope.parseErrorResponse(400, 'Bad Request', JSON.stringify({ code: 'VALIDATION.FAILED', message: 'Validation failed', fields: [{ field: 'email', code: 'VALIDATION.IS_EMAIL', message: 'email must be an email' }, { field: 'x y z!!', code: 'A.B', message: 'm' }, 7] }), '/x');
  check('validation fields preserved (valid entries only) and fieldErrors() localizes them', withFields.fields?.length === 1 && withFields.fields[0].field === 'email' && typeof localize.fieldErrors(withFields).email === 'string' && localize.fieldErrors(withFields).email.length > 0, withFields.fields);
  check('isValidationError() still recognizes the structured envelope', localize.isValidationError(withFields) === true);

  // ── 4. apiFetch end to end (stubbed fetch) ───────────────────────────────
  await setLang('tr');
  const reply = (status, body, type = 'application/json') => async () => new Response(body, { status, statusText: 'x', headers: { 'Content-Type': type } });
  const caught = async (fn) => { try { await fn(); return null; } catch (e) { return e; } };
  globalThis.fetch = reply(409, JSON.stringify({ statusCode: 409, error: 'Conflict', code: 'ATTENDANCE.PERIOD_LOCKED', message: 'Payroll period is locked', params: { month: 3, year: 2027 }, timestamp: 'x', path: '/api/v1/attendance' }));
  const e1 = await caught(() => api.apiFetch('/auth/login', { method: 'POST', body: '{}' }));
  let tExp = raw('tr', 'ATTENDANCE.PERIOD_LOCKED').replace('{{month}}', '3').replace('{{year}}', '2027');
  check('apiFetch: status, code, params, path kept; message localized (tr)', e1 && e1.statusCode === 409 && e1.code === 'ATTENDANCE.PERIOD_LOCKED' && e1.params?.month === 3 && e1.path === '/auth/login' && e1.message === tExp && e1.serverMessage === 'Payroll period is locked', e1);
  check('apiFetch: thrown error is recognized by isApiError()', api.isApiError(e1));
  globalThis.fetch = reply(503, '<!doctype html><title>Service Unavailable</title>', 'text/html');
  const e2 = await caught(() => api.apiFetch('/auth/login', { method: 'POST' }));
  check('apiFetch: non-JSON 503 → GENERIC.UNEXPECTED, localized (tr)', e2 && e2.statusCode === 503 && e2.code === 'GENERIC.UNEXPECTED' && e2.message === raw('tr', 'GENERIC.UNEXPECTED'), e2);
  globalThis.fetch = async () => { throw new TypeError('getaddrinfo ENOTFOUND api.internal.example 10.1.2.3'); };
  const e3 = await caught(() => api.apiFetch('/auth/login', { method: 'POST' }));
  check('apiFetch: network failure → NETWORK.UNREACHABLE localized, library text not shown', e3 && e3.statusCode === 0 && e3.code === 'NETWORK.UNREACHABLE' && e3.message === raw('tr', 'NETWORK.UNREACHABLE') && !e3.message.includes('ENOTFOUND'), e3);
  globalThis.navigator.onLine = false;
  const e4 = await caught(() => api.apiFetch('/auth/login', { method: 'POST' }));
  check('apiFetch: offline → NETWORK.OFFLINE localized', e4 && e4.code === 'NETWORK.OFFLINE' && e4.message === raw('tr', 'NETWORK.OFFLINE'));
  globalThis.navigator.onLine = true;
  globalThis.fetch = reply(200, JSON.stringify({ ok: 1 }));
  check('apiFetch: a 2xx response is unchanged', (await api.apiFetch('/auth/login', { method: 'POST' }))?.ok === 1);
  await setLang('en');
  globalThis.fetch = reply(400, JSON.stringify({ statusCode: 400, code: 'GENERIC.BAD_REQUEST', message: ['name must be a string', 'age must be a number'] }));
  const e5 = await caught(() => api.apiFetch('/auth/login', { method: 'POST' }));
  check('apiFetch: Nest array message (legacy) joined and kept', e5 && e5.message === 'name must be a string, age must be a number', e5?.message);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
const failed = results.filter((r) => !r.ok).length;
console.log(`api-error localization check: ${results.length - failed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
