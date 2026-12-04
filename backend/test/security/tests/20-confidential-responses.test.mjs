// Phase 1.3 Package A — REV-040 (BD-47 completed): alternate response shapes.
// Locators embedded in free text, audit records with nested change sets,
// historical / unknown storage hosts, and a public-logo field that holds a
// confidential locator. Every check reads the raw response body. The
// component-level shapes (arrays, recursion limit, error payloads, export
// rows) are covered by selftest/confidential-locators.selftest.mjs.
import { after } from 'node:test';
import { secTest, assert, assertOk, need, violation } from '../lib/harness.mjs';
import { api, ids, tokenFor } from '../lib/http.mjs';
import { one, q, closeDb } from '../lib/db.mjs';

after(closeDb);

const SECRET_KEY = 'documents/secfix-rev040-0b3f6a52.pdf';
const OLD_HOST = `https://old-bucket.fra1.digitaloceanspaces.com/${SECRET_KEY}`;
const raw = (r) => JSON.stringify(r.body ?? '');

secTest('REV040-FREE-TEXT-01', { area: 'profile-notes', sec: ['SEC-16'], title: 'a locator inside note text is returned as [file]' }, async () => {
  const tok = await tokenFor('U_A_HR');
  const text = `secfix rev040: original at /uploads/${SECRET_KEY} and ${OLD_HOST}.`;
  const c = await api('POST', '/profile-notes', { token: tok, body: { ownerType: 'EMPLOYEE', ownerId: ids.E_A1, text } });
  assertOk(c, 'create note');
  violation('NO_CONFIDENTIAL_LOCATOR', !raw(c).includes('secfix-rev040-0b3f6a52'), 'create response echoes the locator');
  const l = await api('GET', `/profile-notes?ownerType=EMPLOYEE&ownerId=${ids.E_A1}`, { token: tok });
  assertOk(l, 'list notes');
  need(raw(l).includes('secfix rev040'), 'note missing from the list; the probe cannot discriminate');
  violation('NO_CONFIDENTIAL_LOCATOR', !raw(l).includes('secfix-rev040-0b3f6a52'), 'locator embedded in note text returned');
  assert.ok(raw(l).includes('[file]'), 'redaction marker missing');
  // The stored text is unchanged (internal locators are preserved).
  assert.ok((await one(`SELECT count(*)::int n FROM profile_notes WHERE text = $1`, [text])).n === 1, 'stored note text was altered');
});

secTest('REV040-AUDIT-NESTED-01', { area: 'logs', sec: ['SEC-16', 'SEC-30'], title: 'audit records: nested change sets and serialised JSON carry no locator' }, async () => {
  const id = (await one(`INSERT INTO audit_logs (id, "userId", action, entity, "entityId", changes, "tenantId")
    VALUES (gen_random_uuid()::text, $1, 'SECFIX_REV040', 'Employee', $2, $3::jsonb, $4) RETURNING id`,
    [ids.U_A_HR, ids.E_A1, JSON.stringify({ before: { photoUrl: `/uploads/employees/${ids.E_A1}/photos/p.jpg` }, after: { files: [`/uploads/${SECRET_KEY}`] }, note: `moved to ${OLD_HOST}` }), ids.T_A])).id;
  const r = await api('GET', `/logs?limit=200&action=SECFIX_REV040`, { token: await tokenFor('U_A_SYSADMIN') });
  assertOk(r, 'GET /logs');
  need(raw(r).includes(id), 'audit row not listed; the probe cannot discriminate');
  violation('NO_CONFIDENTIAL_LOCATOR', !raw(r).includes('secfix-rev040-0b3f6a52') && !raw(r).includes('/photos/p.jpg'), 'locator in an audit record response');
});

secTest('REV040-LOGO-VALIDATED-01', { area: 'agencies', sec: ['SEC-16'], title: 'a logo field holding a confidential locator is not returned; a real logo is' }, async () => {
  const tok = await tokenFor('U_A_SYSADMIN');
  const before = (await one(`SELECT "logoUrl" FROM agencies WHERE id = $1`, [ids.AG_A1]))?.logoUrl ?? null;
  try {
    await q(`UPDATE agencies SET "logoUrl" = $2 WHERE id = $1`, [ids.AG_A1, `/uploads/${SECRET_KEY}`]);
    const r = await api('GET', `/agencies/${ids.AG_A1}`, { token: tok });
    assertOk(r, 'GET agency');
    violation('NO_CONFIDENTIAL_LOCATOR', !raw(r).includes('secfix-rev040-0b3f6a52'), 'confidential locator returned through logoUrl');
    const logo = `/uploads/agencies/${ids.AG_A1}/logos/logo.png`;
    await q(`UPDATE agencies SET "logoUrl" = $2 WHERE id = $1`, [ids.AG_A1, logo]);
    const ok = await api('GET', `/agencies/${ids.AG_A1}`, { token: tok });
    assertOk(ok, 'GET agency (public logo)');
    assert.ok(raw(ok).includes(logo), 'approved public logo was removed');
  } finally {
    await q(`UPDATE agencies SET "logoUrl" = $2 WHERE id = $1`, [ids.AG_A1, before]);
  }
});

secTest('REV040-UNKNOWN-HOST-01', { area: 'documents', sec: ['SEC-16'], title: 'a document stored under a historical bucket host returns no locator' }, async () => {
  const before = (await one(`SELECT "fileUrl", notes FROM documents WHERE id = $1`, [ids.D_A1]));
  try {
    await q(`UPDATE documents SET notes = $2 WHERE id = $1`, [ids.D_A1, `migrated from ${OLD_HOST}`]);
    const r = await api('GET', `/documents/${ids.D_A1}`, { token: await tokenFor('U_A_HR') });
    assertOk(r, 'GET document');
    violation('NO_CONFIDENTIAL_LOCATOR', !raw(r).includes('secfix-rev040-0b3f6a52') && !raw(r).includes('digitaloceanspaces.com/documents'), 'historical-host locator returned');
    assert.equal(r.body?.hasFile ?? r.body?.data?.hasFile, true, 'hasFile flag missing');
  } finally {
    await q(`UPDATE documents SET notes = $2 WHERE id = $1`, [ids.D_A1, before?.notes ?? null]);
  }
});
