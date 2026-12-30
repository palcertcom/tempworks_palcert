// Physical relationships are never synthesized. Resolve scalar references
// only from the reviewed inventories and hold the entire owner chain through
// the writer's transaction. These checks supplement action permissions.
import { NotFoundException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { readFileSync } from 'node:fs';
import { Actor, Tx, owner } from './access';

const fromRelease = (name: string) => JSON.parse(readFileSync('prisma/release/' + name, 'utf8'));
type Relation = { child: string; col: string; parents: string[]; actor: boolean; rule: string };
const registry = new Map<string, Relation>();
function register(r: Relation) {
  const key = r.child + '.' + r.col;
  if (registry.has(key) || !r.parents.every((p) => /^[a-z_]+$/.test(p)))
    throw new Error('AO_REFERENCE_INVENTORY');
  registry.set(key, r);
}
for (const r of fromRelease('ao/ao-spec.json').relationships) {
  if (r.mech !== 'FK')
    register({
      child: r.child,
      col: r.col,
      parents: r.parent.split(' | '),
      actor: r.mech === 'O3-actor',
      rule: 'RETAIN',
    });
}
// Only read the definitions of missing historical relationships. Never
// execute the development plan or any DDL from the inventory.
for (const r of fromRelease('reconciliation/production-r1.json').operations) {
  if (r.kind !== 'ADD_FOREIGN_KEY') continue;
  const parts =
    /^FOREIGN KEY \("?([a-zA-Z0-9_]+)"?\) REFERENCES "?(\w+)"?\(id\).* ON DELETE (CASCADE|SET NULL|RESTRICT)$/.exec(
      r.after,
    );
  if (!parts) throw new Error('AO_LEGACY_REFERENCE');
  register({ child: r.table, col: parts[1], parents: [parts[2]], actor: false, rule: parts[3] });
}
if (registry.size !== 124) throw new Error('AO_INCOMPLETE_INVENTORY');
const typed: Record<string, string> = {
  EMPLOYEE: 'employees',
  APPLICANT: 'applicants',
  CANDIDATE: 'applicants',
  JOB_AD: 'job_ads',
  JOB_TYPE: 'job_types',
  STAGE_TEMPLATE: 'stage_templates',
  CONTRACT: 'employment_contracts',
  WORKFLOW_PROGRESS: 'candidate_stage_progress',
  NOTE_REMINDER: 'profile_note_reminders',
  APPOINTMENT_REMINDER: 'appointments',
};
const absent = (): never => {
  throw new NotFoundException('Reference not available');
};
const globals = ['permissions', 'roles', 'job_types', 'document_types', 'stage_templates'];
// Restrict selected columns. Never load a parent document, private body or
// user credential into the reference result.
const fields: Record<string, string> = {
  tenants: 'status',
  users: 'status,"deletedAt"',
  tenant_memberships: 'status,"tenantId","userId"',
  workflows: '"tenantId","deletedAt"',
  workflow_stages: '"workflowId","tenantId","isActive"',
  candidate_stage_notes: '"progressId","deletedAt"',
  candidate_stage_progress: '"assignmentId","stageId"',
  candidate_workflow_assignments: '"tenantId","candidateId","workflowId"',
  employment_contracts: '"employeeId","tenantId","deletedAt"',
  vehicles: '"tenantId","agencyId","deletedAt"',
  financial_batches: '"tenantId"',
  documents: '"tenantId","entityType","entityId","deletedAt"',
  profile_notes: '"ownerType","ownerId","tenantId","deletedAt"',
  notification_email_outbox: '"tenantId","userId"',
  appointments: '"tenantId","applicantId","employeeId"',
  profile_note_reminders: '"tenantId","assigneeId"',
  job_ads: '"tenantId","deletedAt"',
  roles: '"deletedAt"',
  permissions: 'id',
  document_types: '"deletedAt","isActive"',
  job_types: '"deletedAt","isActive"',
  stage_templates: '"isActive"',
};
async function lock(tx: Tx, u: Actor, t: string, id: string) {
  if (!id || !u.tenantId) absent();
  if (t === 'employees' || t === 'applicants') {
    await owner(tx, t === 'employees' ? 'EMPLOYEE' : 'APPLICANT', id, u.tenantId);
    return;
  }
  if (!Object.hasOwnProperty.call(fields, t)) absent();
  const table = Prisma.raw('"' + t + '"'),
    cols = Prisma.raw(fields[t]);
  const uuid = t === 'employment_contracts' || t === 'notification_email_outbox';
  if (uuid && !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) absent();
  const where = uuid ? Prisma.sql`id=${id}::uuid` : Prisma.sql`id=${id}`;
  const [r] = await tx.$queryRaw<any[]>(Prisma.sql`SELECT ${cols} FROM ${table} WHERE ${where} FOR SHARE`);
  if (!r || r.deletedAt || r.isActive === false || (r.tenantId && r.tenantId !== u.tenantId)) absent();
  if (globals.includes(t)) return;
  switch (t) {
    case 'tenants':
      if (id !== u.tenantId || r.status !== 'ACTIVE') absent();
      return;
    case 'users': {
      if (r.status !== 'ACTIVE') absent();
      const [m] = await tx.$queryRaw<
        any[]
      >`SELECT m.id FROM tenant_memberships m JOIN tenants t ON t.id=m."tenantId"
     WHERE m."userId"=${id} AND m."tenantId"=${u.tenantId} AND m.status='ACTIVE' AND t.status='ACTIVE' FOR SHARE OF m,t`;
      if (!m) absent();
      return;
    }
    case 'tenant_memberships':
      if (r.status !== 'ACTIVE' || r.tenantId !== u.tenantId) absent();
      return lock(tx, u, 'users', r.userId);
    case 'notification_email_outbox':
      if (r.tenantId !== u.tenantId) absent();
      return lock(tx, u, 'users', r.userId);
    case 'employment_contracts':
      return lock(tx, u, 'employees', r.employeeId);
    case 'candidate_stage_notes':
      return lock(tx, u, 'candidate_stage_progress', r.progressId);
    case 'candidate_stage_progress':
      await lock(tx, u, 'candidate_workflow_assignments', r.assignmentId);
      return lock(tx, u, 'workflow_stages', r.stageId);
    case 'candidate_workflow_assignments':
      await lock(tx, u, 'applicants', r.candidateId);
      return lock(tx, u, 'workflows', r.workflowId);
    case 'workflow_stages':
      return lock(tx, u, 'workflows', r.workflowId);
    case 'profile_notes':
      return owner(tx, r.ownerType, r.ownerId, u.tenantId);
    case 'documents':
      return owner(tx, r.entityType, r.entityId, u.tenantId);
    case 'vehicles': {
      const [a] = r.agencyId
        ? await tx.$queryRaw<
            any[]
          >`SELECT "tenantId" FROM agencies WHERE id=${r.agencyId} AND "deletedAt" IS NULL FOR SHARE`
        : [];
      if ((r.tenantId ?? a?.tenantId) !== u.tenantId || (r.agencyId && a?.tenantId !== u.tenantId)) absent();
      return;
    }
    case 'appointments':
      if (r.tenantId !== u.tenantId) absent();
      if (r.applicantId) await lock(tx, u, 'applicants', r.applicantId);
      if (r.employeeId) await lock(tx, u, 'employees', r.employeeId);
      return;
    case 'profile_note_reminders':
      if (r.tenantId !== u.tenantId) absent();
      return lock(tx, u, 'users', r.assigneeId);
    default:
      if (r.tenantId !== u.tenantId) absent();
  }
}
export async function parent(tx: Tx, u: Actor, key: string, id: string, kind?: string) {
  const r = registry.get(key);
  if (!r || (r.actor && id !== u.id)) absent();
  const t = r.parents.length === 1 ? r.parents[0] : typed[kind];
  if (!r.parents.includes(t)) absent();
  await lock(tx, u, t, id);
}
// Only exclude known alternative parents. A missing or unrecognized kind
// on an existing ID must not be taken as proof that it is safe to delete.
export function otherParentKinds(table: string, parents: string[]) {
  return Object.keys(typed).filter((kind) => parents.includes(typed[kind]) && typed[kind] !== table);
}
export function references() {
  return Array.from(registry, ([key, r]) => ({ key, ...r, parents: [...r.parents] }));
}

// The bookkeeping key remains enforced in the database under its original
// name. Serialize the application's pre-insert check without a new index.
export async function reserveSnapshot(tx: Tx, tenant: string, prefix: string, year: number, month: number) {
  const key = JSON.stringify(['saas_phase1_seq_snapshot', tenant, prefix, year, month]);
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key},0))`;
  const rows = await tx.$queryRaw<any[]>`SELECT 1 FROM saas_phase1_seq_snapshot WHERE tenant_id=${tenant}
    AND prefix=${prefix} AND year=${year} AND month=${month} LIMIT 1`;
  if (rows.length) throw new ConflictException('Duplicate snapshot');
}
