import { ConflictException } from '@nestjs/common';

/**
 * Doc 100 F-6 — historical workflow records whose candidate or employee no
 * longer exists (the approved NOT VALID foreign-key exceptions on
 * candidate_workflow_assignments.candidateId,
 * employee_workflow_assignments.employeeId and
 * employee_stage_approvals.employeeId).
 *
 * These rows stay unchanged (F-10). The rules:
 *  - only a platform principal sees them, and they are labelled as belonging
 *    to a missing (deleted) person, never with a profile link. The tenant
 *    assignment predicates already exclude them because they require the
 *    person relation; the read paths filter them again for any non-platform
 *    caller.
 *  - every person-dependent operation (approval, advance, completion,
 *    progress update, flag, note, removal) is refused with a business error
 *    (409), never an HTTP 500 and never a write that would create or remove
 *    historical rows.
 *
 * Code that reads `assignment.candidate` or `assignment.employee` must treat
 * the relation as nullable (review rule: scripts/nullable-parent-deref-check.mjs, run as `npm run parent-deref:check`).
 */

export const WORKFLOW_PERSON_MISSING_CODE = 'WORKFLOW.PERSON_MISSING';

export type WorkflowPersonKind = 'CANDIDATE' | 'EMPLOYEE';

export function workflowPersonMissingError(kind: WorkflowPersonKind): ConflictException {
  return new ConflictException({
    code: WORKFLOW_PERSON_MISSING_CODE,
    message: kind === 'CANDIDATE'
      ? 'This workflow record belongs to a candidate that no longer exists; it is kept as a historical record and cannot be changed'
      : 'This workflow record belongs to an employee that no longer exists; it is kept as a historical record and cannot be changed',
    params: { kind },
  });
}

/** The label a platform principal sees instead of the missing person. */
export function missingPersonLabel(kind: WorkflowPersonKind) {
  return {
    personMissing: true as const,
    personLabel: kind === 'CANDIDATE' ? 'DELETED_CANDIDATE' as const : 'DELETED_EMPLOYEE' as const,
    profileLink: null,
  };
}

/** Whether a workflow row with this (possibly missing) person is shown to the caller. */
export function personRowVisible(person: unknown, platformCaller: boolean): boolean {
  return person != null || platformCaller;
}
