// doc 99 §7 — CI wrapper: the production schema reconciliation self-test
// (synthetic drift fixture, --source=drift) on a throwaway local cluster,
// including doc 100 X-1 … X-15 (pg_dump/pg_restore/psql of the same cluster),
// with a passwordless URL and PGPASSWORD (the documented Windows procedure).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BACKEND } from '../release-manifest.mjs';
import { startThrowawayCluster } from '../lib/throwaway-pg.mjs';

test('production schema reconciliation R1: reproduce, reconcile, 14 release migrations, readiness, negative controls', { timeout: 20 * 60 * 1000 }, async () => {
  const cl = await startThrowawayCluster('r1-reconcile');
  try {
    // As in doc 99 §8.3 (Windows): a passwordless --server URL and the password in PGPASSWORD only, on a
    // password-protected (scram-sha-256) server. The password is never a command-line argument.
    const server = `postgresql://postgres@127.0.0.1:${cl.port}/postgres?sslmode=disable`;
    const r = spawnSync(process.execPath, [join(BACKEND, 'scripts', 'release', 'tests', 'reconciliation-selftest.mjs'), `--server=${server}`, '--local-only', `--pg-bin=${cl.BIN}`, ...(process.env.R1_EVIDENCE ? [`--evidence=${process.env.R1_EVIDENCE}`] : [])],
      { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'test', PGPASSWORD: cl.password } });
    console.log(cl.redact(r.stdout));
    if (r.status !== 0) console.error(cl.redact(r.stderr));
    assert.equal(r.status, 0, 'reconciliation self-test failed');
    assert.ok(!String(r.stdout).includes(cl.password) && !String(r.stderr).includes(cl.password), 'the password must not appear in the output');
    if (process.env.R1_EVIDENCE) assert.ok(!readFileSync(process.env.R1_EVIDENCE, 'utf8').includes(cl.password), 'the password must not appear in the evidence file');
  } finally { cl.stop(); }
});
