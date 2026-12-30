import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { attribution } = require('../../dist/src/ao/attribution');
const { nextOccurrence } = require('../../dist/src/ao/scheduling');

export async function customer(c, http, ids, note, rollbackArchive) {
  const evidence = {};
  let req;
  function test(key) {
    evidence[key] = [];
    req = async (route, data, expected = 200, who = 'admin') => {
      const out = await http(who, 'POST', '/company-tools/' + route, expected, { data });
      evidence[key].push([route, expected, who]);
      return out;
    };
  }
  test('TW-005');
  const procurement = { ownerType: 'APPLICANT', ownerId: 'sample', type: 'term' };
  assert.deepEqual(
    (await req('requests', { ownerType: 'APPLICANT', ownerId: 'sample' })).find((x) => x.id === 'term').next,
    ['REQUESTED'],
  );
  await req('procurement', { ...procurement, status: 'RECEIVED' }, 400);
  await req('procurement', { ...procurement, status: 'REQUESTED' }, 403, 'reader');
  await req('procurement', { ...procurement, status: 'REQUESTED' }, 404, 'other');
  await req('procurement', { ...procurement, status: 'REQUESTED', deadline: '2026-01-10T11:00:00Z' });
  assert.ok((await req('inbox', {})).some((i) => i.kind === 'PROCUREMENT' && i.due));
  await req('procurement', { ...procurement, status: 'RECEIVED' }, 400);
  for (const status of ['APPLIED', 'IN_PROGRESS', 'RECEIVED'])
    await req('procurement', { ...procurement, status });
  assert.equal((await req('inbox', {})).length, 0);
  assert.equal((await c.query("SELECT status FROM documents WHERE id='doc'")).rows[0].status, 'PENDING');
  test('TW-006');
  await c.query(
    `INSERT INTO documents(id,name,"documentTypeId","entityType","entityId","fileUrl","mimeType","fileSize","uploadedById","updatedAt","tenantId",status)
 VALUES ('attach','T','term','EMPLOYEE',$1,'test','text/plain',1,'alice',now(),'A','VERIFIED')`,
    [ids.A],
  );
  const link = { contract: ids.contract, document: 'attach', kind: 'CONTRACT', confirmed: true };
  const report = async () => (await req('contracts', { employee: ids.A })).find((r) => r.id === ids.contract);
  assert.equal((await report()).needsContract, true);
  await req('link', { ...link, confirmed: false }, 400);
  await req('link', { ...link, document: 'bad' }, 404);
  await req('link', { ...link, document: 'doc' }, 409);
  assert.ok((await req('files', { employee: ids.A })).some((f) => f.id === 'attach'));
  await req('files', { employee: ids.B }, 404);
  await req('link', link);
  assert.ok(!(await req('files', { employee: ids.A })).some((f) => f.id === 'attach'));
  await req('link', link, 409);
  assert.equal((await report()).needsContract, false);
  assert.equal(
    (await c.query('SELECT "documentId" AS doc FROM employment_contracts WHERE id=$1', [ids.contract]))
      .rows[0].doc,
    null,
  );
  assert.equal((await report()).contractDocumentId, 'attach');
  test('TW-008');
  const configure = (kind, value, subject = '*', revision = 0) =>
    req('configure', { kind, value, subject, revision });
  await configure('RETENTION', 365);
  await req('hold', { document: 'attach', active: true, revision: 0 }, 403, 'alice');
  await req('hold', { document: 'attach', active: true, revision: 0 });
  const retention = await req('retention', { document: 'attach' });
  assert.equal(retention.days, 365);
  assert.equal(retention.hold, true);
  assert.equal(retention.mayDestroy, false);
  await req('destroy', { document: 'attach' }, 404);
  const old = 'synthetic-archive';
  const key = 'documents/EMPLOYEE/' + ids.A + '/term/synthetic.pdf';
  await c.query(`INSERT INTO documents(id,name,"documentTypeId","entityType","entityId","fileUrl","mimeType","fileSize","uploadedById","updatedAt","tenantId","archivedAt")
 VALUES ($1,'T','term','EMPLOYEE',$2,$3,'application/pdf',1,'alice',now(),'A',now()-interval '30 days')`,[old,ids.A,'/uploads/'+key]);
  const archiveCheck = () => req('retention',{document:old});
  assert.equal((await archiveCheck()).mayDestroy,false);
  await c.query(`UPDATE documents SET "archivedAt"=now()-interval '400 days' WHERE id=$1`,[old]);
  const destroy={document:old,reason:'Fixture retention elapsed',confirmation:'DELETE',version:'expired'};
  await req('purge-archive',destroy,403,'alice');
  await req('purge-archive',destroy,403,'other');
  assert.equal((await archiveCheck()).mayDestroy,false);
  for (const p of ['documents:delete','recycle-bin:delete']) {
    await c.query('INSERT INTO permissions(id,name,module,action) VALUES($1,$1,$2,$3) ON CONFLICT (name) DO NOTHING',[p,...p.split(':')]);
    await c.query(`INSERT INTO role_permissions("roleId","permissionId") SELECT 'System Admin',id FROM permissions WHERE name=$1`,[p]);
  }
  const eligible=await archiveCheck();
  assert.equal(eligible.mayDestroy,true);
  destroy.version=eligible.version;
  await req('purge-archive',{...destroy,confirmation:'yes'},400);
  await req('purge-archive',{...destroy,reason:'x'},400);
  await req('purge-archive',{...destroy,document:'bad'},404);
  await req('hold',{document:old,active:true,revision:0});
  await req('purge-archive',destroy,409);
  await req('hold',{document:old,active:false,revision:1});
  await req('purge-archive',destroy,409);
  destroy.version=(await archiveCheck()).version;
  await c.query(`UPDATE documents SET "renewedFromId"=$1 WHERE id='attach'`,[old]);
  await req('purge-archive',destroy,409);
  await c.query(`UPDATE documents SET "renewedFromId"=NULL WHERE id='attach'`);
  const queue=async()=> (await c.query('SELECT 1 FROM storage_purge_queue WHERE "objectKey"=$1',[key])).rowCount;
  const audits=async()=> (await c.query(`SELECT actor,subject FROM ao_events WHERE operation='ARCHIVE_PURGE' AND tenant='A'`)).rows;
  await rollbackArchive(destroy);
  evidence['TW-008'].push(['purge-archive rollback after delete', 'rolled back', 'admin']);
  assert.equal((await c.query('SELECT 1 FROM documents WHERE id=$1',[old])).rowCount,1);
  assert.equal(await queue(),0);
  assert.equal((await audits()).length,0);
  assert.deepEqual(await req('purge-archive',destroy),{deleted:true,storage:'QUEUED'});
  await req('purge-archive',destroy,404);
  assert.equal(await queue(),1);
  const auditRows=await audits();
  assert.equal(auditRows.length,1);
  assert.equal(auditRows[0].actor,'admin');
  assert.equal(JSON.parse(auditRows[0].subject).reason,destroy.reason);
  assert.equal((await c.query('SELECT 1 FROM documents WHERE id=$1',[old])).rowCount,0);
  test('TW-013');
  const job = { kind: 'JOB', code: 'TECH', label: 'Technical', revision: 0, active: true };
  await req('configure', job, 403, 'alice');
  await req('configure', job);
  await req('configure', job, 409);
  await req('configure', { ...job, tenant: 'B' }, 400);
  const selected = await req('category', { employee: ids.A });
  assert.equal(selected.revision, process.env.AO_BROWSER === '1' ? 1 : 0);
  await req('assign', { employee: ids.A, code: 'TECH', revision: selected.revision });
  await req('configure', { ...job, revision: 1, active: false, label: 'Technical staff' });
  await req('assign', { employee: ids.A, code: 'TECH', revision: 1 }, 404);
  assert.equal((await req('category', { employee: ids.A })).value, 'TECH');
  assert.equal(
    (await req('catalog', {}, 200, 'other')).some((t) => t.code === 'TECH'),
    false,
  );
  test('TW-016');
  await c.query(`INSERT INTO workflow_stages(id,"workflowId",name,"order","tenantId","requiresApproval") VALUES('first','flow','First',14,'A',true),('second','flow','Second',15,'A',false);
 INSERT INTO candidate_workflow_assignments(id,"candidateId","workflowId","tenantId") VALUES('cycle','sample','flow','A');
 INSERT INTO candidate_stage_progress(id,"assignmentId","stageId",status,"updatedAt") VALUES ('before','cycle','first','COMPLETED',now()),('present','cycle','second','ACTIVE',now());
 INSERT INTO workflow_stage_required_docs(id,"stageId","documentTypeId") VALUES ('need','first','term')`);
  const move = {
    assignment: 'cycle',
    target: 'first',
    previous: 'present',
    reason: 'Correct earlier decision',
  };
  await req('reopen', move, 403, 'reader');
  await req('reopen', move, 404, 'other');
  await req('reopen', { ...move, reason: '' }, 400);
  await req('reopen', move, 409);
  await c.query(`INSERT INTO documents(id,name,"documentTypeId","entityType","entityId","fileUrl","mimeType","fileSize","uploadedById","updatedAt","tenantId",status)
 VALUES ('gate-doc','T','term','APPLICANT','sample','test','text/plain',1,'alice',now(),'A','VERIFIED')`);
  assert.ok(
    (await req('cycles', { applicant: 'sample' })).some(
      (x) => x.previous === 'present' && x.target === 'first',
    ),
  );
  await req('cycles', { applicant: 'sample' }, 404, 'other');
  const newCycle = await req('reopen', move);
  assert.ok(newCycle.requiresFreshApproval);
  await req('reopen', move, 409);
  assert.equal(
    (await c.query('SELECT 1 FROM candidate_stage_approvals WHERE "progressId"=$1', [newCycle.resumed]))
      .rowCount,
    0,
  );
  assert.equal(
    (await c.query("SELECT status FROM candidate_stage_progress WHERE id='before'")).rows[0].status,
    'COMPLETED',
  );
  // Keep the actual rate limiter active across the browser and API runs.
  await new Promise((resolve) => setTimeout(resolve, 61000));
  test('TW-019');
  const series = { note, due: '2026-01-31T10:00:00Z', repeat: 'MONTHLY', end: '2026-02-28T10:00:00Z' };
  await req('schedule', series, 404, 'bob');
  const alarm = await req('schedule', series, 200, 'alice');
  await req('schedule', series, 409, 'alice');
  await req('respond', { ...alarm, action: 'STOP' }, 404, 'bob');
  const feb = await req('respond', { ...alarm, action: 'DONE' }, 200, 'alice');
  assert.equal(feb.next, '2026-02-28T10:00:00.000Z');
  await req('respond', { ...alarm, action: 'DONE' }, 409, 'alice');
  assert.equal((await req('respond', { ...alarm, due: feb.next, action: 'DONE' }, 200, 'alice')).next, null);
  assert.equal(nextOccurrence(new Date(feb.next), null, true, 31, 'Europe/Bratislava').getUTCDate(), 31);
  for (const repeat of ['CUSTOM', 'DAILY', 'WEEKLY']) {
    const task = await req('schedule', { ...series, repeat, days: 3 }, 200, 'alice');
    const edit = { ...series, repeat, days: 4, previous: task.id, previousDue: task.due };
    await req('schedule', { ...edit, due: '2027-01-01T00:00:00Z' }, 400, 'alice');
    const changed = await req('schedule', edit, 200, 'alice');
    await req('schedule', edit, 409, 'alice');
    await req('respond', { ...changed, action: 'STOP' }, 200, 'alice');
  }
  test('TW-020');
  const visit = {
    applicant: 'sample',
    type: 'CONSULATE',
    at: '2030-03-31T09:00:00Z',
    key: 'appointment-one',
  };
  await req('appointment', visit, 404);
  await req('configure', { ...job, kind: 'APPOINTMENT', code: visit.type, label: 'Consulate' });
  assert.equal((await req('appointment', visit)).reminderAt, '2030-03-30T09:00:00.000Z');
  await req('appointment', visit, 409);
  await req('visits', { applicant: 'sample' }, 404, 'other');
  await req('visits', { applicant: 'sample' }, 403, 'agent');
  await configure('AGENCY', true, 'agA');
  assert.equal((await req('visits', { applicant: 'sample' }, 200, 'agent')).length, 1);
  await req('visits', { applicant: 'sample' }, 403, 'remote');
  await configure('AGENCY', true, 'agC');
  await req('visits', { applicant: 'sample' }, 404, 'remote');
  await req('appointment', visit, 403, 'agent');
  test('TW-021');
  const cal = { zone: 'Europe/Bratislava', from: '08:00', until: '17:00', holidays: ['2026-12-21'] };
  const policy = { documentType: 'term', channel: 'EMAIL', at: '2026-12-19T11:00:00Z' };
  await req('configure', { kind: 'CALENDAR', value: { ...cal, zone: 'Wrong/Nowhere' }, revision: 0 }, 400);
  await configure('CALENDAR', cal);
  assert.equal((await req('policy', policy)).sendAt, '2026-12-22T07:00:00.000Z');
  for (const channel of ['IN_APP', 'URGENT','DIGEST'])
    assert.equal((await req('policy', { ...policy, channel })).sendAt, '2026-12-22T07:00:00.000Z');
  for (const channel of ['SECURITY'])
    assert.equal((await req('policy', { ...policy, channel })).sendAt, '2026-12-19T11:00:00.000Z');
  test('TW-022');
  assert.equal((await req('policy', policy)).source, 'SYSTEM');
  await configure('EXPIRY', [60, 30, 7]);
  assert.deepEqual((await req('policy', policy)).days, [60, 30, 7]);
  await configure('EXPIRY', [15, 5], 'term');
  assert.deepEqual((await req('policy', policy)).days, [15, 5]);
  await req('configure', { kind: 'EXPIRY', value: [5, 5], revision: 1 }, 400);
  await req('configure', { kind: 'EXPIRY', value: [0], revision: 1 }, 400);
  await c.query(`UPDATE documents SET "expiryDate"='2030-01-12' WHERE id='attach'`);
  const check = { document: 'attach', at: '2030-01-07T10:00:00Z' };
  assert.equal((await req('expiry', check)).due.interval, 5);
  await req('expiry', check, 404, 'other');
  await c.query(
    `UPDATE documents SET "notificationsMutedAt"=now(),"notificationsMutedById"='admin',"notificationsMuteReason"='Fixture muted' WHERE id='attach'`,
  );
  assert.equal((await req('expiry', check)).due, null);
  const priorCounts = await http('admin', 'POST', '/company-tools/review', 200, { data: {} });
  const base = await attribution(c);
  await c.query(`INSERT INTO candidate_workflow_assignments(id,"candidateId","workflowId","tenantId") VALUES('inconsistent','sample','flow','B');
 INSERT INTO documents(id,name,"documentTypeId","entityType","entityId","fileUrl","mimeType","fileSize","uploadedById","updatedAt","tenantId")
 VALUES('inconsistent-file','T','term','APPLICANT','sample','https://ao-fixture.fra1.cdn.digitaloceanspaces.com/documents/demo.pdf','text/plain',1,'alice',now(),'B')`);
  const after = await attribution(c);
  assert.equal(after.workflow.conflict, base.workflow.conflict + 1);
  assert.equal(after.documents.conflict, base.documents.conflict + 1);
  assert.equal(after.absoluteUrls, base.absoluteUrls + 1);
  assert.equal(after.confidentialLocators, base.confidentialLocators + 1);
  test('TW-024');
  const reportCounts = await req('review', {});
  assert.deepEqual(reportCounts, priorCounts);
  assert.deepEqual(Object.keys(reportCounts).sort(), ['documents', 'workflow']);
  await req('review', { tenantId: 'B' }, 400);
  await req('review', {}, 403, 'reader');
  await req('reopen', { ...move, assignment: 'inconsistent' }, 404);
  await req('reopen', { ...move, assignment: 'inconsistent' }, 404, 'other');
  test('TW-025');
  for (const who of ['admin', 'other']) await req('retention', { document: 'inconsistent-file' }, 404, who);
  test('TW-026');

  const csv =
    'employeeId,transactionType,transactionDate,amount,currency\n' +
    ids.A +
    ',Cash Advance,2028-04-03,12.30,EUR';
  await req('preview', { csv }, 403, 'reader');
  await req('preview', { csv: csv.replace('12.30', '=100') }, 400);
  await req('preview', { csv: csv + '\n' + csv.split('\n')[1] }, 400);
  await req('preview', { csv: csv.replace(ids.A, ids.B) }, 404);
  await req('preview', { csv: csv.replace('04-03', '03-03') }, 409);
  await c.query(
    `INSERT INTO finance_transaction_types(id,name,"isActive") VALUES('active-type','Cash Advance',true) ON CONFLICT(name) DO UPDATE SET "isActive"=true`,
  );
  await c.query(
    `INSERT INTO finance_transaction_types(id,name,"isActive") VALUES('inactive-type','Visa Fee',false) ON CONFLICT(name) DO UPDATE SET "isActive"=false`,
  );
  await req('preview', { csv: csv.replace('Cash Advance', 'Visa Fee') }, 400);
  await req('preview', { csv: csv.replace('Cash Advance', 'Bonus') }, 400);
  const preview = await req('preview', { csv });
  assert.equal(preview.totalAmount, '12.30');
  const confirmation = { csv, previewToken: preview.previewToken, key: 'batch-ao-0001' };
  await req('confirm', { ...confirmation, csv: csv.replace('12.30', '15.30') }, 409);
  const done = await req('confirm', confirmation);
  assert.equal(done.records.length, 1);
  assert.equal((await c.query('SELECT "applicantId" FROM financial_records WHERE "batchId"=$1',[done.batch.id])).rows[0].applicantId,'money-source');
  assert.equal((await req('confirm', confirmation)).replayed, true);
  assert.equal(
    (await c.query('SELECT 1 FROM financial_records WHERE "batchId"=$1', [done.batch.id])).rowCount,
    1,
  );
  assert.equal(
    (
      await c.query('SELECT 1 FROM audit_logs WHERE action=\'FINANCIAL_BATCH_COMMITTED\' AND "entityId"=$1', [
        done.batch.id,
      ])
    ).rowCount,
    1,
  );
  const second = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
  await c.query(
    `INSERT INTO employees(id,"firstName","lastName",email,phone,nationality,"dateOfBirth","addressLine1",city,country,"postalCode","updatedAt","agencyId","tenantId")
    VALUES ($1,'Test','Second','second@example.invalid','001','XX','1990-01-01','test','test','XX','000',now(),'agA','A')`,
    [second],
  );
  const pair = csv + '\n' + second + ',Cash Advance,2028-04-03,12.30,EUR';
  await req('preview', { csv: pair.replace('12.30', '16.30') }, 400);
  await req('preview', { csv: pair.replace(second, ids.B) }, 404);
  const approved = await req('preview', { csv: pair });
  assert.equal(approved.totalAmount, '24.60');
  const pairConfirm = { csv: pair, previewToken: approved.previewToken, key: 'batch-ao-0002' };
  const together = await Promise.all([req('confirm', pairConfirm), req('confirm', pairConfirm)]);
  assert.equal(together[0].batch.id, together[1].batch.id);
  assert.equal(together.filter((x) => x.replayed).length, 1);
  assert.equal(
    (await c.query('SELECT 1 FROM financial_records WHERE "batchId"=$1', [together[0].batch.id])).rowCount,
    2,
  );
  await c.query(
    `INSERT INTO document_type_permissions(id,"documentTypeId","roleId","canView","updatedAt") VALUES('restricted','term','System Admin',false,now())`,
  );
  const redacted = await http('admin', 'POST', '/company-tools/contracts', 200, {
    data: { employee: ids.A },
  });
  assert.equal(redacted.find((r) => r.id === ids.contract).contractDocumentId, null);
  await http('admin', 'POST', '/company-tools/retention', 403, { data: { document: 'attach' } });
  await http('admin', 'POST', '/company-tools/procurement', 403, {
    data: { ...procurement, status: 'REQUESTED' },
  });
  evidence['TW-025'].push(
    ['contracts', 200, 'admin'],
    ['retention', 403, 'admin'],
    ['procurement', 403, 'admin'],
  );
  return { evidence, attribution: after };
}
