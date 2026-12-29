'use strict';
// REV-07 (doc 112): test-only instrumentation for the REAL application
// bootstrap. It is started INSTEAD of dist/src/main.js by
// tests/82-rev07-http-routing.test.mjs (startServer({ mainPath })) and then
// loads the real compiled main.js unchanged: NestFactory, the Express 5
// adapter, the global prefix, the 'query parser' setting, CORS, guards,
// filters and every module run exactly as in production.
//
// What it adds, and nothing else:
//   * every method of SaasDiagnosticsController (named GET handlers and the
//     @All('{*path}') fallback) is wrapped so that, BEFORE the original runs,
//     one JSON line { kind: 'handler', handler, url, method, query, als } is
//     appended to REV07_PROBE_LOG. Nest route metadata (path, method, params)
//     is copied onto the wrapper, so routing is unchanged; the original still
//     runs (and still answers 404 while diagnostics are disabled).
//   * TenantContextMiddleware.prototype.use is wrapped the same way
//     ({ kind: 'middleware', ... } before, { kind: 'middleware-next', als }
//     inside the next() the middleware calls), to count middleware runs per
//     request and read the request context it opened.
// The request is identified by the x-request-id header the test sends.
// No setting, flag, route, guard or response is changed. The file never
// runs in production: the application does not reference it.
const fs = require('node:fs');
const path = require('node:path');

const main = process.env.REV07_MAIN;
const logFile = process.env.REV07_PROBE_LOG;
if (!main || !logFile) throw new Error('rev07-probe: REV07_MAIN and REV07_PROBE_LOG are required');
const src = path.dirname(main);

require(require.resolve('reflect-metadata', { paths: [src] }));
const als = require(path.join(src, 'saas', 'context', 'als.js'));
const write = (o) => fs.appendFileSync(logFile, JSON.stringify(o) + '\n');
const rid = (req) => (req && req.headers ? req.headers['x-request-id'] ?? null : null);
const ctxId = () => { try { return als.currentRequestContext()?.requestId ?? null; } catch { return null; } };

function copyMetadata(from, to) {
  for (const k of Reflect.getMetadataKeys(from)) Reflect.defineMetadata(k, Reflect.getMetadata(k, from), to);
  Object.defineProperty(to, 'name', { value: from.name });
}

// ── diagnostics controller ────────────────────────────────────────────────
const ctrlMod = require(path.join(src, 'saas', 'tenancy', 'diagnostics.controller.js'));
const Ctrl = ctrlMod.SaasDiagnosticsController;
if (!Ctrl) throw new Error('rev07-probe: SaasDiagnosticsController not exported');
const wrapped = [];
for (const name of Object.getOwnPropertyNames(Ctrl.prototype)) {
  if (name === 'constructor' || name === 'assertSafeStaging') continue;
  const orig = Ctrl.prototype[name];
  if (typeof orig !== 'function') continue;
  // Only route handlers carry Nest's path metadata.
  if (!Reflect.getMetadataKeys(orig).includes('path')) continue;
  const w = function (...args) {
    // The handlers take (req) or nothing; the request is found through the
    // request context's id, which equals x-request-id (the middleware sets it).
    write({ kind: 'handler', handler: name, requestId: ctxId() });
    return orig.apply(this, args);
  };
  copyMetadata(orig, w);
  Ctrl.prototype[name] = w;
  wrapped.push(name);
}

// ── tenant context middleware ────────────────────────────────────────────
const mwMod = require(path.join(src, 'saas', 'context', 'tenant-context.middleware.js'));
const Mw = mwMod.TenantContextMiddleware;
if (!Mw) throw new Error('rev07-probe: TenantContextMiddleware not exported');
const origUse = Mw.prototype.use;
Mw.prototype.use = function (req, res, next) {
  write({ kind: 'middleware', requestId: rid(req), url: req.originalUrl, method: req.method, query: req.query, contextBefore: ctxId() });
  return origUse.call(this, req, res, (...a) => {
    write({ kind: 'middleware-next', requestId: rid(req), context: ctxId() });
    return next(...a);
  });
};

// req.query (Express 5 getter, computed by the application's own 'query
// parser' setting) is read in the middleware above, which runs for every
// prefixed route; no route of the application is added for the probe.

write({ kind: 'probe-ready', wrapped, pid: process.pid });
require(main);
