// Starts the REAL compiled NestJS application (dist/src/main.js, i.e. the
// production entry point after `npm run build`) against the local fixture.
//
// Production-mode properties:
//   * NODE_ENV=production
//   * the environment is BUILT from an allow-list, not inherited, so no
//     tenant-pilot or tenant-login flag can leak in from the shell:
//     TENANT_PRISMA_PILOT_ENABLED, TENANT_PRISMA_PILOT_MODULES,
//     TENANT_LOGIN_REQUIRED, MULTI_TENANT_ENABLED and
//     TENANT_SAFE_REPORTS_ENABLED are absent (pilot OFF, legacy defaults).
//   * the FINAL environment (after any test override) is re-validated by
//     assertSafeChildEnv(): the database URL must still be the expected
//     fixture database on the dedicated instance, and no PG*/proxy/cloud
//     variable may be present (REV-011).
//   * no security control is disabled: guards, ValidationPipe and the
//     global ThrottlerGuard run unchanged (the HTTP client spreads requests
//     over loopback source addresses instead of turning the throttler off).
//   * the egress guard is preloaded (NODE_OPTIONS) so nothing can leave the
//     machine and the server can only listen on 127.0.0.1; after start-up the
//     server's listening sockets are read from /proc and must all be 127.0.0.1.
//   * the server runs in its own process group and is stopped by group.
import { spawn } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';
import { BACKEND_DIR, SERVER_CWD, WORK_DIR, readEnvFile, dbUrl, ensureDirs } from './paths.mjs';
import { APPROVED_DATABASES, SafetyError, assertSafeChildEnv, assertSafeDatabaseUrl } from './safety.mjs';

export const GUARD = join(BACKEND_DIR, 'test', 'security', 'lib', 'egress-guard.cjs');
export const EGRESS_LOG = join(WORK_DIR, 'egress-attempts.jsonl');
export const CHILD_HOME = join(WORK_DIR, 'home');
export const PILOT_FLAGS = [
  'TENANT_PRISMA_PILOT_ENABLED', 'TENANT_PRISMA_PILOT_MODULES', 'TENANT_LOGIN_REQUIRED',
  'MULTI_TENANT_ENABLED', 'TENANT_SAFE_REPORTS_ENABLED',
];
const LOCAL_TEST_ORIGIN = 'http://127.0.0.1:5173';

export function serverEnv({ port, db = 'main', extra = {} } = {}) {
  const creds = readEnvFile();
  const url = dbUrl(creds, APPROVED_DATABASES[db]);
  assertSafeDatabaseUrl(url, { expect: db });
  const env = {
    PATH: process.env.PATH,
    HOME: CHILD_HOME,
    TZ: 'UTC',
    NODE_ENV: 'production',
    PORT: String(port),
    DATABASE_URL: url,
    JWT_SECRET: creds.SECFIX_JWT_SECRET,
    JWT_REFRESH_SECRET: creds.SECFIX_JWT_REFRESH_SECRET,
    JWT_REFRESH_DIGEST_SECRET: creds.SECFIX_JWT_REFRESH_DIGEST_SECRET,
    FINANCE_PREVIEW_SECRET: creds.SECFIX_FINANCE_PREVIEW_SECRET,
    UPLOAD_STORAGE_DRIVER: 'local',
    FRONTEND_URL: LOCAL_TEST_ORIGIN,
    NODE_OPTIONS: `--require ${GUARD}`,
    SECFIX_EGRESS_LOG: EGRESS_LOG,
    SECFIX_EGRESS_ROLE: 'server',
    // Phase 1.1-C (REV-031): test-scale bulk archive limits so the limit
    // tests can reach them with small synthetic files.
    DOCUMENT_BULK_MAX_FILES: '20',
    DOCUMENT_BULK_MAX_FILE_BYTES: '100000',
    DOCUMENT_BULK_MAX_TOTAL_BYTES: '200000',
    ...extra,
  };
  // `extra: { KEY: undefined }` removes a variable (used by the JWT-secret test).
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete env[k];
  for (const f of PILOT_FLAGS) {
    if (env[f] !== undefined) throw new SafetyError(`pilot/tenant flag ${f} must not be set for the production-mode suite`);
  }
  // Re-validate AFTER overrides: an override must not redirect the server.
  if (env.NODE_OPTIONS !== `--require ${GUARD}`) throw new SafetyError('NODE_OPTIONS must load the egress guard and nothing else');
  if (env.FRONTEND_URL !== LOCAL_TEST_ORIGIN) throw new SafetyError('FRONTEND_URL override is not allowed');
  if (env.UPLOAD_STORAGE_DRIVER !== 'local') throw new SafetyError('only the local upload storage driver is allowed');
  if (!/^\d+$/.test(env.PORT)) throw new SafetyError(`PORT ${env.PORT} is not numeric`);
  return assertSafeChildEnv(env, { expectDb: db });
}

// Listening TCP sockets of a process, from /proc (Linux).
export function listeningSockets(pid) {
  const inodes = new Set();
  for (const fd of readdirSync(`/proc/${pid}/fd`)) {
    try { const m = readlinkSync(`/proc/${pid}/fd/${fd}`).match(/^socket:\[(\d+)\]$/); if (m) inodes.add(m[1]); } catch { /* fd closed */ }
  }
  const out = [];
  for (const [file, v6] of [['/proc/net/tcp', false], ['/proc/net/tcp6', true]]) {
    if (!existsSync(file)) continue;
    for (const line of readFileSync(file, 'utf8').split('\n').slice(1)) {
      const f = line.trim().split(/\s+/);
      if (f.length < 10 || f[3] !== '0A' || !inodes.has(f[9])) continue; // 0A = LISTEN
      const [hex, portHex] = f[1].split(':');
      out.push({ family: v6 ? 6 : 4, address: decodeAddr(hex, v6), port: parseInt(portHex, 16) });
    }
  }
  return out;
}
function decodeAddr(hex, v6) {
  if (!v6) return [3, 2, 1, 0].map((i) => parseInt(hex.slice(i * 2, i * 2 + 2), 16)).join('.');
  const words = [];
  for (let w = 0; w < 4; w++) { const g = hex.slice(w * 8, w * 8 + 8); words.push(g.slice(6, 8) + g.slice(4, 6) + g.slice(2, 4) + g.slice(0, 2)); }
  const full = words.join('');
  if (/^0{20}ffff/i.test(full)) return '::ffff:' + [24, 26, 28, 30].map((i) => parseInt(full.slice(i, i + 2), 16)).join('.');
  if (/^0{31}1$/.test(full)) return '::1';
  if (/^0{32}$/.test(full)) return '::';
  return full.match(/.{4}/g).join(':');
}
export function assertLoopbackOnly(pid) {
  const socks = listeningSockets(pid);
  const bad = socks.filter((s) => s.address !== '127.0.0.1');
  if (!socks.length) throw new SafetyError(`process ${pid} has no listening TCP socket`);
  if (bad.length) throw new SafetyError(`process ${pid} listens on non-loopback addresses: ${bad.map((s) => `${s.address}:${s.port}`).join(', ')}`);
  return socks;
}

function killGroup(child, sig) {
  try { process.kill(-child.pid, sig); } catch { try { child.kill(sig); } catch { /* gone */ } }
}

// Phase 7A (E5): `mainPath` starts a disposable copy of the build (negative
// controls); the default is the authoritative dist/src/main.js.
export async function startServer({ port = Number(process.env.SECFIX_PORT || 39123), db = 'main', logName = 'server.log', extra, mainPath } = {}) {
  ensureDirs();
  mkdirSync(join(SERVER_CWD, 'uploads'), { recursive: true });
  mkdirSync(CHILD_HOME, { recursive: true });
  const main = mainPath ?? join(BACKEND_DIR, 'dist', 'src', 'main.js');
  if (!existsSync(main)) throw new Error(`${mainPath ? 'disposable copy main.js' : 'dist/src/main.js'} not found — run \`npm run build\` in backend/ first`);
  const env = serverEnv({ port, db, extra });
  const log = createWriteStream(join(WORK_DIR, logName), { flags: 'a' });
  const child = spawn(process.execPath, [main], { cwd: SERVER_CWD, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  child.stdout.pipe(log);
  child.stderr.pipe(log);
  let exited = null;
  const exitP = new Promise((r) => child.on('exit', (code, sig) => { exited = { code, sig }; r(exited); }));
  const stop = async () => {
    if (exited) return exited;
    killGroup(child, 'SIGTERM');
    const t = setTimeout(() => killGroup(child, 'SIGKILL'), 15_000);
    await exitP; clearTimeout(t);
    killGroup(child, 'SIGKILL'); // stray group members, if any
    return exited;
  };
  activeServers.add(stop);
  exitP.then(() => activeServers.delete(stop));

  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 120_000;
  let ready = false;
  while (Date.now() < deadline) {
    if (exited) throw new Error(`server exited during start (code ${exited.code}, signal ${exited.sig}); see .work/${logName}`);
    try {
      // Any HTTP answer means Nest finished bootstrapping (app.listen is the
      // last step of main.ts); Swagger may be disabled in production.
      const r = await fetch(`${base}/api/v1/auth/me`);
      if (r.status > 0) { ready = true; break; }
    } catch { /* not listening yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  if (!ready) { await stop(); throw new Error('server did not become ready within 120 s'); }
  let sockets;
  try { sockets = assertLoopbackOnly(child.pid); } catch (e) { await stop(); throw e; }

  return { base, port, child, sockets, stop };
}

// Every server started by this process, for cleanup on failure or signal.
export const activeServers = new Set();
export async function stopAllServers() {
  const out = [];
  for (const s of [...activeServers]) out.push(await s().catch((e) => ({ error: e.message })));
  return out;
}
