import { randomBytes } from 'node:crypto';
import { screens, serveR2 } from './r2-browser.mjs';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const load = (name) => require('../../dist/src/' + name);
const { checkR2, compareDiagnostics } = load('ao/r2');
const { applicationClient } = load('ao/client');
const { AoAdmission } = load('ao/admission');
const { PrismaPg } = require('@prisma/adapter-pg');
const lock = require('../../prisma/release/ao/tier-s.lock.json');
export async function runR2(
  { c, client, url, revision, conf, tokens, ids, capture, writes, NativeClient, readerSpec },
  exercise,
) {
  const evidence = { diagnostics: await checkR2(c) };
  const bad = [...lock.final];
  bad[1] = bad[0];
  for (const changed of [bad, lock.final.slice(1), [...lock.final, 'unexpected']])
    assert.throws(() => compareDiagnostics(changed), /UNREVIEWED/);
  evidence.driftControls = 3;
  const { ReadClient: Client, models, info } = readerSpec;
  {
    const before = await capture();
    const lease = new AoAdmission(await client('tw:one:lease'), 'NEW', revision);
    const writer = applicationClient(NativeClient, url, 'one');
    // Legacy providers receive a separate read-only pool. The reviewed AO
    // controllers use their own fenced client under the epoch lease.
    const reader = new Client({
      adapter: new PrismaPg({
        connectionString: url,
        application_name: 'tw:one:pool',
        options: '-c default_transaction_read_only=on',
      }),
    });
    let app, clean;
    try {
      const rows = await reader.$queryRawUnsafe('SHOW transaction_read_only');
      assert.equal(rows[0].transaction_read_only, 'on');
      let reads = 0;
      for (const m of models) {
        const delegate = reader[m.name.charAt(0).toLowerCase() + m.name.slice(1)];
        reads += (await delegate.findMany()).length;
      }
      evidence.client = { ...info, reads };
      const { prepareR2 } = load('ao/r2-application');
      // As release.ts does: the legacy application reads through the AO field projection.
      const integrated = await prepareR2(c, lease, load('ao/legacy-fields').projectFields(reader), writer, conf);
      app = integrated.app;
      evidence.controllers = integrated.controllers;
      evidence.suspended = integrated.suspended;
      assert.deepEqual(integrated.diagnostics, evidence.diagnostics);
      if (!exercise && process.env.AO_BROWSER === '1') clean = serveR2(app);
      await app.listen(0, '127.0.0.1');
      assert.deepEqual(await capture(), before);
      evidence.startupPreserved = true;
      const origin = await app.getUrl(),
        calls = [];
      if (exercise) return await exercise({ app, origin });
      async function call(path, who = 'admin', expected = 200, body) {
        const res = await fetch(origin + '/api/v1' + path, {
          method: body ? 'POST' : 'GET',
          headers: {
            ...(who ? { Authorization: 'Bearer ' + tokens[who] } : {}),
            'Content-Type': 'application/json',
          },
          body: body && JSON.stringify(body),
        });
        const json = await res.json();
        assert.equal(
          res.status,
          expected,
          path.split('?')[0] + ' ' + res.status + ' ' + (json.code ?? json.error ?? ''),
        );
        calls.push([path.split('?')[0].replace(ids.A, ':id'), expected]);
        return json;
      }
      await call('/auth/me', null, 401);
      assert.equal((await call('/auth/me')).id, 'admin');
      await call('/employees');
      await call('/employees/' + ids.A);
      await call('/employees/' + ids.A + '/contracts');
      await call('/applicants');
      await call('/appointments/types');
      await call('/appointments');
      await call('/profile-notes?ownerType=EMPLOYEE&ownerId=' + ids.A);
      await call('/notifications');
      await call('/company-tools/catalog', 'admin', 200, { data: {} });
      const pref = { data: { kind: 'JOB', code: 'LAB', label: 'Lab test', active: true, revision: 0 } };
      await call('/company-tools/configure', 'admin', 503, pref);
      await call('/employees', 'admin', 400, {});
      await call('/employees', 'admin', 503, {
        firstName: 'No', lastName: 'Writes', email: 'closed@example.invalid', phone: '+12025550123',
        nationality: 'XX', dateOfBirth: '1991-01-01', addressLine1: 'Lab', city: 'Lab', country: 'XX', postalCode: '000',
      });
      assert.deepEqual(await capture(), before);
      await writes('one', true);
      await call('/company-tools/configure', 'reader', 403, pref);
      await call('/company-tools/configure', 'admin', 200, pref);
      assert.ok(
        (await call('/company-tools/catalog', 'admin', 200, { data: {} })).some((x) => x.code === 'LAB'),
      );
      assert.ok(
        !(await call('/company-tools/catalog', 'other', 200, { data: {} })).some((x) => x.code === 'LAB'),
      );
      {
        const note = await call('/profile-notes', 'admin', 201, {
          ownerId: ids.A,
          ownerType: 'EMPLOYEE',
          text: 'Lab reminder',
          isPrivate: true,
        });
        await c.query(
          `INSERT INTO profile_note_reminders
        (id,"tenantId","privateNoteId","createdById","assigneeId","remindAt","localDate","localTime","updatedAt")
        VALUES ('priv-alert','A',$1,'admin','admin','2029-02-20T11:30Z','2029-02-20','12:30',now())`,
          [note.id],
        );
        await c.query(`INSERT INTO profile_note_reminder_events (id,"reminderId",action,version)
          VALUES('priv-created','priv-alert','CREATED',1)`);
        const alerts = '/profile-notes/reminders?ownerType=EMPLOYEE&ownerId=' + ids.A;
        const history = '/profile-notes/reminders/priv-alert/history';
        const mine = await call(alerts);
        assert.equal(mine.length, 1);
        assert.equal(mine[0].noteId, note.id);
        assert.equal(mine[0].canManage, false);
        assert.equal((await call(history))[0].action, 'CREATED');
        assert.deepEqual(await call(alerts, 'bob'), []);
        await call(history, 'bob', 404);
        await call(alerts, 'other', 404);
        await call(history, 'other', 404);
        evidence.reminderNote = note.id;
      }
      if (clean) {
        const password = randomBytes(24).toString('hex');
        const hash = await require('bcryptjs').hash(password, 10);
        await c.query(`UPDATE users SET "passwordHash"=$1 WHERE id='admin'`, [hash]);
        evidence.screens = await screens(origin, password, tokens, ids);
        assert.equal((await call('/auth/me')).id, 'admin');
        assert.deepEqual(await call('/company-tools/inbox', 'admin', 200, { data: {} }), []);
      }
      const removed = await fetch(origin + '/api/v1/profile-notes/' + evidence.reminderNote, {
        method: 'DELETE',
        headers: { Authorization: 'Bearer ' + tokens.admin },
      });
      assert.equal(removed.status, 200);
      delete evidence.reminderNote;
      await call('/profile-notes/reminders/priv-alert/history', 'admin', 404);
      evidence.reminderPrivacy = true;
      await writes('one', false);
      evidence.http = calls;
      return evidence;
    } finally {
      clean?.();
      await app?.close();
      await reader.$disconnect();
      await writer.$disconnect();
      await lease.stop();
    }
  }
}
