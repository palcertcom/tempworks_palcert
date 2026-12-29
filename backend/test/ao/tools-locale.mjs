import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);

// Use the app's real language selector state. All network requests are intercepted.
export async function toolsLocale(browser) {
  const ui = (
    await require('esbuild').build({
      stdin: {
        resolveDir: new URL('../../../', import.meta.url).pathname,
        loader: 'tsx',
        contents: `
        import {createRoot} from 'react-dom/client';
        import i18n from './src/i18n';
        import {SUPPORTED_LOCALES} from './src/i18n/config';
        import {LanguageProvider} from './src/i18n/LanguageContext';
        import {AppointmentFormDialog} from './src/app/components/appointments/AppointmentDialogs';
        import Panel from './src/app/components/ao/ActionPanel';
        window.locales = SUPPORTED_LOCALES;
        window.choose = async lang => { await i18n.changeLanguage(lang); };
        const root=createRoot(document.querySelector('main'));
        window.mount=scope => root.render(<LanguageProvider>
          {scope === 'form' ? <AppointmentFormDialog open ownerType="EMPLOYEE" ownerId="mock" onClose={()=>{}} onSaved={()=>{}}/>
            : <Panel key={scope} scope={scope} id="mock" admin agency={false}/>}
        </LanguageProvider>);
        window.mount('appointments');
      `,
      },
      define: {
        'import.meta.env': JSON.stringify({ VITE_API_URL: '/api/v1' }),
        'process.env.NODE_ENV': '"production"',
      },
      bundle: true,
      write: false,
      platform: 'browser',
      jsx: 'automatic',
      minify: true,
    })
  ).outputFiles[0].text;
  const page = await browser.newPage({ viewport: { width: 360, height: 820 }, serviceWorkers: 'block' });
  const errors = [],
    calls = [];
  page.on('pageerror', (e) => errors.push(e.message.slice(0, 100)));
  page.setDefaultTimeout(5000);
  const origin = 'http://127.0.0.1:5173';
  const codes = Object.keys(require('../../../src/i18n/locales/en/pages.json').appointments.types);
  const catalog = [
    ...codes.map((code) => ({ code, label: code })),
    { code: 'CUSTOM', label: 'My custom label' },
  ].map((entry) => ({ ...entry, kind: 'APPOINTMENT', revision: 1, active: true }));
  try {
    await page.route('**/*', (route) => {
      const url = route.request().url();
      if (url === origin + '/')
        return route.fulfill({ contentType: 'text/html', body: '<!doctype html><main></main>' });
      calls.push(url);
      if (url === origin + '/api/v1/company-tools/catalog') return route.fulfill({ json: catalog });
      const path = url.slice((origin + '/api/v1/').length);
      if (path === 'company-tools/types') return route.fulfill({ json: catalog });
      if (path === 'company-tools/visits')
        return route.fulfill({
          json: [{ id: 'mock', type: 'INTERVIEW', status: 'SCHEDULED', startsAt: '2030-03-31T09:00:00Z' }],
        });
      if (path === 'company-tools/files')
        return route.fulfill({ status: 403, json: { code: 'GENERIC.FORBIDDEN' } });
      if (path === 'company-tools/category') return route.fulfill({ json: { value: null, revision: 0 } });
      if (
        ['company-tools/requests', 'company-tools/cycles', 'company-tools/contracts'].includes(path) ||
        path.startsWith('appointments/responsible-options?')
      )
        return route.fulfill({ json: [] });
      return route.abort();
    });
    await page.goto(origin);
    await page.addScriptTag({ content: ui });
    await page.locator('.twAdd > button').click();
    await page.locator('.aoTools nav button').click();
    await page.locator('.aoTools article').first().waitFor();
    const name = page.locator('.aoTools form input').last();
    await name.fill('Unsaved');
    const locales = await page.evaluate(() => window.locales);
    for (const lang of [...locales, 'en']) {
      const tools = require('../../../src/i18n/locales/' + lang + '/tools.json');
      const types = require('../../../src/i18n/locales/' + lang + '/pages.json').appointments.types;
      await page.evaluate((l) => window.choose(l), lang);
      await page.locator('.aoTools[lang="' + lang + '"]').waitFor();
      for (const sel of ['.twAdd', '.aoTools']) {
        assert.equal(await page.locator(sel).getAttribute('dir'), lang === 'ar' ? 'rtl' : 'ltr');
      }
      assert.equal(await page.locator('.twAdd > button').innerText(), tools.customizeAppointments);
      assert.equal(await page.locator('.aoTools h2').innerText(), tools.companyTools);
      assert.equal(await page.locator('.aoTools nav').getAttribute('aria-label'), tools.companyTools);
      assert.equal(await page.locator('.aoTools nav button').innerText(), tools.appointmentTypes);
      assert.deepEqual(await page.locator('.aoTools form button').allInnerTexts(), [
        tools.save,
        tools.clearFields,
      ]);
      assert.deepEqual(await page.locator('article').first().locator('button').allInnerTexts(), [
        tools.edit,
        tools.disable,
      ]);
      assert.deepEqual(await page.locator('article span bdi:first-child').allInnerTexts(), [
        ...codes.map((c) => types[c]),
        'My custom label',
      ]);
      if (lang !== 'ar') assert.doesNotMatch(await page.locator('main').innerText(), /\p{Script=Arabic}/u);
      assert.equal(await name.inputValue(), 'Unsaved');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), lang);
    }
    assert.deepEqual(calls, [origin + '/api/v1/company-tools/catalog']);
    for (const scope of ['applicant', 'employee', 'form']) {
      await page.evaluate((k) => window.mount(k), scope);
      if (scope === 'form') {
        await page.getByTestId('appointment-location').fill('Office 7');
      } else {
        await page.locator('[data-ao="' + scope + '"] > button').click();
        await page
          .locator('[data-ao="' + scope + '"] select')
          .first()
          .waitFor();
      }
      for (const lang of [...locales, 'en']) {
        const tools = require('../../../src/i18n/locales/' + lang + '/tools.json');
        const appt = require('../../../src/i18n/locales/' + lang + '/pages.json').appointments;
        await page.evaluate((l) => window.choose(l), lang);
        if (scope === 'form') {
          await page.getByRole('heading', { name: appt.addTitle, exact: true }).waitFor();
          assert.equal(await page.getByTestId('appointment-location').inputValue(), 'Office 7');
          assert.equal(await page.locator('#appointment-date').getAttribute('placeholder'), tools.dateFormat);
          await page.getByRole('button', { name: tools.openCalendar, exact: true }).first().waitFor();
        } else {
          await page.locator('.twAdd[lang="' + lang + '"]').waitFor();
          const content = await page.locator('main').innerText();
          if (lang !== 'ar') assert.doesNotMatch(content, /\p{Script=Arabic}/u);
          if (scope === 'applicant') {
            assert.ok(content.includes(tools.applicantTools) && content.includes(tools.oneDay));
            assert.ok(content.includes(appt.types.INTERVIEW) && content.includes(appt.status.SCHEDULED));
            const select = page.locator('select[name="visit"]');
            assert.equal(await select.inputValue(), codes[0]);
            assert.deepEqual(await select.locator('option').allTextContents(), [
              ...codes.map((c) => appt.types[c]),
              'My custom label',
            ]);
          } else {
            assert.ok(content.includes(tools.employeeTools) && content.includes(tools.partialAccess));
            assert.ok(content.includes(tools.assignCategory));
          }
        }
      }
    }
    assert.deepEqual(errors, []);
    return locales;
  } finally {
    await page.close();
  }
}
