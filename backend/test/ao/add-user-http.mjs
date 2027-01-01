// Add User in the AO-1 application (UI finding F-2): the body the screen
// builds (src/app/pages/users/create-user-payload.ts, transpiled here, not
// copied) is accepted by the real server, in both of the screen's modes.
// The server validation stays strict (forbidNonWhitelisted): the former body
// with `sendActivationEmail` is still a 400. No e-mail leaves the process:
// the activation sender is replaced for the duration of the test.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);

async function screenPayload() {
  const ts = require('typescript');
  const file = fileURLToPath(new URL('../../../src/app/pages/users/create-user-payload.ts', import.meta.url));
  const js = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return (await import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'))).createUserPayload;
}

export async function addUser(c, http, live) {
  const createUserPayload = await screenPayload();
  const mail = live.app.get(require('../../dist/src/email/email.service').EmailService);
  const send = mail.sendActivationEmail;
  const sent = [];
  mail.sendActivationEmail = async (to) => {
    sent.push(to);
  };
  const cases = [];
  const run = async (name, work) => {
    try {
      await work();
      cases.push({ name, ok: true });
    } catch (e) {
      cases.push({ name, ok: false, error: String(e?.message ?? e).split('\n')[0].slice(0, 300) });
    }
  };
  // Every field of the screen filled in.
  const form = (key) => ({
    firstName: 'Add',
    middleName: 'Screen',
    lastName: 'User',
    email: `add-user-${key}@example.invalid`,
    roleId: 'Read Only',
    agencyId: 'agA',
    jobTitle: 'Clerk',
    department: 'Office',
    startDate: '2027-01-04',
    status: 'PENDING',
    dateOfBirth: '1990-05-06',
    gender: 'OTHER',
    citizenship: 'XX',
    phone: '+10000000000',
    addressLine1: 'Line 1',
    addressLine2: 'Line 2',
    city: 'Town',
    country: 'XX',
    postalCode: '000',
    preferredLanguage: 'English',
    timeZone: 'Europe/London',
    password: 'Lab-Pass-2027!',
  });
  const stored = async (email) =>
    (await c.query(`SELECT status, "passwordHash" <> '' AS "hasPassword" FROM users WHERE lower(email)=$1`, [email])).rows;
  // The fixture agency is near its user limit (10) by now; raise it for this
  // test only and restore it afterwards.
  const [{ maximum }] = (await c.query(`SELECT "maxUsersPerAgency" AS maximum FROM agencies WHERE id='agA'`)).rows;
  await c.query(`UPDATE agencies SET "maxUsersPerAgency"=1000 WHERE id='agA'`);
  try {
    await run('U1 activation e-mail mode creates a pending account and one activation mail', async () => {
      const f = form('mail');
      const body = createUserPayload(f, { sendActivationEmail: true });
      assert.ok(!('password' in body) && !('sendActivationEmail' in body), 'unexpected keys in the body');
      const u = await http('admin', 'POST', '/users', 201, body);
      assert.equal(u.status, 'PENDING');
      assert.deepEqual(await stored(f.email), [{ status: 'PENDING', hasPassword: false }]);
      assert.deepEqual(sent, [f.email]);
    });
    await run('U2 password mode creates the account with that password and sends nothing', async () => {
      sent.length = 0;
      const f = { ...form('password'), status: 'ACTIVE' };
      const u = await http('admin', 'POST', '/users', 201, createUserPayload(f, { sendActivationEmail: false }));
      assert.equal(u.status, 'ACTIVE');
      assert.deepEqual(await stored(f.email), [{ status: 'ACTIVE', hasPassword: true }]);
      assert.deepEqual(sent, []);
    });
    await run('U3 the server still refuses a key outside the DTO (the former body)', async () => {
      const f = form('former');
      await http('admin', 'POST', '/users', 400, { ...createUserPayload(f, { sendActivationEmail: true }), sendActivationEmail: true });
      assert.deepEqual(await stored(f.email), []);
    });
    await run('U4 a SUPER user creating in the session tenant sends no tenant', async () => {
      const body = createUserPayload(form('same'), { sendActivationEmail: true, superUser: true, tenantId: 'A', activeTenantId: 'A' });
      assert.ok(!('tenantId' in body));
    });
    await run('U5 another tenant picked on the screen is refused, never created in the session tenant', async () => {
      const f = form('other-tenant');
      const body = createUserPayload(f, { sendActivationEmail: true, superUser: true, tenantId: 'B', activeTenantId: 'A' });
      assert.equal(body.tenantId, 'B');
      await http('admin', 'POST', '/users', 400, body);
      assert.deepEqual(await stored(f.email), []);
    });
  } finally {
    mail.sendActivationEmail = send;
    await c.query(`UPDATE agencies SET "maxUsersPerAgency"=$1 WHERE id='agA'`, [maximum]);
  }
  console.log('ADD-USER ' + JSON.stringify(cases));
  const failed = cases.filter((x) => !x.ok);
  if (failed.length) throw new Error('ADD-USER-FAILED ' + failed.map((f) => f.name + ': ' + f.error).join(' | '));
  return { addUser: cases.length };
}
