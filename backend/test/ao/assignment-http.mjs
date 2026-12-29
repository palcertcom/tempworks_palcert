import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
export async function assignmentWrites(c, http) {
  const [candidateId, workflowId, second, foreign, stage] = Array.from({ length: 5 }, () => randomUUID());
  await c.query(
    `INSERT INTO applicants (id,tier,"firstName","lastName",email,phone,"updatedAt","agencyId","tenantId") VALUES($1,'CANDIDATE','Lab','Assignment','assignment@example.invalid','000',now(),'agA','A')`,
    [candidateId],
  );
  await c.query(
    `INSERT INTO workflows (id,name,"tenantId") VALUES ($1,'Start','A'),($2,'Next','A'),($3,'Other','B')`,
    [workflowId, second, foreign],
  );
  await c.query(
    `INSERT INTO workflow_stages(id,"workflowId",name,"order","tenantId") VALUES ($1,$2,'Initial',1,'A')`,
    [stage, workflowId],
  );
  const assign = (user, id, status) =>
    http(user, 'POST', '/workflows/assign', status, { candidateId, workflowId: id });
  await assign('reader', workflowId, 403);
  await assign('other', workflowId, 404);
  await assign('admin', foreign, 404);
  const first = await assign('admin', workflowId, 201);
  assert.equal(first.stageProgress[0].stageId, stage);
  await assign('admin', workflowId, 409);
  await assign('alice', second, 403);
  const next = await assign('admin', second, 201);
  const result = await c.query(
    'SELECT id,status FROM candidate_workflow_assignments WHERE "candidateId"=$1',
    [candidateId],
  );
  assert.deepEqual(Object.fromEntries(result.rows.map((r) => [r.id, r.status])), {
    [first.id]: 'WITHDRAWN',
    [next.id]: 'ACTIVE',
  });
  return { assignment: true, foreignWorkflowRejected: true, reassignment: true };
}
