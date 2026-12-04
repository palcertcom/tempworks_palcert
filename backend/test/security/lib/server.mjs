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
//   * no security control is disabled: guards, ValidationPipe and the
//     global ThrottlerGuard run unchanged (the HTTP client spreads requests
//     over loopback source addresses instead of turning the throttler off).
//   * the egress guard is preloaded so nothing can leave the machine.
import { spawn } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { BACKEND_DIR, SERVER_CWD, WORK_DIR, readEnvFile, dbUrl, ensureDirs } from './paths.mjs';
import { APPROVED_DATABASES, assertSafeDatabaseUrl } from './safety.mjs';

export const PILOT_FLAGS = [
  'TENANT_PRISMA_PILOT_ENABLED', 'TENANT_PRISMA_PILOT_MODULES', 'TENANT_LOGIN_REQUIRED',
  'MULTI_TENANT_ENABLED', 'TENANT_SAFE_REPORTS_ENABLED',
];

export function serverEnv({ port, db = 'main', extra = {} } = {}) {
  const creds = readEnvFile();
  const url = dbUrl(creds, APPROVED_DATABASES[db]);
  assertSafeDatabaseUrl(url, { expect: db });
  const env = {
    PATH: process.env.PATH,
    HOME: process.env.HOME || '/tmp',
    TZ: 'UTC',
    NODE_ENV: 'production',
    PORT: String(port),
    DATABASE_URL: url,
    JWT_SECRET: creds.SECFIX_JWT_SECRET,
    JWT_REFRESH_SECRET: creds.SECFIX_JWT_REFRESH_SECRET,
    UPLOAD_STORAGE_DRIVER: 'local',
    FRONTEND_URL: 'http://127.0.0.1:5173',
    SECFIX_EGRESS_LOG: join(WORK_DIR, 'egress-attempts.jsonl'),
    ...extra,
  };
  // `extra: { KEY: undefined }` removes a variable (used by the JWT-secret test).
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete env[k];
  for (const f of PILOT_FLAGS) {
    if (env[f] !== undefined) throw new Error(`pilot/tenant flag ${f} must not be set for the production-mode suite`);
  }
  return env;
}

export async function startServer({ port = Number(process.env.SECFIX_PORT || 39123), db = 'main', logName = 'server.log', extra } = {}) {
  ensureDirs();
  mkdirSync(join(SERVER_CWD, 'uploads'), { recursive: true });
  const main = join(BACKEND_DIR, 'dist', 'src', 'main.js');
  if (!existsSync(main)) throw new Error('dist/src/main.js not found — run `npm run build` in backend/ first');
  const env = serverEnv({ port, db, extra });
  const log = createWriteStream(join(WORK_DIR, logName), { flags: 'a' });
  const child = spawn(process.execPath, ['--require', join(BACKEND_DIR, 'test/security/lib/egress-guard.cjs'), main], {
    cwd: SERVER_CWD, env, stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.pipe(log);
  child.stderr.pipe(log);
  let exited = null;
  child.on('exit', (code, sig) => { exited = { code, sig }; });

  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (exited) throw new Error(`server exited during start (code ${exited.code}); see .work/${logName}`);
    try {
      // Any HTTP answer means Nest finished bootstrapping (app.listen is the
      // last step of main.ts); Swagger may be disabled in production.
      const r = await fetch(`${base}/api/v1/auth/me`);
      if (r.status > 0) break;
    } catch { /* not listening yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  if (Date.now() >= deadline) { child.kill('SIGTERM'); throw new Error('server did not become ready within 120 s'); }

  return {
    base, port, child,
    async stop() {
      if (exited) return exited;
      child.kill('SIGTERM');
      await new Promise((r) => { const t = setTimeout(() => { child.kill('SIGKILL'); r(); }, 15_000); child.on('exit', () => { clearTimeout(t); r(); }); });
      return exited;
    },
  };
}
