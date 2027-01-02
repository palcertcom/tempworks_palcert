// Where the Add Agency page goes after a successful create (UI report,
// partial item 1). The agency page is readable only by a caller the server's
// agency rule lets through (agencies.service assertAgencyAccess): no agency
// of their own, the root (system) agency, or the agency itself. Anyone else
// who may create an agency (a tenant System Admin of an ordinary agency)
// lands on the list, where the new agency appears, instead of a page that
// answers 403 and shows "Agency not found".
export interface AgencyViewer {
  agencyId?: string | null;
  agencyIsSystem?: boolean;
}

export function canOpenAgency(user: AgencyViewer | null | undefined, agencyId: string): boolean {
  if (!user?.agencyId) return true;
  return user.agencyIsSystem === true || user.agencyId === agencyId;
}

export function pathAfterAgencyCreate(createdId: string | null | undefined, user: AgencyViewer | null | undefined): string {
  if (createdId && canOpenAgency(user, createdId)) return `/dashboard/agencies/${createdId}`;
  return '/dashboard/agencies';
}
