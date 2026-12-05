// Minimal HTTP client for the security suite (node:http, no dependencies).
//
// The application keeps its global ThrottlerGuard (100 requests / 60 s per
// client IP). Instead of disabling it, requests are spread over loopback
// source addresses 127.0.0.2 … 127.0.0.254 (all of 127/8 is local on Linux),
// and a 429 is retried after a pause. A request is never retried for any
// other status.
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { IDS_FILE, readEnvFile } from './paths.mjs';
import { FixtureError, InfraError } from './classify.mjs';

let rr = 1;
function nextSource() { rr = (rr % 253) + 1; return `127.0.0.${rr + 1}`; }

export const ids = JSON.parse(readFileSync(IDS_FILE, 'utf8'));
const creds = readEnvFile();

export function baseUrl() {
  return process.env.SECFIX_BASE || `http://127.0.0.1:${process.env.SECFIX_PORT || 39123}`;
}

function once(method, path, { token, body, headers = {}, raw, noPrefix = false } = {}) {
  // noPrefix: a path outside the API prefix (e.g. the static /uploads route).
  const url = new URL(noPrefix ? path : `/api/v1${path}`, baseUrl());
  const h = { ...headers };
  let payload;
  if (raw !== undefined) { payload = raw; }
  else if (body !== undefined) { payload = Buffer.from(JSON.stringify(body)); h['content-type'] = 'application/json'; }
  if (payload) h['content-length'] = payload.length;
  if (token) h.authorization = `Bearer ${token}`;
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers: h, localAddress: nextSource() }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        let json; let malformed = false;
        const ct = res.headers['content-type'] || '';
        if (ct.includes('application/json')) { try { json = JSON.parse(buf.toString('utf8')); } catch { malformed = true; } }
        resolve({ status: res.statusCode, headers: res.headers, body: json, buffer: buf, malformed, text: () => buf.toString('utf8') });
      });
    });
    req.on('error', reject);
    req.setTimeout(60_000, () => req.destroy(new Error(`timeout ${method} ${path}`)));
    if (payload) req.write(payload);
    req.end();
  });
}

// Request trace: the harness attaches it to each result so a reviewer can see
// WHY a request was allowed or denied (status + application error code), and
// classifies the test as INFRA_ERROR if ANY entry shows a network error,
// HTTP 5xx, HTTP 429 after retries, or a malformed JSON body (REV-010).
// Entries: { method, path, status, code, network?, malformed?, text }.
export const trace = [];
const labelOf = new Map();
function readable(path) {
  if (!labelOf.size) for (const [k, v] of Object.entries(ids)) if (typeof v === 'string') labelOf.set(v, k);
  return path.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (m) => labelOf.get(m) || 'uuid');
}

// opts.app429Code: a 429 whose body carries exactly this application error
// code is the answer under test (an application rate limit), not throttling:
// it is not retried and not counted as an infrastructure anomaly. A 429 from
// the global throttler (no such code) is still retried and still INFRA.
// opts.app5xxCode: likewise for a 5xx — a deliberate fail-closed answer (e.g.
// SEC-35 ATTENDANCE.LOCK_STATE_UNAVAILABLE, 503) is the answer under test
// only when the body carries exactly this code; any other 5xx stays INFRA.
const codeOf = (r) => (r.body && typeof r.body === 'object' && !Array.isArray(r.body) ? (r.body.code || r.body.error || '') : '');
export async function api(method, path, opts = {}) {
  let r;
  const isApp429 = (x) => x.status === 429 && !!opts.app429Code && codeOf(x) === opts.app429Code;
  try {
    for (let attempt = 0; attempt < 6; attempt++) {
      r = await once(method, path, opts);
      if (r.status !== 429 || isApp429(r)) break;
      await new Promise((res) => setTimeout(res, 1000 * (attempt + 1)));
    }
    if (r.status === 429 && !isApp429(r)) r = await once(method, path, opts);
  } catch (e) {
    const entry = { method, path: readable(path), status: null, network: e.code || e.message, text: `${method} ${readable(path)} → NETWORK ${e.code || e.message}` };
    trace.push(entry);
    throw new InfraError(`network error on ${method} ${readable(path)}: ${e.message}`, entry);
  }
  const code = r.body && typeof r.body === 'object' && !Array.isArray(r.body) ? (r.body.code || r.body.error || '') : '';
  const app5xx = r.status >= 500 && !!opts.app5xxCode && code === opts.app5xxCode && !r.malformed;
  const entry = { method, path: readable(path), status: r.status, code: code && r.status >= 400 ? String(code) : undefined, malformed: r.malformed || undefined, app429: isApp429(r) || undefined, app5xx: app5xx || undefined };
  entry.text = `${method} ${entry.path} → ${r.status}${entry.code ? ' ' + entry.code : ''}${r.malformed ? ' MALFORMED-JSON' : ''}`;
  trace.push(entry);
  return r;
}

export function multipart(fields, file) {
  const boundary = `----secfix${Date.now().toString(16)}`;
  const parts = [];
  for (const [k, v] of Object.entries(fields)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  }
  if (file) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${file.field}"; filename="${file.name}"\r\nContent-Type: ${file.type}\r\n\r\n`));
    parts.push(Buffer.from(file.content));
    parts.push(Buffer.from('\r\n'));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { raw: Buffer.concat(parts), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

export function passwordFor(label) {
  return label === 'U_PLATFORM' ? creds.SECFIX_ADMIN_PASSWORD : creds.SECFIX_USER_PASSWORD;
}
export function emailFor(label) { return ids.EMAIL[label]; }

// Decode (not verify) a JWT payload — used only to inspect what the server issued.
export function jwtPayload(token) {
  return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
}

function tokensOf(r) {
  const b = r.body || {};
  const d = b.data && typeof b.data === 'object' ? b.data : b;
  return { accessToken: d.accessToken || d.access_token, refreshToken: d.refreshToken || d.refresh_token, user: d.user, raw: b };
}

export async function login(label, extraBody = {}) {
  const r = await api('POST', '/auth/login', { body: { email: emailFor(label), password: passwordFor(label), ...extraBody } });
  return { status: r.status, ...tokensOf(r), response: r };
}
export async function loginV2(label, company) {
  const r = await api('POST', '/auth/login-v2', { body: { company, email: emailFor(label), password: passwordFor(label) } });
  return { status: r.status, ...tokensOf(r), response: r };
}
export async function refresh(refreshToken) {
  const r = await api('POST', '/auth/refresh', { body: { refreshToken } });
  return { status: r.status, ...tokensOf(r), response: r };
}
export async function switchTenant(token, tenantId) {
  const r = await api('POST', '/auth/switch-tenant', { token, body: { tenantId } });
  return { status: r.status, ...tokensOf(r), response: r };
}

// Token cache per actor (legacy /auth/login without tenant fields: the
// default production login path while TENANT_LOGIN_REQUIRED is unset).
const cache = new Map();
export async function tokenFor(label) {
  if (cache.has(label)) return cache.get(label);
  const r = await login(label);
  if (r.status !== 200 && r.status !== 201) throw new FixtureError(`fixture login for ${label} failed with HTTP ${r.status}`);
  if (!r.accessToken) throw new FixtureError(`fixture login for ${label} returned no access token`);
  cache.set(label, r.accessToken);
  return r.accessToken;
}

// Extract a list of records from the various response envelopes used by
// the API ({data: [...]}, {data: {data: [...]}}, {items}, plain arrays).
export function listOf(r) {
  let b = r.body;
  for (let i = 0; i < 4 && b && !Array.isArray(b); i++) {
    b = b.data ?? b.items ?? b.results ?? b.rows ?? b.records ?? b.documents ?? b.employees ?? b.notifications ?? b.alerts ?? null;
  }
  return Array.isArray(b) ? b : [];
}
export function payloadOf(r) {
  const b = r.body;
  return b && typeof b === 'object' && 'data' in b && !Array.isArray(b) && b.data && typeof b.data === 'object' ? b.data : b;
}
export function containsId(value, id) {
  return JSON.stringify(value ?? null).includes(id);
}
