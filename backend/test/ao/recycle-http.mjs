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

    // Reuse IDs across tables to prove a polymorphic link protects only
    // the correct owner. These deleted fixtures never leave this database.
    const drop = (kind, id, status) =>
      http('admin', 'DELETE', '/recycle-bin/' + kind + '/' + id, status, { reason: 'Synthetic leaf' });
    await c.query(`INSERT INTO employees(id,"firstName","lastName",email,phone,nationality,"dateOfBirth","addressLine1",city,country,"postalCode","updatedAt","agencyId","tenantId","deletedAt")
    VALUES ('bin-person','Test','Employee','binperson@example.invalid','000','XX','1990-01-01','test','test','XX','000',now(),'agA','A',now());
    INSERT INTO applicants(id,tier,"firstName","lastName",email,phone,"updatedAt","agencyId","tenantId","deletedAt") VALUES ('bin-person','CANDIDATE','Test','Applicant','binapp@example.invalid','000',now(),'agA','A',now());
    INSERT INTO private_profile_notes(id,"tenantId","ownerType","ownerId","authorId",visibility,"text","sourceType","createdAt","updatedAt")
      VALUES ('bin-note','A','EMPLOYEE','bin-person','admin','AUTHOR','synthetic','PROFILE',now(),now())`);
    await drop('EMPLOYEE', 'bin-person', 409);
    await drop('APPLICANT', 'bin-person', 200);
    assert.equal((await c.query("DELETE FROM private_profile_notes WHERE id='bin-note'")).rowCount, 1);
    await drop('EMPLOYEE', 'bin-person', 200);
    const job = '6fc2b33f-5bd4-4814-9617-cb5664df1894';
    await c.query(
      `INSERT INTO job_types(id,name,"updatedAt","deletedAt") VALUES($1,'Bin role',now(),now())`,
      [job],
    );
    await c.query(
      `INSERT INTO job_ads(id,title,slug,category,description,city,country,status,"tenantId","updatedAt","deletedAt") VALUES ($1,'Test','bin-job','A','Lab','Demo','XX','DRAFT','A',now(),now())`,
      [job],
    );
    await c.query(
      `INSERT INTO document_requirement_refs(id,"sourceKind","sourceId","jobTypeId","documentTypeId",resolution,origin) VALUES('3ef118ff-be90-487e-99df-7aa15508a403','JOB_TYPE',$1,$1,'term','RESOLVED','CONFIGURATION')`,
      [job],
    );
    await drop('JOB_TYPE', job, 403);
    await c.query(`INSERT INTO platform_admins(id,"userId",level) VALUES ('platform-bin','admin','SUPER')`);
    try {
      await drop('JOB_TYPE', job, 409);
      await drop('JOB_AD', job, 200);
      assert.equal(
        (
          await c.query(
            `DELETE FROM document_requirement_refs WHERE "sourceKind"='JOB_TYPE' AND "sourceId"=$1`,
            [job],
          )
        ).rowCount,
        1,
      );
      await drop('JOB_TYPE', job, 200);
    } finally {
      await c.query("DELETE FROM platform_admins WHERE id='platform-bin'");
    }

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
