import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
export async function moveWrites(c, http, ids) {
  const [candidateId, workflowId, s, t, last, ea] = Array.from({ length: 6 }, () => randomUUID());
  await c.query(
    `INSERT INTO applicants(id,tier,"firstName","lastName",email,phone,"updatedAt","agencyId","tenantId") VALUES($1,'CANDIDATE','Lab','Progress','progress@example.invalid','000',now(),'agA','A')`,
    [candidateId],
  );
  await c.query(`INSERT INTO workflows (id,name,"tenantId") VALUES($1,'Progress','A')`, [workflowId]);
  await c.query(
    `INSERT INTO workflow_stages(id,"workflowId",name,"order","tenantId","requiresApproval","isFinal") VALUES($1,$4,'First',1,'A',true,false),($2,$4,'Next',2,'A',false,false),($3,$4,'Last',3,'A',false,true)`,
    [s, t, last, workflowId],
  );
  await c.query(`INSERT INTO workflow_stage_users("stageId","userId",role) VALUES($1,'alice','APPROVER')`, [
    s,
  ]);
  const base = '/workflows/',
    bulk = base + 'assign-bulk',
    data = { candidateIds: [candidateId], workflowId };
  await http('reader', 'POST', bulk, 403, data);
  const result = await http('admin', 'POST', bulk, 201, data);
  assert.equal(result.summary.assigned, 1);
  assert.equal((await http('admin', 'POST', bulk, 201, data)).summary.skipped_same_workflow, 1);
  const id = result.results[0].assignmentId;
  const p = (await c.query('SELECT id FROM candidate_stage_progress WHERE "assignmentId"=$1', [id])).rows[0]
    .id;
  const path = base + 'progress/' + p,
    advance = base + 'assignments/' + id + '/advance';
  await http('other', 'PATCH', path, 404, { status: 'BLOCKED' });
  await http('alice', 'PATCH', path, 400, { status: 'SKIPPED' });
  await http('alice', 'PATCH', path, 200, { status: 'BLOCKED' });
  await http('alice', 'PATCH', path + '/flag', 400, { flagged: 'false' });
  await http('alice', 'PATCH', path + '/flag', 200, { flagged: true, reason: 'Review' });
  for (const isPrivate of [false, true]) {
    const note = await http('alice', 'POST', path + '/notes', 201, { content: 'Example', isPrivate });
    const n = base + 'notes/' + note.id;
    await http('other', 'DELETE', n, 404);
    await http('alice', 'DELETE', n, 200);
    await http('alice', 'DELETE', n, 404);
  }
  await http('alice', 'POST', advance, 409, { stageId: last });
  await http('alice', 'POST', advance, 403, { stageId: t });
  await http('bob', 'POST', path + '/approve', 403, { decision: 'APPROVED' });
  const vote = await http('alice', 'POST', path + '/approve', 201, { decision: 'REJECTED' });
  assert.equal((await http('alice', 'POST', path + '/approve', 201, { decision: 'APPROVED' })).id, vote.id);
  const job = randomUUID();
  await c.query(`INSERT INTO job_types(id,name,"updatedAt") VALUES($1,'Stable role',now())`, [job]);
  await c.query(
    `INSERT INTO document_requirement_refs(id,"sourceKind","sourceId","jobTypeId","documentTypeId",resolution,origin) VALUES($1,'JOB_TYPE',$2,$2,'term','RESOLVED','CONFIGURATION')`,
    [randomUUID(), job],
  );
  await c.query('UPDATE applicants SET "jobTypeId"=$1 WHERE id=$2', [job, candidateId]);
  await http('alice', 'PATCH', path, 409, { status: 'COMPLETED' });
  await c.query(
    `INSERT INTO documents(id,name,"documentTypeId","entityType","entityId","fileUrl","mimeType","fileSize","uploadedById","updatedAt","tenantId",status,"expiryDate") VALUES($1,'Term','term','APPLICANT',$2,'term.pdf','application/pdf',1,'alice',now(),'A','VERIFIED',(now() at time zone 'Europe/Bratislava')::date)`,
    [randomUUID(), candidateId],
  );
  await http('alice', 'PATCH', path, 200, { status: 'COMPLETED' });
  const next = await http('alice', 'POST', advance, 201, { stageId: t });
  await http('alice', 'POST', path + '/complete', 409, {});
  const resumed = await http('alice', 'POST', '/company-tools/reopen', 200, {
    data: {
      assignment: id,
      target: s,
      previous: next.id,
      reason: 'Review the first stage',
    },
  });
  await http('alice', 'PATCH', base + 'progress/' + next.id, 404, { status: 'BLOCKED' });
  const again = base + 'progress/' + resumed.resumed;
  await http('alice', 'POST', again + '/approve', 201, { decision: 'APPROVED' });
  await http('alice', 'PATCH', again, 200, { status: 'COMPLETED' });
  await c.query(`UPDATE candidate_workflow_assignments SET "tenantId"=NULL WHERE id=$1`, [id]);
  await http('other', 'POST', advance, 404, { stageId: t });
  const fresh = await http('alice', 'POST', advance, 201, { stageId: t });
  const done = await http('alice', 'POST', base + 'progress/' + fresh.id + '/complete', 201, {});
  assert.equal(done.action, 'ADVANCED');
  assert.equal(done.progress.stageId, last);
  assert.equal(
    (await c.query(`SELECT "tenantId" FROM candidate_workflow_assignments WHERE id=$1`, [id])).rows[0]
      .tenantId,
    null,
  );
  const remove = base + 'candidate/' + candidateId + '/assignments/' + id;
  await http('other', 'DELETE', remove, 404);
  await http('admin', 'DELETE', remove, 200);
  await http('admin', 'DELETE', remove, 404);
  await c.query(
    'INSERT INTO employee_workflow_assignments(id,"employeeId","workflowId","currentStageId","tenantId") VALUES($1,$2,$3,$4,$5)',
    [ea, ids.A, workflowId, s, 'A'],
  );
  const emp = base + 'employee/' + ids.A;
  await http('bob', 'POST', emp + '/stages/' + s + '/approve', 403, {});
  await http('alice', 'POST', emp + '/stages/' + s + '/approve', 201, { notes: 'ok' });
  await http('other', 'DELETE', emp + '/assignments/' + workflowId, 404);
  await http('alice', 'DELETE', emp + '/assignments/' + workflowId, 200);
  return { workflowProgressRoutes: 11 };
}
