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
  const joinsOnly = process.argv[3] === '--joins-only';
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
  // A deliberately skewed join, separate from the latency population.
  // Check true format caps on the data path. Bound writer samples to keep
  // resource use independent of the number of joined rows.
  if (joinsOnly) {
    const { REPORTS_EXPORT_MAX_ROWS, exportTruncationOf } = dist('reports/reports.service');
    const parent = model.emp.R0.id;
    const existing = model.docs.filter(d => d.ownerId === parent && !d.deleted);
    const extra = 10025;
    assert.equal(existing.length, 9);
    const total = extra + existing.length;
    await cloneMany('documents', existing[0].id, Array.from({ length: extra }, (_, i) => ({
      id: pid('p2c-child-' + i), documentNumber: 'P2CB-' + String(i).padStart(5, '0'),
    })));
    const doc = { columnName: 'docNumber', displayName: 'Document', isGrouped: true };
    const employee = { columnName: 'empId', displayName: 'Count', isAggregated: true, aggregationType: 'COUNT' };
    const report = { name: 'Fictional documents', dataSource: 'employees_documents',
      columns: [doc, employee], filters: [filter('empId', parent)], sorting: [{ columnName: 'docNumber', direction: 'ASC' }] };
    const read = (direct, limit, page = 1) => direct
      ? withRequestContext({ tenant, requestId: 'p2c-join' }, () =>
        reports.executeReportTenantSafe(report, { page, limit }, caller, limit))
      : reports.executeReport(report, { page, limit }, caller, limit);
    for (const cap of new Set(Object.values(REPORTS_EXPORT_MAX_ROWS))) {
      const timed = [];
      for (const direct of [false, true]) {
        const start = performance.now();
        const page = await read(direct, cap);
        const ms = Math.round(performance.now() - start);
        assert.equal(page.total, total);
        assert.equal(page.rows.length, cap);
        assert.ok(page.rows.every(r => Number(r.empId) === 1));
        assert.deepEqual(exportTruncationOf(page.rows.length, page.total), { returned: cap, total });
        const tail = await read(direct, cap, Math.ceil(total / cap));
        assert.equal(tail.rows.length, total % cap);
        const keys = [...page.rows, ...tail.rows].map(r => r.docNumber);
        assert.equal(new Set(keys).size, keys.length);
        timed.push({ ms, keys });
      }
      assert.deepEqual(timed[0].keys, timed[1].keys);
      log({ label: 'join-cap', cap, total, defaultMs: timed[0].ms, directMs: timed[1].ms });
    }
    const small = await read(true, 250);
    for (const format of ['Excel', 'Word', 'Pdf']) {
      const t = performance.now();
      const file = await reports['to' + format](report, small.columns, small.rows, 'en', undefined,
        exportTruncationOf(small.rows.length, small.total));
      assert.ok(file.buffer.length > 500);
      log({ label: 'bounded-' + format, rows: small.rows.length, total, bytes: file.buffer.length,
        ms: Math.round(performance.now() - t) });
    }
  }
  let prior = sample.length;
  for (const size of joinsOnly ? [] : plansOnly ? [10000] : [68, 10000, 100000]) {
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
    // REV-01 (doc 112): data reads vs audit writes. Every review call writes
    // one PLATFORM_FINANCIAL_REVIEW_READ entry before it returns (inside the
    // timed call); the tenant-scoped report calls write none.
    const auditCount = async () => Number((await pool.query(`SELECT count(*)::int AS n FROM platform_audit_logs
      WHERE action LIKE 'PLATFORM_FINANCIAL_REVIEW_%' OR action LIKE 'PLATFORM_FINANCE_REPORT_%'`)).rows[0].n);
    async function measure(label, exec, check, n = reps, callsPerExec = 1) {
      statements.length = 0;
      const audit0 = await auditCount();
      let execs = 0;
      const run = exec;
      exec = async () => { execs++; return run(); };
      const auditCheck = async () => {
        const auditRows = (await auditCount()) - audit0;
        const expectedAudit = label.startsWith('review-') || label.startsWith('parallel-') ? execs * callsPerExec : 0;
        assert.equal(auditRows, expectedAudit, `${label}: ${auditRows} audit entries for ${execs * callsPerExec} calls`);
        return { calls: execs * callsPerExec, auditRows };
      };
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
        if (label.startsWith('review-')) assert.equal(metrics.length, 1, 'one shared financial read');
        log({ label, size, metrics, audit: await auditCheck() });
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
        visible, rssMiB: Math.round(process.memoryUsage().rss / 1048576), errors: 0, audit: await auditCheck() });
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
    let first;
    const actor = { id: model.users.CREATOR.id };
    const queries = { all: {}, conflicts: { classification: 'CONFLICT' }, tenant: { tenantId: tenant.id },
      deep: { page: Math.ceil((size + background) / 25) } };
    for (const [label, query] of Object.entries(queries)) {
      const baseline = await measure('review-' + label, () => review.review({ ...query, pageSize: 25 }, actor), r => {
        if (label === 'all' || label === 'deep') assert.equal(r.counts.total, size + background);
        if (label === 'conflicts') {
          assert.equal(r.counts.total, first.counts.CONFLICT);
          assert.ok(r.rows.every(x => x.classification === 'CONFLICT'));
          assert.equal(r.byTenant.length, 0);
        }
        if (label === 'tenant') {
          assert.ok(r.rows.every(x => [x.storedTenantId, x.derivedTenantId].includes(tenant.id)));
          assert.ok(r.byTenant.every(t => t.tenantId === tenant.id));
        }
        if (label === 'deep') {
          assert.deepEqual(r.counts, first.counts);
          assert.deepEqual(r.totals, first.totals);
          assert.deepEqual(r.byTenant, first.byTenant);
          assert.ok(!r.rows.some(x => first.rows.some(y => x.id === y.id)));
        }
        const sums = r.totals.reduce((n, t) => n + t.attributed.count + t.conflict.count + t.unresolved.count, 0);
        assert.equal(sums, r.counts.total);
        assert.equal(r.rows.length, Math.min(25, r.counts.total - ((query.page ?? 1) - 1) * 25));
      }, 20);
      if (label === 'all') first = baseline;
      if (!plansOnly && size === 100000 && label === 'tenant') {
        // Three independent readers on the same pool. No UI or route overrides.
        await measure('parallel-3-tenant', async () => {
          const responses = await Promise.all(Array.from({ length: 3 }, () => review.review(query, actor)));
          for (const response of responses) assert.deepEqual(response, baseline);
          return responses[0];
        }, r => assert.deepEqual(r, baseline), 5, 3);
      }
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
