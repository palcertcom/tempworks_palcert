import { inboxLocale } from './inbox-locale.mjs';
import { toolsLocale } from './tools-locale.mjs';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);
export async function customerBrowser(origin, tokens, path, ids) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  const ui = (
    await require('esbuild').build({
      stdin: {
        resolveDir: new URL('../../../', import.meta.url).pathname,
        loader: 'tsx',
        contents: `
 import {createRoot} from 'react-dom/client';
 import {CompanyTools} from './src/app/components/ao/CompanyTools';
 import i18n from 'i18next';
 import {initReactI18next} from 'react-i18next';
 import tools from './src/i18n/locales/ar/tools.json';
 i18n.use(initReactI18next).init({lng:'ar',resources:{ar:{tools,pages:{}}},initAsync:false});
 const host=document.createElement('main');document.body.replaceChildren(host);
 createRoot(host).render(<CompanyTools/>);`,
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
  const browser = await require('playwright').chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    await context.route('**/*', (route) =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
    );
    const page = await context.newPage(),
      checks = [],
      errors = [];
    page.setDefaultTimeout(6000);
    page.on('pageerror', (e) => errors.push(e.message.slice(0, 80)));
    assert.equal((await page.goto(origin + '/api/v1' + path)).status(), 401);
    await page.evaluate((t) => localStorage.setItem('access_token', t), tokens.admin);
    await page.addScriptTag({ content: ui });
    const click = (name) => page.getByRole('button', { name, exact: true }).click();
    const check = async (text) => {
      await page.getByText(text, { exact: false }).first().waitFor();
      checks.push(text);
    };
    await click('الفئات الوظيفية');
    await page.getByLabel('الرمز').fill('ENGINEERING');
    await page.getByLabel('الاسم').fill('الهندسة');
    await click('حفظ');
    await check('الهندسة');
    const entry = () => page.locator('article').filter({ hasText: 'ENGINEERING' });
    await entry().getByText('تعديل', { exact: true }).click();
    await page.getByLabel('الاسم').fill('الهندسة المدنية');
    await click('حفظ');
    await check('الهندسة المدنية');
    await entry().getByText('تعطيل', { exact: true }).click();
    await entry().getByText('تفعيل', { exact: true }).waitFor();
    checks.push('job disabled');
    await click('أوقات الإرسال');
    await page.getByLabel('المنطقة الزمنية').waitFor();
    assert.equal(await page.getByLabel('المنطقة الزمنية').inputValue(), 'Europe/Bratislava');
    checks.push('calendar loaded');
    await click('تنبيهات الانتهاء');
    await page.getByLabel(/أيام التنبيه/).waitFor();
    assert.equal(await page.getByLabel(/أيام التنبيه/).inputValue(), '60, 30, 7');
    checks.push('company intervals');
    await click('استيراد مالي');
    await page
      .getByLabel('ملف الدفعة')
      .setInputFiles({
        name: 'trial.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from(
          'employeeId,transactionType,transactionDate,amount,currency\n' +
            ids.A +
            ',Cash Advance,2028-05-03,16.75,EUR',
        ),
      });
    await click('معاينة');
    await check('16.75 EUR');
    for (const width of [1280, 360]) {
      await page.setViewportSize({ width, height: 820 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      checks.push('layout ' + width);
    }
    await click('تأكيد تسجيل الدفعة');
    await check('تم تسجيل الدفعة.');
    await click('التذكيرات');
    await check('موعد ·');
    assert.deepEqual(errors, []);
    return { checks, version: browser.version(), locales: await toolsLocale(browser), inbox: await inboxLocale(browser) };
  } finally {
    await browser.close();
  }
}
