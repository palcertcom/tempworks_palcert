import { Injectable, NotFoundException, ConflictException, BadRequestException, ForbiddenException, Logger, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { PilotPrismaAccessor } from '../saas/prisma/pilot-prisma.accessor';
import { getPilotScope, PilotScope } from '../saas/prisma/tenant-pilot-scope';
import { buildSuperUserTenantWhereDirect, assertRequestedTenantExists } from '../saas/prisma/super-user-tenant-filter';
import { TenantAuditLogService } from '../saas/audit/tenant-audit-log.service';
import { NotificationsService } from '../notifications/notifications.service';
import { NOTIF_EVENTS } from '../notifications/notification-events';
import {
  CreateWorkflowDto,
  CreateWorkflowStageDto,
  UpdateWorkflowStageProgressDto,
  CreateStageNoteDto,
  CreateStageApprovalDto,
  AssignCandidateToWorkflowDto,
  AssignEmployeeToWorkflowDto,
} from './dto/create-pipeline.dto';
import {
  WorkflowScope, resolveWorkflowScope, asPilotScope, personWhere, candidateAssignmentWhere,
  employeeAssignmentWhere, workflowReadWhere as policyWorkflowReadWhere,
  workflowMutateWhere as policyWorkflowMutateWhere, globalTemplateReadOnly, tenantMemberIds,
  userNotTenantMember, pickStageFields, personTenantOf, 
} from './workflow-access.policy';
import { requireMutationTenant, resolveEffectivePermissions } from '../auth/tenant-authority';
import { currentWorkflowPrincipal } from './workflow-access.policy';
import { mayModifyNote, mayReadNote, noteAdminTenants } from '../profile-notes/note-access.policy';
import { NoteReaderPrincipal, readCandidateNotes, UnifiedCandidateNote } from '../profile-notes/unified-notes.reader';
import { Prisma } from '@prisma/client';
import { carryOverStageNotes } from '../profile-notes/stage-note-carryover';
import {
  attributionMatches, authoritativeSql, consistentSql, profileNoteAttribution, stageNoteAttribution, stageNoteAttributionValues,
} from '../profile-notes/note-attribution';
import { revalidateActorInTx } from '../auth/actor-revalidation';
import { CONFIGURATION_REASONS, RequirementSubject, resolveRequiredDocuments, subjectKey } from '../documents/required-documents.resolver';
import { isExpiredAt } from '../documents/document-expiry';
import { guardString, guardBoolean, guardInt, guardStringArray, guardObject } from '../common/validation/body-guards';
import { missingPersonLabel, personRowVisible, workflowPersonMissingError } from './workflow-orphan';
import { isAoProjection } from '../ao/legacy-fields';
/** Every value of the CandidateProgressStatus enum (B5: PATCH progress is validated against it). */
const PROGRESS_STATUSES = ['ACTIVE', 'IN_PROGRESS', 'COMPLETED', 'SKIPPED', 'BLOCKED'] as const;
/** A progress row the candidate is still "in" (not yet left). */
const OPEN_PROGRESS = ['ACTIVE', 'IN_PROGRESS', 'BLOCKED'];
/** A progress row the candidate is currently working on. */
const ACTIVE_PROGRESS = ['ACTIVE', 'IN_PROGRESS'];

const WORKFLOW_STAGE_INCLUDE = {
  assignedUsers: { include: { user: { select: { id: true, firstName: true, lastName: true, email: true } } } },
  requiredDocs: { include: { documentType: { select: { id: true, name: true, category: true } } } },
  _count: { select: { candidateProgress: true } },
} as const;

const WORKFLOW_INCLUDE = {
  stages: { orderBy: { order: 'asc' as const }, include: WORKFLOW_STAGE_INCLUDE },
  _count: { select: { assignments: true } },
  createdBy: { select: { id: true, firstName: true, lastName: true } },
} as const;

/**
 * Phase 2.61 — Pipeline reads-first TenantPrisma pilot.
 *
 * Workflow / WorkflowStage configuration is GLOBAL by design today
 * (no `tenantId` column; intentionally cross-tenant config like
 * DocumentType). Workflow CRUD therefore stays on `legacyPrisma`
 * and is tagged `phase261-pipeline-mutation-deferred`.
 *
 * The tenant-bound surface is the *assignment* layer:
 * `CandidateWorkflowAssignment` and `EmployeeWorkflowAssignment`
 * both carry a denormalised `tenantId` (Phase 2.3). Phase 2.61
 * applies `scope.tenantWhere()` to assignment-driven read paths
 * (`getWorkflowCandidates`, `getWorkflowBoardView`,
 * `getWorkflowStats`) so a tenant-A actor cannot see tenant-B
 * candidates inside a globally-defined workflow.
 *
 * Mutation parent gates and transition flow are deferred to the
 * pipeline mutation pilot (next phase) — tag
 * `phase261-pipeline-transition-deferred`. Stage-progress audit
 * emission stays on `legacyPrisma.auditLog.create` — tag
 * `phase261-pipeline-audit-log`.
 */
@Injectable()
export class WorkflowService {
  constructor(
    private legacyPrisma: PrismaService,
    private pilot: PilotPrismaAccessor,
    private tenantAuditLog: TenantAuditLogService,
    @Optional() private notifications?: NotificationsService,
  ) {}

  private readonly logger = new Logger('WorkflowService');

  /** Helpers to resolve the audience for pipeline emissions.
   *  RESPONSIBLE users do the day-to-day work in the stage; APPROVERs
   *  sign off. Returning both is the safe default — emitters narrow by
   *  passing a specific role list when they need it. */
  private async stageAssigneeIds(stageId: string, roles?: Array<'RESPONSIBLE' | 'APPROVER' | 'REVIEWER'>): Promise<string[]> {
    const where: any = { stageId };
    if (roles?.length) where.role = { in: roles };
    const rows = await this.prisma.workflowStageUser.findMany({
      where,
      select: { userId: true },
    });
    return Array.from(new Set(rows.map(r => r.userId)));
  }

  /** Users with explicit access to a private workflow. Used as the
   *  broad audience for cross-stage events (rejection, flagging). */
  private async workflowAudienceIds(workflowId: string): Promise<string[]> {
    const rows = await this.prisma.workflowAccessUser.findMany({
      where: { workflowId },
      select: { userId: true },
    });
    return Array.from(new Set(rows.map(r => r.userId)));
  }

  /** Resolve a workflow's display name for notification text. Falls
   *  back to the id if the row was deleted between mutation and
   *  notification — never throws. */
  private async workflowNameOrId(workflowId: string): Promise<string> {
    const row = await this.prisma.workflow.findUnique({
      where: { id: workflowId },
      select: { name: true },
    }).catch(() => null);
    return row?.name ?? workflowId;
  }

  private get prisma(): PrismaService {
    return this.pilot.client();
  }

  /**
   * Phase 1.2 (B1): the effective workflow scope — the active pilot scope,
   * else the request principal (WorkflowAccessPolicy). Never a role name.
   */
  private ws(): WorkflowScope {
    return resolveWorkflowScope(getPilotScope(this.pilot, 'pipeline'));
  }

  private scope(): PilotScope {
    return asPilotScope(this.ws());
  }

  /** The tenant a non-platform caller works in (null: platform, all tenants). */
  private tid(): string | null {
    return this.ws().tenantId;
  }

  /**
   * B2 / BD-05 — the tenant a NEW tenant-owned workflow record is written to.
   * Non-platform principals: their session tenant (required). Platform
   * principals: their session tenant, else none (a global template — the
   * existing platform semantics; BD-06 pending, nothing new added).
   */
  private mutationTenant(callerTenantId?: string | null): string | null {
    const s = this.ws();
    if (s.kind === 'tenant' || s.kind === 'pilot') return s.tenantId;
    if (s.kind === 'platform') return (callerTenantId ?? '').toString().trim() || null;
    return requireMutationTenant(null);
  }

  /** B6 / SEC-34: every user must be a member of the workflow's tenant (global template: platform config, not checked here). */
  private async assertTenantMembers(workflowTenantId: string | null, userIds: string[] | undefined | null): Promise<void> {
    if (!workflowTenantId || !userIds?.length) return;
    const ok = await tenantMemberIds(this.legacyPrisma, workflowTenantId, userIds);
    const bad = [...new Set(userIds)].filter((u) => !ok.has(u));
    if (bad.length) userNotTenantMember(bad);
  }

  /**
   * B7 (REV-035) — stage notes on read paths. Phase 1.2 adds NO privacy
   * semantics: who may see a note marked private is BD-30 / BD-32 (open), so
   * each path keeps its existing private-note behaviour (the board hides
   * private notes; the candidate-assignment and stage-detail views show them
   * to the tenant). What Phase 1.2 does add: every note path is tenant-scoped
   * through its progress → assignment, and a soft-deleted note is never
   * returned (the stage-detail view used to return deleted notes).
   */
  //
  // Phase 4 (BD-30 / BD-32): stage notes live in the unified ProfileNote
  // store. Every read path (board, stage details, candidate assignments,
  // View All) goes through readCandidateNotes, which applies tenant scope and
  // the canonical note policy (private: author / owning-tenant System Admin)
  // BEFORE any limit; the per-progress Prisma `notes` includes are gone.

  /** The principal of the note reader for the current request. */
  private async noteReader(caller?: any): Promise<NoteReaderPrincipal> {
    const userId: string | null = caller?.id ?? currentWorkflowPrincipal()?.userId ?? null;
    const adminTenants = await noteAdminTenants(this.legacyPrisma, userId);
    let includeProfileNotes = false;
    // Phase 7A (BD-07): applicants:read decides for every role, System Admin included.
    if (caller) {
      const perms = await resolveEffectivePermissions(this.legacyPrisma as any, caller).catch(() => new Set<string>());
      includeProfileNotes = perms.has('applicants:read');
    }
    return { userId, adminTenants, tenantId: this.tid(), includeProfileNotes };
  }

  /** Stage-note response shape (compatible with the former candidate_stage_notes rows). */
  private static presentStageNote(n: UnifiedCandidateNote) {
    return {
      id: n.id, progressId: n.progressId, content: n.content, isPrivate: n.isPrivate,
      authorId: n.authorId, author: n.author, createdAt: n.createdAt, updatedAt: n.updatedAt,
      stageId: n.stageId, stageName: n.stageName, sourceType: n.sourceType,
      legacyStageNote: n.legacyStageNote, editable: n.editable,
    };
  }

  /** The effective tenant of a candidate assignment: its stamp, else its candidate's, else its workflow's. */
  private async assignmentTenantOf(assignmentId: string): Promise<string | null> {
    const a: any = await this.legacyPrisma.candidateWorkflowAssignment.findUnique({ // @tenant-reviewed: phase12-workflow-policy (id already passed the tenant gate)
      where: { id: assignmentId },
      select: {
        tenantId: true,
        candidate: { select: { tenantId: true, agency: { select: { tenantId: true } } } },
        workflow: { select: { tenantId: true } },
      },
    });
    return a?.tenantId ?? personTenantOf(a?.candidate) ?? a?.workflow?.tenantId ?? null;
  }

  /**
   * Phase 1.3 (REV-042) — workflow CONFIGURATION lock. Transitions (advance,
   * PATCH progress) and approval decisions take it SHARED for the workflow
   * they read the gate configuration of; changes to that configuration
   * (stage approvers / responsible users, approval mode, minimum approvals,
   * stage activation, stage deletion and order) take it EXCLUSIVE. A
   * transition therefore never decides on an approver list or approval rule
   * that a concurrent configuration change is replacing: it runs entirely
   * before or entirely after that change. Transaction-scoped (released on
   * commit / rollback); lock order is always candidate lock → config lock.
   */
  private async lockWorkflowConfig(tx: any, workflowId: string, mode: 'shared' | 'exclusive'): Promise<void> {
    const key = 'tw:wf-config:' + workflowId;
    if (mode === 'shared') await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended(${key}, 0))`;
    else await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
  }

  /**
   * B5 (SEC-33) + B6 (SEC-34) — THE transition policy. Every path that takes a
   * candidate OUT of a stage — advance, and PATCH progress to COMPLETED or
   * SKIPPED — calls this with the source progress (stage.assignedUsers and
   * approvals loaded). The rules are the existing advance rules, unchanged:
   *   1. approvers configured → the approval gate (ANY: minApprovals distinct
   *      configured approvers; ALL: every configured approver);
   *   2. otherwise, unless the stage is "any responsible", only a RESPONSIBLE
   *      user may move the candidate on.
   * B6: an approval counts only when its author is a CURRENT member of the
   * assignment's tenant (a foreign or since-removed approver never opens the
   * gate).
   *
   * Phase 4 (BD-31, approved 2026-12-05) — for every FORWARD transition
   * (completing the stage, or advancing to a later stage):
   *   3. a stage flagged requiresApproval with NO eligible approver (none
   *      configured, or none a current member of the assignment's tenant) is
   *      improperly configured and cannot be completed;
   *   4. the mandatory documents (BD-20: stage ∪ job type ∪ job ad, resolved
   *      by the canonical resolver) must all be SATISFIED; the satisfying
   *      documents are held FOR SHARE until the transition commits, so a
   *      concurrent archive / delete / reversal cannot interleave.
   * Backward transitions keep the pre-Phase-4 rules (1 and 2) unchanged
   * (BD-31: backward / reopen semantics are not decided).
   */
  private async assertMayLeaveStage(
    source: any, actorId: string | undefined, assignmentTenant: string | null,
    forward?: { tx: any; candidateId: string },
  ): Promise<void> {
    const srcStage = source.stage;
    const srcApprovers   = (srcStage.assignedUsers ?? []).filter((u: any) => u.role === 'APPROVER' || u.role === 'REVIEWER');
    const srcResponsible = (srcStage.assignedUsers ?? []).filter((u: any) => u.role === 'RESPONSIBLE');

    if (forward && srcStage.requiresApproval) {
      const configured = [...new Set<string>(srcApprovers.map((u: any) => u.userId))];
      const eligible = assignmentTenant && configured.length
        ? await tenantMemberIds(this.legacyPrisma, assignmentTenant, configured)
        : new Set(configured);
      if (eligible.size === 0) {
        throw new ConflictException({
          code: 'WORKFLOW.STAGE_HAS_NO_ELIGIBLE_APPROVERS',
          message: `Stage "${srcStage.name}" requires approval but has no eligible approver; it cannot be completed until an approver is configured.`,
          params: { stageName: srcStage.name },
        });
      }
    }

    if (srcApprovers.length > 0) {
      const approverIds = new Set(srcApprovers.map((u: any) => u.userId));
      let approvedBy = new Set<string>(
        (source.approvals ?? [])
          .filter((a: any) => a.decision === 'APPROVED' && a.approvedById && approverIds.has(a.approvedById))
          .map((a: any) => a.approvedById as string),
      );
      if (assignmentTenant && approvedBy.size) {
        const members = await tenantMemberIds(this.legacyPrisma, assignmentTenant, [...approvedBy]);
        approvedBy = new Set([...approvedBy].filter((u) => members.has(u)));
      }
      const mode = String(srcStage.approvalMode ?? 'ANY').toUpperCase();
      const required = mode === 'ALL'
        ? srcApprovers.length
        : Math.max(1, Math.min(Number(srcStage.minApprovals ?? 1) || 1, srcApprovers.length));
      if (approvedBy.size < required) {
        throw new ForbiddenException({
          code: 'WORKFLOW.APPROVAL_PENDING',
          message:
            `Stage "${srcStage.name}" is awaiting approval. ` +
            `${approvedBy.size} of ${required} required approver(s) have approved` +
            (mode === 'ALL' ? ' (mode: All approvers).' : '.'),
          params: { stageName: srcStage.name, approved: approvedBy.size, required, mode },
        });
      }
    }

    const hasApprovers = srcApprovers.length > 0 && srcStage.requiresApproval;
    if (!hasApprovers && !srcStage.responsibleAny && srcResponsible.length > 0) {
      const allowed = new Set(srcResponsible.map((u: any) => u.userId));
      if (!actorId || !allowed.has(actorId)) {
        throw new ForbiddenException({
          code: 'WORKFLOW.RESPONSIBLE_ONLY',
          message: `Only the responsible users assigned to "${srcStage.name}" may advance the candidate.`,
          params: { stageName: srcStage.name },
        });
      }
    }

    if (forward) await this.assertStageDocumentsSatisfied(forward.tx, forward.candidateId, srcStage, assignmentTenant);
  }

  /**
   * Phase 4 (BD-31 + BD-20): the documents gate of a forward transition. The
   * canonical resolver decides (VERIFIED, owned, in tenant, not expired /
   * archived / deleted; PENDING and procurement never satisfy). The
   * satisfying documents are then locked FOR SHARE in the transition's
   * transaction and re-checked, so they cannot be archived, deleted or
   * reverted between the decision and the commit.
   */
  private async assertStageDocumentsSatisfied(tx: any, candidateId: string, stage: any, assignmentTenant: string | null): Promise<void> {
    // Phase 5 (REV-063): the inputs of the requirement set are locked before
    // it is resolved, so a concurrent change of the candidate's job type /
    // job ad, of the job type's or job ad's list, or of a document type's
    // identity either commits first (and is seen) or waits for the
    // transition. Stage requirements are covered by the workflow
    // configuration lock the caller holds (REV-042: their changes take it
    // exclusively).
    await tx.$queryRaw`SELECT 1 FROM "applicants" WHERE "id" = ${candidateId} FOR SHARE`;
    const cand: any = await tx.applicant.findUnique({ // @tenant-reviewed: phase4-transition-gate (candidate of an assignment that passed the tenant gate)
      where: { id: candidateId },
      select: { id: true, jobTypeId: true, jobAdId: true, tenantId: true, agency: { select: { tenantId: true } } },
    });
    if (!cand) return;
    if (cand.jobTypeId) await tx.$queryRaw`SELECT 1 FROM "job_types" WHERE "id" = ${cand.jobTypeId} FOR SHARE`;
    if (cand.jobAdId) await tx.$queryRaw`SELECT 1 FROM "job_ads" WHERE "id" = ${cand.jobAdId} FOR SHARE`;
    const subject: RequirementSubject = {
      kind: 'APPLICANT', id: cand.id, tenantId: personTenantOf(cand) ?? assignmentTenant,
      jobTypeId: cand.jobTypeId, jobAdId: cand.jobAdId, stageId: stage.id,
    };
    const refuse = (summary: { requirements: any[]; invalid: number }) => {
      const missing = summary.requirements.filter((x) => x.state !== 'SATISFIED');
      const structured = missing.map((m) => ({ documentTypeId: m.documentTypeId, name: m.documentTypeName, state: m.state, reason: m.reason, sources: m.sources }));
      if (summary.invalid > 0) {
        // REV-063: invalid configuration is never treated as "no requirement".
        const bad = missing.filter((m) => m.reason && CONFIGURATION_REASONS.has(m.reason));
        throw new ConflictException({
          code: 'WORKFLOW.REQUIRED_DOCUMENTS_CONFIG_INVALID',
          message: `Stage "${stage.name}" cannot be completed: the mandatory-document configuration is invalid (${bad.length} entr${bad.length === 1 ? 'y' : 'ies'}). An authorized user must correct the stage, job type or job ad configuration.`,
          params: { stageName: stage.name, count: bad.length, documents: bad.map((m) => m.documentTypeName || m.reason).join(', '), missing: structured },
        });
      }
      throw new ConflictException({
        code: 'WORKFLOW.REQUIRED_DOCUMENTS_MISSING',
        message: `Stage "${stage.name}" cannot be completed: ${missing.length} mandatory document(s) are not verified (${missing.map((m) => m.documentTypeName).join(', ')}).`,
        params: {
          stageName: stage.name, count: missing.length, documents: missing.map((m) => m.documentTypeName).join(', '),
          // Structured list for the UI (the error envelope carries only code / message / params).
          missing: structured,
        },
      });
    };
    const first = (await resolveRequiredDocuments(tx, [subject])).get(subjectKey(subject))!;
    if (!first.complete) refuse(first);
    // Lock the document types and the satisfying documents, then decide
    // AGAIN on the locked rows: a document whose expiry, type, owner,
    // tenant, status, archive or deletion changed meanwhile is seen.
    const typeIds = first.requirements.map((x) => x.documentTypeId).filter((x): x is string => !!x);
    if (typeIds.length) await tx.$queryRaw`SELECT 1 FROM "document_types" WHERE "id" = ANY(${typeIds}::text[]) FOR SHARE`;
    const docIds = first.requirements.map((x) => x.documentId).filter((x): x is string => !!x);
    if (docIds.length) await tx.$queryRaw`SELECT 1 FROM "documents" WHERE "id" = ANY(${docIds}::text[]) FOR SHARE`;
    const again = (await resolveRequiredDocuments(tx, [subject])).get(subjectKey(subject))!;
    if (!again.complete) refuse(again);
    // Every document the final decision relies on must be one of the locked
    // rows and still match on every field (defence in depth).
    const finalIds = again.requirements.map((x) => x.documentId).filter((x): x is string => !!x);
    if (finalIds.some((id) => !docIds.includes(id))) {
      await tx.$queryRaw`SELECT 1 FROM "documents" WHERE "id" = ANY(${finalIds}::text[]) FOR SHARE`;
    }
    if (finalIds.length) {
      const rows: any[] = await tx.$queryRaw`SELECT "id", "documentTypeId", "entityType"::text AS "entityType", "entityId", "tenantId", "status"::text AS "status", "expiryDate", "archivedAt", "deletedAt"
         FROM "documents" WHERE "id" = ANY(${finalIds}::text[])`;
      const byId = new Map(rows.map((d) => [d.id, d]));
      const now = new Date();
      for (const r of again.requirements) {
        const d = r.documentId ? byId.get(r.documentId) : null;
        const ok = !!d && d.documentTypeId === r.documentTypeId && d.entityType === 'APPLICANT' && d.entityId === cand.id
          && (d.tenantId === null || d.tenantId === subject.tenantId) && d.status === 'VERIFIED'
          && !d.archivedAt && !d.deletedAt && !isExpiredAt(d.expiryDate, now);
        if (!ok) refuse({ requirements: [{ ...r, state: 'MISSING', reason: 'NONE' }], invalid: 0 });
      }
    }
  }

  /**
   * Phase 4 (BD-31): stage skipping is prohibited. A forward move into
   * `target` is allowed only when every ACTIVE stage ordered before it is
   * done — the source stage being completed now, every other one COMPLETED
   * (or, historically, SKIPPED: existing rows are preserved, new SKIPPED
   * writes are refused). Backward moves are not judged here (unchanged).
   */
  private assertNoSkip(stages: any[], progressRows: any[], target: any, sourceStageId: string | null): void {
    const done = new Set(progressRows.filter((p: any) => ['COMPLETED', 'SKIPPED'].includes(String(p.status))).map((p: any) => p.stageId));
    if (sourceStageId) done.add(sourceStageId);
    const pending = stages.filter((s: any) => s.isActive !== false && s.order < target.order && !done.has(s.id));
    if (pending.length) {
      const next = pending.sort((a: any, b: any) => a.order - b.order)[0];
      throw new ConflictException({
        code: 'WORKFLOW.STAGE_SKIP_NOT_ALLOWED',
        message: `Stages cannot be skipped: "${next.name}" must be completed before "${target.name}".`,
        params: { stageName: next.name, targetStage: target.name },
      });
    }
  }

  /**
   * Phase 2.62 — single audit emission hook. Routes every pipeline
   * audit row through `TenantAuditLogService.write` so the row
   * carries `tenantId` when the audit pilot is on + an ALS frame is
   * present. With `TENANT_AUDIT_LOG_PILOT_ENABLED=false` (default)
   * the row is written with NO `tenantId` — legacy/NULL-tenant
   * compatible. Rejected mutations short-circuit BEFORE this is
   * called, so denied attempts never emit audit rows.
   * Tag: phase262-pipeline-audit-log-pilot.
   */
  private async auditLog(
    userId: string | undefined | null,
    action: string,
    entity: string,
    entityId: string,
    changes?: Record<string, any>,
  ): Promise<void> {
    await this.tenantAuditLog.write({ userId, action, entity, entityId, changes });
  }

  /** Phase 2.62 — candidate parent gate. With pilot ON +
   *  audit-logs-allowed module, ensures the subject applicant
   *  belongs to the active tenant. Legacy mode (`tenantWhere = {}`)
   *  reduces to a plain by-id check — byte-identical to pre-2.62. */
  private async findCandidateForPipelineMutationOrFail(candidateId: string) {
    const c = await this.prisma.applicant.findFirst({ // @tenant-reviewed: phase262-pipeline-mutation-pilot (candidate parent gate; Phase 1.2 policy predicate)
      where: { id: candidateId, tier: 'CANDIDATE', deletedAt: null, AND: [personWhere(this.tid())] },
      include: { agency: { select: { tenantId: true } } },
    });
    if (!c) throw new NotFoundException({ code: 'APPLICANT.NOT_FOUND', message: 'Candidate not found' });
    return c;
  }

  /** Phase 2.62 — assignment parent gate. */
  private async findCandidateAssignmentForMutationOrFail(assignmentId: string) {
    const a = await this.prisma.candidateWorkflowAssignment.findFirst({ // @tenant-reviewed: phase262-pipeline-mutation-pilot (Phase 1.2 policy predicate)
      where: { id: assignmentId, AND: [candidateAssignmentWhere(this.tid())] },
      include: { candidate: { select: { id: true } } },
    });
    if (!a) throw new NotFoundException({ code: 'WORKFLOW.ASSIGNMENT_NOT_FOUND', message: 'Assignment not found' });
    // Doc 100 F-6: a historical assignment of a missing candidate is read-only.
    if (!(a as any).candidate) throw workflowPersonMissingError('CANDIDATE');
    return a;
  }

  /**
   * Phase 2.63 — workflow READ predicate. With pilot active +
   * pipeline allow-listed + ALS tenant attached, a tenant sees
   * its own workflows PLUS NULL-tenant global templates (Strategy
   * A; read-only). Legacy mode returns `{}` so behaviour is
   * byte-identical to pre-2.63.
   * Tag: phase263-workflow-tenant-scope + phase263-workflow-global-template.
   */
  private workflowReadWhere(): Record<string, unknown> {
    return policyWorkflowReadWhere(this.tid());
  }

  /** Phase 2.63 — workflow MUTATION predicate. With pilot active,
   *  refuses NULL-tenant global templates AND cross-tenant
   *  workflows. Legacy mode returns `{}` (no extra filter).
   *  Tag: phase263-workflow-tenant-scope. */
  private workflowMutateWhere(): Record<string, unknown> {
    return policyWorkflowMutateWhere(this.tid());
  }

  /** Phase 2.63 — assertion helper for stage / access-user routes:
   *  the parent workflow must be mutable by the active tenant.
   *  Returns the workflow row.
   *  Tag: phase263-workflow-stage-scope. */
  private async findMutableWorkflowOrFail(workflowId: string) {
    const w = await this.prisma.workflow.findFirst({ // @tenant-reviewed: phase263-workflow-stage-scope (parent gate for stage/access mutations)
      where: { id: workflowId, deletedAt: null, ...this.workflowMutateWhere() },
    });
    if (!w) {
      // B3 (BD-06 pending): a global template is readable but is platform
      // configuration — a tenant is told so (403) instead of a 404.
      const readable = await this.prisma.workflow.findFirst({
        where: { id: workflowId, deletedAt: null, ...this.workflowReadWhere() }, select: { tenantId: true },
      });
      if (readable && readable.tenantId === null) throw globalTemplateReadOnly();
      throw new NotFoundException({ code: 'WORKFLOW.NOT_FOUND', message: 'Workflow not found' });
    }
    return w;
  }

  /** Phase 2.62 — stage-progress parent gate via assignment.tenantId. */
  private async findProgressForMutationOrFail(progressId: string) {
    const p = await this.prisma.candidateStageProgress.findFirst({ // @tenant-reviewed: phase262-pipeline-transition-pilot (progress gate via assignment tenant; Phase 1.2 policy predicate)
      where: { id: progressId, assignment: candidateAssignmentWhere(this.tid()) },
      include: { stage: true, assignment: { select: { candidate: { select: { id: true } } } } },
    });
    if (!p) throw new NotFoundException({ code: 'WORKFLOW.PROGRESS_NOT_FOUND', message: 'Progress record not found' });
    // Doc 100 F-6: progress of a missing candidate is read-only.
    if (!(p as any).assignment?.candidate) throw workflowPersonMissingError('CANDIDATE');
    return p;
  }

  // ─── Workflows ────────────────────────────────────────────────────────────

  async listWorkflows(includeArchived = false, caller?: any, tenantIdQuery?: string) {
    // @tenant-reviewed: phase263-workflow-tenant-scope (own + NULL-global templates visible)
    // Phase F2 (SPIKE-010 Batch 2) — SUPER USER tenant override.
    await assertRequestedTenantExists(caller, tenantIdQuery, this.legacyPrisma.tenant);
    const superTenantPredicate = buildSuperUserTenantWhereDirect(caller, tenantIdQuery);
    const where: any = { deletedAt: null, ...this.workflowReadWhere() };
    // Phase 4 (BD-06, approved): global templates are usable by every tenant,
    // so a PlatformAdmin's tenant filter lists that tenant's own workflows
    // AND the global templates (never another tenant's workflows).
    if (superTenantPredicate) where.AND = [...(where.AND ?? []), { OR: [superTenantPredicate, { tenantId: null }] }];
    if (!includeArchived) where.status = 'ACTIVE';
    const workflows = await this.prisma.workflow.findMany({
      where,
      orderBy: [{ isDefault: 'desc' }, { name: 'asc' }],
      include: WORKFLOW_INCLUDE,
    });
    return workflows.map((w: any) => ({
      ...w,
      stages: (w.stages as any[]).filter((s: any) => s.isActive !== false),
    }));
  }

  async getWorkflow(id: string) {
    // @tenant-reviewed: phase263-workflow-tenant-scope (own + NULL-global templates readable)
    const workflow = await this.prisma.workflow.findFirst({
      where: { id, deletedAt: null, ...this.workflowReadWhere() },
      include: WORKFLOW_INCLUDE,
    });
    if (!workflow) throw new NotFoundException({ code: 'WORKFLOW.NOT_FOUND', message: 'Workflow not found' });
    return workflow;
  }

  async createWorkflow(dto: CreateWorkflowDto, createdById?: string, callerTenantId?: string | null) {
    // Phase 1.2 (B2): the record's tenant is decided first; the default flag
    // is reset within THAT tenant only (was: every tenant while the pilot is off).
    const targetTenant = this.mutationTenant(callerTenantId);
    if (dto.isDefault) {
      // @tenant-reviewed: phase263-workflow-tenant-scope (per-tenant default flag only within own scope)
      await this.prisma.workflow.updateMany({
        where: { isDefault: true, deletedAt: null, tenantId: targetTenant },
        data: { isDefault: false },
      });
    }
    // Stamp tenantId. Order of precedence:
    //   1. ALS pilot frame via scope().tenantData() (pilot active path)
    //   2. Caller's session tenant (legacy path / pilot off)
    // Without (2), pilot-off mode left every new workflow as tenantId=NULL,
    // which is treated as a CROSS-TENANT GLOBAL TEMPLATE by workflowReadWhere
    // — meaning the workflow showed up under "All Tenants" and never under
    // the creator's own tenant. The user-facing symptom was "Workflows page
    // is empty under any specific tenant even though I just created one."
    const tenantStamp: { tenantId?: string } = targetTenant ? { tenantId: targetTenant } : {};
    return this.prisma.workflow.create({
      data: {
        name: dto.name,
        description: dto.description,
        isDefault: dto.isDefault ?? false,
        isPublic: dto.isPublic ?? true,
        color: dto.color ?? '#2563EB',
        createdById,
        ...tenantStamp, // @tenant-reviewed: phase263-workflow-tenant-scope (stamp tenantId on insert)
      },
      include: WORKFLOW_INCLUDE,
    });
  }

  /**
   * Duplicate an existing workflow — copies the workflow row plus every stage,
   * each stage's required documents, the stage user assignments, and the
   * private access list. Candidate / employee assignments and any in-flight
   * progress are NOT copied: the new workflow starts empty.
   *
   * The new workflow is always created as non-default (isDefault=false) so
   * copying does not dethrone the current default; the caller can promote it
   * afterwards if desired.
   */
  async copyWorkflow(sourceId: string, overrides: { name?: string } | undefined, actorId?: string, callerTenantId?: string | null) {
    // Phase 7A (E3): same bound as create (a non-string name was a 500).
    guardString(overrides?.name, 'name', { optional: true, nullable: true, max: 120 });
    // @tenant-reviewed: phase263-workflow-tenant-scope (source readable if own or NULL-global template)
    const source = await this.prisma.workflow.findFirst({
      where: { id: sourceId, deletedAt: null, ...this.workflowReadWhere() },
      include: {
        stages: {
          orderBy: { order: 'asc' },
          include: {
            assignedUsers: true,
            requiredDocs: true,
          },
        },
        accessUsers: true,
      },
    });
    if (!source) throw new NotFoundException({ code: 'WORKFLOW.NOT_FOUND', message: 'Workflow not found' });

    // Pick a unique name. If a name is passed use it verbatim; otherwise
    // append " (Copy)", " (Copy 2)", … until we find an unused slot among
    // non-deleted workflows.
    let newName = overrides?.name?.trim();
    if (!newName) {
      const base = `${source.name} (Copy)`;
      let candidate = base;
      let suffix = 2;
      // @tenant-reviewed: phase263-workflow-tenant-scope (name uniqueness check scoped to active tenant)
      while (await this.prisma.workflow.findFirst({ where: { name: candidate, deletedAt: null, ...this.workflowMutateWhere() } })) {
        candidate = `${source.name} (Copy ${suffix})`;
        suffix += 1;
      }
      newName = candidate;
    }

    // Same caller-tenant fallback as createWorkflow — without it, pilot-off
    // mode would copy the workflow into the cross-tenant global pool.
    const copyTenant = this.mutationTenant(callerTenantId);
    const tenantStampCopy: { tenantId?: string } = copyTenant ? { tenantId: copyTenant } : {};
    // B6 / SEC-34: a copy (typically of a global template) keeps only the
    // stage users and access users who are members of the copy's tenant.
    const allUserIds = [
      ...(source.stages as any[]).flatMap((st: any) => (st.assignedUsers as any[]).map((u: any) => u.userId)),
      ...(source.accessUsers as any[]).map((u: any) => u.userId),
    ];
    const members = copyTenant ? await tenantMemberIds(this.legacyPrisma, copyTenant, allUserIds) : null;
    const keepUser = (userId: string) => !members || members.has(userId);
    const created = await this.prisma.$transaction(async (tx) => {
      const newWorkflow = await tx.workflow.create({
        data: {
          name: newName!,
          description: source.description,
          isDefault: false,
          isPublic: source.isPublic,
          color: source.color,
          createdById: actorId,
          ...tenantStampCopy, // @tenant-reviewed: phase263-workflow-tenant-scope (copy lands in active tenant)
        },
      });

      // Re-create each stage with its required docs and assigned users.
      for (const stage of source.stages as any[]) {
        const newStage = await tx.workflowStage.create({
          data: {
            workflowId:      newWorkflow.id,
            name:            stage.name,
            description:     stage.description,
            order:           stage.order,
            color:           stage.color,
            slaHours:        stage.slaHours,
            requiresApproval: stage.requiresApproval,
            responsibleAny:  stage.responsibleAny,
            minApprovals:    stage.minApprovals,
            approvalMode:    stage.approvalMode,
            isFinal:         stage.isFinal,
            isActive:        stage.isActive,
          },
        });

        if ((stage.requiredDocs as any[]).length > 0) {
          await tx.workflowStageRequiredDoc.createMany({
            data: (stage.requiredDocs as any[]).map((rd) => ({
              stageId:        newStage.id,
              documentTypeId: rd.documentTypeId,
              isRequired:     rd.isRequired,
            })),
          });
        }

        const keptStageUsers = (stage.assignedUsers as any[]).filter((au) => keepUser(au.userId));
        if (keptStageUsers.length > 0) {
          await tx.workflowStageUser.createMany({
            data: keptStageUsers.map((au) => ({
              stageId: newStage.id,
              userId:  au.userId,
              role:    au.role,
            })),
            skipDuplicates: true,
          });
        }
      }

      // Private access users carry over so a cloned restricted workflow
      // stays accessible to the same set of users.
      const keptAccess = (source.accessUsers as any[]).filter((au) => keepUser(au.userId));
      if (keptAccess.length > 0) {
        await (tx as any).workflowAccessUser.createMany({
          data: keptAccess.map((au) => ({
            workflowId: newWorkflow.id,
            userId:     au.userId,
          })),
          skipDuplicates: true,
        });
      }

      return newWorkflow;
    });

    // @tenant-reviewed: phase262-pipeline-audit-log-pilot
    await this.auditLog(actorId, 'WORKFLOW_COPY', 'Workflow', created.id, { sourceWorkflowId: sourceId, name: created.name });

    return this.getWorkflow(created.id);
  }

  async updateWorkflow(id: string, dto: Partial<CreateWorkflowDto>, updatedById?: string) {
    const current = await this.findMutableWorkflowOrFail(id); // @tenant-reviewed: phase263-workflow-tenant-scope (refuses global templates + cross-tenant)
    // Phase 7A (E3): Partial<CreateWorkflowDto> is not validated by the pipe.
    // Types are checked BEFORE any write (the scope lookup above is read-only):
    // `isDefault: "yes"` used to clear the other workflows' default flag and
    // only then fail the update with a 500.
    guardObject(dto ?? {}, '(body)');
    guardString(dto?.name, 'name', { optional: true, max: 120, nonEmpty: true });
    guardString(dto?.description, 'description', { optional: true, nullable: true, max: 2000 });
    guardBoolean(dto?.isDefault, 'isDefault', { optional: true });
    guardBoolean(dto?.isPublic, 'isPublic', { optional: true });
    guardString(dto?.color, 'color', { optional: true, nullable: true, max: 32 });
    if (dto.isDefault) {
      // @tenant-reviewed: phase263-workflow-tenant-scope (per-tenant default flag only within the workflow's own tenant)
      await this.prisma.workflow.updateMany({
        where: { isDefault: true, deletedAt: null, id: { not: id }, tenantId: current.tenantId ?? null },
        data: { isDefault: false },
      });
    }
    const updated = await this.prisma.workflow.update({
      where: { id },
      data: {
        ...(dto.name !== undefined && { name: dto.name }),
        ...(dto.description !== undefined && { description: dto.description }),
        ...(dto.isDefault !== undefined && { isDefault: dto.isDefault }),
        ...(dto.isPublic !== undefined && { isPublic: dto.isPublic }),
        ...(dto.color !== undefined && { color: dto.color }),
      },
      include: WORKFLOW_INCLUDE,
    });
    if (updatedById) {
      // Phase 7A (E3): the applied fields, never the raw body.
      const applied = Object.fromEntries((['name', 'description', 'isDefault', 'isPublic', 'color'] as const)
        .filter((k) => (dto as any)[k] !== undefined).map((k) => [k, (dto as any)[k]]));
      await this.auditLog(updatedById, 'UPDATE', 'Workflow', id, applied as any); // @tenant-reviewed: phase262-pipeline-audit-log-pilot
    }
    return updated;
  }

  async archiveWorkflow(id: string, actorId?: string) {
    await this.findMutableWorkflowOrFail(id); // @tenant-reviewed: phase263-workflow-tenant-scope (refuses global templates + cross-tenant)
    const updated = await this.prisma.workflow.update({ where: { id }, data: { status: 'ARCHIVED' as any } });
    if (actorId) {
      await this.auditLog(actorId, 'ARCHIVE', 'Workflow', id); // @tenant-reviewed: phase262-pipeline-audit-log-pilot
    }
    return updated;
  }

  async deleteWorkflow(id: string, actorId?: string) {
    await this.findMutableWorkflowOrFail(id); // @tenant-reviewed: phase263-workflow-tenant-scope (refuses global templates + cross-tenant)
    await this.prisma.workflow.update({ where: { id }, data: { deletedAt: new Date(), deletedBy: actorId } });
    if (actorId) {
      await this.auditLog(actorId, 'DELETE', 'Workflow', id); // @tenant-reviewed: phase262-pipeline-audit-log-pilot
    }
    return { message: 'Workflow deleted' };
  }

  // ─── Private Access Users ─────────────────────────────────────────────────
  // When a Workflow is marked isPublic=false, access is restricted to
  // the users returned by listAccessUsers. The UI exposes add/remove
  // endpoints on the Workflows page. Add/remove on a public workflow
  // is allowed but has no functional effect until it's flipped to
  // private — we still persist the list so flipping back later keeps
  // the previously-configured access intact.

  async listAccessUsers(workflowId: string) {
    await this.getWorkflow(workflowId);
    const rows = await (this.prisma as any).workflowAccessUser.findMany({
      where: { workflowId },
      include: { user: { select: { id: true, firstName: true, lastName: true, email: true } } },
      orderBy: { grantedAt: 'asc' },
    });
    return rows;
  }

  async addAccessUser(workflowId: string, userId: string, actorId?: string) {
    const wf = await this.findMutableWorkflowOrFail(workflowId); // @tenant-reviewed: phase263-workflow-stage-scope (access-user grant requires mutable parent)
    const user = await this.prisma.user.findFirst({ where: { id: userId, deletedAt: null } });
    if (!user) throw new NotFoundException({ code: 'USER.NOT_FOUND', message: 'User not found' });
    await this.assertTenantMembers(wf.tenantId ?? null, [userId]); // B6: access only for members of the workflow's tenant
    try {
      const row = await (this.prisma as any).workflowAccessUser.create({
        data: { workflowId, userId },
        include: { user: { select: { id: true, firstName: true, lastName: true, email: true } } },
      });
      if (actorId) {
        await this.auditLog(actorId, 'WORKFLOW_ACCESS_GRANTED', 'Workflow', workflowId, { userId }); // @tenant-reviewed: phase262-pipeline-audit-log-pilot
      }

      // Spec §4.11 — Pipeline: notify the granted user that they now
      // have access. The single recipient is the user themself, so we
      // skip the role-fanout helpers.
      const workflowName = await this.workflowNameOrId(workflowId);
      this.notifications?.notifyUsers(
        [userId],
        NOTIF_EVENTS.PIPELINE_ACCESS_CHANGED,
        'Workflow access granted',
        `You were granted access to "${workflowName}".`,
        'WORKFLOW',
        workflowId,
        {
          titleKey: 'events.pipelineAccessGranted.title',
          messageKey: 'events.pipelineAccessGranted.body',
          params: { workflowName },
        },
      ).catch(e => this.logger.error('Pipeline access-granted notification error:', e));

      return row;
    } catch (err: any) {
      if (err?.code === 'P2002') throw new ConflictException({ code: 'WORKFLOW.USER_ACCESS_EXISTS', message: 'User already has access to this workflow' });
      throw err;
    }
  }

  async removeAccessUser(workflowId: string, userId: string, actorId?: string) {
    await this.findMutableWorkflowOrFail(workflowId); // @tenant-reviewed: phase263-workflow-stage-scope (access-user revoke requires mutable parent)
    const existing = await (this.prisma as any).workflowAccessUser.findUnique({
      where: { workflowId_userId: { workflowId, userId } },
    });
    if (!existing) throw new NotFoundException({ code: 'WORKFLOW.USER_ACCESS_NOT_FOUND', message: 'User does not have access to this workflow' });
    await (this.prisma as any).workflowAccessUser.delete({
      where: { workflowId_userId: { workflowId, userId } },
    });
    if (actorId) {
      await this.auditLog(actorId, 'WORKFLOW_ACCESS_REVOKED', 'Workflow', workflowId, { userId }); // @tenant-reviewed: phase262-pipeline-audit-log-pilot
    }

    // Spec §4.11 — Pipeline: notify the user whose access was revoked.
    const workflowName = await this.workflowNameOrId(workflowId);
    this.notifications?.notifyUsers(
      [userId],
      NOTIF_EVENTS.PIPELINE_ACCESS_CHANGED,
      'Workflow access revoked',
      `Your access to "${workflowName}" was revoked.`,
      'WORKFLOW',
      workflowId,
      {
        titleKey: 'events.pipelineAccessRevoked.title',
        messageKey: 'events.pipelineAccessRevoked.body',
        params: { workflowName },
      },
    ).catch(e => this.logger.error('Pipeline access-revoked notification error:', e));

    return { message: 'Access revoked' };
  }

  // ─── Stages ───────────────────────────────────────────────────────────────

  async addStage(workflowId: string, dto: CreateWorkflowStageDto, actorId?: string) {
    const wf = await this.findMutableWorkflowOrFail(workflowId); // @tenant-reviewed: phase263-workflow-stage-scope (stage add requires mutable parent)

    // Auto-assign order if not provided
    if (dto.order == null) {
      const last = await this.prisma.workflowStage.findFirst({ where: { workflowId }, orderBy: { order: 'desc' } });
      dto.order = last ? last.order + 1 : 1;
    }

    const {
      assignedUserIds, approverUserIds, responsibleUserIds,
      requiredDocTypeIds, minApprovals, approvalMode, ...rawStageData
    } = dto as any;
    // Phase 1.2 (B2): only stage fields are written — never workflowId / ids.
    const stageData = pickStageFields(rawStageData);
    const effectiveApprovers   = approverUserIds   ?? assignedUserIds ?? [];
    const effectiveResponsible = responsibleUserIds ?? [];
    // Phase 1.2 (B6 / SEC-34): approvers and responsible users are members of
    // the workflow's tenant.
    await this.assertTenantMembers(wf.tenantId ?? null, [...effectiveApprovers, ...effectiveResponsible]);
    const clampedMin = Math.max(
      1,
      Math.min(Number(minApprovals ?? 1) || 1, Math.max(effectiveApprovers.length, 1)),
    );
    // Whitelist the approval mode — more modes can be added later.
    const normalizedMode = ['ANY', 'ALL'].includes(String(approvalMode ?? 'ANY').toUpperCase())
      ? String(approvalMode ?? 'ANY').toUpperCase()
      : 'ANY';
    const stageUsers = [
      ...effectiveApprovers.map((userId: string) => ({ userId, role: 'APPROVER' })),
      ...effectiveResponsible
        .filter((userId: string) => !effectiveApprovers.includes(userId))
        .map((userId: string) => ({ userId, role: 'RESPONSIBLE' })),
    ];
    // Phase 1.2 (B4): the order shift and the insert are one transaction.
    const stage = await this.prisma.$transaction(async (tx) => {
      const conflict = await tx.workflowStage.findFirst({ where: { workflowId, order: dto.order } });
      if (conflict) {
        await tx.$executeRaw`
          UPDATE "workflow_stages"
          SET "order" = "order" + 1
          WHERE "workflowId" = ${workflowId} AND "order" >= ${dto.order}
        `;
      }
      return tx.workflowStage.create({
        data: {
          ...stageData,
          order: dto.order,
          workflowId,
          minApprovals: clampedMin,
          approvalMode: normalizedMode,
          assignedUsers: stageUsers.length ? { create: stageUsers } : undefined,
          requiredDocs: requiredDocTypeIds?.length
            ? { create: requiredDocTypeIds.map((documentTypeId: string) => ({ documentTypeId })) }
            : undefined,
        } as any,
        include: WORKFLOW_STAGE_INCLUDE,
      });
    });
    if (actorId) {
      await this.auditLog(actorId, 'CREATE', 'WorkflowStage', stage.id, { workflowId }); // @tenant-reviewed: phase262-pipeline-audit-log-pilot
    }
    return stage;
  }

  async updateStage(stageId: string, dto: Partial<CreateWorkflowStageDto>, actorId?: string) {
    const stage = await this.prisma.workflowStage.findUnique({ where: { id: stageId } });
    if (!stage) throw new NotFoundException({ code: 'WORKFLOW.STAGE_NOT_FOUND', message: 'Stage not found' });
    const wf = await this.findMutableWorkflowOrFail(stage.workflowId); // @tenant-reviewed: phase263-workflow-stage-scope (stage derives tenant via parent workflow)

    const {
      assignedUserIds, approverUserIds, responsibleUserIds,
      requiredDocTypeIds, minApprovals, approvalMode, ...rawStageData
    } = dto as any;

    // Phase 7A (E3): Partial<CreateWorkflowStageDto> is not validated by the
    // pipe — the values are typed here (`order: "x"` or a string id list was a
    // 500, after the transaction had started).
    guardString(rawStageData.name, 'name', { optional: true, max: 100, nonEmpty: true });
    guardString(rawStageData.description, 'description', { optional: true, nullable: true, max: 2000 });
    guardString(rawStageData.color, 'color', { optional: true, nullable: true, max: 32 });
    guardInt(rawStageData.order, 'order', { optional: true, min: 0, max: 10000 });
    guardInt(rawStageData.slaHours, 'slaHours', { optional: true, nullable: true, min: 0, max: 87600 });
    for (const f of ['requiresApproval', 'responsibleAny', 'isFinal', 'isActive']) guardBoolean(rawStageData[f], f, { optional: true });
    for (const [f, v] of [['assignedUserIds', assignedUserIds], ['approverUserIds', approverUserIds], ['responsibleUserIds', responsibleUserIds], ['requiredDocTypeIds', requiredDocTypeIds]] as const) {
      guardStringArray(v, f, { optional: true, maxItems: 500, maxLength: 64 });
    }
    guardInt(minApprovals, 'minApprovals', { optional: true, nullable: true, min: 1, max: 500 });
    guardString(approvalMode, 'approvalMode', { optional: true, nullable: true, max: 16 });
    // Phase 1.2 (B2): the body is not validated by the DTO (Partial<>), so only
    // stage fields are taken — `workflowId`, `id` and anything else are ignored.
    const updatePayload: any = pickStageFields(rawStageData);
    if (approvalMode !== undefined) {
      const normalized = String(approvalMode).toUpperCase();
      updatePayload.approvalMode = ['ANY', 'ALL'].includes(normalized) ? normalized : 'ANY';
    }

    const anyUserListProvided =
      assignedUserIds !== undefined ||
      approverUserIds !== undefined ||
      responsibleUserIds !== undefined;
    const effectiveApprovers: string[]   = anyUserListProvided ? (approverUserIds ?? assignedUserIds ?? []) : [];
    const effectiveResponsible: string[] = anyUserListProvided ? (responsibleUserIds ?? []) : [];
    // Phase 1.2 (B6 / SEC-34): approvers / responsible users are tenant members.
    if (anyUserListProvided) await this.assertTenantMembers(wf.tenantId ?? null, [...effectiveApprovers, ...effectiveResponsible]);

    // Phase 1.2 (B4): user list, required docs and the stage row change together.
    return this.prisma.$transaction(async (tx) => {
      // Phase 1.3 (REV-042): waits for in-flight transitions / approvals of
      // this workflow and blocks new ones until the new configuration commits.
      await this.lockWorkflowConfig(tx, stage.workflowId, 'exclusive');
      let effectiveApproversCount: number | null = null;
      if (anyUserListProvided) {
        effectiveApproversCount = effectiveApprovers.length;
        await tx.workflowStageUser.deleteMany({ where: { stageId } });
        const rows = [
          ...effectiveApprovers.map((userId: string) => ({ stageId, userId, role: 'APPROVER' })),
          ...effectiveResponsible
            .filter((userId: string) => !effectiveApprovers.includes(userId))
            .map((userId: string) => ({ stageId, userId, role: 'RESPONSIBLE' })),
        ];
        if (rows.length) {
          await tx.workflowStageUser.createMany({ data: rows, skipDuplicates: true });
        }
      }

      // Clamp minApprovals to [1, approvers.length] so the UI can't
      // ask for a value that can never be satisfied. If the caller
      // didn't send an approver list, use the current live count.
      if (minApprovals !== undefined) {
        if (effectiveApproversCount == null) {
          effectiveApproversCount = await tx.workflowStageUser.count({
            where: { stageId, role: { in: ['APPROVER', 'REVIEWER'] } },
          });
        }
        const ceiling = Math.max(effectiveApproversCount, 1);
        updatePayload.minApprovals = Math.max(1, Math.min(Number(minApprovals) || 1, ceiling));
      } else if (anyUserListProvided && effectiveApproversCount != null) {
        const current = await tx.workflowStage.findUnique({
          where: { id: stageId }, select: { minApprovals: true },
        });
        if (current && current.minApprovals > Math.max(effectiveApproversCount, 1)) {
          updatePayload.minApprovals = Math.max(effectiveApproversCount, 1);
        }
      }

      if (requiredDocTypeIds !== undefined) {
        await tx.workflowStageRequiredDoc.deleteMany({ where: { stageId } });
        if (requiredDocTypeIds.length) {
          await tx.workflowStageRequiredDoc.createMany({
            data: requiredDocTypeIds.map((documentTypeId: string) => ({ stageId, documentTypeId })),
            skipDuplicates: true,
          });
        }
      }

      return tx.workflowStage.update({
        where: { id: stageId },
        data: updatePayload,
        include: WORKFLOW_STAGE_INCLUDE,
      });
    });
  }

  async deleteStage(stageId: string, actorId?: string) {
    const stage = await this.prisma.workflowStage.findUnique({ where: { id: stageId } });
    if (!stage) throw new NotFoundException({ code: 'WORKFLOW.STAGE_NOT_FOUND', message: 'Stage not found' });
    await this.findMutableWorkflowOrFail(stage.workflowId); // @tenant-reviewed: phase263-workflow-stage-scope (stage derives tenant via parent workflow)
    await this.prisma.$transaction(async (tx: any) => {
      await this.lockWorkflowConfig(tx, stage.workflowId, 'exclusive'); // Phase 1.3 (REV-042)
      await tx.workflowStage.delete({ where: { id: stageId } });
    });
    return { message: 'Stage deleted' };
  }

  async reorderStages(workflowId: string, orderedIds: string[]) {
    await this.findMutableWorkflowOrFail(workflowId); // @tenant-reviewed: phase263-workflow-stage-scope (reorder requires mutable parent)
    // Phase 1.2 (B2, SEC-09 L8): every id must be a stage of THIS workflow —
    // ids of another workflow (another tenant's) are refused, not reordered.
    const uniqueIds = [...new Set(Array.isArray(orderedIds) ? orderedIds : [])];
    if (uniqueIds.length !== (orderedIds?.length ?? 0)) {
      throw new BadRequestException({ code: 'WORKFLOW.STAGE_NOT_IN_WORKFLOW', message: 'Each stage may appear once and must belong to the workflow' });
    }
    const own = await this.prisma.workflowStage.count({ where: { workflowId, id: { in: uniqueIds } } });
    if (own !== uniqueIds.length) {
      throw new BadRequestException({ code: 'WORKFLOW.STAGE_NOT_IN_WORKFLOW', message: 'Each stage may appear once and must belong to the workflow' });
    }
    // Use a transaction with sequential updates to avoid intermediate unique-constraint
    // violations on (workflowId, order). First shift all orders to a safe negative
    // range, then assign the final values sequentially.
    await this.prisma.$transaction(async (tx) => {
      // Step 1: move all to temporary negative values to vacate the constraint space
      for (let i = 0; i < orderedIds.length; i++) {
        await tx.workflowStage.update({ where: { id: orderedIds[i] }, data: { order: -(i + 1) } });
      }
      // Step 2: assign final positive order values
      for (let i = 0; i < orderedIds.length; i++) {
        await tx.workflowStage.update({ where: { id: orderedIds[i] }, data: { order: i + 1 } });
      }
    });
    return this.getWorkflow(workflowId);
  }

  // ─── Assignments ──────────────────────────────────────────────────────────

  async assignCandidate(
    dto: AssignCandidateToWorkflowDto,
    actorId?: string,
    actor?: { role?: string },
  ) {
    // Phase 2.62 — candidate parent gate (tenant predicate when pilot active).
    const [candidate, workflow] = await Promise.all([
      this.findCandidateForPipelineMutationOrFail(dto.candidateId), // @tenant-reviewed: phase262-pipeline-mutation-pilot
      this.getWorkflow(dto.workflowId),
    ]);

    // Phase 1.2 (B4 / SEC-28): the candidate and the workflow belong to the
    // same tenant (a global template takes the candidate's tenant). The
    // assignment is stamped with the CANDIDATE's tenant — never left NULL
    // because the pilot is off, never an implicit tenant (BD-03).
    const candidateTenant = personTenantOf(candidate as any);
    const workflowTenant = (workflow as any).tenantId ?? null;
    if (workflowTenant && candidateTenant !== workflowTenant) {
      throw new BadRequestException({ code: 'WORKFLOW.TENANT_MISMATCH', message: 'The candidate and the workflow belong to different tenants' });
    }
    const assignmentTenant = candidateTenant ?? workflowTenant;

    // Resolve Stage 1 — always the lowest-order active stage in the
    // workflow, independent of how the `stages` relation happens to
    // be ordered by Prisma's include. Per product spec: on assignment
    // the candidate is placed at Stage 1 with status IN_PROGRESS.
    const activeStages = ((workflow as any).stages ?? [])
      .filter((s: any) => s.isActive !== false)
      .slice()
      .sort((a: any, b: any) => (a.order ?? 0) - (b.order ?? 0));
    const firstStage = activeStages[0];

    // Business rule: a candidate is on exactly ONE active workflow at any
    // time; reassignment to a different workflow is reserved to the tenant
    // administrator (the "System Admin" role IN the caller's session tenant —
    // a tenant role resolved server-side per BD-01/BD-05, not platform
    // authority) or platform authority.
    // Phase 1.2 (B4 / B9): the check, the withdrawal of the prior assignment
    // and the insert are ONE transaction, serialised per candidate by an
    // advisory lock — two concurrent assignments can never both succeed.
    const mayReassign = this.ws().kind === 'platform' || actor?.role === 'System Admin';
    let reassignedFrom: { id: string; workflowId: string } | null = null;
    const assignment = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'tw:wf-assign:' + dto.candidateId}, 0))`;
      const activeAssignments = await tx.candidateWorkflowAssignment.findMany({
        where: { candidateId: dto.candidateId, status: 'ACTIVE' },
        include: { workflow: { select: { id: true, name: true } } },
      });
      if (activeAssignments.some(a => a.workflowId === dto.workflowId)) {
        throw new ConflictException({ code: 'WORKFLOW.ALREADY_ASSIGNED', message: 'Candidate already has an active assignment in this workflow' });
      }
      const existingOnOther = activeAssignments.find(a => a.workflowId !== dto.workflowId);
      if (existingOnOther) {
        if (!mayReassign) {
          throw new ForbiddenException({
            code: 'WORKFLOW.REASSIGN_REQUIRES_ADMIN',
            message: `Candidate is already assigned to "${existingOnOther.workflow?.name ?? 'another workflow'}". ` +
              'Only a System Admin can reassign a candidate to a different workflow.',
            params: { workflowName: existingOnOther.workflow?.name ?? 'another workflow' },
          });
        }
        // Admin reassignment: withdraw the prior assignment (preserves
        // its stage-progress history) before creating the new one.
        await tx.candidateWorkflowAssignment.update({
          where: { id: existingOnOther.id },
          data: { status: 'WITHDRAWN' as any, completedAt: new Date() },
        });
        reassignedFrom = { id: existingOnOther.id, workflowId: existingOnOther.workflowId };
      }
      return tx.candidateWorkflowAssignment.create({ // @tenant-reviewed: phase262-pipeline-mutation-pilot (Phase 1.2: stamped with the candidate's tenant)
        data: {
          candidateId: dto.candidateId,
          workflowId: dto.workflowId,
          assignedById: actorId,
          notes: dto.notes,
          ...(assignmentTenant ? { tenantId: assignmentTenant } : {}),
          stageProgress: firstStage
            ? {
                create: {
                  stageId: firstStage.id,
                  // IN_PROGRESS — the candidate is now working through
                  // Stage 1. Flips to COMPLETED when the stage is
                  // approved / advanced.
                  status: 'IN_PROGRESS' as any,
                  slaDeadline: firstStage.slaHours
                    ? new Date(Date.now() + firstStage.slaHours * 3600 * 1000)
                    : undefined,
                },
              }
            : undefined,
        },
        include: {
          candidate: { select: { id: true, firstName: true, lastName: true, email: true, candidateNumber: true } },
          workflow: { select: { id: true, name: true } },
          stageProgress: { include: { stage: true } },
        },
      });
    });
    if (reassignedFrom) {
      const from = reassignedFrom as { id: string; workflowId: string };
      await this.auditLog(actorId, 'WORKFLOW_REASSIGNED', 'CandidateWorkflowAssignment', from.id, { // @tenant-reviewed: phase262-pipeline-audit-log-pilot
        candidateId: dto.candidateId,
        fromWorkflowId: from.workflowId,
        toWorkflowId: dto.workflowId,
        reason: dto.notes ?? null,
      });
    }

    if (actorId) {
      await this.auditLog(actorId, 'ASSIGN', 'CandidateWorkflowAssignment', assignment.id, { candidateId: dto.candidateId, workflowId: dto.workflowId }); // @tenant-reviewed: phase262-pipeline-audit-log-pilot
    }

    // Spec §4.11 — Pipeline: the candidate just entered the first
    // stage. Notify the people responsible for that stage; if the
    // stage requires sign-off we also flag the approvers separately.
    if (firstStage) {
      const candidateName = `${(assignment as any).candidate?.firstName ?? ''} ${(assignment as any).candidate?.lastName ?? ''}`.trim();
      const responsibles = await this.stageAssigneeIds(firstStage.id, ['RESPONSIBLE']);
      this.notifications?.notifyUsers(
        responsibles,
        NOTIF_EVENTS.PIPELINE_STAGE_ENTERED,
        'Candidate entered your stage',
        `${candidateName || 'A candidate'} is now in "${firstStage.name}".`,
        'APPLICANT',
        dto.candidateId,
        {
          titleKey: 'events.pipelineStageEntered.title',
          messageKey: 'events.pipelineStageEntered.body',
          params: { candidateName, stageName: firstStage.name },
        },
      ).catch(e => this.logger.error('Pipeline stage-entered notification error:', e));

      if ((firstStage as any).requiresApproval) {
        const approvers = await this.stageAssigneeIds(firstStage.id, ['APPROVER', 'REVIEWER']);
        this.notifications?.notifyUsers(
          approvers,
          NOTIF_EVENTS.PIPELINE_AWAITING_APPROVAL,
          'Candidate awaiting your approval',
          `${candidateName || 'A candidate'} is waiting for approval at "${firstStage.name}".`,
          'APPLICANT',
          dto.candidateId,
          {
            titleKey: 'events.pipelineAwaitingApproval.title',
            messageKey: 'events.pipelineAwaitingApproval.body',
            params: { candidateName, stageName: firstStage.name },
          },
        ).catch(e => this.logger.error('Pipeline awaiting-approval notification error:', e));
      }
    }

    return assignment;
  }

  /**
   * Phase 2B (#41) — candidates that have NO active
   * CandidateWorkflowAssignment, scoped to the caller's tenant. Used by
   * the "Assign Candidate" searchable picker so the user can no longer
   * paste a stale id. Returns up to 50 rows with the fields the picker
   * surfaces (name, candidate id, email, phone).
   */
  async listUnassignedCandidates(search: string | undefined, caller: any, workflowId?: string) {
    // Phase 1.2 (B8, FUNC-01 / SEC-09 L10). The candidate pool is decided by
    // the WorkflowAccessPolicy, never by a client-supplied id:
    //   * a tenant principal sees its own tenant's candidates only; a
    //     workflowId narrows to that workflow's tenant and must itself be
    //     readable (own or global template) — a foreign workflowId is a 404;
    //   * a platform principal sees every tenant, or the readable workflow's
    //     tenant when a workflowId is given.
    // The tenant predicate and the search are AND-ed (the search used to
    // overwrite the tenant OR).
    const s = this.ws();
    let poolTenant: string | null = s.tenantId;
    if (workflowId) {
      const wf = await this.prisma.workflow.findFirst({
        where: { id: workflowId, deletedAt: null, ...this.workflowReadWhere() },
        select: { tenantId: true },
      });
      if (!wf) throw new NotFoundException({ code: 'WORKFLOW.NOT_FOUND', message: 'Workflow not found' });
      if (s.kind === 'platform' && wf.tenantId) poolTenant = wf.tenantId;
    }
    const and: any[] = [];
    if (poolTenant) and.push(personWhere(poolTenant));
    if (search && search.trim()) {
      const q = search.trim();
      and.push({ OR: [
        { firstName: { contains: q, mode: 'insensitive' } },
        { lastName: { contains: q, mode: 'insensitive' } },
        { email: { contains: q, mode: 'insensitive' } },
        { candidateNumber: { contains: q, mode: 'insensitive' } },
        { leadNumber: { contains: q, mode: 'insensitive' } },
      ] });
    }
    void caller; // the principal comes from the request context (policy)
    const where: any = {
      tier: 'CANDIDATE',
      deletedAt: null,
      // Anti-join: only candidates with no ACTIVE workflow assignment.
      workflowAssignments: { none: { status: 'ACTIVE' as any } },
      ...(and.length ? { AND: and } : {}),
    };
    const rows = await this.prisma.applicant.findMany({ // @tenant-reviewed: phase2b-pipeline-picker (Phase 1.2 policy predicate)
      where, take: 50,
      orderBy: [{ candidateNumber: 'desc' }, { createdAt: 'desc' }],
      select: {
        id: true, firstName: true, lastName: true,
        email: true, phone: true, candidateNumber: true, leadNumber: true,
      },
    });
    return rows;
  }

  /**
   * Assign a workflow to many candidates in one call. Each candidate
   * goes through the single-assignment path, so the one-active-
   * workflow-per-candidate rule + the admin-only reassignment check
   * are reused without duplication. Per-candidate outcomes are
   * returned so the UI can show a meaningful summary.
   */
  async assignCandidatesBulk(
    dto: { candidateIds: string[]; workflowId: string; notes?: string },
    actorId?: string,
    actor?: { role?: string },
  ) {
    // Phase 7A (E3): element, workflowId and notes types (an object workflowId
    // reached a Prisma filter).
    if (Array.isArray(dto?.candidateIds)) guardStringArray(dto.candidateIds, 'candidateIds', { maxItems: 500, maxLength: 64 });
    guardString(dto?.workflowId, 'workflowId', { max: 64, nonEmpty: true });
    guardString(dto?.notes, 'notes', { optional: true, nullable: true, max: 2000 });
    if (!Array.isArray(dto.candidateIds) || dto.candidateIds.length === 0) {
      throw new BadRequestException({ code: 'WORKFLOW.CANDIDATE_IDS_REQUIRED', message: 'candidateIds is required and must be non-empty' });
    }
    if (dto.candidateIds.length > 500) {
      throw new BadRequestException({ code: 'WORKFLOW.BULK_LIMIT_EXCEEDED', message: 'Refusing to process more than 500 candidates in a single bulk assign', params: { limit: 500 } });
    }
    // Pre-resolve the workflow once so every iteration doesn't re-
    // query the same row. The per-candidate path revalidates too, so
    // this is purely a perf short-circuit.
    await this.getWorkflow(dto.workflowId);

    const results: Array<{
      candidateId: string;
      outcome: 'assigned' | 'reassigned' | 'skipped_same_workflow' | 'forbidden' | 'error';
      assignmentId?: string;
      error?: string;
    }> = [];

    for (const candidateId of [...new Set(dto.candidateIds)]) {
      try {
        const assignment = await this.assignCandidate(
          { candidateId, workflowId: dto.workflowId, notes: dto.notes } as any,
          actorId,
          actor,
        );
        // assignCandidate withdraws the prior row when an admin
        // reassigns — detect that by checking whether a WITHDRAWN
        // row on the same candidate exists with a recent timestamp.
        const hadPrior = await this.prisma.candidateWorkflowAssignment.count({
          where: {
            candidateId,
            status: 'WITHDRAWN' as any,
            completedAt: { gte: new Date(Date.now() - 30 * 1000) },
          },
        });
        results.push({
          candidateId,
          outcome: hadPrior > 0 ? 'reassigned' : 'assigned',
          assignmentId: (assignment as any).id,
        });
      } catch (err: any) {
        // Map the single-assign failure modes onto a stable outcome
        // vocabulary the frontend can render.
        const msg = err?.message ?? 'Unknown error';
        if (err?.status === 409) {
          results.push({ candidateId, outcome: 'skipped_same_workflow', error: msg });
        } else if (err?.status === 403) {
          results.push({ candidateId, outcome: 'forbidden', error: msg });
        } else {
          results.push({ candidateId, outcome: 'error', error: msg });
        }
      }
    }

    const summary = {
      requested: dto.candidateIds.length,
      assigned:              results.filter(r => r.outcome === 'assigned').length,
      reassigned:            results.filter(r => r.outcome === 'reassigned').length,
      skipped_same_workflow: results.filter(r => r.outcome === 'skipped_same_workflow').length,
      forbidden:             results.filter(r => r.outcome === 'forbidden').length,
      errors:                results.filter(r => r.outcome === 'error').length,
    };

    if (actorId) {
      await this.auditLog(actorId, 'WORKFLOW_BULK_ASSIGN', 'Workflow', dto.workflowId, { ...summary, candidateIds: dto.candidateIds }); // @tenant-reviewed: phase262-pipeline-audit-log-pilot
    }

    // Spec §4.11 — SYSTEM_BULK_JOB_RESULT auto-emit at the tail of a
    // bulk assignment so admins see the rollup without polling.
    // Tenant scope is the active ALS frame when available (workflow
    // assignments live in a tenant); undefined falls back to a
    // platform-wide broadcast which the role gates further down.
    // Phase 1.2 (B2): the rollup goes to the workflow's tenant (the caller's
    // tenant, else the workflow's); with neither (a platform principal on a
    // global template) only the actor is told — never a platform-wide
    // broadcast because the pilot is off.
    const wfTenant = this.tid() ?? ((await this.prisma.workflow.findUnique({ where: { id: dto.workflowId }, select: { tenantId: true } }))?.tenantId ?? null);
    const ok = (summary.errors ?? 0) === 0 && (summary.forbidden ?? 0) === 0;
    const notifyBulk = (title: string, body: string, entity: string, entityId: string, i18n: any, priority: any) => wfTenant
      ? this.notifications?.notifyAllUsers(wfTenant, NOTIF_EVENTS.SYSTEM_BULK_JOB_RESULT, title, body, entity, entityId, i18n, priority)
      : (actorId ? this.notifications?.notifyUsers([actorId], NOTIF_EVENTS.SYSTEM_BULK_JOB_RESULT, title, body, entity, entityId, i18n) : undefined);
    notifyBulk(
      ok ? 'Bulk candidate assignment completed' : 'Bulk candidate assignment finished with errors',
      `${summary.assigned ?? 0} assigned, ${summary.skipped_same_workflow ?? 0} skipped (same workflow), ${summary.forbidden ?? 0} forbidden, ${summary.errors ?? 0} errors.`,
      'WORKFLOW',
      dto.workflowId,
      {
        titleKey: 'events.systemBulkJobResult.title',
        messageKey: 'events.systemBulkJobResult.body',
        params: { jobId: `bulk-assign:${dto.workflowId}`, success: ok, ...summary },
      },
      ok ? 'NORMAL' : 'HIGH',
    )?.catch(() => undefined);

    return { summary, results };
  }

  async getCandidateAssignments(candidateId: string, caller?: any) {
    // Phase 1.2 (B2): only the caller's tenant's assignments (pilot-independent).
    const assignments: any[] = await this.prisma.candidateWorkflowAssignment.findMany({ // @tenant-reviewed: phase12-workflow-policy
      where: { candidateId, AND: [candidateAssignmentWhere(this.tid())] },
      include: {
        workflow: {
          select: {
            id: true, name: true, color: true,
            stages: {
              where: { isActive: true },
              orderBy: { order: 'asc' },
              include: {
                requiredDocs: { include: { documentType: { select: { id: true, name: true, category: true } } } },
                assignedUsers: { include: { user: { select: { id: true, firstName: true, lastName: true } } } },
              },
            },
          },
        },
        stageProgress: {
          orderBy: { enteredAt: 'asc' },
          include: {
            stage: true,
            approvals: {
              orderBy: { createdAt: 'desc' },
              take: 1,
              include: { approvedBy: { select: { id: true, firstName: true, lastName: true } } },
            },
          },
        },
        assignedBy: { select: { id: true, firstName: true, lastName: true } },
      },
      orderBy: { assignedAt: 'desc' },
    });
    // Phase 4 (BD-30 / BD-32): each progress row's notes from the unified
    // store (privacy applied in the query), newest first.
    const progressIds = assignments.flatMap((a) => (a.stageProgress ?? []).map((p: any) => p.id));
    const { groups } = await readCandidateNotes(this.legacyPrisma, { progressIds }, await this.noteReader(caller), null);
    for (const a of assignments) {
      for (const p of a.stageProgress ?? []) {
        p.notes = (groups.get(p.id) ?? []).map(WorkflowService.presentStageNote);
      }
    }
    return assignments;
  }

  async removeCandidateAssignment(candidateId: string, assignmentId: string, actorId?: string) {
    // Phase 1.2 (B2): tenant gate before the (existing, hard) delete.
    const assignment = await this.prisma.candidateWorkflowAssignment.findFirst({ // @tenant-reviewed: phase12-workflow-policy
      where: { id: assignmentId, candidateId, AND: [candidateAssignmentWhere(this.tid())] },
      include: { candidate: { select: { id: true } } },
    });
    if (!assignment) throw new NotFoundException({ code: 'WORKFLOW.ASSIGNMENT_NOT_FOUND', message: 'Assignment not found' });
    // Doc 100 F-6 / F-10: a historical assignment of a missing candidate is kept unchanged.
    if (!(assignment as any).candidate) throw workflowPersonMissingError('CANDIDATE');
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'tw:wf-assign:' + candidateId}, 0))`;
      // Phase 4 (BD-32): the (existing, hard) assignment delete cascades to
      // its progress rows and their historical stage notes. Carry those
      // notes into the unified store first, in this transaction; a stage note
      // that cannot be carried (no author) blocks the removal rather than
      // being destroyed.
      const carried = await carryOverStageNotes(tx, { assignmentId });
      if (carried.authorless > 0) {
        throw new ConflictException({
          code: 'WORKFLOW.ASSIGNMENT_HAS_UNMIGRATABLE_NOTES',
          message: 'This workflow assignment has historical stage notes without an author; it cannot be removed without losing them',
          params: { count: carried.authorless },
        });
      }
      // Phase 5 (REV-062): stage notes with conflicting tenant attribution are
      // never carried and must not be destroyed by the cascade either.
      if (carried.conflicting > 0) {
        throw new ConflictException({
          code: 'WORKFLOW.ASSIGNMENT_HAS_CONFLICTING_NOTES',
          message: 'This workflow assignment has historical stage notes with conflicting ownership; it cannot be removed until they are reviewed',
          params: { count: carried.conflicting },
        });
      }
      await tx.candidateWorkflowAssignment.delete({ where: { id: assignmentId } });
    });
    if (actorId) {
      await this.auditLog(actorId, 'DELETE', 'CandidateWorkflowAssignment', assignmentId, { candidateId, workflowId: assignment.workflowId }); // @tenant-reviewed: phase262-pipeline-audit-log-pilot
    }
    return { success: true };
  }

  // ─── Employee Assignments ─────────────────────────────────────────────────

  async assignEmployee(_dto: AssignEmployeeToWorkflowDto, _actorId?: string) {
    // Workflows are candidate-only per product spec — the recruitment
    // pipeline ends when the candidate is converted to an employee.
    // Return a 400 so any legacy caller / stale UI surfaces the
    // reason plainly instead of silently 500-ing. Historical
    // EmployeeWorkflowAssignment rows are still readable via the
    // getEmployee* endpoints so operators can clean up.
    throw new BadRequestException({
      code: 'WORKFLOW.EMPLOYEE_ASSIGN_FORBIDDEN',
      message: 'Workflows can only be assigned to candidates. Assign this person while still on the Candidates list.',
    });
    // The body below is kept commented-out for clarity of the old
    // behaviour — do not re-enable without a product decision.
    /*
    const [employee] = await Promise.all([
      this.prisma.employee.findFirst({ where: { id: dto.employeeId, deletedAt: null } }),
      this.getWorkflow(dto.workflowId),
    ]);
    if (!employee) throw new NotFoundException({ code: 'EMPLOYEE.NOT_FOUND', message: 'Employee not found' });

    // Delete any existing assignment (one-per-employee rule)
    await this.prisma.employeeWorkflowAssignment.deleteMany({ where: { employeeId: dto.employeeId } });

    const assignment = await this.prisma.employeeWorkflowAssignment.create({
      data: {
        employeeId: dto.employeeId,
        workflowId: dto.workflowId,
        assignedById: actorId,
        notes: dto.notes,
      },
      include: {
        employee: { select: { id: true, firstName: true, lastName: true, email: true, employeeNumber: true } },
        workflow: { include: { stages: { orderBy: { order: 'asc' } } } },
        currentStage: true,
        assignedBy: { select: { id: true, firstName: true, lastName: true } },
      },
    });

    if (actorId) {
      await this.prisma.auditLog.create({
        data: {
          userId: actorId,
          action: 'ASSIGN',
          entity: 'EmployeeWorkflowAssignment',
          entityId: assignment.id,
          changes: { employeeId: dto.employeeId, workflowId: dto.workflowId } as any,
        },
      });
    }
    return assignment;
    */
  }

  async getEmployeeWorkflows(employeeId: string) {
    // Phase 1.2 (B2, SEC-09 L7): the legacy employee assignment of the
    // caller's tenant only; its approvals are read only once it is visible.
    const [assignment, approvals] = await Promise.all([
      this.prisma.employeeWorkflowAssignment.findFirst({ // @tenant-reviewed: phase12-workflow-policy
        where: { employeeId, AND: [employeeAssignmentWhere(this.tid())] },
        include: {
          workflow: {
            include: {
              stages: {
                orderBy: { order: 'asc' },
                include: {
                  requiredDocs: { include: { documentType: { select: { id: true, name: true, category: true } } } },
                  assignedUsers: { include: { user: { select: { id: true, firstName: true, lastName: true, email: true } } } },
                },
              },
            },
          },
          currentStage: true,
          assignedBy: { select: { id: true, firstName: true, lastName: true } },
        },
      }),
      this.prisma.employeeStageApproval.findMany({ // @tenant-reviewed: phase12-workflow-policy (dropped below unless the assignment is visible)
        where: { employeeId },
        include: { approvedBy: { select: { id: true, firstName: true, lastName: true } } },
      }),
    ]);

    if (!assignment) return null;
    return { ...assignment, stageApprovals: approvals };
  }

  async approveEmployeeStage(employeeId: string, stageId: string, actorId: string, notes?: string) {
    // Phase 1.2 (B2/B6, SEC-09 L7): tenant gate, and the approver must be a
    // member of the assignment's tenant.
    const assignment: any = await this.prisma.employeeWorkflowAssignment.findFirst({ // @tenant-reviewed: phase12-workflow-policy
      where: { employeeId, AND: [employeeAssignmentWhere(this.tid())] },
      include: { employee: { select: { tenantId: true, agency: { select: { tenantId: true } } } }, workflow: { select: { tenantId: true } } },
    });
    if (!assignment) throw new NotFoundException({ code: 'WORKFLOW.ASSIGNMENT_NOT_FOUND', message: 'No workflow assignment found for this employee' });
    // Doc 100 F-6: no approval for an employee that no longer exists.
    if (!assignment.employee) throw workflowPersonMissingError('EMPLOYEE');
    const empTenant = assignment.tenantId ?? personTenantOf(assignment.employee) ?? assignment.workflow?.tenantId ?? null;
    if (empTenant && actorId && !(await tenantMemberIds(this.legacyPrisma, empTenant, [actorId])).has(actorId)) {
      throw new ForbiddenException({ code: 'WORKFLOW.APPROVER_NOT_TENANT_MEMBER', message: 'Only a member of the assignment\'s tenant may approve its stages' });
    }

    const stage = await this.prisma.workflowStage.findFirst({
      where: { id: stageId, workflowId: assignment.workflowId },
      include: { assignedUsers: true },
    });
    if (!stage) throw new NotFoundException({ code: 'WORKFLOW.STAGE_NOT_IN_WORKFLOW', message: 'Stage not found in this employee\'s workflow' });

    const approval = await this.prisma.employeeStageApproval.upsert({
      where: { employeeId_stageId: { employeeId, stageId } },
      create: { id: require('crypto').randomUUID(), employeeId, stageId, approvedById: actorId, notes },
      update: { approvedById: actorId, approvedAt: new Date(), notes },
      include: { approvedBy: { select: { id: true, firstName: true, lastName: true } } },
    });

    return approval;
  }

  async setEmployeeCurrentStage(_employeeId: string, _stageId: string, _actorId?: string) {
    // Workflows are candidate-only — advancing an employee through a
    // pipeline stage no longer makes sense. Reads / deletes still
    // work on legacy rows.
    throw new BadRequestException({
      code: 'WORKFLOW.EMPLOYEE_MODIFY_FORBIDDEN',
      message: 'Workflows can only be modified on candidates. Employees no longer move through workflow stages.',
    });
    /* Legacy body preserved for reference:
    const assignment = await this.prisma.employeeWorkflowAssignment.findUnique({
      where: { employeeId },
    });
    if (!assignment) throw new NotFoundException({ code: 'WORKFLOW.ASSIGNMENT_NOT_FOUND', message: 'No workflow assignment found for this employee' });

    const stage = await this.prisma.workflowStage.findFirst({
      where: { id: stageId, workflowId: assignment.workflowId },
    });
    if (!stage) throw new NotFoundException({ code: 'WORKFLOW.STAGE_NOT_IN_WORKFLOW', message: 'Stage does not belong to this employee\'s workflow' });

    const [updated, approvals] = await Promise.all([
      this.prisma.employeeWorkflowAssignment.update({
        where: { employeeId },
        data: { currentStageId: stageId },
        include: {
          workflow: {
            include: {
              stages: {
                orderBy: { order: 'asc' },
                include: {
                  requiredDocs: { include: { documentType: { select: { id: true, name: true, category: true } } } },
                  assignedUsers: { include: { user: { select: { id: true, firstName: true, lastName: true, email: true } } } },
                },
              },
            },
          },
          currentStage: true,
          assignedBy: { select: { id: true, firstName: true, lastName: true } },
        },
      }),
      this.prisma.employeeStageApproval.findMany({
        where: { employeeId },
        include: { approvedBy: { select: { id: true, firstName: true, lastName: true } } },
      }),
    ]);
    return { ...updated, stageApprovals: approvals };
    */
  }

  async removeEmployeeWorkflow(employeeId: string, workflowId: string, actorId?: string) {
    const assignment = await this.prisma.employeeWorkflowAssignment.findFirst({ // @tenant-reviewed: phase12-workflow-policy
      where: { employeeId, workflowId, AND: [employeeAssignmentWhere(this.tid())] },
      include: { employee: { select: { id: true } } },
    });
    if (!assignment) throw new NotFoundException({ code: 'WORKFLOW.ASSIGNMENT_NOT_FOUND', message: 'Assignment not found' });
    // Doc 100 F-6 / F-10: a historical assignment of a missing employee is kept unchanged.
    if (!(assignment as any).employee) throw workflowPersonMissingError('EMPLOYEE');
    await this.prisma.employeeWorkflowAssignment.delete({ where: { id: assignment.id } });
    if (actorId) {
      await this.auditLog(actorId, 'DELETE', 'EmployeeWorkflowAssignment', assignment.id); // @tenant-reviewed: phase262-pipeline-audit-log-pilot
    }
    return { message: 'Employee removed from workflow' };
  }

  async getWorkflowCandidates(workflowId: string) {
    await this.getWorkflow(workflowId);
    const platform = this.ws().kind === 'platform';
    const rows: any[] = await this.prisma.candidateWorkflowAssignment.findMany({ // @tenant-reviewed: phase261-pipeline-pilot-scope (assignment-keyed; CandidateWorkflowAssignment.tenantId)
      where: { workflowId, status: 'ACTIVE', AND: [candidateAssignmentWhere(this.tid())] },
      include: {
        candidate: { select: { id: true, firstName: true, lastName: true, email: true, phone: true, candidateNumber: true, photoUrl: true, nationality: true, status: true } },
        stageProgress: {
          // ACTIVE and IN_PROGRESS both indicate "currently on this stage".
          where: { status: { in: ['ACTIVE', 'IN_PROGRESS'] as any } },
          include: { stage: { select: { id: true, name: true, color: true, order: true } } },
        },
      },
      orderBy: { assignedAt: 'desc' },
    });
    // Doc 100 F-6: a missing candidate is shown only to a platform principal, labelled.
    return rows
      .filter((a) => personRowVisible(a.candidate, platform))
      .map((a) => (a.candidate ? a : { ...a, ...missingPersonLabel('CANDIDATE') }));
  }

  async getWorkflowBoardView(workflowId: string, caller?: any) {
    const workflow = await this.getWorkflow(workflowId);
    const stages = ((workflow as any).stages as any[]).filter((s: any) => s.isActive !== false);

    // Fetch ALL employee assignments for this workflow once, group by currentStageId in JS
    // (avoid enum/text cast issue by not filtering status in Prisma)
    // Phase 1.2 (B2): pilot-independent tenant predicates; a legacy NULL
    // stamp belongs to its candidate's / employee's tenant.
    const tid = this.tid();
    const platform = this.ws().kind === 'platform';
    const allEmpAssignments = await this.prisma.employeeWorkflowAssignment.findMany({ // @tenant-reviewed: phase12-workflow-policy
      where: { workflowId, AND: [employeeAssignmentWhere(tid)] },
      select: { currentStageId: true, status: true, employee: { select: { id: true } } },
    });
    const empCountByStage = allEmpAssignments
      .filter(ea => ea.status === 'ACTIVE' && ea.currentStageId && personRowVisible(ea.employee, platform))
      .reduce<Record<string, number>>((acc, ea) => {
        acc[ea.currentStageId!] = (acc[ea.currentStageId!] ?? 0) + 1;
        return acc;
      }, {});

    const columns = await Promise.all(
      stages.map(async (stage: any) => {
        const progressItems = await this.prisma.candidateStageProgress.findMany({ // @tenant-reviewed: phase261-pipeline-pilot-scope (scope via parent assignment.tenantId)
          // Phase 2 (#39) — assignCandidate stamps IN_PROGRESS on the
          // first stage; this filter was ACTIVE-only and hid every newly
          // assigned candidate from the board. Both values mean "the
          // candidate is currently at this stage", matching line 1138.
          where: { stageId: stage.id, status: { in: ['ACTIVE', 'IN_PROGRESS'] as any }, assignment: { workflowId, AND: [candidateAssignmentWhere(tid)] } },
          include: {
            assignment: {
              include: {
                candidate: { select: { id: true, firstName: true, lastName: true, email: true, candidateNumber: true, photoUrl: true, nationality: true,
                  jobTypeId: true, jobAdId: true, tenantId: true, agency: { select: { tenantId: true } } } },
              },
            },
            approvals: { orderBy: { createdAt: 'desc' }, take: 1 },
          },
          orderBy: { enteredAt: 'asc' },
        });

        const empCount = empCountByStage[stage.id] ?? 0;
        // Doc 100 F-6: a card whose candidate no longer exists is shown only
        // to a platform principal, labelled, without a profile link.
        const visible = progressItems.filter((p: any) => p.assignment && personRowVisible(p.assignment.candidate, platform));

        return {
          stage,
          // Skip orphaned progress rows whose parent assignment has gone
          // missing (cascade delete should prevent this, but historical
          // data and direct DB edits can leave them behind). Without the
          // guard the .map dereferences null and crashes the endpoint.
          candidates: visible
            .map((p) => ({
              progressId: p.id,
              assignmentId: p.assignmentId,
              status: p.status,
              enteredAt: p.enteredAt,
              slaDeadline: p.slaDeadline,
              flagged: p.flagged,
              flagReason: p.flagReason,
              latestApproval: (p.approvals as any[])[0] ?? null,
              recentNotes: [] as any[],
              notesTotal: 0,
              candidate: (p.assignment as any)?.candidate ?? null,
              ...((p.assignment as any)?.candidate ? {} : missingPersonLabel('CANDIDATE')),
          })),
          // count = active candidates + active employees in this stage
          count: visible.length + empCount,
        };
      }),
    );

    // Phase 4 (BD-30): the three latest notes each candidate's viewer may
    // read — every stage of every assignment of the candidate (earlier stages
    // included) and, with applicants:read, the candidate's profile notes.
    // One batched query; scope and privacy are applied before the limit.
    const boardCandidateIds = [...new Set(columns.flatMap((c) => c.candidates.map((x: any) => x.candidate?.id).filter(Boolean)))] as string[];
    const { groups, totals } = await readCandidateNotes(this.legacyPrisma, { candidateIds: boardCandidateIds }, await this.noteReader(caller), WorkflowService.BOARD_NOTES);
    // Phase 4 (BD-20 / BD-31): each card's mandatory-document state for the
    // stage it is in (the same resolver the transition gate uses), so the
    // board shows red / amber / green and offers "Complete stage" only when
    // the gate can pass. One batched resolution for the whole board.
    const subjects: RequirementSubject[] = columns.flatMap((col: any) => (col.candidates as any[]).filter((c) => c.candidate).map((c) => ({
      kind: 'APPLICANT' as const, id: c.candidate.id, tenantId: personTenantOf(c.candidate), // @nullable-parent-reviewed: filtered on c.candidate above
      jobTypeId: c.candidate.jobTypeId, jobAdId: c.candidate.jobAdId, stageId: col.stage.id, // @nullable-parent-reviewed: filtered on c.candidate above
    })));
    const resolved = await resolveRequiredDocuments(this.legacyPrisma, subjects); // candidates already scoped; the resolver applies owner + tenant rules itself
    for (const col of columns) {
      for (const c of col.candidates as any[]) {
        const id = c.candidate?.id;
        c.recentNotes = id ? (groups.get(id) ?? []).map(WorkflowService.presentStageNote) : [];
        c.notesTotal = id ? (totals.get(id) ?? 0) : 0;
        const r = id ? resolved.get(subjectKey({ kind: 'APPLICANT', id })) : undefined;
        c.requiredDocs = {
          total: r?.total ?? 0, satisfied: r?.satisfied ?? 0, inReview: r?.inReview ?? 0, missing: r?.missing ?? 0, invalid: r?.invalid ?? 0, complete: r?.complete ?? true,
          pending: (r?.requirements ?? []).filter((x) => x.state !== 'SATISFIED').map((x) => ({ name: x.documentTypeName, state: x.state, reason: x.reason })),
        };
        if (c.candidate) { delete c.candidate.jobAdId; delete c.candidate.tenantId; delete c.candidate.agency; } // @nullable-parent-reviewed: inside if (c.candidate)
      }
    }

    return { workflow, columns };
  }

  /** BD-30: notes shown per candidate on the board. */
  private static readonly BOARD_NOTES = 3;

  /**
   * BD-30 "View All": every note of one candidate the caller may read, newest
   * first. The candidate must be in the caller's scope (404 otherwise).
   */
  async getCandidateNotes(candidateId: string, caller?: any) {
    const tid = this.tid();
    const candidate = await this.prisma.applicant.findFirst({ // @tenant-reviewed: bd30-view-all (candidate in the caller's tenant scope)
      where: { id: candidateId, AND: [personWhere(tid)] },
      select: { id: true },
    });
    if (!candidate) throw new NotFoundException({ code: 'APPLICANT.NOT_FOUND', message: 'Candidate not found' });
    const { groups, totals } = await readCandidateNotes(this.legacyPrisma, { candidateIds: [candidateId] }, await this.noteReader(caller), null);
    return { candidateId, total: totals.get(candidateId) ?? 0, notes: (groups.get(candidateId) ?? []).map(WorkflowService.presentStageNote) };
  }

  // ─── Stage Progress ───────────────────────────────────────────────────────

  /**
   * Phase 4 (BD-31) — "Complete stage" from the main Workflow Board. The
   * server decides the destination (the next ACTIVE stage by order — no
   * skipping by construction); on the last / final stage the stage is
   * completed (and a final stage completes the assignment). Every rule of a
   * forward transition applies (approvals, eligible approvers, responsibility,
   * mandatory documents); the move happens only if the candidate is still in
   * THIS stage when the transaction runs (a double click or a concurrent move
   * is refused, never applied twice).
   */
  async completeStage(progressId: string, actorId?: string) {
    const gate = await this.findProgressForMutationOrFail(progressId); // @tenant-reviewed: phase4-board-complete (tenant gate)
    const p: any = await this.prisma.candidateStageProgress.findUnique({
      where: { id: progressId },
      select: { id: true, status: true, assignmentId: true, stage: { select: { id: true, order: true, workflowId: true, isFinal: true } } },
    });
    if (!p || !OPEN_PROGRESS.includes(String(p.status))) {
      throw new ConflictException({ code: 'WORKFLOW.STAGE_NOT_OPEN', message: 'The candidate is no longer in this stage' });
    }
    const next = p.stage.isFinal ? null : await this.prisma.workflowStage.findFirst({
      where: { workflowId: p.stage.workflowId, order: { gt: p.stage.order }, isActive: true },
      orderBy: { order: 'asc' },
      select: { id: true },
    });
    if (next) {
      const progress = await this.advanceToStage(gate.assignmentId, next.id, actorId, progressId);
      return { action: 'ADVANCED' as const, progress };
    }
    const progress = await this.updateProgress(progressId, { status: 'COMPLETED' } as any, actorId);
    return { action: 'COMPLETED' as const, progress };
  }

  async advanceToStage(assignmentId: string, stageId: string, actorId?: string, expectSourceProgressId?: string) {
    // Phase 2.62 — parent gate: cross-tenant assignment ids raise NotFound BEFORE any write.
    const gate = await this.findCandidateAssignmentForMutationOrFail(assignmentId); // @tenant-reviewed: phase262-pipeline-transition-pilot
    const assignmentTenant = await this.assignmentTenantOf(assignmentId);

    // Phase 1.2 (B5 / B9): read, gate, close the source and open the target in
    // ONE transaction, serialised per candidate (same lock as assign /
    // reassign) — two concurrent advances cannot both pass the gate or open
    // two stages, and a refused advance writes nothing (the "already at
    // stage" 409 and the approval gate run BEFORE the source is closed).
    const { assignment, stage, sourceProgress, progress } = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'tw:wf-assign:' + gate.candidateId}, 0))`;
      // Phase 1.3 (REV-042): the gate configuration cannot change under us.
      await this.lockWorkflowConfig(tx, gate.workflowId, 'shared');
      const assignment: any = await tx.candidateWorkflowAssignment.findUnique({
        where: { id: assignmentId },
        include: {
          workflow: { include: { stages: { orderBy: { order: 'asc' }, include: { assignedUsers: true } } } },
          stageProgress: { include: { stage: { include: { assignedUsers: true } }, approvals: true } },
        },
      });
      if (!assignment) throw new NotFoundException({ code: 'WORKFLOW.ASSIGNMENT_NOT_FOUND', message: 'Assignment not found' });
      if (assignment.status !== 'ACTIVE') {
        throw new ConflictException({ code: 'WORKFLOW.ASSIGNMENT_NOT_ACTIVE', message: 'Only an active workflow assignment can be advanced' });
      }

      const stage = assignment.workflow.stages.find((s: any) => s.id === stageId);
      if (!stage) throw new BadRequestException({ code: 'WORKFLOW.STAGE_NOT_IN_WORKFLOW', message: 'Stage does not belong to this workflow' });
      if (stage.isActive === false) throw new BadRequestException({ code: 'WORKFLOW.STAGE_INACTIVE', message: 'The target stage is inactive' });

      const open = (assignment.stageProgress as any[]).filter((p) => OPEN_PROGRESS.includes(String(p.status)));
      if (open.some((p) => p.stageId === stageId)) {
        throw new ConflictException({ code: 'WORKFLOW.ALREADY_AT_STAGE', message: 'Candidate is already active in this stage' });
      }

      // The candidate leaves the stage it is in (ACTIVE / IN_PROGRESS first,
      // else a BLOCKED one — leaving a blocked stage is gated the same way).
      const sourceProgress = open.find((p) => ACTIVE_PROGRESS.includes(String(p.status))) ?? open[0] ?? null;
      if (expectSourceProgressId && sourceProgress?.id !== expectSourceProgressId) {
        throw new ConflictException({ code: 'WORKFLOW.STAGE_NOT_OPEN', message: 'The candidate is no longer in this stage' });
      }
      // Phase 4 (BD-31): a move to a later stage is a forward transition — no
      // skipping, and the full gate (approvals, eligible approvers,
      // mandatory documents). A move to an earlier stage keeps the existing
      // rules (backward semantics are not decided).
      const sourceOrder = sourceProgress ? Number(sourceProgress.stage?.order ?? 0) : null;
      const isForward = sourceOrder === null || stage.order > sourceOrder;
      if (isForward) this.assertNoSkip(assignment.workflow.stages, assignment.stageProgress, stage, sourceProgress?.stageId ?? null);
      if (sourceProgress) {
        await this.assertMayLeaveStage(sourceProgress, actorId, assignmentTenant, isForward ? { tx, candidateId: gate.candidateId } : undefined);
        await tx.candidateStageProgress.update({
          where: { id: sourceProgress.id },
          data: { status: 'COMPLETED' as any, completedAt: new Date() },
        });
      }

      const slaDeadline = stage.slaHours ? new Date(Date.now() + stage.slaHours * 3600 * 1000) : null;
      const progress = await tx.candidateStageProgress.create({
        data: {
          assignmentId,
          stageId,
          // IN_PROGRESS once the candidate enters the new stage —
          // aligns with the initial-assignment semantics.
          status: 'IN_PROGRESS' as any,
          slaDeadline: slaDeadline ?? undefined,
          ...(stage.requiresApproval ? { approvals: { create: { decision: 'PENDING' } } } : {}),
        },
        include: { stage: true, approvals: true },
      });
      return { assignment, stage, sourceProgress, progress };
    });

    if (actorId) {
      await this.auditLog(actorId, 'STAGE_ADVANCE', 'CandidateStageProgress', progress.id, { stageId, stageN: stage.name }); // @tenant-reviewed: phase262-pipeline-audit-log-pilot
    }

    // Spec §4.11 — Pipeline: a candidate moved between two stages.
    // Two audiences emit in parallel:
    //   - target stage RESPONSIBLEs → STAGE_ENTERED (their queue grew)
    //   - source stage RESPONSIBLEs → STAGE_ADVANCED (their candidate
    //     moved on, FYI)
    // If the target requires approval, target APPROVERs also receive
    // AWAITING_APPROVAL.
    const candidateId = (assignment as any).candidateId as string;
    const candidateRow = await this.prisma.applicant.findUnique({
      where: { id: candidateId },
      select: { firstName: true, lastName: true },
    });
    const candidateName = `${candidateRow?.firstName ?? ''} ${candidateRow?.lastName ?? ''}`.trim();

    const targetResponsibles = await this.stageAssigneeIds(stage.id, ['RESPONSIBLE']);
    this.notifications?.notifyUsers(
      targetResponsibles,
      NOTIF_EVENTS.PIPELINE_STAGE_ENTERED,
      'Candidate entered your stage',
      `${candidateName || 'A candidate'} is now in "${stage.name}".`,
      'APPLICANT',
      candidateId,
      {
        titleKey: 'events.pipelineStageEntered.title',
        messageKey: 'events.pipelineStageEntered.body',
        params: { candidateName, stageName: stage.name },
      },
    ).catch(e => this.logger.error('Pipeline stage-entered (advance) notification error:', e));

    if (sourceProgress) {
      const sourceResponsibles = await this.stageAssigneeIds(sourceProgress.stageId, ['RESPONSIBLE']);
      this.notifications?.notifyUsers(
        sourceResponsibles,
        NOTIF_EVENTS.PIPELINE_STAGE_ADVANCED,
        'Candidate advanced',
        `${candidateName || 'A candidate'} advanced from "${sourceProgress.stage.name}" to "${stage.name}".`,
        'APPLICANT',
        candidateId,
        {
          titleKey: 'events.pipelineStageAdvanced.title',
          messageKey: 'events.pipelineStageAdvanced.body',
          params: { candidateName, fromStage: sourceProgress.stage.name, toStage: stage.name },
        },
      ).catch(e => this.logger.error('Pipeline stage-advanced notification error:', e));
    }

    if ((stage as any).requiresApproval) {
      const targetApprovers = await this.stageAssigneeIds(stage.id, ['APPROVER', 'REVIEWER']);
      this.notifications?.notifyUsers(
        targetApprovers,
        NOTIF_EVENTS.PIPELINE_AWAITING_APPROVAL,
        'Candidate awaiting your approval',
        `${candidateName || 'A candidate'} is waiting for approval at "${stage.name}".`,
        'APPLICANT',
        candidateId,
        {
          titleKey: 'events.pipelineAwaitingApproval.title',
          messageKey: 'events.pipelineAwaitingApproval.body',
          params: { candidateName, stageName: stage.name },
        },
      ).catch(e => this.logger.error('Pipeline awaiting-approval (advance) notification error:', e));
    }

    return progress;
  }

  async updateProgress(progressId: string, dto: UpdateWorkflowStageProgressDto, actorId?: string) {
    // Phase 2.62 — progress parent gate via assignment.tenantId.
    const gate = await this.findProgressForMutationOrFail(progressId); // @tenant-reviewed: phase262-pipeline-transition-pilot
    const status = String(dto?.status ?? '').toUpperCase();
    if (!(PROGRESS_STATUSES as readonly string[]).includes(status)) {
      throw new BadRequestException({
        code: 'WORKFLOW.INVALID_PROGRESS_STATUS',
        message: `status must be one of ${PROGRESS_STATUSES.join(', ')}`,
        params: { allowed: PROGRESS_STATUSES.join(', ') },
      });
    }
    const assignmentRef = await this.prisma.candidateWorkflowAssignment.findUnique({ where: { id: gate.assignmentId }, select: { candidateId: true, workflowId: true } });
    const candidateId = assignmentRef?.candidateId ?? gate.assignmentId;
    const assignmentTenant = await this.assignmentTenantOf(gate.assignmentId);

    // Phase 1.2 (B5, SEC-33): PATCH progress is a transition path like
    // advance. Completing or skipping a stage the candidate is still in
    // passes THE SAME gate (approvals / responsibility); re-opening a closed
    // stage is refused while another stage of the assignment is open (one
    // current stage). One transaction, same per-candidate lock as advance.
    const { updated, progress } = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'tw:wf-assign:' + candidateId}, 0))`;
      if (assignmentRef?.workflowId) await this.lockWorkflowConfig(tx, assignmentRef.workflowId, 'shared'); // Phase 1.3 (REV-042)
      const progress: any = await tx.candidateStageProgress.findUnique({
        where: { id: progressId },
        include: { stage: { include: { assignedUsers: true } }, approvals: true },
      });
      if (!progress) throw new NotFoundException({ code: 'WORKFLOW.PROGRESS_NOT_FOUND', message: 'Progress record not found' });
      const wasOpen = OPEN_PROGRESS.includes(String(progress.status));
      // Phase 4 (BD-31): skipping is prohibited — no new SKIPPED state
      // (historical SKIPPED rows are preserved untouched).
      if (status === 'SKIPPED' && String(progress.status) !== 'SKIPPED') {
        throw new ConflictException({
          code: 'WORKFLOW.STAGE_SKIP_NOT_ALLOWED',
          message: `Stages cannot be skipped: "${progress.stage?.name ?? ''}" must be completed.`,
          params: { stageName: progress.stage?.name ?? '', targetStage: '' },
        });
      }
      const leaving = wasOpen && status === 'COMPLETED';
      // A generic progress update is held to the SAME forward gate as advance
      // (approvals, eligible approvers, mandatory documents).
      if (leaving) await this.assertMayLeaveStage(progress, actorId, assignmentTenant, { tx, candidateId });
      if (ACTIVE_PROGRESS.includes(status) && !ACTIVE_PROGRESS.includes(String(progress.status))) {
        const otherOpen = await tx.candidateStageProgress.count({
          where: { assignmentId: progress.assignmentId, id: { not: progressId }, status: { in: OPEN_PROGRESS as any } },
        });
        if (otherOpen > 0) {
          throw new ConflictException({ code: 'WORKFLOW.ASSIGNMENT_HAS_OPEN_STAGE', message: 'The candidate is already in another stage of this workflow' });
        }
      }

      const data: any = { status };
      if (status === 'COMPLETED' && progress.status !== 'COMPLETED') data.completedAt = new Date();
      if (dto.flagged !== undefined) data.flagged = dto.flagged;
      if (dto.flagReason !== undefined) data.flagReason = dto.flagReason;

      const updated = await tx.candidateStageProgress.update({
        where: { id: progressId },
        data,
        include: { stage: true, assignment: true },
      });

      // If final stage completed, complete the assignment
      if (status === 'COMPLETED' && leaving && progress.stage?.isFinal) {
        await tx.candidateWorkflowAssignment.update({
          where: { id: (updated as any).assignmentId },
          data: { status: 'COMPLETED', completedAt: new Date() },
        });
      }
      return { updated, progress };
    });
    if (actorId) {
      await this.auditLog(actorId, 'STAGE_PROGRESS_UPDATE', 'CandidateStageProgress', progressId, { from: progress.status, to: status }); // @tenant-reviewed: phase262-pipeline-audit-log-pilot
    }

    // Spec §4.11 — Pipeline: a stage progress was rejected. Audience
    // is the workflow's access users + the source stage RESPONSIBLEs,
    // so anyone tracking the candidate hears about it.
    if ((status as string) === 'REJECTED') {
      const assignment = await this.prisma.candidateWorkflowAssignment.findUnique({
        where: { id: (updated as any).assignmentId },
        select: { candidateId: true, workflowId: true },
      });
      if (assignment) {
        const candidateRow = await this.prisma.applicant.findUnique({
          where: { id: assignment.candidateId },
          select: { firstName: true, lastName: true },
        });
        const candidateName = `${candidateRow?.firstName ?? ''} ${candidateRow?.lastName ?? ''}`.trim();
        const stageName = (updated as any).stage?.name ?? '';
        const reason = (dto as any).flagReason ?? (progress as any).flagReason ?? '';
        const audience = Array.from(new Set([
          ...await this.workflowAudienceIds(assignment.workflowId),
          ...await this.stageAssigneeIds((updated as any).stageId, ['RESPONSIBLE']),
        ]));
        this.notifications?.notifyUsers(
          audience,
          NOTIF_EVENTS.PIPELINE_STAGE_REJECTED,
          'Candidate rejected at a stage',
          reason
            ? `${candidateName || 'A candidate'} was rejected at "${stageName}": ${reason}`
            : `${candidateName || 'A candidate'} was rejected at "${stageName}".`,
          'APPLICANT',
          assignment.candidateId,
          {
            titleKey: 'events.pipelineStageRejected.title',
            messageKey: 'events.pipelineStageRejected.body',
            params: { candidateName, stageName, reason },
          },
        ).catch(e => this.logger.error('Pipeline stage-rejected notification error:', e));
      }
    }

    return updated;
  }

  // ─── Notes ────────────────────────────────────────────────────────────────

  // Phase 1.2 (B7, REV-035 / SEC-09 L5): a note inherits the tenant of its
  // progress → assignment; add and delete pass the same tenant gate as every
  // other progress mutation (RBAC unchanged: WRITE roles + workflow:create /
  // workflow:delete).
  //
  // Phase 4 (BD-32): a stage note is a ProfileNote of the candidate with
  // sourceType WORKFLOW_STAGE and its assignment / progress / stage (and the
  // stage name) as provenance. Deleting is a soft delete by the author or a
  // System Admin of the note's owning tenant (canonical note policy); a
  // private note the caller may not read is "not found".
  async addNote(progressId: string, dto: CreateStageNoteDto, actorId?: string, caller?: any) {
    const progress: any = await this.findProgressForMutationOrFail(progressId); // @tenant-reviewed: phase12-workflow-policy
    if (!actorId) throw new ForbiddenException('Authentication required');
    const assignment = await this.prisma.candidateWorkflowAssignment.findUnique({ // @tenant-reviewed: bd32-stage-note (assignment of a progress row that passed the tenant gate)
      where: { id: progress.assignmentId }, select: { id: true, candidateId: true },
    });
    if (!assignment) throw new NotFoundException({ code: 'WORKFLOW.PROGRESS_NOT_FOUND', message: 'Progress record not found' });
    // Phase 5 (REV-061): the note's tenant is the assignment's AUTHORITATIVE
    // tenant — every attribution (assignment, workflow, candidate, agency,
    // converted employee) must agree; a conflict is refused, never guessed.
    // Written in one transaction with the candidate row FOR SHARE and the
    // caller's account / membership re-read.
    const note: any = await (this.legacyPrisma as any).$transaction(async (tx: any) => {
      await tx.$queryRaw`SELECT 1 FROM "applicants" WHERE "id" = ${assignment.candidateId} FOR SHARE`;
      const attr = stageNoteAttributionValues('a');
      const rows: Array<{ consistent: boolean; tenantId: string | null }> = await tx.$queryRaw(Prisma.sql`
        SELECT ${consistentSql(attr)} AS "consistent", ${authoritativeSql(attr)} AS "tenantId"
          FROM "candidate_workflow_assignments" a WHERE a."id" = ${assignment.id} FOR SHARE OF a`);
      const r = rows[0];
      const tid = this.tid();
      if (!r || !r.consistent || (tid && r.tenantId !== tid)) {
        throw new ConflictException({ code: 'WORKFLOW.ASSIGNMENT_ATTRIBUTION_CONFLICT', message: 'This workflow assignment has conflicting ownership; a note cannot be added until it is reviewed' });
      }
      const tenantId = r.tenantId ?? null;
      if (caller) await revalidateActorInTx(tx, caller, { recordTenantId: tenantId });
      return tx.profileNote.create({
      data: {
        ownerType: 'CANDIDATE',
        ownerId: assignment.candidateId,
        text: dto.content,
        isPrivate: dto.isPrivate === true,
        sourceType: 'WORKFLOW_STAGE',
        tenantId,
        createdById: actorId,
        workflowAssignmentId: assignment.id,
        workflowProgressId: progressId,
        workflowStageId: progress.stageId,
        workflowStageName: progress.stage?.name ?? null,
      },
      include: { createdBy: { select: { id: true, firstName: true, lastName: true } } },
      });
    }, { maxWait: 10_000, timeout: 30_000 });
    await this.auditLog(actorId, 'CREATE', 'ProfileNote', note.id, { progressId, isPrivate: note.isPrivate, sourceType: 'WORKFLOW_STAGE' }); // @tenant-reviewed: phase262-pipeline-audit-log-pilot
    return {
      id: note.id, progressId, content: note.text, isPrivate: note.isPrivate,
      authorId: note.createdById, author: note.createdBy ?? null, createdAt: note.createdAt, updatedAt: note.updatedAt,
      stageId: progress.stageId, stageName: note.workflowStageName, sourceType: 'WORKFLOW_STAGE',
      legacyStageNote: false, editable: true,
    };
  }

  async deleteNote(noteId: string, actorId?: string, caller?: any) {
    const notFound = () => new NotFoundException({ code: 'WORKFLOW.NOTE_NOT_FOUND', message: 'Note not found' });
    const forbidden = () => new ForbiddenException({ code: 'NOTE.AUTHOR_OR_ADMIN_REQUIRED', message: 'Only the author or an administrator of the owning organisation can change this note' });
    if (!actorId) throw new ForbiddenException('Authentication required');
    const tid = this.tid();
    const admin = await noteAdminTenants(this.legacyPrisma, actorId);

    // 1. A stage note in the unified store. Scope: its candidate is in the
    //    caller's tenant and the note is stamped with that tenant (or none).
    const unified: any = await (this.legacyPrisma as any).profileNote.findFirst({ // @tenant-reviewed: bd32-stage-note (scope checked below through the owning candidate and the note tenant)
      where: { id: noteId, deletedAt: null, sourceType: 'WORKFLOW_STAGE', ownerType: { in: ['APPLICANT', 'CANDIDATE'] } },
    });
    if (unified) {
      const inScope = await this.prisma.applicant.findFirst({ // @tenant-reviewed: bd32-stage-note
        where: { id: unified.ownerId, AND: [personWhere(tid)] }, select: { id: true },
      });
      if (!inScope || (tid && unified.tenantId && unified.tenantId !== tid)) throw notFound();
      // Phase 5 (REV-061): every attribution of the note must name the scope tenant.
      if (!attributionMatches(await profileNoteAttribution(this.legacyPrisma, noteId), tid)) throw notFound();
      if (!mayReadNote(unified, actorId, admin)) throw notFound();
      if (!mayModifyNote(unified, actorId, admin)) throw forbidden();
      // Re-decided on the locked note (owner FOR SHARE first, the conversion's order).
      const count: number = await (this.legacyPrisma as any).$transaction(async (tx: any) => {
        await tx.$queryRaw`SELECT 1 FROM "applicants" WHERE "id" = ${unified.ownerId} FOR SHARE`;
        const cur: any[] = await tx.$queryRaw`SELECT "ownerType"::text AS "ownerType", "ownerId", ${isAoProjection(tx) ? Prisma.sql`false AS "isPrivate"` : Prisma.sql`"isPrivate"`}, "createdById", "tenantId" FROM "profile_notes" WHERE "id" = ${noteId} AND "deletedAt" IS NULL FOR UPDATE`;
        const n = cur[0];
        if (!n || n.ownerId !== unified.ownerId || !['APPLICANT', 'CANDIDATE'].includes(n.ownerType)) throw notFound();
        if (!attributionMatches(await profileNoteAttribution(tx, noteId), tid)) throw notFound();
        if (caller) await revalidateActorInTx(tx, caller, { recordTenantId: tid ?? undefined });
        const adminNow = await noteAdminTenants(tx, actorId);
        if (!mayReadNote(n, actorId, adminNow)) throw notFound();
        if (!mayModifyNote(n, actorId, adminNow)) throw forbidden();
        const r = await tx.profileNote.updateMany({ where: { id: noteId, deletedAt: null }, data: { deletedAt: new Date(), deletedById: actorId } });
        return r.count;
      }, { maxWait: 10_000, timeout: 30_000 });
      if (count !== 1) throw notFound();
      await this.auditLog(actorId, 'DELETE', 'ProfileNote', noteId, { progressId: unified.workflowProgressId, sourceType: 'WORKFLOW_STAGE' }); // @tenant-reviewed: phase262-pipeline-audit-log-pilot
      return { message: 'Note deleted' };
    }

    // 2. A historical stage note not carried over yet (legacy table).
    const note = await this.prisma.candidateStageNote.findFirst({ // @tenant-reviewed: phase12-workflow-policy
      where: { id: noteId, deletedAt: null, progress: { assignment: candidateAssignmentWhere(tid) } },
      include: { progress: { select: { assignmentId: true } } },
    });
    if (!note) throw notFound();
    // Phase 5 (REV-062): a historical stage note is attributed by comparing
    // every attribution (not a COALESCE); a conflicting one is "not found".
    const attr = await stageNoteAttribution(this.legacyPrisma, noteId);
    if (!attributionMatches(attr, tid)) throw notFound();
    const noteTenant = attr!.tenantId;
    const facts = { authorId: note.authorId, isPrivate: note.isPrivate, tenantId: noteTenant };
    if (!mayReadNote(facts, actorId, admin)) throw notFound();
    if (!mayModifyNote(facts, actorId, admin)) throw forbidden();
    await this.legacyPrisma.$transaction(async (tx: any) => {
      const live: Array<{ id: string }> = await tx.$queryRaw`SELECT "id" FROM "candidate_stage_notes" WHERE "id" = ${noteId} AND "deletedAt" IS NULL FOR UPDATE`;
      if (!live.length) throw notFound();
      if (!attributionMatches(await stageNoteAttribution(tx, noteId), tid)) throw notFound();
      if (caller) await revalidateActorInTx(tx, caller, { recordTenantId: tid ?? undefined });
      const now = new Date();
      await tx.candidateStageNote.update({ where: { id: noteId }, data: { deletedAt: now } });
      // A copy carried over meanwhile is deleted with it (never shown live).
      await tx.profileNote.updateMany({ where: { sourceStageNoteId: noteId, deletedAt: null }, data: { deletedAt: now, deletedById: actorId } });
    });
    await this.auditLog(actorId, 'DELETE', 'CandidateStageNote', noteId, { progressId: note.progressId }); // @tenant-reviewed: phase262-pipeline-audit-log-pilot
    return { message: 'Note deleted' };
  }

  // ─── Flag ─────────────────────────────────────────────────────────────────

  async toggleProgressFlag(progressId: string, flagged: boolean, reason: string | null, actorId?: string) {
    // Phase 7A (E3): an object reason was a 500; bounded like other notes.
    guardString(reason, 'reason', { nullable: true, max: 2000 });
    // Phase 2.62 — progress parent gate via assignment.tenantId.
    const progress = await this.findProgressForMutationOrFail(progressId); // @tenant-reviewed: phase262-pipeline-transition-pilot
    const updated = await this.prisma.candidateStageProgress.update({
      where: { id: progressId },
      data: {
        flagged,
        flagReason: flagged ? (reason ?? progress.flagReason ?? null) : null,
      },
    });
    // @tenant-reviewed: phase262-pipeline-audit-log-pilot
    await this.auditLog(actorId, flagged ? 'STAGE_PROGRESS_FLAG' : 'STAGE_PROGRESS_UNFLAG',
      'WORKFLOW_STAGE_PROGRESS', progressId, { flagged, reason: reason ?? null });

    // Spec §4.11 — Pipeline: a candidate was flagged for attention.
    // Emit only on flag-up (un-flagging is informational, not an
    // alert). Audience: workflow access list + stage RESPONSIBLEs.
    if (flagged) {
      const assignment = await this.prisma.candidateWorkflowAssignment.findUnique({
        where: { id: (updated as any).assignmentId },
        select: { candidateId: true, workflowId: true },
      });
      if (assignment) {
        const candidateRow = await this.prisma.applicant.findUnique({
          where: { id: assignment.candidateId },
          select: { firstName: true, lastName: true },
        });
        const candidateName = `${candidateRow?.firstName ?? ''} ${candidateRow?.lastName ?? ''}`.trim();
        const audience = Array.from(new Set([
          ...await this.workflowAudienceIds(assignment.workflowId),
          ...await this.stageAssigneeIds((updated as any).stageId, ['RESPONSIBLE']),
        ]));
        this.notifications?.notifyUsers(
          audience,
          NOTIF_EVENTS.PIPELINE_FLAGGED,
          'Candidate flagged for attention',
          reason
            ? `${candidateName || 'A candidate'} was flagged: ${reason}`
            : `${candidateName || 'A candidate'} was flagged for attention.`,
          'APPLICANT',
          assignment.candidateId,
          {
            titleKey: 'events.pipelineFlagged.title',
            messageKey: 'events.pipelineFlagged.body',
            params: { candidateName, reason: reason ?? '' },
          },
        ).catch(e => this.logger.error('Pipeline flagged notification error:', e));
      }
    }
    return updated;
  }

  // ─── Approvals ────────────────────────────────────────────────────────────

  async submitApproval(progressId: string, dto: CreateStageApprovalDto, actorId?: string) {
    // Phase 2.62 — progress parent gate via assignment.tenantId.
    const gate = await this.findProgressForMutationOrFail(progressId); // @tenant-reviewed: phase262-pipeline-transition-pilot
    // Phase 1.2 (B6, SEC-34 / SEC-28): the approver must be a CURRENT member of
    // the assignment's tenant — being listed is not enough (a legacy list may
    // hold a foreign or since-removed user; new lists are validated on write).
    const assignmentTenant = await this.assignmentTenantOf(gate.assignmentId);
    if (!actorId || (assignmentTenant && !(await tenantMemberIds(this.legacyPrisma, assignmentTenant, [actorId])).has(actorId))) {
      throw new ForbiddenException({ code: 'WORKFLOW.APPROVER_NOT_TENANT_MEMBER', message: 'Only a member of the candidate\'s tenant may approve this stage' });
    }
    const ref = await this.prisma.candidateWorkflowAssignment.findUnique({
      where: { id: gate.assignmentId }, select: { candidateId: true, workflowId: true },
    });
    if (!ref) throw new NotFoundException({ code: 'WORKFLOW.PROGRESS_NOT_FOUND', message: 'Progress record not found' });

    // Phase 1.3 (REV-042): an approval decision is written under the SAME
    // per-candidate lock as advance / PATCH progress, and the workflow
    // configuration lock (shared). Everything it depends on is re-read under
    // those locks: the stage is still open for the candidate (never recorded
    // after the stage closed), the stage still requires approval, the actor
    // is still a configured approver. One decision per approver and progress:
    // concurrent submissions by the same approver update one row instead of
    // inserting duplicates, and a transition that runs concurrently counts
    // either the previous or the new decision — never a revoked one after
    // its revocation committed.
    return this.prisma.$transaction(async (tx: any) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'tw:wf-assign:' + ref.candidateId}, 0))`;
      await this.lockWorkflowConfig(tx, ref.workflowId, 'shared');
      const progress: any = await tx.candidateStageProgress.findUnique({
        where: { id: progressId },
        include: { stage: { include: { assignedUsers: true } }, assignment: { select: { status: true } } },
      });
      if (!progress) throw new NotFoundException({ code: 'WORKFLOW.PROGRESS_NOT_FOUND', message: 'Progress record not found' });
      if (!progress.stage?.requiresApproval) throw new BadRequestException({ code: 'WORKFLOW.APPROVAL_NOT_REQUIRED', message: 'This stage does not require approval' });
      // Phase 1.2 (B5): a decision is recorded only on a stage the candidate is
      // still in — never on a closed (completed / skipped) progress, nor on a
      // closed assignment.
      if (!OPEN_PROGRESS.includes(String(progress.status)) || progress.assignment?.status !== 'ACTIVE') {
        throw new ConflictException({ code: 'WORKFLOW.PROGRESS_NOT_OPEN', message: 'This stage is already closed for the candidate' });
      }

      // Only users assigned with role APPROVER (or legacy REVIEWER)
      // may submit approval decisions. Responsible-only users can
      // process the candidate but cannot sign off on approvals.
      const approvers = (progress.stage.assignedUsers ?? []).filter((u: any) => u.role === 'APPROVER' || u.role === 'REVIEWER');
      if (approvers.length > 0 && !approvers.some((u: any) => u.userId === actorId)) {
        throw new ForbiddenException({
          code: 'WORKFLOW.NOT_AN_APPROVER',
          message: `You are not an approver for "${progress.stage.name}". Only assigned approvers may approve this stage.`,
          params: { stageName: progress.stage.name },
        });
      }

      const include = { approvedBy: { select: { id: true, firstName: true, lastName: true } } };
      const existing = await tx.candidateStageApproval.findMany({
        where: { progressId, approvedById: actorId }, orderBy: { createdAt: 'asc' }, select: { id: true },
      });
      if (existing.length > 0) {
        // Historical duplicates of the same approver (pre-1.3 races) are not
        // deleted; the earliest row carries the current decision and the
        // gate counts distinct approvers, so duplicates never add weight.
        return tx.candidateStageApproval.update({
          where: { id: existing[0].id },
          data: { decision: dto.decision as any, notes: dto.notes, decidedAt: new Date(), approvedById: actorId },
          include,
        });
      }
      return tx.candidateStageApproval.create({
        data: { progressId, decision: dto.decision as any, notes: dto.notes, decidedAt: new Date(), approvedById: actorId },
        include,
      });
    });
  }

  // ─── WorkflowStage Detail ─────────────────────────────────────────────────

  async getWorkflowStageDetails(stageId: string, caller?: any) {
    // Phase 1.2 (B2, SEC-09 L3): the stage's workflow must be readable by the
    // caller (own tenant or a global template), and only the caller's
    // tenant's people are listed in it.
    const tid = this.tid();
    const stage = await this.prisma.workflowStage.findFirst({ // @tenant-reviewed: phase12-workflow-policy
      where: { id: stageId, workflow: { deletedAt: null, ...this.workflowReadWhere() } },
      include: {
        requiredDocs: { include: { documentType: { select: { id: true, name: true, category: true } } } },
        assignedUsers: { include: { user: { select: { id: true, firstName: true, lastName: true, email: true } } } },
        workflow: { select: { id: true, name: true } },
      },
    });
    if (!stage) throw new NotFoundException({ code: 'WORKFLOW.STAGE_NOT_FOUND', message: 'Stage not found' });

    // All stages in the workflow for "Stage X of Y"
    const allStages = await this.prisma.workflowStage.findMany({
      where: { workflowId: stage.workflowId },
      orderBy: { order: 'asc' },
      select: { id: true, order: true, name: true },
    });

    // Active candidates in this stage (via CandidateStageProgress).
    // assignCandidate / advanceToStage write status='IN_PROGRESS'; the
    // legacy code path that pre-dated the in-progress flag wrote 'ACTIVE'.
    // Both represent "currently on this stage" — accept either.
    const ACTIVE_STAGE_STATUSES = ['ACTIVE', 'IN_PROGRESS'] as any;
    const platform = this.ws().kind === 'platform';
    const [progressRows, employeeRows] = await Promise.all([
      this.prisma.candidateStageProgress.findMany({
        where: { stageId, status: { in: ACTIVE_STAGE_STATUSES }, assignment: candidateAssignmentWhere(tid) },
        include: {
          assignment: {
            include: {
              candidate: {
                select: {
                  id: true, firstName: true, lastName: true, email: true,
                  candidateNumber: true, leadNumber: true, photoUrl: true, nationality: true,
                  jobTypeId: true, jobAdId: true, tenantId: true, agency: { select: { tenantId: true } },
                },
              },
            },
          },
          approvals: {
            orderBy: { createdAt: 'desc' },
            include: { approvedBy: { select: { id: true, firstName: true, lastName: true } } },
          },
        },
        orderBy: { enteredAt: 'asc' },
      }),
      // Active employees whose currentStageId === this stage
      // Note: filter status in JS to avoid Prisma enum/text cast issue with pg adapter
      this.prisma.employeeWorkflowAssignment.findMany({
        where: { currentStageId: stageId, AND: [employeeAssignmentWhere(tid)] },
        include: {
          employee: {
            select: {
              id: true, firstName: true, lastName: true, email: true,
              employeeNumber: true, photoUrl: true, nationality: true, status: true,
              jobTypeId: true, tenantId: true, agency: { select: { tenantId: true } },
            },
          },
        },
        orderBy: { assignedAt: 'asc' },
      }),
    ]);
    // Doc 100 F-6: rows of a missing candidate / employee only for a platform principal.
    const progressItems = progressRows.filter((p: any) => p.assignment && personRowVisible(p.assignment.candidate, platform));
    const employeeAssignments = employeeRows.filter((ea: any) => personRowVisible(ea.employee, platform));

    // Batch load requirements for all people in the stage at once.
    const candidateIds = progressItems
      .map(p => (p.assignment as any)?.candidate?.id)
      .filter(Boolean);

    // Phase 4 (BD-20): the canonical resolver — union of this stage's, the
    // person's job type's and job ad's required documents, with provenance;
    // VERIFIED + owned + in tenant + not expired / archived / deleted
    // satisfies, PENDING is in review, procurement never satisfies.
    const subjects: RequirementSubject[] = [
      ...progressItems.filter((p: any) => p.assignment?.candidate).map((p: any) => {
        const c = p.assignment.candidate;
        return { kind: 'APPLICANT' as const, id: c.id, tenantId: personTenantOf(c), jobTypeId: c.jobTypeId, jobAdId: c.jobAdId, stageId };
      }),
      ...employeeAssignments.filter((ea: any) => ea.employee).map((ea: any) => {
        const e = ea.employee;
        return { kind: 'EMPLOYEE' as const, id: e.id, tenantId: personTenantOf(e), jobTypeId: e.jobTypeId, stageId };
      }),
    ];
    const resolved = await resolveRequiredDocuments(this.legacyPrisma, subjects); // subjects already scoped; the resolver applies owner + tenant rules itself

    const buildDocSummary = (kind: 'APPLICANT' | 'EMPLOYEE', entityId: string) => {
      const r = resolved.get(subjectKey({ kind, id: entityId }));
      const total = r?.total ?? 0;
      const failed = (r?.requirements ?? []).some((x) => x.state === 'MISSING' && (x.reason === 'REJECTED' || x.reason === 'EXPIRED'));
      let overallStatus: 'APPROVED' | 'PENDING_REVIEW' | 'REJECTED' | 'NOT_STARTED';
      if (total === 0) overallStatus = 'NOT_STARTED';
      else if (r!.complete) overallStatus = 'APPROVED';
      else if (failed) overallStatus = 'REJECTED';
      else if (r!.inReview > 0 || r!.satisfied > 0) overallStatus = 'PENDING_REVIEW';
      else overallStatus = 'NOT_STARTED';
      return {
        requiredDocsTotal: total,
        requiredDocsUploaded: (r?.satisfied ?? 0) + (r?.inReview ?? 0),
        requiredDocsVerified: r?.satisfied ?? 0,
        requiredDocsMissing: r?.missing ?? 0,
        requiredDocsComplete: r?.complete ?? true,
        documentStatus: overallStatus,
        requirements: r?.requirements ?? [],
      };
    };

    const WARNING_WINDOW_MS = 3 * 86400000; // warn when <3 days remain
    const computeDeadlineStatus = (slaDeadline: Date | null): 'ON_TIME' | 'WARNING' | 'OVERDUE' | 'NO_DEADLINE' => {
      if (!slaDeadline) return 'NO_DEADLINE';
      const diff = new Date(slaDeadline).getTime() - Date.now();
      if (diff < 0) return 'OVERDUE';
      if (diff <= WARNING_WINDOW_MS) return 'WARNING';
      return 'ON_TIME';
    };

    // Responsible users for the stage (filter by role)
    const responsibleUsers = (stage.assignedUsers as any[])
      .filter(u => String(u.role).toUpperCase() === 'RESPONSIBLE')
      .map(u => ({
        id:        u.user?.id,
        firstName: u.user?.firstName,
        lastName:  u.user?.lastName,
        email:     u.user?.email,
      }))
      .filter(u => u.id);

    // Phase 4 (BD-30): latest notes per candidate from the unified reader
    // (scope + privacy before the limit; all stages of the candidate).
    const { groups: stageNoteGroups, totals: stageNoteTotals } = await readCandidateNotes(
      this.legacyPrisma, { candidateIds: [...new Set(candidateIds as string[])] }, await this.noteReader(caller), 5);

    // Map candidates. Skip orphaned progress rows (assignment hard-
    // deleted out from under them) instead of crashing on the deref.
    const candidateEntries = progressItems
      .filter((p: any) => p.assignment)
      .map((p) => {
      const daysInStage = Math.floor((Date.now() - new Date(p.enteredAt).getTime()) / 86400000);
      const candidate = (p.assignment as any)?.candidate ?? null;
      const docSummary = buildDocSummary('APPLICANT', candidate?.id ?? '');
      const approvalsArr = (p.approvals as any[]) ?? [];
      const notesArr = (stageNoteGroups.get(candidate?.id ?? '') ?? []).map(WorkflowService.presentStageNote);
      return {
        progressId: p.id,
        assignmentId: p.assignmentId,
        personType: 'CANDIDATE' as const,
        personId:   candidate?.id,
        firstName:  candidate?.firstName,
        lastName:   candidate?.lastName,
        email:      candidate?.email,
        systemId:   candidate?.candidateNumber,
        applicationId: candidate?.candidateNumber ?? candidate?.leadNumber ?? null,
        photoUrl:   candidate?.photoUrl,
        nationality: candidate?.nationality,
        enteredAt:  p.enteredAt,
        slaDeadline: p.slaDeadline,
        flagged:    p.flagged,
        flagReason: (p as any).flagReason ?? null,
        daysInStage,
        ...docSummary,
        checklistCompleted: 0,
        checklistTotal: 0,
        deadlineStatus: computeDeadlineStatus(p.slaDeadline),
        responsibleUsers,
        latestApproval: approvalsArr[0] ?? null,
        recentNotes: notesArr,
        notesTotal: stageNoteTotals.get(candidate?.id ?? '') ?? 0,
        profileLink: candidate ? `/dashboard/applicants/${candidate.id}` : null,
        ...(candidate ? {} : missingPersonLabel('CANDIDATE')),
      };
    });

    // Map employees (filter ACTIVE in JS — avoids Prisma enum/text cast issue with pg adapter)
    const employeeEntries = employeeAssignments.filter(ea => ea.status === 'ACTIVE').map((ea) => {
      const emp = (ea as any).employee;
      const daysInStage = Math.floor((Date.now() - new Date(ea.assignedAt).getTime()) / 86400000);
      const docSummary = buildDocSummary('EMPLOYEE', emp?.id ?? '');
      return {
        progressId:  ea.id,
        assignmentId: ea.id,
        personType:  'EMPLOYEE' as const,
        personId:    emp?.id,
        firstName:   emp?.firstName,
        lastName:    emp?.lastName,
        email:       emp?.email,
        systemId:    emp?.employeeNumber,
        applicationId: emp?.employeeNumber ?? null,
        photoUrl:    emp?.photoUrl,
        nationality: emp?.nationality,
        enteredAt:   ea.assignedAt,
        slaDeadline: null,
        flagged:     false,
        flagReason:  null,
        daysInStage,
        ...docSummary,
        checklistCompleted: 0,
        checklistTotal: 0,
        deadlineStatus: 'NO_DEADLINE' as const,
        responsibleUsers,
        latestApproval: null,
        recentNotes: [] as any[],
        profileLink: emp ? `/dashboard/employees/${emp.id}` : null,
        ...(emp ? {} : missingPersonLabel('EMPLOYEE')),
      };
    });

    const allPeople = [...candidateEntries, ...employeeEntries];
    const avgDays = allPeople.length > 0
      ? Math.round(allPeople.reduce((s, c) => s + c.daysInStage, 0) / allPeople.length)
      : 0;
    const atRiskCount = allPeople.filter(c => c.daysInStage > 14).length;

    return {
      stage,
      allStages,
      people: allPeople,
      stats: {
        total:          allPeople.length,
        candidatesCount: candidateEntries.length,
        employeesCount:  employeeEntries.length,
        avgDays,
        atRiskCount,
      },
    };
  }

  // ─── Stats ────────────────────────────────────────────────────────────────

  async getWorkflowStats(workflowId: string) {
    await this.getWorkflow(workflowId);
    const tid = this.tid(); // @tenant-reviewed: phase12-workflow-policy
    const cw = candidateAssignmentWhere(tid);
    const ew = employeeAssignmentWhere(tid);
    const [candidateActive, candidateCompleted, flaggedCount, slaBreached, empAssignments] = await Promise.all([
      this.prisma.candidateWorkflowAssignment.count({ where: { workflowId, status: 'ACTIVE',    AND: [cw] } }), // @tenant-reviewed: phase261-pipeline-pilot-scope
      this.prisma.candidateWorkflowAssignment.count({ where: { workflowId, status: 'COMPLETED', AND: [cw] } }), // @tenant-reviewed: phase261-pipeline-pilot-scope
      // status filter accepts both ACTIVE and IN_PROGRESS — see comment in
      // getWorkflowStageDetails. Stays in sync with the stage details view
      // so badge counts and the in-stage roster never disagree.
      this.prisma.candidateStageProgress.count({ where: { assignment: { workflowId, AND: [cw] }, flagged: true, status: { in: ['ACTIVE', 'IN_PROGRESS'] as any } } }), // @tenant-reviewed: phase261-pipeline-pilot-scope
      this.prisma.candidateStageProgress.count({ where: { assignment: { workflowId, AND: [cw] }, status: { in: ['ACTIVE', 'IN_PROGRESS'] as any }, slaDeadline: { lt: new Date() } } }), // @tenant-reviewed: phase261-pipeline-pilot-scope
      // Fetch employee assignments and filter in JS (avoid enum/text cast issue)
      this.prisma.employeeWorkflowAssignment.findMany({ // @tenant-reviewed: phase261-pipeline-pilot-scope
        where: { workflowId, AND: [ew] },
        select: { status: true },
      }),
    ]);

    const empActive    = empAssignments.filter(ea => ea.status === 'ACTIVE').length;
    const empCompleted = empAssignments.filter(ea => ea.status === 'COMPLETED').length;

    return {
      totalActive:    candidateActive    + empActive,
      totalCompleted: candidateCompleted + empCompleted,
      flaggedCount,
      slaBreached,
    };
  }
}
