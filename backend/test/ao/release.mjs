// Exercise the ordinary image command. No IPC, DI overrides or lab switches.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { once } from 'node:events';
const require = createRequire(import.meta.url);
const { releaseRevision, connectionFor } = require('../../dist/src/ao/release');
export async function releaseTest({ c, url, tokens, secrets, capture, writes, manifestHash }) {
  assert.throws(() => connectionFor(url + '&options=bad'), /AO_CONNECTION/);
  assert.throws(() => connectionFor('postgresql://test@db.invalid/db?sslmode=disable'), /AO_CONNECTION/);
  assert.equal(
    connectionFor('postgresql://test@db.invalid/db?sslmode=verify-full').ssl.rejectUnauthorized,
    true,
  );
  const revision = releaseRevision(),
    results = [];
  const command = () => {
    const worker = spawn(
      process.execPath,
      ['--require', './test/security/lib/egress-guard.cjs', 'dist/src/main.js'],
      {
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          TZ: 'UTC',
          DATABASE_URL: url,
          NODE_ENV: 'production',
          PORT: '0',
          ...secrets,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 60000,
        killSignal: 'SIGKILL',
      },
    );
    const exit = once(worker, 'exit');
    let out = '';
    const ready = new Promise((resolve, reject) => {
      const onData = (data) => {
        out += data;
        const match = /AO-1 ready (\{[^\n]+\})/.exec(out);
        if (match) resolve(JSON.parse(match[1]));
      };
      worker.stdout.on('data', onData);
      worker.stderr.on('data', onData);
      exit.then(() => reject(Error('entry stopped: ' + (out.match(/AO_[A-Z_]+/g) ?? []).join(','))));
    });
    return { worker, ready, exit };
  };
  // Wrong revision must never admit the server, even with exactly 228 keys.
  const refused = command();
  await assert.rejects(refused.ready, /AO_REFUSED_BUILD/);
  assert.deepEqual(await refused.exit, [1, null]);
  const controls = require('../../dist/src/ao/admission');
  const other = manifestHash === controls.manifestHash
    ? controls.layoutManifest(controls.ordered18.post) : controls.manifestHash;
  assert.notEqual(manifestHash, other);
  await c.query(
    `INSERT INTO release_compatibility_epochs VALUES('foreign-layout','AO1-S',$1,ARRAY['NEW'],$2,clock_timestamp(),'synthetic')`,
    [[revision], other],
  );
  const wrongLayout = command();
  await assert.rejects(wrongLayout.ready, /AO_REFUSED_BUILD/);
  assert.deepEqual(await wrongLayout.exit, [1, null]);
  results.push('wrong layout approval refused');
  await c.query(
    `INSERT INTO release_compatibility_epochs VALUES('release','AO1-S',$1,ARRAY['NEW'],$2,clock_timestamp(),'synthetic')`,
    [[revision], manifestHash],
  );
  await c.query("SET application_name = 'tw:release:pool'");
  const before = await capture();
  const proc = command();
  let listening = false;
  try {
    const info = await proc.ready;
    listening = true;
    assert.equal(info.resolved, 228);
    assert.ok(info.port > 0);
    const origin = 'https://careers.tempworks.eu';
    const preflight = await fetch('http://127.0.0.1:' + info.port + '/api/v1/auth/login-v2', {
      method: 'OPTIONS',
      headers: {
        Origin: origin,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'authorization,content-type',
      },
      signal: AbortSignal.timeout(10000),
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), origin);
    results.push(['OPTIONS', '/auth/login-v2', preflight.status]);
    const request = async (method, path, expected, body, actor = 'admin') => {
      const res = await fetch('http://127.0.0.1:' + info.port + '/api/v1' + path, {
        method,
        headers: {
          ...(actor ? { Authorization: 'Bearer ' + tokens[actor] } : {}),
          'Content-Type': 'application/json',
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(10000),
      });
      assert.equal(res.status, expected, method + ' ' + path + ' ' + res.status);
      results.push([method, path, res.status]);
      return res.json();
    };
    await request('GET', '/auth/me', 401, null, null);
    const me = await request('GET', '/auth/me', 200);
    assert.equal(me.companyTools, 'AO1-S');
    assert.equal(me.id, 'admin');
    await request('GET', '/employees', 200);
    await request('POST', '/backup/restore', 503, {});
    await request('POST', '/recycle-bin/cleanup', 503, {});
    const route = '/agencies/agA/manager';
    await request('PATCH', route, 503, { userId: 'alice' });
    assert.deepEqual(await capture(), before);
    await writes('release', true);
    try {
      await request('PATCH', route, 403, { userId: 'alice' }, 'alice');
      await request('PATCH', route, 404, { userId: 'other' });
      await request('PATCH', route, 200, { userId: 'alice' });
      assert.equal(
        (await c.query('SELECT "managerId" FROM agencies WHERE id=\'agA\'')).rows[0].managerId,
        'alice',
      );
    } finally {
      await writes('release', false);
    }
    await request('PATCH', route, 503, { userId: 'bob' });
    return {
      status: 'PASS',
      entry: 'node dist/src/main.js',
      revision,
      resolved: info.resolved,
      proofDigest: info.proof,
      results,
      unresolved: 228 - info.resolved,
      wrongRevision: 'refused',
      startupPreserved: true,
    };
  } finally {
    if (proc.worker.exitCode === null) proc.worker.kill('SIGTERM');
    const [code, signal] = await proc.exit;
    if (listening) assert.ok(signal === 'SIGTERM' || code === 0);
  }
}
