/**
 * Phase 2.63 — Workflow config tenant-scope isolation harness.
 *
 *   Phase 1.3 REV-043: updated to the approved tenant-authorization semantics —
 *   setup (fixture), cases 1 (BD-03/BD-05), 9/12/15/16 (BD-01: 403 GLOBAL_TEMPLATE_READ_ONLY), 19 (obsolete source check replaced).
 *   Each change is commented `Phase 1.3 REV-043` at the case.
 *
 *   1.  pilot off: createWorkflow returns row with tenantId=null (legacy)
 *   2.  pilot A: createWorkflow stamps tenantId=A
 *   3.  pilot A: createWorkflow(isDefault=true) flips only OWN-tenant
 *       defaults (B's default flag untouched)
 *   4.  listWorkflows pilot A: returns own + NULL-global (no B rows)
 *   5.  listWorkflows pilot B: returns own + NULL-global (no A rows)
 *   6.  getWorkflow pilot A: own workflow visible
 *   7.  getWorkflow pilot A: NULL-global template visible
 *   8.  getWorkflow pilot A: tenant B workflow → NotFound
 *   9.  updateWorkflow pilot A: NULL-global template → NotFound
 *  10.  updateWorkflow pilot A: tenant B workflow → NotFound
 *  11.  updateWorkflow pilot A: own workflow → success
 *  12.  deleteWorkflow pilot A: NULL-global template → NotFound
 *  13.  archiveWorkflow pilot A: tenant B → NotFound
 *  14.  addStage pilot A: tenant B parent → NotFound + no row inserted
 *  15.  updateStage pilot A: stage in NULL-global → NotFound (template stays untouched)
 *  16.  deleteStage pilot A: stage in NULL-global → NotFound
 *  17.  addAccessUser pilot A: tenant B parent → NotFound
 *  18.  concurrent ALS frames remain isolated for updateWorkflow
 *  19.  source-level: workflowReadWhere / workflowMutateWhere / findMutableWorkflowOrFail
 *       defined; workflowMutateWhere wired into update/archive/delete entry points;
 *       createWorkflow.create spreads tenantData()
 */
/* eslint-disable no-console */
import { promises as fs } from 'fs';
import path from 'path';
import { Client } from 'pg';
import { autoLoadEnv, formatDatabaseUrlMissingMessage } from './../phase1/reconciliation/lib/env';
import { classifyRuntimeEnv, isStagingClassification } from '../../../src/saas/tenancy/env-safety';
import { PrismaService } from '../../../src/prisma/prisma.service';
import { TenantPrismaService } from '../../../src/saas/prisma/tenant-prisma.service';
import { PilotPrismaAccessor } from '../../../src/saas/prisma/pilot-prisma.accessor';
import { FeatureFlagsService } from '../../../src/saas/feature-flags/feature-flags.service';
import { WorkflowService } from '../../../src/pipeline/pipeline.service';
import { TenantAuditLogService } from '../../../src/saas/audit/tenant-audit-log.service';
import { TenantContext, withRequestContext, newRequestId } from '../../../src/saas/context/als';
import { asWorkflowPrincipal, tenantPrincipal, platformPrincipal } from './lib/workflow-harness';

autoLoadEnv(__filename);

const OUT_DIR = path.resolve(__dirname, '..', '..', '..', 'reports', 'saas', 'phase2');
const SVC_SRC = path.resolve(__dirname, '..', '..', '..', 'src', 'pipeline', 'pipeline.service.ts');
// Phase 1.3 REV-043 (fixture error): the global template below comes from the
// Phase 2.61 fixture extension. The harness assumed an earlier pipeline
// harness had applied it to the same database; on a fresh fixture it was
// missing. Setup now applies it itself (idempotent, ON CONFLICT DO NOTHING).
const PIPELINE_FIXTURE = path.resolve(__dirname, '__fixture__', 'phase261-pipeline-extension.sql');

// NULL-tenant "global template" workflow seed (pre-existing from Phase 2.61
// fixture extension — id 00000000-0000-0000-0000-000000000001 with stages
// 011/022 and `tenantId IS NULL`).
const GLOBAL_WF_ID = '00000000-0000-0000-0000-000000000001';
const GLOBAL_STAGE_ID = '00000000-0000-0000-0000-000000000011';

interface CaseResult { name: string; ok: boolean; detail: string; }

function getDatabaseUrl(): string {
  const arg = process.argv.find((a) => a.startsWith('--db='))?.slice(5);
  return arg ?? process.env.DATABASE_URL ?? (() => { throw new Error(formatDatabaseUrlMissingMessage()); })();
}
function pgClient(url: string): Client {
  return new Client({ connectionString: url, ssl: /127\.0\.0\.1|localhost/.test(url) ? false : { rejectUnauthorized: false } });
}
async function withFlags<T>(env: Record<string, string | undefined>, fn: () => Promise<T> | T): Promise<T> {
  const prev = { ...process.env };
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  try { return await fn(); } finally { process.env = prev; }
}
function makeService(prisma: PrismaService, pilot: PilotPrismaAccessor, ff: FeatureFlagsService): WorkflowService {
  return new WorkflowService(prisma, pilot, new TenantAuditLogService(prisma, ff));
}
function attach(tid: string, slug: string) {
  TenantContext.attach({ id: tid, slug, name: slug.toUpperCase(), status: 'ACTIVE', region: 'eu' });
}
function msg(err: any): string { return (err?.message ?? '') + ' ' + JSON.stringify(err?.response ?? ''); }
// Phase 1.3 REV-043 (BD-01, `28` §6 B3): a tenant's change to a NULL-tenant
// global template is refused with 403 WORKFLOW.GLOBAL_TEMPLATE_READ_ONLY
// (global templates are platform configuration: only PlatformAdmin authority
// may change them). The pilot-era harness expected the refusal as a 404
// WORKFLOW.NOT_FOUND. The refusal itself is unchanged; only its code differs.
// Cases 9/12/15/16 now expect that code AND verify the template is untouched
// (stronger than before). BD-06 (shared-template semantics) stays pending:
// the template remains readable (cases 4, 5, 7).
const GLOBAL_READ_ONLY = /WORKFLOW\.GLOBAL_TEMPLATE_READ_ONLY/;
interface GlobalSnap { wf: string; stage: string; }
async function snapGlobal(url: string): Promise<GlobalSnap> {
  const c = pgClient(url); await c.connect();
  try {
    const w = await c.query(`SELECT name, description, status, "deletedAt", "tenantId" FROM workflows WHERE id = $1`, [GLOBAL_WF_ID]);
    const st = await c.query(`SELECT name, description, "order", "isActive", "workflowId" FROM workflow_stages WHERE id = $1`, [GLOBAL_STAGE_ID]);
    return { wf: JSON.stringify(w.rows[0] ?? null), stage: JSON.stringify(st.rows[0] ?? null) };
  } finally { await c.end(); }
}

interface Seed { tA: string; tB: string; wfA: string; wfB: string; stageA: string; stageB: string; }

async function setupSeed(url: string): Promise<Seed> {
  const c = pgClient(url); await c.connect();
  try {
    await c.query(await fs.readFile(PIPELINE_FIXTURE, 'utf8'));
    const ts = await c.query<{ id: string }>(
      `SELECT t.id FROM tenants t WHERE EXISTS (SELECT 1 FROM employees e WHERE e."tenantId" = t.id::text) ORDER BY t.name`);
    const tA = ts.rows[0].id, tB = ts.rows[1].id;
    // Clean prior harness rows for idempotency.
    await c.query(`DELETE FROM workflow_stages WHERE id IN ('00000000-0000-0000-0000-0000000063a1','00000000-0000-0000-0000-0000000063b1')`);
    await c.query(`DELETE FROM workflows WHERE id IN ('00000000-0000-0000-0000-00000000063A','00000000-0000-0000-0000-00000000063B')`);
    await c.query(`
      INSERT INTO workflows (id, name, description, "isDefault", "isPublic", color, status, "tenantId", "createdAt", "updatedAt")
      VALUES
        ('00000000-0000-0000-0000-00000000063A', 'WF-tenantA-63', 'fixture', true,  true, '#111111', 'ACTIVE', $1, now(), now()),
        ('00000000-0000-0000-0000-00000000063B', 'WF-tenantB-63', 'fixture', true,  true, '#222222', 'ACTIVE', $2, now(), now())
      ON CONFLICT (id) DO NOTHING
    `, [tA, tB]);
    await c.query(`
      INSERT INTO workflow_stages (id, "workflowId", name, "order", color, "isActive", "createdAt", "updatedAt")
      VALUES
        ('00000000-0000-0000-0000-0000000063a1', '00000000-0000-0000-0000-00000000063A', 'sA1', 1, '#888', true, now(), now()),
        ('00000000-0000-0000-0000-0000000063b1', '00000000-0000-0000-0000-00000000063B', 'sB1', 1, '#888', true, now(), now())
      ON CONFLICT (id) DO NOTHING
    `);
    return {
      tA, tB,
      wfA: '00000000-0000-0000-0000-00000000063A',
      wfB: '00000000-0000-0000-0000-00000000063B',
      stageA: '00000000-0000-0000-0000-0000000063a1',
      stageB: '00000000-0000-0000-0000-0000000063b1',
    };
  } finally { await c.end(); }
}

const PILOT = { TENANT_PRISMA_PILOT_ENABLED: 'true', TENANT_PRISMA_PILOT_MODULES: 'pipeline' };

async function main(): Promise<void> {
  const url = getDatabaseUrl();
  const env = classifyRuntimeEnv();
  if (!isStagingClassification(env.classification)) {
    console.error(`[workflow-config-isolation] refusing on classification=${env.classification}`);
    process.exit(3);
  }
  const seed = await setupSeed(url);
  const { tA, tB, wfA, wfB, stageA, stageB } = seed;
  const out: CaseResult[] = [];

  // 1 — pilot off: createWorkflow
  // Phase 1.3 REV-043 (BD-03, BD-05): was "pilot off, no principal ⇒ row
  // with tenantId=null". A create now needs an explicit session tenant:
  //   (a) no principal ⇒ 403 TENANT.MUTATION_TENANT_REQUIRED, no row written
  //       (BD-03 / BD-05; this is what aborted the harness before REV-043);
  //   (b) tenant-A principal, pilot off ⇒ stamped tenantId=A (BD-03/BD-05:
  //       the pilot flag no longer decides the stamp);
  //   (c) the original assertion (tenantId=null) is kept for the only caller
  //       that still produces it: a PlatformAdmin principal (BD-01) with no
  //       selected tenant creates a global template — the EXISTING semantics
  //       recorded in `31` §2; BD-06 is pending and this does not decide it.
  const principalA = await tenantPrincipal(url, tA);
  const platform = await platformPrincipal(url);
  await withFlags({ TENANT_PRISMA_PILOT_ENABLED: 'false' }, async () => {
    const prisma = new PrismaService(); const ff = new FeatureFlagsService();
    const pilot = new PilotPrismaAccessor(prisma, new TenantPrismaService(prisma, ff), ff);
    const svc = makeService(prisma, pilot, ff);
    try {
      const nameNone = `wf-off-none-${Date.now()}`;
      let refused = '';
      try { await svc.createWorkflow({ name: nameNone } as any, undefined); refused = 'CREATED'; }
      catch (err: any) { refused = /TENANT\.MUTATION_TENANT_REQUIRED/.test(msg(err)) ? 'MUTATION_TENANT_REQUIRED' : `other:${msg(err).slice(0, 80)}`; }
      const leaked = await prisma.workflow.count({ where: { name: nameNone } });
      const wA: any = await asWorkflowPrincipal(principalA, () => svc.createWorkflow({ name: `wf-off-A-${Date.now()}` } as any, undefined));
      const wP: any = await asWorkflowPrincipal(platform, () => svc.createWorkflow({ name: `wf-off-platform-${Date.now()}` } as any, undefined, null));
      out.push({ name: '1. pilot off: no principal refused (MUTATION_TENANT_REQUIRED, no row); tenant A principal stamps A; platform w/o tenant ⇒ tenantId=null (existing semantics, BD-06 pending)',
        ok: refused === 'MUTATION_TENANT_REQUIRED' && leaked === 0 && wA.tenantId === tA && wP.tenantId == null,
        detail: `noPrincipal=${refused} rows=${leaked} A.tenantId=${(wA.tenantId ?? 'null').slice(0, 8)} platform.tenantId=${wP.tenantId}` });
      await prisma.workflow.delete({ where: { id: wA.id } });
      await prisma.workflow.delete({ where: { id: wP.id } });
    } finally { await prisma.$disconnect(); }
  });

  // 2 — pilot A: createWorkflow stamps tenantId=A
  await withFlags(PILOT, async () => {
    const prisma = new PrismaService(); const ff = new FeatureFlagsService();
    const pilot = new PilotPrismaAccessor(prisma, new TenantPrismaService(prisma, ff), ff);
    const svc = makeService(prisma, pilot, ff);
    try {
      const w: any = await withRequestContext({ requestId: newRequestId() }, async () => {
        attach(tA, 'a'); return svc.createWorkflow({ name: `wf-pilotA-${Date.now()}` } as any, undefined);
      });
      out.push({ name: '2. pilot A: createWorkflow stamps tenantId=A',
        ok: w.tenantId === tA, detail: `tenantId=${(w.tenantId ?? '').slice(0,8)}` });
      await prisma.workflow.delete({ where: { id: w.id } });
    } finally { await prisma.$disconnect(); }
  });

  // 3 — pilot A: createWorkflow(isDefault=true) flips only OWN-tenant defaults
  await withFlags(PILOT, async () => {
    const prisma = new PrismaService(); const ff = new FeatureFlagsService();
    const pilot = new PilotPrismaAccessor(prisma, new TenantPrismaService(prisma, ff), ff);
    const svc = makeService(prisma, pilot, ff);
    try {
      // Make sure wfA + wfB are both isDefault=true to start
      await prisma.workflow.update({ where: { id: wfA }, data: { isDefault: true } });
      await prisma.workflow.update({ where: { id: wfB }, data: { isDefault: true } });
      const w: any = await withRequestContext({ requestId: newRequestId() }, async () => {
        attach(tA, 'a'); return svc.createWorkflow({ name: `wf-pilotA-dflt-${Date.now()}`, isDefault: true } as any, undefined);
      });
      const a = await prisma.workflow.findUnique({ where: { id: wfA } });
      const b = await prisma.workflow.findUnique({ where: { id: wfB } });
      const ok = a?.isDefault === false && b?.isDefault === true && w.isDefault === true;
      out.push({ name: '3. pilot A: createWorkflow(isDefault=true) flips ONLY own-tenant defaults',
        ok, detail: `A.isDefault=${a?.isDefault} B.isDefault=${b?.isDefault} new=${w.isDefault}` });
      await prisma.workflow.delete({ where: { id: w.id } });
    } finally { await prisma.$disconnect(); }
  });

  // 4 — listWorkflows pilot A: own + NULL-global only
  await withFlags(PILOT, async () => {
    const prisma = new PrismaService(); const ff = new FeatureFlagsService();
    const pilot = new PilotPrismaAccessor(prisma, new TenantPrismaService(prisma, ff), ff);
    const svc = makeService(prisma, pilot, ff);
    try {
      const list: any[] = await withRequestContext({ requestId: newRequestId() }, async () => {
        attach(tA, 'a'); return svc.listWorkflows(true);
      });
      const ids = list.map((w) => w.id);
      const hasA = ids.includes(wfA), hasB = ids.includes(wfB), hasGlobal = ids.includes(GLOBAL_WF_ID);
      out.push({ name: '4. listWorkflows pilot A: own + NULL-global only (no B rows)',
        ok: hasA && !hasB && hasGlobal, detail: `A=${hasA} B=${hasB} global=${hasGlobal}` });
    } finally { await prisma.$disconnect(); }
  });

  // 5 — listWorkflows pilot B: own + NULL-global only
  await withFlags(PILOT, async () => {
    const prisma = new PrismaService(); const ff = new FeatureFlagsService();
    const pilot = new PilotPrismaAccessor(prisma, new TenantPrismaService(prisma, ff), ff);
    const svc = makeService(prisma, pilot, ff);
    try {
      const list: any[] = await withRequestContext({ requestId: newRequestId() }, async () => {
        attach(tB, 'b'); return svc.listWorkflows(true);
      });
      const ids = list.map((w) => w.id);
      const hasA = ids.includes(wfA), hasB = ids.includes(wfB), hasGlobal = ids.includes(GLOBAL_WF_ID);
      out.push({ name: '5. listWorkflows pilot B: own + NULL-global only (no A rows)',
        ok: !hasA && hasB && hasGlobal, detail: `A=${hasA} B=${hasB} global=${hasGlobal}` });
    } finally { await prisma.$disconnect(); }
  });

  // 6 — getWorkflow pilot A: own workflow visible
  await withFlags(PILOT, async () => {
    const prisma = new PrismaService(); const ff = new FeatureFlagsService();
    const pilot = new PilotPrismaAccessor(prisma, new TenantPrismaService(prisma, ff), ff);
    const svc = makeService(prisma, pilot, ff);
    try {
      const w: any = await withRequestContext({ requestId: newRequestId() }, async () => {
        attach(tA, 'a'); return svc.getWorkflow(wfA);
      });
      out.push({ name: '6. getWorkflow pilot A: own workflow visible',
        ok: w?.id === wfA, detail: `id=${w?.id?.slice(0,8)}` });
    } finally { await prisma.$disconnect(); }
  });

  // 7 — getWorkflow pilot A: NULL-global template visible
  await withFlags(PILOT, async () => {
    const prisma = new PrismaService(); const ff = new FeatureFlagsService();
    const pilot = new PilotPrismaAccessor(prisma, new TenantPrismaService(prisma, ff), ff);
    const svc = makeService(prisma, pilot, ff);
    try {
      const w: any = await withRequestContext({ requestId: newRequestId() }, async () => {
        attach(tA, 'a'); return svc.getWorkflow(GLOBAL_WF_ID);
      });
      out.push({ name: '7. getWorkflow pilot A: NULL-global template visible',
        ok: w?.id === GLOBAL_WF_ID, detail: `id=${w?.id?.slice(0,8)}` });
    } finally { await prisma.$disconnect(); }
  });

  // 8 — getWorkflow pilot A: tenant B workflow → NotFound
  await withFlags(PILOT, async () => {
    const prisma = new PrismaService(); const ff = new FeatureFlagsService();
    const pilot = new PilotPrismaAccessor(prisma, new TenantPrismaService(prisma, ff), ff);
    const svc = makeService(prisma, pilot, ff);
    try {
      let threw = false;
      try {
        await withRequestContext({ requestId: newRequestId() }, async () => {
          attach(tA, 'a'); await svc.getWorkflow(wfB);
        });
      } catch (err: any) { threw = /WORKFLOW\.NOT_FOUND|Workflow not found/i.test(msg(err)); }
      out.push({ name: '8. getWorkflow pilot A: tenant B workflow → NotFound', ok: threw, detail: threw ? 'NotFound' : 'UNEXPECTED' });
    } finally { await prisma.$disconnect(); }
  });

  // 9 — updateWorkflow pilot A: NULL-global template → NotFound (refuses global mutation)
  await withFlags(PILOT, async () => {
    const prisma = new PrismaService(); const ff = new FeatureFlagsService();
    const pilot = new PilotPrismaAccessor(prisma, new TenantPrismaService(prisma, ff), ff);
    const svc = makeService(prisma, pilot, ff);
    try {
      // Phase 1.3 REV-043 (BD-01): was NotFound; now 403 GLOBAL_TEMPLATE_READ_ONLY + template untouched.
      const before = await snapGlobal(url);
      let threw = false; let got = 'no-error';
      try {
        await withRequestContext({ requestId: newRequestId() }, async () => {
          attach(tA, 'a'); await svc.updateWorkflow(GLOBAL_WF_ID, { description: 'hacked' } as any, 'actor');
        });
      } catch (err: any) { got = msg(err).slice(0, 120); threw = GLOBAL_READ_ONLY.test(msg(err)); }
      const untouched = JSON.stringify(await snapGlobal(url)) === JSON.stringify(before);
      out.push({ name: '9. updateWorkflow pilot A: NULL-global template refused (403 GLOBAL_TEMPLATE_READ_ONLY; was NotFound) and untouched',
        ok: threw && untouched, detail: threw ? `GLOBAL_TEMPLATE_READ_ONLY untouched=${untouched}` : `UNEXPECTED ${got}` });
    } finally { await prisma.$disconnect(); }
  });

  // 10 — updateWorkflow pilot A: tenant B workflow → NotFound
  await withFlags(PILOT, async () => {
    const prisma = new PrismaService(); const ff = new FeatureFlagsService();
    const pilot = new PilotPrismaAccessor(prisma, new TenantPrismaService(prisma, ff), ff);
    const svc = makeService(prisma, pilot, ff);
    try {
      let threw = false;
      try {
        await withRequestContext({ requestId: newRequestId() }, async () => {
          attach(tA, 'a'); await svc.updateWorkflow(wfB, { description: 'hacked' } as any, 'actor');
        });
      } catch (err: any) { threw = /WORKFLOW\.NOT_FOUND|Workflow not found/i.test(msg(err)); }
      out.push({ name: '10. updateWorkflow pilot A: tenant B workflow → NotFound', ok: threw, detail: threw ? 'NotFound' : 'UNEXPECTED' });
    } finally { await prisma.$disconnect(); }
  });

  // 11 — updateWorkflow pilot A: own workflow → success
  await withFlags(PILOT, async () => {
    const prisma = new PrismaService(); const ff = new FeatureFlagsService();
    const pilot = new PilotPrismaAccessor(prisma, new TenantPrismaService(prisma, ff), ff);
    const svc = makeService(prisma, pilot, ff);
    try {
      const w: any = await withRequestContext({ requestId: newRequestId() }, async () => {
        attach(tA, 'a'); return svc.updateWorkflow(wfA, { description: 'owned-update' } as any, undefined);
      });
      out.push({ name: '11. updateWorkflow pilot A: own workflow → success',
        ok: w?.description === 'owned-update', detail: `description=${w?.description}` });
    } finally { await prisma.$disconnect(); }
  });

  // 12 — deleteWorkflow pilot A: NULL-global → NotFound
  await withFlags(PILOT, async () => {
    const prisma = new PrismaService(); const ff = new FeatureFlagsService();
    const pilot = new PilotPrismaAccessor(prisma, new TenantPrismaService(prisma, ff), ff);
    const svc = makeService(prisma, pilot, ff);
    try {
      // Phase 1.3 REV-043 (BD-01): was NotFound; now 403 GLOBAL_TEMPLATE_READ_ONLY + template untouched.
      const before = await snapGlobal(url);
      let threw = false; let got = 'no-error';
      try {
        await withRequestContext({ requestId: newRequestId() }, async () => {
          attach(tA, 'a'); await svc.deleteWorkflow(GLOBAL_WF_ID, 'actor');
        });
      } catch (err: any) { got = msg(err).slice(0, 120); threw = GLOBAL_READ_ONLY.test(msg(err)); }
      const untouched = JSON.stringify(await snapGlobal(url)) === JSON.stringify(before);
      out.push({ name: '12. deleteWorkflow pilot A: NULL-global → 403 GLOBAL_TEMPLATE_READ_ONLY (was NotFound), untouched', ok: threw && untouched, detail: threw ? `GLOBAL_TEMPLATE_READ_ONLY untouched=${untouched}` : `UNEXPECTED ${got}` });
    } finally { await prisma.$disconnect(); }
  });

  // 13 — archiveWorkflow pilot A: tenant B → NotFound
  await withFlags(PILOT, async () => {
    const prisma = new PrismaService(); const ff = new FeatureFlagsService();
    const pilot = new PilotPrismaAccessor(prisma, new TenantPrismaService(prisma, ff), ff);
    const svc = makeService(prisma, pilot, ff);
    try {
      let threw = false;
      try {
        await withRequestContext({ requestId: newRequestId() }, async () => {
          attach(tA, 'a'); await svc.archiveWorkflow(wfB, 'actor');
        });
      } catch (err: any) { threw = /WORKFLOW\.NOT_FOUND|Workflow not found/i.test(msg(err)); }
      out.push({ name: '13. archiveWorkflow pilot A: tenant B → NotFound', ok: threw, detail: threw ? 'NotFound' : 'UNEXPECTED' });
    } finally { await prisma.$disconnect(); }
  });

  // 14 — addStage pilot A: tenant B parent → NotFound + no row inserted
  await withFlags(PILOT, async () => {
    const prisma = new PrismaService(); const ff = new FeatureFlagsService();
    const pilot = new PilotPrismaAccessor(prisma, new TenantPrismaService(prisma, ff), ff);
    const svc = makeService(prisma, pilot, ff);
    try {
      const c = pgClient(url); await c.connect();
      const before = await c.query<{ count: string }>(`SELECT COUNT(*)::text AS count FROM workflow_stages WHERE "workflowId" = $1`, [wfB]);
      let threw = false;
      try {
        await withRequestContext({ requestId: newRequestId() }, async () => {
          attach(tA, 'a'); await svc.addStage(wfB, { name: 'evil', order: 99 } as any, 'actor');
        });
      } catch (err: any) { threw = /WORKFLOW\.NOT_FOUND|Workflow not found/i.test(msg(err)); }
      const after = await c.query<{ count: string }>(`SELECT COUNT(*)::text AS count FROM workflow_stages WHERE "workflowId" = $1`, [wfB]);
      await c.end();
      out.push({ name: '14. addStage pilot A: tenant B parent → NotFound + no row inserted',
        ok: threw && before.rows[0].count === after.rows[0].count, detail: `threw=${threw} before=${before.rows[0].count} after=${after.rows[0].count}` });
    } finally { await prisma.$disconnect(); }
  });

  // 15 — updateStage pilot A: stage in NULL-global → NotFound
  await withFlags(PILOT, async () => {
    const prisma = new PrismaService(); const ff = new FeatureFlagsService();
    const pilot = new PilotPrismaAccessor(prisma, new TenantPrismaService(prisma, ff), ff);
    const svc = makeService(prisma, pilot, ff);
    try {
      // Phase 1.3 REV-043 (BD-01): was NotFound; now 403 GLOBAL_TEMPLATE_READ_ONLY + stage untouched.
      const before = await snapGlobal(url);
      let threw = false; let got = 'no-error';
      try {
        await withRequestContext({ requestId: newRequestId() }, async () => {
          attach(tA, 'a'); await svc.updateStage(GLOBAL_STAGE_ID, { description: 'mutated' } as any, 'actor');
        });
      } catch (err: any) { got = msg(err).slice(0, 120); threw = GLOBAL_READ_ONLY.test(msg(err)); }
      const untouched = JSON.stringify(await snapGlobal(url)) === JSON.stringify(before);
      out.push({ name: '15. updateStage pilot A: stage in NULL-global → 403 GLOBAL_TEMPLATE_READ_ONLY (was NotFound), template untouched', ok: threw && untouched, detail: threw ? `GLOBAL_TEMPLATE_READ_ONLY untouched=${untouched}` : `UNEXPECTED ${got}` });
    } finally { await prisma.$disconnect(); }
  });

  // 16 — deleteStage pilot A: stage in NULL-global → NotFound
  await withFlags(PILOT, async () => {
    const prisma = new PrismaService(); const ff = new FeatureFlagsService();
    const pilot = new PilotPrismaAccessor(prisma, new TenantPrismaService(prisma, ff), ff);
    const svc = makeService(prisma, pilot, ff);
    try {
      // Phase 1.3 REV-043 (BD-01): was NotFound; now 403 GLOBAL_TEMPLATE_READ_ONLY + stage untouched.
      const before = await snapGlobal(url);
      let threw = false; let got = 'no-error';
      try {
        await withRequestContext({ requestId: newRequestId() }, async () => {
          attach(tA, 'a'); await svc.deleteStage(GLOBAL_STAGE_ID, 'actor');
        });
      } catch (err: any) { got = msg(err).slice(0, 120); threw = GLOBAL_READ_ONLY.test(msg(err)); }
      const untouched = JSON.stringify(await snapGlobal(url)) === JSON.stringify(before);
      out.push({ name: '16. deleteStage pilot A: stage in NULL-global → 403 GLOBAL_TEMPLATE_READ_ONLY (was NotFound), template untouched', ok: threw && untouched, detail: threw ? `GLOBAL_TEMPLATE_READ_ONLY untouched=${untouched}` : `UNEXPECTED ${got}` });
    } finally { await prisma.$disconnect(); }
  });

  // 17 — addAccessUser pilot A: tenant B parent → NotFound
  await withFlags(PILOT, async () => {
    const prisma = new PrismaService(); const ff = new FeatureFlagsService();
    const pilot = new PilotPrismaAccessor(prisma, new TenantPrismaService(prisma, ff), ff);
    const svc = makeService(prisma, pilot, ff);
    try {
      let threw = false;
      try {
        await withRequestContext({ requestId: newRequestId() }, async () => {
          attach(tA, 'a'); await svc.addAccessUser(wfB, 'irrelevant', 'actor');
        });
      } catch (err: any) { threw = /WORKFLOW\.NOT_FOUND|Workflow not found/i.test(msg(err)); }
      out.push({ name: '17. addAccessUser pilot A: tenant B parent → NotFound', ok: threw, detail: threw ? 'NotFound' : 'UNEXPECTED' });
    } finally { await prisma.$disconnect(); }
  });

  // 18 — concurrent ALS frames remain isolated for updateWorkflow
  await withFlags(PILOT, async () => {
    const prisma = new PrismaService(); const ff = new FeatureFlagsService();
    const pilot = new PilotPrismaAccessor(prisma, new TenantPrismaService(prisma, ff), ff);
    const svc = makeService(prisma, pilot, ff);
    try {
      let aBlocked = false, bBlocked = false;
      await Promise.all([
        (async () => {
          try {
            await withRequestContext({ requestId: newRequestId() }, async () => {
              attach(tA, 'a'); await svc.updateWorkflow(wfB, { description: 'cross-A→B' } as any, 'actor');
            });
          } catch (err: any) { aBlocked = /WORKFLOW\.NOT_FOUND/i.test(msg(err)); }
        })(),
        (async () => {
          try {
            await withRequestContext({ requestId: newRequestId() }, async () => {
              attach(tB, 'b'); await svc.updateWorkflow(wfA, { description: 'cross-B→A' } as any, 'actor');
            });
          } catch (err: any) { bBlocked = /WORKFLOW\.NOT_FOUND/i.test(msg(err)); }
        })(),
      ]);
      out.push({ name: '18. concurrent ALS frames remain isolated for updateWorkflow',
        ok: aBlocked && bBlocked, detail: `A.blocked=${aBlocked} B.blocked=${bBlocked}` });
    } finally { await prisma.$disconnect(); }
  });

  // 19 — source-level meta-assertions
  const svcSrc = await fs.readFile(SVC_SRC, 'utf8');
  const stripped = svcSrc.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
  const hasReadWhere     = /private\s+workflowReadWhere\s*\(/.test(stripped);
  const hasMutWhere      = /private\s+workflowMutateWhere\s*\(/.test(stripped);
  const hasMutOrFail     = /private\s+async\s+findMutableWorkflowOrFail\s*\(/.test(stripped);
  // updateWorkflow / archiveWorkflow / deleteWorkflow / addStage / reorderStages
  // / addAccessUser / removeAccessUser must each call findMutableWorkflowOrFail.
  const gatedMethods = ['updateWorkflow', 'archiveWorkflow', 'deleteWorkflow',
    'addStage', 'reorderStages', 'addAccessUser', 'removeAccessUser'];
  const gatedOk = gatedMethods.every((m) => {
    const re = new RegExp(`async\\s+${m}\\s*\\([^)]*\\)\\s*\\{[\\s\\S]{0,400}?findMutableWorkflowOrFail`);
    return re.test(stripped);
  });
  // createWorkflow.create() must stamp the tenant
  // Phase 1.3 REV-043 (obsolete source check, replaced — BD-03/BD-05): was
  // "createWorkflow.create spreads tenantData()". Since Phase 1.2 (B2) the
  // tenant is decided by `mutationTenant()` (session tenant; no tenant and no
  // platform authority ⇒ requireMutationTenant ⇒ 403) and spread as
  // `tenantStamp`. Equivalent check of the current mechanism: the create
  // block spreads `tenantStamp`, which is built from `targetTenant =
  // this.mutationTenant(…)`, and `mutationTenant` calls requireMutationTenant.
  // Case 1 verifies the behaviour.
  const createBlock = stripped.match(/this\.prisma\.workflow\.create\(\{[\s\S]+?\n\s*\}\);/);
  const createSpreadsStamp = !!(createBlock && /\.\.\.tenantStamp\b/.test(createBlock[0]));
  const createFn = stripped.match(/async\s+createWorkflow\s*\([\s\S]*?this\.prisma\.workflow\.create\(/);
  const stampFromMutationTenant = !!(createFn
    && /const\s+targetTenant\s*=\s*this\.mutationTenant\(/.test(createFn[0])
    && /const\s+tenantStamp[^=]*=\s*targetTenant\s*\?\s*\{\s*tenantId:\s*targetTenant\s*\}/.test(createFn[0]));
  const mutationTenantFn = stripped.match(/private\s+mutationTenant\s*\([\s\S]*?\n  \}/);
  const requiresTenant = !!(mutationTenantFn && /requireMutationTenant\(/.test(mutationTenantFn[0]));
  const createStamped = createSpreadsStamp && stampFromMutationTenant && requiresTenant;
  const ok19 = hasReadWhere && hasMutWhere && hasMutOrFail && gatedOk && createStamped;
  out.push({ name: '19. source-level: helpers defined + wired into update/archive/delete/stage routes + createWorkflow stamps the mutation tenant (was: tenantData())',
    ok: ok19,
    detail: `readWhere=${hasReadWhere} mutWhere=${hasMutWhere} mutOrFail=${hasMutOrFail} gated=${gatedOk} createStamped=${createStamped} (spread=${createSpreadsStamp} fromMutationTenant=${stampFromMutationTenant} requireMutationTenant=${requiresTenant})` });

  await fs.mkdir(OUT_DIR, { recursive: true });
  const passed = out.filter((c) => c.ok).length;
  const total = out.length;
  await fs.writeFile(path.join(OUT_DIR, 'workflow-config-isolation.json'),
    JSON.stringify({ passed, total, cases: out }, null, 2));
  const md = [
    `# Phase 2.63 — workflow config tenant-scope isolation`, ``,
    `**${passed}/${total} PASS**`, ``,
    ...out.map((c) => `- ${c.ok ? 'PASS' : 'FAIL'} — ${c.name} — ${c.detail}`), ``,
  ].join('\n');
  await fs.writeFile(path.join(OUT_DIR, 'workflow-config-isolation.md'), md);
  console.log(`[workflow-config-isolation] ${passed}/${total} PASS`);
  process.exit(passed === total ? 0 : 1);
}

main().catch((err) => { console.error(err); process.exit(2); });
