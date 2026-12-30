import assert from 'node:assert/strict';
export async function pipelineWrites(c, http, ids) {
  const base = '/workflows',
    config = { name: 'Review', isPublic: false };
  await http('reader', 'POST', base, 403, config);
  const created = await http('admin', 'POST', base, 201, config);
  assert.equal(created.tenantId, 'A');
  const p = base + '/' + created.id,
    m = p + '/access-users/',
    s = p + '/stages';
  await http('other', 'PATCH', p, 404, { name: 'Outside' });
  await http('alice', 'PATCH', p, 404, { description: 'No access' });
  await http('admin', 'PATCH', p, 400, { tenantId: 'B' });
  await http('admin', 'PATCH', p, 200, { description: 'Edited' });
  await http('admin', 'POST', m + 'other', 404);
  await http('admin', 'POST', m + 'alice', 201);
  await http('admin', 'POST', m + 'alice', 409);
  await http('alice', 'PATCH', p, 200, { color: '#abcdef' });
  await http('admin', 'DELETE', m + 'alice', 200);
  await http('alice', 'PATCH', p, 404, { name: 'Revoked' });
  await http('admin', 'POST', s, 400, { name: 'Bad', requiresApproval: true, minApprovals: 2 });
  const first = await http('admin', 'POST', s, 201, { name: 'First' });
  const second = await http('admin', 'POST', s, 201, { name: 'Second', order: 1 });
  await http('admin', 'PATCH', s + '/reorder', 400, { orderedIds: [first.id, first.id] });
  const sorted = await http('admin', 'PATCH', s + '/reorder', 200, { orderedIds: [first.id, second.id] });
  assert.deepEqual(
    sorted.stages.map((x) => x.id),
    [first.id, second.id],
  );
  await http('other', 'PATCH', base + '/stages/' + second.id, 404, { name: 'Outside' });
  await http('admin', 'PATCH', base + '/stages/' + second.id, 200, { name: 'Last', isFinal: true });
  await http('other', 'POST', p + '/copy', 404, {});
  const copy = await http('admin', 'POST', p + '/copy', 201, {});
  assert.equal(copy.stages.length, 2);
  assert.notEqual(copy.stages[0].id, first.id);
  assert.equal(copy.stages[1].name, 'Last');
  assert.equal((await http('admin', 'PATCH', p + '/archive', 200, {})).status, 'ARCHIVED');
  await http('alice', 'DELETE', p, 403);
  await http('admin', 'DELETE', p, 200);
  await http('admin', 'DELETE', p, 404);
  await http('admin', 'DELETE', base + '/' + copy.id, 200);
  return { workflowConfigurationRoutes: 10 };
}
