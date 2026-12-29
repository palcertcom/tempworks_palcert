// Phase 4 Package D — BD-31 (approved 2026-12-05) with BD-20.
//   * No forward stage transition bypasses the mandatory documents (stage ∪
//     job type ∪ job ad, canonical resolver) or the mandatory approvals —
//     on advance, on the generic progress update and on the board's
//     "Complete stage" action.
//   * A requiresApproval stage without an eligible approver cannot be
//     completed (also: approvers configured but none a member of the tenant).
//   * Skipping is prohibited (advance past an uncompleted active stage, or a
//     SKIPPED status); historical completed stages are preserved.
//   * The legacy stage-template auto-complete never bypasses approvals and
//     uses the same resolver.
//   * The documents gate is decided inside the transition's serialisation:
//     a document archived while a transition waits is seen by that transition.
// Backward transitions keep the pre-Phase-4 rules (not decided by BD-31).
// All data is synthetic (label P4T_*).
import { after, before } from 'node:test';
import { secTest, assert, assertOk, violation, need } from '../lib/harness.mjs';
import { api, ids, tokenFor, payloadOf } from '../lib/http.mjs';
import { q, one, closeDb, holdAdvisoryLock } from '../lib/db.mjs';
import { applicant, document, codeOf, p2id } from '../lib/phase2.mjs';
import { docType, jobType, workflowWith } from '../lib/phase4.mjs';

after(closeDb);

const HR = () => tokenFor('U_A_HR');
const T = {};
let ready;
async function setup() {
  if (ready) return ready;
  ready = (async () => {
    T.D1 = await docType('P4T_D1', 'P4 Transition Passport');
    T.D2 = await docType('P4T_D2', 'P4 Transition Medical');
    T.JT = await jobType('P4T_JT', ['P4 Transition Medical']);
    // S1 needs D1 (no approval) → S2 (no requirement) → S3 final.
    T.WF = await workflowWith('P4T_WF', 'A', [{ name: 'Documents', requiredDocs: [T.D1.id] }, { name: 'Interview' }, { name: 'Placement', isFinal: true }]);
    // S2 inactive: S1 → S3 is the next active stage.
    T.WFI = await workflowWith('P4T_WFI', 'A', [{ name: 'One' }, { name: 'Inactive', isActive: false }, { name: 'Three', isFinal: true }]);
    // S1 requires approval; its only approver is a tenant-B user (not eligible for tenant A).
    T.WFX = await workflowWith('P4T_WFX', 'A', [{ name: 'Foreign approver', requiresApproval: true, approvers: ['U_B_HR'] }, { name: 'Next', isFinal: true }]);
    // S1 requires approval with an eligible approver (board complete must wait for the approval).
    T.WFA = await workflowWith('P4T_WFA', 'A', [{ name: 'Approval', requiresApproval: true, approvers: ['U_A_HR'] }, { name: 'Next', isFinal: true }]);
    // S1 responsible-only (responsibleAny = false, responsible U_A_HR).
    T.WFR = await workflowWith('P4T_WFR', 'A', [{ name: 'Owned', responsible: ['U_A_HR'] }, { name: 'Next', isFinal: true }]);
    await q(`UPDATE workflow_stages SET "responsibleAny" = false WHERE id = $1`, [T.WFR.stages[0]]);
    return T;
  })();
  return ready;
}
before(setup);

async function onWorkflow(label, wf, extra = {}) {
  const cand = await applicant(label, { tenant: 'A', agency: 'AG_A1', tier: 'CANDIDATE', firstName: 'Teo', lastName: `Prechod${label.slice(-3)}`, extra });
  assertOk(await api('POST', '/workflows/assign', { token: await HR(), body: { candidateId: cand, workflowId: wf.id } }), `assign ${label}`);
  const asg = await one(`SELECT id FROM candidate_workflow_assignments WHERE "candidateId" = $1`, [cand]);
  return { cand, asg: asg.id };
}
const rows = (asg) => q(`SELECT id, "stageId", status, "completedAt" FROM candidate_stage_progress WHERE "assignmentId" = $1 ORDER BY "enteredAt", id`, [asg]);
const openProgress = async (asg) => (await one(`SELECT id, "stageId" FROM candidate_stage_progress WHERE "assignmentId" = $1 AND status IN ('ACTIVE','IN_PROGRESS') `, [asg]));
const advance = async (asg, stageId, token) => api('POST', `/workflows/assignments/${asg}/advance`, { token: token ?? await HR(), body: { stageId } });
const complete = async (progressId, token) => api('POST', `/workflows/progress/${progressId}/complete`, { token: token ?? await HR() });
const patch = async (progressId, status) => api('PATCH', `/workflows/progress/${progressId}`, { token: await HR(), body: { status } });

secTest('P4-TRANSITION-DOCS-GATE-01', { area: 'workflow', sec: ['BD-31', 'BD-20'], title: 'advance, PATCH COMPLETED and board complete are refused until every mandatory document is VERIFIED (pending / expired / procurement never pass); nothing changes on refusal' }, async (ctx) => {
  const { cand, asg } = await onWorkflow('P4T_DOCS', T.WF);
  const p1 = await openProgress(asg);
  const before = await rows(asg);
  const tries = async (what) => {
    const out = [await advance(asg, T.WF.stages[1]), await patch(p1.id, 'COMPLETED'), await complete(p1.id)];
    ctx.note(`${what}: ${out.map((r) => `${r.status} ${codeOf(r) ?? ''}`).join(' | ')}`);
    violation('DOCUMENTS_GATE', out.every((r) => r.status === 409 && codeOf(r) === 'WORKFLOW.REQUIRED_DOCUMENTS_MISSING'), `${what}: a transition passed or was refused for another reason`);
    violation('NOTHING_CHANGED', JSON.stringify(await rows(asg)) === JSON.stringify(before), `${what}: progress changed on a refused transition`);
  };
  await tries('no document');
  const pending = await document('P4T_DOCS_PENDING', { tenant: 'A', ownerType: 'APPLICANT', ownerId: cand, typeId: T.D1.id, status: 'PENDING' });
  await tries('pending document');
  assertOk(await api('PUT', '/document-procurements', { token: await HR(), body: { ownerType: 'APPLICANT', ownerId: cand, documentTypeId: T.D1.id, status: 'RECEIVED' } }), 'procurement RECEIVED');
  await tries('procurement RECEIVED');
  await document('P4T_DOCS_EXPIRED', { tenant: 'A', ownerType: 'APPLICANT', ownerId: cand, typeId: T.D1.id, status: 'VERIFIED', expiryDate: new Date(Date.now() - 3 * 86400000) });
  await tries('expired verified document');
  const refused = await advance(asg, T.WF.stages[1]);
  assert.ok(Array.isArray(refused.body?.params?.missing) && refused.body.params.missing.some((m) => m.documentTypeId === T.D1.id), 'the refusal lists the missing document');
  // Positive control: verifying the pending document opens the gate (board complete → next stage).
  assertOk(await api('POST', `/documents/${pending}/verify`, { token: await HR(), body: { action: 'VERIFY' } }), 'verify');
  const ok = await complete(p1.id);
  assertOk(ok, 'board complete after verification');
  assert.equal(payloadOf(ok).action, 'ADVANCED');
  const now = await openProgress(asg);
  violation('MOVED_TO_NEXT', now?.stageId === T.WF.stages[1], 'board complete did not move the candidate to the next stage');
  const done = (await rows(asg)).find((r) => r.id === p1.id);
  violation('HISTORY_KEPT', done.status === 'COMPLETED' && !!done.completedAt, 'the completed stage was not recorded');
});

secTest('P4-TRANSITION-JOBTYPE-GATE-01', { area: 'workflow', sec: ['BD-31', 'BD-20'], title: "a job type's mandatory document gates the stage transition too (union of sources)" }, async () => {
  const { cand, asg } = await onWorkflow('P4T_JOBT', T.WF, { jobTypeId: T.JT });
  const p1 = await openProgress(asg);
  await document('P4T_JOBT_D1', { tenant: 'A', ownerType: 'APPLICANT', ownerId: cand, typeId: T.D1.id, status: 'VERIFIED' });
  const r = await complete(p1.id);
  violation('UNION_GATE', r.status === 409 && codeOf(r) === 'WORKFLOW.REQUIRED_DOCUMENTS_MISSING' && r.body?.params?.missing?.some((m) => m.documentTypeId === T.D2.id)
    && !r.body.params.missing.some((m) => m.documentTypeId === T.D1.id), `HTTP ${r.status} ${codeOf(r)}: ${JSON.stringify(r.body?.params?.missing)}`);
  await document('P4T_JOBT_D2', { tenant: 'A', ownerType: 'APPLICANT', ownerId: cand, typeId: T.D2.id, status: 'VERIFIED' });
  assertOk(await complete(p1.id), 'complete once the job-type document is verified');
});

secTest('P4-TRANSITION-NO-SKIP-01', { area: 'workflow', sec: ['BD-31'], title: 'skipping is prohibited: advance past an uncompleted active stage and SKIPPED are refused; inactive stages are not required; backward moves are unchanged' }, async (ctx) => {
  const { cand, asg } = await onWorkflow('P4T_SKIP', T.WF);
  await document('P4T_SKIP_D1', { tenant: 'A', ownerType: 'APPLICANT', ownerId: cand, typeId: T.D1.id, status: 'VERIFIED' });
  const p1 = await openProgress(asg);
  const before = await rows(asg);
  const jump = await advance(asg, T.WF.stages[2]);
  const skip = await patch(p1.id, 'SKIPPED');
  ctx.note(`jump: ${jump.status} ${codeOf(jump)}; SKIPPED: ${skip.status} ${codeOf(skip)}`);
  violation('NO_JUMP', jump.status === 409 && codeOf(jump) === 'WORKFLOW.STAGE_SKIP_NOT_ALLOWED', `advance S1 → S3 got HTTP ${jump.status} ${codeOf(jump)}`);
  violation('NO_SKIPPED', skip.status === 409 && codeOf(skip) === 'WORKFLOW.STAGE_SKIP_NOT_ALLOWED', `PATCH SKIPPED got HTTP ${skip.status} ${codeOf(skip)}`);
  violation('NOTHING_CHANGED', JSON.stringify(await rows(asg)) === JSON.stringify(before), 'progress changed on a refused skip');
  // Forward one step is allowed; backward (S2 → S1) keeps the pre-Phase-4 rules.
  assertOk(await advance(asg, T.WF.stages[1]), 'S1 → S2');
  const back = await advance(asg, T.WF.stages[0]);
  assertOk(back, 'backward S2 → S1 (unchanged semantics)');
  const hist = await rows(asg);
  violation('HISTORY_KEPT', hist.find((r) => r.id === p1.id)?.status === 'COMPLETED', 'the historical completed stage was changed');
  // Inactive stage in between: S1 → S3 is the next active stage.
  const i = await onWorkflow('P4T_SKIP_INACTIVE', T.WFI);
  assertOk(await advance(i.asg, T.WFI.stages[2]), 'an inactive stage is not a skipped stage');
});

secTest('P4-TRANSITION-FOREIGN-APPROVER-01', { area: 'workflow', sec: ['BD-31', 'SEC-34'], title: 'a requiresApproval stage whose only configured approver is not a member of the tenant has no eligible approver and cannot be completed' }, async () => {
  const { asg } = await onWorkflow('P4T_FOREIGN', T.WFX);
  const p1 = await openProgress(asg);
  for (const r of [await advance(asg, T.WFX.stages[1]), await patch(p1.id, 'COMPLETED'), await complete(p1.id)]) {
    violation('NO_ELIGIBLE_APPROVER', r.status === 409 && codeOf(r) === 'WORKFLOW.STAGE_HAS_NO_ELIGIBLE_APPROVERS', `HTTP ${r.status} ${codeOf(r)}`);
  }
  violation('STILL_OPEN', (await openProgress(asg))?.id === p1.id, 'the stage was left');
});

secTest('P4-BOARD-COMPLETE-RULES-01', { area: 'workflow', sec: ['BD-31', 'SEC-09'], title: 'board complete obeys approvals, responsibility and tenant scope; a double complete moves the candidate once' }, async (ctx) => {
  // Approval stage: refused until approved, then allowed.
  const a = await onWorkflow('P4T_BOARD_APR', T.WFA);
  const ap = await openProgress(a.asg);
  const r1 = await complete(ap.id);
  violation('APPROVAL_GATE', r1.status === 403 && codeOf(r1) === 'WORKFLOW.APPROVAL_PENDING', `HTTP ${r1.status} ${codeOf(r1)}`);
  assertOk(await api('POST', `/workflows/progress/${ap.id}/approve`, { token: await HR(), body: { decision: 'APPROVED', notes: 'p4 synthetic' } }), 'approve');
  const r2 = await complete(ap.id);
  assertOk(r2, 'complete after approval');
  // Responsible-only stage: a non-responsible same-tenant user is refused.
  const o = await onWorkflow('P4T_BOARD_RESP', T.WFR);
  const op = await openProgress(o.asg);
  const r3 = await complete(op.id, await tokenFor('U_MULTI'));
  violation('RESPONSIBLE_ONLY', r3.status === 403 && codeOf(r3) === 'WORKFLOW.RESPONSIBLE_ONLY', `HTTP ${r3.status} ${codeOf(r3)}`);
  // Tenant scope: tenant B gets 404 and nothing changes.
  const r4 = await complete(op.id, await tokenFor('U_B_HR'));
  violation('TENANT_SCOPE', r4.status === 404, `tenant B board complete: HTTP ${r4.status}`);
  violation('UNCHANGED', (await openProgress(o.asg))?.id === op.id, 'the stage was left by a refused complete');
  // Double complete (two parallel clicks): exactly one move.
  const [x, y] = await Promise.all([complete(op.id), complete(op.id)]);
  ctx.note(`parallel completes: ${x.status} ${codeOf(x) ?? ''} / ${y.status} ${codeOf(y) ?? ''}`);
  const okCount = [x, y].filter((r) => r.status >= 200 && r.status < 300).length;
  const progress = await rows(o.asg);
  violation('ONE_MOVE', okCount === 1 && progress.length === 2 && progress.filter((r) => ['ACTIVE', 'IN_PROGRESS'].includes(r.status)).length === 1,
    `${okCount} successes, ${progress.length} progress rows`);
  // Final stage: complete closes the assignment.
  const last = await openProgress(o.asg);
  const r5 = await complete(last.id);
  assertOk(r5, 'complete the final stage');
  assert.equal(payloadOf(r5).action, 'COMPLETED');
  violation('ASSIGNMENT_COMPLETED', (await one(`SELECT status FROM candidate_workflow_assignments WHERE id = $1`, [o.asg])).status === 'COMPLETED', 'final stage did not complete the assignment');
});

secTest('P4-TRANSITION-DOC-RACE-01', { area: 'workflow', sec: ['BD-31', 'BD-20'], title: 'a document archived while a transition waits for the candidate lock is seen by that transition (decision inside the serialisation)' }, async () => {
  const { cand, asg } = await onWorkflow('P4T_RACE', T.WF);
  const doc = await document('P4T_RACE_D1', { tenant: 'A', ownerType: 'APPLICANT', ownerId: cand, typeId: T.D1.id, status: 'VERIFIED' });
  const p1 = await openProgress(asg);
  const lock = await holdAdvisoryLock(`tw:wf-assign:${cand}`);
  let pending;
  try {
    pending = complete(p1.id);
    await new Promise((r) => setTimeout(r, 400));
    await q(`UPDATE documents SET "archivedAt" = now() WHERE id = $1`, [doc]);
  } finally { await lock.release(); }
  const r = await pending;
  violation('GATE_AFTER_LOCK', r.status === 409 && codeOf(r) === 'WORKFLOW.REQUIRED_DOCUMENTS_MISSING', `transition used a stale document decision: HTTP ${r.status} ${codeOf(r)}`);
  violation('STILL_OPEN', (await openProgress(asg))?.id === p1.id, 'the stage was left');
});

secTest('P4-LEGACY-AUTOCOMPLETE-01', { area: 'workflow', sec: ['BD-31', 'BD-20'], title: 'legacy stage-template auto-complete never bypasses a template approval and waits for every mandatory document of the union' }, async () => {
  const mk = async (label, approvals) => {
    const id = p2id(label);
    await q(`INSERT INTO stage_templates (id, name, "order", "isActive", "requirementsDocuments", "requirementsApprovals", "updatedAt")
             VALUES ($1, $2, $3, false, $4::text[], $5::text[], now())`, [id, `P4 Synthetic Template ${label}`, approvals.length ? 9001 : 9002, [T.D1.name], approvals]);
    return id;
  };
  const tApr = await mk('P4T_TPL_APR', ['HR approval']);
  const tPlain = await mk('P4T_TPL_PLAIN', []);
  const autoCompleted = async (cand) => (await one(`SELECT count(*)::int n FROM audit_logs WHERE action = 'WORKFLOW_STAGE_AUTO_COMPLETE' AND "entityId" = $1`, [cand])).n;
  // Template with a mandatory approval: verifying the documents never auto-completes it.
  const c1 = await applicant('P4T_TPL_C1', { tenant: 'A', agency: 'AG_A1', tier: 'CANDIDATE', firstName: 'Lea', lastName: 'Sablona', extra: { currentWorkflowStageId: tApr } });
  const d1 = await document('P4T_TPL_C1_D1', { tenant: 'A', ownerType: 'APPLICANT', ownerId: c1, typeId: T.D1.id, status: 'PENDING' });
  assertOk(await api('POST', `/documents/${d1}/verify`, { token: await HR(), body: { action: 'VERIFY' } }), 'verify');
  violation('NO_APPROVAL_BYPASS', (await autoCompleted(c1)) === 0, 'a template requiring approval was auto-completed');
  // Plain template + job type requiring D2: the template document alone does not complete it.
  const c2 = await applicant('P4T_TPL_C2', { tenant: 'A', agency: 'AG_A1', tier: 'CANDIDATE', firstName: 'Lea', lastName: 'Unia', extra: { currentWorkflowStageId: tPlain, jobTypeId: T.JT } });
  const d21 = await document('P4T_TPL_C2_D1', { tenant: 'A', ownerType: 'APPLICANT', ownerId: c2, typeId: T.D1.id, status: 'PENDING' });
  assertOk(await api('POST', `/documents/${d21}/verify`, { token: await HR(), body: { action: 'VERIFY' } }), 'verify D1');
  violation('UNION_REQUIRED', (await autoCompleted(c2)) === 0, 'auto-completed before the job-type document was verified');
  const d22 = await document('P4T_TPL_C2_D2', { tenant: 'A', ownerType: 'APPLICANT', ownerId: c2, typeId: T.D2.id, status: 'PENDING' });
  assertOk(await api('POST', `/documents/${d22}/verify`, { token: await HR(), body: { action: 'VERIFY' } }), 'verify D2');
  violation('POSITIVE_CONTROL', (await autoCompleted(c2)) === 1, 'not auto-completed once every mandatory document was verified');
});
