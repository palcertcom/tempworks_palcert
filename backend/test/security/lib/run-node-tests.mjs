// Runs `node --test` as a child process with full status reporting (REV-009).
//
// Returns { status, signal, error, timedOut, stdout, stderr, durationMs }.
// The child runs in its OWN process group (detached) so that a timeout kills
// the whole group (test workers and any server a test started), SIGTERM first
// and SIGKILL after a grace period. Its environment is built from an
// allow-list and re-validated (assertSafeChildEnv); the egress guard is loaded
// through NODE_OPTIONS so every Node process in the group is guarded.
import { spawn } from 'node:child_process';
import { assertSafeChildEnv } from './safety.mjs';

export function runNodeTests({ files, cwd, env, timeoutMs = 30 * 60_000, graceMs = 10_000, execPath = process.execPath, extraArgs = [] }) {
  const safeEnv = assertSafeChildEnv({ ...env });
  return new Promise((resolve) => {
    const t0 = Date.now();
    let stdout = ''; let stderr = ''; let timedOut = false; let settled = false; let killTimer; let timer;
    let child;
    const finish = (res) => {
      if (settled) return; settled = true;
      clearTimeout(timer); clearTimeout(killTimer);
      resolve({ ...res, timedOut, stdout, stderr, durationMs: Date.now() - t0 });
    };
    try {
      child = spawn(execPath, ['--test', '--test-concurrency=1', '--test-reporter=spec', ...extraArgs, ...files], {
        cwd, env: safeEnv, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
      });
    } catch (e) {
      finish({ status: null, signal: null, error: e.message });
      return;
    }
    const killGroup = (sig) => { try { process.kill(-child.pid, sig); } catch { try { child.kill(sig); } catch { /* gone */ } } };
    timer = setTimeout(() => {
      timedOut = true;
      killGroup('SIGTERM');
      killTimer = setTimeout(() => killGroup('SIGKILL'), graceMs);
    }, timeoutMs);
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (e) => finish({ status: null, signal: null, error: e.message }));
    child.on('close', (status, signal) => {
      killGroup('SIGKILL'); // nothing of the group may outlive the run
      finish({ status, signal, error: null });
    });
    runNodeTests.active.add(() => killGroup('SIGKILL'));
  });
}
runNodeTests.active = new Set();
