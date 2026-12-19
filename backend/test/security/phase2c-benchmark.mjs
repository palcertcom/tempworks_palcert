// Opt-in only, in a fresh checkout. No external URL, fixture or input data.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { cpus, totalmem } from 'node:os';
import assert from 'node:assert/strict';
import { BACKEND_DIR, backendRequire, dbUrl, ensureDirs, readEnvFile } from './lib/paths.mjs';
import { acquireLock } from './lib/lock.mjs';
import { APPROVED_DATABASES, assertCleanShellEnvironment, verifyLiveDatabase } from './lib/safety.mjs';
import { PG_ROOT, destroyInstance } from './lib/pg-instance.mjs';
import { closeDb } from './lib/db.mjs';

assert.equal(process.argv[2], '--synthetic-only');
assertCleanShellEnvironment();
assert.ok(!Object.keys(process.env).some(k => /^(PG|DATABASE_|TENANT_SAFE_REPORTS_ENABLED)/.test(k)));
ensureDirs();
const lock = acquireLock('phase2c-synthetic');
let owned = false, pool, prisma;
try {
  assert.ok(!existsSync(PG_ROOT), 'requires an unused fixture directory');
  owned = true;
  const build = spawnSync(process.execPath, ['test/security/fixture/build.mjs'], {
    cwd: BACKEND_DIR, env: { PATH: process.env.PATH, HOME: process.env.HOME, SECFIX_LOCK_TOKEN: lock.token },
    stdio: ['ignore', 'inherit', 'inherit'], timeout: 600000,
  });
  assert.equal(build.status, 0);
  const pg = backendRequire('pg');
  const url = dbUrl(readEnvFile(), APPROVED_DATABASES.main);
  const db = await verifyLiveDatabase(pg, url, { requireMarker: true });
  const { phase2aModel, buildPhase2aFixture, cloneMany, pid, P2A_MARK } = await import("./lib/phase2a-fixture.mjs");
  const model = phase2aModel();
  await buildPhase2aFixture(model);
  const { PrismaClient, Prisma } = backendRequire('@prisma/client');
  const { PrismaPg } = backendRequire('@prisma/adapter-pg');
  pool = new pg.Pool({ connectionString: url, max: 3 });
  const plansOnly = process.argv[3] === '--plans-only';
  const statements = [];
  prisma = new PrismaClient({ adapter: new PrismaPg(pool), log: plansOnly ? [{ emit: 'event', level: 'query' }] : [] });
  if (plansOnly) prisma.$on('query', e => {
    if (/^\s*(SELECT|WITH)\s/i.test(e.query) && e.query.includes('"financial_records"')) statements.push(e);
  });
  const dist = name => backendRequire(join(BACKEND_DIR, 'dist/src', name));
  const { ReportsService } = dist('reports/reports.service');
  const { PlatformFinancialReviewService } = dist('finance/platform-financial-review.service');
  const { withRequestContext } = dist('saas/context/als');
  const reports = new ReportsService(prisma, { tenantSafeReportsEnabled: () => false });
  const review = new PlatformFinancialReviewService(prisma);
  const tenant = { id: model.T.R, status: 'ACTIVE' };
  const u = model.users.FIN;
  const caller = { id: u.id, tenantId: tenant.id, agencyId: model.AG[u.agency], role: u.role, agencyIsSystem: false };
  const group = { columnName: 'currency', isGrouped: true };
  const sum = { columnName: 'companyDisbursedAmount', isAggregated: true, aggregationType: 'SUM' };
  const filter = (fieldName, value) => ({ fieldName, operator: 'eq', value, valueType: 'string' });
  const sample = model.fin.filter(x => !x.deleted);
  const expected = {};
  let visible = 0;
  const account = row => {
    if (!['agree','agree-deleted-parent'].includes(row.cat)) return;
    visible++;
    expected[row.currency] = new Prisma.Decimal(expected[row.currency] ?? 0).plus(row.a);
  };
  sample.forEach(account);
  const initial = await review.review({ pageSize: 1 }, { id: model.users.CREATOR.id });
  const background = initial.counts.total - sample.length;
  const log = data => console.log('P2C ' + JSON.stringify(data));
  log({ node: process.version, pg: db.version, cpu: cpus()[0].model, memory: totalmem(), concurrency: 1, warmup: 1, seed: 'p2c-ordinal-v1' });
  let prior = sample.length;
  for (const size of plansOnly ? [10000] : [68, 10000, 100000]) {
    for (let i = prior; i < size; i += 400) {
      const batch = [];
      for (let j = i; j < Math.min(i + 400, size); j++) {
        const r = sample[j % sample.length];
        account(r);
        batch.push({ id: pid('p2c-' + j), payrollReference: 'P2C-' + j, entityId: r.ownerId,
          tenantId: r.stamp ? model.T[r.stamp] : null, currency: r.currency,
          companyDisbursedAmount: r.a, deductionAmount: r.c });
      }
      await cloneMany('financial_records', sample[0].id, batch);
    }
    prior = size;
    const reps = size === 100000 ? 3 : 20;
    async function measure(label, exec, check, n = reps) {
      statements.length = 0;
      const warm = await exec();
      check(warm);
      if (plansOnly) {
        // Only read-only statements issued by these fixture calls. Never
        // persist SQL text, bound values, filter expressions or identifiers.
        const metrics = [];
        for (const statement of statements) {
          assert.ok(!/\b(INSERT|UPDATE|DELETE|MERGE|ALTER|DROP|CALL|COPY)\b/i.test(statement.query));
          const result = await pool.query('EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON, TIMING OFF) ' + statement.query,
            JSON.parse(statement.params));
          const plan = result.rows[0]['QUERY PLAN'][0];
          const nodes = [];
          function walk(node) {
            if (node['Actual Loops']) nodes.push({
              type: node['Node Type'], loops: node['Actual Loops'], rowsPerLoop: node['Actual Rows'],
              sort: node['Sort Method'], sharedHits: node['Shared Hit Blocks'], tempWrites: node['Temp Written Blocks'],
            });
            for (const child of node.Plans ?? []) walk(child);
          }
          walk(plan.Plan);
          metrics.push({ ms: plan['Execution Time'], nodes });
        }
        assert.ok(metrics.length > 0, 'no financial query captured');
        log({ label, size, metrics });
        return warm;
      }
      const timings = [];
      for (let i = 0; i < n; i++) {
        const t = performance.now();
        const result = await exec();
        timings.push(performance.now() - t);
        check(result);
      }
      timings.sort((a,b) => a-b);
      const percentile = p => +timings[Math.ceil(n*p)-1].toFixed(2);
      log({ size, label, n, medianMs: percentile(.5), p95Ms: percentile(.95), rows: warm.rows.length,
        visible, rssMiB: Math.round(process.memoryUsage().rss / 1048576), errors: 0 });
      return warm;
    }
    for (const shape of ['first','deep','group','EUR']) {
      const report = { dataSource: 'finance', filters: [filter('description', P2A_MARK)], sorting: [],
        columns: shape === 'group' ? [group, sum] : shape === 'EUR' ? [sum] : [{ columnName: 'id' }] };
      if (shape === 'EUR') report.filters.push(filter('currency', 'EUR'));
      const opts = { page: shape === 'deep' ? Math.ceil(visible / 25) : 1, limit: 25 };
      const check = result => {
        if (shape === 'EUR' || shape === 'group') {
          assert.equal(result.total, shape === 'group' ? 3 : 1);
          assert.deepEqual(result.rows.map(r => r.currency ?? 'EUR'), shape === 'group' ? Object.keys(expected).sort() : ['EUR']);
          for (const row of result.rows) assert.ok(expected[row.currency ?? 'EUR'].equals(row.companyDisbursedAmount));
        } else {
          assert.equal(result.total, visible);
          assert.equal(result.rows.length, Math.min(25, visible - (opts.page - 1)*25));
        }
      };
      const a = await measure('default-' + shape, () => reports.executeReport(report, opts, caller), check);
      const b = await measure('direct-' + shape, () => withRequestContext({ tenant, requestId: 'p2c-bench' },
        () => reports.executeReportTenantSafe(report, opts, caller)), check);
      if (shape === 'first' || shape === 'deep') assert.deepEqual(a.rows.map(r => r.id), b.rows.map(r => r.id));
    }
    for (const [label, query] of Object.entries({ all: {}, conflicts: { classification: 'CONFLICT' }, tenant: { tenantId: tenant.id } })) {
      await measure('review-' + label, () => review.review({ ...query, pageSize: 25 }, { id: model.users.CREATOR.id }), r => {
        if (label === 'all') assert.equal(r.counts.total, size + background);
        if (label === 'conflicts') assert.ok(r.rows.every(x => x.classification === 'CONFLICT'));
        if (label === 'tenant') assert.ok(r.rows.every(x => [x.storedTenantId, x.derivedTenantId].includes(tenant.id)));
        assert.equal(r.rows.length, Math.min(25, r.counts.total));
      }, Math.min(5, reps));
    }
  }
} finally {
  try {
    await prisma?.$disconnect();
    await pool?.end();
    await closeDb();
  } finally {
    try { if (owned) destroyInstance(); } finally { lock.release(); }
  }
}
