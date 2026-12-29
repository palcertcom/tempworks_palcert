// This is a database qualification harness. The raw native client belongs to
// the temporary fixture exclusively. No application accepts a model or SQL
// from an HTTP client. Always abort the outer transaction and compare data.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writers } from './writers.mjs';
import { seedParents } from './references.mjs';
const require = createRequire(import.meta.url);
const review = require('./writer-review.json');
const { references } = require('../../dist/src/ao/references');
const { writeParents } = require('../../dist/src/ao/write-check');
const { actor } = require('../../dist/src/ao/access');
const { Prisma } = require('@prisma/client');
const contracts = references();
const delegates = new Map(
  Prisma.dmmf.datamodel.models.map((m) => [m.dbName, m.name[0].toLowerCase() + m.name.slice(1)]),
);
const routes = new Set([
  'login',
  'agency-manager',
  'applicant-owner',
  'profile-lock',
  'mute',
  'unmute',
  'logout',
  'stage-delete',
  'attendance',
  'attendance-attachment',
  'procurement',
  'note',
  'batch',
  'visit',
]);
function verify(sites) {
  const labels = new Set();
  assert.equal(sites.length, 195);
  assert.equal(review.length, 195);
  for (const [i, x] of sites.entries()) {
    const { policy, ...prior } = review[i];
    const { id, member, op, table, digest } = x;
    assert.deepEqual({ id, member, op, table, digest }, prior, 'AO writer has drifted: ' + id);
    assert.ok(!labels.has(id) && policy);
    labels.add(id);
  }
}
export function validateReview() {
  const sites = writers().sites.filter((x) => x.relation);
  verify(sites);
  for (const bad of [
    sites.slice(1),
    [...sites, sites[0]],
    sites.map((x, i) => (i === 1 ? sites[0] : x)),
    sites.map((x, i) => (i === 2 ? { ...x, digest: 'different' } : x)),
  ])
    assert.throws(() => verify(bad));
  return review;
}
async function context(tx, ids, u) {
  const a = {
    tenants: 'A',
    users: u.id,
    employees: ids.A,
    documents: 'doc',
    employment_contracts: ids.contract,
    vehicles: 'car',
    tenant_memberships: 'm-' + u.id,
    roles: 'HR Manager',
    document_types: 'term',
  };
  const b = {
    tenants: 'B',
    users: 'other',
    employees: ids.B,
    documents: 'bad',
    vehicles: 'foreign',
    tenant_memberships: 'm-other',
  };
  await seedParents(tx, a, b);
  const date = new Date('2029-07-01T10:00:00Z');
  const ts = { tenantId: 'A' },
    staff = { ...ts, agencyId: 'agA' },
    user = u.id;
  const common = { firstName: 'Test', lastName: 'Write', email: 'w@example.invalid', phone: '000' };
  const file = { fileUrl: 'unavailable', fileSize: 1, mimeType: 'text/plain' };
  const finance = {
    ...ts,
    entityType: 'EMPLOYEE',
    entityId: ids.A,
    transactionDate: date,
    transactionType: 'Cash Advance',
    createdById: user,
    batchId: a.financial_batches,
  };
  const financialRecordId = (await tx.financialRecord.create({ data: finance })).id;
  const userId = (
    await tx.user.create({
      data: {
        firstName: 'Sample',
        lastName: 'Member',
        agencyId: 'agA',
        email: 'member@example.invalid',
        roleId: 'HR Manager',
        passwordHash: 'locked',
      },
    })
  ).id;
  const event = { action: 'CREATED', actorId: user, version: 1 };
  const data = {
    agencies: {
      ...ts,
      country: 'XX',
      name: 'Test agency',
      phone: '000',
      contactPerson: 'Test',
      email: 'agency@example.invalid',
    },
    applicants: { ...staff, ...common, ownerUserId: user },
    employees: {
      ...staff,
      ...common,
      dateOfBirth: new Date('1992-02-03T00:00:00Z'),
      nationality: 'XX',
      addressLine1: 'Lab',
      city: 'Lab',
      country: 'XX',
      postalCode: '00',
      profileLockedBy: user,
      profileLocked: true,
    },
    documents: {
      ...ts,
      ...file,
      name: 'Test',
      documentTypeId: 'term',
      entityType: 'EMPLOYEE',
      entityId: ids.A,
      uploadedById: user,
      notificationsMutedById: user,
      notificationsMutedAt: date,
      notificationsMuteReason: 'lab',
    },
    financial_records: finance,
    appointment_events: { ...event, appointmentId: a.appointments },
    appointments: {
      ...ts,
      ownerType: 'EMPLOYEE',
      employeeId: ids.A,
      type: 'MEETING',
      startsAt: date,
      localDate: '2029-07-01',
      localTime: '12:00',
      responsibleUserId: user,
      createdById: user,
    },
    attendance_records: { ...ts, employeeId: ids.A, date, createdById: user },
    users: {
      firstName: 'Sample',
      lastName: 'User',
      agencyId: 'agA',
      roleId: 'HR Manager',
      email: 'another@example.invalid',
      createdById: user,
      passwordHash: 'locked',
    },
    tenant_memberships: { ...ts, userId },
    employment_contracts: {
      ...ts,
      employeeId: ids.A,
      startDate: date,
      createdById: user,
      documentId: 'doc',
      status: 'ENDED',
      endDate: date,
    },
    document_procurements: {
      ...ts,
      ownerType: 'EMPLOYEE',
      ownerId: ids.A,
      documentTypeId: 'term',
      status: 'REQUESTED',
      createdById: user,
    },
    document_requirement_refs: {
      sourceKind: 'JOB_TYPE',
      sourceId: a.job_types,
      jobTypeId: a.job_types,
      documentTypeId: 'term',
      resolution: 'RESOLVED',
      origin: 'CONFIGURATION',
      createdById: user,
    },
    financial_batches: {
      ...ts,
      actorId: user,
      idempotencyKey: 'write-test',
      requestHash: 'b'.repeat(64),
      transactionType: 'Cash Advance',
      transactionDate: date,
      currency: 'EUR',
      amountPerEmployee: 1,
      employeeCount: 1,
      totalAmount: 1,
    },
    financial_record_deductions: {
      ...ts,
      financialRecordId,
      amount: 1,
      deductionDate: date,
      createdById: user,
    },
    workflows: { ...ts, name: 'Test workflow', createdById: user },
    workflow_stages: { ...ts, workflowId: a.workflows, name: 'Stage', order: 40 },
    workflow_stage_required_docs: { stageId: a.workflow_stages, documentTypeId: 'term' },
    workflow_stage_users: { stageId: a.workflow_stages, userId: user },
    workflow_access_users: { workflowId: a.workflows, userId: user },
    candidate_workflow_assignments: {
      ...ts,
      candidateId: 'sample',
      workflowId: a.workflows,
      assignedById: user,
    },
    employee_stage_approvals: { employeeId: ids.A, stageId: a.workflow_stages, approvedById: user },
    candidate_stage_progress: { assignmentId: a.candidate_workflow_assignments, stageId: a.workflow_stages },
    profile_notes: {
      ...ts,
      ownerType: 'EMPLOYEE',
      ownerId: ids.A,
      text: 'Lab',
      createdById: user,
      originalOwnerType: 'EMPLOYEE',
      originalOwnerId: ids.A,
    },
    candidate_stage_notes: { progressId: a.candidate_stage_progress, content: 'Lab', authorId: user },
    candidate_stage_approvals: { progressId: a.candidate_stage_progress, approvedById: user },
    profile_note_reminder_events: { ...event, reminderId: a.profile_note_reminders },
    profile_note_reminders: {
      ...ts,
      noteId: a.profile_notes,
      assigneeId: user,
      remindAt: date,
      localDate: '2029-07-01',
      localTime: '12:00',
      createdById: user,
    },
    profile_note_attachments: {
      ...file,
      noteId: a.profile_notes,
      fileName: 'test.txt',
      deletedById: user,
      deletedAt: date,
    },
    role_permission_changes: {
      roleId: 'HR Manager',
      roleName: 'HR Manager',
      permissionId: a.permissions,
      permissionName: 'employees:read',
      operation: 'GRANT',
      previousState: 'ABSENT',
      newState: 'GRANTED',
      source: 'FRESH_INSTALL',
      actorId: user,
    },
    reports: { ...ts, name: 'Lab report', dataSource: 'EMPLOYEES', createdById: user },
    membership_roles: { membershipId: 'm-' + user, roleId: 'HR Manager' },
  };
  return { data, a, b };
}

// No direct parent delete is authorized. Exercise a protected parent lock,
// inspect the dependants and prove the original delegate cannot delete it.
// The qualified stage command has its own independent cascade/retention test.
async function deleted(tx, site, a, data) {
  // At least one real dependent exists even for role, type and vehicle
  // cleanup. These inserts are scoped to this site's savepoint.
  if (site.table === 'roles') await tx.rolePermissionChange.create({ data: data.role_permission_changes });
  if (['job_types', 'job_ads', 'document_types'].includes(site.table)) {
    const link = { ...data.document_requirement_refs };
    if (site.table === 'job_ads')
      Object.assign(link, { jobTypeId: null, jobAdId: a.job_ads, sourceKind: 'JOB_AD', sourceId: a.job_ads });
    await tx.documentRequirementRef.create({ data: link });
  }
  if (site.table === 'vehicles')
    await tx.vehicleNotification.create({
      data: {
        id: randomUUID(),
        tenantId: a.tenants,
        vehicleId: a.vehicles,
        recipientUserId: a.users,
        eventCode: 'test',
        title: 'Test',
        message: 'Lab',
        dedupeKey: randomUUID(),
        createdAt: new Date(),
      },
    });
  const table = site.table;
  const incoming = contracts.filter((r) => r.parents.includes(table));
  assert.ok(incoming.length && a[table] && /^[a-z_]+$/.test(table));
  const target = await tx.$queryRawUnsafe(
    'SELECT id FROM "' + table + '" WHERE id::text=$1 FOR UPDATE',
    a[table],
  );
  assert.equal(target.length, 1);
  let linked = 0;
  for (const rule of incoming) {
    const column = rule.col.split('/').at(-1);
    assert.match(rule.child, /^[a-z_]+$/);
    assert.match(column, /^\w+$/);
    const child = await tx.$queryRawUnsafe(
      'SELECT 1 FROM "' + rule.child + '" WHERE "' + column + '"::text=$1 LIMIT 1 FOR SHARE',
      a[table],
    );
    linked += child.length;
  }
  assert.ok(linked > 0, site.id);
  return { outcome: 'direct-delete-blocked', edges: incoming.length, linked };
}
// Pin each tested change to the reviewed method. No catch-all update.
function prepare(site, input, a) {
  const m = site.member,
    t = site.table,
    n = Number(site.id.split(':').at(-1));
  if (m.startsWith('restore')) input.deletedAt = new Date('2029-04-01');
  if (m === 'logout' || m === 'changePassword') input.refreshToken = 'unusable';
  if (m === 'unarchive') input.archivedAt = new Date('2028-01-01');
  if (m === 'unlockUser' || (m === 'authenticate' && n !== 172)) input.failedLoginAttempts = 3;
  if (m === 'approveApplicant' || m === 'approveAgencyUser') input.approvalStatus = 'PENDING_APPROVAL';
  if (m === 'revertVerification') input.status = 'VERIFIED';
  if (m === 'hardDeleteJobType') input.jobTypeId = a.job_types;
  if (m === 'hardDeleteJobAd') input.jobAdId = a.job_ads;
  if (m === 'hardDeleteDocument') input.renewedFromId = 'doc';
  if (m === 'bulkAssignUnassignedToTenant' || (t === 'agencies' && n === 310)) input.tenantId = null;
  if (m === 'bulkAction' && n === 1453) input.tier = 'CANDIDATE';
  if (m === 'convertLeadToCandidate') input.tier = 'LEAD';
  if (m === 'convertToEmployee' && t !== 'applicants') {
    input.entityType = 'APPLICANT';
    input.entityId = a.applicants;
  }
  if (m === 'removeDeduction') input.deductionDate = new Date('2029-04-01');
  if (m === 'grantMembership') input.status = 'SUSPENDED';
  if (t === 'workflows' && [566, 742].includes(n)) input.isDefault = true;
  if (m === 'removeAttachment') {
    input.deletedAt = null;
    input.deletedById = null;
  }
}
function changes(site, row, a) {
  const t = site.table,
    m = site.member,
    n = Number(site.id.split(':').at(-1));
  const date = new Date('2029-07-02T10:00:00Z');
  if (m.startsWith('restore')) return { deletedAt: null };
  if (m === 'deleteNote' && t === 'candidate_stage_notes') return { deletedAt: date };
  if (['deleteNote', 'removeAttachment'].includes(m)) return { deletedAt: date, deletedById: 'admin' };
  if (
    ['remove', 'deleteWorkflow', 'reviewDeleteRequest', 'deleteAttachment'].includes(m) ||
    (m === 'bulkAction' && n === 1527)
  )
    return { deletedAt: date };
  if (m === 'hardDeleteAgency') return { agencyId: null };
  if (m === 'hardDeleteJobType') return { jobTypeId: null };
  if (m === 'hardDeleteJobAd') return { jobAdId: null };
  if (m === 'hardDeleteDocument') return { renewedFromId: null };
  if (['uploadPhoto', 'publicCreate', 'submitMine'].includes(m)) return { photoUrl: 'unavailable' };
  if (m === 'convertToEmployee')
    return t === 'applicants'
      ? { deletedAt: date, convertedToEmployeeId: a.employees }
      : { entityType: 'EMPLOYEE', entityId: a.employees };
  if (['approveAgencyUser', 'approveApplicant', 'rejectApplicant'].includes(m))
    return {
      approvalStatus: m === 'rejectApplicant' ? 'REJECTED' : 'APPROVED',
      approvedById: 'admin',
      approvedAt: date,
    };
  if (m === 'updateStatus' || (m === 'bulkAction' && n === 1430))
    return { status: { applicants: 'SCREENING', employees: 'INACTIVE', financial_records: 'Paid' }[t] };
  if (m === 'syncLicenseNumberFromDrivingLicenseDocument')
    return t === 'employees' ? { licenseNumber: 'test' } : { applicationData: { licenseNumber: 'test' } };
  if (m === 'update' || m === 'updateProfile') {
    const sample = {
      agencies: n === 310 ? { tenantId: 'A' } : { phone: '222' },
      applicants: { firstName: 'Changed' },
      employees: { lastName: 'Changed' },
      users: { firstName: 'Changed' },
      documents: { name: 'Changed' },
      employment_contracts: { notes: 'Changed' },
      financial_records: { description: 'Changed' },
      appointments: { version: 2, updatedById: 'admin' },
      profile_note_reminders: { version: 2, updatedById: 'admin' },
      profile_notes: { text: 'Changed' },
      reports: { name: 'Changed' },
    };
    assert.ok(sample[t]);
    return sample[t];
  }
  if (m === 'complete') return { status: 'COMPLETED', completedById: 'admin', completedAt: date, version: 2 };
  if (m === 'cancel') return { status: 'CANCELLED', cancelledById: 'admin', cancelledAt: date, version: 2 };
  const actions = {
    setManager: { managerId: row.managerId === 'bob' ? 'admin' : 'bob' },
    uploadLogo: { logoUrl: 'unavailable' },
    bulkAssignUnassignedToTenant: { tenantId: 'A' },
    assignOwner: { ownerUserId: 'bob' },
    setCurrentStage: { currentWorkflowStageId: a.stage_templates },
    checkAndAutoCompleteStage: { currentWorkflowStageId: a.stage_templates },
    convertLeadToCandidate: { tier: 'CANDIDATE', candidateConvertedAt: date },
    reassignAgency: { agencyId: 'agC' },
    revalidateConversionInTx: { agencyId: 'agC' },
    bulkAction: n === 1453 ? { tier: 'LEAD' } : { agencyId: 'agC' },
    logout: { refreshToken: null },
    commitSession: { refreshToken: 'unusable', lastLoginAt: date },
    authenticate: n === 172 ? { failedLoginAttempts: 1 } : { failedLoginAttempts: 0, lockedAt: null },
    unlockUser: { failedLoginAttempts: 0, lockedAt: null },
    setTwoFactorEnabled: { twoFactorEnabled: true },
    changePassword: { passwordHash: 'invalid', refreshToken: null },
    resetPassword: { passwordHash: 'invalid', passwordChangedAt: date },
    activateAccount: { status: 'ACTIVE', passwordHash: 'invalid', passwordChangedAt: date },
    updatePreferences: { preferredLanguage: 'ar' },
    setManagerOverride: { allowManagerEdit: true },
    endContract: { endDate: date },
    closeCurrentContract: { endDate: date },
    syncFromDocument: { endDate: date },
    refreshEmployeeContractDates: { contractEndDate: date },
    evaluateEmployeeStatusFromContracts: { status: 'TERMINATED' },
    setProfileLock: { profileLocked: false, profileLockedAt: null, profileLockedBy: null },
    unmuteNotifications: {
      notificationsMutedAt: null,
      notificationsMuteReason: null,
      notificationsMutedById: null,
    },
    muteNotifications: {
      notificationsMutedAt: date,
      notificationsMuteReason: 'Updated',
      notificationsMutedById: 'admin',
    },
    verify: { status: 'VERIFIED', verifiedById: 'admin', verifiedAt: date },
    revertVerification: { status: 'PENDING', verifiedById: null, verifiedAt: null },
    archive: { archivedAt: date, archivedBy: 'admin' },
    unarchive: { archivedAt: null, archivedBy: null },
    renew:
      n === 1776
        ? { archivedAt: date, archivedBy: 'admin' }
        : { notificationsMutedAt: null, notificationsMuteReason: null, notificationsMutedById: null },
    set: { status: 'APPLIED', updatedById: 'admin' },
    addDeduction: { deductionDate: date },
    removeDeduction: { deductionDate: null },
    updateRecord: { notes: 'Changed', updatedById: 'admin' },
    createWorkflow: { isDefault: false },
    updateWorkflow: n === 742 ? { isDefault: false } : { name: 'Changed' },
    archiveWorkflow: { status: 'ARCHIVED' },
    updateStage: { name: 'Changed' },
    reorderStages: { order: n === 1069 ? 45 : 2 },
    assignCandidate: { status: 'WITHDRAWN', completedAt: date },
    advanceToStage: { status: 'COMPLETED', completedAt: date },
    updateProgress: { status: 'COMPLETED', completedAt: date },
    toggleProgressFlag: { flagged: true },
    submitApproval: { notes: 'Changed' },
    setVisibility: { visibility: 'PUBLIC_IN_TENANT' },
    shareWithUser: { visibility: 'SHARED' },
    grantMembership: { status: 'ACTIVE', joinedAt: date },
    revokeMembership: { status: 'REMOVED' },
  };
  assert.ok(Object.hasOwn(actions, m), 'Missing scalar change ' + site.id);
  return actions[m];
}
async function probe(tx, u, site, fixture) {
  const { a, b, data } = fixture;
  const table = site.table;
  if (site.op.startsWith('delete')) return deleted(tx, site, a, data);
  const db = tx[delegates.get(table)],
    input = { ...data[table] };
  assert.ok(db && data[table], 'no data ' + table);
  const updating = site.op.startsWith('update');
  let existing = null;
  if (updating) {
    prepare(site, input, a);
    const saved =
      table === 'agencies' && site.member === 'setManager' ? { id: 'agA' } : await db.create({ data: input });
    assert.match(table, /^[a-z_]+$/);
    const rows = await tx.$queryRawUnsafe(
      'SELECT id FROM "' + table + '" WHERE id::text=$1 FOR UPDATE',
      saved.id,
    );
    assert.equal(rows.length, 1);
    existing = await db.findUniqueOrThrow({ where: { id: saved.id } });
  }
  const change = updating ? changes(site, existing, a) : input;
  const row = { ...existing, ...change };
  // Never give invalid parent values to the DB. Force an application refusal.
  const rules = contracts.filter((r) => r.child === table);
  const affected = rules.filter((r) => row[r.col.split('/').at(-1)] != null);
  const invalidFields = [];
  for (const rule of affected.length ? affected : [rules[0]]) {
    const field = rule.col.split('/').at(-1);
    const bad = rule.actor ? 'other' : (b[rule.parents[0]] ?? 'ffffffff-ffff-4fff-8fff-ffffffffffff');
    await assert.rejects(
      writeParents(tx, u, table, { ...row, [field]: bad }, { ...change, [field]: bad }),
      (e) => [403, 404, 409].includes(e.getStatus?.()),
      site.id + ' ' + field,
    );
    invalidFields.push(field);
  }
  if (row.tenantId)
    await assert.rejects(
      writeParents(tx, u, table, { ...row, tenantId: 'B' }, change),
      (e) => e.getStatus?.() === 404,
    );
  await writeParents(tx, u, table, row, change);
  // Synthetic membership under locks. Action-specific permissions are
  // exercised only by actual controller tests, not inferred from this loop.
  await actor(tx, u, undefined, ['System Admin']);
  if (updating) {
    const result = await db[site.op]({ where: { id: existing.id }, data: change });
    if (site.op === 'updateMany') assert.equal(result.count, 1);
    const after = await db.findUniqueOrThrow({ where: { id: existing.id } });
    for (const [k, v] of Object.entries(change)) assert.deepEqual(after[k], v);
    assert.ok(Object.keys(change).some((k) => String(existing[k]) !== String(after[k])));
  } else if (site.op === 'upsert') {
    const where =
      table === 'attendance_records'
        ? { employeeId_date: { employeeId: input.employeeId, date: input.date } }
        : { employeeId_stageId: { employeeId: input.employeeId, stageId: input.stageId } };
    const once = await db.upsert({ where, create: input, update: { notes: 'second' } });
    const twice = await db.upsert({ where, create: input, update: { notes: 'second' } });
    assert.equal(twice.id, once.id);
    assert.equal(twice.notes, 'second');
  } else if (site.op === 'createMany') {
    const out = await db.createMany({ data: [input] });
    assert.equal(out.count, 1);
  } else {
    assert.equal(site.op, 'create');
    const out = await db.create({ data: input });
    assert.ok(out);
  }
  return { outcome: 'native-rollback', invalidFields, fields: Object.keys(change).sort() };
}
export async function writeMatrix(raw, u, ids, capture, access) {
  const list = validateReview();
  const start = await capture(),
    cases = [];
  const stop = new Error('intentional matrix rollback');
  const native = require('../../dist/src/ao/client').withMemberships(raw);
  await assert.rejects(
    native.$transaction(
      async (tx) => {
        const fixture = await context(tx, ids, u);
        for (const site of list) {
          await tx.$executeRawUnsafe('SAVEPOINT ao_site');
          try {
            const observed = await probe(tx, u, site, fixture);
            cases.push({
              id: site.id,
              policy: site.policy,
              operation: site.op,
              routeFamily: routes.has(site.policy),
              ...observed,
            });
          } catch (error) {
            console.error(
              'write matrix',
              site.id,
              site.member,
              error.code ?? error.name,
              error.message.slice(0, 300),
            );
            throw error;
          }
          await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT ao_site');
          await tx.$executeRawUnsafe('RELEASE SAVEPOINT ao_site');
        }
        throw stop;
      },
      { timeout: 120000, isolationLevel: 'ReadCommitted' },
    ),
    (e) => e === stop,
  );
  assert.deepEqual(await capture(), start);
  // Every original unscoped delegate is rejected by the live application
  // client even inside a valid leased transaction. No bogus write may reach PG.
  await access.run(u, true, 'employees:update', async (tx) => {
    const { namedWrite } = require('../../dist/src/ao/client');
    const nothing = () => tx.$executeRaw`UPDATE employees SET "updatedAt"=clock_timestamp() WHERE FALSE`;
    const forbidden = (e) => e.getStatus?.() === 403 && e.message === 'AO_WRITE_NOT_ADMITTED';
    await assert.rejects(async () => await nothing(), forbidden);
    await assert.rejects(namedWrite('users', nothing), forbidden);
    await namedWrite('employees', async () => {
      assert.equal(await nothing(), 0);
      await assert.rejects(async () => await nothing(), forbidden);
      return 0;
    });
    for (const site of list) {
      const delegate = tx[delegates.get(site.table)];
      const args = site.op.startsWith('create')
        ? { data: {} }
        : site.op.startsWith('delete')
          ? { where: { id: 'not-real' } }
          : site.op === 'upsert'
            ? { where: { id: 'not-real' }, create: {}, update: {} }
            : { where: { id: 'not-real' }, data: {} };
      await assert.rejects(
        async () => await delegate[site.op](args),
        (e) => e.getStatus?.() === 403 && e.message === 'AO_WRITE_NOT_ADMITTED',
        site.id,
      );
    }
  });
  assert.deepEqual(await capture(), start);
  assert.equal(cases.filter((x) => x.outcome === 'native-rollback').length, 175);
  return {
    reviewed: list.length,
    refusedTickets: 3,
    invalidReferences: cases.reduce((n, x) => n + (x.invalidFields?.length ?? 0), 0),
    driftRefusals: 4,
    directRefusals: list.length,
    unchanged: true,
    cases,
  };
}
