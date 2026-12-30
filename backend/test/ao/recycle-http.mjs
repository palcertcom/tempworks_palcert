import assert from 'node:assert/strict';
export async function recycleWrites(c, http, ids) {
  for (const [method, route] of [
    ['POST', '/agencies/bulk-assign-unassigned-tenant'],
    ['POST', '/workflows/assign-employee'],
    ['PATCH', '/workflows/employee/sample/current-stage'],
    ['POST', '/backup/sample/restore'],
    ['POST', '/recycle-bin/cleanup/execute'],
  ])
    await http('admin', method, route, 503, {});
  const path = '/recycle-bin/REPORT/';
  const restore = (id, status, who = 'admin') =>
    http(who, 'POST', path + id + '/restore', status, { reason: 'Synthetic test' });
  const remove = (id, status) => http('admin', 'DELETE', path + id, status, { reason: 'Test cleanup' });
  const perms = ['recycle-bin:restore', 'recycle-bin:delete', 'documents:delete'];
  await restore('bin-a', 403);
  for (const p of perms) {
    await c.query(
      'INSERT INTO permissions(id,name,module,action) VALUES($1,$1,$2,$3) ON CONFLICT(name) DO NOTHING',
      [p, ...p.split(':')],
    );
    await c.query(
      `INSERT INTO role_permissions("roleId","permissionId") SELECT 'System Admin',id FROM permissions WHERE name=$1`,
      [p],
    );
  }
  try {
    await c.query(
      `INSERT INTO documents(id,name,"documentTypeId","entityType","entityId","fileUrl","mimeType","fileSize","uploadedById","updatedAt","deletedAt") VALUES ('legacy-bin-a','A','term','EMPLOYEE',$1,'old','text/plain',1,'admin',now(),now()),('legacy-bin-b','B','term','EMPLOYEE',$2,'old','text/plain',1,'other',now(),now())`,
      [ids.A, ids.B],
    );
    await http('admin', 'POST', '/recycle-bin/DOCUMENT/legacy-bin-b/restore', 404, {});
    await http('admin', 'POST', '/recycle-bin/DOCUMENT/legacy-bin-a/restore', 201, {});
    assert.deepEqual(
      (
        await c.query(
          `SELECT id FROM documents WHERE id IN ('legacy-bin-a','legacy-bin-b') AND "tenantId" IS NULL AND "deletedAt" IS NULL`,
        )
      ).rows,
      [{ id: 'legacy-bin-a' }],
    );
    await c.query(`DELETE FROM documents WHERE id IN ('legacy-bin-a','legacy-bin-b')`);

    await c.query(
      `INSERT INTO reports(id,name,"tenantId","createdById","dataSource","updatedAt","deletedAt") VALUES ('bin-a','A','A','admin','EMPLOYEE',now(),now()),('bin-b','B','B','other','EMPLOYEE',now(),now()),('bin-c','C','A','admin','EMPLOYEE',now(),now())`,
    );
    await restore('bin-a', 403, 'reader');
    await restore('bin-b', 404);
    await remove('bin-b', 404);
    await restore('bin-a', 201);
    await restore('bin-a', 409);
    await remove('bin-a', 409);
    await c.query(
      `INSERT INTO report_columns(id,"reportId","columnName","displayName") VALUES ('bin-col','bin-c','code','Code')`,
    );
    await remove('bin-c', 409);
    assert.equal((await c.query("DELETE FROM report_columns WHERE id='bin-col'")).rowCount, 1);
    await remove('bin-c', 200);
    assert.deepEqual(
      (
        await c.query(
          `SELECT id,"deletedAt" IS NULL AS active FROM reports WHERE id IN ('bin-a','bin-b','bin-c') ORDER BY id`,
        )
      ).rows,
      [
        { id: 'bin-a', active: true },
        { id: 'bin-b', active: false },
      ],
    );
  } finally {
    await c.query(`DELETE FROM reports WHERE id IN ('bin-a','bin-b','bin-c')`);
    await c.query(
      `DELETE FROM role_permissions WHERE "roleId"='System Admin' AND "permissionId" IN (SELECT id FROM permissions WHERE name=ANY($1))`,
      [perms],
    );
  }
  return { recycleActions: 2, blockedByDesign: 5 };
}
