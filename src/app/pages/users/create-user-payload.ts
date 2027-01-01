// The POST /users body the Add User screen sends (UI finding F-2).
//
// Only fields of the server's CreateUserDto: the AO-1 application validates
// with forbidNonWhitelisted, so any other key is a 400 (the former
// `sendActivationEmail` flag made every Add User fail there). The server —
// both the AO-1 writer and the legacy service — decides from the password
// alone: no password → a PENDING account and an activation e-mail; a
// password → that password and no e-mail. The screen's checkbox therefore
// only chooses whether a password is sent.
//
// Pure (no imports): the AO harness transpiles this file and posts its
// result to the real server.

export interface CreateUserForm {
  firstName: string;
  middleName?: string;
  lastName: string;
  email: string;
  roleId: string;
  agencyId: string;
  jobTitle?: string;
  department?: string;
  startDate?: string;
  status?: string;
  dateOfBirth?: string;
  gender?: string;
  citizenship?: string;
  phone?: string;
  addressLine1?: string;
  addressLine2?: string;
  city?: string;
  country?: string;
  postalCode?: string;
  preferredLanguage?: string;
  timeZone?: string;
  password?: string;
}

export interface CreateUserOptions {
  sendActivationEmail: boolean;
  /** Only a platform SUPER user picks a tenant on the screen. */
  superUser?: boolean;
  /** The tenant picked on the screen. */
  tenantId?: string;
  /** The session's tenant. */
  activeTenantId?: string;
}

const day = (v?: string) => (v ? new Date(`${v}T00:00:00.000Z`).toISOString() : undefined);

export function createUserPayload(form: CreateUserForm, opts: CreateUserOptions): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    firstName: form.firstName,
    middleName: form.middleName || undefined,
    lastName: form.lastName,
    email: form.email,
    roleId: form.roleId,
    agencyId: form.agencyId,
    // A user is created in the session's tenant. A SUPER user who picked
    // another tenant sends it, and the AO-1 server refuses the request
    // instead of creating the account in the session's tenant.
    ...(opts.superUser && opts.tenantId && opts.tenantId !== opts.activeTenantId ? { tenantId: opts.tenantId } : {}),
    jobTitle: form.jobTitle || undefined,
    department: form.department || undefined,
    startDate: day(form.startDate),
    status: form.status,
    dateOfBirth: day(form.dateOfBirth),
    gender: form.gender || undefined,
    citizenship: form.citizenship || undefined,
    phone: form.phone || undefined,
    addressLine1: form.addressLine1 || undefined,
    addressLine2: form.addressLine2 || undefined,
    city: form.city || undefined,
    country: form.country || undefined,
    postalCode: form.postalCode || undefined,
    preferredLanguage: form.preferredLanguage || undefined,
    timeZone: form.timeZone || undefined,
  };
  if (!opts.sendActivationEmail && form.password) payload.password = form.password;
  return payload;
}
