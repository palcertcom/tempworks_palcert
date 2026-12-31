import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
const require = createRequire(import.meta.url);
export async function documentWrites(c, http, ids, live, tokens) {
  const { trackedUpload, withUploads } = require('../../dist/src/ao/upload-transaction');
  const removed = [];
  let count = 0;
  const fake = {
    uploadFile: async () => ({ key: 'generated-' + ++count }),
    deleteFileByUrlOrKey: async (key) => removed.push(key),
  };
  await withUploads(async (done) => {
    await trackedUpload(fake, Buffer.from('ok'), {});
    done();
  });
  await assert.rejects(
    withUploads(async () => {
      await trackedUpload(fake, Buffer.from('fail'), {});
      throw Error('rollback');
    }),
    /rollback/,
  );
  assert.deepEqual(removed, ['generated-2']);
  const storage = live.app.get(require('../../dist/src/common/storage/storage.service').StorageService);
  const original = storage.uploadFile,
    read = storage.readStoredFile,
    uploads = [];
  const { documentDownloadName } = require('../../dist/src/documents/document-download-name');
  const storedId = randomUUID();
  const fallbackId = randomUUID();
  const filename = (fileUrl, mimeType, data = []) =>
    documentDownloadName({ id: fallbackId, fileUrl, mimeType }, Buffer.from(data));
  const bytes = Buffer.from('%PDF-1.4\n%%EOF');
  // November's browser-selected filename survives the protected route.
  assert.equal(filename(`https://storage.invalid/docs/${storedId}.pdf?x=other.exe#fragment`, null, bytes), storedId + '.pdf');
  assert.equal(filename(`/uploads/${storedId}.jpeg`, 'image/jpeg', [255, 216, 255, 0]), storedId + '.jpeg');
  assert.equal(filename(`docs/${storedId}.docx`, null, [80, 75, 3, 4]), storedId + '.docx');
  assert.equal(filename('docs/private.pdf', null), fallbackId + '.pdf');
  assert.equal(filename('docs/secret?name=other.exe', 'image/png'), fallbackId + '.png');
  assert.equal(filename('docs/contract.doc', 'application/msword', bytes), fallbackId + '.pdf');
  assert.equal(filename('docs/contract', null, bytes), fallbackId + '.pdf');
  assert.equal(filename('docs/secret.html', 'text/html'), fallbackId + '.bin');
  assert.equal(filename('docs/secret', null, [80, 75, 3, 4]), fallbackId + '.bin');
  storage.uploadFile = async (buffer, options) => {
    uploads.push(options.keyPrefix);
    return { url: options.keyPrefix + '/' + storedId + '.pdf' };
  };
  let reads = 0;
  storage.readStoredFile = async () => { reads++; return bytes; };
  const path = '/documents',
    type = randomUUID(),
    role = randomUUID();
  const post = async (who, route, status, values, content = bytes) => {
    const body = new FormData();
    for (const [k, v] of Object.entries(values)) body.append(k, v);
    body.append('file', new Blob([content], { type: 'application/pdf' }), 'test.pdf');
    const res = await fetch(live.origin + '/api/v1' + path + route, {
      method: 'POST',
      body,
      headers: { Authorization: 'Bearer ' + tokens[who] },
    });
    const result = await res.json();
    assert.equal(res.status, status, route + JSON.stringify(result).slice(0, 160));
    assert.ok(!JSON.stringify(result).includes(storedId));
    return result;
  };
  await c.query(
    `INSERT INTO permissions(id,name,module,action) VALUES('documents:delete','documents:delete','documents','delete') ON CONFLICT(name) DO NOTHING`,
  );
  await c.query(
    `INSERT INTO role_permissions("roleId","permissionId") SELECT 'System Admin',id FROM permissions WHERE name='documents:delete'`,
  );
  try {
    await c.query(
      `INSERT INTO document_types(id,name,category,"updatedAt") VALUES ($1,'Doc example','test',now())`,
      [type],
    );
    await c.query(`INSERT INTO roles(id,name,"updatedAt") VALUES ($1,'Doc example role',now())`, [role]);
    const data = { name: 'Employment Contract', entityType: 'EMPLOYEE', entityId: ids.A, documentTypeId: type };
    await post('other', '/upload', 404, data);
    await post('reader', '/upload', 403, data);
    await post('alice', '/upload', 400, data, 'text');
    assert.equal(uploads.length, 0);
    const expired = await post('alice', '/upload', 201, { ...data, expiryDate: '2021-01-01' });
    const alerts = await c.query(
      'SELECT severity,status,"tenantId" FROM compliance_alerts WHERE "documentId"=$1',
      [expired.id],
    );
    assert.deepEqual(alerts.rows, [{ severity: 'CRITICAL', status: 'OPEN', tenantId: 'A' }]);
    await http('admin', 'DELETE', path + '/' + expired.id, 200);
    const originalDoc = await post('alice', '/upload', 201, data);
    const p = path + '/' + originalDoc.id;
    // Exercise the real AO GET on its read-only pool, including the URL
    // shared by the mobile download button and inline document viewer.
    const file = async (who, status, attachment = false) => {
      const before = reads;
      const res = await fetch(live.origin + '/api/v1' + p + '/file' + (attachment ? '?download=1' : ''), {
        headers: { Authorization: 'Bearer ' + tokens[who] },
      });
      assert.equal(res.status, status, 'document file for ' + who);
      assert.equal(reads - before, status === 200 ? 1 : 0);
      if (status !== 200) {
        const error = await res.text();
        assert.ok(!error.includes(storedId));
        assert.doesNotMatch(error, /private\.pdf|%PDF/);
        return;
      }
      assert.match(res.headers.get('cache-control'), /private, no-store/);
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
      assert.match(res.headers.get('content-type'), /^application\/pdf/);
      const disposition = res.headers.get('content-disposition');
      assert.match(disposition, attachment ? /^attachment;/ : /^inline;/);
      assert.doesNotMatch(disposition, /private\.pdf|uploads|documents\//);
      assert.ok(disposition.includes('filename="' + storedId + '.pdf"'));
      assert.ok(disposition.endsWith("filename*=UTF-8''" + storedId + '.pdf'));
      assert.deepEqual(Buffer.from(await res.arrayBuffer()), bytes);
    };
    await file('alice', 200);
    await file('other', 404);
    const archive = async (who, list, expected) => {
      const before = reads;
      const res = await fetch(live.origin + '/api/v1/documents/bulk-download', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + tokens[who], 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: list }),
      });
      assert.equal(res.status, expected ? 200 : 404);
      assert.equal(reads - before, expected);
      if (!expected) {
        assert.ok(!(await res.text()).includes(storedId));
        return;
      }
      assert.match(res.headers.get('cache-control'), /private, no-store/);
      assert.match(res.headers.get('content-type'), /^application\/zip/);
      assert.ok(res.headers.get('content-disposition').endsWith('; count=' + expected));
      const zip = await require('jszip').loadAsync(await res.arrayBuffer(), { checkCRC32: true });
      const entries = Object.values(zip.files).filter(e => !e.dir);
      assert.equal(entries.length, expected);
      for (const entry of entries) {
        assert.match(entry.name, /^[^/]+\/Doc_example\/[^/]+\.pdf$/);
        assert.deepEqual(await entry.async('nodebuffer'), bytes);
      }
    };
    await archive('alice', [originalDoc.id, originalDoc.id, randomUUID()], 1);
    await archive('other', [originalDoc.id], 0);
    // A platform SUPER can read both tenants. A role name alone must not
    // keep that access after revocation, even with the same session token.
    await c.query(`INSERT INTO platform_admins(id,"userId",level) VALUES ('doc-super','admin','SUPER')`);
    try {
      await file('admin', 200, true);
      await c.query(`UPDATE documents SET "tenantId"='B',"entityId"=$1 WHERE id=$2`, [ids.B, originalDoc.id]);
      await file('admin', 200);
      await file('admin', 200, true);
      await file('alice', 404, true);
      await archive('admin', [originalDoc.id, randomUUID()], 1);
      await archive('alice', [originalDoc.id], 0);
      // Revoking platform authority during the storage read must prevent release.
      storage.readStoredFile = async () => {
        await c.query("DELETE FROM platform_admins WHERE id='doc-super'");
        return bytes;
      };
      const revoked = await fetch(live.origin + '/api/v1/documents/bulk-download', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + tokens.admin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: [originalDoc.id] }),
      });
      assert.equal(revoked.status, 403);
      assert.doesNotMatch(revoked.headers.get('content-type'), /zip/);
      storage.readStoredFile = async () => { reads++; return bytes; };
      await c.query("DELETE FROM platform_admins WHERE id='doc-super'");
      await file('admin', 404);
      await archive('admin', [originalDoc.id], 0);
    } finally {
      await c.query("DELETE FROM platform_admins WHERE id='doc-super'");
      await c.query(`UPDATE documents SET "tenantId"='A',"entityId"=$1 WHERE id=$2`, [ids.A, originalDoc.id]);
    }
    const endpoint = path + '/entity-counts?entityType=EMPLOYEE&ids=';
    const counts = (who, status = 200) => http(who, 'GET', endpoint + ids.A + ',' + ids.B, status);
    const checkCount = async (who, id) => {
      const rows = await counts(who);
      const details = await http(who, 'GET', path + '/entity/EMPLOYEE/' + id, 200);
      assert.deepEqual(rows.map(row => row.id), [ids.A, ids.B]);
      assert.equal(rows.find(row => row.id !== id).count, 0);
      assert.equal(rows.find(row => row.id === id).count, details.meta.total);
      return details.meta.total;
    };
    await counts(null, 401);
    const active = await checkCount('alice', ids.A);
    assert.ok(active >= 1);
    await checkCount('other', ids.B);
    await http('alice', 'GET', endpoint + ids.A + '&tenantId=B', 400);
    await http('alice', 'GET', endpoint + ids.A + '&ids=' + ids.B, 400);
    await http('alice', 'GET', endpoint + Array.from({ length: 81 }, (_, i) => i).join(','), 400);
    await http('alice', 'GET', path + '/entity-counts?entityType=USER&ids=admin', 400);
    const applicants = await http('alice', 'GET', path + '/entity-counts?entityType=APPLICANT&ids=sample,missing', 200);
    const sample = await http('alice', 'GET', path + '/entity/APPLICANT/sample', 200);
    assert.deepEqual(applicants, [{ id: 'sample', count: sample.meta.total }, { id: 'missing', count: 0 }]);
    assert.equal(originalDoc.tenantId, 'A');
    await http('other', 'PATCH', p, 404, { name: 'Bad' });
    await http('alice', 'PATCH', p, 400, { tenantId: 'B' });
    const countContracts = async () =>
      (await c.query('SELECT id FROM employment_contracts WHERE "employeeId"=$1', [ids.A])).rowCount;
    const count = await countContracts();
    await c.query(
      `INSERT INTO ao_contract_files(tenant,contract,document,kind) VALUES ('A',$1,$2,'CONTRACT')`,
      [ids.contract, originalDoc.id],
    );
    await http('alice', 'PATCH', p, 200, { name: 'Changed', issueDate: '2026-01-01' });
    assert.equal(await countContracts(), count);
    assert.equal(
      (
        await c.query(`SELECT "startDate"::date::text AS d FROM employment_contracts WHERE id=$1`, [
          ids.contract,
        ])
      ).rows[0].d,
      '2026-01-01',
    );
    await c.query(`DELETE FROM ao_contract_files WHERE contract=$1 AND document=$2`, [
      ids.contract,
      originalDoc.id,
    ]);
    await http('other', 'POST', p + '/verify', 404, { action: 'VERIFY' });
    await c.query(
      `INSERT INTO stage_templates(id,name,"order","requirementsDocuments","updatedAt") VALUES ('auto-check','Verify',901,ARRAY['Doc example'],now()),('auto-next','Next',902,ARRAY[]::text[],now())`,
    );
    await http('alice', 'PATCH', '/workflow/employees/' + ids.A + '/current-stage', 200, {
      stageId: 'auto-check',
    });
    const approved = await http('alice', 'POST', p + '/verify', 201, { action: 'VERIFY' });
    assert.equal(approved.status, 'VERIFIED');
    assert.equal(
      (
        await c.query(
          `SELECT "stageId" FROM employee_stages WHERE "employeeId"=$1 AND status='IN_PROGRESS'`,
          [ids.A],
        )
      ).rows[0].stageId,
      'auto-next',
    );
    assert.equal(approved.hasFile, true);
    assert.ok(!('fileUrl' in approved));
    await http('alice', 'POST', p + '/verify', 400, { action: 'VERIFY' });
    await http('alice', 'POST', p + '/revert-verification', 400, { reason: '' });
    const undone = await http('alice', 'POST', p + '/revert-verification', 200, { reason: 'Recheck' });
    assert.equal(undone.status, 'PENDING');
    const legacyAlert = await c.query(
      'UPDATE compliance_alerts SET "tenantId"=NULL WHERE "documentId"=$1 RETURNING id',
      [originalDoc.id],
    );
    assert.equal(legacyAlert.rowCount, 1);
    await http('alice', 'POST', p + '/verify', 201, { action: 'REJECT', reason: 'Mismatch' });
    const resolved = await c.query('SELECT status,"tenantId" FROM compliance_alerts WHERE id=$1', [
      legacyAlert.rows[0].id,
    ]);
    assert.deepEqual(resolved.rows, [{ status: 'RESOLVED', tenantId: null }]);
    await http('alice', 'POST', p + '/archive', 200, {});
    assert.equal(await checkCount('alice', ids.A), active - 1);
    const entity = path + '/entity/EMPLOYEE/' + ids.A;
    const includesDocument = async (who, query) => {
      const result = await http(who, 'GET', entity + query, 200);
      return result.data.some(row => row.id === originalDoc.id);
    };
    assert.equal(await includesDocument('alice', ''), false);
    assert.equal(await includesDocument('alice', '?archived=archived'), true);
    assert.equal(await includesDocument('alice', '?archived=all'), true);
    assert.equal(await includesDocument('other', '?archived=all'), false);
    await http('alice', 'GET', entity + '?archived=invalid', 400);
    await http('alice', 'GET', entity + '?archived=all&tenantId=B', 400);
    await http('alice', 'POST', p + '/unarchive', 200, {});
    assert.equal(await includesDocument('alice', '?archived=active'), true);
    assert.equal(await includesDocument('alice', '?archived=archived'), false);
    await http('other', 'POST', path + '/bulk-download', 404, { ids: [originalDoc.id] });
    await c.query('UPDATE documents SET "tenantId"=NULL WHERE id=$1', [originalDoc.id]);
    await c.query('UPDATE document_types SET "isActive"=false WHERE id=$1', [type]);
    await post('alice', '/upload', 404, data);
    await http('other', 'PATCH', p, 404, { name: 'Foreign' });
    await file('alice', 200, true);
    await file('other', 404);
    const retained = await http('alice', 'PATCH', p, 200, { name: 'Archived type', documentTypeId: type });
    assert.equal(retained.tenantId, null);
    const zip = await fetch(live.origin + '/api/v1/documents/bulk-download', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + tokens.alice, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: [originalDoc.id] }),
    });
    assert.equal(zip.status, 200);
    assert.equal(
      Buffer.from(await zip.arrayBuffer())
        .subarray(0, 2)
        .toString(),
      'PK',
    );
    await c.query('UPDATE document_types SET "isActive"=true WHERE id=$1', [type]);
    const renew = '/' + originalDoc.id + '/renew';
    await post('other', renew, 404, {});
    const fresh = await post('alice', renew, 201, { expiryDate: '2030-01-01' });
    assert.equal(fresh.renewedFromId, originalDoc.id);
    for (const [doc, event] of [[originalDoc.id,'DOCUMENT_UPLOADED'],[originalDoc.id,'DOCUMENT_APPROVED'],[fresh.id,'DOCUMENT_RENEWED']]) {
      const {rows} = await c.query(`SELECT "tenantId","userId" FROM notification_email_outbox
        WHERE "documentId"=$1 AND "eventType"=$2 UNION ALL SELECT "tenantId","userId" FROM notification_email_deferrals
        WHERE "documentId"=$1 AND "eventType"=$2`,[doc,event]);
      assert.ok(rows.length > 0 && rows.every(r => r.tenantId === 'A' && r.userId !== 'other'),event);
      assert.equal(new Set(rows.map(r=>r.userId)).size,rows.length);
    }
    await post('alice', renew, 409, {});
    assert.equal(uploads.length, 3);
    await http('alice', 'POST', p + '/unarchive', 409, {});
    await http('other', 'DELETE', path + '/' + fresh.id, 403);
    await http('admin', 'DELETE', path + '/' + fresh.id, 200);
    await http('admin', 'DELETE', p, 200);
    await file('alice', 404);
    const beforeProof = await checkCount('alice', ids.A);
    const attendance = randomUUID();
    await c.query(
      `INSERT INTO attendance_records(id,"employeeId","tenantId",date,"updatedAt") VALUES ($1,$2,'A','2034-11-06',now())`,
      [attendance, ids.A],
    );
    const proof = await post('alice', '/upload', 201, {
      ...data,
      entityType: 'ATTENDANCE',
      entityId: attendance,
    });
    assert.equal(proof.entityId, attendance);
    assert.equal(await checkCount('alice', ids.A), beforeProof + 1);
    await checkCount('other', ids.B);
    await http('admin', 'DELETE', path + '/' + proof.id, 200);
    const permissions = path + '/type-permissions/' + type + '/' + role;
    await http('admin', 'POST', permissions, 403, { canView: false });
    await c.query(
      `INSERT INTO platform_admins(id,"userId",level) VALUES ('platform-doc','admin','OPERATOR')`,
    );
    const grant = await http('admin', 'POST', permissions, 201, { canView: false });
    assert.equal(grant.canView, false);
    // Keep the subsequent inbox and rollback fixtures independent of these real side effects.
    const documents = [expired.id, originalDoc.id, fresh.id, proof.id];
    const bells = await c.query(
      `DELETE FROM notifications WHERE params->>'documentId'=ANY($1::text[])
       RETURNING "tenantId","userId","eventType"`, [documents],
    );
    assert.ok(bells.rowCount && bells.rows.every(r => r.tenantId === 'A' && r.userId !== 'other'));
    await c.query('DELETE FROM notification_email_deferrals WHERE "documentId"=ANY($1::text[])', [documents]);
    await c.query('DELETE FROM notification_email_outbox WHERE "documentId"=ANY($1::text[])', [documents]);
    return { documentRoutes: 10, documentFileChecks: 10 };
  } finally {
    storage.uploadFile = original;
    await c.query(
      `DELETE FROM role_permissions WHERE "roleId"='System Admin' AND "permissionId"=(SELECT id FROM permissions WHERE name='documents:delete')`,
    );
    storage.readStoredFile = read;
    await c.query("DELETE FROM platform_admins WHERE id='platform-doc'");
  }
}
