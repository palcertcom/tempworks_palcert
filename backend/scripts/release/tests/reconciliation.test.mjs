// doc 99 §7 — CI wrapper: the production schema reconciliation self-test
// (synthetic drift fixture, --source=drift) on a throwaway local cluster,
// including doc 100 X-1 … X-15 (pg_dump/pg_restore/psql of the same cluster).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { BACKEND } from '../release-manifest.mjs';
import { startThrowawayCluster } from '../lib/throwaway-pg.mjs';

test('production schema reconciliation R1: reproduce, reconcile, 14 release migrations, readiness, negative controls', { timeout: 20 * 60 * 1000 }, async () => {
  const cl = await startThrowawayCluster('r1-reconcile');
  try {
    const r = spawnSync(process.execPath, [join(BACKEND, 'scripts', 'release', 'tests', 'reconciliation-selftest.mjs'), `--server=${cl.url('postgres')}`, '--local-only', `--pg-bin=${cl.BIN}`, ...(process.env.R1_EVIDENCE ? [`--evidence=${process.env.R1_EVIDENCE}`] : [])],
      { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'test' } });
    console.log(cl.redact(r.stdout));
    if (r.status !== 0) console.error(cl.redact(r.stderr));
    assert.equal(r.status, 0, 'reconciliation self-test failed');
  } finally { cl.stop(); }
});
