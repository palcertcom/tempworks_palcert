import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

export async function inboxLocale(browser) {
  const ui = (
    await require('esbuild').build({
      stdin: {
        loader: 'tsx',
        resolveDir: new URL('../../../', import.meta.url).pathname,
        contents: `
      import {createRoot} from 'react-dom/client';
      import {MemoryRouter} from 'react-router';
      import {LanguageProvider} from './src/i18n/LanguageContext';
      import {SUPPORTED_LOCALES} from './src/i18n/config';
      import i18n from './src/i18n';
      import {NotificationCenter} from './src/app/pages/notifications/NotificationCenter';
      import {NotificationSettings} from './src/app/pages/notifications/NotificationSettings';
      import {NOTIF_EVENT_META} from './backend/src/notifications/notification-events';
      window.meta=NOTIF_EVENT_META;
      window.locales=SUPPORTED_LOCALES;
      window.choose=async l=>{await i18n.changeLanguage(l)};
      const root=createRoot(document.querySelector('main'));
      window.mount=settings=>root.render(<LanguageProvider><MemoryRouter>{settings?<NotificationSettings/>:<NotificationCenter/>}</MemoryRouter></LanguageProvider>);
    `,
      },
      define: {
        'import.meta.env': JSON.stringify({ VITE_API_URL: '/api/v1' }),
        'process.env.NODE_ENV': '"production"',
      },
      write: false,
      bundle: true,
      platform: 'browser',
      jsx: 'automatic',
      minify: true,
    })
  ).outputFiles[0].text;
  const page = await browser.newPage({ viewport: { width: 360, height: 812 }, serviceWorkers: 'block' });
  const errors = [],
    origin = 'http://127.0.0.1:5173';
  page.on('pageerror', (e) => errors.push(e.message.slice(0, 120)));
  page.setDefaultTimeout(5000);
  let meta = [];
  const key = 'APPOINTMENT_REMINDER_DUE';
  try {
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      switch (url.pathname) {
        case '/':
          return route.fulfill({ contentType: 'text/html', body: '<!doctype html><main></main>' });
        case '/api/v1/notifications':
          return route.fulfill({
            json: {
              data: [
                {
                  id: 'one',
                  type: 'INFO',
                  title: 'Sample',
                  message: 'Sample text',
                  eventType: key,
                  priority: 'HIGH',
                  channel: 'in_app',
                  createdAt: '2030-01-02T08:00:00Z',
                },
              ],
              total: 1,
            },
          });
        case '/api/v1/notifications/meta':
        case '/api/v1/notifications/preferences':
          return route.fulfill({ json: { meta } });
        case '/api/v1/notifications/unread-count':
          return route.fulfill({ json: { count: 1 } });
        case '/api/v1/company-tools/inbox':
          return route.fulfill({
            json: [{ id: 'alarm', kind: 'APPOINTMENT', due: true, due_at: '2030-01-02T08:00:00Z' }],
          });
        default:
          return route.abort();
      }
    });
    await page.goto(origin);
    await page.evaluate(() => {
      localStorage.setItem('current_user', JSON.stringify({ id: 'fixture', companyTools: 'AO1-S' }));
      localStorage.setItem(
        'access_token',
        'test.' + btoa(JSON.stringify({ sub: 'fixture', sid: 'test', tenantId: 'fixture' })) + '.fixture',
      );
    });
    await page.addScriptTag({ content: ui });
    meta = await page.evaluate(() => window.meta);
    const locales = await page.evaluate(() => window.locales);
    await page.evaluate(() => window.mount(false));
    await page.locator('[data-ao=inbox] > button').click();
    await page.locator('.aoTools nav button').click();
    await page.getByRole('button', { name: 'Filters', exact: true }).click();
    for (const settings of [false, true]) {
      if (settings) await page.evaluate(() => window.mount(true));
      for (const lang of [...locales, 'en']) {
        const inbox = require('../../../src/i18n/locales/' + lang + '/inbox.json');
        const tools = require('../../../src/i18n/locales/' + lang + '/tools.json');
        await page.evaluate((l) => window.choose(l), lang);
        await page.getByText(inbox.eventName[key], { exact: true }).first().waitFor();
        if (!settings) {
          await page.getByRole('button', { name: tools.upcoming, exact: true }).waitFor();
          await page.getByRole('button', { name: tools.done, exact: true }).waitFor();
          await page.getByRole('button', { name: tools.stop, exact: true }).waitFor();
          assert.equal(await page.locator('.aoTools').getAttribute('dir'), lang === 'ar' ? 'rtl' : 'ltr');
          assert.equal(await page.getByPlaceholder(inbox.searchPh).count(), 1);
          assert.ok((await page.locator('main').innerText()).includes(inbox.sortBy));
        } else {
          const content = await page.locator('main').textContent();
          for (const event of meta) {
            assert.ok(content.includes(inbox.eventName[event.key]), lang + event.key);
            assert.ok(content.includes(inbox.eventHelp[event.key]), lang + event.key);
          }
        }
        const visible = await page.locator('main').innerText();
        assert.doesNotMatch(visible, /\b(?:inbox:|notifications\.|tools:)/);
        if (lang !== 'ar') assert.doesNotMatch(visible, /\p{Script=Arabic}/u);
      }
    }
    assert.deepEqual(errors, []);
    return { locales, events: meta.length };
  } finally {
    await page.close();
  }
}
