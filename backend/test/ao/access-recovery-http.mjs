import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
const require = createRequire(import.meta.url);

// Staff access and recovery (handoff 2026-12-30). Synthetic accounts only:
// every address ends in example.invalid, every password and token is
// generated here, and the mail provider is a local fake at the transport
// boundary (no network). Each case is reported by name; any failure fails
// the run after all cases were tried.
export async function accessRecovery(c, http, live, tokens, mailbox, mail) {
  mail ??= live.app.get(require('../../dist/src/email/email.service').EmailService);
  const https = require('https');
  const saved = {
    request: https.request,
    apiKey: mail.apiKey,
    fetch: globalThis.fetch,
    logger: { log: mail.logger.log, warn: mail.logger.warn, error: mail.logger.error },
    console: { log: console.log, warn: console.warn, error: console.error },
  };
  const env = {
    RECAPTCHA_SECRET_KEY: 'test-only',
    FRONTEND_URL: 'https://careers.example.invalid',
    RESEND_API_KEY: 'synthetic-only',
  };
  const before = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  // Fake provider: records each accepted message, answers after `delay` ms
  // with `status`. The body of a refusal echoes the recipient, as a real
  // provider may, so a log of the body would leak it.
  const provider = { status: 200, delay: 0, sent: [] };
  const logs = [];
  const cases = [];
  const run = async (name, work) => {
    try {
      await work();
      cases.push({ name, ok: true });
    } catch (e) {
      cases.push({ name, ok: false, error: String(e?.message ?? e).split('\n')[0].slice(0, 300) });
    }
  };
  const password = () => 'Aa9@' + randomBytes(9).toString('hex');
  const users = {};
  async function account(id, { email, tenant, role, lang, expired, status = 'ACTIVE', memberships }) {
    const secret = password();
    await c.query(
      `INSERT INTO users(id,email,"passwordHash","firstName","lastName","roleId","agencyId",status,"preferredLanguage","passwordExpiresAt","updatedAt")
       VALUES($1,$2,$3,'Test','Staff',$4,$5,$6::"UserStatus",$7,$8,now())`,
      [
        id,
        email,
        await bcrypt.hash(secret, 10),
        role,
        'ag' + tenant,
        status,
        lang,
        expired ? new Date(Date.now() - 86_400_000) : new Date(Date.now() + 20 * 86_400_000),
      ],
    );
    for (const [t, s] of memberships)
      await c.query(
        `INSERT INTO tenant_memberships(id,"userId","tenantId",status) VALUES($1,$2,$3,$4::"MembershipStatus")`,
        ['m-' + id + '-' + t, id, t, s],
      );
    users[id] = { email, password: secret };
  }
  const expiry = async (id) =>
    (await c.query(`SELECT "passwordExpiresAt" AS e FROM users WHERE id=$1`, [id])).rows[0].e?.toISOString();
  const failures = async (id) =>
    (await c.query(`SELECT "failedLoginAttempts" AS n FROM users WHERE id=$1`, [id])).rows[0].n;
  const sentTo = (email) => provider.sent.filter((m) => m.to === email);
  const tokenOf = (m) => /token=([a-f0-9]{64})/.exec(m.html)?.[1];
  const forgot = (email, status = 200) =>
    http(null, 'POST', '/auth/forgot-password', status, { email, recaptchaToken: 'valid' });
  const settle = async (check, ms = 4000) => {
    const end = Date.now() + ms;
    for (;;) {
      try {
        return await check();
      } catch (e) {
        if (Date.now() > end) throw e;
        await new Promise((r) => setTimeout(r, 50));
      }
    }
  };
  const events = async (subject) =>
    (
      await c.query(`SELECT operation,tenant FROM ao_events WHERE subject=$1 ORDER BY recorded,id`, [subject])
    ).rows;
  try {
    Object.assign(process.env, env);
    mail.apiKey = env.RESEND_API_KEY;
    for (const level of ['log', 'warn', 'error'])
      mail.logger[level] = console[level] = (...args) => logs.push(args.map(String).join(' '));
    https.request = (opts, callback) => {
      assert.equal(opts.hostname, 'api.resend.com');
      const req = new EventEmitter();
      let body = '';
      req.write = (chunk) => (body += chunk);
      req.setTimeout = () => req;
      req.destroy = (err) => req.emit('error', err);
      req.end = (chunk) => {
        if (chunk) body += chunk;
        const msg = JSON.parse(body);
        const { status, delay } = provider;
        setTimeout(() => {
          if (status < 300) provider.sent.push({ to: msg.to, subject: msg.subject, html: msg.html });
          const res = new EventEmitter();
          res.statusCode = status;
          res.resume = () => res;
          callback(res);
          res.emit('data', JSON.stringify(status < 300 ? { id: 'synthetic' } : { message: 'refused ' + msg.to }));
          res.emit('end');
        }, delay);
      };
      return req;
    };
    globalThis.fetch = async (url, opts) => {
      if (url === 'https://www.google.com/recaptcha/api/siteverify')
        return Response.json({ hostname: 'careers.example.invalid', success: true });
      assert.equal(new URL(url).origin, live.origin);
      return saved.fetch(url, opts);
    };

    // Two tenants, different role, language, membership state and expiry.
    await account('hx-expired', {
      email: 'hx-expired@example.invalid', tenant: 'A', role: 'HR Manager', lang: 'ar', expired: true,
      memberships: [['A', 'ACTIVE']],
    });
    await account('hx-expired-2fa', {
      email: 'hx-expired-2fa@example.invalid', tenant: 'B', role: 'Read Only', lang: 'de', expired: true,
      memberships: [['B', 'ACTIVE']],
    });
    await c.query(`UPDATE users SET "twoFactorEnabled"=true WHERE id='hx-expired-2fa'`);
    await account('hx-secondary', {
      email: 'hx-secondary@example.invalid', tenant: 'B', role: 'Read Only', lang: 'de', expired: false,
      memberships: [['B', 'SUSPENDED'], ['A', 'ACTIVE']],
    });
    await account('hx-suspended', {
      email: 'hx-suspended@example.invalid', tenant: 'A', role: 'HR Manager', lang: 'en', expired: true,
      memberships: [['A', 'SUSPENDED']],
    });
    await account('hx-inactive', {
      email: 'hx-inactive@example.invalid', tenant: 'A', role: 'HR Manager', lang: 'en', expired: false,
      status: 'INACTIVE', memberships: [['A', 'ACTIVE']],
    });
    await account('hx-plus', {
      email: 'hx-plus+99@example.invalid', tenant: 'A', role: 'HR Manager', lang: 'en', expired: false,
      memberships: [['A', 'ACTIVE']],
    });

    // L1: an expired password with the right password opens a restricted
    // session that can only change the password; expiry is not moved.
    await run('L1 expired password: wrong password counts as a failure', async () => {
      const u = users['hx-expired'];
      await http(null, 'POST', '/auth/login', 401, { email: u.email, password: 'Wrong@9password' });
      assert.equal(await failures('hx-expired'), 1);
    });
    await run('L1 expired password: correct password opens a restricted session', async () => {
      const u = users['hx-expired'];
      const stamp = await expiry('hx-expired');
      const session = await http(null, 'POST', '/auth/login', 200, { email: u.email, password: u.password });
      assert.equal(session.passwordExpired, true);
      assert.ok(session.accessToken && session.refreshToken);
      assert.equal(await expiry('hx-expired'), stamp, 'login must not move the expiry');
      assert.equal(await failures('hx-expired'), 0);
      tokens.hxExpired = session.accessToken;
      u.refresh = session.refreshToken;
    });
    await run('L2 restricted session: only me, change-password and logout', async () => {
      assert.equal((await http('hxExpired', 'GET', '/auth/me', 200)).id, 'hx-expired');
      for (const [method, route, body] of [
        ['GET', '/employees'],
        ['GET', '/logs?tenantId=A'],
        ['GET', '/users'],
        ['POST', '/auth/switch-tenant', { tenantId: 'A' }],
        ['POST', '/auth/2fa/enable', {}],
      ]) {
        const denied = await http('hxExpired', method, route, 403, body);
        assert.equal(denied.code, 'AUTH.PASSWORD_EXPIRED', route);
      }
    });
    await run('L2 restricted session survives refresh as restricted', async () => {
      const u = users['hx-expired'];
      const next = await http(null, 'POST', '/auth/refresh', 200, { refreshToken: u.refresh });
      tokens.hxExpired = next.accessToken;
      await http('hxExpired', 'GET', '/employees', 403);
    });
    await run('L3 company login with expired password is restricted too', async () => {
      const u = users['hx-expired'];
      const session = await http(null, 'POST', '/auth/login-v2', 200, {
        company: 'test-a', email: u.email, password: u.password,
      });
      assert.equal(session.passwordExpired, true);
      tokens.hxExpired = session.accessToken;
      await http('hxExpired', 'GET', '/employees', 403);
      await http(null, 'POST', '/auth/login-v2', 401, { company: 'test-b', email: u.email, password: u.password });
    });
    await run('L4 change password ends the restriction, old session ends', async () => {
      const u = users['hx-expired'];
      const restricted = tokens.hxExpired;
      const fresh = password();
      const changed = await http('hxExpired', 'POST', '/auth/change-password', 200, {
        currentPassword: u.password, newPassword: fresh,
      });
      assert.ok(changed.accessToken);
      assert.ok(new Date(await expiry('hx-expired')) > new Date());
      tokens.hxExpired = changed.accessToken;
      await http('hxExpired', 'GET', '/employees', 200);
      tokens.hxExpired = restricted;
      await http('hxExpired', 'GET', '/auth/me', 401);
      const again = await http(null, 'POST', '/auth/login', 200, { email: u.email, password: fresh });
      assert.ok(!again.passwordExpired);
      tokens.hxExpired = again.accessToken;
      await http('hxExpired', 'POST', '/auth/logout', 200, {});
    });
    await run('L5 expired password with second factor: restricted after the code', async () => {
      const u = users['hx-expired-2fa'];
      const first = await http(null, 'POST', '/auth/login-v2', 200, {
        company: 'test-b', email: u.email, password: u.password,
      });
      assert.equal(first.twoFactorRequired, true);
      assert.equal(first.accessToken, undefined);
      const code = mailbox.at(-1);
      assert.equal(code.to, u.email);
      const session = await http(null, 'POST', '/auth/2fa/verify', 200, {
        challengeId: first.challengeId, code: code.code,
      });
      assert.equal(session.passwordExpired, true);
      tokens.hxExpired2 = session.accessToken;
      assert.equal((await http('hxExpired2', 'GET', '/auth/me', 200)).activeTenantId, 'B');
      await http('hxExpired2', 'GET', '/logs?tenantId=B', 403);
      await http('hxExpired2', 'POST', '/auth/logout', 200, {});
    });
    await run('L6 suspended membership with expired password stays refused', async () => {
      const u = users['hx-suspended'];
      await http(null, 'POST', '/auth/login', 401, { email: u.email, password: u.password });
      const row = (await c.query(`SELECT u.status::text s, m.status::text ms FROM users u JOIN tenant_memberships m ON m."userId"=u.id WHERE u.id='hx-suspended'`)).rows[0];
      assert.deepEqual(row, { s: 'ACTIVE', ms: 'SUSPENDED' });
    });

    // R: self-service recovery with any active membership. Per-tenant login
    // is unchanged and nothing is re-activated.
    const neutral = await forgot('hx-nobody@example.invalid');
    await run('R1 secondary-only active member receives the reset mail', async () => {
      const u = users['hx-secondary'];
      assert.deepEqual(await forgot(u.email), neutral);
      const m = await settle(async () => {
        const got = sentTo(u.email);
        assert.equal(got.length, 1, 'mail to the secondary-only member');
        return got[0];
      });
      u.token = tokenOf(m);
      assert.ok(u.token);
    });
    await run('R2 reset changes only the password; login stays per tenant', async () => {
      const u = users['hx-secondary'];
      const fresh = password();
      await http(null, 'POST', '/auth/reset-password', 200, { token: u.token, newPassword: fresh });
      const rows = (await c.query(`SELECT u.status::text s, m."tenantId" t, m.status::text ms FROM users u JOIN tenant_memberships m ON m."userId"=u.id WHERE u.id='hx-secondary' ORDER BY m."tenantId"`)).rows;
      assert.deepEqual(rows, [
        { s: 'ACTIVE', t: 'A', ms: 'ACTIVE' },
        { s: 'ACTIVE', t: 'B', ms: 'SUSPENDED' },
      ]);
      await http(null, 'POST', '/auth/login-v2', 401, { company: 'test-b', email: u.email, password: fresh });
      const session = await http(null, 'POST', '/auth/login-v2', 200, { company: 'test-a', email: u.email, password: fresh });
      tokens.hxSecondary = session.accessToken;
      assert.equal((await http('hxSecondary', 'GET', '/auth/me', 200)).activeTenantId, 'A');
      await http('hxSecondary', 'GET', '/employees', 403);
      await http('hxSecondary', 'POST', '/auth/logout', 200, {});
    });
    await run('R3 no active membership or inactive account: neutral, no mail', async () => {
      for (const id of ['hx-suspended', 'hx-inactive']) {
        assert.deepEqual(await forgot(users[id].email), neutral);
      }
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(sentTo(users['hx-suspended'].email).length, 0);
      assert.equal(sentTo(users['hx-inactive'].email).length, 0);
      const status = (await c.query(`SELECT status::text s FROM users WHERE id='hx-inactive'`)).rows[0].s;
      assert.equal(status, 'INACTIVE');
    });
    await run('R5 reset mail uses the account language', async () => {
      const m = sentTo(users['hx-secondary'].email)[0];
      assert.equal(m?.subject, 'Setzen Sie Ihr TempWorks-Passwort zurück');
    });
    await run('R4 +99 address is its own account: no folding', async () => {
      assert.deepEqual(await forgot('hx-plus@example.invalid'), neutral);
      assert.deepEqual(await forgot('hx-plus+99@example.invalid'), neutral);
      await settle(async () => assert.equal(sentTo('hx-plus+99@example.invalid').length, 1));
      assert.equal(sentTo('hx-plus@example.invalid').length, 0);
    });

    // D: the provider result is checked and recorded without addresses.
    await run('D1 provider refusal: neutral answer, internal record', async () => {
      provider.status = 500;
      const u = users['hx-plus'];
      assert.deepEqual(await forgot(u.email), neutral);
      await settle(async () =>
        assert.ok(
          (await events('hx-plus')).some((e) => e.operation === 'PASSWORD_RESET_EMAIL_NOT_ACCEPTED' && e.tenant === 'A'),
          'delivery failure recorded',
        ),
      );
    });
    await run('D2 admin reset with provider refusal answers 503', async () => {
      provider.status = 500;
      await http('admin', 'POST', '/auth/admin/reset-password/hx-plus', 503, {});
      provider.status = 200;
      await http('admin', 'POST', '/auth/admin/reset-password/hx-plus', 200, {});
      await http('reader', 'POST', '/auth/admin/reset-password/hx-plus', 403, {});
      await http('other', 'POST', '/auth/admin/reset-password/hx-plus', 404, {});
      assert.ok(
        (await events('hx-plus')).some((e) => e.operation === 'PASSWORD_RESET_EMAIL_ACCEPTED'),
        'acceptance recorded',
      );
    });
    await run('D3 logs carry no address, token or provider body', async () => {
      assert.ok(logs.length > 0, 'delivery logged');
      const all = logs.join('\n');
      for (const u of Object.values(users)) assert.ok(!all.includes(u.email), 'address in log');
      assert.ok(!/example\.invalid/.test(all), 'address in log');
      assert.ok(!/[a-f0-9]{64}/.test(all), 'token in log');
    });

    // T: the answer does not wait for the provider (account existence by timing).
    await run('T1 recovery answer does not wait for the provider', async () => {
      provider.status = 200;
      provider.delay = 1500;
      const u = users['hx-plus'];
      const sent = sentTo(u.email).length;
      const started = Date.now();
      assert.deepEqual(await forgot(u.email), neutral);
      const elapsed = Date.now() - started;
      assert.ok(elapsed < 1000, 'answered after ' + elapsed + ' ms');
      await settle(async () => assert.equal(sentTo(u.email).length, sent + 1));
    });

    // U: the shipped screens, in Arabic: an expired password leads to the
    // change page, other pages send back to it, and the change ends it.
    if (process.env.AO_BROWSER === '1')
      await run('U1 browser: expired password, change page, then full access', async () => {
        await account('hx-ui', {
          email: 'hx-ui@example.invalid', tenant: 'B', role: 'HR Manager', lang: 'ar', expired: true,
          memberships: [['B', 'ACTIVE']],
        });
        const u = users['hx-ui'];
        // The shipped build on its own loopback server; /api goes to the app.
        const web = require('express')();
        const api = new URL(live.origin);
        web.use('/api', (req, res) => {
          const up = require('http').request(
            { host: api.hostname, port: api.port, method: req.method, path: req.originalUrl, headers: req.headers },
            (r) => {
              res.writeHead(r.statusCode, r.headers);
              r.pipe(res);
            },
          );
          up.on('error', () => res.destroy());
          req.pipe(up);
        });
        const clean = (await import('./r2-browser.mjs')).serveR2(web);
        const server = await new Promise((ok) => {
          const srv = web.listen(0, '127.0.0.1', () => ok(srv));
        });
        const origin = 'http://127.0.0.1:' + server.address().port;
        const browser = await require('playwright').chromium.launch({ headless: true });
        try {
          const ctx = await browser.newContext({ serviceWorkers: 'block' });
          await ctx.route('**/*', (r) => (new URL(r.request().url()).origin === origin ? r.continue() : r.abort()));
          await ctx.addInitScript(() => localStorage.setItem('tempworks.lang', 'ar'));
          const page = await ctx.newPage();
          page.setDefaultTimeout(10000);
          const crashes = [];
          page.on('pageerror', (e) => crashes.push(e.name));
          await page.goto(origin + '/login', { waitUntil: 'domcontentloaded' });
          await page.locator('#company').fill('test-b');
          await page.locator('#email').fill(u.email);
          await page.locator('#password').fill(u.password);
          await page.locator('form button[type=submit]').click();
          await page.waitForURL(/\/dashboard\/change-password$/);
          await page.goto(origin + '/dashboard/employees', { waitUntil: 'domcontentloaded' });
          await page.waitForURL(/\/dashboard\/change-password$/);
          const fresh = password();
          await page.locator('#current-password').fill(u.password);
          await page.locator('#new-password').fill(fresh);
          await page.locator('#confirm-password').fill(fresh);
          const [changed] = await Promise.all([
            page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/auth/change-password'),
            page.locator('form button[type=submit]').click(),
          ]);
          assert.equal(changed.status(), 200);
          const [list] = await Promise.all([
            page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/employees'),
            page.goto(origin + '/dashboard/employees', { waitUntil: 'domcontentloaded' }),
          ]);
          assert.equal(list.status(), 200);
          assert.ok(page.url().endsWith('/dashboard/employees'), page.url());
          assert.ok(new Date(await expiry('hx-ui')) > new Date());
          assert.deepEqual(crashes, []);
        } finally {
          await browser.close();
          await new Promise((ok) => server.close(ok));
          clean();
        }
      });
  } finally {
    provider.delay = 0;
    https.request = saved.request;
    mail.apiKey = saved.apiKey;
    globalThis.fetch = saved.fetch;
    Object.assign(mail.logger, saved.logger);
    Object.assign(console, saved.console);
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    for (const k of ['hxExpired', 'hxExpired2', 'hxSecondary']) delete tokens[k];
  }
  console.log('ACCESS-RECOVERY ' + JSON.stringify(cases));
  const failed = cases.filter((x) => !x.ok);
  assert.equal(failed.length, 0, failed.map((x) => x.name + ': ' + x.error).join(' | '));
  return { accessRecoveryCases: cases.length };
}
