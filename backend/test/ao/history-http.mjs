import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
export async function historyWrites(c, http, ids, live, tokens) {
  const storage = live.app.get(require('../../dist/src/common/storage/storage.service').StorageService);
  const original = storage.uploadFile,
    uploads = [];
  storage.uploadFile = async (buffer, options) => {
    uploads.push(options.keyPrefix);
    return { url: options.keyPrefix + '/private.pdf' };
  };
  const send = async (who, path, status) => {
    const body = new FormData();
    body.append('file', new Blob(['%PDF-1.4\n%%EOF'], { type: 'application/pdf' }), 'test.pdf');
    const res = await fetch(live.origin + '/api/v1' + path + '/attachments', {
      method: 'POST',
      body,
      headers: { Authorization: 'Bearer ' + tokens[who] },
    });
    const result = await res.json();
    assert.equal(res.status, status, JSON.stringify(result).slice(0, 170));
    assert.ok(!JSON.stringify(result).includes('private.pdf'));
    return result;
  };
  try {
    await c.query(`INSERT INTO work_history_event_types(id,value,label,"isActive") VALUES ('AO_HISTORY_TEST','AO_HISTORY_TEST','History test',true)`);
    const base = '/employees/' + ids.A + '/work-history',
      data = { eventType: 'AO_HISTORY_TEST', date: '2026-03-01' };
    await http('reader', 'POST', base, 403, data);
    await http('other', 'POST', base, 404, data);
    await http('alice', 'POST', base, 400, { ...data, date: '2026-02-31' });
    const item = await http('alice', 'POST', base, 201, data);
    assert.equal(item.tenantId, 'A');
    const path = base + '/' + item.id;
    await http('other', 'PATCH', path, 404, { description: 'X' });
    await http('alice', 'PATCH', path, 200, { description: 'Edited' });
    await send('other', path, 404);
    assert.equal(uploads.length, 0);
    const f = await send('alice', path, 201);
    const remove = path + '/attachments/' + f.id;
    await http('other', 'DELETE', remove, 404);
    await http('alice', 'DELETE', remove, 200);
    await http('alice', 'DELETE', remove, 404);
    await http('alice', 'DELETE', path, 200);
    await send('alice', path, 404);
    const n = '/profile-notes',
      owner = { ownerType: 'EMPLOYEE', ownerId: ids.A, text: 'Attachment test', isPrivate: false };
    const note = await http('alice', 'POST', n, 201, owner);
    const p = n + '/' + note.id;
    await send('bob', p, 403);
    await send('other', p, 404);
    assert.equal(uploads.length, 1);
    const doc = await send('alice', p, 201);
    const list = await http('alice', 'GET', n + '?ownerType=EMPLOYEE&ownerId=' + ids.A, 200);
    assert.ok(JSON.stringify(list).includes(doc.id));
    assert.ok(!JSON.stringify(list).includes('private.pdf'));
    const detach = n + '/attachments/' + doc.id;
    await http('bob', 'DELETE', detach, 403);
    await http('other', 'DELETE', detach, 404);
    await http('alice', 'DELETE', detach, 200);
    await http('alice', 'DELETE', p, 200);
    const secret = await http('alice', 'POST', n, 201, { ...owner, isPrivate: true });
    const originalDriver = storage.getDriver,
      read = storage.readStoredFile;
    try {
      const sp = n + '/' + secret.id;
      storage.getDriver = () => 'local';
      await send('alice', sp, 503);
      storage.getDriver = () => 'spaces';
      let data;
      storage.uploadFile = async (buffer, options) => {
        assert.equal(options.keyPrefix, 'private-notes/A');
        data = buffer;
        return { key: options.keyPrefix + '/12345678-9012-4234-9234-123456789012.pdf' };
      };
      storage.readStoredFile = async () => data;
      await send('bob', sp, 404);
      const hidden = await send('alice', sp, 201);
      const url = live.origin + '/api/v1' + n + '/attachments/' + hidden.id + '/file';
      const download = (who) => fetch(url, { headers: { Authorization: 'Bearer ' + tokens[who] } });
      assert.equal((await download('bob')).status, 404);
      assert.equal((await download('other')).status, 404);
      const ok = await download('alice');
      assert.equal(ok.status, 200);
      assert.deepEqual(Buffer.from(await ok.arrayBuffer()), data);
      data = Buffer.from('wrong');
      assert.equal((await download('alice')).status, 404);
      const unseen = await http('bob', 'GET', n + '?ownerType=EMPLOYEE&ownerId=' + ids.A, 200);
      assert.ok(!JSON.stringify(unseen).includes(hidden.id));
      await http('bob', 'DELETE', n + '/attachments/' + hidden.id, 404);
      await http('alice', 'DELETE', n + '/attachments/' + hidden.id, 200);
      assert.equal((await download('alice')).status, 404);
      await http('alice', 'DELETE', sp, 200);
    } finally {
      storage.getDriver = originalDriver;
      storage.readStoredFile = read;
    }
    return { historyAndNoteRoutes: 7 };
  } finally {
    storage.uploadFile = original;
  }
}
