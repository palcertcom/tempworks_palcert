// Local pilot: guided acceptance tour over the real SPA (synthetic data).
// Screens of the requirement groups in English and Arabic (RTL), on a
// desktop and on a narrow (phone) viewport, plus browser checks that no
// existing suite makes: TW-024 workflow tenant scope on the workflows page.
// Run against `serve-fixture.mjs <work> --pilot`.
//   node test/browser/pilot-tour.mjs <out-dir>
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { WORK_DIR } from '../security/lib/paths.mjs';
import { emailFor, ids, passwordFor } from '../security/lib/http.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const SPA = 'http://127.0.0.1:5173';
const OUT = resolve(process.argv[2] || '/tmp/tw-pilot-tour');
mkdirSync(OUT, { recursive: true });
const results = [];
const check = (id, title, outcome, observed) => {
  results.push({ id, title, outcome, observed });
  console.log(`${outcome} ${id} — ${title}${observed !== undefined ? ` (${JSON.stringify(observed)})` : ''}`);
};
const browser = await chromium.launch();
async function session(label, company, { lang = 'en', viewport = { width: 1440, height: 900 } } = {}) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  await ctx.addInitScript((l) => { try { localStorage.setItem('tempworks.lang', l); } catch { /* */ } }, lang);
  const page = await ctx.newPage();
  page.on('response',r=>{
    if (r.status()===429) check('RATE-LIMIT', 'API request throttled', 'FAIL', new URL(r.url()).pathname);
  });
  page.on('pageerror',e=>console.log('browser error',e.message.slice(0,140)));
  await page.goto(`${SPA}/login`);
  await page.fill('#company', company);
  await page.fill('#email', emailFor(label));
  await page.fill('#password', passwordFor(label));
  await page.click('button[type=submit]');
  await page.waitForURL(/\/dashboard/, { timeout: 45000 });
  await page.waitForLoadState('networkidle').catch(() => {});
  return { ctx, page };
}
const settle = (page, ms = 900) => page.waitForLoadState('networkidle').catch(() => {}).then(() => page.waitForTimeout(ms));

const sample = JSON.parse(readFileSync(join(WORK_DIR,'server','pilot-sample.json'),'utf8'));
const SCREENS = [
  ['counter', 'TW-007 dashboard counters', '/dashboard'],
  ['search', 'TW-001/TW-014 document search by owner name', '/dashboard/documents-compliance?search=Secfixson'],
  ['employee-search', 'TW-010/011/014 employees: defaults and full-name search', '/dashboard/employees?search=EA1%20Secfixson'],
  ['expired', 'TW-007 expired documents list (counter target)', '/dashboard/documents-compliance?status=EXPIRED'],
  ['profile', 'TW-003/006/015/017 employee profile', `/dashboard/employees/${ids.E_A1}`],
  ['picture', 'TW-004 rendered image', `/dashboard/documents/${sample.picture}`],
  ['preview', 'TW-004 document preview', `/dashboard/documents/${sample.preview}`],
  ['archive', 'TW-008 document explorer (archive)', '/dashboard/document-explorer'],
  ['appointments', 'TW-020 appointments', '/dashboard/appointments'],
  ['workflow', 'TW-015/016/024 workflow board', `/dashboard/workflows/${ids.WF_A}`],
  ['notifications', 'TW-021/022/023 notification centre', '/dashboard/notifications'],
  ['finance', 'TW-026 finance (bulk entry point: employees list selection)', '/dashboard/finance'],
];

try {
  // Other pilot checks may have just exercised this same API.
  await new Promise(resolve => setTimeout(resolve, 61000));
  for (const lang of ['en', 'ar']) {
    for (const [vpName, viewport] of [['desktop', { width: 1440, height: 900 }], ['narrow', { width: 390, height: 844 }]]) {
      const { ctx, page } = await session('U_A_HR', 'sec-tenant-a', { lang, viewport });
      if (vpName === 'narrow') {
        const toggle = page.locator('[aria-controls="mobile-navigation"]');
        const drawer = page.locator('dialog#mobile-navigation');
        const closed = await drawer.isHidden();
        await toggle.click();
        const open = await drawer.isVisible();
        await page.keyboard.press('Escape');
        await drawer.waitFor({state:'hidden'});
        await toggle.click();
        await drawer.waitFor({state:'visible'});
        await drawer.locator('a[href]').first().click();
        await drawer.waitFor({state:'hidden'});
        check('MENU-'+lang, 'Mobile navigation opens and closes on Escape and link selection', closed && open ? 'PASS':'FAIL');
      }
      for (const [key, title, path] of SCREENS) {
        const id = `TOUR-${key}-${lang}-${vpName}`;
        try {

          await page.goto(`${SPA}${path}`); await settle(page);
          const dir = await page.evaluate(() => document.documentElement.dir || getComputedStyle(document.body).direction);
          const badge = await page.getByTestId('pilot-badge').isVisible().catch(() => false);
          const crashed = await page.getByText(/something went wrong|unexpected application error/i).count();
          const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

          const width = await page.locator('main').evaluate(m=>m.clientWidth);
          const hasRoom = vpName !== 'narrow' || (width >= viewport.width - 18 && await page.locator('#mobile-navigation').isHidden());
          const pane = page.getByTestId('document-file-preview');
          let preview = true;
          if (key==='picture') {
            preview = await pane.locator('img').evaluate(el=>el.src.startsWith('blob:') && el.naturalWidth===840 && el.clientWidth>240,undefined,{timeout:5000});
          } else if (key==='preview') {
            // Verify actual page content, not just a PDF URL or blank iframe.
            preview = await pane.locator('canvas').evaluate(el=>{
              if (el.clientWidth < 200 || el.clientHeight < 250) return false;
              const bytes = el.getContext('2d').getImageData(0,0,el.width,el.height).data;
              let ink = 0;
              for(let i=0;i<bytes.length;i+=4) if(bytes[i+3]>200 && bytes[i]<160) ink++;
              return ink > 500;
            },undefined,{timeout:12000});
          }
          if (['preview','picture'].includes(key)) {
            const contents = await page.locator('main').evaluate(m=>({overflow:m.scrollWidth-m.clientWidth,text:m.innerText}));
            preview = preview && !contents.overflow && (lang!=='ar'||(contents.text.includes('تنزيل')&&!/Approve Document|Reject Document|Document ID/.test(contents.text)));
          }
          await page.screenshot({ path: join(OUT, `${key}-${lang}-${vpName}.png`) });
          const ok = hasRoom && overflow===0 && preview && badge && crashed === 0 && (lang === 'ar' ? dir === 'rtl' : dir !== 'rtl');
          check(id, `${title} [${lang}, ${vpName}]`, ok ? 'PASS' : 'FAIL', { dir, badge, width, preview, crashed, horizontalOverflowPx: overflow });
        } catch (e) {
          await page.screenshot({ path: join(OUT, `FAILED-${key}-${lang}-${vpName}.png`) }).catch(() => {});
          check(id, `${title} [${lang}, ${vpName}]`, 'FAIL', `error: ${e.message.split('\n')[0]}`);
        }
      }
      await ctx.close();
      // Allow the API's per-source request window to reset between viewport sessions.
      await new Promise(resolve => setTimeout(resolve, 61000));
    }
  }

  // TW-024: the workflows page of each tenant lists its own workflows only.
  for (const [label, company, own, other] of [['U_A_HR', 'sec-tenant-a', 'SECFIX WF_A', 'SECFIX WF_B'], ['U_B_HR', 'sec-tenant-b', 'SECFIX WF_B', 'SECFIX WF_A']]) {
    const { ctx, page } = await session(label, company);
    await page.goto(`${SPA}/dashboard/workflows`); await settle(page, 1200);
    const text = await page.locator('main').innerText();
    const ownSeen = text.includes(own);
    const otherSeen = new RegExp(`${other}(\\b|_)`).test(text);
    const globalSeen = text.includes('SECFIX WF_GLOBAL');
    await page.screenshot({ path: join(OUT, `tw024-workflows-${label}.png`) });
    check(`TW024-WORKFLOWS-${label}`, `TW-024 workflows page of ${label}: own tenant's workflows, none of the other tenant`, ownSeen && !otherSeen ? 'PASS' : 'FAIL', { ownSeen, otherSeen });
    check(`TW024-GLOBAL-${label}`, `TW-024 shared global template shown to ${label} (BD-06, read-only)`, 'OBSERVED', { globalSeen });
    await ctx.close();
  }
  check('TW021-UI', 'TW-021 weekend deferral has no screen of its own; verified by backend tests (47, 48, 61)', 'OBSERVED');
} finally {
  await browser.close();
}
writeFileSync(join(OUT, 'pilot-tour.json'), JSON.stringify({ results }, null, 2));
const fails = results.filter((r) => r.outcome === 'FAIL').length;
console.log('SUMMARY', JSON.stringify({ PASS: results.filter((r) => r.outcome === 'PASS').length, FAIL: fails, OBSERVED: results.filter((r) => r.outcome === 'OBSERVED').length }));
process.exitCode = fails ? 1 : 0;
