import { fork } from 'node:child_process';
import { once } from 'node:events';
import assert from 'node:assert/strict';
export async function boot({ nativeDir, readerSpec, url, secrets, writes, capture, tokens, c }) {
  const before = await capture();
  const worker = fork('test/ao/server-entry.mjs', [nativeDir, readerSpec.dir], {
    execArgv: ['--require', './test/security/lib/egress-guard.cjs'],
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    timeout: 90000,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      TZ: 'UTC',
      NODE_ENV: 'production',
      PORT: '0',
      DATABASE_URL: url,
      ...secrets,
    },
  });
  const exit = once(worker, 'exit');
  try {
    const [info] = await Promise.race([
      once(worker, 'message'),
      exit.then(() => {
        throw Error('AO_ENTRY_EXIT');
      }),
    ]);
    assert.match(info.origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    const results = [];
    const request = async (method, path, status, body) => {
      const res = await fetch(info.origin + '/api/v1' + path, {
        method,
        headers: { Authorization: 'Bearer ' + tokens.admin, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(15000),
      });
      assert.equal(res.status, status, method + ' ' + path);
      results.push([method, path, status]);
      return res;
    };
    assert.equal(info.diagnostics.resolved, 228);
    assert.equal((await (await request('GET', '/auth/me', 200)).json()).id, 'admin');
    await request('GET', '/employees', 200);
    await request('POST', '/backup/restore', 503, {});
    await request('POST', '/recycle-bin/cleanup', 503, {});
    const assign = () => ({ userId: 'alice' });
    const path = '/agencies/agA/manager';
    await request('PATCH', path, 503, assign());
    assert.deepEqual(await capture(), before);
    await writes('one', true);
    try {
      await request('PATCH', path, 200, assign());
      assert.equal(
        (await c.query('SELECT "managerId" FROM agencies WHERE id=\'agA\'')).rows[0].managerId,
        'alice',
      );
    } finally {
      await writes('one', false);
    }
    await request('PATCH', path, 503, { userId: 'bob' });
    assert.equal(
      (await c.query('SELECT "managerId" FROM agencies WHERE id=\'agA\'')).rows[0].managerId,
      'alice',
    );
    return {
      status: 'PASS',
      entry: 'main.bootstrap',
      mapped: info.diagnostics.resolved,
      controllers: info.controllers.length,
      results,
    };
  } finally {
    if (worker.connected) worker.disconnect();
    assert.deepEqual(await exit, [0, null]);
  }
}
