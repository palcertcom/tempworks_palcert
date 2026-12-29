import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);
export function serveR2(app) {
  const root = resolve('..'),
    out = mkdtempSync(join(process.cwd(), '.ao-app-'));
  const clean = () => rmSync(out, { recursive: true, force: true });
  try {
    execFileSync(join(root, 'node_modules/.bin/vite'), ['build', '--outDir', out, '--emptyOutDir'], {
      cwd: root,
      timeout: 240000,
      stdio: 'pipe',
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        VITE_API_URL: '/api/v1',
        VITE_RECAPTCHA_SITE_KEY: '',
      },
    });
    app.use(require('express').static(out));
    const shell = readFileSync(join(out, 'index.html'), 'utf8');
    app.use(['/dashboard', '/login'], (_req, res) => res.type('html').send(shell));
    return clean;
  } catch (e) {
    clean();
    throw e;
  }
}
export async function screens(origin, password, tokens, ids) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  const browser = await require('playwright').chromium.launch({ headless: true });
  const checks = [],
    errors = new Set(),
    pages = [],
    rejected = new Set();
  try {
    const ctx = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1280, height: 800 } });
    await ctx.route('**/*', (r) => (new URL(r.request().url()).origin === origin ? r.continue() : r.abort()));
    await ctx.addInitScript(() => localStorage.setItem('tempworks.lang', 'ar'));
    const page = await ctx.newPage();
    page.setDefaultTimeout(8000);
    // Drive the shipped company sign-in form, with no stored session.
    await page.goto(origin + '/login', { waitUntil: 'domcontentloaded' });
    await page.locator('#company').fill('test-a');
    await page.locator('#email').fill('admin@example.invalid');
    await page.locator('#password').fill(password);
    const [response, me] = await Promise.all([
      page.waitForResponse((r) => r.url() === origin + '/api/v1/auth/login-v2'),
      page.waitForResponse((r) => r.url() === origin + '/api/v1/auth/me'),
      page.locator('form button[type=submit]').click(),
    ]);
    assert.equal(response.status(), 200);
    assert.equal(me.status(), 200);
    const identity = await me.json();
    assert.equal(identity.id, 'admin');
    assert.equal(identity.companyTools, 'AO1-S');
    await page.waitForURL(/\/dashboard(?:\/|$)/);
    tokens.admin = (await response.json()).accessToken;
    assert.ok(tokens.admin);
    page.on('response', (r) => {
      if (r.status() === 403) rejected.add(new URL(r.url()).pathname.replace(ids.A, ':employee'));
      if (r.status() >= 500)
        errors.add(r.status() + ' ' + new URL(r.url()).pathname.replace(ids.A, ':employee'));
    });
    page.on('pageerror', () => errors.add('page error'));
    for (const [scope, path] of Object.entries({
      settings: 'settings',
      employee: 'employees/' + ids.A,
      note: 'employees/' + ids.A + '?tab=notes',
      finance: 'finance',
      inbox: 'notifications',
      appointments: 'appointments',
      agency: 'agencies/agA',
      document: 'documents/doc',
      type: 'settings/document-types/term/edit',
      applicant: 'applicants/sample',
    })) {
      await page.goto(origin + '/dashboard/' + path, { waitUntil: 'domcontentloaded' });
      const panel = page.locator('[data-ao="' + scope + '"]').first();
      try {
        await panel.locator(':scope > button').first().click({ timeout: 6500 });
        await panel.locator('fieldset').first().waitFor({ state: 'visible', timeout: 4500 });
        pages.push(scope);
        if (scope === 'settings') {
          await panel.getByText('الفئات الوظيفية', { exact: true }).click();
          await panel
            .getByText(/Lab test/)
            .first()
            .waitFor();
          checks.push('live catalog');
          await panel.getByText('مراجعة ملكية السجلات', { exact: true }).click();
          await panel.getByText(/سجلات تحتاج إلى مراجعة/).waitFor();
          checks.push('scoped review');
        }
        if (scope === 'employee') {
          await panel.locator('select[name=job]').selectOption('LAB');
          await panel.getByText('إسناد الفئة', { exact: true }).click();
          await panel.getByText('تم الحفظ.', { exact: true }).first().waitFor();
          checks.push('employee job assigned');
        }
        if (scope === 'note') {
          await page
            .getByTestId('note-reminder-row')
            .getByText(/2029-02-20/)
            .waitFor();
          assert.equal(await page.getByTestId('note-reminder-add').count(), 0);
          checks.push('private one-off reminder visible');
          await panel.locator('input[name=due]').fill('2029-02-20T12:30');
          await panel.locator('select[name=repeat]').selectOption('WEEKLY');
          await panel.getByText('حفظ التذكير', { exact: true }).click();
          await panel.getByText(/التذكير الحالي/).waitFor();
          checks.push('weekly reminder saved');
          await panel.getByText('إيقاف التكرار', { exact: true }).click();
          await panel.getByText('حفظ التذكير', { exact: true }).waitFor();
          checks.push('recurrence stopped');
        }
        if (scope === 'finance') {
          await panel.getByText('استيراد مالي', { exact: true }).click();
          await panel.getByLabel('ملف الدفعة').waitFor();
          checks.push('batch picker');
        }
      } catch (e) {
        errors.add(scope + ': ' + e.name);
      }
    }
    const result = {
      pages,
      checks,
      errors: [...errors],
      rejected: [...rejected],
      version: browser.version(),
      loginForm: true,
    };
    assert.equal(pages.length, 10, JSON.stringify(result));
    assert.equal(checks.length, 7, JSON.stringify(result));
    assert.deepEqual(result.errors, []);
    return result;
  } finally {
    await browser.close();
  }
}
