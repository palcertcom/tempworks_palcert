// Employee scope tests (SEC-04, SEC-07). Property under test: search and
// driversOnly may only NARROW the caller's scope, never widen it.
import { after } from 'node:test';
import { secTest, assert, assertOk, assertDenied, need, violation } from '../lib/harness.mjs';
import { rowUnchanged } from '../lib/checks.mjs';
import { api, ids, tokenFor, listOf } from '../lib/http.mjs';
import { one, closeDb } from '../lib/db.mjs';

after(closeDb);

async function idsOf(actor, query) {
  const r = await api('GET', `/employees?limit=200${query}`, { token: await tokenFor(actor) });
  assertOk(r, `GET /employees${query} as ${actor}`);
  return new Set(listOf(r).map((e) => e.id));
}
const label = (id) => Object.keys(ids).find((k) => ids[k] === id) || id;

async function assertSubset(actor, query) {
  const base = await idsOf(actor, '');
  const narrowed = await idsOf(actor, query);
  const extra = [...narrowed].filter((x) => !base.has(x)).map(label);
  violation('SCOPE_NOT_WIDENED', extra.length === 0, `${query} returned employees outside ${actor}'s unfiltered scope: ${extra.join(', ')}`, { extra: extra.filter((x) => /^E_/.test(x)), unlabelled: extra.filter((x) => !/^E_/.test(x)).length });
}

secTest('EMP-LIST-SAME-01', { area: 'employees', sec: ['SEC-04'], title: 'HR Manager lists own-tenant employees' }, async () => {
  const s = await idsOf('U_A_HR', '');
  assert.ok(s.has(ids.E_A1));
});

secTest('EMP-LIST-CROSS-01', { area: 'employees', sec: ['SEC-04'], title: 'HR Manager list excludes tenant-B and NULL-tenant employees' }, async () => {
  const s = await idsOf('U_A_HR', '');
  const leaked = ['E_B1', 'E_B2', 'E_B3', 'E_NULL'].filter((e) => s.has(ids[e]));
  violation('NO_FOREIGN_DATA', leaked.length === 0, `foreign employees listed: ${leaked.join(', ')}`, { leaked });
});

secTest('EMP-SEARCH-SCOPE-01', { area: 'employees', sec: ['SEC-04'], title: 'search never widens the HR Manager scope' }, async () =>
  assertSubset('U_A_HR', '&search=Secfixson'));

// Phase 7A (BD-07, approved 2026-12-05): the Agency Manager role is not listed
// on the employee routes, so under "role AND permission" it is refused outright
// (P7A-BD07-UNLISTED-ROLE-01). The partner-agency scope (own agency + explicit
// grants, whatever the role name) is exercised through U_A_AGENCY_RO, a user
// of the same partner agency AG_A2 whose role (Read Only) is listed.
secTest('EMP-SEARCH-SCOPE-02', { area: 'employees', sec: ['SEC-04'], title: 'search never widens the partner-agency scope' }, async () =>
  assertSubset('U_A_AGENCY_RO', '&search=Secfixson'));

secTest('EMP-DRIVERS-SCOPE-01', { area: 'employees', sec: ['SEC-04'], title: 'driversOnly never widens the partner-agency scope' }, async () =>
  assertSubset('U_A_AGENCY_RO', '&driversOnly=true'));

secTest('EMP-DRIVERS-SCOPE-02', { area: 'employees', sec: ['SEC-04'], title: 'driversOnly never widens the HR Manager scope' }, async () =>
  assertSubset('U_A_HR', '&driversOnly=true'));

secTest('EMP-GRANT-01', { area: 'employees', sec: ['SEC-04'], title: 'agency access grants still work: partner agency sees own and granted employees only' }, async () => {
  const s = await idsOf('U_A_AGENCY_RO', '');
  assert.ok(s.has(ids.E_A3), 'own-agency employee E_A3 must be visible');
  assert.ok(s.has(ids.E_A4), 'granted employee E_A4 (canView) must be visible');
  const leaked = ['E_A5', 'E_A1'].filter((e) => s.has(ids[e]));
  violation('GRANT_SCOPE_RESPECTED', leaked.length === 0, `employees outside the agency grant visible: ${leaked.join(', ')}`, { leaked });
});

secTest('EMP-DETAIL-SAME-01', { area: 'employees', sec: ['SEC-04'], title: 'own-tenant employee detail is readable' }, async () => {
  assertOk(await api('GET', `/employees/${ids.E_A1}`, { token: await tokenFor('U_A_HR') }), 'GET own employee');
});

secTest('EMP-DETAIL-CROSS-01', { area: 'employees', sec: ['SEC-04'], title: 'tenant-B employee detail is denied' }, async () => {
  const r = await api('GET', `/employees/${ids.E_B1}`, { token: await tokenFor('U_A_HR') });
  assertDenied(r, 'GET tenant-B employee');
});

secTest('EMP-UPDATE-CROSS-01', { area: 'employees', sec: ['SEC-04'], title: 'tenant-B employee cannot be updated' }, async () => {
  const before = await one(`SELECT notes, "updatedAt" FROM employees WHERE id = $1`, [ids.E_B3]);
  const r = await api('PATCH', `/employees/${ids.E_B3}`, { token: await tokenFor('U_A_HR'), body: { notes: 'secfix cross-tenant edit' } });
  const afterRow = await one(`SELECT notes, "updatedAt" FROM employees WHERE id = $1`, [ids.E_B3]);
  rowUnchanged(before, afterRow, r.status, 'tenant-B employee E_B3');
});

secTest('EMP-EXPORT-CROSS-01', { area: 'employees', sec: ['SEC-04'], title: 'employee export does not contain tenant-B employees' }, async () => {
  const r = await api('GET', '/employees/export/xlsx', { token: await tokenFor('U_A_HR') });
  if (r.status >= 400) return;
  // xlsx is a zip; the e-mail address of a tenant-B employee must not appear.
  const { readZip } = await import('../lib/zip.mjs');
  const text = readZip(r.buffer).map((e) => e.data.toString('utf8')).join('\n');
  // Positive control: the export must contain an own-tenant e-mail address,
  // otherwise "tenant-B address absent" would prove nothing.
  need(text.includes('e_a1@secfix.test'), 'export does not contain the own-tenant employee e-mail; the probe cannot discriminate');
  violation('NO_FOREIGN_DATA', !text.includes('e_b1@secfix.test'), 'tenant-B employee exported', { status: r.status, leaked: ['E_B1'] });
});

