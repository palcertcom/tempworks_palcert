// UI finding F-4: an agency change goes through the dedicated route
// (PATCH /applicants/:id/agency), which records the agency history. The AO-1
// application refuses an agency change inside the ordinary update ("Use agency
// reassignment").
// The other fields are saved first, without the agency, so a validation error
// there changes nothing; only then is the agency changed.
type Api = {
  reassignAgency: (id: string, data: { agencyId: string }) => Promise<unknown>;
  update: (id: string, data: any) => Promise<unknown>;
};

export async function saveApplicantWithAgency(api: Api, id: string, payload: { agencyId?: string | null }, loadedAgencyId: string | null) {
  const target = payload.agencyId || null;
  if (!target || target === (loadedAgencyId || null)) return api.update(id, payload);
  const { agencyId: _moved, ...fields } = payload;
  const saved = await api.update(id, fields);
  await api.reassignAgency(id, { agencyId: target });
  return saved;
}

// In AO-1 only a platform user may move a record to another agency, and the
// agency can be changed but not removed. Elsewhere the screen is unchanged.
export function agencyFieldRules(ao: boolean, agencyIsSystem: boolean, loadedAgencyId: string) {
  return {
    locked: ao && !agencyIsSystem,
    offerNone: !(ao && !!loadedAgencyId),
  };
}
