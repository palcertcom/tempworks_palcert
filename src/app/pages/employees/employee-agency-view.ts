// UI finding F-6 (decision of 1 January 2027): Agency Manager and Agency User
// read the employees of their own agency (and those shared with it). The
// server gives them the list, its counters, the detail and the photo, and
// nothing else: every write, the exports and the per-employee side views
// (documents, workflow, contracts, compliance, notes, ...) keep their own role
// lists, which do not include the agency roles. Their role catalogue holds
// employees:update, so the screens must not read the permission alone.
export const AGENCY_READ_ROLES = ['Agency Manager', 'Agency User'];

/** The tabs an agency role can open: both read the employee record itself. */
export const AGENCY_PROFILE_TABS = ['overview', 'application'] as const;

export function employeeView(role: string | null | undefined, can: (module: string, action: string) => boolean) {
  const agencyReader = AGENCY_READ_ROLES.includes(String(role ?? ''));
  return {
    agencyReader,
    canEdit: !agencyReader && can('employees', 'update'),
    canDelete: !agencyReader && can('employees', 'delete'),
    canExport: !agencyReader,
  };
}
