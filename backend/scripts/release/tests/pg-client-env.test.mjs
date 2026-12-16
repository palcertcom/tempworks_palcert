// Doc 100 X-12 correction — regression tests for the environment of the
// PostgreSQL client programs started by the release self-tests.
// The defect: with a passwordless server URL and PGPASSWORD set (doc 99 §8.2,
// Windows), pg_restore got no password ("fe_sendauth: no password supplied").
// Pure tests for the password resolution and redaction, then live tests
// against a password-protected (scram-sha-256) throwaway cluster.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { noPrompt, pgClientEnv } from '../lib/pg-client-env.mjs';
import { startThrowawayCluster } from '../lib/throwaway-pg.mjs';

const URL_NO_PW = 'postgresql://postgres@127.0.0.1:55432/postgres';

test('PGENV-01 a passwordless URL takes PGPASSWORD from the environment (the Windows procedure)', () => {
  const r = pgClientEnv(URL_NO_PW, { PATH: '/bin', PGPASSWORD: 's3cret' });
  assert.equal(r.passwordSource, 'environment');
  assert.equal(r.env.PGPASSWORD, 's3cret');
  assert.deepEqual([r.env.PGHOST, r.env.PGPORT, r.env.PGUSER, r.env.PGSSLMODE], ['127.0.0.1', '55432', 'postgres', 'disable']);
});

test('PGENV-02 a password in the URL wins over PGPASSWORD and is percent-decoded', () => {
  const r = pgClientEnv('postgresql://postgres:a%40b%3Ac@127.0.0.1:5432/postgres?sslmode=require', { PGPASSWORD: 'other' });
  assert.equal(r.passwordSource, 'url');
  assert.equal(r.env.PGPASSWORD, 'a@b:c');
  assert.equal(r.env.PGSSLMODE, 'require');
});

test('PGENV-03 no password anywhere: no PGPASSWORD key; PGPASSFILE and the default pgpass locations are passed through', () => {
  const r = pgClientEnv(URL_NO_PW, { PATH: '/bin', HOME: '/home/op', APPDATA: 'C:\\Users\\op\\AppData\\Roaming', PGPASSFILE: '/home/op/.pgpass' });
  assert.equal(r.passwordSource, 'none');
  assert.ok(!('PGPASSWORD' in r.env));
  assert.equal(r.env.PGPASSFILE, '/home/op/.pgpass');
  assert.equal(r.env.HOME, '/home/op');
  assert.equal(r.env.APPDATA, 'C:\\Users\\op\\AppData\\Roaming');
});

test('PGENV-04 an empty PGPASSWORD is treated as absent', () => {
  assert.equal(pgClientEnv(URL_NO_PW, { PGPASSWORD: '' }).passwordSource, 'none');
});

test('PGENV-05 Windows: SystemRoot, TEMP and the Path spelling are passed through; nothing else leaks', () => {
  const r = pgClientEnv(URL_NO_PW, { Path: 'C:\\PG\\bin;C:\\Windows', SystemRoot: 'C:\\Windows', TEMP: 'C:\\Temp', PGPASSWORD: 'x', AWS_SECRET_ACCESS_KEY: 'nope', DATABASE_URL: 'postgresql://u:p@h/d' });
  assert.equal(r.env.PATH, 'C:\\PG\\bin;C:\\Windows');
  assert.equal(r.env.SystemRoot, 'C:\\Windows');
  assert.equal(r.env.TEMP, 'C:\\Temp');
  assert.ok(!('AWS_SECRET_ACCESS_KEY' in r.env) && !('DATABASE_URL' in r.env));
});

test('PGENV-06 redaction removes the raw and the percent-encoded password', () => {
  const r = pgClientEnv('postgresql://postgres:p%26w%2Fd@127.0.0.1/postgres', {});
  assert.equal(r.redact('x p&w/d y p%26w%2Fd z'), 'x *** y *** z');
  const e = pgClientEnv(URL_NO_PW, { PGPASSWORD: 'envpw' });
  assert.equal(e.redact('failed for envpw'), 'failed for ***');
  assert.equal(pgClientEnv(URL_NO_PW, {}).redact('nothing to hide'), 'nothing to hide');
});

test('PGENV-07 every client program has a no-prompt flag', () => {
  for (const p of ['pg_dump', 'pg_restore', 'psql']) assert.equal(noPrompt[p], '--no-password');
});

test('PGENV-08 live, scram-sha-256 server: passwordless URL + PGPASSWORD → pg_dump, pg_restore and psql succeed; without a password they fail at once (no prompt) and never print a password', { timeout: 5 * 60 * 1000 }, async () => {
  const cl = await startThrowawayCluster('pg-client-env');
  const dir = mkdtempSync(join(tmpdir(), 'tw-pgenv-'));
  try {
    cl.psql('postgres', 'CREATE DATABASE tw_local_pgenv_src');
    cl.psql('tw_local_pgenv_src', `CREATE TABLE t (id int PRIMARY KEY, v text); INSERT INTO t SELECT g, md5(g::text) FROM generate_series(1, 50) g`);
    cl.psql('postgres', 'CREATE DATABASE tw_local_pgenv_a'); cl.psql('postgres', 'CREATE DATABASE tw_local_pgenv_b');
    const server = `postgresql://postgres@127.0.0.1:${cl.port}/postgres?sslmode=disable`;
    const base = { PATH: process.env.PATH, HOME: process.env.HOME, PGPASSWORD: cl.password };
    const { env, passwordSource, redact } = pgClientEnv(server, base);
    assert.equal(passwordSource, 'environment');
    const run = (name, args, e = env) => {
      const r = spawnSync(join(cl.BIN, name), [noPrompt[name], ...args], { env: e, encoding: 'utf8', timeout: 60_000, input: '' });
      return { status: r.status, signal: r.signal, out: redact(r.stdout), err: redact(r.stderr), rawAll: `${r.stdout}${r.stderr}` };
    };
    const custom = join(dir, 'db.dump'); const plain = join(dir, 'db.sql');
    const d1 = run('pg_dump', ['--format=custom', `--file=${custom}`, '--dbname', 'tw_local_pgenv_src']);
    const d2 = run('pg_dump', ['--format=plain', '--no-owner', '--no-privileges', `--file=${plain}`, '--dbname', 'tw_local_pgenv_src']);
    const r1 = run('pg_restore', ['--dbname', 'tw_local_pgenv_a', '--exit-on-error', '--single-transaction', custom]);
    const r2 = run('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '--single-transaction', '-d', 'tw_local_pgenv_b', '-f', plain]);
    for (const [k, v] of Object.entries({ d1, d2, r1, r2 })) assert.equal(v.status, 0, `${k}: ${v.err}`);
    const sum = (db) => cl.psql(db, `SELECT count(*) || ':' || md5(string_agg(id || v, ',' ORDER BY id)) FROM t`);
    assert.equal(sum('tw_local_pgenv_a'), sum('tw_local_pgenv_src'));
    assert.equal(sum('tw_local_pgenv_b'), sum('tw_local_pgenv_src'));
    assert.ok(!readFileSync(plain, 'utf8').includes(cl.password), 'the password is not in the dump');

    // The defect, reproduced: the environment without PGPASSWORD (what X-12 built before the fix).
    const { env: noPw } = pgClientEnv(server, { PATH: process.env.PATH, HOME: '/nonexistent-home' });
    const started = Date.now();
    const bad = run('pg_restore', ['--dbname', 'tw_local_pgenv_a', '--exit-on-error', '--single-transaction', custom], noPw);
    assert.notEqual(bad.status, 0);
    assert.equal(bad.signal, null, 'fails by itself, not by the timeout');
    assert.ok(Date.now() - started < 30_000, 'no interactive wait');
    assert.match(bad.err, /no password supplied|password authentication failed/);

    // A wrong password fails too, and the wrong value is redacted from the output.
    const wrong = pgClientEnv(server, { PATH: process.env.PATH, PGPASSWORD: 'definitely-wrong-pw' });
    const w = spawnSync(join(cl.BIN, 'psql'), [noPrompt.psql, '-X', '-d', 'postgres', '-c', 'SELECT 1'], { env: wrong.env, encoding: 'utf8', timeout: 60_000, input: '' });
    assert.notEqual(w.status, 0);
    assert.ok(!wrong.redact(`${w.stdout}${w.stderr}`).includes('definitely-wrong-pw'));

    for (const v of [d1, d2, r1, r2, bad]) assert.ok(!v.out.includes(cl.password) && !v.err.includes(cl.password));
  } finally { rmSync(dir, { recursive: true, force: true }); cl.stop(); }
});
