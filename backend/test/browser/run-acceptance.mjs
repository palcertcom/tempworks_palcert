// Phase 7A (E6, gate step 12) — runs browser acceptance suites, each on its
// own fresh disposable fixture (serve-fixture.mjs), and fails unless every
// suite exits 0 with at least one PASS and no FAIL.
//
//   node test/browser/run-acceptance.mjs <out-dir> [--phases=6,7a,7a-rbac]
//
// Playwright is resolved like the suites do (createRequire('playwright')):
// set NODE_PATH to a global install when it is not a project dependency.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const BACKEND = resolve(HERE, '..', '..');
const OUT = resolve(process.argv[2] || join(BACKEND, 'test', 'security', '.work', 'browser'));
const phases = (process.argv.find((a) => a.startsWith('--phases='))?.split('=')[1] ?? '6,7a').split(',');
mkdirSync(OUT, { recursive: true });
const passEnv = Object.fromEntries(['PATH', 'HOME', 'NODE_PATH', 'PLAYWRIGHT_BROWSERS_PATH'].filter((k) => process.env[k]).map((k) => [k, process.env[k]]));

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function run(cmd, args, { log, env, timeoutMs }) {
  return new Promise((ok) => {
    const child = spawn(cmd, args, { cwd: BACKEND, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    const chunks = [];
    child.stdout.on('data', (d) => chunks.push(d)); child.stderr.on('data', (d) => chunks.push(d));
    const t = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } }, timeoutMs);
    child.on('exit', (code, sig) => { clearTimeout(t); const text = Buffer.concat(chunks).toString(); writeFileSync(log, text); ok({ code, sig, text }); });
  });
}

const summary = [];
let serve = null;
const stopServe = async (work) => {
  if (!serve) return;
  writeFileSync(join(work, 'STOP'), '');
  for (let i = 0; i < 120 && serve.exitCode === null; i++) await wait(1000);
  if (serve.exitCode === null) { try { process.kill(-serve.pid, 'SIGKILL'); } catch { /* gone */ } }
  serve = null;
};
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { if (serve) { try { process.kill(-serve.pid, 'SIGTERM'); } catch { /* gone */ } } process.exit(1); });

for (const p of phases) {
  const work = join(OUT, `work-${p}`); const out = join(OUT, `phase${p}`);
  rmSync(work, { recursive: true, force: true }); mkdirSync(work, { recursive: true }); mkdirSync(out, { recursive: true });
  // Phase 7A-RBAC (E4): the default-role browser acceptance runs on RBAC
  // fixture Profile B (exactly the approved defaults); every other suite on
  // Profile A (the explicit-grant fixture).
  const rbacProfile = p === '7a-rbac' ? 'B' : 'A';
  serve = spawn(process.execPath, [join(HERE, 'serve-fixture.mjs'), work], { cwd: BACKEND, env: { PATH: process.env.PATH, HOME: process.env.HOME, SECFIX_RBAC_PROFILE: rbacProfile }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  const serveLog = []; serve.stdout.on('data', (d) => serveLog.push(d)); serve.stderr.on('data', (d) => serveLog.push(d));
  let ready = false;
  for (let i = 0; i < 900 && serve.exitCode === null; i++) { if (existsSync(join(work, 'READY.json'))) { ready = true; break; } await wait(1000); }
  writeFileSync(join(out, 'serve.log'), Buffer.concat(serveLog).toString());
  if (!ready) { summary.push({ phase: p, ok: false, reason: 'fixture / SPA not ready' }); await stopServe(work); continue; }
  const r = await run(process.execPath, [join(HERE, `phase${p}-acceptance.mjs`), out], { log: join(out, 'run.log'), env: passEnv, timeoutMs: 30 * 60_000 });
  await stopServe(work);
  writeFileSync(join(out, 'serve.log'), Buffer.concat(serveLog).toString());
  const pass = (r.text.match(/^PASS /gm) ?? []).length; const fail = (r.text.match(/^FAIL /gm) ?? []).length;
  const ok = r.code === 0 && !r.sig && pass > 0 && fail === 0;
  summary.push({ phase: p, ok, exit: r.code, signal: r.sig, pass, fail });
  console.log(`${ok ? 'PASS' : 'FAIL'} browser phase ${p}: ${pass} pass, ${fail} fail (exit ${r.code}${r.sig ? ` ${r.sig}` : ''})`);
}
writeFileSync(join(OUT, 'summary.json'), JSON.stringify(summary, null, 2));
const ok = summary.length === phases.length && summary.every((s) => s.ok);
console.log(ok ? 'browser acceptance: all suites passed' : 'browser acceptance: FAILED');
process.exit(ok ? 0 : 1);
