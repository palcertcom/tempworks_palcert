import assert from 'node:assert/strict';
export async function reportWrites(c, http, ids, live, tokens) {
  const send = (who, verb, suffix, status, data) => http(who, verb, '/reports' + suffix, status, data);
  const spec = {
    dataSource: 'employees',
    columns: [{ columnName: 'id', displayName: 'Employee', position: 1 }],
  };
  const dto = { name: 'Test report', ...spec };
  await send('reader', 'POST', '', 403, dto);
  await send('admin', 'POST', '', 400, { ...dto, tenantId: 'B' });
  const item = await send('admin', 'POST', '', 201, dto);
  assert.equal(item.tenantId, 'A');
  const path = '/' + item.id;
  await send('other', 'PUT', path, 404, dto);
  await send('other', 'POST', path + '/run', 404, {});
  await send('bob', 'DELETE', path, 404);
  await send('bob', 'PATCH', path + '/visibility', 404, { visibility: 'PUBLIC_IN_TENANT' });
  await send('admin', 'POST', path + '/share', 404, { userId: 'other' });
  const edit = await send('admin', 'PUT', path, 200, {
    ...dto,
    name: 'Changed',
    columns: [...dto.columns, { columnName: 'firstName', displayName: 'Name', position: 2 }],
  });
  assert.equal(edit.columns.length, 2);
  assert.equal(edit.name, 'Changed');
  const share = await send('admin', 'POST', path + '/share', 201, { userId: 'bob', permission: 'RUN' });
  assert.equal(share.visibility, 'SHARED');
  await send('bob', 'PUT', path, 404, dto);
  for (const result of [
    await send('bob', 'POST', path + '/run', 201, {}),
    await send('admin', 'POST', '/preview', 201, spec),
  ]) {
    assert.ok(JSON.stringify(result).includes(ids.A));
    assert.ok(!JSON.stringify(result).includes(ids.B));
  }
  const out = await fetch(live.origin + '/api/v1/reports' + path + '/export', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + tokens.admin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ format: 'excel' }),
  });
  assert.ok(out.ok, 'report export ' + out.status);
  assert.equal(
    Buffer.from(await out.arrayBuffer())
      .subarray(0, 2)
      .toString(),
    'PK',
  );
  await send('admin', 'DELETE', path + '/share/bob', 200);
  await send('bob', 'POST', path + '/run', 404, {});
  await send('admin', 'PATCH', path + '/visibility', 200, { visibility: 'PUBLIC_IN_TENANT' });
  await send('other', 'POST', path + '/run', 404, {});
  await send('admin', 'DELETE', path, 200);
  await send('admin', 'POST', path + '/run', 404, {});
  return { reportEndpoints: 9 };
}
