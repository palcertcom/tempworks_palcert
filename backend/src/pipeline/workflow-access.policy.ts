import { AsyncLocalStorage } from 'node:async_hooks';
import { BadRequestException, CallHandler, ExecutionContext, ForbiddenException, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable } from 'rxjs';
import { hasPlatformAuthority } from '../auth/tenant-authority';
import type { PilotScope } from '../saas/prisma/tenant-pilot-scope';

/**
 * Phase 1.2 (B1, SEC-09 / SEC-28) — WorkflowAccessPolicy.
 *
 * Tenant isolation of the workflow area (Workflows, stages, candidate and
 * employee assignments, stage progress, approvals, notes, the legacy
 * EmployeeStage views) used to rely on the tenant Prisma PILOT: every
 * predicate came from `getPilotScope()`, which is INACTIVE in production
 * (flag off) — so nothing was filtered. This policy makes the decision
 * independent of the pilot:
 *
 *   * The principal is the authenticated request user, captured per request
 *     by `WorkflowPrincipalInterceptor` (AsyncLocalStorage). Service code
 *     never trusts a role NAME: platform authority is the PlatformAdmin
 *     level resolved server-side (`agencyIsSystem`, BD-01); every other
 *     principal is confined to the tenant it works in (its session tenant,
 *     BD-05).
 *   * No principal (a code path outside an authenticated workflow request)
 *     and a non-platform principal without a selected tenant FAIL CLOSED:
 *     they match no tenant-owned row.
 *   * Internal (non-HTTP) work must run under a REGISTERED purpose with an
 *     explicit tenant (`runAsInternalWorkflowPrincipal`); an unknown purpose
 *     cannot be constructed. None is registered today: no scheduler or other
 *     module calls the workflow services.
 *   * When the pilot IS active its scope is used unchanged (it is stricter:
 *     ALS tenant from the middleware).
 *
 * Records written without a tenant before this phase (legacy NULL stamps)
 * belong to their parent's tenant: an assignment to its candidate's (or
 * employee's, else its workflow's) tenant, a candidate / employee to its
 * agency's tenant — provided nothing on the row names ANOTHER tenant
 * (conflicting metadata fails closed for every tenant, BD-09 pending). A
 * NULL-tenant Workflow is a GLOBAL template (BD-06 pending): readable by
 * every tenant, mutable only by platform authority (B3).
 */

export interface WorkflowPrincipal {
  readonly kind: 'user' | 'internal';
  readonly userId?: string;
  readonly purpose?: string;
  /** Session tenant (BD-05); null when none is selected. */
  readonly tenantId: string | null;
  /** PlatformAdmin authority covering this request (BD-01). */
  readonly platform: boolean;
}

const store = new AsyncLocalStorage<WorkflowPrincipal>();

/** Registered internal purposes (B1). Empty: nothing runs workflow code outside a request. */
export const INTERNAL_WORKFLOW_PURPOSES: ReadonlySet<string> = new Set<string>([]);

export function runAsInternalWorkflowPrincipal<T>(purpose: string, tenantId: string, fn: () => T): T {
  if (!INTERNAL_WORKFLOW_PURPOSES.has(purpose)) throw new Error(`unregistered internal workflow purpose "${purpose}"`);
  if (!tenantId) throw new Error('an internal workflow principal needs an explicit tenant');
  return store.run({ kind: 'internal', purpose, tenantId, platform: false }, fn);
}

export function principalFromUser(user: any): WorkflowPrincipal {
  const tenantId = (user?.tenantId ?? '').toString().trim() || null;
  return { kind: 'user', userId: user?.id ?? user?.userId, tenantId, platform: hasPlatformAuthority(user) };
}

export function currentWorkflowPrincipal(): WorkflowPrincipal | null {
  return store.getStore() ?? null;
}

/** Runs the handler of every workflow route inside the request principal. */
@Injectable()
export class WorkflowPrincipalInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest();
    const principal = principalFromUser(req?.user);
    return new Observable((subscriber) => {
      const sub = store.run(principal, () => next.handle().subscribe(subscriber));
      return () => sub.unsubscribe();
    });
  }
}

/** A tenant id that matches no row: the fail-closed scope. */
const NO_TENANT = '00000000-0000-0000-0000-000000000000';

export type ScopeKind = 'pilot' | 'platform' | 'tenant' | 'none';

export interface WorkflowScope {
  readonly kind: ScopeKind;
  /** The tenant every tenant-owned row must belong to (null: platform, all tenants). */
  readonly tenantId: string | null;
  readonly principal: WorkflowPrincipal | null;
}

/**
 * The effective scope: the active pilot scope, else the request principal.
 * Platform authority keeps the all-tenants view (BD-05: "All Tenants" for a
 * platform principal; a selection narrows it at the list endpoints).
 */
export function resolveWorkflowScope(pilot: PilotScope): WorkflowScope {
  const principal = currentWorkflowPrincipal();
  if (pilot.active && pilot.tenantId) return { kind: 'pilot', tenantId: pilot.tenantId, principal };
  if (!principal) return { kind: 'none', tenantId: NO_TENANT, principal: null };
  if (principal.platform) return { kind: 'platform', tenantId: null, principal };
  if (!principal.tenantId) return { kind: 'none', tenantId: NO_TENANT, principal };
  return { kind: 'tenant', tenantId: principal.tenantId, principal };
}

/** Adapts a WorkflowScope to the PilotScope shape the services already use. */
export function asPilotScope(s: WorkflowScope): PilotScope {
  const tenantId = s.tenantId;
  if (!tenantId) {
    return { active: false, tenantId: null, reason: `workflow policy: ${s.kind}`, tenantWhere: () => ({}), tenantData: () => ({}) };
  }
  return { active: true, tenantId, reason: `workflow policy: ${s.kind}`, tenantWhere: () => ({ tenantId }), tenantData: () => ({ tenantId }) };
}

// ── Predicates (Prisma where fragments) ────────────────────────────────────

/** Applicant / Employee owned by the tenant (own stamp, else the agency's tenant). */
export function personWhere(tenantId: string | null): Record<string, unknown> {
  if (!tenantId) return {};
  return { OR: [{ tenantId }, { tenantId: null, agency: { tenantId } }] };
}

/** Workflows readable: own tenant + NULL-tenant global templates. */
export function workflowReadWhere(tenantId: string | null): Record<string, unknown> {
  if (!tenantId) return {};
  return { OR: [{ tenantId }, { tenantId: null }] };
}

/**
 * Workflows mutable: own tenant only. A global template (NULL tenant) is
 * platform configuration (B3, BD-06 pending): no tenant may change it.
 */
export function workflowMutateWhere(tenantId: string | null): Record<string, unknown> {
  if (!tenantId) return {};
  return { tenantId };
}

/**
 * A person (applicant / employee) whose effective tenant is `tenantId` OR
 * unknown (no stamp and no agency tenant). Used only inside the assignment
 * predicates below, which additionally require SOME link to the tenant.
 */
function personTenantOrUnknown(tenantId: string): Record<string, unknown> {
  return { OR: [
    { tenantId },
    { tenantId: null, agency: { tenantId } },
    { tenantId: null, agencyId: null },
    { tenantId: null, agency: { tenantId: null } },
  ] };
}

/**
 * An assignment of the tenant. Its effective tenant is its own stamp, else
 * its person's, else its workflow's — and NONE of the three may name another
 * tenant. A row whose metadata disagrees (stamp A on a tenant-B workflow, a
 * stamp that contradicts the person's tenant) therefore matches NO tenant:
 * it fails closed and is left to platform authority and the read-only
 * inconsistency report (BD-09 pending — no alternative is chosen here). A row
 * with no tenant anywhere matches no tenant either.
 */
function assignmentWhere(rel: 'candidate' | 'employee', tenantId: string | null): Record<string, unknown> {
  if (!tenantId) return {};
  return { AND: [
    { OR: [{ tenantId }, { tenantId: null }] },
    { [rel]: personTenantOrUnknown(tenantId) },
    { workflow: { OR: [{ tenantId }, { tenantId: null }] } },
    { OR: [{ tenantId }, { [rel]: personWhere(tenantId) }, { workflow: { tenantId } }] },
  ] };
}

/** Candidate assignments of the tenant (see assignmentWhere). */
export function candidateAssignmentWhere(tenantId: string | null): Record<string, unknown> {
  return assignmentWhere('candidate', tenantId);
}

/** Legacy employee workflow assignments of the tenant (see assignmentWhere). */
export function employeeAssignmentWhere(tenantId: string | null): Record<string, unknown> {
  return assignmentWhere('employee', tenantId);
}

/** The effective tenant of a person row (own stamp, else its agency's). */
export function personTenantOf(p: { tenantId?: string | null; agency?: { tenantId?: string | null } | null } | null | undefined): string | null {
  return p?.tenantId ?? p?.agency?.tenantId ?? null;
}

/** 403 for a platform-configuration change attempted by a tenant (B3). */
export function globalTemplateReadOnly(): ForbiddenException {
  return new ForbiddenException({
    code: 'WORKFLOW.GLOBAL_TEMPLATE_READ_ONLY',
    message: 'Global workflow templates can only be changed by a platform administrator',
  });
}

/**
 * B6 / SEC-34 — the users among `userIds` who are members of `tenantId`:
 * not deleted, ACTIVE, and either an ACTIVE membership in the tenant or —
 * with no membership row for it — a home agency in that tenant. A SUSPENDED
 * or REMOVED membership always excludes (BD-05: a role in one tenant grants
 * nothing in another).
 */
export async function tenantMemberIds(db: any, tenantId: string, userIds: readonly string[]): Promise<Set<string>> {
  const ids = [...new Set(userIds.filter((u) => typeof u === 'string' && u))];
  if (!ids.length || !tenantId) return new Set();
  const [users, memberships] = await Promise.all([
    db.user.findMany({
      where: { id: { in: ids }, deletedAt: null, status: 'ACTIVE' },
      select: { id: true, agency: { select: { tenantId: true } } },
    }),
    db.tenantMembership.findMany({
      where: { userId: { in: ids }, tenantId },
      select: { userId: true, status: true },
    }),
  ]);
  const membership = new Map<string, string>(memberships.map((m: any) => [m.userId, String(m.status)]));
  const out = new Set<string>();
  for (const u of users as any[]) {
    const m = membership.get(u.id);
    if (m !== undefined ? m === 'ACTIVE' : u.agency?.tenantId === tenantId) out.add(u.id);
  }
  return out;
}

/** 400 when a configured approver / responsible user / access user is not a member of the tenant. */
export function userNotTenantMember(userIds: string[]): never {
  throw new BadRequestException({
    code: 'WORKFLOW.USER_NOT_TENANT_MEMBER',
    message: 'Every assigned user must be an active member of the workflow\'s tenant',
    params: { count: userIds.length },
  });
}

/** Stage fields a client may set (B2: no mass assignment of workflowId / ids). */
export const STAGE_WRITABLE_FIELDS = ['name', 'description', 'order', 'color', 'slaHours', 'requiresApproval', 'responsibleAny', 'isFinal', 'isActive'] as const;

export function pickStageFields(src: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of STAGE_WRITABLE_FIELDS) if (src[k] !== undefined) out[k] = src[k];
  return out;
}
