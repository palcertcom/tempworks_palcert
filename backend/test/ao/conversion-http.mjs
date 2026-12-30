import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
export async function conversionWrites(c, http, ids) {
  const base = '/applicants',
    bulk = base + '/bulk-action';
  const data = {
    email: 'converted@example.invalid',
    phone: '+12025550202',
    firstName: 'Sample',
    lastName: 'Candidate',
    dateOfBirth: '1994-05-04',
    nationality: 'XX',
    tier: 'CANDIDATE',
  };
  const a = await http('alice', 'POST', base, 201, data);
  const p = base + '/' + a.id;
  const change = { action: 'STATUS_CHANGE', ids: [a.id], value: 'SCREENING' };
  await http('reader', 'POST', bulk, 403, change);
  await http('admin', 'POST', bulk, 400, { ...change, value: 'FAKE' });
  assert.equal((await http('other', 'POST', bulk, 201, change)).results[0].success, false);
  assert.equal((await http('admin', 'POST', bulk, 201, change)).results[0].success, true);
  const d = {
    addressLine1: 'Example',
    city: 'Example',
    country: 'XX',
    postalCode: '5000',
    emergencyContact: 'Sample',
    emergencyPhone: '+12025550201',
  };
  const doc = randomUUID();
  await c.query(
    `INSERT INTO documents(id,name,"documentTypeId","entityType","entityId","fileUrl","mimeType","fileSize","uploadedById","updatedAt","tenantId") VALUES($1,'Test','term','APPLICANT',$2,'test.pdf','application/pdf',2,'alice',now(),'B')`,
    [doc, a.id],
  );
  await http('other', 'POST', p + '/convert', 404, d);
  await http('admin', 'POST', p + '/convert', 409, d);
  assert.equal((await c.query('SELECT id FROM employees WHERE email=$1', [data.email])).rowCount, 0);
  await c.query('UPDATE documents SET "tenantId"=$1 WHERE id=$2', ['A', doc]);
  await http('admin', 'PATCH', p + '/financial', 200, { salaryAgreed: 150 });
  await http('admin', 'POST', p + '/reject', 201, {});
  await http('admin', 'POST', p + '/convert', 403, d);
  await http('admin', 'POST', p + '/approve', 201, {});
  const { employee } = await http('admin', 'POST', p + '/convert', 201, d);
  assert.equal(employee.tenantId, 'A');
  assert.equal(
    (await c.query('SELECT "createdById" FROM employees WHERE id=$1', [employee.id])).rows[0].createdById,
    'alice',
  );
  assert.equal(employee.candidateNumber, a.candidateNumber);
  assert.equal(
    (await c.query('SELECT "entityId" FROM documents WHERE id=$1', [doc])).rows[0].entityId,
    employee.id,
  );
  assert.equal(
    (await c.query('SELECT "employeeId" FROM applicant_financial_profiles WHERE "applicantId"=$1', [a.id]))
      .rows[0].employeeId,
    employee.id,
  );
  await http('admin', 'POST', p + '/convert', 404, d);
  const {rows} = await c.query(`SELECT "tenantId","userId" FROM notification_email_outbox
    WHERE "relatedEntityId"=$1 AND "eventType"='EMPLOYEE_ONBOARDED' UNION ALL
    SELECT "tenantId","userId" FROM notification_email_deferrals
    WHERE "relatedEntityId"=$1 AND "eventType"='EMPLOYEE_ONBOARDED'`, [employee.id]);
  assert.ok(rows.length > 0 && rows.every(r => r.tenantId === 'A' && r.userId !== 'other'));
  const bells = await c.query(
    `DELETE FROM notifications WHERE "relatedEntityId"=$1 AND "eventType"='EMPLOYEE_ONBOARDED'
     RETURNING "tenantId","userId"`, [employee.id],
  );
  assert.ok(bells.rowCount && bells.rows.every(r => r.tenantId === 'A' && r.userId !== 'other'));
  await c.query(`DELETE FROM notification_email_deferrals WHERE "relatedEntityId"=$1 AND "eventType"='EMPLOYEE_ONBOARDED'`, [employee.id]);
  await c.query(`DELETE FROM notification_email_outbox WHERE "relatedEntityId"=$1 AND "eventType"='EMPLOYEE_ONBOARDED'`, [employee.id]);
  return { conversionRoutes: 2 };
}
