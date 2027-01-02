// The vehicle form's pickers come from the global Vehicle Settings lists,
// which only a platform administrator (OPERATOR) edits. On a system where
// nobody has filled them yet the "Vehicle type" and "Status" pickers are
// empty and the form cannot be saved (type is required). UI report, partial
// item 7: say so next to the pickers instead of leaving them silently empty.
// Nothing is seeded (no automatic settings rows, DB policy).
export type VehicleLookupHint = null | 'manage' | 'askAdmin';

export function missingVehicleLookups(lookups: Record<string, unknown> | null | undefined): string[] {
  if (!lookups) return [];
  return ['vehicleTypes', 'statuses'].filter((k) => !Array.isArray(lookups[k]) || (lookups[k] as unknown[]).length === 0);
}

/** null while loading or when the lists are filled; otherwise which hint to show. */
export function vehicleLookupHint(lookups: Record<string, unknown> | null | undefined, canManage: boolean): VehicleLookupHint {
  if (missingVehicleLookups(lookups).length === 0) return null;
  return canManage ? 'manage' : 'askAdmin';
}
