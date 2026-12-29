// Populate every additional table *after* closing the application writer.
// These are lab fixtures only. No production migration contains seed data.
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
const tables = [
  ...readFileSync('prisma/release/ao/001-structures.sql', 'utf8').matchAll(/CREATE TABLE "?([a-z_]+)/g),
].map((m) => m[1]);
assert.equal(tables.length, 24);
export async function fill(db, c, ids, noteId, version) {
  const tenantId = 'A',
    user = 'alice',
    date = new Date('2027-01-15T10:00:00Z');
  const time = { localDate: '2027-01-15', localTime: '11:00' };
  const event = { action: 'CREATED', version: 1 };
  const ledger = {
    recipientUserId: user,
    documentId: 'doc',
    expiryLifecycle: 'test',
    eventType: 'DOCUMENT_EXPIRING_SOON',
    intervalDays: 1,
  };
  await db.$transaction(
    async (tx) => {
      await tx.applicationInstances.create({
        data: {
          instanceId: randomUUID(),
          epoch: 'one',
          buildRevision: version,
          buildKind: 'NEW',
          applicationName: 'tw:one:pool',
          startedAt: date,
          lastSeenAt: date,
        },
      });
      await tx.privateProfileNoteAttachments.create({
        data: {
          id: randomUUID(),
          tenantId,
          noteId,
          storageKey: 'private/test/never-served',
          fileName: 'synthetic.txt',
          mimeType: 'text/plain',
          size: 1,
          sha256: 'b'.repeat(64),
          createdAt: date,
          createdById: user,
        },
      });
      await tx.attendancePeriodLockEvents.create({
        data: { id: randomUUID(), lockId: 'extension', action: 'LOCK', at: date },
      });
      const permission = await tx.permission.findUniqueOrThrow({ where: { name: 'employees:read' } });
      await tx.rolePermissionChange.create({
        data: {
          roleId: 'HR Manager',
          roleName: 'HR Manager',
          permissionId: permission.id,
          permissionName: permission.name,
          operation: 'GRANT',
          previousState: 'ABSENT',
          newState: 'GRANTED',
          source: 'FRESH_INSTALL',
        },
      });
      await tx.documentProcurement.create({
        data: {
          tenantId,
          ownerType: 'EMPLOYEE',
          ownerId: ids.A,
          documentTypeId: 'term',
          status: 'REQUESTED',
          createdById: user,
          updatedAt: date,
        },
      });
      const saved = await tx.notificationDedupLedger.create({
        data: { tenantKey: tenantId, channel: 'EMAIL', ...ledger },
      });
      const run = await tx.notificationDigestRun.create({
        data: { slotKey: 'SCHEDULED:2027-01-15', scheduledFor: date, eligibleAt: date },
      });
      await tx.notificationDigestItem.create({
        data: { tenantId, ...ledger, ledgerId: saved.id, runId: run.id },
      });
      await tx.notificationSubjectLedger.create({
        data: {
          tenantKey: tenantId,
          recipientUserId: user,
          subjectType: 'CONTRACT',
          subjectId: ids.contract,
          lifecycle: 'test',
          eventType: 'CONTRACT_EXPIRING',
          interval: 1,
          channel: 'IN_APP',
        },
      });
      const job = await tx.jobType.create({ data: { name: 'AO recovery test' } });
      await tx.documentRequirementRef.create({
        data: {
          sourceKind: 'JOB_TYPE',
          sourceId: job.id,
          jobTypeId: job.id,
          documentTypeId: 'term',
          resolution: 'RESOLVED',
          origin: 'CONFIGURATION',
        },
      });
      const reminder = await tx.profileNoteReminder.create({
        data: {
          privateNoteId: noteId,
          tenantId,
          assigneeId: user,
          remindAt: date,
          ...time,
          createdById: user,
        },
      });
      await tx.profileNoteReminderEvent.create({ data: { ...event, reminderId: reminder.id } });
      const appointment = await tx.appointment.create({
        data: {
          tenantId,
          ownerType: 'EMPLOYEE',
          employeeId: ids.A,
          type: 'MEETING',
          startsAt: date,
          ...time,
          responsibleUserId: user,
          createdById: user,
        },
      });
      await tx.appointmentEvent.create({ data: { ...event, appointmentId: appointment.id } });
      await tx.financialBatch.create({
        data: {
          tenantId,
          actorId: user,
          idempotencyKey: 'rollback-fixture',
          requestHash: 'c'.repeat(64),
          transactionType: 'test',
          transactionDate: date,
          currency: 'EUR',
          amountPerEmployee: 1,
          employeeCount: 1,
          totalAmount: 1,
        },
      });
    },
    { timeout: 30000 },
  );
  const counts = {};
  for (const t of tables) {
    counts[t] = (await c.query('SELECT count(*)::int AS n FROM "' + t + '"')).rows[0].n;
    assert.ok(counts[t] > 0, t);
  }
  return counts;
}
export function unchanged(before, after) {
  const stable = tables.filter(
    (t) => !['release_compatibility_epochs', 'release_control_events'].includes(t),
  );
  for (const t of stable) assert.equal(after.rows.tables[t], before.rows.tables[t], t);
  return stable.length;
}
