import { createRequire, SourceMap } from 'node:module';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { inside } from './service-context.mjs';
import { seedParents } from './references.mjs';
const require = createRequire(import.meta.url);
const { PrismaPg } = require('@prisma/adapter-pg');
const load = (name) => require('../../dist/src/' + name);
const { withRequestContext } = load('saas/context/als');
const { withMemberships } = load('ao/client');
const { actor } = load('ao/access');
const { AoAdmission } = load('ao/admission');
const review = require('./writer-review.json');
const models = new Map(
  require('@prisma/client').Prisma.dmmf.datamodel.models.map((m) => [
    m.name[0].toLowerCase() + m.name.slice(1),
    m.dbName ?? m.name,
  ]),
);
const maps = new Map();
function siteOf(stack, op) {
  for (const m of stack.matchAll(/\/dist\/src\/([\w/-]+(?:\.[\w-]+)*)\.js:(\d+):(\d+)/g)) {
    const [, file, line, col] = m;
    if (!review.some((x) => x.id.startsWith(file + ':'))) continue;
    if (!maps.has(file))
      maps.set(file, new SourceMap(JSON.parse(readFileSync('dist/src/' + file + '.js.map', 'utf8'))));
    const loc = maps.get(file).findEntry(+line - 1, +col - 1);
    return (
      review.find((x) => x.id === file + ':' + (loc.originalLine + 1) && x.op === op)?.id ??
      file + ':' + (loc.originalLine + 1) + '?'
    );
  }
}
function traced(tx, seen) {
  let audit = -1n;
  const view = new Proxy(
    {},
    {
      get(_, k) {
        if (k === '$transaction') return (cb) => (typeof cb === 'function' ? cb(exposed) : Promise.all(cb));
        const target = tx[k];
        if (typeof target === 'function') return target.bind(tx);
        if (!target || typeof target !== 'object' || typeof k !== 'string' || k.startsWith('$'))
          return target;
        return new Proxy(target, {
          get(obj, op) {
            const fn = obj[op];
            if (typeof fn !== 'function') return fn;
            if (
              !['create', 'createMany', 'update', 'updateMany', 'upsert', 'delete', 'deleteMany'].includes(op)
            )
              return fn.bind(obj);
            return async (...args) => {
              const site = siteOf(new Error().stack, op);
              // Use explicit synthetic audit keys so nextval cannot escape a rollback.
              if (k === 'platformAuditLog' && op === 'create')
                args[0] = { ...args[0], data: { ...args[0].data, id: audit-- } };
              const result = await fn.apply(obj, args);
              if (site) seen.push({ site, model: k, op, rows: op.endsWith('Many') ? result.count : 1 });
              return result;
            };
          },
        });
      },
    },
  );
  const exposed = load('ao/legacy-fields').projectFields(view);
  return exposed;
}
const noMail = new Proxy({}, { get: () => async () => undefined });
const storage = {
  uploadFile: async () => ({ url: 'fixture/key', key: 'fixture/key', size: 10 }),
  deleteFile: async () => {},
  deleteByUrl: async () => {},
  getSignedUrl: async () => '/unavailable',
};
function services(app) {
  const service = (path, name) => {
    const instance = app.get(load(path + '.service')[name], { strict: false });
    const copy = Object.create(instance);
    for (const key of ['notifications', 'email', 'emailService', 'storage', 'mailer'])
      if (key in instance) Object.defineProperty(copy, key, { value: key === 'storage' ? storage : noMail });
    return copy;
  };
  return {
    ag: service('agencies/agencies', 'AgenciesService'),
    ap: service('applicants/applicants', 'ApplicantsService'),
    em: service('employees/employees', 'EmployeesService'),
    wf: service('pipeline/pipeline', 'WorkflowService'),
    us: service('users/users', 'UsersService'),
    ro: service('roles/roles', 'RolesService'),
    te: service('tenants/tenants', 'TenantsService'),
    doctors: service('documents/documents', 'DocumentsService'),
    co: service('contracts/contracts', 'ContractsService'),
    fi: service('finance/finance', 'FinanceService'),
    rp: service('reports/reports', 'ReportsService'),
    re: service('recycle-bin/restore', 'RestoreService'),
    at: service('appointments/appointments', 'AppointmentsService'),
    nr: service('profile-notes/note-reminders', 'NoteRemindersService'),
    nt: service('profile-notes/profile-notes', 'ProfileNotesService'),
    au: service('auth/auth', 'AuthService'),
    dr: service('application-drafts/application-drafts', 'ApplicationDraftsService'),
  };
}
export async function exerciseServices(app, Client, url, u, ids, capture, cleanUrl, cases) {
  const target = new URL(url);
  assert.ok(target.hostname === '127.0.0.1' && /^\/ao_lab_(16|18)$/.test(target.pathname));
  const initial = await capture(),
    lease = app.get(AoAdmission);
  const db = withMemberships(
    new Client({
      adapter: new PrismaPg({
        connectionString: url,
        application_name: 'tw:one:pool',
        options: '-c timezone=UTC',
      }),
    }),
  );
  const stop = new Error('rollback services');
  const output = [];
  try {
    await db.$transaction(
      async (tx) => {
        await lease.guard(tx, true);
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
        await seedParents(
          new Proxy(
            {},
            {
              get: (_, key) =>
                key === 'notificationEmailOutbox'
                  ? {
                      create: async ({ data }) =>
                        (
                          await tx.$queryRaw`INSERT INTO notification_email_outbox("tenantId","userId",email,"eventType",title,message) VALUES(${data.tenantId},${data.userId},${data.email},'TEST','test','test') RETURNING id`
                        )[0],
                    }
                  : key === 'workflowStage'
                    ? {
                        create: async ({ data, select }) => {
                          const { tenantId, ...other } = data;
                          const row = await tx.workflowStage.create({ data: other, select });
                          await tx.$executeRaw`UPDATE workflow_stages SET "tenantId"=${tenantId} WHERE id=${row.id}`;
                          return row;
                        },
                      }
                    : tx[key],
            },
          ),
          a,
          b,
        );
        const svc = services(app),
          ctx = {
            requestId: randomUUID(),
            tenant: { id: 'A', slug: 'test-a', name: 'Test', region: 'EU', status: 'ACTIVE' },
            user: {
              id: u.id,
              email: u.email,
              membershipId: u.membershipId,
              permissions: [],
              agencyIds: ['agA'],
              platformAdmin: false,
            },
          };
        for (const permission of [
          'roles:create',
          'roles:update',
          'users:create',
          'users:delete',
          'users:update',
          'tenants:manage-members',
          'recycle-bin:restore',
          'recycle-bin:delete',
          'documents:create',
          'documents:delete',
          'documents:revert-verification',
          'workflow:create',
          'employees:create',
          'applicants:create',
          'applicants:convert',
          'applicants:delete',
          'applicants:approve',
          'finance:create',
          'finance:delete',
          'finance:update',
        ]) {
          const [module, action] = permission.split(':');
          const item = await tx.permission.upsert({
            where: { name: permission },
            create: { name: permission, module, action },
            update: {},
          });
          // The HTTP fixtures may already hold this grant. Never duplicate a role/permission pair.
          if (!(await tx.rolePermission.findFirst({ where: { roleId: u.roleId, permissionId: item.id } })))
            await tx.rolePermission.create({ data: { roleId: u.roleId, permissionId: item.id } });
        }
        const run = async (name, fn) => {
          const seen = [];
          await tx.$executeRawUnsafe('SAVEPOINT probe');
          try {
            if (['agency.transfer', 'agency.backfill', 'app.agency', 'app.employee'].includes(name))
              await tx.platformAdmin.create({ data: { userId: u.id, level: 'SUPER' } });
            await actor(tx, u, undefined, ['System Admin']);
            const view = traced(tx, seen);
            const { WorkflowPrincipalInterceptor } = load('pipeline/workflow-access.policy');
            const { lastValueFrom, defer } = require('rxjs');
            await withRequestContext(ctx, () =>
              inside(view, () =>
                lastValueFrom(
                  new WorkflowPrincipalInterceptor().intercept(
                    { switchToHttp: () => ({ getRequest: () => ({ user: u }) }) },
                    { handle: () => defer(() => fn(view)) },
                  ),
                ),
              ),
            );
            await tx.$queryRaw`SELECT 1 AS ok`;
            output.push({ name, seen });
          } catch (e) {
            throw new Error('AO_SERVICE_FAILED ' + name + ' ' + (e.code ?? e.getStatus?.() ?? e.name), {
              cause: e,
            });
          } finally {
            await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT probe');
            await tx.$executeRawUnsafe('RELEASE SAVEPOINT probe');
          }
        };
        await scenarios({ app, svc, tx, run, a, u, ids });
        await lease.guard(tx, true);
        throw stop;
      },
      { timeout: 150000, isolationLevel: 'ReadCommitted' },
    );
  } catch (e) {
    if (e !== stop) throw e;
  } finally {
    await db.$disconnect();
  }
  assert.deepEqual(await capture(), initial);
  output.push(await qualifyCleanup(app, Client, cleanUrl));
  assert.deepEqual(await capture(), initial);
  const expected = cases
    .filter((x) => !x.routeFamily)
    .map((x) => x.id)
    .sort();
  assert.equal(expected.length, 172);
  const covered = new Map();
  const denials = [];
  for (const { name, seen } of output) {
    if (name.startsWith('deny.')) {
      assert.deepEqual(seen, [], name);
      denials.push(name);
      continue;
    }
    let positive = 0;
    for (const { site, model, op, rows } of seen) {
      if (site.endsWith('?') || rows === 0) continue;
      const entry = review.find((x) => x.id === site);
      assert.equal(entry?.op, op, site);
      assert.equal(entry.table, models.get(model), site);
      assert.ok(Number.isInteger(rows) && rows > 0);
      positive++;
      if (expected.includes(site) && !covered.has(site))
        covered.set(site, { site, scenario: name, table: entry.table, op, rows });
    }
    assert.ok(positive, name);
  }
  assert.deepEqual([...covered.keys()].sort(), expected);
  return {
    qualified: covered.size,
    positiveScenarios: output.length - denials.length,
    denials,
    rolledBack: true,
    cases: expected.map((site) => covered.get(site)),
  };
}
async function scenarios({ app, svc, tx, run, a, u, ids }) {
  const { ag, ap, em, wf, us, ro, te, doctors: doc, co, fi, rp, re, at, nr, nt, au, dr } = svc;
  const me = u.id,
    tenant = 'A',
    agency = 'agA',
    e = ids.A,
    p = a.applicants,
    w = a.workflows,
    stage = a.workflow_stages,
    progress = a.candidate_stage_progress,
    assignment = a.candidate_workflow_assignments;
  await tx.candidateStageNote.update({ where: { id: a.candidate_stage_notes }, data: { authorId: me } });
  await tx.applicant.update({
    where: { id: p },
    data: {
      tier: 'CANDIDATE',
      candidateNumber: 'C-A',
      nationality: 'DE',
      dateOfBirth: new Date('1990-01-02'),
    },
  });
  await tx.workflow.update({ where: { id: w }, data: { isDefault: true } });
  const next = (
    await tx.workflowStage.create({ data: { name: 'Final', order: 2, workflowId: w, isFinal: true } })
  ).id;
  const approver = async () => {
    await tx.workflowStage.update({ where: { id: stage }, data: { requiresApproval: true } });
    await tx.workflowStageUser.create({ data: { userId: me, stageId: stage, role: 'APPROVER' } });
  };
  const file = {
    buffer: Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'),
    mimetype: 'image/png',
    size: 16,
    originalname: 'test.png',
    fieldname: 'file',
  };
  const person = {
    firstName: 'Lab',
    lastName: 'Case',
    email: 'example@example.invalid',
    phone: '12345678',
    agencyId: agency,
  };
  const employee = {
    ...person,
    emergencyContact: 'Case',
    emergencyPhone: '111222333',
    dateOfBirth: '1990-01-02',
    nationality: 'DE',
    country: 'DE',
    addressLine1: 'Test',
    city: 'City',
    postalCode: '11111',
  };
  const agencyData = {
    name: 'Lab',
    email: 'lab@example.invalid',
    phone: '12345678',
    country: 'DE',
    contactPerson: 'Test',
  };
  const d = new Date('2029-10-03T10:00:00Z');
  await run('agency.create', () => ag.create(agencyData, me, u.role, tenant));
  await run('agency.update', () => ag.update('agC', { name: 'Changed' }, me, u));
  await run('agency.logo', () => ag.uploadLogo('agC', file, me));
  await run('agency.remove', () => ag.remove('agC', me));
  await run('employee.create', () => em.create(employee, me, u));
  await run('employee.update', () => em.update(e, { lastName: 'Changed' }, me, u));
  await run('employee.status', () => em.updateStatus(e, 'INACTIVE', me, u));
  await run('employee.photo', () => em.uploadPhoto(e, file));
  await run('employee.remove', () => em.remove(e, me, u));
  await run('app.create', () => ap.create(person, me, u));
  await run('app.update', () => ap.update(p, { firstName: 'Changed' }, me, u));
  await run('app.photo', () => ap.uploadPhoto(p, file));
  await run('app.status', () => ap.updateStatus(p, 'SCREENING', me, u));
  await run('app.remove', () => ap.remove(p, me, u));
  await run('app.submit', () => ap.publicSubmit(person));
  await run('app.stage', () => ap.setCurrentStage(p, a.stage_templates, me));
  await run('app.approve', async () => {
    await tx.applicant.update({ where: { id: p }, data: { approvalStatus: 'PENDING_APPROVAL' } });
    return ap.approveApplicant(p, me);
  });
  await run('app.reject', () => ap.rejectApplicant(p, 'Test rejection', me));
  await run('app.convert', async () => {
    await tx.applicant.update({ where: { id: p }, data: { tier: 'LEAD', candidateNumber: null } });
    return ap.convertLeadToCandidate(p, { agencyId: agency }, me);
  });
  await run('app.agency', () =>
    ap.reassignAgency(p, { agencyId: 'agC' }, me, { ...u, agencyIsSystem: true, platformLevel: 'SUPER' }),
  );
  for (const [action, value] of Object.entries({
    STATUS_CHANGE: 'SCREENING',
    TIER_CHANGE: 'LEAD',
    ASSIGN_AGENCY: 'agC',
    DELETE: null,
  }))
    await run('app.' + action, () => ap.bulkAction({ ids: [p], action, value, agencyId: 'agC' }, me, u));
  await run('workflow.create', () => wf.createWorkflow({ name: 'New', isDefault: true }, me, tenant));
  await run('workflow.copy', async () => {
    await approver();
    await tx.workflowStageRequiredDoc.create({ data: { stageId: stage, documentTypeId: 'term' } });
    await tx.workflowAccessUser.create({ data: { workflowId: w, userId: me } });
    return wf.copyWorkflow(w, { name: 'Clone' }, me, tenant);
  });
  await run('workflow.update', async () => {
    await tx.workflow.create({ data: { name: 'Default', isDefault: true, tenantId: tenant } });
    return wf.updateWorkflow(w, { name: 'Changed', isDefault: true }, me);
  });
  await run('workflow.archive', () => wf.archiveWorkflow(w, me));
  await run('workflow.delete', () => wf.deleteWorkflow(w, me));
  await run('workflow.access', () => wf.addAccessUser(w, 'bob', me));
  await run('workflow.add', () => wf.addStage(w, { name: 'Added', order: 2 }, me));
  await run('workflow.stage', () =>
    wf.updateStage(stage, { name: 'Changed', assignedUserIds: ['bob'], requiredDocTypeIds: ['term'] }, me),
  );
  await run('workflow.order', () => wf.reorderStages(w, [next, stage]));
  await run('workflow.assign', async () => {
    const x = await tx.workflow.create({ data: { name: 'Other', tenantId: tenant } });
    await tx.workflowStage.create({ data: { name: 'First', order: 1, workflowId: x.id } });
    return wf.assignCandidate({ workflowId: x.id, candidateId: p }, me, u);
  });
  await run('workflow.approve', async () => {
    await approver();
    await tx.employeeWorkflowAssignment.updateMany({
      where: { employeeId: e },
      data: { workflowId: w, currentStageId: stage },
    });
    return wf.approveEmployeeStage(e, stage, me, 'Approved');
  });
  await run('workflow.advance', () => wf.advanceToStage(assignment, next, me));
  await run('workflow.progress', async () => {
    await tx.workflowStage.update({ where: { id: stage }, data: { isFinal: true } });
    return wf.updateProgress(progress, { status: 'COMPLETED' }, me);
  });
  await run('workflow.note', async () => {
    const note = await wf.addNote(progress, { content: 'Test', isPrivate: false }, me, u);
    assert.equal(note.isPrivate, false);
    assert.equal((await tx.profileNote.findUniqueOrThrow({ where: { id: note.id } })).text, 'Test');
  });
  await run('deny.privateCreate', async () => {
    await assert.rejects(
      wf.addNote(progress, { content: 'Private', isPrivate: true }, me, u),
      (err) => err.message === 'AO_SIDE_TABLE_REQUIRED',
    );
  });
  await run('workflow.flag', () => wf.toggleProgressFlag(progress, true, 'Reason', me));
  await run('workflow.decision', async () => {
    await approver();
    await wf.submitApproval(progress, { decision: 'APPROVED' }, me);
    return wf.submitApproval(progress, { decision: 'REJECTED', notes: 'Test' }, me);
  });
  const docUser = load('documents/document-access.policy').documentPrincipal(u);
  const baseRecord = {
    tenantId: tenant,
    entityId: e,
    entityType: 'EMPLOYEE',
    transactionType: 'Cash Advance',
    transactionDate: d,
    createdById: me,
    companyDisbursedAmount: 120,
    currency: 'EUR',
  };
  const financial = (await tx.financialRecord.create({ data: baseRecord })).id;
  const report = (
    await tx.report.create({
      data: { name: 'Fixture', dataSource: 'EMPLOYEES', tenantId: tenant, createdById: me },
    })
  ).id;
  const role = (await tx.role.create({ data: { name: 'Test Role' } })).id;
  const other = (
    await tx.user.create({
      data: { ...person, email: 'other2@example.invalid', roleId: 'Read Only', passwordHash: 'locked' },
    })
  ).id;
  const extra = (await tx.agency.create({ data: { ...agencyData, email: 'unassigned@example.invalid' } })).id;
  const beforeDelete = { deletedAt: d, deletedBy: me };
  await run('agency.backfill', () => ag.bulkAssignUnassignedToTenant(tenant, me));
  await run('agency.transfer', () => ag.update(extra, { tenantId: tenant }, me, u));
  await run('app.employee', async () => {
    await tx.financialRecord.update({
      where: { id: financial },
      data: { entityType: 'APPLICANT', entityId: p },
    });
    await tx.document.update({ where: { id: 'doc' }, data: { entityType: 'APPLICANT', entityId: p } });
    await ap.convertToEmployee(
      p,
      employee,
      me,
      { ...u, agencyIsSystem: true, platformLevel: 'SUPER' },
      { agencyOverride: 'agC' },
    );
    const row = await tx.applicant.findUniqueOrThrow({ where: { id: p } });
    assert.ok(row.convertedToEmployeeId);
    for (const child of [
      await tx.document.findUniqueOrThrow({ where: { id: 'doc' } }),
      await tx.financialRecord.findUniqueOrThrow({ where: { id: financial } }),
    ]) {
      assert.equal(child.entityType, 'EMPLOYEE');
      assert.equal(child.entityId, row.convertedToEmployeeId);
    }
  });
  await run('workflow.deleteNote', async () => {
    await tx.profileNote.create({
      data: {
        ownerType: 'CANDIDATE',
        ownerId: p,
        tenantId: tenant,
        text: 'Copied',
        sourceStageNoteId: a.candidate_stage_notes,
        createdById: me,
      },
    });
    return wf.deleteNote(a.candidate_stage_notes, me, u);
  });
  await run('workflow.remove', async () => {
    await wf.removeCandidateAssignment(p, assignment, me);
    const note = await tx.profileNote.findUniqueOrThrow({
      where: { sourceStageNoteId: a.candidate_stage_notes },
    });
    assert.equal(note.text, 'Test');
    assert.equal(note.tenantId, tenant);
    assert.equal(note.createdById, me);
  });
  for (const [key, service, item] of [
    ['appointment', at, a.appointments],
    ['reminder', nr, a.profile_note_reminders],
  ]) {
    for (const action of ['update', 'complete', 'cancel'])
      await run(key + '.' + action, () =>
        service[action](
          item,
          {
            version: 1,
            date: '2029-04-17',
            time: '13:00',
            notes: 'New',
            reason: 'Changed',
            message: 'Follow up',
          },
          u,
        ),
      );
  }
  await run('note.create', () =>
    nr.create(a.profile_notes, { date: '2029-08-01', time: '12:00', assigneeId: me }, u),
  );
  await run('note.file', () => nt.addAttachment(a.profile_notes, file, u));
  await run('note.remove', async () => {
    const f = await tx.profileNoteAttachment.create({
      data: {
        noteId: a.profile_notes,
        fileName: 'test.png',
        fileSize: 4,
        fileUrl: 'fixture/key',
        mimeType: 'image/png',
      },
    });
    await nt.removeAttachment(f.id, u);
  });
  await run('finance.create', () =>
    fi.create({ ...baseRecord, transactionDate: '2029-10-03' }, me, tenant, u),
  );
  await run('finance.update', () => fi.update(financial, { description: 'Changed' }, me, u));
  await run('finance.remove', () => fi.remove(financial, me, u));
  await run('finance.status', () => fi.updateStatus(financial, { status: 'Paid' }, me, u));
  await run('finance.deduct', () =>
    fi.addDeduction(financial, { amount: 20, deductionDate: '2029-10-04' }, me, u),
  );
  await run('finance.reverse', async () => {
    const x = await tx.financialRecordDeduction.create({
      data: { tenantId: tenant, financialRecordId: financial, amount: 1, deductionDate: d, createdById: me },
    });
    await fi.removeDeduction(x.id, me, u);
  });
  await run('users.create', () =>
    us.create({ ...person, roleId: 'Read Only', password: randomUUID() + 'aA!' }, u),
  );
  await run('users.update', () => us.update('bob', { firstName: 'Changed' }, u));
  await run('users.profile', () => us.updateProfile(me, { firstName: 'Changed' }, me));
  await run('users.preferences', () => us.updatePreferences(me, { preferredLanguage: 'ar' }, me));
  await run('users.photo', () => us.uploadPhoto(me, file, me));
  await run('users.unlock', () => us.unlockUser('bob', me));
  await run('users.remove', () => us.remove('bob', u));
  await run('users.approve', async () => {
    await tx.user.update({ where: { id: 'bob' }, data: { approvalStatus: 'PENDING_APPROVAL' } });
    await us.approveAgencyUser('bob', me);
  });
  await run('users.override', () => us.setManagerOverride('bob', { allowManagerView: false }, me));
  await run('roles.create', () => ro.create({ name: 'Test role 2', permissionIds: [a.permissions] }, me, u));
  await run('roles.update', () => ro.update(role, { permissionIds: [a.permissions] }, me, u));
  await run('tenant.add', () => te.grantMembership(tenant, other, u));
  await run('tenant.active', async () => {
    await tx.tenantMembership.update({ where: { id: 'm-bob' }, data: { status: 'SUSPENDED' } });
    return te.grantMembership(tenant, 'bob', u);
  });
  await run('tenant.revoke', () => te.revokeMembership(tenant, 'bob', u));
  await run('tenant.role', () => te.setMembershipRole(tenant, 'bob', 'Read Only', u));
  await run('auth.2fa', () => au.setTwoFactorEnabled('bob', true));
  await run('report.create', () =>
    rp.create(
      {
        name: 'Staff',
        dataSource: 'EMPLOYEES',
        columns: [{ columnName: 'firstName', displayName: 'Name', position: 1 }],
      },
      me,
      u,
    ),
  );
  await run('report.update', () =>
    rp.update(
      report,
      { name: 'Changed', columns: [{ columnName: 'firstName', displayName: 'Name', position: 1 }] },
      u,
    ),
  );
  await run('report.remove', () => rp.remove(report, u));
  await run('report.share', () => rp.shareWithUser(report, { userId: 'bob' }, u));
  await run('report.visibility', () => rp.setVisibility(report, 'PUBLIC_IN_TENANT', u));
  for (const [type, key, id] of [
    ['Employee', 'employee', e],
    ['Applicant', 'applicant', p],
    ['User', 'user', 'bob'],
    ['Agency', 'agency', 'agC'],
    ['Document', 'document', 'doc'],
    ['FinancialRecord', 'financialRecord', financial],
    ['Report', 'report', report],
  ]) {
    await run('restore.' + type, async () => {
      await tx[key].update({ where: { id }, data: beforeDelete });
      if (['Employee', 'Applicant'].includes(type)) {
        const data = { ...beforeDelete, entityType: type.toUpperCase(), entityId: id };
        await tx.document.update({ where: { id: 'doc' }, data });
        await tx.financialRecord.update({ where: { id: financial }, data });
      }
      await re['restore' + type](id, key === 'document' ? docUser : me, true);
      assert.equal((await tx[key].findUnique({ where: { id } })).deletedAt, null);
    });
  }
  const contract = ids.contract;
  await run('deny.directLink', async (view) => {
    await assert.rejects(
      view.employmentContract.update({ where: { id: contract }, data: { terminationDocumentId: 'bad' } }),
      (err) => err.message === 'AO_SIDE_TABLE_REQUIRED',
    );
  });
  await run('deny.foreign', async () => {
    await assert.rejects(hdForeign(), (err) => err.getStatus?.() === 404);
  });
  async function hdForeign() {
    return app
      .get(load('recycle-bin/hard-delete.service').HardDeleteService)
      .execute('EMPLOYEE', ids.B, docUser);
  }

  await run('contract.create', () =>
    co.create(e, { startDate: '2029-10-01', endDate: '2029-10-10' }, docUser),
  );
  await run('contract.end', () => co.endContract(e, contract, { endDate: '2029-10-01' }, null, docUser));
  await run('contract.update', async () => {
    // Existing AO link must survive an ordinary contract edit. This is a
    // fixture insert, deliberately outside the traced application delegate.
    assert.equal(
      await tx.$executeRaw`INSERT INTO employment_contract_termination_links
      ("contractId","documentId","linkedById","linkedAt","tenantId","documentTypeNameSnapshot","documentCreatedAtSnapshot")
      SELECT ${contract}::uuid,d.id,${me},now(),${tenant},t.name,d."createdAt" FROM documents d
      JOIN document_types t ON t.id=d."documentTypeId" WHERE d.id='doc'`,
      1,
    );
    const result = await co.update(e, contract, { notes: 'Changed' }, docUser);
    assert.equal(result.notes, 'Changed');
    assert.equal(result.terminationDocumentId, 'doc');
    assert.equal(result.terminationDocument.id, 'doc');
    assert.equal(result.terminationDocumentLinkStatus, 'OK');
    assert.ok(!('fileUrl' in result.terminationDocument));
  });
  await run('contract.remove', () => co.remove(e, contract, docUser));
  await run('contract.close', () => co.closeCurrentContract(e, d, me));
  await run('contract.sync', async () => {
    await tx.documentType.update({ where: { id: 'term' }, data: { name: 'Employment Contract' } });
    await co.syncFromDocument('doc', me);
    await co.syncFromDocument('doc', me);
  });
  await run('contract.refresh', () => co.refreshEmployeeContractDates(e, me));
  await run('contract.status', async () => {
    await tx.employmentContract.updateMany({
      where: { employeeId: e },
      data: { startDate: new Date('2020-01-01'), endDate: new Date('2021-01-01') },
    });
    return co.evaluateEmployeeStatusFromContracts(e, me);
  });
  await run('doc.update', () => doc.update('doc', { name: 'Updated' }, docUser));
  await run('doc.verify', () => doc.verify('doc', { status: 'VERIFIED' }, docUser));
  await run('doc.revert', async () => {
    await tx.document.update({
      where: { id: 'doc' },
      data: { status: 'VERIFIED', verifiedAt: d, verifiedById: me },
    });
    return doc.revertVerification('doc', { reason: 'review' }, docUser);
  });
  await run('doc.archive', () => doc.archive('doc', docUser));
  await run('doc.unarchive', async () => {
    await tx.document.update({ where: { id: 'doc' }, data: { archivedAt: d } });
    return doc.unarchive('doc', docUser);
  });
  await run('doc.remove', () => doc.remove('doc', docUser));
  const document = { name: 'Uploaded', documentTypeId: 'term', entityType: 'EMPLOYEE', entityId: e };
  await run('doc.insert', (view) =>
    doc.insertUploadedDocumentInTx(view, document, file, 'fixture/key', docUser),
  );
  await run('doc.renew', async () => {
    await tx.document.update({
      where: { id: 'doc' },
      data: { notificationsMutedAt: new Date(), notificationsMutedById: me, notificationsMuteReason: 'Test' },
    });
    return doc.renew('doc', { issueDate: '2029-01-01', expiryDate: '2029-12-31' }, file, docUser);
  });

  await run('app.review', async () => {
    const x = await tx.candidateDeleteRequest.create({
      data: { candidateId: p, requestedById: 'bob', reason: 'Test' },
    });
    await ap.reviewDeleteRequest(x.id, 'APPROVED', 'Approved', u);
  });
  await run('workflow.unified', async () => {
    const x = await tx.profileNote.create({
      data: {
        ownerType: 'CANDIDATE',
        ownerId: p,
        tenantId: tenant,
        text: 'Copied',
        sourceType: 'WORKFLOW_STAGE',
        workflowProgressId: progress,
        createdById: me,
      },
    });
    return wf.deleteNote(x.id, me, u);
  });

  const bcrypt = require('bcryptjs'),
    password = () => randomUUID() + 'X1!a';
  await run('auth.password', async () => {
    const old = password();
    await tx.user.update({ where: { id: 'bob' }, data: { passwordHash: await bcrypt.hash(old, 4) } });
    await au.changePassword('bob', old, password());
  });
  for (const [model, method] of [
    ['activationToken', 'activateAccount'],
    ['passwordResetToken', 'resetPassword'],
  ]) {
    await run('auth.' + method, async () => {
      const token = randomUUID();
      await tx[model].create({ data: { token, userId: 'bob', expiresAt: new Date(Date.now() + 300000) } });
      await au[method](token, password());
      assert.ok((await tx[model].findUnique({ where: { token } })).usedAt);
    });
  }
  await run('auth.member', async () => {
    const pw = password(),
      company = (await tx.tenant.findUnique({ where: { id: tenant } })).slug;
    const { email } = await tx.user.update({
      where: { id: other },
      data: { passwordHash: await bcrypt.hash(pw, 4) },
    });
    await au.loginV2({ company, email, password: pw });
    assert.ok(await tx.tenantMembership.findFirst({ where: { userId: other, tenantId: tenant } }));
  });
  await run('draft.submit', async () => {
    await tx.applicationDraft.create({
      data: {
        createdById: me,
        photoUrl: 'fixture/photo',
        documents: [{ name: 'Test', typeName: 'Test', url: 'fixture/key' }],
      },
    });
    await dr.submitMine(u, { ...person, applicationData: {} });
  });
  await run('public.file', async () => {
    await tx.applicant.update({ where: { id: p }, data: { status: 'NEW', tier: 'LEAD' } });
    await doc.publicCreate(file, p, 'Photo', 'Photo');
    await doc.publicCreate(file, p, 'Doc', 'Passport');
  });
  for (const [entityType, entityId] of [
    ['APPLICANT', p],
    ['EMPLOYEE', e],
  ]) {
    await run('license.' + entityType, async () => {
      await tx.documentType.update({ where: { id: 'term' }, data: { name: 'Driving License' } });
      await tx.document.update({
        where: { id: 'doc' },
        data: { entityType, entityId, documentNumber: 'TEST123', documentTypeId: 'term' },
      });
      assert.ok((await doc.syncLicenseNumberFromDrivingLicenseDocument('doc', me)).updated);
    });
  }
  await run('doc.stage', async (view) => {
    const type = await tx.documentType.findUniqueOrThrow({ where: { id: 'term' } });
    const template = a.stage_templates;
    await tx.applicant.update({ where: { id: p }, data: { currentWorkflowStageId: template } });
    await tx.document.update({
      where: { id: 'doc' },
      data: {
        entityType: 'APPLICANT',
        entityId: p,
        status: 'VERIFIED',
        documentTypeId: 'term',
        expiryDate: null,
      },
    });
    await load('documents/document-requirement-refs').replaceSourceRefs(
      view,
      'STAGE_TEMPLATE',
      template,
      [type],
      me,
    );
    await doc.checkAndAutoCompleteStage('APPLICANT', p, me);
  });

  const hd = app.get(load('recycle-bin/hard-delete.service').HardDeleteService);
  const cleanup = app.get(load('recycle-bin/database-cleanup.service').DatabaseCleanupService);
  const sampleEmployee = async () =>
    (
      await tx.employee.create({
        data: {
          ...employee,
          dateOfBirth: new Date(employee.dateOfBirth),
          tenantId: tenant,
          email: 'unused@example.invalid',
        },
      })
    ).id;
  const sampleApplicant = async () =>
    (await tx.applicant.create({ data: { ...person, tenantId: tenant } })).id;
  const softDoc = async (entityType, entityId, extra = {}) =>
    (
      await tx.document.create({
        data: {
          ...document,
          entityType,
          entityId,
          fileUrl: 'fixture/file',
          fileSize: 4,
          mimeType: 'image/png',
          uploadedById: me,
          tenantId: tenant,
          ...beforeDelete,
          ...extra,
        },
      })
    ).id;
  for (const type of [
    'APPLICANT',
    'EMPLOYEE',
    'AGENCY',
    'USER',
    'DOCUMENT',
    'DOCUMENT_TYPE',
    'JOB_AD',
    'JOB_TYPE',
    'ROLE',
    'VEHICLE',
  ]) {
    await run('retention.' + type, async () => {
      let key, id;
      const platform = ['ROLE', 'DOCUMENT_TYPE', 'JOB_TYPE'].includes(type);
      if (platform) await tx.platformAdmin.create({ data: { userId: me, level: 'SUPER' } });
      const who = platform
        ? load('documents/document-access.policy').documentPrincipal({
            ...u,
            agencyIsSystem: true,
            platformLevel: 'SUPER',
          })
        : docUser;
      switch (type) {
        case 'EMPLOYEE':
        case 'APPLICANT':
          key = type.toLowerCase();
          id = type === 'EMPLOYEE' ? await sampleEmployee() : await sampleApplicant();
          await softDoc(type, id);
          break;
        case 'AGENCY':
          key = 'agency';
          id = (await tx.agency.create({ data: { ...agencyData, tenantId: tenant } })).id;
          await tx.employee.update({
            where: { id: await sampleEmployee() },
            data: { ...beforeDelete, agencyId: id },
          });
          await tx.applicant.update({
            where: { id: await sampleApplicant() },
            data: { ...beforeDelete, agencyId: id },
          });
          break;
        case 'USER':
          key = 'user';
          id = other;
          break;
        case 'DOCUMENT':
          key = 'document';
          id = await softDoc('EMPLOYEE', e);
          await softDoc('EMPLOYEE', e, { renewedFromId: id });
          break;
        case 'DOCUMENT_TYPE':
          key = 'documentType';
          id = (await tx.documentType.create({ data: { name: 'Disposable', category: 'test' } })).id;
          await softDoc('EMPLOYEE', e, { documentTypeId: id });
          break;
        case 'JOB_AD':
          key = 'jobAd';
          id = a.job_ads;
          await tx.applicant.update({ where: { id: p }, data: { jobAdId: id } });
          break;
        case 'JOB_TYPE':
          key = 'jobType';
          id = (await tx.jobType.create({ data: { name: 'Disposable' } })).id;
          await tx.applicant.update({ where: { id: p }, data: { jobTypeId: id } });
          await tx.employee.update({ where: { id: e }, data: { jobTypeId: id } });
          break;
        case 'ROLE':
          key = 'role';
          id = role;
          await tx.rolePermission.create({ data: { roleId: id, permissionId: a.permissions } });
          break;
        case 'VEHICLE':
          key = 'vehicle';
          id = a.vehicles;
          break;
      }
      await tx[key].update({ where: { id }, data: { deletedAt: d } });
      await hd.execute(type, id, who, 'Disposable lab fixture');
      assert.equal(await tx[key].count({ where: { id } }), 0);
    });
  }
  await run('deny.history', async () => {
    await tx.employee.update({ where: { id: e }, data: beforeDelete });
    await assert.rejects(hd.execute('EMPLOYEE', e, docUser), (err) => err.getStatus?.() === 409);
  });
  await run('deny.cleanup', async () => {
    await assert.rejects(
      cleanup.execute(me, { confirmPhrase: 'CLEAN DATABASE' }),
      (err) => err.getStatus?.() === 409,
    );
  });
  await run('deny.private', async () => {
    await tx.candidateStageNote.update({ where: { id: a.candidate_stage_notes }, data: { isPrivate: true } });
    await assert.rejects(
      wf.removeCandidateAssignment(p, assignment, me),
      (err) => err.message === 'AO_PRIVATE_STAGE_NOTE',
    );
    assert.equal(await tx.profileNote.count({ where: { sourceStageNoteId: a.candidate_stage_notes } }), 0);
  });
}

// A schema-only copy. Never run the positive cleanup path on the main
// fixture, which intentionally has contractual, financial and attendance
// history. Verify every table is empty before seeding this database.
async function qualifyCleanup(app, Client, url) {
  const target = new URL(url);
  assert.equal(target.hostname, '127.0.0.1');
  assert.match(target.pathname, /^\/ao_clean_(16|18)$/);
  const db = new Client({ adapter: new PrismaPg({ connectionString: url }) });
  const seen = [],
    stop = new Error('rollback cleanup');
  const { DatabaseCleanupService } = load('recycle-bin/database-cleanup.service');
  const cleanup = app.get(DatabaseCleanupService);
  const empty = async () => {
    const tables =
      await db.$queryRaw`SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename`;
    assert.ok(tables.length >= 100);
    for (const { tablename } of tables) {
      assert.match(tablename, /^[A-Za-z0-9_]+$/);
      assert.equal(
        (await db.$queryRawUnsafe('SELECT 1 FROM public."' + tablename + '" LIMIT 1')).length,
        0,
        tablename,
      );
    }
  };
  try {
    await empty();
    await db.$transaction(
      async (tx) => {
        const owner = await tx.role.create({ data: { name: 'System Admin' } });
        const role = await tx.role.create({ data: { name: 'Disposable' } });
        const permission = await tx.permission.create({
          data: { name: 'employees:read', module: 'employees', action: 'read' },
        });
        await tx.rolePermission.create({ data: { permissionId: permission.id, roleId: role.id } });
        const agency = await tx.agency.create({
          data: {
            name: 'Fixture',
            country: 'DE',
            contactPerson: 'Test',
            email: 'lab@example.invalid',
            phone: '111',
          },
        });
        const sample = { firstName: 'Test', lastName: 'User', agencyId: agency.id };
        const admin = await tx.user.create({
          data: { ...sample, email: 'admin@example.invalid', roleId: owner.id, passwordHash: 'disabled' },
        });
        await tx.user.create({
          data: { ...sample, email: 'temp@example.invalid', roleId: role.id, passwordHash: 'disabled' },
        });
        const person = { ...sample, email: 'person@example.invalid', phone: '1234' };
        const employee = await tx.employee.create({
          data: {
            ...person,
            nationality: 'DE',
            dateOfBirth: new Date('1990-01-01'),
            addressLine1: 'Test',
            country: 'DE',
            city: 'Test',
            postalCode: '11111',
          },
        });
        await tx.applicant.create({ data: person });
        await tx.jobAd.create({
          data: {
            title: 'Test',
            slug: 'disposable',
            category: 'test',
            description: 'Test',
            city: 'Test',
            country: 'DE',
          },
        });
        const type = await tx.documentType.create({ data: { name: 'Test', category: 'Test' } });
        await tx.document.create({
          data: {
            name: 'File',
            entityType: 'EMPLOYEE',
            entityId: employee.id,
            documentTypeId: type.id,
            fileUrl: 'fixture/file',
            mimeType: 'image/png',
            fileSize: 4,
            uploadedById: admin.id,
          },
        });
        const result = await inside(traced(tx, seen), () =>
          cleanup.execute(admin.id, { confirmPhrase: 'CLEAN DATABASE', reason: 'synthetic rollback' }),
        );
        assert.ok(result.success);
        for (const k of ['document', 'applicant', 'employee', 'jobAd']) assert.equal(await tx[k].count(), 0);
        assert.equal(await tx.user.count(), 1);
        assert.equal((await tx.user.findFirst()).id, admin.id);
        assert.equal(await tx.role.count(), 1);
        assert.equal((await tx.role.findFirst()).id, owner.id);
        assert.equal(await tx.rolePermissionChange.count(), 1);
        throw stop;
      },
      { timeout: 60000 },
    );
    assert.fail('cleanup committed');
  } catch (e) {
    if (e !== stop) throw e;
  } finally {
    try {
      await empty();
    } finally {
      await db.$disconnect();
    }
  }
  return { name: 'retention.emptyHistory', seen };
}
