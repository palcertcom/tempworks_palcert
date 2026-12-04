// Network guard, preloaded into EVERY Node process of the security suite
// (application server, node --test workers, self-tests) through
// NODE_OPTIONS=--require <this file>:
//
//   * outbound TCP/TLS (net.Socket#connect, which http, https, tls, undici/fetch
//     and pg all use) to anything that is not a loopback address or a Unix
//     socket is refused before DNS resolution;
//   * DNS (dns.lookup, dns.resolve*, dns.Resolver, dns.promises) is refused for
//     every name except "localhost" and IP literals, so no name leaves the
//     machine in a DNS query either;
//   * UDP (dgram send/connect) to non-loopback addresses is refused;
//   * every listening TCP server (net.Server#listen, which http.Server and
//     NestJS app.listen use) is forced onto 127.0.0.1 — main.ts calls
//     app.listen(port), which would otherwise bind all interfaces.
//
// Every refusal or rebind is recorded in SECFIX_EGRESS_LOG (one JSON line per
// event, tagged with SECFIX_EGRESS_ROLE) so the evidence shows which code paths
// tried to leave the machine.
//
// Limits (documented in doc 09): non-Node binaries started by a guarded
// process, native add-ons doing their own networking, and worker threads that
// do not inherit NODE_OPTIONS are not covered by this guard. The application
// starts none of these in the tested paths.
'use strict';
const net = require('node:net');
const fs = require('node:fs');
const dns = require('node:dns');
const dgram = require('node:dgram');

if (global.__secfixEgressGuard) return;
global.__secfixEgressGuard = true;

const LOG = process.env.SECFIX_EGRESS_LOG || '';
const ROLE = process.env.SECFIX_EGRESS_ROLE || 'unknown';
const LOOPBACK = /^(127\.\d+\.\d+\.\d+|::1|\[::1\]|localhost|::ffff:127\.\d+\.\d+\.\d+)$/i;

function record(kind, host, port, extra = {}) {
  if (!LOG) return;
  try {
    fs.appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), role: ROLE, pid: process.pid, kind, host, port, ...extra }) + '\n');
  } catch { /* evidence only */ }
}

function blockedError(what) {
  const err = new Error(`[secfix-egress-guard] ${what} blocked`);
  err.code = 'ECONNREFUSED';
  return err;
}

// ── TCP / TLS client connections ─────────────────────────────────────────────
function targetOf(args) {
  // net.Socket#connect(options[, cb]) | (port[, host][, cb]) | (path[, cb]);
  // internally Node also calls it with [options, cb] arrays (normalized args).
  let a = args;
  if (Array.isArray(a[0])) a = a[0];
  const first = a[0];
  if (first && typeof first === 'object') {
    if (first.path) return { unix: true };
    return { host: first.host || 'localhost', port: first.port };
  }
  if (typeof first === 'string' && isNaN(Number(first))) return { unix: true };
  return { host: typeof a[1] === 'string' ? a[1] : 'localhost', port: first };
}

const originalConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function guardedConnect(...args) {
  const t = targetOf(args);
  if (!t.unix && !LOOPBACK.test(String(t.host))) {
    record('tcp-connect', String(t.host), t.port, { blocked: true });
    const err = blockedError(`outbound connection to ${t.host}:${t.port}`);
    process.nextTick(() => this.destroy(err));
    return this;
  }
  return originalConnect.apply(this, args);
};

// ── Listening servers: loopback only ─────────────────────────────────────────
const originalListen = net.Server.prototype.listen;
net.Server.prototype.listen = function guardedListen(...args) {
  const cb = typeof args[args.length - 1] === 'function' ? args[args.length - 1] : undefined;
  const first = args[0];
  // Unix-socket paths and inherited handles are not network-reachable: pass through.
  if (typeof first === 'string' && isNaN(Number(first))) return originalListen.apply(this, args);
  if (first && typeof first === 'object' && (first.path || first._handle || first.fd !== undefined || first.handle)) {
    return originalListen.apply(this, args);
  }
  let opts;
  if (first && typeof first === 'object') {
    opts = { ...first };
  } else {
    opts = { port: first === undefined || first === null || typeof first === 'function' ? 0 : Number(first) };
    if (typeof args[1] === 'string') opts.host = args[1];
    const backlog = args.find((x, i) => i > 0 && typeof x === 'number');
    if (backlog !== undefined) opts.backlog = backlog;
  }
  if (opts.host !== '127.0.0.1') {
    record('listen-rebind', opts.host === undefined ? '(all interfaces)' : String(opts.host), opts.port, { reboundTo: '127.0.0.1' });
  }
  opts.host = '127.0.0.1';
  delete opts.ipv6Only;
  return cb ? originalListen.call(this, opts, cb) : originalListen.call(this, opts);
};

// ── DNS ──────────────────────────────────────────────────────────────────────
const IP = (h) => net.isIP(String(h)) !== 0;
const nameAllowed = (h) => String(h).toLowerCase() === 'localhost' || IP(h);

const originalLookup = dns.lookup;
dns.lookup = function guardedLookup(hostname, options, callback) {
  if (nameAllowed(hostname)) return originalLookup.apply(this, arguments);
  const cb = typeof options === 'function' ? options : callback;
  record('dns-lookup', String(hostname), null, { blocked: true });
  const err = blockedError(`DNS lookup of ${hostname}`);
  err.code = 'ENOTFOUND';
  process.nextTick(() => cb && cb(err));
  return {};
};
const RESOLVE_FNS = ['resolve', 'resolve4', 'resolve6', 'resolveAny', 'resolveCaa', 'resolveCname', 'resolveMx', 'resolveNaptr',
  'resolveNs', 'resolvePtr', 'resolveSoa', 'resolveSrv', 'resolveTxt', 'reverse', 'lookupService'];
function guardCallbackApi(obj) {
  for (const fn of RESOLVE_FNS) {
    if (typeof obj[fn] !== 'function') continue;
    obj[fn] = function guardedResolve(name, ...rest) {
      record(`dns-${fn}`, String(name), null, { blocked: true });
      const cb = rest.reverse().find((x) => typeof x === 'function');
      const err = blockedError(`DNS ${fn}(${name})`);
      err.code = 'ENOTFOUND';
      process.nextTick(() => cb && cb(err));
      return {};
    };
  }
}
function guardPromiseApi(obj) {
  for (const fn of RESOLVE_FNS) {
    if (typeof obj[fn] !== 'function') continue;
    obj[fn] = async function guardedResolveP(name) {
      record(`dns-promises-${fn}`, String(name), null, { blocked: true });
      const err = blockedError(`DNS ${fn}(${name})`);
      err.code = 'ENOTFOUND';
      throw err;
    };
  }
  const pLookup = obj.lookup;
  if (typeof pLookup === 'function') {
    obj.lookup = async function guardedLookupP(hostname, ...rest) {
      if (nameAllowed(hostname)) return pLookup.call(this, hostname, ...rest);
      record('dns-promises-lookup', String(hostname), null, { blocked: true });
      const err = blockedError(`DNS lookup of ${hostname}`);
      err.code = 'ENOTFOUND';
      throw err;
    };
  }
}
guardCallbackApi(dns);
if (dns.Resolver) guardCallbackApi(dns.Resolver.prototype);
if (dns.promises) {
  guardPromiseApi(dns.promises);
  if (dns.promises.Resolver) guardPromiseApi(dns.promises.Resolver.prototype);
}

// ── UDP ──────────────────────────────────────────────────────────────────────
const originalSend = dgram.Socket.prototype.send;
dgram.Socket.prototype.send = function guardedSend(...args) {
  // send(msg[, offset, length][, port][, address][, cb])
  const addr = args.find((x, i) => i > 0 && typeof x === 'string');
  if (addr !== undefined && !LOOPBACK.test(addr)) {
    record('udp-send', addr, null, { blocked: true });
    const cb = args.find((x) => typeof x === 'function');
    const err = blockedError(`UDP send to ${addr}`);
    process.nextTick(() => (cb ? cb(err) : this.emit('error', err)));
    return;
  }
  if (addr === undefined && !this.__secfixConnectedLoopback) {
    record('udp-send', '(default)', null, { blocked: true });
    const cb = args.find((x) => typeof x === 'function');
    const err = blockedError('UDP send to an unspecified address');
    process.nextTick(() => (cb ? cb(err) : this.emit('error', err)));
    return;
  }
  return originalSend.apply(this, args);
};
const originalUdpConnect = dgram.Socket.prototype.connect;
dgram.Socket.prototype.connect = function guardedUdpConnect(port, address, cb) {
  const a = typeof address === 'string' ? address : 'localhost';
  if (!LOOPBACK.test(a)) {
    record('udp-connect', a, port, { blocked: true });
    const done = typeof address === 'function' ? address : cb;
    const err = blockedError(`UDP connect to ${a}:${port}`);
    process.nextTick(() => (done ? done(err) : this.emit('error', err)));
    return;
  }
  this.__secfixConnectedLoopback = true;
  return originalUdpConnect.apply(this, arguments);
};
