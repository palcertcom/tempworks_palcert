import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { Actor, Tx } from './access';
import { owner } from './access';
import { parent, references } from './references';

type Values = Record<string, unknown>;
const contracts = references();
function key(value: unknown): string {
  if (typeof value !== 'string' || !value || value.trim() !== value) throw new NotFoundException();
  return value;
}
function check(ok: unknown): asserts ok {
  if (!ok) throw new NotFoundException('Reference unavailable');
}
export async function agencyLock(tx: Tx, u: Actor, id: string) {
  const [r] = await tx.$queryRaw<
    any[]
  >`SELECT id FROM agencies WHERE id=${id} AND "tenantId"=${u.tenantId} AND "deletedAt" IS NULL FOR SHARE`;
  check(r);
}
// Internal scalar preflight, never a free-form mutation API. Callers supply
// the server-resolved current row merged with their validated scalar change.
// A reference retained from an earlier actor is not a new actor assignment.
export async function writeParents(tx: Tx, u: Actor, table: string, row: Values, changed: Values) {
  const rules = contracts.filter((r) => r.child === table);
  if (!rules.length) throw new ConflictException('AO_UNREVIEWED_TABLE');
  if (!u.tenantId || !u.id) throw new ForbiddenException();
  if ('tenantId' in row) check(row.tenantId === u.tenantId);
  if (row.agencyId) await agencyLock(tx, u, key(row.agencyId));
  if (table === 'agencies' && row.managerId) {
    const [r] = await tx.$queryRaw<
      any[]
    >`SELECT id FROM users WHERE id=${key(row.managerId)} AND "agencyId"=${key(row.id)} AND "deletedAt" IS NULL FOR SHARE`;
    check(r);
  }
  for (const rule of rules) {
    const [first, second] = rule.col.split('/');
    const col = second ?? first;
    const id = row[col];
    if (second && (row[first] == null) !== (id == null))
      throw new ConflictException('AO_INCOMPLETE_REFERENCE');
    if (id == null) continue;
    if (rule.actor && !(col in changed)) continue;
    if (rule.actor && id !== u.id) throw new ForbiddenException('AO_ACTOR_MISMATCH');
    await parent(tx, u, rule.key, key(id), second ? key(row[first]) : undefined);
  }
  if (table === 'appointments') {
    check(
      (row.ownerType === 'APPLICANT' && row.applicantId && !row.employeeId) ||
        (row.ownerType === 'EMPLOYEE' && row.employeeId && !row.applicantId),
    );
  }
  if (table === 'employment_contracts' && row.documentId) {
    const [d] = await tx.$queryRaw<any[]>`SELECT id FROM documents WHERE id=${key(row.documentId)}
     AND "entityType"='EMPLOYEE' AND "entityId"=${key(row.employeeId)} AND "tenantId"=${u.tenantId}
     AND "deletedAt" IS NULL AND "archivedAt" IS NULL FOR SHARE`;
    check(d);
  }
  if (table === 'documents' || table === 'financial_records' || table === 'profile_notes') {
    const kind = key(row.entityType ?? row.ownerType);
    await owner(tx, kind, key(row.entityId ?? row.ownerId), u.tenantId);
  }
  if (table === 'profile_note_reminders') {
    check(Boolean(row.noteId) !== Boolean(row.privateNoteId));
    if (row.privateNoteId) {
      const [p] = await tx.$queryRaw<
        any[]
      >`SELECT "ownerId","ownerType" FROM private_profile_notes WHERE id=${key(row.privateNoteId)}
    AND "tenantId"=${u.tenantId} AND "authorId"=${u.id} AND "deletedAt" IS NULL FOR SHARE`;
      check(p);
      await owner(tx, p.ownerType, p.ownerId, u.tenantId);
    }
  }
  if (table === 'profile_note_attachments')
    await parent(tx, u, 'profile_note_reminders.noteId', key(row.noteId));

  if (table === 'profile_note_reminder_events') {
    const [p] = await tx.$queryRaw<
      any[]
    >`SELECT id FROM profile_note_reminders WHERE id=${key(row.reminderId)} AND "tenantId"=${u.tenantId} FOR SHARE`;
    check(p);
  }
  if (table === 'appointment_events') {
    const [p] = await tx.$queryRaw<
      any[]
    >`SELECT id FROM appointments WHERE id=${key(row.appointmentId)} AND "tenantId"=${u.tenantId} FOR SHARE`;
    check(p);
  }
  if (table === 'financial_record_deductions') {
    const [f] = await tx.$queryRaw<
      any[]
    >`SELECT "entityType","entityId" FROM financial_records WHERE id=${key(row.financialRecordId)} AND "tenantId"=${u.tenantId} AND "deletedAt" IS NULL FOR SHARE`;
    check(f);
    await owner(tx, f.entityType, f.entityId, u.tenantId);
  }
  if (table === 'candidate_stage_progress') {
    const [s] = await tx.$queryRaw<
      any[]
    >`SELECT s.id,a."candidateId" FROM candidate_workflow_assignments a JOIN workflow_stages s ON s."workflowId"=a."workflowId"
   JOIN workflows w ON w.id=a."workflowId" AND w."tenantId"=${u.tenantId} AND w."deletedAt" IS NULL
   WHERE a.id=${key(row.assignmentId)} AND s.id=${key(row.stageId)}
   AND (a."tenantId"=${u.tenantId} OR a."tenantId" IS NULL)
   AND (s."tenantId"=${u.tenantId} OR s."tenantId" IS NULL)
   FOR SHARE OF a,s,w`;
    check(s);
    // The candidate and the workflow must both belong to the signed tenant.
    // A missing assignment stamp never grants authority or triggers a backfill.
    const candidate = await owner(tx, 'APPLICANT', s.candidateId, u.tenantId);
    if (!u.agencyIsSystem) check(candidate.agencyId === u.agencyId);
  }
  if (table === 'tenant_memberships') {
    const [m] = await tx.$queryRaw<
      any[]
    >`SELECT p.id FROM users p JOIN agencies a ON a.id=p."agencyId" WHERE p.id=${key(row.userId)} AND p."deletedAt" IS NULL AND a."tenantId"=${u.tenantId} AND a."deletedAt" IS NULL FOR SHARE OF p,a`;
    check(m);
  }
  if (table === 'document_requirement_refs') {
    const columns: Record<string, string> = {
      JOB_AD: 'jobAdId',
      JOB_TYPE: 'jobTypeId',
      STAGE_TEMPLATE: 'stageTemplateId',
    };
    const field = columns[key(row.sourceKind)];
    check(
      field &&
        row[field] === row.sourceId &&
        Object.values(columns).filter((k) => row[k] != null).length === 1,
    );
  }
}
