import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
export async function moneyWrites(c, http, ids, live, tokens) {
  const storage = live.app.get(require('../../dist/src/common/storage/storage.service').StorageService);
  const original = storage.uploadFile,
    uploads = [];
  storage.uploadFile = async (buffer, options) => {
    uploads.push(options.keyPrefix);
    return { url: options.keyPrefix + '/private.pdf' };
  };
  const send = async (who, path, status) => {
    const body = new FormData();
    body.append('file', new Blob(['%PDF-1.4\n%%EOF'], { type: 'application/pdf' }), 'bill.pdf');
    const res = await fetch(live.origin + '/api/v1' + path + '/attachments', {
      method: 'POST',
      body,
      headers: { Authorization: 'Bearer ' + tokens[who] },
    });
    const result = await res.json();
    assert.equal(res.status, status, JSON.stringify(result).slice(0, 160));
    assert.ok(!JSON.stringify(result).includes('private.pdf'));
    return result;
  };
  try {
    const path = '/finance',
      draft = {
        entityType: 'EMPLOYEE',
        entityId: ids.A,
        companyDisbursedAmount: 100.11,
        transactionType: 'Cash Advance',
        currency: 'USD',
        employeeOrAgencyPaidAmount: 5,
        transactionDate: '2037-02-01',
      };
    await http('reader', 'POST', path, 403, draft);
    await http('other', 'POST', path, 404, draft);
    await http('alice', 'POST', path, 404, { ...draft, paidById: 'other' });
    await http('alice', 'POST', path, 400, { ...draft, companyDisbursedAmount: 100.001 });
    await c.query(
      `INSERT INTO applicants(id,tier,"firstName","lastName",email,phone,"updatedAt","agencyId","tenantId","deletedAt","convertedToEmployeeId") VALUES ('money-source','CANDIDATE','Finance','Test','source@example.invalid','000',now(),'agB','B',now(),$1)`,
      [ids.A],
    );
    await http('alice', 'POST', path, 404, draft);
    const csv =
      'employeeId,transactionType,transactionDate,amount,currency\n' +
      ids.A +
      ',Cash Advance,2028-04-03,12.30,EUR';
    await http('admin', 'POST', '/company-tools/preview', 404, { data: { csv } });
    await c.query(`UPDATE applicants SET "agencyId"='agA',"tenantId"='A' WHERE id='money-source'`);
    const r = await http('alice', 'POST', path, 201, draft);
    assert.equal(r.applicantId, 'money-source');
    assert.equal(r.tenantId, 'A');
    const p = path + '/' + r.id;
    const disabled = await c.query(
      'UPDATE finance_transaction_types SET "isActive"=false WHERE "isActive" RETURNING id',
    );
    try {
      assert.ok(disabled.rowCount);
      await http('alice', 'POST', path, 400, draft);
      await http('alice', 'PATCH', p, 400, { transactionType: draft.transactionType });
      await http('alice', 'POST', path, 400, { ...draft, transactionType: 'Unknown' });
    } finally {
      await c.query('UPDATE finance_transaction_types SET "isActive"=true WHERE id=ANY($1)', [
        disabled.rows.map((t) => t.id),
      ]);
    }
    await http('other', 'PATCH', p, 404, { description: 'Foreign' });
    await http('alice', 'PATCH', p, 400, { entityId: ids.B });
    const edited = await http('alice', 'PATCH', p, 200, { description: 'New' });
    assert.equal(edited.currency, 'USD');
    assert.equal(Number(edited.employeeOrAgencyPaidAmount), 5);
    const status = p + '/status',
      ded = p + '/deductions',
      d = { amount: '0.11', deductionDate: '2037-03-05' };
    await http('alice', 'PATCH', status, 403, { status: 'PENDING' });
    await http('admin', 'PATCH', status, 400, { status: 'DEDUCTED', deductionAmount: 200 });
    await http('admin', 'PATCH', status, 200, { status: 'PENDING' });
    await c.query(
      `INSERT INTO attendance_locked_periods(id,year,month,"employeeId","tenantId") VALUES('ao-money-lock',2037,3,$1,'A')`,
      [ids.A],
    );
    await http('admin', 'POST', ded, 400, d);
    await c.query("DELETE FROM attendance_locked_periods WHERE id='ao-money-lock'");
    const first = await http('admin', 'POST', ded, 201, d);
    assert.equal(first.status, 'PARTIAL');
    await http('admin', 'POST', ded, 400, { ...d, amount: '100.01' });
    await http('alice', 'PATCH', p, 409, { companyDisbursedAmount: 0.01 });
    const second = await http('admin', 'POST', ded, 201, { ...d, amount: 100 });
    assert.equal(second.status, 'DEDUCTED');
    assert.equal(second.deductions.length, 2);
    await c.query('UPDATE financial_record_deductions SET "tenantId"=NULL WHERE id=$1', [
      first.deductions[0].id,
    ]);
    const undo = path + '/deductions/' + first.deductions[0].id;
    await http('alice', 'DELETE', undo, 403);
    const back = await http('admin', 'DELETE', undo, 200);
    assert.equal(back.status, 'PARTIAL');
    assert.equal(Number(back.deductionAmount), 100);
    await http('admin', 'DELETE', undo, 404);
    await send('other', p, 404);
    assert.equal(uploads.length, 0);
    const att = await send('alice', p, 201);
    await c.query('UPDATE financial_record_attachments SET "tenantId"=NULL WHERE id=$1', [att.id]);
    const drop = p + '/attachments/' + att.id;
    await http('other', 'DELETE', drop, 404);
    await http('alice', 'DELETE', drop, 200);
    await http('alice', 'DELETE', drop, 404);
    await http('other', 'DELETE', p, 404);
    await http('alice', 'DELETE', p, 200);
    await http('admin', 'POST', ded, 404, d);
    return { moneyRoutes: 8 };
  } finally {
    storage.uploadFile = original;
  }
}
