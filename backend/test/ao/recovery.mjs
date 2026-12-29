import { artifactHash } from './crb-integrity.mjs';
import { fork } from 'node:child_process';
import { join } from 'node:path';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

export async function recovery(dir, expected, url, epoch, config) {
  assert.equal(artifactHash(dir), expected.artifact, 'CRB artifact changed');
  const path = join(dir, 'recovery.cjs');
  assert.equal(createHash('sha256').update(readFileSync(path)).digest('hex'), expected.entry);
  const child = fork(path, [], {
    cwd: dir,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, TZ: 'UTC' },
    execArgv: ['--require', join(dir, 'egress-guard.cjs')],
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  const exit = once(child, 'exit');
  const timer = setTimeout(() => child.kill('SIGKILL'), 100000);
  let error = '';
  child.stderr.on('data', (data) => {
    error += data.toString().slice(0, 120);
  });
  try {
    const message = once(child, 'message');
    child.send({ url, epoch, config });
    const [state] = await Promise.race([
      message,
      exit.then(([code, sig]) => {
        throw Error('Recovery exited ' + code + ' ' + sig + ': ' + error.slice(0, 140));
      }),
    ]);
    if (state.failed) throw Error(state.failed);
    assert.equal(state.kind, 'CRB');
    assert.equal(state.pid, child.pid);
    assert.notEqual(child.pid, process.pid);
    assert.match(state.origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    return {
      origin: state.origin,
      close: async () => {
        const limit = setTimeout(() => child.kill('SIGKILL'), 10000);
        try {
          child.send('stop');
          assert.deepEqual(await exit, [0, null]);
        } finally {
          clearTimeout(limit);
        }
      },
    };
  } catch (e) {
    child.kill('SIGKILL');
    await exit;
    throw e;
  } finally {
    clearTimeout(timer);
  }
}
