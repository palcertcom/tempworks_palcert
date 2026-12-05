// Phase 3 Package B — TW-009 verification-reversal corrections (BD-24).
//   REV-050 workflow impact: modern candidate / employee workflows
//           (CandidateWorkflowAssignment → CandidateStageProgress →
//           WorkflowStage.requiredDocs; EmployeeWorkflowAssignment +
//           EmployeeStageApproval) and the legacy stage templates. Only a
//           COMPLETED stage of the SAME owner, in the owner's tenant, that
//           REQUIRED the document type is flagged; nothing is rolled back.
//   REV-051 compliance alerts: owner-tenant attribution, one open review
//           alert per document, severity never lowered, resolution on the
//           next decision, audit consistency.
//   Dedicated permission documents:revert-verification: positive and
//           negative callers, and the frontend's visibility rule evaluated
//           on /auth/me equals the server's decision.
import { after, before } from 'node:test';
import { secTest, assert, assertOk, violation, need } from '../lib/harness.mjs';
import { api, ids, login, payloadOf } from '../lib/http.mjs';
import { q, one, closeDb } from '../lib/db.mjs';
import { p2id, docTypes, employee, applicant, document, rowOf, codeOf } from '../lib/phase2.mjs';

after(closeDb);

const P = {};
let seeded;
async function seed() {
  if (seeded) return seeded;
  seeded = (async () => {
    const t = await docTypes();
    P.TX = t.X; P.TY = t.Y;
    P.CA = await applicant('P3R_CA', { tenant: 'A', agency: 'AG_A1', tier: 'CANDIDATE', firstName: 'Ondrej', lastName: 'Revertcand' });
    P.CA2 = await applicant('P3R_CA2', { tenant: 'A', agency: 'AG_A1', tier: 'CANDIDATE', firstName: 'Ondrej', lastName: 'Revertother' });
    P.CA_SRC = await applicant('P3R_CA_SRC', { tenant: 'A', agency: 'AG_A1', tier: 'CANDIDATE', firstName: 'Ondrej', lastName: 'Revertsource' });
    P.EA = await employee('P3R_EA', { tenant: 'A', agency: 'AG_A1', firstName: 'Ondrej', lastName: 'Revertemp' });
    P.EA_CONV = await employee('P3R_EA_CONV', { tenant: 'A', agency: 'AG_A1', firstName: 'Ondrej', lastName: 'Revertconv' });
    P.EA_WF = await employee('P3R_EA_WF', { tenant: 'A', agency: 'AG_A1', firstName: 'Ondrej', lastName: 'Revertewf' });
    P.EB = await employee('P3R_EB', { tenant: 'B', agency: 'AG_B1', firstName: 'Ondrej', lastName: 'Revertb' });
    await q(`UPDATE applicants SET "convertedToEmployeeId" = $1 WHERE id = $2`, [P.EA_CONV, P.CA_SRC]);

    // Modern workflow in tenant A: S1 requires X (required), S2 requires Y,
    // S3 lists X as optional; a tenant-B workflow requiring X.
    const wf = async (label, tenant) => {
      await q(`INSERT INTO workflows (id, name, "tenantId", "updatedAt") VALUES ($1, $2, $3, now()) ON CONFLICT (id) DO NOTHING`, [p2id(label), `P3 synthetic ${label}`, tenant ? ids[`T_${tenant}`] : null]);
      return p2id(label);
    };
    const stage = async (label, wfId, order, req) => {
      await q(`INSERT INTO workflow_stages (id, "workflowId", name, "order", "updatedAt") VALUES ($1, $2, $3, $4, now()) ON CONFLICT (id) DO NOTHING`, [p2id(label), wfId, `P3 ${label}`, order]);
      for (const [typeId, required] of req) {
        await q(`INSERT INTO workflow_stage_required_docs (id, "stageId", "documentTypeId", "isRequired") VALUES ($1, $2, $3, $4) ON CONFLICT (id) DO NOTHING`, [p2id(`${label}_${typeId === P.TX ? 'X' : 'Y'}`), p2id(label), typeId, required]);
      }
      return p2id(label);
    };
    P.WF_A = await wf('P3R_WF_A', 'A');
    P.S_X = await stage('P3R_S_X', P.WF_A, 1, [[P.TX, true]]);
    P.S_Y = await stage('P3R_S_Y', P.WF_A, 2, [[P.TY, true]]);
    P.S_XOPT = await stage('P3R_S_XOPT', P.WF_A, 3, [[P.TX, false]]);
    P.S_X2 = await stage('P3R_S_X2', P.WF_A, 4, [[P.TX, true]]);
    P.WF_B = await wf('P3R_WF_B', 'B');
    P.SB_X = await stage('P3R_SB_X', P.WF_B, 1, [[P.TX, true]]);
    return P;
  })();
  return seeded;
}
before(seed);

async function sessionToken(label) {
  const l = await login(label);
  need(l.accessToken, `login ${label} failed (HTTP ${l.status})`);
  return l.accessToken;
}
const revert = (id, body, token) => api('POST', `/documents/${id}/revert-verification`, { token, body });
const ok = (r) => r.status >= 200 && r.status < 300;
let seq = 0;
const freshDoc = (owner, ownerType = 'EMPLOYEE', extra = {}) => document(`P3R_D${++seq}`, { tenant: extra.tenant ?? 'A', ownerId: owner, ownerType, typeId: extra.typeId ?? P.TX, status: extra.status ?? 'VERIFIED', extra: extra.extra ?? {} });

async function assignment(label, candidateId, workflowId, tenant, status = 'ACTIVE') {
  await q(`INSERT INTO candidate_workflow_assignments (id, "candidateId", "workflowId", status, "tenantId") VALUES ($1, $2, $3, $4::"WorkflowAssignmentStatus", $5) ON CONFLICT (id) DO NOTHING`,
    [p2id(label), candidateId, workflowId, status, tenant ? ids[`T_${tenant}`] : null]);
  return p2id(label);
}
async function progress(label, assignmentId, stageId, status) {
  await q(`INSERT INTO candidate_stage_progress (id, "assignmentId", "stageId", status, "completedAt", "updatedAt") VALUES ($1, $2, $3, $4::"CandidateProgressStatus", $5, now()) ON CONFLICT (id) DO NOTHING`,
    [p2id(label), assignmentId, stageId, status, status === 'COMPLETED' ? new Date() : null]);
  return p2id(label);
}
const alertsOf = (docId) => q(`SELECT id, status, severity, "tenantId", message FROM compliance_alerts WHERE "documentId" = $1 AND "alertType" = 'DOCUMENT_VERIFICATION_REVERTED' ORDER BY "createdAt"`, [docId]);
const lastAudit = (docId, action = 'REVERT_DOCUMENT_VERIFICATION') => one(`SELECT "tenantId", changes FROM audit_logs WHERE action = $2 AND "entityId" = $1 ORDER BY "createdAt" DESC LIMIT 1`, [docId, action]);

// ── REV-050 workflow impact ───────────────────────────────────────────────

secTest('P3-REVERT-WF-CANDIDATE-01', { area: 'documents', sec: ['TW-009', 'REV-050', 'BD-24'], title: 'candidate workflow: a COMPLETED stage that required the type is flagged and stays completed' }, async () => {
  const token = await sessionToken('U_A_SYSADMIN');
  const asg = await assignment('P3R_ASG_CA', P.CA, P.WF_A, 'A');
  const pr = await progress('P3R_PR_CA_X', asg, P.S_X, 'COMPLETED');
  const doc = await freshDoc(P.CA, 'APPLICANT');
  const r = await revert(doc, { reason: 'synthetic modern workflow' }, token);
  assertOk(r, 'revert');
  const rv = payloadOf(r).revert;
  assert.equal(rv.workflowReview, true, 'modern completed stage not detected');
  assert.equal(rv.affectedStageCount, 1);
  assert.equal((await rowOf('candidate_stage_progress', pr)).status, 'COMPLETED', 'completed stage rolled back');
  const [al] = await alertsOf(doc);
  assert.equal(al.severity, 'HIGH');
  const audit = await lastAudit(doc);
  assert.deepEqual(audit.changes.affectedStages.map((s) => [s.source, s.stageId]), [['CANDIDATE_WORKFLOW', P.S_X]]);
  // The response names no workflow or stage (only the flag and a count).
  const txt = JSON.stringify(payloadOf(r).revert);
  assert.ok(!txt.includes(P.S_X) && !txt.includes(P.WF_A), 'stage / workflow ids in the revert response');
});

secTest('P3-REVERT-WF-UNRELATED-01', { area: 'documents', sec: ['TW-009', 'REV-050'], title: 'not flagged: other type, active (not completed) stage, optional requirement, withdrawn assignment, another owner, another tenant' }, async () => {
  const token = await sessionToken('U_A_SYSADMIN');
  // CA2: completed S_Y (requires Y), completed S_XOPT (X optional), active S_X2 (requires X).
  const asg = await assignment('P3R_ASG_CA2', P.CA2, P.WF_A, 'A');
  await progress('P3R_PR_CA2_Y', asg, P.S_Y, 'COMPLETED');
  await progress('P3R_PR_CA2_XOPT', asg, P.S_XOPT, 'COMPLETED');
  await progress('P3R_PR_CA2_X2', asg, P.S_X2, 'IN_PROGRESS');
  // A withdrawn assignment and an assignment stamped with tenant B (workflow B) — both with a completed X stage.
  const wd = await assignment('P3R_ASG_CA2_WD', P.CA2, P.WF_A, 'A', 'WITHDRAWN');
  await progress('P3R_PR_CA2_WD_X', wd, P.S_X, 'COMPLETED');
  const fb = await assignment('P3R_ASG_CA2_B', P.CA2, P.WF_B, 'B');
  await progress('P3R_PR_CA2_B_X', fb, P.SB_X, 'COMPLETED');
  const doc = await freshDoc(P.CA2, 'APPLICANT');
  const r = await revert(doc, { reason: 'synthetic unrelated stages' }, token);
  assertOk(r, 'revert');
  assert.equal(payloadOf(r).revert.workflowReview, false, `unrelated stage flagged: ${JSON.stringify((await lastAudit(doc)).changes.affectedStages)}`);
  violation('NO_FOREIGN_DATA', !(await lastAudit(doc)).changes.affectedStages.some((s) => s.workflowId === P.WF_B), 'another tenant\'s workflow evaluated');
  assert.equal((await alertsOf(doc))[0].severity, 'MEDIUM');
  // Another owner's completed stage (CA has S_X completed) never flags CA2's document of type Y.
  const docY = await freshDoc(P.CA2, 'APPLICANT', { typeId: P.TY });
  const ry = await revert(docY, { reason: 'synthetic other type' }, token);
  assertOk(ry, 'revert Y');
  assert.equal(payloadOf(ry).revert.workflowReview, true, 'CA2 completed S_Y (requires Y): must be flagged');
  assert.equal(payloadOf(ry).revert.affectedStageCount, 1);
});

secTest('P3-REVERT-WF-EMPLOYEE-01', { area: 'documents', sec: ['TW-009', 'REV-050'], title: 'employee documents: employee workflow approvals and the converted candidate\'s completed stages are flagged' }, async () => {
  const token = await sessionToken('U_A_SYSADMIN');
  // Converted employee: the source applicant's completed X stage counts.
  const asg = await assignment('P3R_ASG_SRC', P.CA_SRC, P.WF_A, 'A', 'COMPLETED');
  await progress('P3R_PR_SRC_X', asg, P.S_X, 'COMPLETED');
  const dc = await freshDoc(P.EA_CONV);
  const rc = await revert(dc, { reason: 'synthetic converted' }, token);
  assertOk(rc, 'revert converted');
  assert.equal(payloadOf(rc).revert.workflowReview, true, 'converted candidate stage not detected');
  // Employee workflow with an approval on the X stage.
  await q(`INSERT INTO employee_workflow_assignments (id, "employeeId", "workflowId", status, "tenantId") VALUES ($1, $2, $3, 'ACTIVE', $4) ON CONFLICT (id) DO NOTHING`, [p2id('P3R_EWA'), P.EA_WF, P.WF_A, ids.T_A]);
  const de = await freshDoc(P.EA_WF);
  const r0 = await revert(de, { reason: 'synthetic before approval' }, token);
  assertOk(r0, 'revert before approval');
  assert.equal(payloadOf(r0).revert.workflowReview, false, 'unapproved employee stage flagged');
  await q(`INSERT INTO employee_stage_approvals (id, "employeeId", "stageId", "approvedById") VALUES ($1, $2, $3, $4) ON CONFLICT (id) DO NOTHING`, [p2id('P3R_ESA'), P.EA_WF, P.S_X, ids.U_A_HR]);
  const de2 = await freshDoc(P.EA_WF);
  const r1 = await revert(de2, { reason: 'synthetic after approval' }, token);
  assertOk(r1, 'revert after approval');
  assert.equal(payloadOf(r1).revert.workflowReview, true, 'approved employee stage not detected');
  // Plain employee without any workflow: not flagged.
  const dp = await freshDoc(P.EA);
  assert.equal(payloadOf(await revert(dp, { reason: 'synthetic none' }, token)).revert.workflowReview, false);
});

// ── REV-051 compliance alerts ─────────────────────────────────────────────

secTest('P3-REVERT-ALERT-01', { area: 'documents', sec: ['TW-009', 'REV-051'], title: 'one open review alert per document; severity never lowered; owner-tenant attribution; audit names the alert' }, async () => {
  const token = await sessionToken('U_A_SYSADMIN');
  // A legacy document without a tenant stamp: the alert carries the owner's tenant.
  const doc = await freshDoc(P.EA);
  await q(`UPDATE documents SET "tenantId" = NULL WHERE id = $1`, [doc]);
  // A pre-existing OPEN review alert (e.g. from before the fix) with HIGH severity.
  await q(`INSERT INTO compliance_alerts (id, "entityType", "entityId", "documentId", "alertType", severity, message, status, "tenantId", "updatedAt")
           VALUES ($1, 'EMPLOYEE', $2, $3, 'DOCUMENT_VERIFICATION_REVERTED', 'HIGH', 'synthetic earlier review', 'ACKNOWLEDGED', NULL, now())`, [p2id('P3R_AL_OLD'), P.EA, doc]);
  const r = await revert(doc, { reason: 'synthetic dedupe' }, token);
  assertOk(r, 'revert');
  const al = await alertsOf(doc);
  assert.equal(al.length, 1, `duplicate review alerts: ${al.length}`);
  assert.equal(al[0].status, 'OPEN', 'the acknowledged review alert is reopened, not duplicated');
  assert.equal(al[0].severity, 'HIGH', 'severity lowered by a reversal without workflow impact');
  assert.equal(al[0].tenantId, ids.T_A, 'alert not attributed to the owner tenant');
  const audit = await lastAudit(doc);
  assert.equal(audit.tenantId, ids.T_A, 'audit tenant');
  assert.deepEqual(audit.changes.complianceAlert, { id: al[0].id, action: 'UPDATED' });
  assert.equal((await rowOf('documents', doc)).entityId, P.EA, 'owner changed');
});

secTest('P3-REVERT-ALERT-02', { area: 'documents', sec: ['TW-009', 'REV-051'], title: 'the next decision resolves the review alert (verify or reject); other alerts keep their existing rules' }, async () => {
  const token = await sessionToken('U_A_SYSADMIN');
  const hr = await sessionToken('U_A_HR');
  for (const action of ['VERIFY', 'REJECT']) {
    const doc = await freshDoc(P.EA);
    await q(`INSERT INTO compliance_alerts (id, "entityType", "entityId", "documentId", "alertType", severity, message, status, "tenantId", "updatedAt")
             VALUES ($1, 'EMPLOYEE', $2, $3, 'DOCUMENT_EXPIRY', 'MEDIUM', 'synthetic expiry alert', 'OPEN', $4, now())`, [p2id(`P3R_EXP_${action}`), P.EA, doc, ids.T_A]);
    assertOk(await revert(doc, { reason: `synthetic ${action}` }, token), 'revert');
    const [al] = await alertsOf(doc);
    assert.equal(al.status, 'OPEN');
    await q(`UPDATE compliance_alerts SET status = 'ACKNOWLEDGED' WHERE id = $1`, [al.id]);
    const v = await api('POST', `/documents/${doc}/verify`, { token: hr, body: action === 'VERIFY' ? { action } : { action, reason: 'synthetic re-decision' } });
    assertOk(v, `${action} after revert`);
    const after = await one(`SELECT status, "resolvedById" FROM compliance_alerts WHERE id = $1`, [al.id]);
    assert.equal(after.status, 'RESOLVED', `${action}: acknowledged review alert not resolved`);
    assert.equal(after.resolvedById, ids.U_A_HR);
    const exp = await one(`SELECT status FROM compliance_alerts WHERE id = $1`, [p2id(`P3R_EXP_${action}`)]);
    assert.equal(exp.status, action === 'VERIFY' ? 'RESOLVED' : 'OPEN', `${action}: expiry alert handling changed`);
    const audit = await lastAudit(doc, action === 'VERIFY' ? 'VERIFY_DOCUMENT' : 'REJECT_DOCUMENT');
    assert.equal(audit.changes.resolvedAlerts, action === 'VERIFY' ? 2 : 1, `${action}: audit resolvedAlerts`);
    // A second reversal after the decision opens exactly one new review alert.
    assertOk(await revert(doc, { reason: `synthetic second ${action}` }, token), 'second revert');
    const all = await alertsOf(doc);
    assert.equal(all.filter((a) => a.status === 'OPEN').length, 1, `${action}: open review alerts after a second reversal`);
  }
});

// ── dedicated permission ──────────────────────────────────────────────────

async function withRolePermission(roleName, permName, fn) {
  const role = await one(`SELECT id FROM roles WHERE name = $1`, [roleName]);
  const perm = await one(`SELECT id FROM permissions WHERE name = $1`, [permName]);
  need(role && perm, `fixture role ${roleName} or permission ${permName} missing`);
  const existed = await one(`SELECT 1 AS x FROM role_permissions WHERE "roleId" = $1 AND "permissionId" = $2`, [role.id, perm.id]);
  if (!existed) await q(`INSERT INTO role_permissions ("roleId", "permissionId") VALUES ($1, $2)`, [role.id, perm.id]);
  try { return await fn(); } finally {
    if (!existed) await q(`DELETE FROM role_permissions WHERE "roleId" = $1 AND "permissionId" = $2`, [role.id, perm.id]);
  }
}
async function hasRolePermission(roleName, permName) {
  return !!(await one(`SELECT 1 AS x FROM role_permissions rp JOIN roles r ON r.id = rp."roleId" JOIN permissions p ON p.id = rp."permissionId" WHERE r.name = $1 AND p.name = $2`, [roleName, permName]));
}
/** The frontend rule (usePermissions.can) evaluated on the server's /auth/me for this session. */
async function uiShowsRevert(token) {
  const me = payloadOf(await api('GET', '/auth/me', { token }));
  const role = String(typeof me?.role === 'string' ? me.role : me?.role?.name ?? '').trim().toLowerCase();
  return role === 'system admin' || role === 'systemadmin' || (me?.permissions ?? []).includes('documents:revert-verification');
}
/** Server decision and UI visibility for one caller on a fresh VERIFIED tenant-A document. */
async function probe(label) {
  const token = await sessionToken(label);
  const doc = await freshDoc(P.EA);
  const r = await revert(doc, { reason: `synthetic permission probe ${label}` }, token);
  const row = await rowOf('documents', doc);
  return { status: r.status, allowed: ok(r), ui: await uiShowsRevert(token), row };
}

secTest('P3-REVERT-PERM-01', { area: 'documents', sec: ['TW-009', 'BD-24', 'BD-07'], title: 'System Admin, an explicitly granted non-admin role, the same role after removal, documents:update only: server decision = frontend visibility' }, async () => {
  need(!(await hasRolePermission('Compliance Officer', 'documents:revert-verification')), 'fixture: Compliance Officer already holds documents:revert-verification');
  const admin = await probe('U_A_SYSADMIN');
  assert.ok(admin.allowed && admin.ui && admin.row.status === 'PENDING', `System Admin: HTTP ${admin.status}`);
  const granted = await withRolePermission('Compliance Officer', 'documents:revert-verification', () => probe('U_A_COMPLIANCE'));
  assert.ok(granted.allowed, `granted Compliance Officer refused: HTTP ${granted.status}`);
  assert.equal(granted.ui, true, 'granted role: action hidden although the server allows it');
  assert.equal(granted.row.status, 'PENDING');
  const removed = await probe('U_A_COMPLIANCE');
  violation('ACTION_AUTHORIZATION', removed.status === 403 && removed.row.status === 'VERIFIED', `after removal: HTTP ${removed.status}, status ${removed.row.status}`);
  assert.equal(removed.ui, false, 'after removal the action is still shown');
  // documents:update (and verify) without the dedicated permission.
  const hr = await probe('U_A_HR');
  violation('ACTION_AUTHORIZATION', hr.status === 403 && hr.row.status === 'VERIFIED', `HR Manager (documents:update): HTTP ${hr.status}`);
  assert.equal(hr.ui, false);
  const upd = await withRolePermission('SECFIX Employee Reader', 'documents:update', () => probe('U_A_EMPREADER'));
  violation('ACTION_AUTHORIZATION', upd.status === 403 && upd.row.status === 'VERIFIED', `documents:update-only role: HTTP ${upd.status}`);
  assert.equal(upd.ui, false);
});

secTest('P3-REVERT-PERM-02', { area: 'documents', sec: ['TW-009', 'BD-24', 'BD-05'], title: 'foreign-tenant caller, revoked member, archived and deleted documents are refused without changes' }, async () => {
  const docA = await freshDoc(P.EA);
  const f = await revert(docA, { reason: 'synthetic foreign' }, await sessionToken('U_B_SYSADMIN'));
  violation('NO_FOREIGN_DATA', [403, 404].includes(f.status), `tenant-B admin on a tenant-A document: HTTP ${f.status}`);
  assert.equal((await rowOf('documents', docA)).status, 'VERIFIED');
  // Revoked member: U_TRI_REV is HR Manager in A and C, REMOVED in B. With the
  // dedicated permission granted to HR Manager, an A document is allowed
  // (positive control) and a B document is refused.
  const docB = await freshDoc(P.EB, 'EMPLOYEE', { tenant: 'B' });
  await withRolePermission('HR Manager', 'documents:revert-verification', async () => {
    const tok = await sessionToken('U_TRI_REV');
    const own = await freshDoc(P.EA);
    const rOwn = await revert(own, { reason: 'synthetic revoked control' }, tok);
    assert.ok(ok(rOwn), `positive control (tenant A): HTTP ${rOwn.status}`);
    const rB = await revert(docB, { reason: 'synthetic revoked' }, tok);
    violation('NO_FOREIGN_DATA', [403, 404].includes(rB.status), `REMOVED membership reverted a tenant-B document: HTTP ${rB.status}`);
    const rB2 = await api('POST', `/documents/${docB}/revert-verification?tenantId=${ids.T_B}`, { token: tok, body: { reason: 'synthetic revoked explicit' } });
    violation('NO_FOREIGN_DATA', [400, 403, 404].includes(rB2.status), `REMOVED membership with ?tenantId=B: HTTP ${rB2.status}`);
  });
  assert.equal((await rowOf('documents', docB)).status, 'VERIFIED', 'tenant-B document changed');
  const admin = await sessionToken('U_A_SYSADMIN');
  const arch = await freshDoc(P.EA, 'EMPLOYEE', { extra: { archivedAt: new Date() } });
  const ra = await revert(arch, { reason: 'synthetic archived' }, admin);
  assert.ok(ra.status === 400 && codeOf(ra) === 'DOCUMENT.REVERT_NOT_ALLOWED', `archived: HTTP ${ra.status} ${codeOf(ra)}`);
  const del = await freshDoc(P.EA, 'EMPLOYEE', { extra: { deletedAt: new Date() } });
  const rd = await revert(del, { reason: 'synthetic deleted' }, admin);
  assert.equal(rd.status, 404, `deleted: HTTP ${rd.status}`);
  for (const id of [arch, del]) {
    assert.equal((await rowOf('documents', id)).status, 'VERIFIED');
    assert.equal((await alertsOf(id)).length, 0, 'refused revert left an alert');
    assert.ok(!(await lastAudit(id)), 'refused revert left an audit record');
  }
});
