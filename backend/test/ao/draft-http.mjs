import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
const require = createRequire(import.meta.url);
export async function draftWrites(c, http, live, tokens) {
  const p = '/application-drafts/mine',
    data = { formData: { firstName: 'Sample' } };
  await http('reader', 'PUT', p, 403, data);
  await http('admin', 'PUT', p, 404, { ...data, jobAdId: 'unknown' });
  const d = await http('admin', 'PUT', p, 200, data);
  assert.equal((await http('admin', 'GET', p, 200)).id, d.id);
  await c.query("UPDATE ao_events SET tenant='B' WHERE subject=$1 AND operation='DRAFT_CREATE'", [d.id]);
  await http('admin', 'GET', p, 404);
  await http('admin', 'PUT', p, 404, data);
  await http('admin', 'DELETE', p, 404);
  await c.query("UPDATE ao_events SET tenant='A' WHERE subject=$1 AND operation='DRAFT_CREATE'", [d.id]);
  await http('alice', 'DELETE', p, 200);
  assert.equal((await http('admin', 'GET', p, 200)).id, d.id);
  const storage = live.app.get(require('../../dist/src/common/storage/storage.service').StorageService);
  const original = storage.uploadFile,
    del = storage.deleteFileByUrlOrKey,
    removed = [];
  storage.uploadFile = async (b, o) => ({ url: o.keyPrefix + '/' + randomUUID() + '.png' });
  storage.deleteFileByUrlOrKey = async (key) => removed.push(key);
  async function upload(part, name) {
    const body = new FormData();
    body.append(
      'file',
      new Blob([Buffer.from('89504e470d0a1a0a00000000000000000000000000000000', 'hex')], {
        type: 'image/png',
      }),
      'a.png',
    );
    if (name) body.append('documentTypeName', name);
    const r = await fetch(live.origin + '/api/v1' + p + '/' + part, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + tokens.admin },
      body,
    });
    const text = await r.text();
    assert.equal(r.status, 201, text);
    assert.ok(!text.includes('application-drafts/'));
    return JSON.parse(text);
  }
  try {
    await upload('photo');
    await http('admin', 'DELETE', p + '/photo', 200);
    const bad = await upload('documents', 'Unregistered');
    const result = {
      firstName: 'Sample',
      lastName: 'Draft',
      email: 'draft-test@example.invalid',
      phone: '+12025550121',
      applicationData: data.formData,
    };
    await http('admin', 'POST', p + '/submit', 409, result);
    assert.equal((await http('admin', 'GET', p, 200)).documents.length, 1);
    assert.equal((await c.query('SELECT id FROM applicants WHERE email=$1', [result.email])).rowCount, 0);
    await http('admin', 'DELETE', p + '/documents/' + bad.documents[0].id, 200);
    await upload('documents', 'Termination test');
    for (const name of ['Passport', 'Visa', 'Work Permit']) {
      await c.query('INSERT INTO document_types(id,name,category,"updatedAt") VALUES($1,$2,$3,now())', [
        'draft-' + name.replace(' ', ''),
        name,
        'draft',
      ]);
      await upload('documents', name);
    }
    // UI report, partial item 2: the missing dates are named by the form's
    // own fields, so the form can move to their step and highlight them.
    const missing = await http('admin', 'POST', p + '/submit', 400, result);
    assert.equal(missing.code, 'VALIDATION.FAILED');
    assert.deepEqual(missing.fields.map((f) => f.field).sort(), ['passportExpiryDate', 'passportIssueDate']);
    assert.deepEqual(missing.fields.map((f) => f.code).sort(), ['VALIDATION.EXPIRY_DATE_REQUIRED', 'VALIDATION.ISSUE_DATE_REQUIRED']);
    Object.assign(result.applicationData, {
      passportNumber: 'P01',
      passportIssueDate: '2024-01-01',
      passportExpiryDate: '2040-01-01',
      euVisaExpiryDate: '2041-02-01',
      workPermitExpiryDate: '2042-04-01',
    });
    await upload('photo');
    const other = await http('other', 'POST', '/applicants', 201, {
      firstName: 'Earlier',
      lastName: 'Application',
      email: result.email,
      phone: '+12025550134',
    });
    const a = await http('admin', 'POST', p + '/submit', 201, result);
    assert.notEqual(a.id, other.id);
    assert.equal(
      (await c.query('SELECT id FROM applicants WHERE email=$1 AND "tenantId"=$2', [result.email, 'A']))
        .rowCount,
      1,
    );
    assert.equal(other.tenantId, 'B');
    assert.equal(
      (await c.query('SELECT id FROM documents WHERE "entityId"=$1 AND "tenantId"=$2', [a.id, 'A'])).rowCount,
      4,
    );
    assert.equal(
      (await c.query('SELECT id FROM documents WHERE "entityId"=$1 AND "expiryDate" IS NOT NULL', [a.id]))
        .rowCount,
      3,
    );
    assert.equal(removed.length, 2);
    assert.equal((await c.query('SELECT id FROM application_drafts WHERE id=$1', [d.id])).rowCount, 0);
    await upload('photo');
    await http('admin', 'DELETE', p, 200);
    assert.equal(removed.length, 3);
  } finally {
    storage.uploadFile = original;
    storage.deleteFileByUrlOrKey = del;
  }
  return { draftRoutes: 7 };
}
