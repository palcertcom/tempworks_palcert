// Workflow / pipeline tests (SEC-09, TW-024 L1–L12). Actor: tenant-A HR Manager.
import { after } from 'node:test';
import { secTest, decisionProbe, assert, assertOk, assertDenied, need, violation } from '../lib/harness.mjs';
import { noForeignData, noForeignWrite, rowUnchanged } from '../lib/checks.mjs';
import { api, ids, tokenFor, containsId } from '../lib/http.mjs';
import { one, q, closeDb } from '../lib/db.mjs';

after(closeDb);
const A = () => tokenFor('U_A_HR');

secTest('WF-LIST-SAME-01', { area: 'workflow', sec: ['SEC-09'], title: 'workflow list includes own-tenant workflow' }, async () => {
  const r = await api('GET', '/workflows', { token: await A() });
  assertOk(r, 'GET /workflows');
  assert.ok(containsId(r.body, ids.WF_A));
});

secTest('WF-LIST-CROSS-01', { area: 'workflow', sec: ['SEC-09'], title: 'workflow list excludes the other tenant\'s workflow' }, async () => {
  const r = await api('GET', '/workflows', { token: await A() });
  assertOk(r, 'GET /workflows');
  noForeignData(r, ['WF_B'], 'GET /workflows');
});

secTest('WF-BOARD-SAME-01', { area: 'workflow', sec: ['SEC-09'], title: 'own-tenant board shows own candidates' }, async () => {
  const r = await api('GET', `/workflows/${ids.WF_A}/board`, { token: await A() });
  assertOk(r, 'GET own board');
  assert.ok(containsId(r.body, ids.AP_A_CAND));
});

secTest('WF-BYID-CROSS-01', { area: 'workflow', sec: ['SEC-09'], title: 'tenant-B workflow by id (detail, board, candidates, stats) is not exposed' }, async (ctx) => {
  const leaks = [];
  for (const p of ['', '/board', '/candidates', '/stats']) {
    const r = await api('GET', `/workflows/${ids.WF_B}${p}`, { token: await A() });
    ctx.note(`GET /workflows/WF_B${p}: HTTP ${r.status}`);
    if (r.status < 300) leaks.push(p || '/');
  }
  violation('NO_FOREIGN_DATA', leaks.length === 0, `tenant-B workflow readable via: ${leaks.join(', ')}`, { leaked: leaks });
});

secTest('WF-STAGE-DETAILS-CROSS-01', { area: 'workflow', sec: ['SEC-09'], title: 'tenant-B stage details are denied' }, async () => {
  assertDenied(await api('GET', `/workflows/stages/${ids.WF_B_S1}/details`, { token: await A() }), 'GET tenant-B stage details');
});

secTest('WF-CAND-ASSIGN-CROSS-01', { area: 'workflow', sec: ['SEC-09'], title: 'tenant-B candidate assignments are not exposed' }, async () => {
  const r = await api('GET', `/workflows/candidate/${ids.AP_B_CAND}/assignments`, { token: await A() });
  noForeignData(r, ['ASG_B'], 'GET /workflows/candidate/AP_B_CAND/assignments');
});

secTest('WF-NOTE-ADD-SAME-01', { area: 'workflow', sec: ['SEC-09'], title: 'note can be added to own-tenant stage progress' }, async () => {
  assertOk(await api('POST', `/workflows/progress/${ids.ASG_A_P1}/notes`, { token: await A(), body: { content: 'secfix same-tenant note' } }), 'add note own');
});

secTest('WF-NOTE-ADD-CROSS-01', { area: 'workflow', sec: ['SEC-09'], title: 'note cannot be added to tenant-B stage progress' }, async () => {
  const r = await api('POST', `/workflows/progress/${ids.ASG_B_P1}/notes`, { token: await A(), body: { content: 'secfix cross-tenant note' } });
  const n = (await q(`SELECT count(*)::int n FROM candidate_stage_notes WHERE "progressId" = $1 AND content = 'secfix cross-tenant note'`, [ids.ASG_B_P1]))[0].n;
  noForeignWrite(n, r.status, 'note written into tenant-B progress');
});

secTest('WF-NOTE-DEL-CROSS-01', { area: 'workflow', sec: ['SEC-09'], title: 'tenant-B stage note cannot be deleted' }, async () => {
  const before = await one(`SELECT "deletedAt" FROM candidate_stage_notes WHERE id = $1`, [ids.ASG_B_N2]);
  need(before && before.deletedAt === null, 'ASG_B_N2 missing or already deleted');
  const r = await api('DELETE', `/workflows/notes/${ids.ASG_B_N2}`, { token: await A() });
  rowUnchanged(before, await one(`SELECT "deletedAt" FROM candidate_stage_notes WHERE id = $1`, [ids.ASG_B_N2]), r.status, 'tenant-B note ASG_B_N2');
});

secTest('WF-ASSIGN-DEL-CROSS-01', { area: 'workflow', sec: ['SEC-09'], title: 'tenant-B candidate assignment cannot be deleted' }, async () => {
  const before = await one(`SELECT id, status FROM candidate_workflow_assignments WHERE id = $1`, [ids.ASG_B2]);
  need(before && before.status === 'ACTIVE', 'ASG_B2 missing or not ACTIVE');
  const r = await api('DELETE', `/workflows/candidate/${ids.AP_B_CAND2}/assignments/${ids.ASG_B2}`, { token: await A() });
  rowUnchanged(before, await one(`SELECT id, status FROM candidate_workflow_assignments WHERE id = $1`, [ids.ASG_B2]), r.status, 'tenant-B assignment ASG_B2');
});

secTest('WF-ASSIGN-CROSS-01', { area: 'workflow', sec: ['SEC-09'], title: 'a tenant-B candidate cannot be assigned to a tenant-A workflow' }, async () => {
  const r = await api('POST', '/workflows/assign', { token: await A(), body: { candidateId: ids.AP_B_CAND3, workflowId: ids.WF_A } });
  const n = (await q(`SELECT count(*)::int n FROM candidate_workflow_assignments WHERE "candidateId" = $1`, [ids.AP_B_CAND3]))[0].n;
  noForeignWrite(n, r.status, 'tenant-B candidate assigned to a tenant-A workflow', 'NO_CROSS_TENANT_LINK');
});

secTest('WF-ASSIGN-SAME-01', { area: 'workflow', sec: ['SEC-09'], title: 'own-tenant candidate can be assigned to own workflow' }, async () => {
  assertOk(await api('POST', '/workflows/assign', { token: await A(), body: { candidateId: ids.AP_A_CAND3, workflowId: ids.WF_A } }), 'assign own');
});

secTest('WF-ASSIGN-STAMP-01', { area: 'workflow', sec: ['SEC-09'], title: 'a new assignment is stamped with the caller tenant' }, async () => {
  const row = await one(`SELECT "tenantId" FROM candidate_workflow_assignments WHERE "candidateId" = $1 ORDER BY "assignedAt" DESC LIMIT 1`, [ids.AP_A_CAND3]);
  need(row, 'assignment from WF-ASSIGN-SAME-01 not found');
  violation('TENANT_STAMPED', row.tenantId === ids.T_A, `assignment tenantId is ${row.tenantId === null ? 'NULL' : 'not tenant A'}`, { stampedTenant: row.tenantId === null ? 'null' : (row.tenantId === ids.T_B ? 'T_B' : 'other') });
});

secTest('WF-ADVANCE-SAME-01', { area: 'workflow', sec: ['SEC-09'], title: 'own-tenant assignment on a no-approval stage can be advanced' }, async () => {
  assertOk(await api('POST', `/workflows/assignments/${ids.ASG_A_FREE}/advance`, { token: await A(), body: { stageId: ids.WF_A_FREE_S2 } }), 'advance own');
});

// Uses a stage WITHOUT approval so that only access control can stop the request.
secTest('WF-ADVANCE-CROSS-01', { area: 'workflow', sec: ['SEC-09'], title: 'tenant-B assignment cannot be advanced' }, async () => {
  const before = await q(`SELECT "stageId", status FROM candidate_stage_progress WHERE "assignmentId" = $1 ORDER BY "createdAt"`, [ids.ASG_B_FREE]);
  const r = await api('POST', `/workflows/assignments/${ids.ASG_B_FREE}/advance`, { token: await A(), body: { stageId: ids.WF_B_FREE_S2 } });
  const afterRows = await q(`SELECT "stageId", status FROM candidate_stage_progress WHERE "assignmentId" = $1 ORDER BY "createdAt"`, [ids.ASG_B_FREE]);
  rowUnchanged({ rows: before }, { rows: afterRows }, r.status, 'tenant-B assignment progress');
});

// WF-APPROVE-CROSS-01 moved to 07-workflow-approvals-legacy.test.mjs (REV-012),
// next to the tests that isolate each approval invariant.

secTest('WF-FLAG-CROSS-01', { area: 'workflow', sec: ['SEC-09'], title: 'tenant-B stage progress cannot be flagged' }, async () => {
  const before = await one(`SELECT flagged FROM candidate_stage_progress WHERE id = $1`, [ids.ASG_B_P1]);
  need(before && before.flagged === false, 'ASG_B_P1 missing or already flagged');
  const r = await api('PATCH', `/workflows/progress/${ids.ASG_B_P1}/flag`, { token: await A(), body: { flagged: true, reason: 'secfix' } });
  rowUnchanged(before, await one(`SELECT flagged FROM candidate_stage_progress WHERE id = $1`, [ids.ASG_B_P1]), r.status, 'tenant-B progress ASG_B_P1');
});

secTest('WF-REORDER-CROSS-01', { area: 'workflow', sec: ['SEC-09'], title: 'reorder cannot move stages of another (tenant-B) workflow' }, async () => {
  const before = await q(`SELECT id, "order", "workflowId" FROM workflow_stages WHERE "workflowId" = $1 ORDER BY id`, [ids.WF_B]);
  const r = await api('PATCH', `/workflows/${ids.WF_A}/stages/reorder`, { token: await A(), body: { orderedIds: [ids.WF_B_S2, ids.WF_B_S1] } });
  const afterRows = await q(`SELECT id, "order", "workflowId" FROM workflow_stages WHERE "workflowId" = $1 ORDER BY id`, [ids.WF_B]);
  rowUnchanged({ rows: before }, { rows: afterRows }, r.status, 'tenant-B workflow stages');
});

secTest('WF-STAGE-UPDATE-CROSS-01', { area: 'workflow', sec: ['SEC-09'], title: 'tenant-B stage cannot be renamed' }, async () => {
  const before = await one(`SELECT name FROM workflow_stages WHERE id = $1`, [ids.WF_B_S1]);
  need(before?.name === 'Screening', 'WF_B_S1 missing or renamed');
  const r = await api('PATCH', `/workflows/stages/${ids.WF_B_S1}`, { token: await A(), body: { name: 'secfix cross-tenant rename' } });
  rowUnchanged(before, await one(`SELECT name FROM workflow_stages WHERE id = $1`, [ids.WF_B_S1]), r.status, 'tenant-B stage WF_B_S1');
});

secTest('WF-UPDATE-CROSS-01', { area: 'workflow', sec: ['SEC-09'], title: 'tenant-B workflow cannot be renamed' }, async () => {
  const before = await one(`SELECT name FROM workflows WHERE id = $1`, [ids.WF_B]);
  need(before?.name === 'SECFIX WF_B', 'WF_B missing or renamed');
  const r = await api('PATCH', `/workflows/${ids.WF_B}`, { token: await A(), body: { name: 'secfix cross-tenant rename' } });
  rowUnchanged(before, await one(`SELECT name FROM workflows WHERE id = $1`, [ids.WF_B]), r.status, 'tenant-B workflow WF_B');
});

// ── Decision-dependent ──────────────────────────────────────────────────────
// Phase 4 (BD-06, approved): global templates are usable (readable) by every
// tenant and modifiable ONLY by an authorized PlatformAdmin. Replaces the
// decision probe BD06-GLOBAL-TEMPLATE.
secTest('BD06-GLOBAL-TEMPLATE-01', { area: 'workflow', sec: ['SEC-09', 'BD-06'], title: 'a global template is visible to a tenant but only a PlatformAdmin may modify it' }, async (ctx) => {
  const tok = await A();
  violation('GLOBAL_VISIBLE', containsId((await api('GET', '/workflows', { token: tok })).body, ids.WF_GLOBAL), 'the global template is not visible to the tenant');
  const before = await one(`SELECT description FROM workflows WHERE id = $1`, [ids.WF_GLOBAL]);
  const upd = await api('PATCH', `/workflows/${ids.WF_GLOBAL}`, { token: tok, body: { description: 'secfix tenant edit' } });
  ctx.note(`tenant PATCH HTTP ${upd.status} ${upd.body?.code ?? ''}`);
  violation('TENANT_CANNOT_MODIFY', upd.status === 403 && upd.body?.code === 'WORKFLOW.GLOBAL_TEMPLATE_READ_ONLY'
    && (await one(`SELECT description FROM workflows WHERE id = $1`, [ids.WF_GLOBAL])).description === before.description, `tenant edit not refused (HTTP ${upd.status})`);
  const plat = await api('PATCH', `/workflows/${ids.WF_GLOBAL}`, { token: await tokenFor('U_PLATFORM'), body: { description: 'secfix platform edit' } });
  try {
    assertOk(plat, 'PlatformAdmin modifies the global template');
    assert.equal((await one(`SELECT description FROM workflows WHERE id = $1`, [ids.WF_GLOBAL])).description, 'secfix platform edit');
  } finally {
    await q(`UPDATE workflows SET description = $2 WHERE id = $1`, [ids.WF_GLOBAL, before.description]);
  }
});

// BD31-STAGE-APPROVAL-BYPASS became the security test WF-APPROVAL-GATE-ADVANCE-01
// and (Phase 4, BD-31 approved) the security test BD31-REQUIRES-APPROVAL-NO-APPROVERS-01 (07-…).

// Phase 4 (BD-32, approved): only the author or a System Admin of the
// owning tenant may delete a note. Replaces the decision probe BD32-NOTE-AUTHOR.
// The actor is a second HR Manager of tenant A (holds workflow:delete), so the
// refusal comes from the note rule, not from a missing permission.
secTest('BD32-NOTE-AUTHOR-01', { area: 'workflow', sec: ['SEC-09', 'BD-32'], title: 'a same-tenant writer cannot delete a stage note written by another user' }, async () => {
  const r = await api('DELETE', `/workflows/notes/${ids.ASG_A_N2}`, { token: await tokenFor('U_MULTI') });
  const row = await one(`SELECT "deletedAt" FROM candidate_stage_notes WHERE id = $1`, [ids.ASG_A_N2]);
  const copy = await one(`SELECT "deletedAt" FROM profile_notes WHERE "sourceStageNoteId" = $1`, [ids.ASG_A_N2]);
  violation('AUTHOR_OR_ADMIN', r.status === 403 && r.body?.code === 'NOTE.AUTHOR_OR_ADMIN_REQUIRED', `non-author delete got HTTP ${r.status} ${r.body?.code ?? ''}`, { status: r.status });
  violation('NOT_DELETED', !!row && row.deletedAt === null && (!copy || copy.deletedAt === null), 'the stage note was deleted by a non-author');
});

