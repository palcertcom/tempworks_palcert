// Phase 1.3 Package A — REV-042: atomic approval decisions.
//
// An approval decision shares the transition's concurrency controls: the
// per-candidate lock `tw:wf-assign:<candidateId>` and the workflow
// configuration lock `tw:wf-config:<workflowId>` (shared for transitions and
// decisions, exclusive for configuration changes). The tests are made
// deterministic by HOLDING the lock from the test's own database session:
// the request under test is parked at the lock (asserted: it does not finish
// while the lock is held), the competing state change is committed, then the
// lock is released and the outcome is checked against the committed state.
// A request that completes while the lock is held is itself a violation (it
// decided without the shared concurrency control).
import { after } from 'node:test';
import { secTest, assert, assertOk, need, violation } from '../lib/harness.mjs';
import { api, ids, tokenFor } from '../lib/http.mjs';
import { one, q, closeDb, holdAdvisoryLock } from '../lib/db.mjs';

after(closeDb);

const PARK_MS = 1500;
const ok = (r) => r.status >= 200 && r.status < 300;
const candLock = (cand) => `tw:wf-assign:${cand}`;
const cfgLock = (wf) => `tw:wf-config:${wf}`;
const approvalsOf = (progressId) => q(`SELECT "approvedById", decision FROM candidate_stage_approvals WHERE "progressId" = $1 ORDER BY "createdAt"`, [progressId]);
const progressOf = (asg) => q(`SELECT "stageId", status FROM candidate_stage_progress WHERE "assignmentId" = $1 ORDER BY "createdAt"`, [asg]);

/** Start a request and report whether it settled within `ms`. */
function track(promise) {
  const t = { settled: false, promise };
  promise.then(() => { t.settled = true; }, () => { t.settled = true; });
  return t;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function parked(tracks, what) {
  await sleep(PARK_MS);
  violation('ATOMIC_APPROVAL', tracks.every((t) => !t.settled), `${what} completed while the shared lock was held (decided outside the concurrency control)`);
}

const approve = async (progressId, decision = 'APPROVED', user = 'U_A_HR') =>
  api('POST', `/workflows/progress/${progressId}/approve`, { token: await tokenFor(user), body: { decision, notes: 'secfix rev042' } });
const advance = async (asg, stageId) =>
  api('POST', `/workflows/assignments/${asg}/advance`, { token: await tokenFor('U_A_HR'), body: { stageId } });

secTest('REV042-APPROVAL-AFTER-CLOSE-01', { area: 'workflows', sec: ['SEC-33'], title: 'an approval racing the stage close is never recorded on the closed stage' }, async () => {
  const p1 = ids.ASG_CC_CLOSE_P1;
  need((await approvalsOf(p1)).length === 0, 'ASG_CC_CLOSE must start without approvals');
  const lock = await holdAdvisoryLock(candLock(ids.AP_A_CAND13));
  let t;
  try {
    t = track(approve(p1));
    await parked([t], 'approval');
    // The competing transition commits first: the candidate leaves stage 1.
    await q(`UPDATE candidate_stage_progress SET status = 'COMPLETED', "completedAt" = now() WHERE id = $1`, [p1]);
  } finally { await lock.release(); }
  const r = await t.promise;
  violation('ATOMIC_APPROVAL', !ok(r), `approval accepted on a stage closed before it was decided (status ${r.status})`);
  assert.equal(r.status, 409, `expected 409 WORKFLOW.PROGRESS_NOT_OPEN, got ${r.status}`);
  violation('ATOMIC_APPROVAL', (await approvalsOf(p1)).length === 0, 'an approval row was written on the closed stage');
});

secTest('REV042-DUPLICATE-DECISIONS-01', { area: 'workflows', sec: ['SEC-33'], title: 'eight parallel decisions by the same approver leave exactly one decision row' }, async () => {
  const p1 = ids.ASG_CC_DUP_P1;
  need((await approvalsOf(p1)).length === 0, 'ASG_CC_DUP must start without approvals');
  const lock = await holdAdvisoryLock(candLock(ids.AP_A_CAND14));
  let ts;
  try {
    ts = Array.from({ length: 8 }, () => track(approve(p1)));
    await parked(ts, 'a parallel approval');
  } finally { await lock.release(); }
  const rs = await Promise.all(ts.map((t) => t.promise));
  need(rs.every(ok), `parallel identical approvals must each be accepted (statuses ${rs.map((r) => r.status).join(',')})`);
  const rows = await approvalsOf(p1);
  violation('ATOMIC_APPROVAL', rows.length === 1, `${rows.length} decision rows for one approver (expected exactly 1)`);
  assert.equal(rows[0].approvedById, ids.U_A_HR);
});

secTest('REV042-REVOKE-VS-ADVANCE-01', { area: 'workflows', sec: ['SEC-33'], title: 'a revocation racing an advance: never both succeed; the outcome matches the committed decision' }, async () => {
  const p1 = ids.ASG_CC_REVOKE_P1;
  assertOk(await approve(p1), 'initial approval');
  need((await approvalsOf(p1)).map((a) => a.decision).join() === 'APPROVED', 'ASG_CC_REVOKE must hold one APPROVED decision');
  const lock = await holdAdvisoryLock(candLock(ids.AP_A_CAND15));
  let rev, adv;
  try {
    rev = track(approve(p1, 'REJECTED'));
    await sleep(300); // the revocation queues at the lock first
    adv = track(advance(ids.ASG_CC_REVOKE, ids.WF_A_CC_S2));
    await parked([rev, adv], 'revocation / advance');
  } finally { await lock.release(); }
  const [rr, ra] = [await rev.promise, await adv.promise];
  violation('ATOMIC_APPROVAL', !(ok(rr) && ok(ra)), `revocation (${rr.status}) and advance (${ra.status}) both succeeded`);
  const rows = await approvalsOf(p1);
  const prog = await progressOf(ids.ASG_CC_REVOKE);
  const reachedS2 = prog.some((x) => x.stageId === ids.WF_A_CC_S2);
  if (ok(ra)) violation('ATOMIC_APPROVAL', rows.every((a) => a.decision === 'APPROVED'), 'advanced while the counted approval was revoked');
  else violation('ATOMIC_APPROVAL', !reachedS2, 'advance refused but stage 2 progress exists');
  // FIFO at the lock: the revocation was queued first, so it is decided first.
  assert.ok(ok(rr) && !ok(ra) && ra.status === 403, `expected revocation 2xx then advance 403 APPROVAL_PENDING; got ${rr.status}/${ra.status}`);
});

secTest('REV042-CONFIG-CHANGE-01', { area: 'workflows', sec: ['SEC-33', 'SEC-34'], title: 'decisions and transitions use the configuration committed before them, never one being replaced' }, async () => {
  const wf = ids.WF_A_CFG, s1 = ids.WF_A_CFG_S1, p1 = ids.ASG_CC_CFG_P1;
  need((await approvalsOf(p1)).length === 0, 'ASG_CC_CFG must start without approvals');
  // (a) The approver is removed by a configuration change that commits while
  //     their decision is in flight: the decision is refused, nothing written.
  let lock = await holdAdvisoryLock(cfgLock(wf));
  let t;
  try {
    t = track(approve(p1));
    await parked([t], 'approval');
    await q(`DELETE FROM workflow_stage_users WHERE "stageId" = $1`, [s1]);
    await q(`INSERT INTO workflow_stage_users ("stageId", "userId", role) VALUES ($1, $2, 'APPROVER')`, [s1, ids.U_A_SYSADMIN]);
  } finally { await lock.release(); }
  const r = await t.promise;
  violation('ATOMIC_APPROVAL', !ok(r), `decision by a removed approver accepted (status ${r.status})`);
  violation('ATOMIC_APPROVAL', (await approvalsOf(p1)).length === 0, 'decision row written by a removed approver');

  // (b) Restore U_A_HR as the only approver; their approval satisfies ANY/1.
  //     An advance in flight while the rule becomes ALL with a second
  //     approver must be decided on the NEW rule (1 of 2 → refused).
  await q(`DELETE FROM workflow_stage_users WHERE "stageId" = $1`, [s1]);
  await q(`INSERT INTO workflow_stage_users ("stageId", "userId", role) VALUES ($1, $2, 'APPROVER')`, [s1, ids.U_A_HR]);
  assertOk(await approve(p1), 'approval by the restored approver');
  lock = await holdAdvisoryLock(cfgLock(wf));
  try {
    t = track(advance(ids.ASG_CC_CFG, ids.WF_A_CFG_S2));
    await parked([t], 'advance');
    await q(`INSERT INTO workflow_stage_users ("stageId", "userId", role) VALUES ($1, $2, 'APPROVER')`, [s1, ids.U_A_SYSADMIN]);
    await q(`UPDATE workflow_stages SET "approvalMode" = 'ALL' WHERE id = $1`, [s1]);
  } finally { await lock.release(); }
  const a = await t.promise;
  violation('ATOMIC_APPROVAL', !ok(a), `advance decided on the replaced configuration (status ${a.status})`);
  assert.equal(a.status, 403, `expected 403 WORKFLOW.APPROVAL_PENDING, got ${a.status}`);
  violation('ATOMIC_APPROVAL', !(await progressOf(ids.ASG_CC_CFG)).some((x) => x.stageId === ids.WF_A_CFG_S2), 'stage 2 progress created');

  // (c) The configuration API itself takes the exclusive lock: a stage update
  //     waits while a transition holds the shared lock.
  const shared = await holdAdvisoryLock(cfgLock(wf), { shared: true });
  let u;
  try {
    u = track(api('PATCH', `/workflows/stages/${s1}`, { token: await tokenFor('U_A_HR'), body: { approvalMode: 'ANY' } }));
    await parked([u], 'stage configuration update');
  } finally { await shared.release(); }
  const ur = await u.promise;
  need(ok(ur), `stage update must succeed once the transition finished (status ${ur.status})`);
  assert.equal((await one(`SELECT "approvalMode" FROM workflow_stages WHERE id = $1`, [s1])).approvalMode, 'ANY');
});
