import assert from 'node:assert/strict';
async function behindWriter(c, write, remove) {
  await c.query('BEGIN');
  let pending;
  try {
    await c.query(`SELECT id FROM workflow_stages WHERE id='waiting' FOR SHARE`);
    await write();
    pending = remove();
    pending.catch(() => {});
    const deadline = Date.now() + 8000;
    for (;;) {
      const { rows } = await c.query(`SELECT EXISTS (SELECT FROM pg_stat_activity a
      JOIN pg_locks l ON l.pid=a.pid WHERE a.datname=current_database()
      AND NOT l.granted AND pg_backend_pid()=ANY(pg_blocking_pids(a.pid))) AS blocked`);
      if (rows[0].blocked) break;
      assert.ok(Date.now() < deadline, 'expected deletion to wait for the parent lock');
      await new Promise((r) => setTimeout(r, 25));
    }
    await c.query('COMMIT');
    await pending;
  } finally {
    await c.query('ROLLBACK');
    await pending?.catch(() => {});
  }
}
export async function stageTests(c, http, ids) {
  await c.query(`INSERT INTO workflow_stages(id,"workflowId",name,"order","tenantId")VALUES('unused','flow','Test',2,'A');
 INSERT INTO workflow_stage_users("stageId","userId") VALUES ('unused','bob');
 INSERT INTO workflow_stage_required_docs(id,"stageId","documentTypeId") VALUES ('required','unused','term')`);
  await c.query(
    `INSERT INTO employee_workflow_assignments(id,"employeeId","workflowId","currentStageId","tenantId")
 VALUES ('wf-record',$1,'flow','unused','A')`,
    [ids.A],
  );
  await c.query(
    `INSERT INTO employee_stage_approvals(id,"employeeId","stageId","approvedById") VALUES ('approval',$1,'unused','alice')`,
    [ids.A],
  );
  const route = '/workflows/stages/unused';
  await http('alice', 'DELETE', '/workflows/stages/stage', 409);
  await http('reader', 'DELETE', route, 403);
  await http('other', 'DELETE', route, 404);
  await c.query(`UPDATE employee_workflow_assignments SET "tenantId"='B' WHERE id='wf-record'`);
  await http('alice', 'DELETE', route, 409);
  const state = async () =>
    (
      await c.query(`SELECT
 (SELECT count(*)::int FROM workflow_stages WHERE id='unused') AS stage,
 (SELECT count(*)::int FROM workflow_stage_users WHERE "stageId"='unused') AS members,
 (SELECT count(*)::int FROM workflow_stage_required_docs WHERE "stageId"='unused') AS docs,
 (SELECT count(*)::int FROM employee_stage_approvals WHERE "stageId"='unused') AS approvals,
 (SELECT "currentStageId" FROM employee_workflow_assignments WHERE id='wf-record') AS link`)
    ).rows[0];
  assert.deepEqual(await state(), { stage: 1, members: 1, docs: 1, approvals: 1, link: 'unused' });
  await c.query(`UPDATE employee_workflow_assignments SET "tenantId"='A' WHERE id='wf-record'`);
  await http('alice', 'DELETE', route, 200);
  assert.deepEqual(await state(), { stage: 0, members: 0, docs: 0, approvals: 0, link: null });
  assert.equal((await c.query("SELECT 1 FROM workflow_stages WHERE id='stage'")).rowCount, 1);
  const blockedDelete = (code) => http('alice', 'DELETE', '/workflows/stages/waiting', code);
  await c.query(
    `INSERT INTO workflow_stages(id,"workflowId",name,"order","tenantId")VALUES('waiting','flow','Concurrent',3,'A')`,
  );
  await behindWriter(
    c,
    async () => {
      await c.query(`INSERT INTO workflow_stage_users("stageId","userId") VALUES ('waiting','bob')`);
      await c.query(
        `UPDATE employee_workflow_assignments SET "currentStageId"='waiting' WHERE id='wf-record'`,
      );
    },
    () => blockedDelete(200),
  );
  assert.equal((await c.query(`SELECT 1 FROM workflow_stage_users WHERE "stageId"='waiting'`)).rowCount, 0);
  assert.deepEqual(await state(), { stage: 0, members: 0, docs: 0, approvals: 0, link: null });
  await c.query(
    `INSERT INTO workflow_stages(id,"workflowId",name,"order","tenantId")VALUES('waiting','flow','Concurrent',3,'A')`,
  );
  await behindWriter(
    c,
    () =>
      c.query(
        `INSERT INTO candidate_stage_progress(id,"assignmentId","stageId","updatedAt")VALUES('race-progress','assigned','waiting',now())`,
      ),
    () => blockedDelete(409),
  );
  assert.equal(
    (
      await c.query(
        `SELECT 1 FROM workflow_stages s JOIN candidate_stage_progress p ON p."stageId"=s.id WHERE s.id='waiting'`,
      )
    ).rowCount,
    1,
  );
  return {
    waits: ['CASCADE + SET NULL', 'RESTRICT'],
    cascade: 3,
    setNull: 1,
    restrict: 1,
    foreignDenied: true,
    conflictAtomic: true,
  };
}
