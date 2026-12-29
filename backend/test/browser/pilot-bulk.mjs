// Run only on a fresh --pilot fixture. Verifies both UI and persisted rows.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { WORK_DIR } from '../security/lib/paths.mjs';
import { login, emailFor, passwordFor, ids, api } from '../security/lib/http.mjs';
import { q, closeDb } from '../security/lib/db.mjs';
const {chromium} = createRequire(import.meta.url)('playwright');
const out = resolve(process.argv[2]);
mkdirSync(out, { recursive: true });
const spa = 'http://127.0.0.1:5173';
assert.equal(process.env.SECFIX_PORT,'39125');
assert.ok(!process.env.SECFIX_BASE);
assert.ok(JSON.parse(readFileSync(join(WORK_DIR,'server','pilot-sample.json'),'utf8')).preview);
const browser = await chromium.launch();
const page = await browser.newPage();
page.setDefaultTimeout(30000);
const staff = [ids.E_A1,ids.E_A2];
const records = () => q(`SELECT "entityId","batchId","tenantId","companyDisbursedAmount"::text AS amount
  FROM financial_records WHERE description=$1`,[memo]);
const memo = 'Pilot bulk test ' + Date.now();
const result = {};
async function visit(label, p) {
  await p.addInitScript(()=>localStorage.setItem('tempworks.lang','en'));
  await p.goto(spa+'/login');
  await p.waitForLoadState('networkidle');
  await p.fill('#company','sec-tenant-a');
  await p.fill('#email',emailFor(label));
  await p.fill('#password',passwordFor(label));
  await p.click('button[type=submit]');
  await p.waitForURL(/\/dashboard/);
  await p.goto(spa+'/dashboard/employees');
  await p.getByText(/EA1 Secfixson/i).first().waitFor();
}
try {
  await visit('U_A_FINANCE',page);
  const open = page.getByTestId('bulk-finance-open');
  assert.ok(await open.isDisabled());
  for(const name of ['EA1','EA2']) await page.getByRole('checkbox',{name:new RegExp(name+' Secfixson')}).first().check();
  await open.click();
  const dlg = page.getByTestId('bulk-finance-dialog');
  await dlg.getByTestId('bulk-finance-type').click();
  await page.getByRole('option',{name:'Cash Advance',exact:true}).first().click();
  await dlg.getByTestId('bulk-finance-date').fill('12.05.2027');
  await dlg.getByTestId('bulk-finance-amount').fill('12.34');
  await dlg.getByTestId('bulk-finance-description').fill(memo);
  const response = page.waitForResponse(r=>r.url().endsWith('/finance/bulk/preview') && r.request().method()==='POST');
  await dlg.getByTestId('bulk-finance-preview-btn').click();
  const preview = await response;
  assert.ok(preview.ok());
  result.total = (await dlg.getByTestId('bulk-finance-total').innerText()).trim();
  assert.equal(result.total,'24.68 EUR');
  assert.equal((await records()).length,0);
  await page.screenshot({path:join(out,'bulk-preview.png')});
  const other = await browser.newPage();
  await visit('U_A_HR',other);
  assert.equal(await other.getByTestId('bulk-finance-open').count(),0);
  const token=(await login('U_A_HR')).accessToken;
  const body=preview.request().postDataJSON();
  result.denied=(await api('POST','/finance/bulk/preview',{token,body})).status;
  assert.equal(result.denied,403);
  assert.equal((await records()).length,0);
  await dlg.getByTestId('bulk-finance-confirm-btn').click();
  await dlg.getByTestId('bulk-finance-result').waitFor();
  const saved=await records();
  result.records=saved.length;
  assert.equal(saved.length,2);
  assert.deepEqual(new Set(saved.map(s=>s.entityId)),new Set(staff));
  assert.ok(saved[0].batchId && saved.every(s=>s.batchId===saved[0].batchId && s.tenantId===ids.T_A && Number(s.amount)===12.34));
  await page.screenshot({path:join(out,'bulk-result.png')});
  writeFileSync(join(out,'pilot-bulk.json'),JSON.stringify({...result,ok:true}));
  console.log('PASS TW-026',result);
} catch(e) {
  await page.screenshot({path:join(out,'bulk-diagnostic.png')}).catch(()=>{});
  throw e;
} finally { await browser.close(); await closeDb(); }
