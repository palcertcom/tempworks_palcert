/**
 * Phase 2 (BD-26, approved 2026-12-04) — employee statuses offered in
 * employee-list filters, in this order. INACTIVE stays a valid stored status
 * (shown on profiles and reachable through a deep link) but is not offered
 * as a filter option; SUSPENDED is not an employee status in the stored
 * enum and is not offered either. "All" is the empty value.
 */
export const EMPLOYEE_FILTER_STATUSES = ['ACTIVE', 'ON_LEAVE', 'ONBOARDING', 'PENDING', 'TERMINATED'] as const;

/** Every stored employee status (the backend EmployeeStatus enum). */
export const EMPLOYEE_STORED_STATUSES = ['ACTIVE', 'INACTIVE', 'PENDING', 'ONBOARDING', 'TERMINATED', 'ON_LEAVE'] as const;

/** BD-25: the default status of the Employees page. */
export const DEFAULT_EMPLOYEE_STATUS = 'ACTIVE';
