import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { actor, Actor, Tx } from './access';
import {
  admins,
  audit,
  checkDocumentRole,
  exact,
  Fields,
  person,
  preference,
  requireOne,
  str,
} from './options';
import { pilotLayout, terminations } from './pilot-layout';
import { namedWrite } from './client';
import {
  assertDestructiveOperationsAllowed,
  destructiveOperationsFrozen,
} from '../common/destructive-operations-freeze';

// Serialize changes to both the tenant default and per-type policy, including
// first inserts where there is no preference row to lock yet.
export async function archiveLock(tx: Tx, u: Actor) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'tw:archive:' + u.tenantId},0))`;
}

async function authority(tx: Tx, u: Actor) {
  for (const p of ['documents:read', 'documents:update', 'documents:delete', 'recycle-bin:delete'])
    await actor(tx, u, p, admins);
}

function localKey(doc: any) {
  if ((process.env.UPLOAD_STORAGE_DRIVER || 'local') !== 'local') return null;
  const key = doc.fileUrl.replace(/^\/uploads\//, '');
  if (
    !key.startsWith(`documents/${doc.entityType}/${doc.entityId}/`) ||
    !/^documents\/(?:EMPLOYEE|APPLICANT|CANDIDATE)\/[\w-]+\/[\w-]+\/[\w-]+(?:\.[\w-]+)*$/.test(key)
  )
    return null;
  return key;
}

async function linked(tx: Tx, id: string, key: string) {
  const deferral = pilotLayout(tx)
    ? Prisma.empty
    : Prisma.sql`OR EXISTS(SELECT 1 FROM notification_email_deferrals WHERE "documentId"=${id})`;
  const [r] = await tx.$queryRaw<{ blocked: boolean }[]>(Prisma.sql`SELECT
    EXISTS(SELECT 1 FROM documents WHERE "renewedFromId"=${id} OR (id<>${id} AND "fileUrl" IN (${key},${'/uploads/' + key})))
    OR EXISTS(SELECT 1 FROM employment_contracts WHERE "documentId"=${id})
    OR EXISTS(SELECT 1 FROM ${terminations(tx)} AS t WHERE t."documentId"=${id})
    OR EXISTS(SELECT 1 FROM ao_contract_files WHERE document=${id})
    OR EXISTS(SELECT 1 FROM compliance_alerts WHERE "documentId"=${id})
    OR EXISTS(SELECT 1 FROM notification_digest_items WHERE "documentId"=${id})
    OR EXISTS(SELECT 1 FROM notification_email_outbox WHERE "documentId"=${id})
    OR EXISTS(SELECT 1 FROM storage_purge_queue WHERE "objectKey"=${key})
    ${deferral} AS blocked`);
  return r.blocked;
}

export async function archiveState(tx: Tx, u: Actor, doc: any) {
  const hold = await preference(tx, u, 'HOLD', doc.id);
  const specific = await preference(tx, u, 'RETENTION', doc.documentTypeId);
  const fallback = await preference(tx, u, 'RETENTION');
  const raw = specific.revision ? specific.value : fallback.value;
  const days = Number.isInteger(raw) && raw >= 1 && raw <= 36500 ? raw : null;
  const reviewAt = days && doc.archivedAt ? new Date(+doc.archivedAt + days * 86400000) : null;
  const state = {
    days,
    hold: !!hold.revision && hold.value !== false,
    revision: hold.revision,
    reviewAt,
    mayDestroy: false,
    version: null as string | null,
  };
  if (
    !reviewAt ||
    reviewAt.getTime() > Date.now() ||
    state.hold ||
    destructiveOperationsFrozen() ||
    !admins.includes(u.role) ||
    doc.renewedFromId
  )
    return state;
  const key = localKey(doc);
  if (!key) return state;
  try {
    await authority(tx, u);
    await person(tx, u, doc.entityType, doc.entityId, 'update');
    await checkDocumentRole(tx, u, doc.documentTypeId, true);
  } catch (e) {
    if (e instanceof ForbiddenException) return state;
    throw e;
  }
  if (await linked(tx, doc.id, key)) return state;
  state.version = createHash('sha256')
    .update(
      JSON.stringify([
        u.tenantId,
        u.id,
        u.sessionId,
        doc.id,
        doc.archivedAt,
        doc.updatedAt,
        doc.documentTypeId,
        key,
        hold.revision,
        specific.revision,
        fallback.revision,
        days,
      ]),
    )
    .digest('hex');
  state.mayDestroy = true;
  return state;
}

export async function purgeArchive(tx: Tx, u: Actor, d: Fields) {
  exact(d, 'document reason confirmation version');
  const id = str(d.document),
    reason = str(d.reason, 300),
    version = str(d.version);
  if (d.confirmation !== 'DELETE' || reason.length < 8) throw new BadRequestException();
  assertDestructiveOperationsAllowed('permanent-delete');
  await authority(tx, u);
  const doc = requireOne(
    await tx.$queryRaw<
      any[]
    >`SELECT id,"entityType","entityId","fileUrl","documentTypeId","archivedAt","updatedAt","renewedFromId"
    FROM documents WHERE id=${id} AND "tenantId"=${u.tenantId} AND "deletedAt" IS NULL FOR UPDATE`,
  );
  const state = await archiveState(tx, u, doc);
  const key = localKey(doc);
  if (!key || !state.mayDestroy || state.version !== version) throw new ConflictException();
  await audit(
    tx,
    u,
    'ARCHIVE_PURGE',
    JSON.stringify({
      document: id,
      reason,
      days: state.days,
      archivedAt: doc.archivedAt,
      reviewAt: state.reviewAt,
    }),
  );
  const queued = await namedWrite(
    'storage_purge_queue',
    () => tx.$executeRaw`INSERT INTO storage_purge_queue (id,"objectKey","originalRef",driver,"legacyLocal")
    VALUES (${randomUUID()},${key},${doc.fileUrl},'local',${doc.fileUrl.startsWith('/uploads/')})`,
  );
  const deleted = await namedWrite(
    'purge-document',
    () =>
      tx.$executeRaw`DELETE FROM documents WHERE id=${id} AND "tenantId"=${u.tenantId} AND "deletedAt" IS NULL AND "archivedAt" IS NOT NULL`,
  );
  if (queued !== 1 || deleted !== 1) throw new ConflictException();
  return { deleted: true, storage: 'QUEUED' };
}
