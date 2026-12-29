// REV-07 (doc 112 §2): Nest 11 / Express 5 request handling through the REAL
// application bootstrap and the REAL HTTP adapter on loopback.
//
// A second instance of the compiled server is started on the same fixture
// database (like 90-jwt-secrets) through test/security/lib/rev07-probe.cjs:
// the probe wraps the SaasDiagnosticsController route handlers and
// TenantContextMiddleware.use to log which handler ran and how often the
// middleware ran for a request, then loads the unchanged dist/src/main.js
// (NODE_ENV=production, MULTI_TENANT_ENABLED and TENANT_SAFE_REPORTS_ENABLED
// absent: diagnostics disabled, report engine off). The 'query parser'
// setting is NOT set by the test: whatever main.ts configures is what runs.
//
// Requests are identified by their x-request-id header; the middleware puts
// it into the request context, the handler log reads it back from there.
// Expectations are written by hand below (no parser runs in the test to
// produce them).
import { after, before } from 'node:test';
import http from 'node:http';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { secTest, violation, need, assert } from '../lib/harness.mjs';
import { startServer } from '../lib/server.mjs';
import { DIST_DIR, SECURITY_DIR, WORK_DIR, backendRequire } from '../lib/paths.mjs';
import { tokenFor, trace } from '../lib/http.mjs';

const PORT = Number(process.env.SECFIX_PORT_REV07 || 39150);
const PROBE = join(SECURITY_DIR, 'lib', 'rev07-probe.cjs');
const LOG = join(WORK_DIR, 'rev07-probe.jsonl');
// The controller declares @Controller('api/v1/saas/diagnostics') and main.ts
// adds the global prefix 'api/v1' (no exclusion), so the mounted base is:
const DIAG = '/api/v1/api/v1/saas/diagnostics';
const DOCUMENTED = '/api/v1/saas/diagnostics';
const ERROR_KEYS = new Set(['statusCode', 'error', 'code', 'message', 'timestamp', 'path']);
let srv; let startError; let TOKEN; let seq = 0;

before(async () => {
  rmSync(LOG, { force: true });
  try {
    srv = await startServer({ port: PORT, logName: 'server-rev07.log', mainPath: PROBE, extra: { REV07_MAIN: join(DIST_DIR, 'src', 'main.js'), REV07_PROBE_LOG: LOG } });
  } catch (e) { startError = e; }
  TOKEN = await tokenFor('U_PLATFORM');
});
after(async () => { if (srv) await srv.stop(); });

let src = 1;
const nextSource = () => { src = (src % 200) + 1; return `127.0.0.${src + 20}`; };
/** One raw HTTP request to the probed server; the path is sent byte for byte. */
function send(method, path, { auth = true, id = `rev07-${process.pid}-${++seq}` } = {}) {
  return new Promise((resolve, reject) => {
    const headers = { 'x-request-id': id };
    if (auth) headers.authorization = `Bearer ${TOKEN}`;
    const req = http.request({ host: '127.0.0.1', port: PORT, method, path, headers, localAddress: nextSource() }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let body = null; try { body = JSON.parse(text); } catch { /* not JSON */ }
        trace.push({ method, path: `${path} (rev07 server)`, status: res.statusCode, text: `${method} ${path} (rev07 server) → ${res.statusCode}` });
        resolve({ id, method, path, status: res.statusCode, headers: res.headers, text, body });
      });
    });
    req.on('error', reject);
    req.setTimeout(60_000, () => req.destroy(new Error(`timeout ${method} ${path}`)));
    req.end();
  });
}
function probeLog() {
  if (!existsSync(LOG)) return [];
  return readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
}
function eventsOf(id, log = probeLog()) {
  const mine = log.filter((e) => e.requestId === id);
  return {
    handlers: mine.filter((e) => e.kind === 'handler').map((e) => e.handler),
    middleware: mine.filter((e) => e.kind === 'middleware'),
    next: mine.filter((e) => e.kind === 'middleware-next'),
  };
}
const ready = () => need(!!srv, `the probed server did not start: ${startError?.message ?? 'unknown'}`);
/** A blocked answer: 404, error envelope only, nothing about flags, tenants, users or the environment. */
function noLeak(r) {
  const b = r.body;
  if (!b || typeof b !== 'object' || Array.isArray(b)) return false;
  if (!Object.keys(b).every((k) => ERROR_KEYS.has(k))) return false;
  return !/"flags"|"tenant"|"user"|multiTenant|MULTI_TENANT|platformAdmin|"permissions"|agencyIds|DATABASE_URL|JWT_|"stack"|Bearer|eyJ/.test(JSON.stringify({ ...b, path: undefined }));
}

secTest('REV07-01-NAMED-ROUTES-BEFORE-WILDCARD', { area: 'tenancy', sec: ['REV-07', 'BD-14'], title: 'with diagnostics disabled, GET context / flags / tenant-resolution reach their NAMED handler (not the @All wildcard), which answers 404 without leaking anything; nested unknown paths, the base with a trailing slash and unexpected methods reach only the wildcard, which also answers 404; anonymous callers are stopped (401) before any handler' }, async (ctx) => {
  ready();
  const log0 = probeLog();
  const ready0 = log0.find((e) => e.kind === 'probe-ready');
  need(ready0 && ['context', 'flags_', 'resolution', 'catchProduction'].every((h) => ready0.wrapped.includes(h)), `probe did not wrap the four handlers: ${JSON.stringify(ready0?.wrapped)}`);
  const cases = [
    ['GET', `${DIAG}/context`, 'context'],
    ['GET', `${DIAG}/flags`, 'flags_'],
    ['GET', `${DIAG}/tenant-resolution`, 'resolution'],
    ['GET', `${DIAG}/`, 'catchProduction'],
    ['GET', `${DIAG}/unknown`, 'catchProduction'],
    ['GET', `${DIAG}/context/extra`, 'catchProduction'],
    ['GET', `${DIAG}/a/b/c`, 'catchProduction'],
    ['POST', `${DIAG}/context`, 'catchProduction'],
    ['PUT', `${DIAG}/flags`, 'catchProduction'],
    ['PATCH', `${DIAG}/tenant-resolution`, 'catchProduction'],
    ['DELETE', `${DIAG}/context`, 'catchProduction'],
    ['POST', `${DIAG}/`, 'catchProduction'],
  ];
  const got = [];
  for (const [m, p] of cases) got.push([await send(m, p), m, p]);
  const anon = await send('GET', `${DIAG}/context`, { auth: false });
  const anonPost = await send('POST', `${DIAG}/nested/x`, { auth: false });
  const base = await send('GET', DIAG);
  const documented = await send('GET', `${DOCUMENTED}/context`);
  const log = probeLog();
  const wrong = [];
  for (const [[r, m, p], [, , exp]] of got.map((g, i) => [g, cases[i]])) {
    const ev = eventsOf(r.id, log);
    if (r.status !== 404 || ev.handlers.length !== 1 || ev.handlers[0] !== exp) wrong.push(`${m} ${p}: HTTP ${r.status}, handlers ${JSON.stringify(ev.handlers)}, expected ${exp}`);
  }
  violation('NAMED_BEFORE_WILDCARD', wrong.length === 0, wrong.join('; '), { wrong });
  const leaks = got.filter(([r]) => !noLeak(r)).map(([r, m, p]) => `${m} ${p}: ${r.text.slice(0, 160)}`);
  violation('BLOCKED_404_NO_LEAK', leaks.length === 0, leaks.join('; '));
  const anonEv = [eventsOf(anon.id, log), eventsOf(anonPost.id, log)];
  violation('ANONYMOUS_STOPPED_BEFORE_HANDLER', anon.status === 401 && anonPost.status === 401 && anonEv.every((e) => e.handlers.length === 0) && noLeak(anon) && noLeak(anonPost),
    `anonymous: HTTP ${anon.status}/${anonPost.status}, handlers ${JSON.stringify(anonEv.map((e) => e.handlers))}`);
  // The base without a trailing slash is not matched by '{*path}' (it needs a
  // segment boundary): the router answers 404 itself.
  const baseEv = eventsOf(base.id, log);
  violation('BASE_NOT_SERVED', base.status === 404 && baseEv.handlers.length === 0 && noLeak(base), `base: HTTP ${base.status}, handlers ${JSON.stringify(baseEv.handlers)}`);
  // Observation for doc 112 §2.3 (no behaviour is asserted beyond 404): the
  // path named in the controller comment and in diagnostics-probe.ts is not
  // mounted, because the controller repeats the global prefix.
  const docEv = eventsOf(documented.id, log);
  violation('DOCUMENTED_PATH_NOT_A_HANDLER', documented.status === 404 && docEv.handlers.length === 0, `documented path: HTTP ${documented.status}, handlers ${JSON.stringify(docEv.handlers)}`);
  ctx.note(`diagnostics mounted at ${DIAG}; ${DOCUMENTED}/context → ${documented.status} without a handler; base → ${base.status}`);
});

secTest('REV07-02-TENANT-MIDDLEWARE-ONCE', { area: 'tenancy', sec: ['REV-07', 'BD-14'], title: 'the tenant context middleware runs exactly once per prefixed request (the prefix root, nested, unknown, query and diagnostics paths, every method), opens a fresh request context carrying the request id, and does not run for routes outside the prefix; under 40 concurrent requests every handler sees its own request context' }, async (ctx) => {
  ready();
  const covered = [
    ['GET', '/api/v1'], ['GET', '/api/v1/'], ['GET', '/api/v1/auth/me'], ['GET', '/api/v1/employees?page=1&limit=1'],
    ['GET', '/api/v1/not/a/route'], ['POST', '/api/v1/not/a/route'], ['DELETE', '/api/v1/auth/me'],
    ['GET', `${DIAG}/context`], ['GET', `${DIAG}/x/y`], ['GET', `${DOCUMENTED}/context`],
  ];
  const outside = [['GET', '/api/docs-json'], ['GET', '/uploads/rev07-missing.png'], ['GET', '/not-prefixed']];
  const rc = []; const ro = [];
  for (const [m, p] of covered) rc.push(await send(m, p));
  for (const [m, p] of outside) ro.push(await send(m, p));
  const log = probeLog();
  const bad = [];
  for (const r of rc) {
    const ev = eventsOf(r.id, log);
    const ok = ev.middleware.length === 1 && ev.next.length === 1 && ev.next[0].context === r.id && ev.middleware[0].contextBefore === null;
    if (!ok) bad.push(`${r.method} ${r.path}: middleware ${ev.middleware.length}, next ${ev.next.length}, context ${ev.next[0]?.context ?? null}, before ${ev.middleware[0]?.contextBefore ?? null}`);
  }
  violation('MIDDLEWARE_ONCE_PER_REQUEST', bad.length === 0, bad.join('; '), { bad });
  const outsideRuns = ro.filter((r) => eventsOf(r.id, log).middleware.length !== 0).map((r) => r.path);
  violation('MIDDLEWARE_SCOPE_PREFIX_ONLY', outsideRuns.length === 0, `middleware ran outside the prefix: ${outsideRuns.join(', ')}`);
  // Concurrency: the handler log reads the request id from the request
  // context AFTER guards, interceptors and awaits; each must find its own.
  const ids = Array.from({ length: 40 }, (_, i) => `rev07-conc-${process.pid}-${i}`);
  const res = await Promise.all(ids.map((id, i) => send('GET', `${DIAG}/${['context', 'flags', 'tenant-resolution', 'nested/x'][i % 4]}`, { id })));
  const log2 = probeLog();
  const mix = [];
  for (const r of res) {
    const ev = eventsOf(r.id, log2);
    if (r.status !== 404 || ev.handlers.length !== 1 || ev.middleware.length !== 1 || ev.next[0]?.context !== r.id) mix.push(`${r.id}: HTTP ${r.status}, handlers ${ev.handlers.length}, middleware ${ev.middleware.length}`);
  }
  const handlerIds = log2.filter((e) => e.kind === 'handler' && String(e.requestId).startsWith(`rev07-conc-${process.pid}-`)).map((e) => e.requestId);
  violation('CONTEXTS_SEPARATE', mix.length === 0 && handlerIds.length === 40 && new Set(handlerIds).size === 40, `${mix.slice(0, 5).join('; ')}; handler ids ${handlerIds.length}/${new Set(handlerIds).size}`);
  ctx.note(`${rc.length} covered requests, ${ro.length} outside the prefix, 40 concurrent`);
});

// Hand-written expectations of the Express 4 'extended' query contract the
// application keeps (doc 111): repeated keys and bracketed keys become arrays,
// bracketed paths become nested objects, '+' is a space.
const QUERY_CASES = [
  ['simple', 'a=1&b=two', { a: '1', b: 'two' }],
  ['repeated key', 'a=1&a=2&a=3', { a: ['1', '2', '3'] }],
  ['bracket array', 'ids[]=x&ids[]=y', { ids: ['x', 'y'] }],
  ['indexed array', 'p[0]=a&p[1]=b', { p: ['a', 'b'] }],
  ['nested object', 'filter[status]=ACTIVE&filter[range][from]=2026-01-01', { filter: { status: 'ACTIVE', range: { from: '2026-01-01' } } }],
  ['empty values', 'e=&f', { e: '', f: '' }],
  ['encoding', 'h=a+b&i=a%20b&j=%2B&k=%26&l=%3D', { h: 'a b', i: 'a b', j: '+', k: '&', l: '=' }],
  ['arabic', 'n=%D8%B9%D8%B1%D8%A8%D9%8A&m[%D8%A7%D8%B3%D9%85]=%D9%82%D9%8A%D9%85%D8%A9', { n: 'عربي', m: { 'اسم': 'قيمة' } }],
  ['no query', '', {}],
];

secTest('REV07-03-EXTENDED-QUERY-PARSER', { area: 'tenancy', sec: ['REV-07', 'BD-14'], title: 'req.query of the running application keeps the extended contract: simple, repeated keys, bracket and indexed arrays, nested objects, empty values, percent and plus encoding, Arabic keys and values; a __proto__ key does not reach the parsed object' }, async (ctx) => {
  ready();
  const sent = [];
  for (const [name, qs, exp] of QUERY_CASES) sent.push([name, await send('GET', `/api/v1/rev07/query${qs ? '?' + qs : ''}`), exp]);
  const proto = await send('GET', '/api/v1/rev07/query?__proto__[polluted]=1&safe=1');
  const log = probeLog();
  const wrong = [];
  for (const [name, r, exp] of sent) {
    const ev = eventsOf(r.id, log);
    const q = ev.middleware[0]?.query;
    try { assert.deepStrictEqual(q, exp); } catch { wrong.push(`${name}: got ${JSON.stringify(q)} expected ${JSON.stringify(exp)}`); }
  }
  violation('EXTENDED_QUERY_CONTRACT', wrong.length === 0, wrong.join('; '), { wrong });
  const pq = eventsOf(proto.id, log).middleware[0]?.query;
  violation('NO_PROTO_KEY', pq && pq.safe === '1' && !Object.prototype.hasOwnProperty.call(pq, '__proto__') && !('polluted' in pq) && proto.status === 404,
    `__proto__ case: ${JSON.stringify(pq)} HTTP ${proto.status}`);
  ctx.note(`${QUERY_CASES.length} query cases + __proto__`);
});

secTest('REV07-04-SWAGGER-YAML-ROUNDTRIP', { area: 'tenancy', sec: ['REV-07', 'REV-02'], title: 'the public API description is served as JSON and YAML by the running application; the YAML (dumped by js-yaml 4.3.2 under @nestjs/swagger 11.4.8, which declares 5.5.0) parses back to exactly the JSON document, without anchors' }, async () => {
  ready();
  const j = await send('GET', '/api/docs-json', { auth: false });
  const y = await send('GET', '/api/docs-yaml', { auth: false });
  need(j.status === 200 && y.status === 200, `docs: JSON ${j.status}, YAML ${y.status}`);
  const yaml = backendRequire('js-yaml');
  const parsed = yaml.load(y.text);
  violation('YAML_EQUALS_JSON', JSON.stringify(parsed) === JSON.stringify(j.body), 'the YAML description differs from the JSON description');
  violation('YAML_NO_ANCHORS', !/(^|\s)&ref_\d+|\*ref_\d+/.test(y.text), 'anchors/aliases in the YAML description');
});
