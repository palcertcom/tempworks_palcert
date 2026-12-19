// Phase 3 Package D — TW-013 (BD-28): employee job category filter.
//   GET /employees, /employees/kpis and /employees/export/xlsx accept
//   jobTypeId = <JobType id> | NONE. The predicate is part of the shared
//   list predicate (server-side, before pagination), AND-ed with the tenant
//   and agency scope; unknown / malformed / deleted categories are a 400,
//   never "match all". Writes validate the category; null clears it. The
//   category is preserved on candidate → employee conversion. No backfill.
import { after, before } from 'node:test';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { secTest, assert, assertOk, violation, need } from '../lib/harness.mjs';
import { api, ids, tokenFor, listOf, containsId, payloadOf } from '../lib/http.mjs';
import { q, one, closeDb } from '../lib/db.mjs';
import { p2id, employee, applicant, rowOf, responseTotal, codeOf } from '../lib/phase2.mjs';

after(closeDb);
const require = createRequire(join(process.cwd(), 'package.json'));

const P = {};
let seeded;
async function seed() {
  if (seeded) return seeded;
  seeded = (async () => {
    const jt = async (label, name, extra = '') => {
      await q(`INSERT INTO job_types (id, name, "isActive", "updatedAt"${extra ? ', "deletedAt"' : ''}) VALUES ($1, $2, true, now()${extra ? ', now()' : ''}) ON CONFLICT (id) DO NOTHING`, [p2id(label), name]);
      return p2id(label);
    };
    P.JT1 = await jt('P3J_JT1', 'P3 Synthetic Forklift Operator');
    P.JT2 = await jt('P3J_JT2', 'P3 Synthetic Welder');
    P.JT_DEL = await jt('P3J_JTDEL', 'P3 Synthetic Retired Category', 'deleted');
    const emp = (label, tenant, jobTypeId, status = 'ACTIVE') => employee(label, {
      tenant, agency: tenant === 'B' ? 'AG_B1' : 'AG_A1', firstName: 'Jarmila', lastName: `Kategorie${label.slice(-2)}`, status, extra: { jobTypeId },
    });
    P.E1 = await emp('P3J_E1', 'A', P.JT1);
    P.E1b = await emp('P3J_E1b', 'A', P.JT1, 'ONBOARDING');
    P.E2 = await emp('P3J_E2', 'A', P.JT2);
    P.E3 = await emp('P3J_E3', 'A', null);
    P.EB = await emp('P3J_EB', 'B', P.JT1);
    // U_A_HR is an agency user: editing needs an explicit canEdit grant.
    await q(`INSERT INTO employee_agency_access (id, "employeeId", "agencyId", "canView", "canEdit") VALUES ($1, $2, $3, true, true) ON CONFLICT DO NOTHING`, [p2id('P3J_EAA_E2'), P.E2, ids.AG_A1]);
    return P;
  })();
  return seeded;
}
before(seed);

const A = () => tokenFor('U_A_HR');
const list = async (qs, tok) => api('GET', `/employees?limit=500&search=Jarmila${qs}`, { token: tok ?? await A() });
const kpis = async (qs, tok) => api('GET', `/employees/kpis?search=Jarmila${qs}`, { token: tok ?? await A() });

secTest('P3-JOBCAT-FILTER-01', { area: 'employees', sec: ['TW-013'], title: 'a category, No Category and All return exactly the matching employees of the caller scope' }, async () => {
  const all = listOf(await list(''));
  const c1 = listOf(await list(`&jobTypeId=${P.JT1}`));
  const none = listOf(await list('&jobTypeId=NONE'));
  violation('CATEGORY_MATCH', containsId(c1, P.E1) && containsId(c1, P.E1b) && !containsId(c1, P.E2) && !containsId(c1, P.E3), 'category filter returned the wrong employees');
  violation('CATEGORY_ONLY', c1.every((e) => e.jobTypeId === P.JT1 || e.jobType?.id === P.JT1), 'category filter returned an employee of another category');
  violation('NO_CATEGORY', containsId(none, P.E3) && none.every((e) => !(e.jobTypeId ?? e.jobType?.id)), 'No Category returned an employee with a category');
  violation('ALL', [P.E1, P.E1b, P.E2, P.E3].every((id) => containsId(all, id)), 'All does not return every category');
  violation('SCOPE_KEPT', !containsId(c1, P.EB) && !containsId(all, P.EB), 'the filter widened the tenant scope');
  // The filter combines with status and search (both server-side).
  const active1 = listOf(await list(`&jobTypeId=${P.JT1}&status=ACTIVE`));
  violation('COMBINED', containsId(active1, P.E1) && !containsId(active1, P.E1b), 'status and category do not combine');
  const tb = await tokenFor('U_B_HR');
  const b1 = listOf(await list(`&jobTypeId=${P.JT1}`, tb));
  violation('TENANT_B', containsId(b1, P.EB) && !containsId(b1, P.E1), 'tenant-B caller sees the wrong employees');
});

secTest('P3-JOBCAT-TOTALS-01', { area: 'employees', sec: ['TW-013'], title: 'totals, pagination and KPI counters respect the category' }, async () => {
  const r = await list(`&jobTypeId=${P.JT1}`);
  const total = responseTotal(r);
  violation('TOTAL', total === listOf(r).length && total >= 2, `total ${total} vs ${listOf(r).length} rows`);
  const seen = new Set();
  for (let page = 1; page <= total; page++) {
    const p = await api('GET', `/employees?limit=1&page=${page}&search=Jarmila&jobTypeId=${P.JT1}`, { token: await A() });
    violation('PAGE_TOTAL', responseTotal(p) === total, 'page total differs');
    for (const e of listOf(p)) seen.add(e.id);
  }
  violation('PAGINATION', seen.size === total && seen.has(P.E1) && seen.has(P.E1b), 'pages do not partition the filtered set (filter applied after pagination?)');
  const k = payloadOf(await kpis(`&jobTypeId=${P.JT1}`));
  violation('KPI_TOTAL', k?.total === total, `kpi total ${k?.total} vs list total ${total}`);
  const expectedActive = listOf(r).filter((e) => e.status === 'ACTIVE').length;
  violation('KPI_STATUS', k.active === expectedActive && k.onboarding === listOf(r).filter((e) => e.status === 'ONBOARDING').length, 'kpi status counters ignore the category');
  const kn = payloadOf(await kpis('&jobTypeId=NONE'));
  violation('KPI_NONE', kn?.total === responseTotal(await list('&jobTypeId=NONE')), 'No Category kpi total differs from the list');
});

secTest('P3-JOBCAT-EXPORT-01', { area: 'employees', sec: ['TW-013'], title: 'the filter-set export respects the category' }, async () => {
  const ExcelJS = require('exceljs');
  const r = await api('GET', `/employees/export/xlsx?search=Jarmila&jobTypeId=${P.JT1}`, { token: await A() });
  assertOk(r, 'export');
  const buf = r.buffer;
  need(buf.length > 100, `export returned ${buf.length} bytes`);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  const cells = [];
  wb.eachSheet((ws) => ws.eachRow((row) => row.eachCell((c) => cells.push(String(c.value ?? '')))));
  const text = cells.join('\n');
  const emails = async (id) => (await rowOf('employees', id)).email;
  violation('EXPORT_FILTERED', text.includes(await emails(P.E1)) && text.includes(await emails(P.E1b)), 'export misses matching employees');
  violation('EXPORT_FILTERED', !text.includes(await emails(P.E2)) && !text.includes(await emails(P.E3)) && !text.includes(await emails(P.EB)), 'export contains non-matching employees');
});

secTest('P3-JOBCAT-INVALID-01', { area: 'employees', sec: ['TW-013'], title: 'unknown, malformed and deleted categories are rejected, never treated as "all"' }, async () => {
  for (const bad of ['00000000-0000-4000-a000-000000000000', 'not-a-uuid', P.JT_DEL, "' OR 1=1 --"]) {
    for (const [what, r] of [['list', await list(`&jobTypeId=${encodeURIComponent(bad)}`)], ['kpis', await kpis(`&jobTypeId=${encodeURIComponent(bad)}`)],
      ['export', await api('GET', `/employees/export/xlsx?jobTypeId=${encodeURIComponent(bad)}`, { token: await A() })]]) {
      violation('INVALID_REJECTED', r.status === 400 && codeOf(r) === 'EMPLOYEE.JOB_CATEGORY_INVALID', `${what} with ${bad.slice(0, 12)}: HTTP ${r.status} ${codeOf(r)}`);
    }
  }
});

secTest('P3-JOBCAT-WRITE-01', { area: 'employees', sec: ['TW-013'], title: 'writing a category validates it; null clears it to No Category' }, async () => {
  const tok = await A();
  for (const bad of ['00000000-0000-4000-a000-000000000000', P.JT_DEL, 'not-a-uuid']) {
    const r = await api('PATCH', `/employees/${P.E2}`, { token: tok, body: { jobTypeId: bad } });
    violation('WRITE_INVALID_REJECTED', r.status === 400, `PATCH with ${bad.slice(0, 12)}: HTTP ${r.status}`);
  }
  violation('WRITE_UNCHANGED', (await rowOf('employees', P.E2)).jobTypeId === P.JT2, 'a rejected write changed the category');
  assertOk(await api('PATCH', `/employees/${P.E2}`, { token: tok, body: { jobTypeId: null } }), 'clear category');
  violation('CLEARED', (await rowOf('employees', P.E2)).jobTypeId === null, 'null did not clear the category');
  violation('CLEARED_LISTED', containsId(listOf(await list('&jobTypeId=NONE')), P.E2), 'cleared employee not under No Category');
  assertOk(await api('PATCH', `/employees/${P.E2}`, { token: tok, body: { jobTypeId: P.JT2 } }), 'set category');
  violation('SET', (await rowOf('employees', P.E2)).jobTypeId === P.JT2, 'category not stored');
});

secTest('P3-JOBCAT-CONVERT-01', { area: 'employees', sec: ['TW-013'], title: 'candidate → employee conversion preserves the job category; no backfill of existing employees' }, async () => {
  const address = { homeAddress: { line1: '1 Synthetic Lane', city: 'Testville', country: 'Testland', postalCode: '00001' },
    emergencyFirstName: 'Ada', emergencyLastName: 'Synthetic', emergencyPhone: '+421 900 000 031' };
  const cand = await applicant('P3J_CAND', { tenant: 'A', agency: 'AG_A1', tier: 'CANDIDATE', firstName: 'Jarmila', lastName: 'Konverze',
    extra: { nationality: 'Testland', dateOfBirth: new Date('1991-02-03T00:00:00Z'), jobTypeId: P.JT2, applicationData: JSON.stringify(address) } });
  const converted = await one(`SELECT id FROM employees WHERE email = (SELECT email FROM applicants WHERE id = $1)`, [cand]);
  if (!converted) {
    const r = await api('POST', `/applicants/${cand}/convert`, { token: await A(), body: { addressLine1: '1 Synthetic Lane', city: 'Testville', country: 'Testland', postalCode: '00001' } });
    assertOk(r, 'convert candidate');
  }
  const emp = await one(`SELECT id, "jobTypeId" FROM employees WHERE email = (SELECT email FROM applicants WHERE id = $1)`, [cand]);
  violation('CONVERT_PRESERVES', emp?.jobTypeId === P.JT2, `converted employee has category ${emp?.jobTypeId}`);
  violation('CONVERT_LISTED', containsId(listOf(await list(`&jobTypeId=${P.JT2}`)), emp.id), 'converted employee not found under its category');
  // No backfill: an employee without a category stays without one.
  violation('NO_BACKFILL', (await rowOf('employees', P.E3)).jobTypeId === null, 'an existing employee was given a category');
});
