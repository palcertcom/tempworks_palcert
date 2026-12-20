// Phase 2 Package E (REV-046) — component test of notification subject
// resolution (src/notifications/notification-audience.ts, compiled to dist).
// A fake in-memory database stands in for Prisma; no network, no database.
// Every outcome other than PLATFORM / RESOLVED must fail closed (the
// audience wrapper returns no tenant), and a lookup error must never be read
// as "platform event".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { BACKEND_DIR } from '../lib/paths.mjs';

const req = createRequire(join(BACKEND_DIR, 'package.json'));
const { resolveSubject, resolveEntityTenant } = req(join(BACKEND_DIR, 'dist', 'src', 'notifications', 'notification-audience.js'));

function table(rows) {
  return { findUnique: async ({ where }) => (rows[where.id] ? { ...rows[where.id] } : null) };
}
const person = (tenantId, agencyTenant) => ({ tenantId, agency: agencyTenant === undefined ? null : { tenantId: agencyTenant } });

const db = {
  employee: table({
    eA: person('TA', 'TA'),
    eLegacy: person(null, 'TA'),           // unstamped: owner = agency tenant
    eConflict: person('TA', 'TB'),         // stamp A, agency B
    eOrphan: person(null, undefined),      // no tenant anywhere
  }),
  applicant: table({ aB: person('TB', 'TB') }),
  vehicle: table({ vA: person('TA', null) }),
  agency: table({ agA: { tenantId: 'TA' }, agNone: { tenantId: null } }),
  workflow: table({ wA: { tenantId: 'TA' }, wGlobal: { tenantId: null } }),
  complianceAlert: table({
    cOk: { tenantId: 'TA', entityType: 'EMPLOYEE', entityId: 'eA' },
    cBad: { tenantId: 'TB', entityType: 'EMPLOYEE', entityId: 'eA' },
    cLoose: { tenantId: 'TA', entityType: null, entityId: null },
  }),
  document: table({
    dOk: { tenantId: 'TA', entityType: 'EMPLOYEE', entityId: 'eA' },
    dLegacy: { tenantId: null, entityType: 'EMPLOYEE', entityId: 'eA' },
    dConflict: { tenantId: 'TA', entityType: 'EMPLOYEE', entityId: 'eB_missing' },
    dCross: { tenantId: 'TA', entityType: 'APPLICANT', entityId: 'aB' },
    dOwnerConflict: { tenantId: 'TA', entityType: 'EMPLOYEE', entityId: 'eConflict' },
  }),
  attendanceRecord: table({ atOk: { tenantId: 'TA', employeeId: 'eA' }, atBad: { tenantId: 'TB', employeeId: 'eA' } }),
  maintenanceRecord: table({ mOk: { tenantId: null, vehicleId: 'vA' }, mOrphan: { tenantId: 'TA', vehicleId: 'vGone' } }),
};

const status = async (kind, id, d = db) => (await resolveSubject(d, kind, id)).status;

test('no subject and platform kinds are PLATFORM events', async () => {
  assert.equal(await status(null, null), 'PLATFORM');
  assert.equal(await status('EMPLOYEE', null), 'PLATFORM', 'a kind without an id is not a subject');
  for (const k of ['SYSTEM', 'SystemBackup', 'PLATFORM']) assert.equal(await status(k, 'x'), 'PLATFORM', k);
  assert.equal(await status('WORKFLOW', 'wGlobal'), 'PLATFORM', 'a global workflow template');
});

test('resolvable subjects resolve to their owner tenant', async () => {
  const r = async (k, id) => resolveSubject(db, k, id);
  assert.deepEqual(await r('EMPLOYEE', 'eA'), { status: 'RESOLVED', tenantId: 'TA' });
  assert.deepEqual(await r('employee', 'eLegacy'), { status: 'RESOLVED', tenantId: 'TA' }, 'agency tenant of an unstamped person');
  assert.deepEqual(await r('Candidate', 'aB'), { status: 'RESOLVED', tenantId: 'TB' });
  assert.deepEqual(await r('VEHICLE', 'vA'), { status: 'RESOLVED', tenantId: 'TA' });
  assert.deepEqual(await r('AGENCY', 'agA'), { status: 'RESOLVED', tenantId: 'TA' });
  assert.deepEqual(await r('WORKFLOW', 'wA'), { status: 'RESOLVED', tenantId: 'TA' });
  assert.deepEqual(await r('COMPLIANCE_ALERT', 'cOk'), { status: 'RESOLVED', tenantId: 'TA' });
  assert.deepEqual(await r('DOCUMENT', 'dOk'), { status: 'RESOLVED', tenantId: 'TA' });
  assert.deepEqual(await r('DOCUMENT', 'dLegacy'), { status: 'RESOLVED', tenantId: 'TA' }, 'unstamped child: owner tenant');
  assert.deepEqual(await r('ATTENDANCE', 'atOk'), { status: 'RESOLVED', tenantId: 'TA' });
  assert.deepEqual(await r('MAINTENANCE_RECORD', 'mOk'), { status: 'RESOLVED', tenantId: 'TA' });
});

test('missing records and missing owners are distinguished and fail closed', async () => {
  assert.equal(await status('EMPLOYEE', 'nope'), 'MISSING');
  assert.equal(await status('DOCUMENT', 'nope'), 'MISSING');
  assert.equal(await status('WORKFLOW', 'nope'), 'MISSING');
  assert.equal(await status('EMPLOYEE', 'eOrphan'), 'MISSING_OWNER');
  assert.equal(await status('AGENCY', 'agNone'), 'MISSING_OWNER');
  assert.equal(await status('DOCUMENT', 'dConflict'), 'MISSING_OWNER', 'a stamped child whose owner is gone is not trusted');
  assert.equal(await status('MAINTENANCE_RECORD', 'mOrphan'), 'MISSING_OWNER');
  assert.equal(await status('COMPLIANCE_ALERT', 'cLoose'), 'RESOLVED', 'an alert without an owner keeps its own stamp');
});

test('stored tenant vs owner tenant conflicts fail closed', async () => {
  assert.equal(await status('EMPLOYEE', 'eConflict'), 'CONFLICT');
  assert.equal(await status('DOCUMENT', 'dCross'), 'CONFLICT', 'document stamped A on a tenant-B applicant');
  assert.equal(await status('DOCUMENT', 'dOwnerConflict'), 'CONFLICT', 'a conflict of the owner propagates');
  assert.equal(await status('COMPLIANCE_ALERT', 'cBad'), 'CONFLICT');
  assert.equal(await status('ATTENDANCE', 'atBad'), 'CONFLICT');
});

test('lookup failures and unknown kinds are not platform events', async () => {
  const broken = { ...db, employee: { findUnique: async () => { throw new Error('db down'); } } };
  assert.equal(await status('EMPLOYEE', 'eA', broken), 'LOOKUP_FAILED');
  assert.equal(await status('DOCUMENT', 'dOk', broken), 'LOOKUP_FAILED', 'a failing owner lookup propagates');
  assert.equal(await status('INVOICE', 'x'), 'UNSUPPORTED');
});

test('the tenant wrapper yields a tenant only for RESOLVED', async () => {
  assert.equal(await resolveEntityTenant(db, 'EMPLOYEE', 'eA'), 'TA');
  for (const [k, id] of [['EMPLOYEE', 'eConflict'], ['EMPLOYEE', 'nope'], ['INVOICE', 'x'], [null, null], ['DOCUMENT', 'dCross']]) {
    assert.equal(await resolveEntityTenant(db, k, id), null, `${k}/${id}`);
  }
});

// Service level: the audience of a notification whose subject did not
// resolve is empty — no platform recipients and no borrowed fallback tenant —
// while a genuine platform event still reaches the authorised platform
// recipients (positive control, BD-08 unchanged).
test('NotificationsService.resolveAudience fails closed for unresolved subjects', async () => {
  const { NotificationsService } = req(join(BACKEND_DIR, 'dist', 'src', 'notifications', 'notifications.service.js'));
  const calls = [];
  // Phase 7A (BD-07 / BD-08): the event permission is resolved for every
  // recipient (no System Admin role-name shortcut). pa1's role holds
  // documents:read (DOCUMENT_UPLOADED's permission), pa2's does not.
  const rolePerms = { rRead: ['documents:read'], rNone: ['logs:read'] };
  const roleOf = { pa1: 'rRead', pa2: 'rNone' };
  const fake = {
    ...db,
    platformAdmin: { findMany: async () => { calls.push('platformAdmin'); return [{ userId: 'pa1' }, { userId: 'pa2' }]; } },
    user: { findMany: async ({ where }) => { calls.push('user'); return (where?.id?.in ?? []).map((id) => ({ id, roleId: roleOf[id] ?? null, agencyId: null })); } },
    role: { findFirst: async ({ where }) => ({ permissions: (rolePerms[where?.id] ?? []).map((name) => ({ permission: { name } })) }) },
    agencyPermissionOverride: { findMany: async () => [] },
    tenantMembership: { findMany: async () => { calls.push('membership'); return []; } },
  };
  const svc = new NotificationsService(fake, { client: () => fake }, undefined);
  svc.logger = { warn: () => {}, log: () => {}, error: () => {}, debug: () => {} };
  const audience = (relatedEntity, relatedEntityId, extra = {}) => svc.resolveAudience({
    roles: ['System Admin'], eventKey: 'DOCUMENT_UPLOADED', relatedEntity, relatedEntityId, ...extra,
  });

  const platform = await audience(undefined, undefined);
  assert.deepEqual(platform.recipients, ['pa1'], 'positive control: a platform event reaches the platform recipients holding its permission (pa2 lacks documents:read)');

  for (const [k, id] of [['EMPLOYEE', 'eConflict'], ['DOCUMENT', 'nope'], ['EMPLOYEE', 'eOrphan'], ['INVOICE', 'x'], ['DOCUMENT', 'dCross']]) {
    calls.length = 0;
    const r = await audience(k, id, { fallbackTenantId: 'TA', userIds: ['u1'] });
    assert.deepEqual(r, { recipients: [], tenantId: null }, `${k}/${id}`);
    assert.ok(!calls.includes('platformAdmin') && !calls.includes('membership'), `${k}/${id}: no audience lookup at all`);
  }
});
