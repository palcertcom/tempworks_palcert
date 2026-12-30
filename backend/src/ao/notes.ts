import { resolveEffectivePermissions } from '../auth/tenant-authority';
import { parent } from './references';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { actor, Actor, AoAccess, owner, Tx } from './access';
import {
  CreateProfileNoteDto,
  NOTE_OWNERS,
  NoteOwner,
  UpdateProfileNoteDto,
} from '../profile-notes/dto/profile-note.dto';
import {
  profileNoteAttributionValues,
  attributedToSql,
  stageNoteAttributionValues,
} from '../profile-notes/note-attribution';
import { noteAdminTenants, mayModifyNote } from '../profile-notes/note-access.policy';

const permission = (kind: string, action: string) =>
  (kind === 'EMPLOYEE' ? 'employees' : 'applicants') + ':' + action;
const validate = (kind: NoteOwner, id: string) => {
  if (!NOTE_OWNERS.includes(kind) || !id) throw new BadRequestException();
};
export async function event(tx: Tx, note: string, u: Actor, action: string) {
  await parent(tx, u, 'private_profile_note_events.tenantId', u.tenantId);
  await parent(tx, u, 'private_profile_note_events.actorId', u.id);
  await tx.$executeRaw`INSERT INTO private_profile_note_events(id,"noteId","tenantId",action,"actorId","at")
 VALUES (${randomUUID()},${note},${u.tenantId},${action},${u.id},clock_timestamp())`;
}
@Injectable()
export class AoNotes {
  constructor(private readonly access: AoAccess) {}
  async list(u: Actor, kind: NoteOwner, id: string) {
    validate(kind, id);
    return this.access.run(u, false, permission(kind, 'read'), async (tx) => {
      await owner(tx, kind, id, u.tenantId);
      const admin = (await noteAdminTenants(tx, u.id)).includes(u.tenantId);
      const workflowOwner =
        kind === 'EMPLOYEE'
          ? Prisma.sql`EXISTS(SELECT 1 FROM applicants converted WHERE converted.id=a."candidateId" AND converted."convertedToEmployeeId"=${id} AND (converted."tenantId"=${u.tenantId} OR converted."tenantId" IS NULL))`
          : Prisma.sql`a."candidateId"=${id}`;
      const privatePart =
        this.access.lease.kind === 'CRB'
          ? Prisma.empty
          : Prisma.sql`
      UNION ALL SELECT id,text,"authorId",true,"createdAt","sourceType",category,priority,status
      FROM private_profile_notes WHERE "ownerType"=${kind} AND "ownerId"=${id} AND "tenantId"=${u.tenantId}
      AND "deletedAt" IS NULL AND ("authorId"=${u.id} OR (${admin} AND visibility='AUTHOR_AND_TENANT_ADMINS'))
      AND ("sourceType"='PROFILE' OR EXISTS(SELECT 1 FROM candidate_stage_progress p
       JOIN candidate_workflow_assignments a ON p."assignmentId"=a.id
       WHERE p.id="workflowProgressId" AND ${workflowOwner}
       AND ${attributedToSql(stageNoteAttributionValues(), u.tenantId)}))`;
      const historical = Prisma.sql`
      UNION ALL SELECT sn.id,sn.content,sn."authorId",sn."isPrivate",sn."createdAt",'WORKFLOW_STAGE','GENERAL','MEDIUM','OPEN'
      FROM candidate_stage_notes sn JOIN candidate_stage_progress p ON p.id=sn."progressId"
      JOIN candidate_workflow_assignments a ON a.id=p."assignmentId"
      WHERE ${workflowOwner} AND sn."deletedAt" IS NULL AND ${attributedToSql(stageNoteAttributionValues(), u.tenantId)}
      AND (sn."isPrivate"=false OR sn."authorId"=${u.id} OR ${admin})
      AND NOT EXISTS(SELECT 1 FROM profile_notes n WHERE n."sourceStageNoteId"=sn.id)`;
      // This read projection never exposes file handles or enables edits.
      const rows = await tx.$queryRaw<
        Record<string, unknown>[]
      >(Prisma.sql`SELECT pn.id,pn.text,pn."createdById",false AS "isPrivate",pn."createdAt",
        coalesce(pn."sourceType",'PROFILE') AS "sourceType",pn.category::text,pn.priority::text,pn.status::text
        FROM profile_notes pn WHERE pn."ownerType"::text=${kind} AND pn."ownerId"=${id} AND pn."deletedAt" IS NULL
        AND ${attributedToSql(profileNoteAttributionValues(), u.tenantId)}
        ${privatePart} ${historical} ORDER BY "createdAt" DESC,id DESC`);
      // Keep public and private attachments separate. A private or
      // historical note can have the same id, never join it by id alone.
      const eligible = rows
        .filter((row) => !row.isPrivate && row.sourceType === 'PROFILE')
        .map((r) => String(r.id));
      const files = eligible.length
        ? await tx.profileNoteAttachment.findMany({
            where: { noteId: { in: eligible }, deletedAt: null },
            select: {
              id: true,
              noteId: true,
              fileName: true,
              fileSize: true,
              mimeType: true,
              createdAt: true,
            },
            orderBy: { createdAt: 'asc' },
          })
        : [];
      const privateIds = rows
        .filter((r) => r.isPrivate && r.sourceType === 'PROFILE')
        .map((r) => String(r.id));
      const hidden =
        privateIds.length && this.access.lease.kind !== 'CRB'
          ? await tx.$queryRaw<any[]>(
              Prisma.sql`SELECT id,"noteId","fileName",size AS "fileSize","mimeType","createdAt" FROM private_profile_note_attachments WHERE "tenantId"=${u.tenantId} AND "deletedAt" IS NULL AND "noteId" IN (${Prisma.join(privateIds)}) ORDER BY "createdAt"`,
            )
          : [];
      return rows.map((row) => ({
        ...row,
        legacyStageNote: row.sourceType === 'WORKFLOW_STAGE',
        attachments:
          row.sourceType === 'PROFILE'
            ? (row.isPrivate ? hidden : files).filter((f) => f.noteId === row.id)
            : [],
        attachmentsAvailable: row.sourceType === 'PROFILE' && this.access.lease.kind !== 'CRB',
        editable: false,
      }));
    });
  }
  // R2's one-off reminders remain readable alongside AO recurrence. Join
  // each reference to its own store, even when the two note IDs coincide.
  private async visibleReminders(tx: Tx, u: Actor, kind: NoteOwner, id: string) {
    await owner(tx, kind, id, u.tenantId);
    const admin = (await noteAdminTenants(tx, u.id)).includes(u.tenantId);
    const mayEdit = (await resolveEffectivePermissions(tx, u)).has(permission(kind, 'update'));
    return tx.$queryRaw<
      Array<{ id: string }>
    >(Prisma.sql`SELECT r.id,coalesce(r."noteId",r."privateNoteId") AS "noteId",
      r.status,r.version,r."remindAt",r."localDate",r."localTime",r."timeZone",r."createdAt",r."updatedAt",
      r."deliveredAt",r."suppressedAt",r."suppressedReason", r."completedAt", r."cancelledAt",
      (r.status='SCHEDULED' AND r."remindAt" <= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')) AS overdue,
      (r."privateNoteId" IS NULL AND r.status='SCHEDULED' AND ${mayEdit} AND (${admin} OR r."createdById"=${u.id})) AS "canManage",
      (r."privateNoteId" IS NULL AND r.status='SCHEDULED' AND (${admin} OR r."createdById"=${u.id} OR r."assigneeId"=${u.id})) AS "canComplete",
      CASE WHEN a.id IS NOT NULL THEN json_build_object('id',a.id,'firstName',a."firstName",'lastName',a."lastName") END AS assignee
      FROM profile_note_reminders r
      LEFT JOIN users a ON a.id=r."assigneeId" AND a."deletedAt" IS NULL AND EXISTS (
        SELECT 1 FROM tenant_memberships m WHERE m."userId"=a.id AND m."tenantId"=r."tenantId" AND m.status='ACTIVE')
      WHERE r."tenantId"=${u.tenantId} AND (
       (r."privateNoteId" IS NULL AND EXISTS (SELECT 1 FROM profile_notes pn
         WHERE pn.id=r."noteId" AND pn."ownerType"::text=${kind} AND pn."ownerId"=${id}
         AND pn."deletedAt" IS NULL AND coalesce(pn."sourceType",'PROFILE')='PROFILE'
         AND ${attributedToSql(profileNoteAttributionValues(), u.tenantId)}))
       OR (r."noteId" IS NULL AND EXISTS (SELECT 1 FROM private_profile_notes p
         WHERE p.id=r."privateNoteId" AND p."tenantId"=r."tenantId" AND p."ownerType"=${kind} AND p."ownerId"=${id}
         AND p."deletedAt" IS NULL AND p."sourceType"='PROFILE'
         AND (p."authorId"=${u.id} OR (${admin} AND p.visibility='AUTHOR_AND_TENANT_ADMINS')))))
      ORDER BY r."remindAt",r.id`);
  }
  reminders(u: Actor, kind: NoteOwner, id: string) {
    validate(kind, id);
    return this.access.run(u, false, permission(kind, 'read'), (tx) =>
      this.visibleReminders(tx, u, kind, id),
    );
  }
  reminderHistory(u: Actor, id: string) {
    return this.access.run(u, false, null, async (tx) => {
      const [ref] = await tx.$queryRaw<{ kind: NoteOwner; owner: string }[]>`SELECT
        coalesce(n."ownerType"::text,p."ownerType") AS kind,coalesce(n."ownerId",p."ownerId") AS owner
        FROM profile_note_reminders r LEFT JOIN profile_notes n ON n.id=r."noteId"
        LEFT JOIN private_profile_notes p ON p.id=r."privateNoteId" AND p."tenantId"=r."tenantId"
        WHERE r.id=${id} AND r."tenantId"=${u.tenantId}`;
      if (!ref || !NOTE_OWNERS.includes(ref.kind)) throw new NotFoundException();
      await actor(tx, u, permission(ref.kind, 'read'));
      const rows = await this.visibleReminders(tx, u, ref.kind, ref.owner);
      if (!rows.some((row) => row.id === id)) throw new NotFoundException();
      return tx.$queryRaw`SELECT id,action,version,"createdAt" FROM profile_note_reminder_events
        WHERE "reminderId"=${id} ORDER BY "createdAt",id`;
    });
  }
  async create(u: Actor, d: CreateProfileNoteDto) {
    validate(d.ownerType, d.ownerId);
    if (!d.text.trim() || d.isPrivate === null) throw new BadRequestException();
    if (this.access.lease.kind === 'CRB' && d.isPrivate) throw new ForbiddenException();
    return this.access.run(u, true, permission(d.ownerType, 'update'), async (tx) => {
      await owner(tx, d.ownerType, d.ownerId, u.tenantId);
      const id = randomUUID(),
        cat = d.category ?? 'GENERAL',
        priority = d.priority ?? 'MEDIUM',
        status = d.status ?? 'OPEN';
      if (d.isPrivate) {
        await parent(tx, u, 'private_profile_notes.ownerType/ownerId', d.ownerId, d.ownerType);
        await parent(tx, u, 'private_profile_notes.tenantId', u.tenantId);
        await parent(tx, u, 'private_profile_notes.authorId', u.id);
        await tx.$executeRaw`INSERT INTO private_profile_notes
       (id,"ownerType","ownerId","tenantId","authorId",text,visibility,category,priority,status,"sourceType","createdAt","updatedAt")
       VALUES(${id},${d.ownerType},${d.ownerId},${u.tenantId},${u.id},${d.text},'AUTHOR_AND_TENANT_ADMINS',
       ${cat},${priority},${status},'PROFILE',now(),now())`;
        await event(tx, id, u, 'CREATED');
      } else {
        await tx.$executeRaw`INSERT INTO profile_notes
        (id,"ownerType","ownerId","tenantId","createdById",text,category,priority,status,"sourceType","updatedAt")
        VALUES(${id},${d.ownerType}::"ProfileNoteOwner",${d.ownerId},${u.tenantId},${u.id},${d.text},
         ${cat}::"ProfileNoteCategory",${priority}::"ProfileNotePriority",${status}::"ProfileNoteStatus",'PROFILE',now())`;
      }
      return { ...d, id, isPrivate: !!d.isPrivate, createdById: u.id, sourceType: 'PROFILE' };
    });
  }
  async change(u: Actor, id: string, d: UpdateProfileNoteDto | null) {
    if (d && d.text !== undefined && !d.text?.trim()) throw new BadRequestException();
    return this.access.run(u, true, null, async (tx) => {
      const admin = (await noteAdminTenants(tx, u.id)).includes(u.tenantId);
      const priv =
        this.access.lease.kind === 'CRB'
          ? Prisma.empty
          : Prisma.sql`UNION ALL
       SELECT "ownerType","ownerId","authorId",true FROM private_profile_notes WHERE id=${id}
        AND "tenantId"=${u.tenantId} AND "deletedAt" IS NULL AND "sourceType"='PROFILE'
        AND ("authorId"=${u.id} OR (${admin} AND visibility='AUTHOR_AND_TENANT_ADMINS'))`;
      const candidates = await tx.$queryRaw<
        any[]
      >(Prisma.sql`SELECT "ownerType"::text AS kind,"ownerId","createdById",false AS private
      FROM profile_notes pn WHERE pn.id=${id} AND pn."deletedAt" IS NULL AND COALESCE(pn."sourceType",'PROFILE')='PROFILE'
      AND ${attributedToSql(profileNoteAttributionValues(), u.tenantId)} ${priv}`);
      if (candidates.length !== 1) throw new NotFoundException();
      const row = candidates[0];
      await owner(tx, row.kind, row.ownerId, u.tenantId);
      await actor(tx, u, permission(row.kind, 'update'));
      if (!mayModifyNote({ ...row, tenantId: u.tenantId }, u.id, admin ? [u.tenantId] : []))
        throw new ForbiddenException();
      if (d?.isPrivate !== undefined && d.isPrivate !== row.private)
        throw new ConflictException('Explicit publication required');
      const table = row.private ? Prisma.sql`private_profile_notes` : Prisma.sql`profile_notes`;
      const [live] = await tx.$queryRaw<any[]>(
        Prisma.sql`SELECT id FROM ${table} WHERE id=${id} AND "deletedAt" IS NULL FOR UPDATE`,
      );
      if (!live) throw new NotFoundException();
      if (!d)
        await parent(tx, u, (row.private ? 'private_profile_notes' : 'profile_notes') + '.deletedById', u.id);
      const fields = d
        ? Prisma.sql`text=coalesce(${d.text ?? null}::text,text),category=coalesce(${d.category ?? null}${row.private ? Prisma.sql`::text` : Prisma.sql`::"ProfileNoteCategory"`},category),
       priority=coalesce(${d.priority ?? null}${row.private ? Prisma.sql`::text` : Prisma.sql`::"ProfileNotePriority"`},priority),
       status=coalesce(${d.status ?? null}${row.private ? Prisma.sql`::text` : Prisma.sql`::"ProfileNoteStatus"`},status)`
        : Prisma.sql`"deletedAt"=now(),"deletedById"=${u.id}`;
      await tx.$executeRaw(Prisma.sql`UPDATE ${table} SET ${fields},"updatedAt"=now()
       ${row.private ? Prisma.empty : Prisma.sql`,"updatedById"=${u.id}`} WHERE id=${id}`);
      if (row.private) await event(tx, id, u, d ? 'EDITED' : 'DELETED');
      return { id };
    });
  }
}
