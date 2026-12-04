// Workflow / pipeline tests (SEC-09, TW-024 L1–L12). Actor: tenant-A HR Manager.
import { after } from 'node:test';
import { secTest, decisionProbe, assert, assertOk, assertDenied, need } from '../lib/harness.mjs';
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
  assert.ok(!containsId(r.body, ids.WF_B), 'tenant-B workflow listed');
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
  assert.deepEqual(leaks, [], `tenant-B workflow readable via: ${leaks.join(', ')}`);
});

secTest('WF-STAGE-DETAILS-CROSS-01', { area: 'workflow', sec: ['SEC-09'], title: 'tenant-B stage details are denied' }, async () => {
  assertDenied(await api('GET', `/workflows/stages/${ids.WF_B_S1}/details`, { token: await A() }), 'GET tenant-B stage details');
});

secTest('WF-CAND-ASSIGN-CROSS-01', { area: 'workflow', sec: ['SEC-09'], title: 'tenant-B candidate assignments are not exposed' }, async () => {
  const r = await api('GET', `/workflows/candidate/${ids.AP_B_CAND}/assignments`, { token: await A() });
  assert.ok(!(r.status < 300 && containsId(r.body, ids.ASG_B)), `tenant-B assignment returned (HTTP ${r.status})`);
});

secTest('WF-NOTE-ADD-SAME-01', { area: 'workflow', sec: ['SEC-09'], title: 'note can be added to own-tenant stage progress' }, async () => {
  assertOk(await api('POST', `/workflows/progress/${ids.ASG_A_P1}/notes`, { token: await A(), body: { content: 'secfix same-tenant note' } }), 'add note own');
});

secTest('WF-NOTE-ADD-CROSS-01', { area: 'workflow', sec: ['SEC-09'], title: 'note cannot be added to tenant-B stage progress' }, async () => {
  const r = await api('POST', `/workflows/progress/${ids.ASG_B_P1}/notes`, { token: await A(), body: { content: 'secfix cross-tenant note' } });
  const n = (await q(`SELECT count(*)::int n FROM candidate_stage_notes WHERE "progressId" = $1 AND content = 'secfix cross-tenant note'`, [ids.ASG_B_P1]))[0].n;
  assert.equal(n, 0, `note written into tenant-B progress (HTTP ${r.status})`);
});

secTest('WF-NOTE-DEL-CROSS-01', { area: 'workflow', sec: ['SEC-09'], title: 'tenant-B stage note cannot be deleted' }, async () => {
  const r = await api('DELETE', `/workflows/notes/${ids.ASG_B_N2}`, { token: await A() });
  const row = await one(`SELECT "deletedAt" FROM candidate_stage_notes WHERE id = $1`, [ids.ASG_B_N2]);
  assert.ok(row && row.deletedAt === null, `tenant-B note deleted (HTTP ${r.status})`);
});

secTest('WF-ASSIGN-DEL-CROSS-01', { area: 'workflow', sec: ['SEC-09'], title: 'tenant-B candidate assignment cannot be deleted' }, async () => {
  const r = await api('DELETE', `/workflows/candidate/${ids.AP_B_CAND2}/assignments/${ids.ASG_B2}`, { token: await A() });
  const row = await one(`SELECT id, status FROM candidate_workflow_assignments WHERE id = $1`, [ids.ASG_B2]);
  assert.ok(row && row.status === 'ACTIVE', `tenant-B assignment removed or changed (HTTP ${r.status})`);
});

secTest('WF-ASSIGN-CROSS-01', { area: 'workflow', sec: ['SEC-09'], title: 'a tenant-B candidate cannot be assigned to a tenant-A workflow' }, async () => {
  const r = await api('POST', '/workflows/assign', { token: await A(), body: { candidateId: ids.AP_B_CAND3, workflowId: ids.WF_A } });
  const n = (await q(`SELECT count(*)::int n FROM candidate_workflow_assignments WHERE "candidateId" = $1`, [ids.AP_B_CAND3]))[0].n;
  assert.equal(n, 0, `tenant-B candidate assigned (HTTP ${r.status})`);
});

secTest('WF-ASSIGN-SAME-01', { area: 'workflow', sec: ['SEC-09'], title: 'own-tenant candidate can be assigned to own workflow' }, async () => {
  assertOk(await api('POST', '/workflows/assign', { token: await A(), body: { candidateId: ids.AP_A_CAND3, workflowId: ids.WF_A } }), 'assign own');
});

secTest('WF-ASSIGN-STAMP-01', { area: 'workflow', sec: ['SEC-09'], title: 'a new assignment is stamped with the caller tenant' }, async () => {
  const row = await one(`SELECT "tenantId" FROM candidate_workflow_assignments WHERE "candidateId" = $1 ORDER BY "assignedAt" DESC LIMIT 1`, [ids.AP_A_CAND3]);
  need(row, 'assignment from WF-ASSIGN-SAME-01 not found');
  assert.equal(row.tenantId, ids.T_A, 'assignment tenantId must be tenant A');
});

secTest('WF-ADVANCE-SAME-01', { area: 'workflow', sec: ['SEC-09'], title: 'own-tenant assignment on a no-approval stage can be advanced' }, async () => {
  assertOk(await api('POST', `/workflows/assignments/${ids.ASG_A_FREE}/advance`, { token: await A(), body: { stageId: ids.WF_A_FREE_S2 } }), 'advance own');
});

// Uses a stage WITHOUT approval so that only access control can stop the request.
secTest('WF-ADVANCE-CROSS-01', { area: 'workflow', sec: ['SEC-09'], title: 'tenant-B assignment cannot be advanced' }, async () => {
  const before = await q(`SELECT "stageId", status FROM candidate_stage_progress WHERE "assignmentId" = $1 ORDER BY "createdAt"`, [ids.ASG_B_FREE]);
  const r = await api('POST', `/workflows/assignments/${ids.ASG_B_FREE}/advance`, { token: await A(), body: { stageId: ids.WF_B_FREE_S2 } });
  const afterRows = await q(`SELECT "stageId", status FROM candidate_stage_progress WHERE "assignmentId" = $1 ORDER BY "createdAt"`, [ids.ASG_B_FREE]);
  assert.deepEqual(afterRows, before, `tenant-B assignment progressed (HTTP ${r.status})`);
});

// Note: the caller is not a responsible user of the tenant-B stage, so a
// denial here may come from the responsibility check rather than a tenant
// check; the request trace in the evidence shows which.
secTest('WF-APPROVE-CROSS-01', { area: 'workflow', sec: ['SEC-09'], title: 'approval cannot be submitted on tenant-B stage progress' }, async () => {
  const r = await api('POST', `/workflows/progress/${ids.ASG_B_P1}/approve`, { token: await A(), body: { decision: 'APPROVED', notes: 'secfix' } });
  const n = (await q(`SELECT count(*)::int n FROM candidate_stage_approvals WHERE "progressId" = $1`, [ids.ASG_B_P1]))[0].n;
  assert.equal(n, 0, `approval recorded on tenant-B progress (HTTP ${r.status})`);
});

secTest('WF-FLAG-CROSS-01', { area: 'workflow', sec: ['SEC-09'], title: 'tenant-B stage progress cannot be flagged' }, async () => {
  const r = await api('PATCH', `/workflows/progress/${ids.ASG_B_P1}/flag`, { token: await A(), body: { flagged: true, reason: 'secfix' } });
  const row = await one(`SELECT flagged FROM candidate_stage_progress WHERE id = $1`, [ids.ASG_B_P1]);
  assert.equal(row.flagged, false, `tenant-B progress flagged (HTTP ${r.status})`);
});

secTest('WF-REORDER-CROSS-01', { area: 'workflow', sec: ['SEC-09'], title: 'reorder cannot move stages of another (tenant-B) workflow' }, async () => {
  const before = await q(`SELECT id, "order", "workflowId" FROM workflow_stages WHERE "workflowId" = $1 ORDER BY id`, [ids.WF_B]);
  const r = await api('PATCH', `/workflows/${ids.WF_A}/stages/reorder`, { token: await A(), body: { orderedIds: [ids.WF_B_S2, ids.WF_B_S1] } });
  const afterRows = await q(`SELECT id, "order", "workflowId" FROM workflow_stages WHERE "workflowId" = $1 ORDER BY id`, [ids.WF_B]);
  assert.deepEqual(afterRows, before, `tenant-B stages changed (HTTP ${r.status})`);
});

secTest('WF-STAGE-UPDATE-CROSS-01', { area: 'workflow', sec: ['SEC-09'], title: 'tenant-B stage cannot be renamed' }, async () => {
  const r = await api('PATCH', `/workflows/stages/${ids.WF_B_S1}`, { token: await A(), body: { name: 'secfix cross-tenant rename' } });
  const row = await one(`SELECT name FROM workflow_stages WHERE id = $1`, [ids.WF_B_S1]);
  assert.equal(row.name, 'Screening', `tenant-B stage renamed (HTTP ${r.status})`);
});

secTest('WF-UPDATE-CROSS-01', { area: 'workflow', sec: ['SEC-09'], title: 'tenant-B workflow cannot be renamed' }, async () => {
  const r = await api('PATCH', `/workflows/${ids.WF_B}`, { token: await A(), body: { name: 'secfix cross-tenant rename' } });
  const row = await one(`SELECT name FROM workflows WHERE id = $1`, [ids.WF_B]);
  assert.equal(row.name, 'SECFIX WF_B', `tenant-B workflow renamed (HTTP ${r.status})`);
});

// ── Decision-dependent ──────────────────────────────────────────────────────
decisionProbe('BD06-GLOBAL-TEMPLATE', {
  area: 'workflow', decision: 'BD-06', sec: ['SEC-09'],
  title: 'NULL-tenant (global) workflow: visible to and modifiable by a tenant HR Manager?',
  alternatives: { 'shared-read-only': 'visible, not modifiable by tenants', 'shared-modifiable': 'visible and modifiable by all', 'legacy-hidden': 'not visible to tenants' },
}, async () => {
  const tok = await A();
  const visible = containsId((await api('GET', '/workflows', { token: tok })).body, ids.WF_GLOBAL);
  const upd = await api('PATCH', `/workflows/${ids.WF_GLOBAL}`, { token: tok, body: { description: 'secfix probe' } });
  const row = await one(`SELECT description FROM workflows WHERE id = $1`, [ids.WF_GLOBAL]);
  return `visible: ${visible}; PATCH HTTP ${upd.status}; modified: ${row.description === 'secfix probe'}`;
});

decisionProbe('BD31-STAGE-APPROVAL-BYPASS', {
  area: 'workflow', decision: 'BD-31', sec: ['SEC-09'],
  title: 'advance past a stage that requires approval, without an approval (same tenant)',
  alternatives: { enforced: 'refused until the stage is approved (TW-016 target)', 'not-enforced': 'advance allowed (current, pre-TW-016)' },
}, async () => {
  const r = await api('POST', `/workflows/assignments/${ids.ASG_A2}/advance`, { token: await A(), body: { stageId: ids.WF_A_S2 } });
  const rows = await q(`SELECT "stageId" FROM candidate_stage_progress WHERE "assignmentId" = $1`, [ids.ASG_A2]);
  return `HTTP ${r.status}; reached stage 2: ${rows.some((x) => x.stageId === ids.WF_A_S2)}`;
});

decisionProbe('BD32-NOTE-AUTHOR', {
  area: 'workflow', decision: 'BD-32', sec: ['SEC-09'],
  title: 'a Recruiter deletes a stage note written by the HR Manager (same tenant)',
  alternatives: { 'author-only': 'refused', 'any-writer': 'allowed' },
}, async () => {
  const r = await api('DELETE', `/workflows/notes/${ids.ASG_A_N2}`, { token: await tokenFor('U_A_RECRUITER') });
  const row = await one(`SELECT "deletedAt" FROM candidate_stage_notes WHERE id = $1`, [ids.ASG_A_N2]);
  return `HTTP ${r.status}; deleted: ${!row || row.deletedAt !== null}`;
});

