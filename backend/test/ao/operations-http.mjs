import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
export async function operationWrites(c, http, ids) {
  const docType = randomUUID();
  await c.query(
    `INSERT INTO document_types(id,name,category,"updatedAt") VALUES($1,'Test credential','test',now())`,
    [docType],
  );
  const doc = {
    ownerType: 'EMPLOYEE',
    ownerId: ids.A,
    documentTypeId: docType,
    status: 'REQUESTED',
    note: 'please supply',
  };
  const put = (status, d, user = 'admin') => http(user, 'PUT', '/document-procurements', status, d);
  await put(403, doc, 'reader');
  await put(404, { ...doc, ownerId: ids.B });
  await put(400, { ...doc, tenantId: 'B' });
  await put(400, { ...doc, status: 'INVALID' });
  const received = await put(200, { ...doc, status: 'RECEIVED' });
  assert.equal(received.status, 'RECEIVED');
  const edited = await put(200, { ...doc, status: 'RECEIVED', note: 'corrected' });
  assert.equal(edited.note, 'corrected');
  const result = await put(200, doc);
  assert.equal(result.id, received.id);
  assert.equal(result.status, 'REQUESTED');
  assert.equal(result.note, doc.note);
  assert.equal(result.documentType.id, docType);
  assert.equal(result.tenantId, 'A');
  await put(404, doc, 'other');
  const next = await put(200, { ...doc, note: null, status: 'APPLIED' });
  assert.equal(next.id, result.id);
  assert.equal(next.note, null);
  assert.equal(next.updatedById, 'admin');
  await c.query(
    `INSERT INTO compliance_alerts(id,"entityType","entityId","documentId","alertType",message,"tenantId","updatedAt") VALUES
   ('good-alert','EMPLOYEE',$1,'doc','TEST','test','A',now()),
   ('plain-alert','EMPLOYEE',$1,NULL,'TEST','test','A',now()),
   ('mixed-alert','EMPLOYEE',$1,'bad','TEST','test','A',now()),
   ('foreign-alert','EMPLOYEE',$2,'bad','TEST','test','B',now())`,
    [ids.A, ids.B],
  );
  const patch = (id, status, data, user = 'admin') =>
    http(user, 'PATCH', '/compliance/alerts/' + id, status, data);
  const change = { status: 'RESOLVED', notes: 'done' };
  await patch('good-alert', 403, change, 'reader');
  await patch('good-alert', 404, change, 'other');
  await patch('mixed-alert', 404, change);
  await patch('foreign-alert', 404, change);
  await patch('good-alert', 400, { ...change, resolvedById: 'other' });
  await patch('good-alert', 400, { status: 'NOT_A_STATE' });
  const alert = await patch('good-alert', 200, change);
  assert.equal(alert.resolvedById, 'admin');
  assert.ok(alert.resolvedAt);
  assert.equal(alert.status, 'RESOLVED');
  assert.equal(alert.notes, 'done');
  assert.equal((await patch('plain-alert', 200, { status: 'ACKNOWLEDGED' })).status, 'ACKNOWLEDGED');
  assert.equal(
    (
      await c.query(
        `SELECT id FROM compliance_alerts WHERE id IN ('mixed-alert','foreign-alert') AND status='OPEN'`,
      )
    ).rowCount,
    2,
  );
  await c.query(
    `INSERT INTO finance_transaction_types(id,name,"isActive") VALUES('active-type','Cash Advance',true) ON CONFLICT(name) DO UPDATE SET "isActive"=true`,
  );
  const batch = {
    employeeIds: [ids.A],
    transactionType: 'Cash Advance',
    transactionDate: '2029-05-14',
    amount: '17.60',
    currency: 'EUR',
    description: 'Test payment',
  };
  const preview = (status, d, user = 'admin') => http(user, 'POST', '/finance/bulk/preview', status, d);
  const confirm = (status, d, user = 'admin') => http(user, 'POST', '/finance/bulk', status, d);
  await preview(403, batch, 'reader');
  await preview(404, { ...batch, employeeIds: [ids.B] });
  await preview(400, { ...batch, employeeIds: [ids.A, ids.A] });
  await preview(400, { ...batch, tenantId: 'B' });
  await preview(400, { ...batch, amount: 17.6 });
  const plan = await preview(200, batch);
  assert.equal(plan.totalAmount, '17.60');
  const confirmation = { ...batch, idempotencyKey: 'http-batch-alpha', previewToken: plan.previewToken };
  await confirm(403, confirmation, 'reader');
  await confirm(409, { ...confirmation, description: 'altered' });
  await confirm(404, { ...confirmation, employeeIds: [ids.B] });
  const committed = await confirm(201, confirmation);
  assert.equal(committed.records.length, 1);
  assert.equal((await confirm(201, confirmation)).replayed, true);
  const records = await c.query(`SELECT description,"tenantId" FROM financial_records WHERE "batchId"=$1`, [
    committed.batch.id,
  ]);
  assert.deepEqual(records.rows, [{ description: batch.description, tenantId: 'A' }]);
  return { procurements: true, compliance: true, financialPreview: true, financialConfirm: true };
}
