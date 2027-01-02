// UI finding F-6 (decision of 1 January 2027): Agency Manager and Agency User
// read the employees of their own agency (and those shared with it). The
// server gives them the list, its counters, the detail and the photo; the
// exports and the per-employee side views (documents, workflow, contracts,
// compliance, notes, ...) keep their own role lists, which do not include the
// agency roles. Their role catalogue holds employees:update, so the screens
// must not read the permission alone.
//
// Decision of 2 January 2027: they also edit the personal and contact details
// and the photo of an employee their agency holds a canEdit grant for. The
// detail response carries that as viewerCanEdit; status, agency, job category
// and notes stay with HR (backend/src/employees/employee-agency-edit.ts).
export const AGENCY_READ_ROLES = ['Agency Manager', 'Agency User'];

/** The tabs an agency role can open: both read the employee record itself. */
export const AGENCY_PROFILE_TABS = ['overview', 'application'] as const;

/** The fields an agency role may change; the server refuses any other. */
export const AGENCY_EDITABLE_FIELDS = [
  'firstName',
  'lastName',
  'email',
  'phone',
  'nationality',
  'dateOfBirth',
  'licenseNumber',
  'licenseCategory',
  'yearsExperience',
  'addressLine1',
  'addressLine2',
  'city',
  'country',
  'postalCode',
  'emergencyContact',
  'emergencyPhone',
] as const;

export function employeeView(
  role: string | null | undefined,
  can: (module: string, action: string) => boolean,
  employee?: { viewerCanEdit?: unknown } | null,
) {
  const agencyReader = AGENCY_READ_ROLES.includes(String(role ?? ''));
  return {
    agencyReader,
    // Side resources (documents, contracts, notes, ...) and list-row actions.
    canEdit: !agencyReader && can('employees', 'update'),
    // The employee record itself (Edit Profile and the edit page).
    canEditProfile: agencyReader ? employee?.viewerCanEdit === true : can('employees', 'update'),
    canDelete: !agencyReader && can('employees', 'delete'),
    canExport: !agencyReader,
  };
}

/** Whether an agency role must see this edit-page field read-only. */
export function agencyLocked(agencyReader: boolean, field: string): boolean {
  return agencyReader && !(AGENCY_EDITABLE_FIELDS as readonly string[]).includes(field);
}

/** The edit payload an agency role sends: the fields it may change, nothing else. */
export function agencyPayload<T extends Record<string, unknown>>(payload: T): Partial<T> {
  const out: Partial<T> = {};
  for (const key of AGENCY_EDITABLE_FIELDS) if (key in payload) (out as any)[key] = payload[key];
  return out;
}
