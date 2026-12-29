import assert from 'node:assert/strict';
export async function permitWrites(c, http, ids) {
  const base = '/workflow/',
    e = base + 'employees/' + ids.A;
  await http('reader', 'PATCH', e + '/current-stage', 403, { stageId: 's-one' });
  await http('other', 'PATCH', e + '/current-stage', 404, { stageId: 's-one' });
  await http('alice', 'PATCH', e + '/current-stage', 404, { stageId: 'not-found' });
  await http('alice', 'PATCH', e + '/current-stage', 200, { stageId: 's-one' });
  await http('alice', 'PATCH', e + '/current-stage', 200, { stageId: 's-two' });
  const before = await c.query('SELECT status FROM employee_stages WHERE "employeeId"=$1 AND "stageId"=$2', [
    ids.A,
    's-one',
  ]);
  assert.equal(before.rows[0].status, 'COMPLETED');
  await http('other', 'PATCH', e + '/workflow-stage/s-two', 404, { status: 'COMPLETED' });
  const progress = await http('alice', 'PATCH', e + '/workflow-stage/s-two', 200, { status: 'COMPLETED' });
  assert.equal(progress.status, 'COMPLETED');
  for (const visa of [false, true]) {
    const route = base + (visa ? 'visas' : 'work-permits');
    const d = {
      applicationDate: '2035-01-05',
      expiryDate: '2036-01-05',
      ...(visa
        ? { entityType: 'EMPLOYEE', entityId: ids.A, visaType: 'Work' }
        : { employeeId: ids.A, permitType: 'Work' }),
    };
    await http('other', 'POST', route, 404, d);
    await http('reader', 'POST', route, 403, d);
    await http('alice', 'POST', route, 400, { ...d, expiryDate: '2034-12-01' });
    const saved = await http('alice', 'POST', route, 201, d);
    assert.equal(saved.tenantId, 'A');
    const path = route + '/' + saved.id;
    await http('other', 'PATCH', path, 404, { notes: 'x' });
    await http('alice', 'PATCH', path, 400, visa ? { entityId: ids.B } : { employeeId: ids.B });
    await c.query(
      visa
        ? 'UPDATE visas SET "tenantId"=null WHERE id=$1'
        : 'UPDATE work_permits SET "tenantId"=null WHERE id=$1',
      [saved.id],
    );
    await http('other', 'PATCH', path, 404, { notes: 'x' });
    const updated = await http('alice', 'PATCH', path, 200, { status: 'APPROVED' });
    assert.equal(updated.tenantId, null);
    assert.equal(updated.status, 'APPROVED');
  }
  return { permitRoutes: 6 };
}
