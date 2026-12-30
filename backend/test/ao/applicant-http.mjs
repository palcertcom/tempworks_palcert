import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
export async function applicantWrites(c, http, ids, live, tokens) {
  const base = '/applicants',
    data = {
      firstName: 'Sample',
      lastName: 'Intake',
      phone: '+12025550121',
      email: 'applicant-test@example.invalid',
    };
  await http('reader', 'POST', base, 403, data);
  await http('alice', 'POST', base, 403, { ...data, tenantId: 'B' });
  const saved = await http('alice', 'POST', base, 201, data);
  assert.equal(saved.tenantId, 'A');
  assert.ok(saved.leadNumber);
  const another = await http('other', 'POST', base, 201, { ...data, lastName: 'Second' });
  assert.equal(another.tenantId, 'B');
  const taken = 'occupied-test@example.invalid';
  await http('other', 'POST', base, 201, { ...data, email: taken });
  assert.notEqual(another.id, saved.id);
  await http('other', 'PATCH', base + '/' + another.id, 200, { email: data.email, notes: 'Full form' });
  await http('other', 'PATCH', base + '/' + another.id, 200, { email: 'different-contact@example.invalid' });
  await http('other', 'PATCH', base + '/' + another.id, 409, { email: taken });
  const p = base + '/' + saved.id;
  await http('other', 'PATCH', p, 404, { notes: 'No' });
  await http('alice', 'PATCH', p, 400, { approvedById: 'alice' });
  await http('alice', 'PATCH', p, 200, { notes: 'Yes' });
  await http('alice', 'PATCH', p + '/status', 400, { status: 'bad' });
  await http('alice', 'PATCH', p + '/status', 200, { status: 'SCREENING' });
  await c.query(`UPDATE applicants SET "approvalStatus"='PENDING_APPROVAL' WHERE id=$1`, [saved.id]);
  await http('alice', 'PATCH', p + '/stage', 400, { stageId: 's-one' });
  await http('alice', 'POST', p + '/approve', 201, {});
  await http('alice', 'PATCH', p + '/stage', 200, { stageId: 's-one' });
  await http('alice', 'PATCH', p + '/financial', 403, { bankName: 'Test' });
  await http('alice', 'POST', p + '/reject', 201, { reason: 'Check' });
  await http('alice', 'POST', p + '/approve', 201, {});
  await http('alice', 'PATCH', p + '/agency', 403, { agencyId: 'agB' });
  await http('alice', 'PATCH', p + '/agency', 200, { agencyId: 'agA' });
  const promoted = await http('alice', 'POST', p + '/convert-to-candidate', 201, {});
  assert.equal(promoted.tier, 'CANDIDATE');
  await http('alice', 'POST', p + '/convert-to-candidate', 409, {});
  await http('admin', 'PATCH', p + '/financial', 200, { bankName: 'Test', salaryAgreed: 120 });
  const storage = live.app.get(require('../../dist/src/common/storage/storage.service').StorageService);
  const original = storage.uploadFile;
  storage.uploadFile = async (b, o) => ({ url: o.keyPrefix + '/private.png' });
  try {
    const body = new FormData();
    body.append(
      'photo',
      new Blob([Buffer.from('89504e470d0a1a0a00000000000000000000000000000000', 'hex')], {
        type: 'image/png',
      }),
      'a.png',
    );
    const r = await fetch(live.origin + '/api/v1' + p + '/photo', {
      method: 'PATCH',
      headers: { Authorization: 'Bearer ' + tokens.alice },
      body,
    });
    assert.equal(r.status, 200, await r.text());
  } finally {
    storage.uploadFile = original;
  }
  const perm = 'applicants:request-delete';
  await c.query(
    "INSERT INTO permissions(id,name,module,action) VALUES ($1,$1,'applicants','request-delete') ON CONFLICT(name) DO NOTHING",
    [perm],
  );
  await c.query(
    `INSERT INTO role_permissions("roleId","permissionId") SELECT 'Agency User',id FROM permissions WHERE name=$1`,
    [perm],
  );
  try {
    const path = p + '/delete-request',
      ask = { reason: 'Test request' };
    await http('remote', 'POST', path, 404, ask);
    await http('agent', 'DELETE', p, 403);
    const req = await http('agent', 'POST', path, 201, ask);
    await http('agent', 'POST', path, 400, ask);
    const list = base + '/delete-requests',
      review = list + '/' + req.id;
    const visible = await http('alice', 'POST', list, 201, {});
    assert.ok(visible.data.some((r) => r.id === req.id));
    await http('other', 'PATCH', review, 404, { status: 'APPROVED' });
    await http('alice', 'PATCH', review, 400, { status: 'BAD' });
    await c.query('UPDATE candidate_delete_requests SET "requestedById"=$1 WHERE id=$2', ['alice', req.id]);
    await http('alice', 'PATCH', review, 403, { status: 'APPROVED' });
    await http('admin', 'PATCH', review, 200, { status: 'REJECTED' });
    await http('admin', 'PATCH', review, 400, { status: 'APPROVED' });
    await http('admin', 'DELETE', p, 200);
    await http('admin', 'DELETE', p, 404);
  } finally {
    await c.query(
      `DELETE FROM role_permissions WHERE "roleId"='Agency User' AND "permissionId"=(SELECT id FROM permissions WHERE name=$1)`,
      [perm],
    );
  }
  return { applicantRoutes: 14 };
}
