// Local pilot smoke check (synthetic data only). Run against a pilot fixture
// started with `serve-fixture.mjs <work> --pilot`. It checks that the pilot
// badge is on screen, that no request leaves 127.0.0.1, that the public
// application form uses the local stand-in instead of Google reCAPTCHA, and
// that sign-in works for a limited-role account.
//   node test/browser/pilot-smoke.mjs <out-dir>
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { emailFor, passwordFor } from '../security/lib/http.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const SPA = 'http://127.0.0.1:5173';
const OUT = resolve(process.argv[2] || '/tmp/tw-pilot-smoke');
mkdirSync(OUT, { recursive: true });
const results = [];
const check = (id, title, ok, observed) => {
  results.push({ id, title, outcome: ok ? 'PASS' : 'FAIL', observed });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} — ${title}${observed !== undefined ? ` (${JSON.stringify(observed)})` : ''}`);
};
const foreign = new Set();
const cspBlocked = new Set();
const browser = await chromium.launch();
async function ctxFor(viewport = { width: 1440, height: 900 }) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  ctx.on('console', (m) => { const t = m.text(); if (/Content Security Policy/.test(t)) { const u = t.match(/https?:\/\/[^\s'"]+/); cspBlocked.add(u ? new URL(u[0]).hostname : 'other'); } });
  // A request to another host counts as egress unless the browser refused it
  // under the pilot CSP (error text 'csp' / net::ERR_BLOCKED_BY_CSP, depending on the Chromium build). Inside the test sandbox the
  // network is blocked anyway, so only the CSP refusal proves the pilot build.
  const isForeign = (u) => !u.startsWith('data:') && !u.startsWith('blob:') && !['127.0.0.1', 'localhost'].includes(new URL(u).hostname);
  ctx.on('requestfailed', (r) => { if (isForeign(r.url()) && !/csp/i.test(r.failure()?.errorText || '')) foreign.add(`${new URL(r.url()).hostname} (${r.failure()?.errorText})`); });
  ctx.on('requestfinished', (r) => { if (isForeign(r.url())) foreign.add(`${new URL(r.url()).hostname} (finished)`); });
  return ctx;
}
try {
  // Public application form: pilot stand-in, no Google script.
  let ctx = await ctxFor(); let page = await ctx.newPage();
  await page.goto(`${SPA}/apply`); await page.waitForLoadState('networkidle').catch(() => {});
  check('PILOT-BADGE-PUBLIC', 'pilot badge on the public form', await page.getByTestId('pilot-badge').isVisible());
  const scriptTags = await page.locator('script[src*="recaptcha"]').count();
  check('PILOT-NO-RECAPTCHA-SCRIPT', 'no reCAPTCHA script tag on the public form', scriptTags === 0, scriptTags);
  await page.screenshot({ path: join(OUT, 'pilot-apply-en.png') });
  await ctx.close();

  // Sign-in as a limited (read-only) account.
  ctx = await ctxFor(); page = await ctx.newPage();
  // Reproduce first login on a host whose locale has a POSIX modifier.
  await page.addInitScript(() => localStorage.setItem('tempworks.lang', 'en-US@posix'));
  const login = page.waitForRequest(r=>r.url().endsWith('/auth/login-v2') && r.method()==='POST').catch(()=>null);
  await page.goto(`${SPA}/login`);
  await page.fill('#company', 'sec-tenant-a');
  await page.fill('#email', emailFor('U_A_READONLY'));
  await page.fill('#password', passwordFor('U_A_READONLY'));
  await page.click('button[type=submit]');
  await page.waitForURL(/\/dashboard/, { timeout: 30000 });
  await page.waitForLoadState('networkidle').catch(() => {});
  const request = await login;
  check('PILOT-LOGIN-LOCALE', 'host locale normalised before the login request', request?.headers()['accept-language']==='en');
  check('PILOT-LOGIN-LIMITED', 'limited-role sign-in reaches the dashboard', /\/dashboard/.test(page.url()));
  check('PILOT-BADGE-APP', 'pilot badge inside the app', await page.getByTestId('pilot-badge').isVisible(), await page.getByTestId('pilot-badge').innerText());
  await page.screenshot({ path: join(OUT, 'pilot-dashboard-en.png') });
  await ctx.close();
} catch (e) {
  check('PILOT-SMOKE-ERROR', 'unexpected error', false, e.message.split('\n')[0]);
} finally {
  await browser.close();
}
check('PILOT-NO-EGRESS', 'every request outside 127.0.0.1 was refused by the pilot CSP', foreign.size === 0, [...foreign]);
console.log(`OBSERVED PILOT-CSP-BLOCKED — external hosts refused by the pilot CSP: ${JSON.stringify([...cspBlocked])}`);
writeFileSync(join(OUT, 'pilot-smoke.json'), JSON.stringify({ results, cspBlocked: [...cspBlocked] }, null, 2));
process.exitCode = results.every((r) => r.outcome === 'PASS') ? 0 : 1;
