import { Readable } from 'node:stream';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
export async function backupWrites(c, http, live, tokens) {
  const proto = require('../../dist/src/backup/backup.service').BackupService.prototype;
  const storage = live.app.get(require('../../dist/src/common/storage/storage.service').StorageService);
  const Service = require('../../dist/src/backup/backup.service').BackupService;
  const host = new Service(null, null);
  const captured = host.withCatalog({}, {});
  let stopped = false;
  captured.activity.directExports.add(() => {
    stopped = true;
  });
  await host.onModuleDestroy();
  assert.ok(stopped);
  const original = storage.deleteNow;
  const saved = new Map();
  const patch = (name, fn) => {
    saved.set(name, proto[name]);
    proto[name] = fn;
  };
  const call = (method, route, status, d = {}) => http('admin', method, '/backup' + route, status, d);
  await call('POST', '', 403);
  await c.query(`INSERT INTO platform_admins(id,"userId",level) VALUES ('backup-admin','admin','SUPER')`);
  let key;
  try {
    // Never invoke external storage, subprocesses, or the operator's database.
    patch('preflight', async () => ({ ok: true }));
    patch('acquireLock', async () => null);
    patch('releaseLock', async () => {});
    patch('engine', () => 'stream');
    let pending;
    patch('runBackupJob', async function () {
      pending = this.prisma.systemBackup;
    });
    patch('runScript', async (name, args) => {
      assert.ok(['verify', 'legacy-inventory', 'delete'].includes(args[0]));
      return { status: 0, stdout: '{}', stderr: '' };
    });
    patch('remoteSnapshots', async () => new Map());
    await call('POST', '/direct-download', 400, { kind: 'unsupported' });
    let delivery;
    patch('directZip', async (kind, actor) => {
      assert.equal(kind, 'FILES');
      assert.equal(actor, 'admin');
      return {
        fileName: 'test.zip',
        stream: Readable.from([Buffer.from('fixture')]),
        cancel: () => {},
        report: async (result) => {
          delivery = result;
        },
      };
    });
    const response = await fetch(live.origin + '/api/v1/backup/direct-download', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + tokens.admin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'FILES' }),
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /application\/zip/);
    assert.equal(await response.text(), 'fixture');
    assert.equal(delivery, 'STREAMED');
    await call('POST', '/legacy-inventory', 201);
    await call('POST', '', 400, { kind: 'other' });
    const r = await call('POST', '', 201, { kind: 'DATABASE' });
    key = r.id;
    assert.ok(key);
    await call('DELETE', '/' + key, 400);
    const prior = (await c.query(`SELECT "refreshToken" FROM users WHERE id='admin'`)).rows[0].refreshToken;
    await c.query(`UPDATE users SET "refreshToken"=NULL WHERE id='admin'`);
    try {
      const data = { status: 'COMPLETED', metadata: { engine: 'stream', package: 'lab' } };
      await assert.rejects(pending.update({ where: { id: 'not-this-job' }, data }));
      await pending.update({ where: { id: key }, data });
      await assert.rejects(pending.update({ where: { id: key }, data }));
      assert.equal(
        (await c.query(`SELECT id FROM audit_logs WHERE action='BACKUP_CREATED' AND "entityId"=$1`, [key]))
          .rowCount,
        1,
      );
    } finally {
      await c.query(`UPDATE users SET "refreshToken"=$1 WHERE id='admin'`, [prior]);
    }
    await call('POST', '/' + key + '/verify', 200);
    // A download is recorded by the writer before the file is served.
    const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tw-backup-')), 'lab.dump');
    fs.writeFileSync(file, 'backup-fixture');
    patch('isStream', () => false);
    patch('downloadPath', () => file);
    const downloads = async () =>
      (await c.query(`SELECT "userId" FROM audit_logs WHERE action='BACKUP_DOWNLOADED' AND "entityId"=$1`, [key])).rows;
    const got = await fetch(live.origin + '/api/v1/backup/' + key + '/download', {
      headers: { Authorization: 'Bearer ' + tokens.admin },
    });
    assert.equal(got.status, 200);
    assert.equal(await got.text(), 'backup-fixture');
    assert.deepEqual(await downloads(), [{ userId: 'admin' }], 'BACKUP_DOWNLOADED not recorded');
    // Without a current SUPER grant the record is refused, and so is the file.
    await c.query(`UPDATE platform_admins SET level='OPERATOR' WHERE id='backup-admin'`);
    try {
      const denied = await fetch(live.origin + '/api/v1/backup/' + key + '/download', {
        headers: { Authorization: 'Bearer ' + tokens.admin },
      });
      assert.notEqual(denied.status, 200);
      assert.equal((await downloads()).length, 1);
    } finally {
      await c.query(`UPDATE platform_admins SET level='SUPER' WHERE id='backup-admin'`);
    }
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
    for (const name of ['isStream', 'downloadPath']) {
      proto[name] = saved.get(name);
      saved.delete(name);
    }
    await call('POST', '/reconcile', 200);
    const check = (
      await c.query(`SELECT "createdById","verifyResult","fileMissing" FROM system_backups WHERE id=$1`, [
        key,
      ])
    ).rows[0];
    assert.deepEqual(check, { createdById: 'admin', verifyResult: 'VERIFIED', fileMissing: true });
    await call('POST', '/' + key + '/restore', 503);
    await call('DELETE', '/' + key, 200);
    await call('POST', '/storage-purge', 400, { graceHours: -1 });
    const deleted = [];
    storage.deleteNow = async (k) => deleted.push(k);
    await c.query(
      `INSERT INTO storage_purge_queue(id,"objectKey","originalRef",driver,"requestedAt") VALUES ('lab-purge','lab/item.bin','/uploads/lab/item.bin','local',now()-interval '120 years'),('lab-deny','../outside','../outside','local',now()-interval '120 years')`,
    );
    await call('POST', '/storage-purge', 200, { graceHours: 8760 });
    assert.deepEqual(deleted, ['/uploads/lab/item.bin']);
    await c.query(`INSERT INTO storage_purge_queue(id,"objectKey","originalRef",driver,"requestedAt") SELECT 'blocked-'||x,'../outside','../outside','local',now()-interval '150 years' FROM generate_series(1,20) x;
    INSERT INTO storage_purge_queue(id,"objectKey","originalRef",driver,"requestedAt") VALUES ('lab-later','lab/later.bin','/uploads/lab/later.bin','local',now()-interval '115 years')`);
    await call('POST', '/storage-purge', 200, { graceHours: 8760 });
    assert.equal(deleted.length, 1);
    await call('POST', '/storage-purge', 200, { graceHours: 8760 });
    assert.deepEqual(deleted, ['/uploads/lab/item.bin', '/uploads/lab/later.bin']);
    assert.equal((await c.query("SELECT id FROM storage_purge_queue WHERE id='lab-deny'")).rowCount, 1);
  } finally {
    for (const [name, fn] of saved) proto[name] = fn;
    storage.deleteNow = original;
    await c.query(
      `DELETE FROM platform_admins WHERE id='backup-admin';DELETE FROM storage_purge_queue WHERE id IN ('lab-purge','lab-deny','lab-later') OR id LIKE 'blocked-%'`,
    );
  }
  return { backupActions: 7 };
}
