// The seven partial items of the UI report (delivery/UI §4), checked through
// the running AO-1 application and the screen modules themselves (transpiled
// here, not copied).
// - P1: after creating an agency the screen opens its page only when the
//   server lets the caller read it; otherwise it goes to the list.
// - P2: a draft document's missing date is reported under the form's own
//   field, and the form moves to the step holding it.
// - P3: an empty job category list says so once it has loaded.
// - P4: an edit page whose record answers 404 shows a message, not a form.
// - P5: the Reports screen has no hardcoded English and every key it uses is
//   translated.
// - P6: the Settings denial message is a real key in every language.
// - P7: the vehicle form says why its type and status pickers are empty.
// - P8: the Reports dashboard "Employees by status" chart gets its data, in
//   the same scope as the employee total it sits beside.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const root = (p) => fileURLToPath(new URL('../../../' + p, import.meta.url));
const LOCALES = ['en', 'ar', 'de', 'sk', 'ru', 'tr'];

async function screenModule(path) {
  const ts = require('typescript');
  const js = ts.transpileModule(readFileSync(root(path), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'));
}
const pages = (l) => JSON.parse(readFileSync(root(`src/i18n/locales/${l}/pages.json`), 'utf8'));
const lookup = (tree, key) => key.split('.').reduce((n, k) => (n && typeof n === 'object' ? n[k] : undefined), tree);
const arabic = /[\u0600-\u06FF]/;
function translated(key) {
  for (const l of LOCALES) {
    const v = lookup(pages(l), key);
    assert.equal(typeof v, 'string', `${l}:${key} missing`);
    assert.ok(v.trim().length > 0, `${l}:${key} empty`);
  }
  assert.match(lookup(pages('ar'), key), arabic, `ar:${key} is not Arabic`);
}

export async function uiPartialsCheck(c, http, { live, tokens }) {
  const cases = [];
  const run = async (name, work) => {
    try {
      await work();
      cases.push({ name, ok: true });
    } catch (e) {
      cases.push({ name, ok: false, error: String(e?.message ?? e).split('\n')[0].slice(0, 300) });
    }
  };
  const raw = async (who, route) => {
    const r = await fetch(live.origin + '/api/v1' + route, { headers: { Authorization: 'Bearer ' + tokens[who] } });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  const agencies = [];
  try {
    await run('P1 after creating an agency the screen goes where the server lets the caller read', async () => {
      const screen = await screenModule('src/app/pages/agencies/agency-after-create.ts');
      const created = await http('admin', 'POST', '/agencies', 201, {
        name: 'Ufp-Created', country: 'XX', contactFirstName: 'Test', contactLastName: 'Agency',
        email: 'ufp-created@example.invalid', phone: '000',
      });
      agencies.push(created.id);
      // The report's case: a tenant System Admin of an ordinary agency.
      const me = await http('admin', 'GET', '/auth/me', 200);
      assert.notEqual(me.agencyIsSystem, true);
      assert.equal((await raw('admin', '/agencies/' + created.id)).status, 403);
      assert.equal(screen.pathAfterAgencyCreate(created.id, me), '/dashboard/agencies');
      // Parity: the screen opens a page exactly when the server serves it.
      for (const who of ['admin', 'alice', 'agent']) {
        const user = await http(who, 'GET', '/auth/me', 200);
        for (const id of [created.id, user.agencyId, 'agC']) {
          const { status } = await raw(who, '/agencies/' + id);
          assert.ok([200, 403].includes(status), `${who} ${id} ${status}`);
          assert.equal(screen.canOpenAgency(user, id), status === 200, `${who} ${id} ${status}`);
        }
      }
      assert.equal(screen.pathAfterAgencyCreate(created.id, { agencyId: null }), '/dashboard/agencies/' + created.id);
      assert.equal(screen.pathAfterAgencyCreate(created.id, { agencyId: 'x', agencyIsSystem: true }), '/dashboard/agencies/' + created.id);
      assert.equal(screen.pathAfterAgencyCreate(undefined, { agencyId: null }), '/dashboard/agencies');
    });

    await run('P2 a draft document error names the form field and the form moves to its step', async () => {
      const server = require('../../dist/src/ao/draft-routes');
      const passport = { code: 'PASSPORT', name: 'Passport' };
      const errs = server.draftMetadataErrors(passport, 'passport', { issueDate: '2024-01-01' });
      assert.deepEqual(errs.map((e) => e.field), ['passportExpiryDate']);
      assert.equal(errs[0].code, 'VALIDATION.EXPIRY_DATE_REQUIRED');
      assert.deepEqual(server.draftMetadataErrors({ code: 'WORK_PERMIT', name: 'Work Permit' }, 'workPermit', {}).map((e) => e.field), ['workPermitExpiryDate']);
      assert.deepEqual(server.draftMetadataErrors(passport, null, {}), []);
      assert.deepEqual(server.draftMetadataErrors(passport, 'passport', { issueDate: '2024-01-01', expiryDate: '2040-01-01' }), []);
      const steps = await screenModule('src/app/components/applicants/field-steps.ts');
      // Every field a step reads is listed under that step.
      const src = readFileSync(root('src/app/components/applicants/ApplicantFormSteps.tsx'), 'utf8');
      const starts = [...src.matchAll(/^function Step(\d+)[A-Za-z]*\(/gm)].map((m) => ({ tab: Number(m[1]), at: m.index }));
      assert.equal(starts.length, 11);
      for (let i = 0; i < starts.length; i++) {
        const { tab, at } = starts[i];
        if (tab > 9) continue;
        const body = src.slice(at, starts[i + 1]?.at ?? src.length);
        const read = new Set([...body.matchAll(/\bd\.([A-Za-z]+)/g)].map((m) => m[1]));
        for (const f of read) assert.equal(steps.stepForField(f), tab, `step ${tab} reads ${f}`);
      }
      for (const [tab, fields] of Object.entries(steps.STEP_FIELDS))
        for (const f of fields) assert.equal(steps.stepForField(f), Number(tab), f);
      assert.equal(steps.stepForField('applicationData.passportExpiryDate'), 3);
      assert.equal(steps.stepForField('workHistory.0.company'), 7);
      // The report's case: submit on the last step, error on step 3.
      const full = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
      const noLicence = [1, 2, 3, 5, 6, 7, 8, 9, 10, 11];
      const f = steps.validationFocus({ [errs[0].field]: 'Expiry date is required' }, full);
      assert.deepEqual(f, { step: 3, message: 'Expiry date is required' });
      assert.equal(steps.firstErrorStep({ firstAidExpiry: 'x', languages: 'y' }, noLicence), 7);
      assert.equal(steps.firstErrorStep({ licenseNumber: 'x' }, noLicence), null);
      assert.deepEqual(steps.validationFocus({ unknown: 'z' }, full), { step: null, message: 'z' });
      assert.deepEqual(steps.validationFocus({}, full), { step: null, message: null });
      for (const page of ['AddApplicant', 'EditApplicant', 'EditCandidate'])
        assert.match(readFileSync(root(`src/app/pages/applicants/${page}.tsx`), 'utf8'), /focusValidation\(resolveFieldErrors\(err\)\)/, page);
    });

    await run('P3 an empty job category list says so once it has loaded', async () => {
      const steps = await screenModule('src/app/components/applicants/field-steps.ts');
      assert.equal(steps.jobCategoryPlaceholderKey(0, false), 'loadingCategories');
      assert.equal(steps.jobCategoryPlaceholderKey(0, undefined), 'loadingCategories');
      assert.equal(steps.jobCategoryPlaceholderKey(0, true), 'noCategories');
      assert.equal(steps.jobCategoryPlaceholderKey(3, false), 'jobCategoryPh');
      assert.equal(steps.jobCategoryPlaceholderKey(3, true), 'jobCategoryPh');
      for (const page of ['applicants/AddApplicant', 'applicants/EditApplicant', 'applicants/EditCandidate', 'public/PublicEmployeeApplication']) {
        const s = readFileSync(root(`src/app/pages/${page}.tsx`), 'utf8');
        assert.match(s, /jobTypesLoaded=\{jobTypesLoaded\}/, page);
        assert.match(s, /\.finally\(\(\) => setJobTypesLoaded\(true\)\)/, page);
      }
      for (const k of ['loadingCategories', 'noCategories', 'jobCategoryPh']) translated('applicants.form.step1.' + k);
    });

    await run('P4 an edit page whose record is gone shows a message instead of a form', async () => {
      const steps = await screenModule('src/app/components/applicants/field-steps.ts');
      const gone = await raw('admin', '/applicants/00000000-0000-4000-8000-000000000000');
      assert.equal(gone.status, 404);
      assert.equal(steps.loadErrorKind({ statusCode: gone.status, code: gone.body?.code }), 'notFound');
      assert.equal(steps.loadErrorKind({ statusCode: 400, code: 'APPLICANT.NOT_FOUND' }), 'notFound');
      assert.equal(steps.loadErrorKind({ statusCode: 500 }), 'failed');
      assert.equal(steps.loadErrorKind(new Error('network')), 'failed');
      assert.equal(steps.loadErrorKind(null), 'failed');
      for (const page of ['EditApplicant', 'EditCandidate']) {
        const s = readFileSync(root(`src/app/pages/applicants/${page}.tsx`), 'utf8');
        assert.match(s, /setLoadError\(loadErrorKind\(err\)\)/, page);
        assert.ok(s.indexOf('if (loadError)') > 0 && s.indexOf('if (loadError)') < s.indexOf('<ApplicantFormSteps'), page);
      }
      for (const k of ['notFoundTitle', 'notFoundBody', 'failedTitle', 'failedBody', 'backToList']) translated('applicants.editPage.' + k);
    });

    await run('P5 the Reports screen has no hardcoded English and its keys are translated', async () => {
      const s = readFileSync(root('src/app/pages/reports/ReportsDashboard.tsx'), 'utf8');
      const keys = new Set([...s.matchAll(/\bt\(\s*['"`](reports\.[\w.]+)['"`]/g)].map((m) => m[1]));
      for (const m of s.matchAll(/t\(`(reports\.dashboard\.(operators|aggregations))\.\$\{/g)) keys.add(m[1]);
      assert.ok(keys.size >= 75, String(keys.size));
      const en = pages('en');
      for (const k of keys) {
        const v = lookup(en, k);
        if (v && typeof v === 'object') for (const sub of Object.keys(v)) translated(k + '.' + sub);
        else translated(k);
      }
      // The old hardcoded English is gone from the markup.
      for (const text of ['>Dashboard<', 'Saved Reports', 'title="Total Employees"', 'title="Open Alerts"', '"Docs Expiring (30d)"',
        "'Edit Report'", '<Label>Name *</Label>', 'placeholder="Optional"', '<Label>Data Source *</Label>', "label: 'Equals'",
        "'Saving…'", "'Preview (50 rows)'", '>Collapse<', 'Group by\n', '/>Column Order', '/>Sorting<', '/>Filters <',
        '<Label className="text-xs">Field</Label>', '<Label className="text-xs">Operator</Label>', 'sorts</span>', '>Run\n'])
        assert.ok(!s.includes(text), 'still hardcoded: ' + text);
      for (const a of ['COUNT', 'SUM', 'AVG', 'MIN', 'MAX']) translated('reports.dashboard.aggregations.' + a);
      for (const o of ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'like', 'between', 'in', 'is_null', 'is_not_null']) translated('reports.dashboard.operators.' + o);
      // Chart labels use the status translations, not the raw codes.
      assert.match(s, /enumLabel\('employeeStatus', r\.status\)/);
      assert.match(s, /enumLabel\('applicantStatus', r\.status\)/);
    });

    await run('P6 the Settings denial message is a key in every language', async () => {
      const s = readFileSync(root('src/app/pages/settings/Settings.tsx'), 'utf8');
      assert.match(s, /t\('settings\.index\.noAccess'/);
      translated('settings.index.noAccess');
    });

    await run('P7 the vehicle form says why its type and status pickers are empty', async () => {
      const screen = await screenModule('src/app/pages/vehicles/vehicle-lookups.ts');
      const saved = (await c.query(`SELECT key, value FROM system_settings WHERE key IN ('vehicle.vehicleTypes','vehicle.statuses')`)).rows;
      const lists = await http('alice', 'GET', '/settings/vehicle', 200);
      assert.deepEqual(screen.missingVehicleLookups(lists).sort(), ['statuses', 'vehicleTypes'].filter((k) => !saved.some((r) => r.key === 'vehicle.' + k && JSON.parse(r.value).length)).sort());
      const empty = { vehicleTypes: [], statuses: [] };
      assert.equal(screen.vehicleLookupHint(empty, true), 'manage');
      assert.equal(screen.vehicleLookupHint(empty, false), 'askAdmin');
      assert.equal(screen.vehicleLookupHint({ vehicleTypes: ['Truck'], statuses: [] }, false), 'askAdmin');
      assert.equal(screen.vehicleLookupHint({ vehicleTypes: ['Truck'], statuses: ['ACTIVE'] }, false), null);
      assert.equal(screen.vehicleLookupHint(null, true), null);
      // Only a platform OPERATOR edits the lists, so only they get the link.
      const { SettingsController } = require('../../dist/src/settings/settings.controller');
      const { PLATFORM_ONLY_KEY } = require('../../dist/src/auth/tenant-authority');
      assert.equal(Reflect.getMetadata(PLATFORM_ONLY_KEY, SettingsController.prototype.updateVehicleSetting), 'OPERATOR');
      const form = readFileSync(root('src/app/pages/vehicles/VehicleForm.tsx'), 'utf8');
      assert.match(form, /vehicleLookupHint\(lookups, canEdit\('settings'\) && hasPlatformLevel\(me, 'OPERATOR'\)\)/);
      for (const k of ['title', 'manage', 'askAdmin', 'openSettings']) translated('vehicles.form.lookupHint.' + k);
    });
    await run('P8 the employee status chart has data in the scope of the employee total', async () => {
      const seen = {};
      for (const who of ['alice', 'other', 'admin', 'agent']) {
        const r = await raw(who, '/reports/dashboard');
        if (who !== 'agent') assert.equal(r.status, 200, `${who} ${r.status}`);
        if (r.status !== 200) continue;
        const emp = r.body.employees;
        assert.ok(Array.isArray(emp.byStatus), `${who}: employees.byStatus missing`);
        const sum = emp.byStatus.reduce((n, x) => n + x.count, 0);
        assert.equal(sum, emp.total, `${who}: chart ${sum} != card ${emp.total}`);
        assert.equal(new Set(emp.byStatus.map((x) => x.status)).size, emp.byStatus.length, `${who}: repeated status`);
        assert.equal(emp.byStatus.find((x) => x.status === 'ACTIVE')?.count ?? 0, emp.active, `${who}: ACTIVE bar != active card`);
        assert.ok(emp.byStatus.every((x) => x.count > 0 && typeof x.status === 'string'), who);
        seen[who] = emp;
      }
      // The fixture has employees in both tenants; each HR sees its own.
      const db = (await c.query(`SELECT "tenantId", count(*)::int n FROM employees WHERE "deletedAt" IS NULL GROUP BY 1`)).rows;
      const inTenant = (t) => db.find((r) => r.tenantId === t)?.n ?? 0;
      assert.ok(seen.alice.total > 0 && seen.other.total > 0, 'fixture needs employees in A and B');
      assert.ok(seen.alice.total <= inTenant('A') + (db.find((r) => r.tenantId === null)?.n ?? 0), 'alice counts beyond tenant A');
      assert.ok(seen.other.total <= inTenant('B') + (db.find((r) => r.tenantId === null)?.n ?? 0), 'other counts beyond tenant B');
      const page = readFileSync(root('src/app/pages/reports/ReportsDashboard.tsx'), 'utf8');
      assert.match(page, /kpis\?\.employees\?\.byStatus/);
    });
  } finally {
    await c.query(`DELETE FROM agencies WHERE id=ANY($1::text[])`, [agencies]);
  }
  console.log('UI-PARTIALS ' + JSON.stringify(cases));
  const failed = cases.filter((x) => !x.ok);
  if (failed.length) throw new Error('UI-PARTIALS-FAILED ' + failed.map((f) => f.name + ': ' + f.error).join(' | '));
  return { uiPartials: cases.length };
}
