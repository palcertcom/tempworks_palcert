import { Injectable, NotFoundException, ForbiddenException } from '@nestjs/common';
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

  private async assertCapability(caller: any, ownerType: string, action: NoteAction): Promise<void> {
    const permission = `${ownerModule(ownerType)}:${action}`;
    if (caller?.role === 'System Admin') return;
    const effective = await resolveEffectivePermissions(this.prisma as any, caller);
    if (effective.has(permission)) return;
    throw new ForbiddenException({ code: 'NOTE.ACTION_NOT_PERMITTED', message: 'You are not permitted to perform this note action', params: { action } });
  }

  /** The owner must exist and be in the caller's tenant scope; returns its tenant. */
  private async ownerTenantInScope(caller: any, ownerType: string, ownerId: string): Promise<string | null> {
    const entityType = ownerType === 'EMPLOYEE' ? 'EMPLOYEE' : 'APPLICANT';
    const policy = new DocumentAccessPolicy(this.prisma);
    try {
      const owner = await policy.assertCanAttach(documentPrincipal(caller), entityType, ownerId);
      return owner.tenantId ?? null;
    } catch {
      throw new NotFoundException({ code: 'NOTE.OWNER_NOT_FOUND', message: `${ownerType.toLowerCase()} not found` });
    }
  }

  /** Scope first (404, so a refusal never confirms a foreign id), then capability (403). */
  private async authorize(caller: any, ownerType: string, ownerId: string, action: NoteAction): Promise<string | null> {
    if (!caller?.id) throw new ForbiddenException('Authentication required');
    const tenantId = await this.ownerTenantInScope(caller, ownerType, ownerId);
    await this.assertCapability(caller, ownerType, action);
    return tenantId;
  }

  /**
   * A live note the caller may act on: tenant scope + capability (as
   * before), then the canonical note policy. `action` 'read' needs read
   * access (private: author / owning-tenant admin); 'update' needs the
   * author or an owning-tenant admin. Private notes the caller may not read
   * are 404; a readable note the caller may not modify is 403.
   */
  private async liveNoteFor(caller: any, id: string, action: NoteAction, db: any = this.prisma): Promise<any> {
    const note: any = await db.profileNote.findFirst({ where: { id, deletedAt: null } });
    if (!note) throw noteNotFound();
    try {
      await this.authorize(caller, note.ownerType, note.ownerId, action);
    } catch (e) {
      if (e instanceof NotFoundException) throw noteNotFound();
      throw e;
    }
    const admin = await noteAdminTenants(this.prisma, caller.id);
    if (!mayReadNote(note, caller.id, admin)) throw noteNotFound();
    if (action === 'update' && !mayModifyNote(note, caller.id, admin)) {
      throw new ForbiddenException({ code: 'NOTE.AUTHOR_OR_ADMIN_REQUIRED', message: 'Only the author or an administrator of the owning organisation can change this note' });
    }
    return note;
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
    const notes: any[] = await (this.prisma as any).profileNote.findMany({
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
    const note = await (this.prisma as any).profileNote.create({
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
    return this.present(note, caller.id, admin);
  }

  async update(id: string, dto: UpdateProfileNoteDto, caller: any) {
    await this.liveNoteFor(caller, id, 'update');
    // Conditional write: a note deleted in the meantime is not edited.
    const { count } = await (this.prisma as any).profileNote.updateMany({
      where: { id, deletedAt: null },
      data: {
        ...(dto.text      !== undefined ? { text: dto.text }           : {}),
        ...(dto.category  !== undefined ? { category: dto.category }   : {}),
        ...(dto.priority  !== undefined ? { priority: dto.priority }   : {}),
        ...(dto.status    !== undefined ? { status: dto.status }       : {}),
        ...(dto.isPrivate !== undefined ? { isPrivate: dto.isPrivate } : {}),
        updatedById: caller.id,
      },
    });
    if (count !== 1) throw noteNotFound();
    const admin = await noteAdminTenants(this.prisma, caller.id);
    return this.present(await (this.prisma as any).profileNote.findUnique({ where: { id }, include: noteInclude }), caller.id, admin);
  }

  async remove(id: string, caller: any) {
    await this.liveNoteFor(caller, id, 'update');
    // Conditional soft delete: of two concurrent deletes exactly one succeeds.
    const { count } = await (this.prisma as any).profileNote.updateMany({
      where: { id, deletedAt: null },
      data: { deletedAt: new Date(), deletedById: caller.id },
    });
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
      // The note must still be live when the row is written (row lock, so a
      // concurrent delete either precedes and wins, or waits).
      return await (this.prisma as any).$transaction(async (tx: any) => {
        const live: Array<{ id: string }> = await tx.$queryRaw`SELECT "id" FROM "profile_notes" WHERE "id" = ${noteId} AND "deletedAt" IS NULL FOR UPDATE`;
        if (!live.length) throw noteNotFound();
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
    try {
      await this.authorize(caller, att.note.ownerType, att.note.ownerId, 'read');
    } catch (e) {
      if (e instanceof NotFoundException) throw fileNotFound();
      throw e;
    }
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
    await this.liveNoteFor(caller, att.noteId, 'update');
    // Phase 4 (BD-32): soft delete — the attachment row and its object are kept.
    const { count } = await (this.prisma as any).profileNoteAttachment.updateMany({
      where: { id: attachmentId, noteId: att.noteId, deletedAt: null, note: { deletedAt: null } },
      data: { deletedAt: new Date(), deletedById: caller.id },
    });
    if (count !== 1) throw new NotFoundException({ code: 'NOTE.ATTACHMENT_NOT_FOUND', message: 'Attachment not found' });
    return { ok: true };
  }
}
