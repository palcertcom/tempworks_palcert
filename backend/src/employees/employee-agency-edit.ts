import { ForbiddenException } from '@nestjs/common';

// Agency edits of employees (decision of 2 January 2027). Agency Manager and
// Agency User may change the personal and contact details of an employee, and
// the photo, only where their own agency holds an employee_agency_access grant
// with canEdit for that employee (the same-agency auto-grant covers viewing
// only). Status, contract dates, job category, internal notes, the agency and
// the tenant stay with HR: a request that carries any of them is refused as a
// whole. Creating, deleting, exporting, status changes and the side resources
// (documents, contracts, notes, ...) stay closed to both roles.
export const AGENCY_EDIT_ROLES = ['Agency Manager', 'Agency User'];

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

export function isAgencyEditor(role?: string | null): boolean {
  return AGENCY_EDIT_ROLES.includes(String(role ?? ''));
}

/** Refuses the whole request when an agency role sends a field it may not change. */
export function assertAgencyEditable(role: string | null | undefined, dto: object | null | undefined): void {
  if (!isAgencyEditor(role)) return;
  const allowed: readonly string[] = AGENCY_EDITABLE_FIELDS;
  for (const [key, value] of Object.entries(dto ?? {}))
    if (value !== undefined && !allowed.includes(key)) throw new ForbiddenException();
}
