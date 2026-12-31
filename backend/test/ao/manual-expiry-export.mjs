import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { Workbook } = require('exceljs');
const { attendanceSheetNames } = require('../../dist/src/attendance/worksheet-name');

export async function manualExpiryExport(c, http, ids, live, tokens, writes) {
  const allocate = attendanceSheetNames('Summary');
  const long = 'x'.repeat(30) + '😀';
  const titles = ['Summary', 'history', 'ab', 'AB', " 'ab' ", 'ab (2)', 'A/B', 'a:b', long, long, ''].map(allocate);
  assert.equal(new Set(titles.map((x) => x.toLowerCase())).size, titles.length);
  for (const title of titles) {
    assert.ok(title.length && title.length <= 31);
    assert.doesNotMatch(title, /^'|'$|[\uD800-\uDBFF]$|^summary$|^history$|[?*/:\[\]\\]/i);
  }
  const file = async (who, suffix = '') => {
    const r = await fetch(live.origin + '/api/v1/attendance/export/excel?year=2026&month=12' + suffix,
      { headers: { Authorization: 'Bearer ' + tokens[who] } });
    assert.equal(r.status, 200);
    const workbook = new Workbook();
    await workbook.xlsx.load(Buffer.from(await r.arrayBuffer()));
    return workbook.worksheets.map((sheet) => sheet.name);
  };
  const path = '/compliance/generate-alerts';
  const scan = (status = 200, who = 'admin') => http(who, 'GET', path, status);
  const docs = ['scan-due','scan-foreign','scan-archive','scan-mixed','scan-legacy','scan-later','scan-deleted'];
  await c.query("INSERT INTO platform_admins(id,\"userId\",level) VALUES('scan-super','admin','SUPER')");
  try {
    await scan(403);
    for (const name of ['attendance:read', 'compliance:read']) {
      await c.query('INSERT INTO permissions(id,name,module,action) VALUES ($1,$1,$2,$3)', [name,...name.split(':')]);
      for (const role of ['System Admin','HR Manager'])
        await c.query('INSERT INTO role_permissions("roleId","permissionId") VALUES($1,$2)', [role,name]);
    }
    const all = await file('admin');
    assert.deepEqual(all.slice(0, 2), ['Test Employee', 'Test Employee (2)']);
    assert.equal(all.length, 3);
    assert.deepEqual(await file('admin', '&employeeId=' + ids.A), ['Test Employee']);
    await c.query('UPDATE employees SET "firstName"=$1 WHERE id=$2',['Invalid/Test',ids.B]);
    const special = await file('admin');
    assert.ok(special.includes('Invalid Test Employee'));
    const url = '/attendance/export/excel?year=2026&month=12';
    await http('alice', 'GET', url + '&employeeId=' + ids.A, 400);
    await c.query(`INSERT INTO employee_agency_access (id,"employeeId","agencyId","canView")
      VALUES ('scan-own',$1,'agA',true),('scan-other',$2,'agA',true)`,[ids.A,ids.B]);
    const restricted = await file('alice');
    assert.equal(restricted[0], 'Test Employee');
    assert.equal(restricted.length, 2);
    assert.ok(!restricted.includes('Invalid Test Employee'));
    await http('alice', 'GET', url + '&employeeId=' + ids.B, 400);
    await c.query("UPDATE employee_agency_access SET \"canView\"=false WHERE id='scan-own'");
    await http('alice', 'GET', url, 400);

    for (const id of docs) {
      await c.query(`INSERT INTO documents
        (id,name,"documentTypeId","entityType","entityId","fileUrl","mimeType","fileSize","uploadedById","updatedAt",
         "tenantId","expiryDate","archivedAt","deletedAt")
        VALUES ($1,$1,'term','EMPLOYEE',$2,'test','text/plain',1,'alice',now(),$3,
          now()+($4::int * interval '1 day'),$5,$6)`, [
        id, ['scan-foreign','scan-mixed'].includes(id) ? ids.B : ids.A,
        id==='scan-legacy' ? null : id==='scan-foreign' ? 'B' : 'A',
        id==='scan-later' ? 90 : id==='scan-legacy' ? 12 : 3,
        id==='scan-archive' ? new Date() : null, id==='scan-deleted' ? new Date() : null,
      ]);
    }
    const alerts = async () => (await c.query(`SELECT "documentId","tenantId",severity FROM compliance_alerts
      WHERE "documentId"=ANY($1::text[]) ORDER BY "documentId"`, [docs])).rows;
    await writes('one', false);
    try { await scan(503); } finally { await writes('one', true); }
    assert.deepEqual(await alerts(), []);
    const runs = await Promise.all([scan(), scan(200, 'alice')]);
    assert.deepEqual(runs.map(r => r.message).sort(), ['Generated 0 new compliance alerts','Generated 2 new compliance alerts']);
    await c.query(`UPDATE compliance_alerts SET status='ACKNOWLEDGED' WHERE "documentId"='scan-due'`);
    assert.equal((await scan()).message, 'Generated 0 new compliance alerts');
    assert.deepEqual(await alerts(), [
      {documentId:'scan-due',tenantId:'A',severity:'CRITICAL'},
      {documentId:'scan-legacy',tenantId:'A',severity:'HIGH'},
    ]);
    assert.equal((await c.query(`SELECT id FROM ao_events WHERE operation='GENERATE_DOCUMENT_EXPIRY_ALERT'
      AND subject=ANY($1::text[]) AND tenant='A'`,[docs])).rowCount,2);
    return { manualExpiry: 'PASS', attendanceWorkbook: 'PASS' };
  } finally {
    await c.query("DELETE FROM employee_agency_access WHERE id IN ('scan-own','scan-other')");
    await c.query('DELETE FROM compliance_alerts WHERE "documentId"=ANY($1::text[])', [docs]);
    await c.query('DELETE FROM documents WHERE id=ANY($1::text[])', [docs]);
    await c.query('UPDATE employees SET "firstName"=$1 WHERE id=$2',['Test',ids.B]);
    await c.query("DELETE FROM platform_admins WHERE id='scan-super'");
    await c.query("DELETE FROM role_permissions WHERE \"permissionId\" IN ('attendance:read','compliance:read')");
    await c.query("DELETE FROM permissions WHERE id IN ('attendance:read','compliance:read')");
  }
}
