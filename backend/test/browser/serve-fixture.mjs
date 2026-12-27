// Phase 2 — local browser-acceptance environment (synthetic data only).
//
// Builds the disposable security fixture (its own PostgreSQL instance,
// synthetic tenants / users / documents), starts the production-mode API on
// 127.0.0.1:39125 with the egress guard, builds the SPA against that API and
// serves it on http://127.0.0.1:5173 (the only browser origin the fixture
// server accepts). It then waits until the stop file exists and tears
// everything down. Nothing here can reach a non-loopback host.
//
//   node test/browser/serve-fixture.mjs <work-dir> [--pilot]
//   (touch <work-dir>/STOP to shut down)
//
// --pilot (TempWorks Software2 local pilot): the SPA is built with
// VITE_PILOT_MODE=1 (badge "pilot copy — fictional data") and without the
// reCAPTCHA site key of the repository .env (no Google script; a local
// stand-in). The run's temporary sign-ins are written only to
// <work-dir>/LOGINS.txt (mode 600). SIGINT/SIGTERM stop it like the STOP
// file. On shutdown the fixture instance, its data, the generated
// credentials, uploads and the SPA build are removed, and the ports are
// checked closed. Without --pilot nothing changes.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { join, resolve } from 'node:path';
import { BACKEND_DIR, SECURITY_DIR, WORK_DIR, ENV_FILE, IDS_FILE, ensureDirs, readEnvFile } from '../security/lib/paths.mjs';
import { assertCleanShellEnvironment, assertSafeChildEnv, scrubPgEnvironment } from '../security/lib/safety.mjs';
import { CHILD_HOME, startServer, stopAllServers } from '../security/lib/server.mjs';
import { acquireLock } from '../security/lib/lock.mjs';
import { stopInstance, destroyInstance, pgPort } from '../security/lib/pg-instance.mjs';

const PILOT = process.argv.includes('--pilot');
const WORK = resolve(process.argv.slice(2).find((a) => !a.startsWith('--')) || '/tmp/tw-browser');
const API_PORT = 39125;
const SPA_PORT = 5173;
const REPO = resolve(BACKEND_DIR, '..');
mkdirSync(WORK, { recursive: true });
rmSync(join(WORK, 'STOP'), { force: true });
rmSync(join(WORK, 'READY.json'), { force: true });

const portOpen = (port) => new Promise((done) => {
  const c = createConnection({ host: '127.0.0.1', port });
  c.once('connect', () => { c.destroy(); done(true); });
  c.once('error', () => done(false));
  c.setTimeout(1000, () => { c.destroy(); done(false); });
});
const PORTS = [API_PORT, SPA_PORT, 39123, pgPort()].filter((p) => Number.isInteger(p) && p > 0);
if (PILOT) {
  // Never stop or reuse someone else's service: refuse when a port is taken.
  const busy = [];
  for (const p of PORTS) if (await portOpen(p)) busy.push(p);
  if (busy.length) { console.error(`BLOCKED: port(s) ${busy.join(', ')} already in use on 127.0.0.1; nothing was started or stopped`); process.exit(2); }
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => writeFileSync(join(WORK, 'STOP'), sig));
}

scrubPgEnvironment(); assertCleanShellEnvironment(); ensureDirs();
const lock = acquireLock('browser acceptance');
let preview;
try {
  const b = spawnSync(process.execPath, [join(SECURITY_DIR, 'fixture', 'build.mjs')], { cwd: BACKEND_DIR, stdio: ['ignore', 'pipe', 'inherit'], env: assertSafeChildEnv({ PATH: process.env.PATH, HOME: process.env.HOME || CHILD_HOME, SECFIX_LOCK_TOKEN: lock.token, SECFIX_RBAC_PROFILE: ['A', 'B'].includes(process.env.SECFIX_RBAC_PROFILE) ? process.env.SECFIX_RBAC_PROFILE : 'A' }) });
  if (b.status !== 0) throw new Error(`fixture build failed (exit ${b.status})`);
  const srv = await startServer({ port: API_PORT, logName: 'browser-server.log' });
  if (PILOT) {
    process.env.SECFIX_PORT = String(API_PORT);
    await (await import('../pilot/seed-demo.mjs')).seedDemo();
  }
  const outDir = join(WORK, 'spa');
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, VITE_API_URL: `http://127.0.0.1:${API_PORT}/api/v1`,
    ...(PILOT ? { VITE_PILOT_MODE: '1', VITE_RECAPTCHA_SITE_KEY: '' } : {}) };
  const vb = spawnSync(join(REPO, 'node_modules', '.bin', 'vite'), ['build', '--outDir', outDir, '--emptyOutDir'], { cwd: REPO, env, stdio: ['ignore', 'pipe', 'pipe'] });
  if (vb.status !== 0) throw new Error(`SPA build failed: ${String(vb.stderr).slice(-2000)}`);
  preview = spawn(join(REPO, 'node_modules', '.bin', 'vite'), ['preview', '--outDir', outDir, '--host', '127.0.0.1', '--port', String(SPA_PORT), '--strictPort'], { cwd: REPO, env, stdio: 'ignore', detached: true });
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(`http://127.0.0.1:${SPA_PORT}/`); if (r.ok) break; } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  let spaOk = false;
  try { spaOk = (await fetch(`http://127.0.0.1:${SPA_PORT}/`)).ok; } catch { /* not ready */ }
  if (PILOT && !spaOk) throw new Error('SPA did not answer on 127.0.0.1:' + SPA_PORT);
  if (PILOT) {
    const e = readEnvFile(); const ids = JSON.parse(readFileSync(IDS_FILE, 'utf8'));
    const slugs = { 'Secfix Tenant A': 'sec-tenant-a', 'Secfix Tenant B': 'sec-tenant-b', 'Secfix Tenant C': 'sec-tenant-c' };  // seed-security.mjs tenants
    const lines = ['TempWorks local pilot: temporary sign-ins for this run only (fictional data).',
      `Open ${'http://127.0.0.1:' + SPA_PORT}/login`, `Password for every account below: ${e.SECFIX_USER_PASSWORD}`, ''];
    for (const [label, email] of Object.entries(ids.EMAIL || {})) lines.push(`${label.padEnd(18)} ${email}`);
    lines.push('', `Platform administrator: ${e.SECFIX_ADMIN_EMAIL} / ${e.SECFIX_ADMIN_PASSWORD}`);
    lines.push('', 'Company field at sign-in: ' + Object.entries(slugs).map(([k, v]) => `${v} (${k})`).join(', '));
    writeFileSync(join(WORK, 'LOGINS.txt'), lines.join('\n') + '\n', { mode: 0o600 });
  }
  writeFileSync(join(WORK, 'READY.json'), JSON.stringify({ api: srv.base, spa: `http://127.0.0.1:${SPA_PORT}`, spaReady: spaOk, pilot: PILOT }));
  console.log('READY', srv.base);
  while (!existsSync(join(WORK, 'STOP'))) await new Promise((r) => setTimeout(r, 1000));
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
} finally {
  if (preview) { try { process.kill(-preview.pid, 'SIGTERM'); } catch { /* gone */ } }
  await stopAllServers().catch(() => {});
  try { stopInstance(); } catch (e) { console.error('stop', e.message); }
  if (PILOT) {
    // Remove what this run created; verify rather than assume.
    const leftovers = [];
    try { destroyInstance(); } catch (e) { leftovers.push(`instance: ${e.message}`); }
    for (const p of [ENV_FILE, IDS_FILE, join(WORK_DIR, 'server'), join(WORK_DIR, 'home'), join(WORK, 'spa'), join(WORK, 'LOGINS.txt'), join(WORK, 'READY.json')]) rmSync(p, { recursive: true, force: true });
    for (const p of [join(WORK_DIR, 'pg'), ENV_FILE, IDS_FILE, join(WORK_DIR, 'server'), join(WORK_DIR, 'home'), join(WORK, 'spa'), join(WORK, 'LOGINS.txt')]) if (existsSync(p)) leftovers.push(p);
    for (const p of PORTS) if (await portOpen(p)) leftovers.push(`port ${p} still open`);
    writeFileSync(join(WORK, 'CLEANUP.json'), JSON.stringify({ at: new Date().toISOString(), clean: leftovers.length === 0, leftovers }));
    console.log(leftovers.length ? `CLEANUP INCOMPLETE: ${leftovers.join('; ')}` : 'CLEANUP OK: data, credentials, uploads and SPA build removed; ports closed');
    if (leftovers.length) process.exitCode = 1;
  }
  lock.release();
  console.log('STOPPED');
}
