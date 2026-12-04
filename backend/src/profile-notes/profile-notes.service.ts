import { Injectable, NotFoundException, ForbiddenException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../common/storage/storage.service';
import { decodeUploadFilename } from '../common/storage/multer.config';
import { fileNotFound, readConfidentialFile } from '../common/storage/confidential-file';
import { DocumentAccessPolicy, documentPrincipal } from '../documents/document-access.policy';
import { resolveEffectivePermissions } from '../auth/tenant-authority';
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
  attachments: { orderBy: { createdAt: 'asc' as const } },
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
 * No author or privacy rule is introduced (pending decisions); historical
 * notes are untouched.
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

  /** A live note the caller may act on with `action`; 404 when absent or out of scope. */
  private async liveNoteFor(caller: any, id: string, action: NoteAction): Promise<any> {
    const note: any = await (this.prisma as any).profileNote.findFirst({ where: { id, deletedAt: null } });
    if (!note) throw noteNotFound();
    try {
      await this.authorize(caller, note.ownerType, note.ownerId, action);
    } catch (e) {
      if (e instanceof NotFoundException) throw noteNotFound();
      throw e;
    }
    return note;
  }

  async listByOwner(ownerType: NoteOwner, ownerId: string, caller?: any) {
    await this.authorize(caller, ownerType, ownerId, 'read');
    return (this.prisma as any).profileNote.findMany({
      where: { ownerType, ownerId, deletedAt: null },
      orderBy: { createdAt: 'desc' },
      include: noteInclude,
    });
  }

  async create(dto: CreateProfileNoteDto, caller: any) {
    const entityTenantId = await this.authorize(caller, dto.ownerType, dto.ownerId, 'update');
    return (this.prisma as any).profileNote.create({
      data: {
        ownerType: dto.ownerType,
        ownerId:   dto.ownerId,
        text:      dto.text,
        category:  dto.category ?? 'GENERAL',
        priority:  dto.priority ?? 'MEDIUM',
        status:    dto.status   ?? 'OPEN',
        // The owner's tenant only (never the caller's session tenant, BD-03).
        tenantId:  entityTenantId ?? null,
        createdById: caller.id,
      },
      include: noteInclude,
    });
  }

  async update(id: string, dto: UpdateProfileNoteDto, caller: any) {
    await this.liveNoteFor(caller, id, 'update');
    // Conditional write: a note deleted in the meantime is not edited.
    const { count } = await (this.prisma as any).profileNote.updateMany({
      where: { id, deletedAt: null },
      data: {
        ...(dto.text     !== undefined ? { text: dto.text }         : {}),
        ...(dto.category !== undefined ? { category: dto.category } : {}),
        ...(dto.priority !== undefined ? { priority: dto.priority } : {}),
        ...(dto.status   !== undefined ? { status: dto.status }     : {}),
        updatedById: caller.id,
      },
    });
    if (count !== 1) throw noteNotFound();
    return (this.prisma as any).profileNote.findUnique({ where: { id }, include: noteInclude });
  }

  async remove(id: string, caller: any) {
    await this.liveNoteFor(caller, id, 'update');
    // Conditional soft delete: of two concurrent deletes exactly one succeeds.
    const { count } = await (this.prisma as any).profileNote.updateMany({
      where: { id, deletedAt: null },
      data: { deletedAt: new Date() },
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
      include: { note: { select: { ownerType: true, ownerId: true, deletedAt: true } } },
    });
    if (!att || !att.note || att.note.deletedAt) throw fileNotFound();
    try {
      await this.authorize(caller, att.note.ownerType, att.note.ownerId, 'read');
    } catch (e) {
      if (e instanceof NotFoundException) throw fileNotFound();
      throw e;
    }
    const buffer = await readConfidentialFile(this.storage, att.fileUrl, `profile-note attachment ${att.id}`);
    return { buffer, mimeType: att.mimeType ?? 'application/octet-stream', name: att.fileName ?? 'attachment' };
  }

  async removeAttachment(attachmentId: string, caller: any) {
    const att: any = await (this.prisma as any).profileNoteAttachment.findUnique({
      where: { id: attachmentId },
      select: { id: true, noteId: true },
    });
    if (!att) throw new NotFoundException({ code: 'NOTE.ATTACHMENT_NOT_FOUND', message: 'Attachment not found' });
    // Same rule as the parent note (live note, capability, tenant scope).
    await this.liveNoteFor(caller, att.noteId, 'update');
    const { count } = await (this.prisma as any).profileNoteAttachment.deleteMany({
      where: { id: attachmentId, noteId: att.noteId, note: { deletedAt: null } },
    });
    if (count !== 1) throw new NotFoundException({ code: 'NOTE.ATTACHMENT_NOT_FOUND', message: 'Attachment not found' });
    return { ok: true };
  }
}
