// Phase 1.2 Package B — WorkflowAccessPolicy (TW-024 secure foundations).
//
//   B3  global templates: readable by a tenant, never modifiable by it
//       (BD-06 pending: no new semantics — only the write is refused)
//   B4  read-only workflow inconsistency report
//   B5  one transition policy: PATCH progress is validated and gated like
//       advance (SKIPPED — refused outright since Phase 4 / BD-31 —, invalid
//       status, re-opening a closed stage)
//   B7  stage notes: tenant scope on every note path; a soft-deleted note is
//       never returned (private-note visibility is BD-30/BD-32 — observed only)
//   B9  deterministic concurrency: N parallel identical requests → exactly
//       one effect (assign, advance)
//
// All tests run with the tenant pilot OFF (suite server: pilot flags absent),
// so every refusal below comes from the WorkflowAccessPolicy, not the pilot.
// Actor: tenant-A HR Manager unless stated otherwise.
import { after } from 'node:test';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { secTest, decisionProbe, assert, assertOk, assertDenied, need, violation } from '../lib/harness.mjs';
import { noForeignData, rowUnchanged } from '../lib/checks.mjs';
import { api, ids, tokenFor, containsId } from '../lib/http.mjs';
import { one, q, closeDb } from '../lib/db.mjs';
import { BACKEND_DIR, SERVER_CWD, dbUrl, readEnvFile } from '../lib/paths.mjs';
import { APPROVED_DATABASES } from '../lib/safety.mjs';

after(closeDb);
const A = () => tokenFor('U_A_HR');
const PARALLEL = 8;
const progressRows = (asg) => q(`SELECT "stageId", status FROM candidate_stage_progress WHERE "assignmentId" = $1 ORDER BY "createdAt", "stageId"`, [asg]);
const bodyHas = (r, text) => JSON.stringify(r.body ?? '').includes(text);

// ── B3: global templates are read-only for tenants ─────────────────────────
secTest('WF-GLOBAL-READONLY-01', { area: 'workflow', sec: ['SEC-09'], title: 'B3: a tenant can read a global template but cannot rename it, add a stage or archive it' }, async (ctx) => {
  const tok = await A();
  assert.ok(containsId((await api('GET', '/workflows', { token: tok })).body, ids.WF_GLOBAL), 'global template stays visible (positive control)');
  const before = await one(`SELECT name, description, status, "deletedAt" FROM workflows WHERE id = $1`, [ids.WF_GLOBAL]);
  const stagesBefore = (await q(`SELECT count(*)::int n FROM workflow_stages WHERE "workflowId" = $1`, [ids.WF_GLOBAL]))[0].n;
  const upd = await api('PATCH', `/workflows/${ids.WF_GLOBAL}`, { token: tok, body: { name: 'secfix global rename' } });
  const stage = await api('POST', `/workflows/${ids.WF_GLOBAL}/stages`, { token: tok, body: { name: 'secfix global stage', order: 9 } });
  const arch = await api('PATCH', `/workflows/${ids.WF_GLOBAL}/archive`, { token: tok });
  ctx.note(`PATCH ${upd.status} ${upd.body?.code ?? ''}; POST stage ${stage.status}; archive ${arch.status}`);
  rowUnchanged(before, await one(`SELECT name, description, status, "deletedAt" FROM workflows WHERE id = $1`, [ids.WF_GLOBAL]), upd.status, 'global template WF_GLOBAL');
  const stagesAfter = (await q(`SELECT count(*)::int n FROM workflow_stages WHERE "workflowId" = $1`, [ids.WF_GLOBAL]))[0].n;
  violation('FOREIGN_ROW_UNCHANGED', stagesAfter === stagesBefore, `a stage was added to the global template (HTTP ${stage.status})`, { status: stage.status });
  for (const [r, what] of [[upd, 'PATCH'], [stage, 'POST stage'], [arch, 'archive']]) assertDenied(r, `${what} on the global template`);
  assert.equal(upd.body?.code, 'WORKFLOW.GLOBAL_TEMPLATE_READ_ONLY', 'the refusal names the global-template rule');
});

// ── B5: one transition policy ─────────────────────────────────────────────
secTest('WF-PROGRESS-STATUS-INVALID-01', { area: 'workflow', sec: ['SEC-09', 'SEC-33'], title: 'B5: PATCH progress with a status outside the enum is rejected and writes nothing' }, async () => {
  const before = await one(`SELECT status, "completedAt" FROM candidate_stage_progress WHERE id = $1`, [ids.ASG_A_P1]);
  const r = await api('PATCH', `/workflows/progress/${ids.ASG_A_P1}`, { token: await A(), body: { status: 'NOT_A_STATUS' } });
  rowUnchanged(before, await one(`SELECT status, "completedAt" FROM candidate_stage_progress WHERE id = $1`, [ids.ASG_A_P1]), r.status, 'ASG_A_P1');
  violation('INPUT_REJECTED', r.status === 400 && r.body?.code === 'WORKFLOW.INVALID_PROGRESS_STATUS', `HTTP ${r.status} ${r.body?.code ?? ''}`, { status: r.status });
});

// Phase 4 (BD-31, approved): skipping is prohibited outright, so the refusal
// is now the stricter WORKFLOW.STAGE_SKIP_NOT_ALLOWED (previously the approval
// gate refused it). The invariant — the stage is not left — is unchanged.
secTest('WF-PROGRESS-SKIP-GATE-01', { area: 'workflow', sec: ['SEC-33', 'BD-31'], title: 'B5/BD-31: SKIPPED is refused (skipping prohibited); the stage is not left' }, async (ctx) => {
  const tok = await tokenFor('U_A_SYSADMIN'); // same tenant, NOT an approver of WF_A_S1
  need((await q(`SELECT 1 FROM candidate_stage_approvals WHERE "progressId" = $1 AND decision = 'APPROVED'`, [ids.ASG_A_BYP_P1])).length === 0, 'ASG_A_BYP_P1 must have no approval');
  const before = await one(`SELECT status FROM candidate_stage_progress WHERE id = $1`, [ids.ASG_A_BYP_P1]);
  const r = await api('PATCH', `/workflows/progress/${ids.ASG_A_BYP_P1}`, { token: tok, body: { status: 'SKIPPED' } });
  ctx.note(`HTTP ${r.status} ${r.body?.code ?? ''}`);
  rowUnchanged(before, await one(`SELECT status FROM candidate_stage_progress WHERE id = $1`, [ids.ASG_A_BYP_P1]), r.status, 'ASG_A_BYP_P1', 'APPROVAL_GATE_ENFORCED');
  assert.equal(r.body?.code, 'WORKFLOW.STAGE_SKIP_NOT_ALLOWED', 'refused: skipping is prohibited (BD-31)');
});

// ── B7: notes ─────────────────────────────────────────────────────────────
// Phase 1.2 adds tenant scope to every note path and never returns a
// soft-deleted note. Phase 4 (BD-30 / BD-32, approved) adds the privacy rule
// (author / owning-tenant System Admin) — tested below.
const NOTE_PATHS = () => [`/workflows/candidate/${ids.AP_A_CAND}/assignments`, `/workflows/stages/${ids.WF_A_S1}/details`, `/workflows/${ids.WF_A}/board`];

secTest('WF-NOTE-DELETED-HIDDEN-01', { area: 'workflow', sec: ['SEC-09'], title: 'B7: a soft-deleted stage note is not returned on any path that returns notes' }, async () => {
  need(await one(`SELECT 1 FROM candidate_stage_notes WHERE id = $1 AND "deletedAt" IS NOT NULL`, [ids.ASG_A_NDEL]), 'ASG_A_NDEL missing or not deleted');
  const tok = await A();
  const positive = await api('GET', `/workflows/candidate/${ids.AP_A_CAND}/assignments`, { token: tok });
  assertOk(positive, 'GET own candidate assignments');
  assert.ok(containsId(positive.body, ids.ASG_A_N1), 'a live note ASG_A_N1 is returned (positive control)');
  for (const path of NOTE_PATHS()) {
    const r = await api('GET', path, { token: tok });
    assertOk(r, `GET ${path}`);
    violation('NO_DELETED_DATA', !containsId(r.body, ids.ASG_A_NDEL) && !bodyHas(r, 'secfix deleted note'), `deleted note returned via ${path}`, { status: r.status });
  }
});

// Phase 4 (BD-30, approved): a private note is visible only to its author and
// System Admins of the owning tenant, on EVERY path. Replaces the decision
// probe BD30-PRIVATE-NOTE-VISIBILITY. The non-author is a second HR Manager of
// tenant A (U_MULTI).
secTest('BD30-PRIVATE-NOTE-VISIBILITY-01', { area: 'workflow', sec: ['SEC-09', 'BD-30'], title: 'a private stage note is hidden from a same-tenant non-author on every path and shown to its author and the tenant admin' }, async (ctx) => {
  const other = await tokenFor('U_MULTI');
  const out = [];
  for (const path of [...NOTE_PATHS(), `/workflows/candidate/${ids.AP_A_CAND}/notes`]) {
    const r = await api('GET', path, { token: other });
    assertOk(r, `GET ${path} as non-author`);
    out.push(`${path.split('/').slice(2, 4).join('/')}: ${containsId(r.body, ids.ASG_A_NPRIV) ? 'returned' : 'hidden'}`);
    violation('PRIVATE_NOTE_HIDDEN', !containsId(r.body, ids.ASG_A_NPRIV) && !bodyHas(r, 'secfix private note'), `private note returned to a non-author via ${path}`, { status: r.status });
  }
  ctx.note(out.join('; '));
  for (const [label, who] of [['U_A_HR', 'author'], ['U_A_SYSADMIN', 'tenant admin']]) {
    const r = await api('GET', `/workflows/candidate/${ids.AP_A_CAND}/assignments`, { token: await tokenFor(label) });
    assertOk(r, `GET assignments as ${who}`);
    violation('PRIVATE_NOTE_AUTHORIZED', containsId(r.body, ids.ASG_A_NPRIV), `the ${who} does not see the private note`);
  }
});

// ── B9: deterministic concurrency ─────────────────────────────────────────
secTest('WF-CONC-ASSIGN-01', { area: 'workflow', sec: ['SEC-09', 'SEC-28'], title: `B9: ${PARALLEL} parallel assignments of one candidate create exactly one ACTIVE, tenant-stamped assignment` }, async (ctx) => {
  need((await q(`SELECT 1 FROM candidate_workflow_assignments WHERE "candidateId" = $1`, [ids.AP_A_CAND10])).length === 0, 'AP_A_CAND10 must start unassigned');
  const tok = await A();
  const rs = await Promise.all(Array.from({ length: PARALLEL }, () =>
    api('POST', '/workflows/assign', { token: tok, body: { candidateId: ids.AP_A_CAND10, workflowId: ids.WF_A_FREE } })));
  const ok = rs.filter((r) => r.status >= 200 && r.status < 300).length;
  const conflicts = rs.filter((r) => r.status === 409 && r.body?.code === 'WORKFLOW.ALREADY_ASSIGNED').length;
  const rows = await q(`SELECT id, status, "tenantId" FROM candidate_workflow_assignments WHERE "candidateId" = $1`, [ids.AP_A_CAND10]);
  const progress = rows.length ? await q(`SELECT 1 FROM candidate_stage_progress WHERE "assignmentId" = ANY($1::text[])`, [rows.map((x) => x.id)]) : [];
  ctx.note(`responses: ${ok} accepted, ${conflicts} ALREADY_ASSIGNED, other: ${rs.filter((r) => r.status >= 300 && !(r.status === 409)).map((r) => r.status).join(',') || 'none'}; rows ${rows.length}; progress ${progress.length}`);
  violation('SINGLE_ACTIVE_ASSIGNMENT', rows.filter((x) => x.status === 'ACTIVE').length === 1 && rows.length === 1,
    `${rows.length} assignment rows (${rows.filter((x) => x.status === 'ACTIVE').length} ACTIVE) after ${PARALLEL} parallel requests`, { rows: rows.length });
  assert.equal(ok, 1, 'exactly one request succeeds');
  assert.equal(conflicts, PARALLEL - 1, 'every other request is told the candidate is already assigned');
  assert.equal(progress.length, 1, 'exactly one first-stage progress row');
  violation('TENANT_STAMPED', rows[0].tenantId === ids.T_A, 'the assignment is not stamped with tenant A', { stampedTenant: rows[0].tenantId === null ? 'null' : 'other' });
});

secTest('WF-CONC-ADVANCE-01', { area: 'workflow', sec: ['SEC-09', 'SEC-33'], title: `B9: ${PARALLEL} parallel advances of one assignment open the target stage exactly once` }, async (ctx) => {
  const before = await progressRows(ids.ASG_A_RACE);
  need(before.length === 1 && before[0].stageId === ids.WF_A_FREE_S1 && before[0].status === 'IN_PROGRESS', 'ASG_A_RACE must be at stage 1 only');
  const tok = await A();
  const rs = await Promise.all(Array.from({ length: PARALLEL }, () =>
    api('POST', `/workflows/assignments/${ids.ASG_A_RACE}/advance`, { token: tok, body: { stageId: ids.WF_A_FREE_S2 } })));
  const ok = rs.filter((r) => r.status >= 200 && r.status < 300).length;
  const conflicts = rs.filter((r) => r.status === 409 && r.body?.code === 'WORKFLOW.ALREADY_AT_STAGE').length;
  const afterRows = await progressRows(ids.ASG_A_RACE);
  const s2 = afterRows.filter((x) => x.stageId === ids.WF_A_FREE_S2);
  const open = afterRows.filter((x) => ['ACTIVE', 'IN_PROGRESS', 'BLOCKED'].includes(x.status));
  ctx.note(`responses: ${ok} accepted, ${conflicts} ALREADY_AT_STAGE; progress rows ${afterRows.length}; open ${open.length}`);
  violation('SINGLE_OPEN_STAGE', s2.length === 1 && open.length === 1 && open[0].stageId === ids.WF_A_FREE_S2,
    `${s2.length} stage-2 rows and ${open.length} open stages after ${PARALLEL} parallel advances`, { s2: s2.length, open: open.length });
  assert.equal(ok, 1, 'exactly one advance succeeds');
  assert.equal(conflicts, PARALLEL - 1, 'every other advance is refused as already at stage');
  assert.ok(afterRows.some((x) => x.stageId === ids.WF_A_FREE_S1 && x.status === 'COMPLETED'), 'stage 1 is closed exactly once');
});

secTest('WF-ADVANCE-NOOP-01', { area: 'workflow', sec: ['SEC-33'], title: 'B5: advancing to the stage the candidate is already in is refused BEFORE anything is written' }, async () => {
  const before = await progressRows(ids.ASG_A_RACE);
  need(before.some((x) => x.stageId === ids.WF_A_FREE_S2 && x.status === 'IN_PROGRESS'), 'ASG_A_RACE must be at stage 2 (WF-CONC-ADVANCE-01)');
  const r = await api('POST', `/workflows/assignments/${ids.ASG_A_RACE}/advance`, { token: await A(), body: { stageId: ids.WF_A_FREE_S2 } });
  rowUnchanged({ rows: before }, { rows: await progressRows(ids.ASG_A_RACE) }, r.status, 'ASG_A_RACE progress');
  assert.equal(r.status, 409);
});

// ── Cross-tenant ids on the converted paths (pilot off) ───────────────────
secTest('WF-PROGRESS-PATCH-CROSS-01', { area: 'workflow', sec: ['SEC-09', 'SEC-28'], title: 'a tenant-B stage progress cannot be completed by a tenant-A user' }, async () => {
  const before = await one(`SELECT status FROM candidate_stage_progress WHERE id = $1`, [ids.ASG_B_FREE_P1]);
  const r = await api('PATCH', `/workflows/progress/${ids.ASG_B_FREE_P1}`, { token: await A(), body: { status: 'COMPLETED' } });
  rowUnchanged(before, await one(`SELECT status FROM candidate_stage_progress WHERE id = $1`, [ids.ASG_B_FREE_P1]), r.status, 'tenant-B progress ASG_B_FREE_P1');
  assertDenied(r, 'PATCH tenant-B progress');
});

secTest('WF-GLOBAL-SHARED-CROSS-01', { area: 'workflow', sec: ['SEC-09'], title: 'on a shared global template, board, candidates, stage details and stats show only the caller\'s tenant (list and KPI agree)' }, async () => {
  const tok = await A();
  const board = await api('GET', `/workflows/${ids.WF_GLOBAL}/board`, { token: tok });
  const cands = await api('GET', `/workflows/${ids.WF_GLOBAL}/candidates`, { token: tok });
  const details = await api('GET', `/workflows/stages/${ids.WF_GLOBAL_S1}/details`, { token: tok });
  const stats = await api('GET', `/workflows/${ids.WF_GLOBAL}/stats`, { token: tok });
  for (const [r, what] of [[board, 'board'], [cands, 'candidates'], [details, 'stage details'], [stats, 'stats']]) assertOk(r, `${what} of the global template`);
  for (const [r, what] of [[board, 'board'], [cands, 'candidates'], [details, 'stage details']]) {
    assert.ok(containsId(r.body, ids.AP_A_CAND12), `${what}: own-tenant candidate AP_A_CAND12 expected (positive control)`);
    noForeignData(r, ['AP_B_CAND7', 'ASG_B_GLOB'], `GET ${what} of WF_GLOBAL as tenant A`);
  }
  const boardCount = (board.body?.columns ?? []).reduce((s, c) => s + (c.candidates?.length ?? 0), 0);
  violation('NO_FOREIGN_DATA', stats.body?.totalActive === 1 && boardCount === 1 && details.body?.stats?.total === 1,
    `global-template counts include another tenant (stats ${stats.body?.totalActive}, board ${boardCount}, details ${details.body?.stats?.total}; own 1)`, { leaked: ['count'] });
});

// ── BD-47 on the workflow views ───────────────────────────────────────────
// The workflow board, candidate list and stage views embed candidate and
// employee rows (with their photo locators in the database). The global
// response policy must turn every locator into hasPhoto / hasFile here too.
function locatorsIn(body) {
  const found = [];
  const walk = (v, path) => {
    if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${i}]`));
    else if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) {
        if (['fileUrl', 'photoUrl', 'avatarUrl'].includes(k)) found.push(`${path}.${k}`);
        walk(x, `${path}.${k}`);
      }
    } else if (typeof v === 'string' && /\/uploads\/(?!agencies\/[^/]+\/logos\/|tenants\/[^/]+\/branding\/|settings\/branding\/)/.test(v)) found.push(`${path}=<locator>`);
  };
  walk(body, '$');
  return found;
}

secTest('WF-NO-LOCATORS-01', { area: 'workflow', sec: ['SEC-16'], title: 'BD-47: workflow board, candidates, stage details, candidate assignments and the legacy stage view carry no confidential locator' }, async () => {
  need(await one(`SELECT 1 FROM applicants WHERE id = $1 AND "photoUrl" IS NOT NULL`, [ids.AP_A_CAND]), 'AP_A_CAND must have a stored photo');
  const tok = await A();
  const bad = [];
  let board = null;
  for (const path of [`/workflows/${ids.WF_A}/board`, `/workflows/${ids.WF_A}/candidates`, `/workflows/stages/${ids.WF_A_S1}/details`,
    `/workflows/candidate/${ids.AP_A_CAND}/assignments`, `/workflow/stages/${ids.ST_SECFIX}/people`, `/workflows/employee/${ids.E_A1}/assignments`]) {
    const r = await api('GET', path, { token: tok });
    if (r.status >= 300) { bad.push(`${path} → HTTP ${r.status}`); continue; }
    if (path.endsWith('/board')) board = r.body;
    const found = locatorsIn(r.body);
    if (found.length) bad.push(`${path}: ${found.slice(0, 3).join(', ')}`);
  }
  violation('NO_CONFIDENTIAL_LOCATOR', bad.length === 0, `locators exposed: ${bad.join(' | ')}`, { bad });
  const cand = (board?.columns ?? []).flatMap((c) => c.candidates ?? []).find((c) => c.candidate?.id === ids.AP_A_CAND);
  assert.equal(cand?.candidate?.hasPhoto, true, 'the board says the candidate HAS a photo (positive control: hasPhoto replaces photoUrl)');
});

// ── B4: read-only inconsistency report ────────────────────────────────────
function runCompiledScript(rel, args = []) {
  const url = dbUrl(readEnvFile(), APPROVED_DATABASES.main);
  try {
    const out = execFileSync(process.execPath, [join(BACKEND_DIR, 'dist', rel), ...args], {
      cwd: SERVER_CWD, encoding: 'utf8', timeout: 60_000,
      env: { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: url },
    });
    return { code: 0, out };
  } catch (e) {
    return { code: e.status ?? 1, out: String(e.stdout ?? ''), err: String(e.stderr ?? '') };
  }
}

const wfSnapshot = () => q(`SELECT md5(string_agg(t, '|' ORDER BY t)) h FROM (
  SELECT a.id || a.status::text || coalesce(a."tenantId",'') AS t FROM candidate_workflow_assignments a
  UNION ALL SELECT e.id || coalesce(e."tenantId",'') FROM employee_workflow_assignments e
  UNION ALL SELECT s."stageId" || s."userId" || s.role FROM workflow_stage_users s
  UNION ALL SELECT p.id || p.status::text FROM candidate_stage_progress p) s`).then((r) => r[0].h);

secTest('WF-INCONSISTENCY-REPORT-01', { area: 'workflow', sec: ['SEC-28', 'SEC-34'], title: 'B4: the workflow inconsistency report finds the synthetic conflicts and changes nothing' }, async () => {
  const before = await wfSnapshot();
  const r = runCompiledScript('scripts/saas/workflow-tenant-inconsistency-report.js', ['--ids']);
  need(r.code === 0, `report failed: ${(r.err || '').slice(0, 200)}`);
  const rep = JSON.parse(r.out);
  assert.equal(rep.readOnly, true);
  const c = rep.categories;
  assert.ok(c.CAND_ASG_WORKFLOW_MISMATCH.ids.includes(ids.ASG_MIX_TA_ON_WFB), 'CAND_ASG_WORKFLOW_MISMATCH');
  assert.ok(c.CAND_ASG_TENANT_NULL.ids.includes(ids.ASG_NULL_ON_WFA), 'CAND_ASG_TENANT_NULL');
  assert.ok(c.STAGE_USER_NOT_MEMBER.ids.includes(`${ids.WF_B_XA_S1}:${ids.U_A_HR}`), 'STAGE_USER_NOT_MEMBER (foreign approver)');
  assert.ok(!c.STAGE_USER_NOT_MEMBER.ids.includes(`${ids.WF_B_XA_S1}:${ids.U_B_HR}`), 'a member approver is not reported');
  violation('READ_ONLY_TOOL', (await wfSnapshot()) === before, 'the report changed data');
});

// Mismatched metadata fails closed for BOTH tenants (BD-09 pending: no
// alternative chosen — the row is left to platform authority and the report).
secTest('WF-MISMATCH-FAILS-CLOSED-01', { area: 'workflow', sec: ['SEC-28'], title: 'an assignment stamped tenant A on a tenant-B workflow cannot be acted on by either tenant' }, async (ctx) => {
  const out = [];
  for (const u of ['U_A_HR', 'U_B_HR']) {
    const before = await one(`SELECT flagged FROM candidate_stage_progress WHERE id = $1`, [ids.ASG_MIX_TA_ON_WFB_P1]);
    const r = await api('PATCH', `/workflows/progress/${ids.ASG_MIX_TA_ON_WFB_P1}/flag`, { token: await tokenFor(u), body: { flagged: true, reason: 'secfix' } });
    const afterRow = await one(`SELECT flagged FROM candidate_stage_progress WHERE id = $1`, [ids.ASG_MIX_TA_ON_WFB_P1]);
    if (afterRow.flagged !== before.flagged) await q(`UPDATE candidate_stage_progress SET flagged = false, "flagReason" = NULL WHERE id = $1`, [ids.ASG_MIX_TA_ON_WFB_P1]);
    out.push(`${u}: ${r.status}`);
    rowUnchanged(before, afterRow, r.status, `ASG_MIX_TA_ON_WFB progress as ${u}`);
  }
  ctx.note(out.join('; '));
});

// The candidate-assignment read hides the mismatched row from both tenants too.
secTest('WF-MISMATCH-READ-01', { area: 'workflow', sec: ['SEC-28'], title: 'the mismatched assignment is not listed for the tenant-B workflow owner' }, async () => {
  const r = await api('GET', `/workflows/${ids.WF_B}/candidates`, { token: await tokenFor('U_B_HR') });
  assertOk(r, 'tenant-B candidates of WF_B');
  assert.ok(containsId(r.body, ids.ASG_B), 'own assignment ASG_B listed (positive control)');
  noForeignData(r, ['ASG_MIX_TA_ON_WFB', 'AP_A_CAND9'], 'GET /workflows/WF_B/candidates as tenant B');
});
