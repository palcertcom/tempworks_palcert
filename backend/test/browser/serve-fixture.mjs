// Phase 2 — local browser-acceptance environment (synthetic data only).
//
// Builds the disposable security fixture (its own PostgreSQL instance,
// synthetic tenants / users / documents), starts the production-mode API on
// 127.0.0.1:39125 with the egress guard, builds the SPA against that API and
// serves it on http://127.0.0.1:5173 (the only browser origin the fixture
// server accepts). It then waits until the stop file exists and tears
// everything down. Nothing here can reach a non-loopback host.
//
//   node test/browser/serve-fixture.mjs <work-dir>
//   (touch <work-dir>/STOP to shut down)
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { BACKEND_DIR, SECURITY_DIR, ensureDirs } from '../security/lib/paths.mjs';
import { assertCleanShellEnvironment, assertSafeChildEnv, scrubPgEnvironment } from '../security/lib/safety.mjs';
import { CHILD_HOME, startServer, stopAllServers } from '../security/lib/server.mjs';
import { acquireLock } from '../security/lib/lock.mjs';
import { stopInstance } from '../security/lib/pg-instance.mjs';

const WORK = resolve(process.argv[2] || '/tmp/tw-browser');
const API_PORT = 39125;
const SPA_PORT = 5173;
const REPO = resolve(BACKEND_DIR, '..');
mkdirSync(WORK, { recursive: true });
rmSync(join(WORK, 'STOP'), { force: true });
rmSync(join(WORK, 'READY.json'), { force: true });

scrubPgEnvironment(); assertCleanShellEnvironment(); ensureDirs();
const lock = acquireLock('browser acceptance');
let preview;
try {
  const b = spawnSync(process.execPath, [join(SECURITY_DIR, 'fixture', 'build.mjs')], { cwd: BACKEND_DIR, stdio: ['ignore', 'pipe', 'inherit'], env: assertSafeChildEnv({ PATH: process.env.PATH, HOME: process.env.HOME || CHILD_HOME, SECFIX_LOCK_TOKEN: lock.token, SECFIX_RBAC_PROFILE: ['A', 'B'].includes(process.env.SECFIX_RBAC_PROFILE) ? process.env.SECFIX_RBAC_PROFILE : 'A' }) });
  if (b.status !== 0) throw new Error(`fixture build failed (exit ${b.status})`);
  const srv = await startServer({ port: API_PORT, logName: 'browser-server.log' });
  const outDir = join(WORK, 'spa');
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, VITE_API_URL: `http://127.0.0.1:${API_PORT}/api/v1` };
  const vb = spawnSync(join(REPO, 'node_modules', '.bin', 'vite'), ['build', '--outDir', outDir, '--emptyOutDir'], { cwd: REPO, env, stdio: ['ignore', 'pipe', 'pipe'] });
  if (vb.status !== 0) throw new Error(`SPA build failed: ${String(vb.stderr).slice(-2000)}`);
  preview = spawn(join(REPO, 'node_modules', '.bin', 'vite'), ['preview', '--outDir', outDir, '--host', '127.0.0.1', '--port', String(SPA_PORT), '--strictPort'], { cwd: REPO, env, stdio: 'ignore', detached: true });
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(`http://127.0.0.1:${SPA_PORT}/`); if (r.ok) break; } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  writeFileSync(join(WORK, 'READY.json'), JSON.stringify({ api: srv.base, spa: `http://127.0.0.1:${SPA_PORT}` }));
  console.log('READY', srv.base);
  while (!existsSync(join(WORK, 'STOP'))) await new Promise((r) => setTimeout(r, 1000));
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
} finally {
  if (preview) { try { process.kill(-preview.pid, 'SIGTERM'); } catch { /* gone */ } }
  await stopAllServers().catch(() => {});
  try { stopInstance(); } catch (e) { console.error('stop', e.message); }
  lock.release();
  console.log('STOPPED');
}
