import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

// Workflow read paths that show candidate notes (board, stage details,
// candidate assignments, "View All") on the AO production schema, where
// profile_notes has no "isPrivate" column and private notes live in
// private_profile_notes. Synthetic rows only. Each case is reported by name.
export async function workflowNotes(c, http, live, tokens) {
  const peek = async (who, route) => {
    const res = await fetch(live.origin + '/api/v1' + route, { headers: { Authorization: 'Bearer ' + tokens[who] } });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const cases = [];
  const run = async (name, work) => {
    try {
      await work();
      cases.push({ name, ok: true });
    } catch (e) {
      cases.push({ name, ok: false, error: String(e?.message ?? e).split('\n')[0].slice(0, 300) });
    }
  };
  const [candidateId, workflowId, first, last] = Array.from({ length: 4 }, () => randomUUID());
  await c.query(
    `INSERT INTO applicants(id,tier,"firstName","lastName",email,phone,"updatedAt","agencyId","tenantId") VALUES($1,'CANDIDATE','Lab','Board','board@example.invalid','000',now(),'agA','A')`,
    [candidateId],
  );
  await c.query(`INSERT INTO workflows (id,name,"tenantId") VALUES($1,'Board notes','A')`, [workflowId]);
  await c.query(
    `INSERT INTO workflow_stages(id,"workflowId",name,"order","tenantId","requiresApproval","isFinal") VALUES($1,$3,'First',1,'A',false,false),($2,$3,'Last',2,'A',false,true)`,
    [first, last, workflowId],
  );
  await c.query(`INSERT INTO workflow_stage_users("stageId","userId",role) VALUES($1,'alice','APPROVER')`, [first]);
  const assigned = await http('admin', 'POST', '/workflows/assign-bulk', 201, { candidateIds: [candidateId], workflowId });
  const assignmentId = assigned.results[0].assignmentId;
  const progressId = (await c.query('SELECT id FROM candidate_stage_progress WHERE "assignmentId"=$1', [assignmentId]))
    .rows[0].id;
  const notes = '/workflows/progress/' + progressId + '/notes';
  const open = await http('alice', 'POST', notes, 201, { content: 'Public board note', isPrivate: false });
  const hidden = await http('alice', 'POST', notes, 201, { content: 'Private board note', isPrivate: true });
  const ids = (list) => (list ?? []).map((n) => n.id);
  const allNotes = (value) => {
    const out = [];
    const walk = (v) => {
      if (!v || typeof v !== 'object') return;
      if (Array.isArray(v)) return v.forEach(walk);
      if (typeof v.id === 'string' && typeof v.content === 'string' && 'isPrivate' in v) out.push(v);
      Object.values(v).forEach(walk);
    };
    walk(value);
    return out;
  };

  await run('W1 board with a candidate and notes answers 200', async () => {
    const board = await http('admin', 'GET', '/workflows/' + workflowId + '/board', 200);
    assert.ok(JSON.stringify(board).includes(candidateId), 'candidate on the board');
    assert.ok(ids(allNotes(board)).includes(open.id), 'public note on the board');
  });
  await run('W2 stage details answer 200 with the public note', async () => {
    const details = await http('admin', 'GET', '/workflows/stages/' + first + '/details', 200);
    assert.ok(ids(allNotes(details)).includes(open.id));
  });
  await run('W3 candidate assignments answer 200', async () => {
    const list = await http('admin', 'GET', '/workflows/candidate/' + candidateId + '/assignments', 200);
    assert.ok(JSON.stringify(list).includes(assignmentId));
  });
  await run('W4 author sees both notes, the private one flagged', async () => {
    const view = await http('alice', 'GET', '/workflows/candidate/' + candidateId + '/notes', 200);
    const got = allNotes(view);
    assert.ok(ids(got).includes(open.id), 'public note');
    const mine = got.find((n) => n.id === hidden.id);
    assert.ok(mine, 'own private note');
    assert.equal(mine.isPrivate, true);
    assert.equal(got.find((n) => n.id === open.id).isPrivate, false);
  });
  await run('W5 tenant note administrator sees the private note', async () => {
    const view = await http('admin', 'GET', '/workflows/candidate/' + candidateId + '/notes', 200);
    assert.ok(ids(allNotes(view)).includes(hidden.id));
  });
  await run('W6 other members never see the private note', async () => {
    let checked = 0;
    for (const who of ['bob', 'reader', 'agent']) {
      for (const route of ['/workflows/candidate/' + candidateId + '/notes', '/workflows/' + workflowId + '/board']) {
        const { status, body } = await peek(who, route);
        assert.ok(status !== 500, who + ' ' + route + ' answered 500');
        if (status !== 200) continue;
        checked++;
        assert.ok(!ids(allNotes(body)).includes(hidden.id), who + ' must not see the private note');
      }
    }
    assert.ok(checked > 0, 'at least one non-author, non-admin reader was checked');
  });
  await run('W7 other tenant never gets the notes', async () => {
    const { status, body } = await peek('other', '/workflows/candidate/' + candidateId + '/notes');
    assert.ok([403, 404].includes(status), 'status ' + status);
    assert.ok(!ids(allNotes(body)).length);
  });
  await run('W8 deleted private note disappears', async () => {
    await http('alice', 'DELETE', '/workflows/notes/' + hidden.id, 200);
    const view = await http('alice', 'GET', '/workflows/candidate/' + candidateId + '/notes', 200);
    assert.ok(!ids(allNotes(view)).includes(hidden.id));
  });
  const failed = cases.filter((x) => !x.ok);
  console.log('WORKFLOW-NOTES ' + JSON.stringify(cases));
  if (failed.length) throw new Error('WORKFLOW-NOTES-FAILED ' + failed.map((f) => f.name + ': ' + f.error).join(' | '));
  return { workflowNotes: cases.length };
}
