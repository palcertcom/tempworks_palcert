import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
export async function contractWrites(c, http, ids, live, tokens) {
  const storage = live.app.get(require('../../dist/src/common/storage/storage.service').StorageService);
  const original = storage.uploadFile,
    uploads = [];
  storage.uploadFile = async (buffer, options) => {
    uploads.push(options.keyPrefix);
    return { url: options.keyPrefix + '/private.pdf' };
  };
  const send = async (who, method, path, status, values) => {
    const body = new FormData();
    for (const [k, v] of Object.entries(values)) body.append(k, v);
    body.append('file', new Blob(['%PDF-1.4\n%%EOF'], { type: 'application/pdf' }), 'test.pdf');
    const res = await fetch(live.origin + '/api/v1' + path, {
      method,
      body,
      headers: { Authorization: 'Bearer ' + tokens[who] },
    });
    const result = await res.json();
    assert.equal(res.status, status, path + JSON.stringify(result).slice(0, 160));
    assert.ok(!JSON.stringify(result).includes('private.pdf'));
    return result;
  };
  const base = '/employees/' + ids.A + '/contracts',
    settings = '/contracts/settings/',
    types = settings + 'document-types',
    sweep = settings + 'run-status-sweep';
  const data = { startDate: '2040-03-01', contractType: 'Test' };
  // This fixture starts with no custom contract types. Leave the following
  // default-type synchronization check in exactly the same state.
  const config = "SELECT id FROM system_settings WHERE key='contracts.documentTypeIds'";
  assert.equal((await c.query(config)).rowCount, 0);
  try {
    await http('admin', 'POST', sweep, 403);
    await http('admin', 'PUT', types, 403, { documentTypeIds: [] });
    await c.query(`INSERT INTO platform_admins(id,"userId",level) VALUES ('platform-ct','admin','OPERATOR');
 INSERT INTO document_types(id,name,category,"updatedAt") VALUES ('ct-agreement','Employment contract AO','test',now())`);
    await http('admin', 'PUT', types, 400, { documentTypeIds: ['unknown'] });
    await http('admin', 'PUT', types, 200, { documentTypeIds: ['ct-agreement'] });
    const evaluated = await http('admin', 'POST', sweep, 201, {});
    assert.equal(evaluated.tenantId, 'A');
    await http('reader', 'POST', base, 403, data);
    await http('other', 'POST', base, 404, data);
    await http('alice', 'POST', base, 400, { ...data, endDate: '2039-01-01' });
    const item = await http('alice', 'POST', base, 201, data);
    assert.equal(item.tenantId, 'A');
    const path = base + '/' + item.id;
    await http('other', 'PATCH', path, 404, { notes: 'foreign' });
    await http('alice', 'PATCH', path, 200, { notes: 'Edited' });
    await http('other', 'DELETE', path, 404);
    await http('alice', 'DELETE', path, 200);
    await http('alice', 'DELETE', path, 404);
    await send('other', 'POST', base + '/with-document', 404, data);
    await c.query(
      `INSERT INTO document_type_permissions(id,"documentTypeId","roleId","canView","canEdit","canUpload","updatedAt") VALUES ('deny-upload','ct-agreement','HR Manager',true,true,false,now())`,
    );
    await send('alice', 'POST', base + '/with-document', 403, data);
    await c.query("DELETE FROM document_type_permissions WHERE id='deny-upload'");
    assert.equal(uploads.length, 0);
    const signed = await send('alice', 'POST', base + '/with-document', 201, data);
    const route = base + '/' + signed.id;
    await http('alice', 'PATCH', '/documents/' + signed.documentId, 200, { expiryDate: '2042-03-01' });
    const dates = await c.query(
      'SELECT c."endDate",e."contractEndDate" FROM employment_contracts c JOIN employees e ON e.id=c."employeeId" WHERE c.id=$1',
      [signed.id],
    );
    for (const date of Object.values(dates.rows[0]))
      assert.equal(new Date(date).toISOString().slice(0, 10), '2042-03-01');
    const edited = await send('alice', 'PATCH', route + '/with-document', 200, { notes: 'replacement' });
    assert.ok(edited.documentId && signed.documentId !== edited.documentId);
    await c.query(
      `INSERT INTO document_types(id,name,category,"updatedAt") VALUES ('cc72d37f-a0eb-4dab-b638-79d2dc5ae01f','Employment Contract Termination AO','test',now())`,
    );
    const end = { endDate: '2041-03-01', documentTypeId: 'cc72d37f-a0eb-4dab-b638-79d2dc5ae01f' };
    await send('other', 'POST', route + '/end', 404, end);
    const closed = await send('alice', 'POST', route + '/end', 200, end);
    assert.ok(closed.terminationDocumentId && closed.terminationDocumentId !== edited.documentId);
    const result = await c.query(
      `SELECT t."documentId" AS term,c."documentId" AS original FROM employment_contracts c JOIN employment_contract_termination_links t ON t."contractId"=c.id WHERE c.id=$1`,
      [signed.id],
    );
    assert.deepEqual(result.rows, [{ term: closed.terminationDocumentId, original: edited.documentId }]);
    await http('admin', 'PUT', types, 200, { documentTypeIds: [] });
    const snapshot = async () =>
      (
        await c.query(
          `SELECT c.id,c."startDate",c."endDate",e."contractEndDate"
      FROM employment_contracts c JOIN employees e ON e.id=c."employeeId"
      WHERE e.id=$1 AND c."deletedAt" IS NULL ORDER BY c.id`,
          [ids.A],
        )
      ).rows;
    const before = await snapshot();
    await http('alice', 'PATCH', '/documents/' + closed.terminationDocumentId, 200, {
      issueDate: '2040-11-01',
    });
    assert.deepEqual(await snapshot(), before);
    await send('alice', 'POST', route + '/end', 409, end);
    assert.equal(uploads.length, 3);
    await http('alice', 'DELETE', route, 200);
    return { contractRoutes: 8 };
  } finally {
    storage.uploadFile = original;
    await c.query(
      "DELETE FROM system_settings WHERE key='contracts.documentTypeIds' AND \"updatedById\"='admin'",
    );
    await c.query("DELETE FROM platform_admins WHERE id='platform-ct'");
  }
}
