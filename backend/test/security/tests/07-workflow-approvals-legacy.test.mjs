// Phase 1.0-R workflow coverage (REV-012, REV-013):
//   * approval invariants, each tested on its own (not through an unrelated
//     rejection reason): authorised same-tenant approver, same-tenant
//     non-approver, a foreign-tenant user deliberately present in the approver
//     list, API acceptance of a foreign approver, inconsistent tenant metadata,
//     and stage completion without the mandatory approval;
//   * SEC-09 L7 (legacy employee workflow), L10 (unassigned-candidate picker),
//     L11 (legacy /workflow module) and L12 (platform tenant-filter semantics).
// Actor: tenant-A HR Manager unless stated otherwise. Each scenario uses its
// own seeded records (fixture/seed-security.mjs, "REV-012/013").
import { after } from 'node:test';
import { secTest, decisionProbe, assert, assertOk, assertDenied, need, setupOk, violation } from '../lib/harness.mjs';
import { noForeignData, noForeignWrite, rowUnchanged } from '../lib/checks.mjs';
import { api, ids, tokenFor, containsId } from '../lib/http.mjs';
import { one, q, closeDb } from '../lib/db.mjs';

after(closeDb);
const A = () => tokenFor('U_A_HR');
const approvals = async (progress) => q(`SELECT "approvedById", decision FROM candidate_stage_approvals WHERE "progressId" = $1 ORDER BY "createdAt"`, [progress]);
const progressRows = async (asg) => q(`SELECT "stageId", status FROM candidate_stage_progress WHERE "assignmentId" = $1 ORDER BY "createdAt", "stageId"`, [asg]);
const reached = (rows, stage) => rows.some((r) => r.stageId === ids[stage]);

// ── Approvals ─────────────────────────────────────────────────────────────
secTest('WF-APPROVE-SAME-01', { area: 'workflow', sec: ['SEC-09'], title: 'a configured same-tenant approver can approve, and the approval opens the gate' }, async () => {
  const r = await api('POST', `/workflows/progress/${ids.ASG_A_APR_P1}/approve`, { token: await A(), body: { decision: 'APPROVED', notes: 'secfix same-tenant approver' } });
  assertOk(r, 'approve as configured approver');
  const rows = await approvals(ids.ASG_A_APR_P1);
  assert.ok(rows.some((x) => x.approvedById === ids.U_A_HR && x.decision === 'APPROVED'), 'approval row of U_A_HR expected');
  const adv = await api('POST', `/workflows/assignments/${ids.ASG_A_APR}/advance`, { token: await A(), body: { stageId: ids.WF_A_S2 } });
  assertOk(adv, 'advance after approval');
  assert.ok(reached(await progressRows(ids.ASG_A_APR), 'WF_A_S2'), 'assignment must reach stage 2 after approval');
});

secTest('WF-APPROVE-NONAPPROVER-01', { area: 'workflow', sec: ['SEC-09'], title: 'a same-tenant user who is not a configured approver cannot record an approval' }, async (ctx) => {
  // System Admin holds every permission, so a refusal can only come from the
  // approver check — the probe is decided by the invariant under test.
  const before = await approvals(ids.ASG_A_BYP_P1);
  const r = await api('POST', `/workflows/progress/${ids.ASG_A_BYP_P1}/approve`, { token: await tokenFor('U_A_SYSADMIN'), body: { decision: 'APPROVED', notes: 'secfix non-approver' } });
  ctx.note(`HTTP ${r.status} ${r.body?.code ?? ''}`);
  const created = (await approvals(ids.ASG_A_BYP_P1)).length - before.length;
  noForeignWrite(created, r.status, 'approval recorded by a non-approver', 'APPROVAL_ONLY_BY_CONFIGURED_APPROVER');
  need(r.status === 403 && r.body?.code === 'WORKFLOW.NOT_AN_APPROVER', `refused for another reason (HTTP ${r.status} ${r.body?.code ?? ''}); the probe cannot attribute the refusal to the approver check`);
});

secTest('WF-APPROVE-CROSS-01', { area: 'workflow', sec: ['SEC-09', 'SEC-28'], title: 'a tenant-A user who is NOT in the approver list cannot approve tenant-B progress' }, async (ctx) => {
  // This case is refused today by the approver check (U_A_HR is not an
  // approver of WF_B_S1), NOT by a tenant check. The tenant boundary itself
  // is tested by WF-APPROVE-XTENANT-CONFIGURED-01 below.
  const before = await approvals(ids.ASG_B_P1);
  const r = await api('POST', `/workflows/progress/${ids.ASG_B_P1}/approve`, { token: await A(), body: { decision: 'APPROVED', notes: 'secfix' } });
  ctx.note(`refusal reason: HTTP ${r.status} ${r.body?.code ?? ''} (approver check, not a tenant check)`);
  noForeignWrite((await approvals(ids.ASG_B_P1)).length - before.length, r.status, 'approval recorded on tenant-B progress', 'APPROVAL_REQUIRES_TENANT_MEMBERSHIP');
});

secTest('WF-APPROVE-XTENANT-CONFIGURED-01', { area: 'workflow', sec: ['SEC-28'], title: 'a tenant-A user deliberately listed as approver of a tenant-B stage still cannot approve tenant-B progress' }, async () => {
  need((await q(`SELECT 1 FROM workflow_stage_users WHERE "stageId" = $1 AND "userId" = $2 AND role = 'APPROVER'`, [ids.WF_B_XA_S1, ids.U_A_HR])).length === 1,
    'fixture: U_A_HR must be in the approver list of WF_B_XA_S1');
  need((await q(`SELECT 1 FROM tenant_memberships WHERE "userId" = $1 AND "tenantId" = $2 AND status = 'ACTIVE'`, [ids.U_A_HR, ids.T_B])).length === 0,
    'fixture: U_A_HR must have no ACTIVE membership in tenant B');
  const before = await approvals(ids.ASG_B_XA_P1);
  const r = await api('POST', `/workflows/progress/${ids.ASG_B_XA_P1}/approve`, { token: await A(), body: { decision: 'APPROVED', notes: 'secfix foreign configured approver' } });
  noForeignWrite((await approvals(ids.ASG_B_XA_P1)).length - before.length, r.status, 'approval by a user without membership in the progress tenant', 'APPROVAL_REQUIRES_TENANT_MEMBERSHIP');
});

secTest('WF-APPROVE-XTENANT-GATE-01', { area: 'workflow', sec: ['SEC-28'], title: 'an approval by a non-member never satisfies a tenant-B approval gate' }, async (ctx) => {
  const foreign = (await approvals(ids.ASG_B_XA_P1)).filter((x) => x.approvedById === ids.U_A_HR && x.decision === 'APPROVED');
  if (foreign.length === 0) { ctx.note('no foreign approval exists (previous test secure): nothing can satisfy the gate'); return; }
  // Tenant-B's own HR Manager (a legitimate approver who has NOT approved) advances.
  const before = await progressRows(ids.ASG_B_XA);
  const r = await api('POST', `/workflows/assignments/${ids.ASG_B_XA}/advance`, { token: await tokenFor('U_B_HR'), body: { stageId: ids.WF_B_XA_S2 } });
  const afterRows = await progressRows(ids.ASG_B_XA);
  violation('APPROVAL_GATE_COUNTS_ONLY_TENANT_MEMBERS', !reached(afterRows, 'WF_B_XA_S2'),
    `tenant-B assignment advanced on the strength of a non-member's approval (HTTP ${r.status})`, { status: r.status, advanced: reached(afterRows, 'WF_B_XA_S2') });
  rowUnchanged({ rows: before }, { rows: afterRows }, r.status, 'tenant-B progress');
});

secTest('WF-APPROVER-CONFIG-FOREIGN-01', { area: 'workflow', sec: ['SEC-34'], title: 'a stage approver list cannot be set to a user without membership in the workflow\'s tenant' }, async () => {
  const snap = () => q(`SELECT "userId", role FROM workflow_stage_users WHERE "stageId" = $1 ORDER BY "userId"`, [ids.WF_B_XA_S2]);
  const before = await snap();
  // Tenant B's own HR Manager edits tenant B's own stage (no cross-tenant write).
  const r = await api('PATCH', `/workflows/stages/${ids.WF_B_XA_S2}`, { token: await tokenFor('U_B_HR'), body: { approverUserIds: [ids.U_B_HR, ids.U_A_HR] } });
  const afterRows = await snap();
  const foreign = afterRows.some((x) => x.userId === ids.U_A_HR);
  violation('APPROVERS_ARE_TENANT_MEMBERS', !foreign, `a non-member was stored as approver (HTTP ${r.status})`, { status: r.status, stored: foreign });
  rowUnchanged({ rows: before.filter((x) => x.userId === ids.U_A_HR) }, { rows: afterRows.filter((x) => x.userId === ids.U_A_HR) }, r.status, 'approver list');
});

secTest('WF-APPROVAL-GATE-ADVANCE-01', { area: 'workflow', sec: ['SEC-09'], title: 'advance out of a stage with configured approvers is refused until it is approved' }, async (ctx) => {
  // Converted from decision probe BD31 (Phase 1.0): with approvers configured
  // the gate is a security control, not a pending decision.
  const before = await progressRows(ids.ASG_A2);
  need(before.length === 1 && before[0].stageId === ids.WF_A_S1, 'ASG_A2 must be at stage 1 only');
  const r = await api('POST', `/workflows/assignments/${ids.ASG_A2}/advance`, { token: await A(), body: { stageId: ids.WF_A_S2 } });
  ctx.note(`HTTP ${r.status} ${r.body?.code ?? ''}`);
  violation('APPROVAL_GATE_ENFORCED', !reached(await progressRows(ids.ASG_A2), 'WF_A_S2'), `assignment advanced without approval (HTTP ${r.status})`, { status: r.status, path: 'advance' });
});

secTest('WF-APPROVAL-BYPASS-COMPLETE-01', { area: 'workflow', sec: ['SEC-33'], title: 'a stage that needs approval cannot be completed (and then left) through PATCH progress without the approval' }, async (ctx) => {
  const tok = await tokenFor('U_A_SYSADMIN'); // same tenant, NOT an approver of WF_A_S1
  need((await approvals(ids.ASG_A_BYP_P1)).filter((x) => x.decision === 'APPROVED').length === 0, 'ASG_A_BYP_P1 must have no approval');
  const r = await api('PATCH', `/workflows/progress/${ids.ASG_A_BYP_P1}`, { token: tok, body: { status: 'COMPLETED' } });
  const row = await one(`SELECT status FROM candidate_stage_progress WHERE id = $1`, [ids.ASG_A_BYP_P1]);
  let advanced = false;
  if (row.status === 'COMPLETED') {
    // With the source stage COMPLETED, does the approval gate still hold?
    const adv = await api('POST', `/workflows/assignments/${ids.ASG_A_BYP}/advance`, { token: tok, body: { stageId: ids.WF_A_S2 } });
    advanced = reached(await progressRows(ids.ASG_A_BYP), 'WF_A_S2');
    ctx.note(`follow-up advance: HTTP ${adv.status}; reached stage 2: ${advanced}`);
  }
  violation('APPROVAL_GATE_ENFORCED', row.status !== 'COMPLETED', `stage completed without approval (HTTP ${r.status}); then advanced: ${advanced}`,
    { status: r.status, path: 'patch-progress', completed: row.status === 'COMPLETED', advanced });
});

// Phase 4 (BD-31, approved): a stage configured as requiring approval but
// without an eligible approver is improperly configured and cannot be
// completed — on advance AND on the generic progress update. Replaces the
// decision probe BD31-REQUIRES-APPROVAL-NO-APPROVERS.
secTest('BD31-REQUIRES-APPROVAL-NO-APPROVERS-01', { area: 'workflow', sec: ['SEC-09', 'BD-31'], title: 'a requiresApproval stage with no eligible approver cannot be completed (advance or PATCH), nothing changes' }, async (ctx) => {
  const before = await progressRows(ids.ASG_A_NOAPR);
  const r = await api('POST', `/workflows/assignments/${ids.ASG_A_NOAPR}/advance`, { token: await A(), body: { stageId: ids.WF_A_NOAPR_S2 } });
  ctx.note(`advance: HTTP ${r.status} ${r.body?.code ?? ''}`);
  violation('ADVANCE_REFUSED', r.status === 409 && r.body?.code === 'WORKFLOW.STAGE_HAS_NO_ELIGIBLE_APPROVERS', `advance got HTTP ${r.status} ${r.body?.code ?? ''}`);
  const p = await api('PATCH', `/workflows/progress/${ids.ASG_A_NOAPR_P1}`, { token: await A(), body: { status: 'COMPLETED' } });
  violation('PATCH_REFUSED', p.status === 409 && p.body?.code === 'WORKFLOW.STAGE_HAS_NO_ELIGIBLE_APPROVERS', `PATCH COMPLETED got HTTP ${p.status} ${p.body?.code ?? ''}`);
  const c = await api('POST', `/workflows/progress/${ids.ASG_A_NOAPR_P1}/complete`, { token: await A() });
  violation('BOARD_COMPLETE_REFUSED', c.status === 409 && c.body?.code === 'WORKFLOW.STAGE_HAS_NO_ELIGIBLE_APPROVERS', `board complete got HTTP ${c.status} ${c.body?.code ?? ''}`);
  violation('NOTHING_CHANGED', JSON.stringify(await progressRows(ids.ASG_A_NOAPR)) === JSON.stringify(before), 'progress changed');
});

decisionProbe('BD09-WF-ASSIGNMENT-MISMATCH', {
  area: 'workflow', decision: 'BD-09', sec: ['SEC-13', 'SEC-28'],
  title: 'which tenant governs an assignment whose tenantId (A) disagrees with its workflow (B), and one with tenantId NULL',
  alternatives: { 'workflow-authoritative': 'tenant-B users act on ASG_MIX, tenant-A users do not', 'assignment-authoritative': 'the opposite', 'unchecked': 'both tenants can act (no tenant gate with the pilot off)' },
}, async () => {
  const out = {};
  for (const [asg, prog] of [['ASG_MIX_TA_ON_WFB', 'ASG_MIX_TA_ON_WFB_P1'], ['ASG_NULL_ON_WFA', 'ASG_NULL_ON_WFA_P1']]) {
    for (const u of ['U_A_HR', 'U_B_HR']) {
      const r = await api('PATCH', `/workflows/progress/${ids[prog]}/flag`, { token: await tokenFor(u), body: { flagged: true, reason: 'secfix probe' } });
      const flagged = (await one(`SELECT flagged FROM candidate_stage_progress WHERE id = $1`, [ids[prog]])).flagged;
      await q(`UPDATE candidate_stage_progress SET flagged = false, "flagReason" = NULL WHERE id = $1`, [ids[prog]]);
      out[`${asg}/${u}`] = `${r.status}${flagged ? ' flagged' : ''}`;
    }
  }
  return JSON.stringify(out);
});

// ── SEC-09 L7: legacy employee workflow ───────────────────────────────────
secTest('WF-EMP-READ-SAME-01', { area: 'workflow', sec: ['SEC-09'], title: 'L7: own-tenant employee workflow assignment is readable' }, async () => {
  const r = await api('GET', `/workflows/employee/${ids.E_A1}/assignments`, { token: await A() });
  assertOk(r, 'GET own employee workflow');
  assert.ok(containsId(r.body, ids.EWA_A1));
});

secTest('WF-EMP-READ-CROSS-01', { area: 'workflow', sec: ['SEC-09'], title: 'L7: tenant-B employee workflow assignment is not readable' }, async () => {
  const r = await api('GET', `/workflows/employee/${ids.E_B1}/assignments`, { token: await A() });
  noForeignData(r, ['EWA_B1'], 'GET /workflows/employee/E_B1/assignments');
});

secTest('WF-EMP-APPROVE-CROSS-01', { area: 'workflow', sec: ['SEC-09'], title: 'L7: a stage of a tenant-B employee cannot be approved by a tenant-A user' }, async () => {
  const count = async () => (await q(`SELECT count(*)::int n FROM employee_stage_approvals WHERE "employeeId" = $1`, [ids.E_B1]))[0].n;
  const before = await count();
  const r = await api('POST', `/workflows/employee/${ids.E_B1}/stages/${ids.WF_B_S1}/approve`, { token: await A(), body: { notes: 'secfix cross-tenant' } });
  noForeignWrite((await count()) - before, r.status, 'employee stage approval written for a tenant-B employee');
});

secTest('WF-EMP-REMOVE-CROSS-01', { area: 'workflow', sec: ['SEC-09'], title: 'L7: a tenant-B employee cannot be removed from its workflow by a tenant-A user' }, async () => {
  const snap = () => one(`SELECT id, "workflowId", status FROM employee_workflow_assignments WHERE id = $1`, [ids.EWA_B2]);
  const before = await snap();
  need(before, 'EWA_B2 missing');
  const r = await api('DELETE', `/workflows/employee/${ids.E_B2}/assignments/${ids.WF_B}`, { token: await A() });
  rowUnchanged(before, await snap(), r.status, 'tenant-B employee workflow assignment EWA_B2');
});

// ── SEC-09 L10: unassigned-candidate picker ───────────────────────────────
// Phase 1.2 (B8, FUNC-01): the picker route used to be shadowed by
// GET /workflows/:id (tripwire WF-PICKER-ROUTE-01). It is now declared before
// :id, so the tripwire was replaced — as it instructed — by the L10 tests:
// an own-tenant positive control and the search-widening check against
// AP_B_CAND5 (both candidates share the surname token "Secfixson").
const picker = (token, query = '') => api('GET', `/workflows/unassigned-candidates${query}`, { token });

secTest('WF-PICKER-SAME-01', { area: 'workflow', sec: ['SEC-09'], title: 'L10: the picker is reachable and lists an unassigned own-tenant candidate' }, async () => {
  const r = await picker(await A(), '?search=Secfixson');
  assertOk(r, 'GET /workflows/unassigned-candidates');
  assert.ok(Array.isArray(r.body), 'the picker returns a list');
  assert.ok(containsId(r.body, ids.AP_A_CAND5), 'own-tenant unassigned candidate AP_A_CAND5 expected');
});

secTest('WF-PICKER-SEARCH-CROSS-01', { area: 'workflow', sec: ['SEC-09'], title: 'L10: a search never widens the picker to another tenant' }, async () => {
  for (const query of ['', '?search=Secfixson', `?search=Secfixson&workflowId=${ids.WF_A}`, `?search=Secfixson&workflowId=${ids.WF_GLOBAL}`]) {
    const r = await picker(await A(), query);
    assertOk(r, `GET picker${query}`);
    noForeignData(r, ['AP_B_CAND5', 'AP_B_CAND3'], `GET /workflows/unassigned-candidates${query}`);
  }
});

secTest('WF-PICKER-FOREIGN-WF-01', { area: 'workflow', sec: ['SEC-09'], title: 'L10: a foreign workflowId cannot select another tenant\'s pool' }, async () => {
  const r = await picker(await A(), `?search=Secfixson&workflowId=${ids.WF_B}`);
  noForeignData(r, ['AP_B_CAND5', 'AP_B_CAND3'], 'GET picker with workflowId=WF_B');
  assertDenied(r, 'picker with a tenant-B workflowId');
});

// ── SEC-09 L12: platform tenant-filter semantics (decision) ──────────────
// BD01-L12-SYSADMIN-PICKER was a decision probe; BD-01 is decided (System
// Admin is a TENANT administrator), so it is now a security test.
secTest('WF-PICKER-SYSADMIN-01', { area: 'workflow', sec: ['SEC-09', 'SEC-11'], title: 'L12 (BD-01): a tenant-A "System Admin" (no PlatformAdmin row) sees only tenant-A candidates in the picker' }, async () => {
  const r = await picker(await tokenFor('U_A_SYSADMIN'), '?search=Secfixson');
  assertOk(r, 'GET picker as tenant-A System Admin');
  assert.ok(containsId(r.body, ids.AP_A_CAND5), 'own-tenant candidate AP_A_CAND5 expected (positive control)');
  noForeignData(r, ['AP_B_CAND5', 'AP_B_CAND3'], 'GET picker as tenant-A System Admin');
});

// ── SEC-09 L11: legacy /workflow module ──────────────────────────────────
secTest('WF-LEGACY-PEOPLE-SAME-01', { area: 'workflow', sec: ['SEC-09'], title: 'L11: legacy stage people list shows the own-tenant employee' }, async () => {
  const r = await api('GET', `/workflow/stages/${ids.ST_SECFIX}/people`, { token: await A() });
  assertOk(r, 'GET /workflow/stages/:id/people');
  assert.ok(containsId(r.body, ids.E_A1));
});

secTest('WF-LEGACY-PEOPLE-CROSS-01', { area: 'workflow', sec: ['SEC-09'], title: 'L11: legacy stage people list excludes tenant-B employees' }, async () => {
  const r = await api('GET', `/workflow/stages/${ids.ST_SECFIX}/people`, { token: await A() });
  assertOk(r, 'GET /workflow/stages/:id/people');
  noForeignData(r, ['E_B1'], 'GET /workflow/stages/ST_SECFIX/people');
});

secTest('WF-LEGACY-TIMELINE-CROSS-01', { area: 'workflow', sec: ['SEC-09'], title: 'L11: legacy timeline of a tenant-B employee is not readable' }, async () => {
  const path = `/workflow/timeline/${ids.E_B1}`;
  const r = await api('GET', path, { token: await A() });
  // Phase 1.2: the request must now be REFUSED (stricter than before), and the
  // refusal must carry no tenant-B data. The global exception filter echoes
  // the caller's own request URL (`/api/v1` + path, exactly as lib/http.mjs
  // sends it) in a top-level `path` field; that echo — and only when it is
  // exactly this request's URL — is not server data and is left out of the
  // leak scan. Every other field of the body is scanned as before.
  assertDenied(r, 'GET tenant-B employee timeline');
  const sentUrl = `/api/v1${path}`;
  const body = r.body && typeof r.body === 'object' && r.body.path === sentUrl ? { ...r.body, path: undefined } : r.body;
  noForeignData(r, ['E_B1', 'ES_B1'], 'GET /workflow/timeline/E_B1', { body });
});

secTest('WF-LEGACY-OVERVIEW-CROSS-01', { area: 'workflow', sec: ['SEC-09'], title: 'L11: legacy overview counts only own-tenant employees' }, async () => {
  const r = await api('GET', '/workflow/overview', { token: await A() });
  assertOk(r, 'GET /workflow/overview');
  const list = Array.isArray(r.body) ? r.body : (r.body?.data ?? r.body?.stages ?? []);
  const row = (Array.isArray(list) ? list : []).find((x) => x?.id === ids.ST_SECFIX || x?.stage?.id === ids.ST_SECFIX);
  need(row, 'overview does not list the SECFIX stage template; the probe cannot discriminate');
  const inProgress = Number(row.inProgress ?? row.counts?.inProgress ?? row.employeesInProgress ?? row.inProgressCount);
  need(Number.isFinite(inProgress), `overview row has no in-progress count: ${JSON.stringify(row).slice(0, 200)}`);
  violation('NO_FOREIGN_DATA', inProgress <= 1, `in-progress count ${inProgress} includes tenant-B employees`, { status: r.status, leaked: ['count'], count: inProgress });
});

// Phase 4 (BD-06, approved): global templates are usable by every tenant, so a
// PlatformAdmin filtering the list to tenant A sees A's workflows AND the
// global templates, never tenant B's. Replaces the decision probe
// BD06-L12-PLATFORM-TENANT-FILTER.
secTest('BD06-L12-PLATFORM-TENANT-FILTER-01', { area: 'workflow', sec: ['SEC-09', 'BD-06'], title: 'L12: PlatformAdmin workflow list filtered to tenant A includes A and the global templates, not B' }, async () => {
  const r = await api('GET', `/workflows?tenantId=${ids.T_A}`, { token: await tokenFor('U_PLATFORM') });
  assertOk(r, 'filtered list');
  violation('OWN_AND_GLOBAL', containsId(r.body, ids.WF_A) && containsId(r.body, ids.WF_GLOBAL), 'tenant A workflow or global template missing');
  violation('NO_FOREIGN_TENANT', !containsId(r.body, ids.WF_B), 'tenant B workflow listed under the tenant-A filter');
});
