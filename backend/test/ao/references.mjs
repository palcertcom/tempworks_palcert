import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { AoAccess } = require('../../dist/src/ao/access');
const { parent, references, reserveSnapshot } = require('../../dist/src/ao/references');
// All test writes, including the synthetic outbox rows, are rolled back.
export async function seedParents(tx, local, other) {
  const add = async (delegate, data) => (await tx[delegate].create({ data, select: { id: true } })).id;
  local.permissions = (await tx.permission.findUniqueOrThrow({ where: { name: 'employees:read' } })).id;
  local.job_types = await add('jobType', { name: 'Test job' });
  local.stage_templates = await add('stageTemplate', { name: 'Test step', order: 10001 });
  for (const map of [local, other]) {
    const tenantId = map.tenants,
      userId = map.users,
      employeeId = map.employees;
    const email = 'ref' + tenantId + '@example.invalid';
    const timing = { localDate: '2027-01-15', localTime: '11:00' };
    const date = new Date('2027-01-15T10:00:00Z');
    map.applicants = await add('applicant', {
      firstName: 'Sample',
      lastName: 'Applicant',
      email,
      phone: '000',
      agencyId: 'ag' + tenantId,
      tenantId,
    });
    map.job_ads = await add('jobAd', {
      title: 'Test',
      slug: 'ao-ref-' + tenantId,
      category: 'test',
      description: 'test',
      city: 'test',
      country: 'XX',
      tenantId,
    });
    map.workflows = await add('workflow', { name: 'ao-ref-' + tenantId, tenantId });
    map.workflow_stages = await add('workflowStage', {
      workflowId: map.workflows,
      name: 'Test',
      order: 1,
      tenantId,
    });
    map.candidate_workflow_assignments = await add('candidateWorkflowAssignment', {
      candidateId: map.applicants,
      workflowId: map.workflows,
      tenantId,
    });
    map.candidate_stage_progress = await add('candidateStageProgress', {
      assignmentId: map.candidate_workflow_assignments,
      stageId: map.workflow_stages,
    });
    map.candidate_stage_notes = await add('candidateStageNote', {
      progressId: map.candidate_stage_progress,
      content: 'Test',
    });
    map.employment_contracts ??= await add('employmentContract', { employeeId, tenantId, startDate: date });
    map.profile_notes = await add('profileNote', {
      tenantId,
      ownerType: 'EMPLOYEE',
      ownerId: employeeId,
      text: 'Test',
      createdById: userId,
    });
    map.profile_note_reminders = await add('profileNoteReminder', {
      noteId: map.profile_notes,
      tenantId,
      assigneeId: userId,
      remindAt: date,
      ...timing,
      createdById: userId,
    });
    map.appointments = await add('appointment', {
      tenantId,
      ownerType: 'EMPLOYEE',
      employeeId,
      type: 'MEETING',
      startsAt: date,
      ...timing,
      responsibleUserId: userId,
      createdById: userId,
    });
    map.financial_batches = await add('financialBatch', {
      tenantId,
      actorId: userId,
      idempotencyKey: 'ao-sample-' + tenantId,
      requestHash: 'a'.repeat(64),
      transactionType: 'test',
      transactionDate: date,
      currency: 'EUR',
      amountPerEmployee: 1,
      employeeCount: 1,
      totalAmount: 1,
    });
    map.notification_email_outbox = await add('notificationEmailOutbox', {
      tenantId,
      userId,
      email,
      eventType: 'TEST',
      title: 'Test',
      message: 'Test',
    });
  }
}
export async function testReferences(app, user, ids, raw) {
  const access = app.get(AoAccess);
  await assert.rejects(
    access.run(user, true, 'employees:update', (tx) => tx.user.deleteMany({ where: { id: 'never' } })),
    (e) => e.getStatus?.() === 403,
  );
  await assert.rejects(
    access.run(user, true, 'employees:update', (tx) => tx.$executeRaw`DELETE FROM users WHERE false`),
    (e) => e.getStatus?.() === 403,
  );
  await assert.rejects(
    access.run(user, false, null, (tx) => tx.$executeRaw`UPDATE profile_notes SET text='test' WHERE false`),
    (e) => e.getStatus?.() === 403,
  );
  const counts = { relations: 0, variants: 0, missing: 0, foreign: 0, positive: 0, actions: {} };
  const types = {
    employees: 'EMPLOYEE',
    applicants: 'APPLICANT',
    job_types: 'JOB_TYPE',
    job_ads: 'JOB_AD',
    stage_templates: 'STAGE_TEMPLATE',
    employment_contracts: 'CONTRACT',
    candidate_stage_progress: 'WORKFLOW_PROGRESS',
    profile_note_reminders: 'NOTE_REMINDER',
    appointments: 'APPOINTMENT_REMINDER',
  };
  const local = {
    tenants: 'A',
    users: 'alice',
    employees: ids.A,
    documents: 'doc',
    employment_contracts: ids.contract,
    vehicles: 'car',
    tenant_memberships: 'm-alice',
    roles: 'HR Manager',
    document_types: 'term',
  };
  const other = {
    tenants: 'B',
    users: 'other',
    employees: ids.B,
    documents: 'bad',
    vehicles: 'foreign',
    tenant_memberships: 'm-other',
  };
  const rejected = (e) => e.getStatus?.() === 404;
  const rollback = new Error('end of relationship fixture');
  await assert.rejects(
    raw.$transaction(
      async (tx) => {
        await seedParents(tx, local, other);
        for (const r of references()) {
          counts.relations++;
          counts.actions[r.rule] = (counts.actions[r.rule] ?? 0) + 1;
          for (const t of r.parents) {
            counts.variants++;
            const probe = (id) => parent(tx, user, r.key, id, types[t]);
            await assert.rejects(probe('ffffffff-ffff-4fff-8fff-ffffffffffff'), rejected);
            counts.missing++;
            if (local[t]) {
              await probe(local[t]);
              counts.positive++;
            }
            if (!['roles', 'permissions', 'job_types', 'stage_templates', 'document_types'].includes(t)) {
              assert.ok(other[t], t);
              await assert.rejects(probe(other[t]), rejected);
              counts.foreign++;
            }
          }
        }
        await assert.rejects(parent(tx, user, 'not_in_inventory', 'A'), rejected);
        await assert.rejects(
          parent(tx, user, 'private_profile_notes.ownerType/ownerId', ids.A, 'JOB_AD'),
          rejected,
        );
        await reserveSnapshot(tx, user.tenantId, 'test', 2029, 1);
        throw rollback;
      },
      { timeout: 30000 },
    ),
    (e) => e === rollback,
  );
  assert.equal(counts.positive, counts.variants);
  assert.deepEqual(counts.actions, { RETAIN: 84, CASCADE: 21, 'SET NULL': 15, RESTRICT: 4 });
  assert.equal(counts.variants, 132);
  return counts;
}
