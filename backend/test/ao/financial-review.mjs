import assert from 'node:assert/strict';

export async function reviewChecks(c, http, ids, writes) {
  const path = '/platform/financial-review?page=1&pageSize=25';
  const audit = async () => (await c.query(`
    SELECT "actorId", "tenantId", reason, target FROM platform_audit_logs
    WHERE action='PLATFORM_FINANCIAL_REVIEW_READ' AND "actorId"='admin' ORDER BY id`)).rows;
  const before = (await audit()).length;
  await http(null, 'GET', path, 401);
  await http('admin', 'GET', path, 403);
  await c.query(`INSERT INTO platform_admins(id,"userId",level) VALUES ('review-authority','admin','SUPER')`);
  try {
    await c.query(`INSERT INTO financial_records
      (id,"tenantId","entityType","entityId","transactionType","transactionDate","companyDisbursedAmount","updatedAt")
      VALUES ('review-a','A','EMPLOYEE',$1,'review-private-a',now(),123.45,now()),
             ('review-b','B','EMPLOYEE',$2,'review-private-b',now(),456.78,now())`, [ids.A, ids.B]);
    // Platform level alone must not authorize the read.
    const grant = await c.query(`DELETE FROM role_permissions WHERE "roleId"='System Admin'
      AND "permissionId"=(SELECT id FROM permissions WHERE name='finance:read') RETURNING "permissionId"`);
    assert.equal(grant.rowCount, 1);
    try {
      await http('admin', 'GET', path, 403);
    } finally {
      await c.query(`INSERT INTO role_permissions("roleId","permissionId") VALUES ('System Admin',$1)`,
        [grant.rows[0].permissionId]);
    }
    const all = await http('admin', 'GET', path, 200);
    assert.equal(all.scope.kind, 'platform');
    for (const id of ['review-a', 'review-b'])
      assert.equal(all.rows.find((r) => r.id === id)?.classification, 'MATCHING');

    await c.query("UPDATE platform_admins SET level='OPERATOR' WHERE id='review-authority'");
    const one = await http('admin', 'GET', path + '&tenantId=B', 200);
    assert.deepEqual(one.rows.map((r) => r.id), ['review-b']);
    assert.equal(one.byTenant[0].companyDisbursed, '456.78');
    await http('admin', 'GET', path + '&tenantId=unknown-review', 403);
    await http('admin', 'GET', path + '&classification=INVALID', 400);

    await writes('one', false);
    try {
      const error = await http('admin', 'GET', path, 503);
      assert.equal(error.code, 'FINANCE.PLATFORM_AUDIT_UNAVAILABLE');
      for (const key of ['rows', 'counts', 'totals', 'byTenant']) assert.equal(key in error, false);
      assert.doesNotMatch(JSON.stringify(error), /review-private|123\.45|456\.78/);
    } finally {
      await writes('one', true);
    }
    await c.query("UPDATE platform_admins SET level='SUPPORT' WHERE id='review-authority'");
    await http('admin', 'GET', path, 403);

    const events = (await audit()).slice(before);
    assert.deepEqual(events.map((r) => [r.tenantId, r.target.outcome]), [
      [null, 'ALLOWED'], ['B', 'ALLOWED'], [null, 'DENIED'], [null, 'DENIED'],
    ]);
    assert.equal(events[0].target.returnedRows, all.rows.length);
    assert.equal(events[1].target.scope, 'tenant');
    for (const row of events) {
      assert.equal(row.reason, 'phase2b-platform-financial-read');
      assert.ok(row.target.requestId);
      assert.doesNotMatch(JSON.stringify(row.target), /review-private|unknown-review|123\.45|456\.78/);
    }
    return { financialReview: 'platform and tenant reads audited, denials and write pause fail closed' };
  } finally {
    await c.query("DELETE FROM platform_admins WHERE id='review-authority'");
    await c.query("DELETE FROM financial_records WHERE id IN ('review-a','review-b')");
  }
}
