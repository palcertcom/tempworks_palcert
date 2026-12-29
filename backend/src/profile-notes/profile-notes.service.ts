import { Injectable, NotFoundException, ForbiddenException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../common/storage/storage.service';
import { decodeUploadFilename } from '../common/storage/multer.config';
import { fileNotFound, readConfidentialFile } from '../common/storage/confidential-file';
import { DocumentAccessPolicy, documentPrincipal } from '../documents/document-access.policy';
import { resolveEffectivePermissions } from '../auth/tenant-authority';
import {
  mayModifyNote, mayReadNote, noteAdminTenants, profileNotePrivacyWhere, legacyStageNotePrivacyWhere,
} from './note-access.policy';
import {
  attributedToSql, attributionMatches, profileNoteAttribution, profileNoteAttributionValues, stageNoteAttributionValues,
} from './note-attribution';
import { revalidateActorInTx } from '../auth/actor-revalidation';
import {
  CreateProfileNoteDto, UpdateProfileNoteDto,
  NoteOwner, NoteCategory, NotePriority, NoteStatus,
} from './dto/profile-note.dto';

/** Note actions. A note is part of its owner's profile: reading needs the
 *  owner module's `:read`, every write (create, edit, delete, attachment
 *  upload / removal) needs its `:update` — exactly what the profile pages
 *  already require before they offer the note editor (`canEdit(module)`). */
type NoteAction = 'read' | 'update';

const noteInclude = {
  createdBy: { select: { id: true, firstName: true, lastName: true, role: { select: { name: true } } } },
  updatedBy: { select: { id: true, firstName: true, lastName: true, role: { select: { name: true } } } },
  // Phase 4 (BD-32): soft-deleted attachments are kept but never listed.
  attachments: { where: { deletedAt: null }, orderBy: { createdAt: 'asc' as const } },
};

function ownerModule(ownerType: string): 'employees' | 'applicants' {
  return ownerType === 'EMPLOYEE' ? 'employees' : 'applicants';
}

function noteNotFound(): NotFoundException {
  return new NotFoundException({ code: 'NOTE.NOT_FOUND', message: 'Note not found' });
}

/**
 * Phase 1.2 (Package B7, REV-035) — profile notes and their attachments
 * share ONE authorisation rule (the attachment rule is never weaker than
 * the note rule):
 *
 *  1. Capability: the owner module's `:read` / `:update`, resolved like
 *     RolesGuard (the role held in the SELECTED tenant, its grants plus the
 *     home agency's overrides; the tenant "System Admin" role holds every
 *     capability inside its tenant, BD-01). A "Read Only" user can read
 *     notes but cannot create, edit or delete them or their attachments.
 *  2. Tenant scope: the owning employee / applicant must exist and belong
 *     to the caller's selected tenant — the same owner check as document
 *     uploads and note-attachment downloads (DocumentAccessPolicy
 *     assertCanAttach; PlatformAdmin authority: any tenant). A NULL tenant
 *     on either side no longer makes every profile reachable (BD-05).
 *     Scope is checked before capability, and a scope refusal is a 404
 *     (no existence oracle).
 *  3. Lifecycle: writes are conditional on the note being live, so an edit
 *     or attachment racing a deletion cannot touch a deleted note, and a
 *     second delete is a 404.
 *
 * Phase 4 (BD-30 / BD-32 / BD-33): on top of 1–3, the canonical note
 * policy (note-access.policy.ts) — private notes are visible only to their
 * author and System Admins of the owning tenant; editing, soft-deleting and
 * attachment changes need the author or such an administrator. A note the
 * caller may not read is "not found". Nothing is physically deleted (notes
 * and, from Phase 4, attachments are soft-deleted).
 *
 * Phase 5 (REV-061): ONE consistency rule on every path (note-attribution.ts).
 * A note belongs to its owner only when every tenant attribution it has
 * (own stamp, current owner and its agency, the employee an applicant owner
 * became, the original owner, the workflow assignment and its workflow)
 * names one tenant — the owner's. A note that fails it is excluded from the
 * list AND is "not found" on every direct endpoint (read, edit, delete,
 * attachment list / upload / download / removal); its attachments are never
 * more reachable than the note. Mutations are re-decided inside one
 * transaction after locking, in the same order as a conversion (owner row
 * FOR SHARE, then the note FOR UPDATE): the note is re-read (owner, privacy,
 * lifecycle), the scope, capability and attribution are re-checked, and the
 * caller's account and membership are re-read FOR SHARE — so a concurrent
 * conversion, owner reassignment, privacy change, soft delete or membership
 * revocation is either seen or waits. Authorship and history are never
 * rewritten.
 *
 * Unified view: the list of one person shows every note of that person's
 * lifecycle — profile notes of the applicant / candidate (both owner
 * types), of the employee it was converted into, and workflow stage notes
 * (from the unified store, plus historical candidate_stage_notes that have
 * not been carried over yet; a carried-over stage note is shown once).
 */
@Injectable()
export class ProfileNotesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  /** Also used by note reminders (Phase 6, TW-019). */
  async assertCapability(caller: any, ownerType: string, action: NoteAction, db: any = this.prisma): Promise<void> {
    const permission = `${ownerModule(ownerType)}:${action}`;
    // Phase 7A (BD-07): no role-name shortcut — System Admin needs the permission too.
    const effective = await resolveEffectivePermissions(db, caller);
    if (effective.has(permission)) return;
    throw new ForbiddenException({ code: 'NOTE.ACTION_NOT_PERMITTED', message: 'You are not permitted to perform this note action', params: { action } });
  }

  /** The owner must exist and be in the caller's tenant scope; returns its tenant. */
  private async ownerTenantInScope(caller: any, ownerType: string, ownerId: string, db: any = this.prisma): Promise<string | null> {
    const entityType = ownerType === 'EMPLOYEE' ? 'EMPLOYEE' : 'APPLICANT';
    const policy = new DocumentAccessPolicy(this.prisma);
    try {
      const owner = await policy.assertCanAttach(documentPrincipal(caller), entityType, ownerId, db);
      return owner.tenantId ?? null;
    } catch {
      throw new NotFoundException({ code: 'NOTE.OWNER_NOT_FOUND', message: `${ownerType.toLowerCase()} not found` });
    }
  }

  /** Scope first (404, so a refusal never confirms a foreign id), then capability (403). */
  private async authorize(caller: any, ownerType: string, ownerId: string, action: NoteAction, db: any = this.prisma): Promise<string | null> {
    if (!caller?.id) throw new ForbiddenException('Authentication required');
    const tenantId = await this.ownerTenantInScope(caller, ownerType, ownerId, db);
    await this.assertCapability(caller, ownerType, action, db);
    return tenantId;
  }

  /**
   * A live note the caller may act on: tenant scope + capability (as
   * before), then the canonical note policy. `action` 'read' needs read
   * access (private: author / owning-tenant admin); 'update' needs the
   * author or an owning-tenant admin. Private notes the caller may not read
   * are 404; a readable note the caller may not modify is 403.
   */
  /** Also used by note reminders (Phase 6, TW-019). */
  async liveNoteFor(caller: any, id: string, action: NoteAction, db: any = this.prisma): Promise<any> {
    const note: any = await db.profileNote.findFirst({ where: { id, deletedAt: null } });
    if (!note) throw noteNotFound();
    let ownerTenant: string | null;
    try {
      ownerTenant = await this.authorize(caller, note.ownerType, note.ownerId, action, db);
    } catch (e) {
      if (e instanceof NotFoundException) throw noteNotFound();
      throw e;
    }
    // REV-061: the note must be consistently attributed to its owner's tenant.
    if (!attributionMatches(await profileNoteAttribution(db, id), ownerTenant)) throw noteNotFound();
    note.__ownerTenant = ownerTenant;
    const admin = await noteAdminTenants(db, caller.id);
    if (!mayReadNote(note, caller.id, admin)) throw noteNotFound();
    if (action === 'update' && !mayModifyNote(note, caller.id, admin)) {
      throw new ForbiddenException({ code: 'NOTE.AUTHOR_OR_ADMIN_REQUIRED', message: 'Only the author or an administrator of the owning organisation can change this note' });
    }
    return note;
  }

  /**
   * Phase 5 (REV-061): run a note mutation inside one transaction, with the
   * authorization re-decided on locked, current rows. Lock order (owner row
   * FOR SHARE, then the note FOR UPDATE) is the conversion's, so the two
   * never deadlock; a conversion that moved the note meanwhile is seen as a
   * changed owner (409, retry on the current owner).
   */
  private async withNoteForUpdate<T>(caller: any, id: string, fn: (tx: any, note: any) => Promise<T>): Promise<T> {
    const pre = await this.liveNoteFor(caller, id, 'update');
    return (this.prisma as any).$transaction(async (tx: any) => {
      const ownerTable = Prisma.raw(pre.ownerType === 'EMPLOYEE' ? '"employees"' : '"applicants"');
      await tx.$queryRaw(Prisma.sql`SELECT 1 FROM ${ownerTable} WHERE "id" = ${pre.ownerId} FOR SHARE`);
      const live: Array<{ id: string }> = await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "profile_notes" WHERE "id" = ${id} AND "deletedAt" IS NULL FOR UPDATE`);
      if (!live.length) throw noteNotFound();
      const note: any = await tx.profileNote.findUnique({ where: { id } });
      if (!note || note.ownerType !== pre.ownerType || note.ownerId !== pre.ownerId) {
        throw new ConflictException({ code: 'NOTE.CHANGED', message: 'The note was changed by another request; reload and try again' });
      }
      // Scope + capability on the (now locked) owner, then attribution and policy on the current note.
      let ownerTenant: string | null;
      try {
        // On the transaction's own connection: a second pool connection per
        // request would exhaust the pool under parallel mutations.
        ownerTenant = await this.authorize(caller, note.ownerType, note.ownerId, 'update', tx);
      } catch (e) {
        if (e instanceof NotFoundException) throw noteNotFound();
        throw e;
      }
      if (ownerTenant !== pre.__ownerTenant) throw new ConflictException({ code: 'NOTE.CHANGED', message: 'The note was changed by another request; reload and try again' });
      if (!attributionMatches(await profileNoteAttribution(tx, id), ownerTenant)) throw noteNotFound();
      await revalidateActorInTx(tx, caller, { recordTenantId: ownerTenant });
      const admin = await noteAdminTenants(tx, caller.id);
      if (!mayReadNote(note, caller.id, admin)) throw noteNotFound();
      if (!mayModifyNote(note, caller.id, admin)) {
        throw new ForbiddenException({ code: 'NOTE.AUTHOR_OR_ADMIN_REQUIRED', message: 'Only the author or an administrator of the owning organisation can change this note' });
      }
      return fn(tx, note);
    }, { maxWait: 10_000, timeout: 30_000 });
  }

  /** REV-061: the subset of `ids` (profile notes) consistently attributed to `ownerTenant`. */
  private async attributedNoteIds(ids: string[], ownerTenant: string | null): Promise<Set<string>> {
    if (!ids.length) return new Set();
    const rows: Array<{ id: string }> = await (this.prisma as any).$queryRaw(Prisma.sql`
      SELECT pn."id" FROM "profile_notes" pn
       WHERE pn."id" = ANY(${ids}::text[]) AND ${attributedToSql(profileNoteAttributionValues('pn'), ownerTenant)}`);
    return new Set(rows.map((r) => r.id));
  }

  /** REV-062: the subset of `ids` (historical stage notes) consistently attributed to `ownerTenant`. */
  private async attributedStageNoteIds(ids: string[], ownerTenant: string | null): Promise<Set<string>> {
    if (!ids.length) return new Set();
    const rows: Array<{ id: string }> = await (this.prisma as any).$queryRaw(Prisma.sql`
      SELECT sn."id" FROM "candidate_stage_notes" sn
        JOIN "candidate_stage_progress" p ON p."id" = sn."progressId"
        JOIN "candidate_workflow_assignments" a ON a."id" = p."assignmentId"
       WHERE sn."id" = ANY(${ids}::text[]) AND ${attributedToSql(stageNoteAttributionValues('a'), ownerTenant)}`);
    return new Set(rows.map((r) => r.id));
  }

  /** The applicant / employee ids that make up one person's lifecycle. */
  private async lifecycleOf(ownerType: string, ownerId: string): Promise<{ employeeIds: string[]; applicantIds: string[] }> {
    if (ownerType === 'EMPLOYEE') {
      const apps: Array<{ id: string }> = await (this.prisma as any).applicant.findMany({ // @tenant-reviewed: bd33-note-lifecycle (owner already authorized; the applicant converted INTO this employee)
        where: { convertedToEmployeeId: ownerId }, select: { id: true },
      });
      return { employeeIds: [ownerId], applicantIds: apps.map((a) => a.id) };
    }
    return { employeeIds: [], applicantIds: [ownerId] };
  }

  private present(note: any, callerId: string, admin: readonly string[]) {
    return { ...note, editable: mayModifyNote(note, callerId, admin), legacyStageNote: false };
  }

  async listByOwner(ownerType: NoteOwner, ownerId: string, caller?: any) {
    const ownerTenant = await this.authorize(caller, ownerType, ownerId, 'read');
    const admin = await noteAdminTenants(this.prisma, caller.id);
    const { employeeIds, applicantIds } = await this.lifecycleOf(ownerType, ownerId);
    const owners: any[] = [];
    if (employeeIds.length) owners.push({ ownerType: 'EMPLOYEE', ownerId: { in: employeeIds } });
    if (applicantIds.length) owners.push({ ownerType: { in: ['APPLICANT', 'CANDIDATE'] }, ownerId: { in: applicantIds } });
    const candidates: any[] = await (this.prisma as any).profileNote.findMany({
      where: {
        deletedAt: null,
        AND: [
          { OR: owners },
          profileNotePrivacyWhere(caller.id, admin),
          // A note stamped with another tenant is never part of this profile (fail closed).
          ...(ownerTenant ? [{ OR: [{ tenantId: ownerTenant }, { tenantId: null }] }] : []),
        ],
      },
      orderBy: { createdAt: 'desc' },
      include: noteInclude,
    });
    // REV-061: and only notes whose every attribution names the owner's tenant.
    const consistent = await this.attributedNoteIds(candidates.map((n) => n.id), ownerTenant);
    const notes = candidates.filter((n) => consistent.has(n.id));
    // Historical stage notes not yet carried over into the unified store.
    let legacy: any[] = [];
    if (applicantIds.length) {
      const rows: any[] = await (this.prisma as any).candidateStageNote.findMany({ // @tenant-reviewed: bd32-unified-notes (candidate authorized above; assignment tenant must match the owner tenant)
        where: {
          deletedAt: null,
          progress: { assignment: { candidateId: { in: applicantIds }, ...(ownerTenant ? { OR: [{ tenantId: ownerTenant }, { tenantId: null }] } : {}) } },
          ...legacyStageNotePrivacyWhere(caller.id, admin),
        },
        include: {
          author: { select: { id: true, firstName: true, lastName: true, role: { select: { name: true } } } },
          progress: { select: { id: true, stageId: true, assignmentId: true, stage: { select: { name: true } }, assignment: { select: { tenantId: true } } } },
        },
        orderBy: { createdAt: 'desc' },
      });
      // REV-062: a historical stage note with conflicting attribution is never shown.
      const okStage = await this.attributedStageNoteIds(rows.map((r) => r.id), ownerTenant);
      rows.splice(0, rows.length, ...rows.filter((r) => okStage.has(r.id)));
      if (rows.length) {
        const carried: Array<{ sourceStageNoteId: string }> = await (this.prisma as any).profileNote.findMany({
          where: { sourceStageNoteId: { in: rows.map((r) => r.id) } }, select: { sourceStageNoteId: true },
        });
        const done = new Set(carried.map((c) => c.sourceStageNoteId));
        legacy = rows.filter((r) => !done.has(r.id)).map((r) => ({
          id: r.id,
          ownerType: 'CANDIDATE',
          ownerId: applicantIds[0],
          text: r.content,
          category: 'GENERAL', priority: 'MEDIUM', status: 'OPEN',
          tenantId: r.progress?.assignment?.tenantId ?? null,
          createdById: r.authorId, createdBy: r.author ?? null, updatedBy: null,
          createdAt: r.createdAt, updatedAt: r.updatedAt,
          isPrivate: r.isPrivate, sourceType: 'WORKFLOW_STAGE', sourceStageNoteId: r.id,
          workflowAssignmentId: r.progress?.assignmentId ?? null, workflowProgressId: r.progressId,
          workflowStageId: r.progress?.stageId ?? null, workflowStageName: r.progress?.stage?.name ?? null,
          attachments: [], legacyStageNote: true,
          // Soft-delete through the workflow note endpoint (author / owning-tenant admin); text is read-only.
          editable: mayModifyNote({ createdById: r.authorId, tenantId: r.progress?.assignment?.tenantId ?? ownerTenant }, caller.id, admin),
        }));
      }
    }
    return [...notes.map((n) => this.present(n, caller.id, admin)), ...legacy]
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  async create(dto: CreateProfileNoteDto, caller: any) {
    const entityTenantId = await this.authorize(caller, dto.ownerType, dto.ownerId, 'update');
    const admin = await noteAdminTenants(this.prisma, caller.id);
    // REV-061: written with the owner row locked FOR SHARE and the caller's
    // account / membership re-read, so a concurrent conversion, owner
    // reassignment or revocation is either seen or waits.
    const note = await (this.prisma as any).$transaction(async (tx: any) => {
      const ownerTable = Prisma.raw(dto.ownerType === 'EMPLOYEE' ? '"employees"' : '"applicants"');
      const owner: Array<{ deletedAt: Date | null }> = await tx.$queryRaw(Prisma.sql`SELECT "deletedAt" FROM ${ownerTable} WHERE "id" = ${dto.ownerId} FOR SHARE`);
      if (!owner.length || owner[0].deletedAt) throw new NotFoundException({ code: 'NOTE.OWNER_NOT_FOUND', message: `${String(dto.ownerType).toLowerCase()} not found` });
      const again = await this.authorize(caller, dto.ownerType, dto.ownerId, 'update', tx);
      if (again !== entityTenantId) throw new ConflictException({ code: 'NOTE.CHANGED', message: 'The profile was changed by another request; reload and try again' });
      await revalidateActorInTx(tx, caller, { recordTenantId: entityTenantId });
      return tx.profileNote.create({
      data: {
        ownerType: dto.ownerType,
        ownerId:   dto.ownerId,
        text:      dto.text,
        category:  dto.category ?? 'GENERAL',
        priority:  dto.priority ?? 'MEDIUM',
        status:    dto.status   ?? 'OPEN',
        isPrivate: dto.isPrivate === true,
        sourceType: 'PROFILE',
        // The owner's tenant only (never the caller's session tenant, BD-03).
        tenantId:  entityTenantId ?? null,
        createdById: caller.id,
      },
      include: noteInclude,
      });
    }, { maxWait: 10_000, timeout: 30_000 });
    return this.present(note, caller.id, admin);
  }

  async update(id: string, dto: UpdateProfileNoteDto, caller: any) {
    // Conditional write on the locked, re-authorized note (REV-061).
    const count = await this.withNoteForUpdate(caller, id, async (tx) => (await tx.profileNote.updateMany({
      where: { id, deletedAt: null },
      data: {
        ...(dto.text      !== undefined ? { text: dto.text }           : {}),
        ...(dto.category  !== undefined ? { category: dto.category }   : {}),
        ...(dto.priority  !== undefined ? { priority: dto.priority }   : {}),
        ...(dto.status    !== undefined ? { status: dto.status }       : {}),
        ...(dto.isPrivate !== undefined ? { isPrivate: dto.isPrivate } : {}),
        updatedById: caller.id,
      },
    })).count);
    if (count !== 1) throw noteNotFound();
    const admin = await noteAdminTenants(this.prisma, caller.id);
    return this.present(await (this.prisma as any).profileNote.findUnique({ where: { id }, include: noteInclude }), caller.id, admin);
  }

  async remove(id: string, caller: any) {
    // Conditional soft delete on the locked, re-authorized note (REV-061):
    // of two concurrent deletes exactly one succeeds.
    const count = await this.withNoteForUpdate(caller, id, async (tx) => (await tx.profileNote.updateMany({
      where: { id, deletedAt: null },
      data: { deletedAt: new Date(), deletedById: caller.id },
    })).count);
    if (count !== 1) throw noteNotFound();
    return { ok: true };
  }

  async addAttachment(
    noteId: string,
    file: { buffer: Buffer; originalname: string; mimetype: string; size: number },
    caller: any,
  ) {
    const note = await this.liveNoteFor(caller, noteId, 'update');
    const displayName = decodeUploadFilename(file.originalname);
    const upload = await this.storage.uploadFile(file.buffer, {
      keyPrefix: `profile-notes/${note.ownerType}/${note.ownerId}`,
      contentType: file.mimetype,
      originalName: displayName,
      inline: file.mimetype === 'application/pdf' || file.mimetype.startsWith('image/'),
    });
    try {
      // The note must still be live, consistently attributed and changeable
      // by the caller when the row is written (REV-061: the full decision is
      // re-made on the locked note; a concurrent delete precedes or waits).
      return await this.withNoteForUpdate(caller, noteId, async (tx) => {
        return tx.profileNoteAttachment.create({
          data: {
            noteId,
            fileUrl:  upload.url,
            fileName: displayName,
            fileSize: file.size,
            mimeType: file.mimetype,
          },
        });
      });
    } catch (e) {
      // Only the object THIS request just created is removed; never a historical one.
      await this.storage.deleteNow(upload.url).catch(() => undefined);
      throw e;
    }
  }

  /**
   * Phase 1.1-C (REV-026 / SEC-16): bytes of one note attachment for the
   * authorised file route. Stricter than the list check: the owning
   * employee / applicant must exist and belong to the caller's SELECTED
   * tenant (PlatformAdmin: any); a NULL-tenant owner is not reachable from a
   * tenant session. The note must be live. Every refusal is the same 404.
   */
  async readAttachmentFile(attachmentId: string, caller: any): Promise<{ buffer: Buffer; mimeType: string; name: string }> {
    const att: any = await (this.prisma as any).profileNoteAttachment.findUnique({
      where: { id: attachmentId },
      include: { note: { select: { id: true, ownerType: true, ownerId: true, deletedAt: true, isPrivate: true, createdById: true, tenantId: true } } },
    });
    if (!att || att.deletedAt || !att.note || att.note.deletedAt) throw fileNotFound();
    let ownerTenant: string | null;
    try {
      ownerTenant = await this.authorize(caller, att.note.ownerType, att.note.ownerId, 'read');
    } catch (e) {
      if (e instanceof NotFoundException) throw fileNotFound();
      throw e;
    }
    // REV-061: the parent note must be consistently attributed to the owner's tenant.
    if (!attributionMatches(await profileNoteAttribution(this.prisma, att.note.id), ownerTenant)) throw fileNotFound();
    // Phase 4 (BD-30): an attachment is never more visible than its note.
    if (!mayReadNote(att.note, caller.id, await noteAdminTenants(this.prisma, caller.id))) throw fileNotFound();
    const buffer = await readConfidentialFile(this.storage, att.fileUrl, `profile-note attachment ${att.id}`);
    return { buffer, mimeType: att.mimeType ?? 'application/octet-stream', name: att.fileName ?? 'attachment' };
  }

  async removeAttachment(attachmentId: string, caller: any) {
    const att: any = await (this.prisma as any).profileNoteAttachment.findUnique({
      where: { id: attachmentId },
      select: { id: true, noteId: true, deletedAt: true },
    });
    if (!att || att.deletedAt) throw new NotFoundException({ code: 'NOTE.ATTACHMENT_NOT_FOUND', message: 'Attachment not found' });
    // Same rule as the parent note (live note, capability, tenant scope,
    // author / owning-tenant admin).
    // Phase 4 (BD-32): soft delete — the attachment row and its object are kept.
    // Phase 5 (REV-061): on the locked, re-authorized parent note.
    const count = await this.withNoteForUpdate(caller, att.noteId, async (tx) => (await tx.profileNoteAttachment.updateMany({
      where: { id: attachmentId, noteId: att.noteId, deletedAt: null },
      data: { deletedAt: new Date(), deletedById: caller.id },
    })).count);
    if (count !== 1) throw new NotFoundException({ code: 'NOTE.ATTACHMENT_NOT_FOUND', message: 'Attachment not found' });
    return { ok: true };
  }
}
