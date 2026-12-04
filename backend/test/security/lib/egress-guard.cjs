// Network egress guard, preloaded into the application server started for the
// security tests:  node --require test/security/lib/egress-guard.cjs dist/src/main.js
//
// The fixture must never reach a real external service (e-mail provider,
// object storage, webhooks). EmailService, for example, POSTs to the e-mail
// provider even without an API key. Every outbound TCP/TLS connection that is
// not to a loopback address or a Unix socket is refused here, before DNS
// resolution, and recorded in SECFIX_EGRESS_LOG (one JSON line per attempt) so
// the evidence shows which code paths tried to leave the machine.
'use strict';
const net = require('node:net');
const fs = require('node:fs');

const LOG = process.env.SECFIX_EGRESS_LOG || '';
const LOOPBACK = /^(127\.\d+\.\d+\.\d+|::1|\[::1\]|localhost|::ffff:127\.\d+\.\d+\.\d+)$/i;

function record(host, port) {
  if (!LOG) return;
  try {
    fs.appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), host, port, blocked: true }) + '\n');
  } catch { /* evidence only */ }
}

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

const original = net.Socket.prototype.connect;
net.Socket.prototype.connect = function guardedConnect(...args) {
  const t = targetOf(args);
  if (!t.unix && !LOOPBACK.test(String(t.host))) {
    record(String(t.host), t.port);
    const err = new Error(`[secfix-egress-guard] outbound connection to ${t.host}:${t.port} blocked`);
    err.code = 'ECONNREFUSED';
    process.nextTick(() => this.destroy(err));
    return this;
  }
  return original.apply(this, args);
};
