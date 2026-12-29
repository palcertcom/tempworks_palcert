/**
 * Phase 6 (REV-070) — ONE definition of "this document is a legitimate
 * subject of an expiry / compliance reminder", shared by every path that
 * creates or delivers one:
 *
 *   expiry scanner (in-app)      NotificationsService.checkDocumentExpiry
 *   scheduled digest (e-mail)    DocumentDigestCron (scan + delivery)
 *   manual digest (Send Me/All)  DocumentDigestCron.runOnce
 *   outbox delivery / retry      NotificationEmailWorker → revalidation
 *
 * Ownership    the owning person (employee / applicant) must exist and not
 *              be deleted; its own tenant stamp and its agency's tenant
 *              must agree; the document's tenant stamp (when set) must
 *              agree with the owner's tenant. Anything else — a foreign
 *              stamp, a conflict, no tenant at all — is NOT a reminder
 *              subject (fail closed). A platform event is never inferred
 *              from an unresolved tenant (BD-08 stays pending).
 * Lifecycle    not deleted, not archived (a renewal archives the original),
 *              not muted (TW-023 / BD-38).
 * Event        REJECTED → DOCUMENT_REJECTED (interval 0); expired by the
 *              BD-22 rule (valid through its expiry day in Europe/
 *              Bratislava) or stored EXPIRED → DOCUMENT_EXPIRED (interval 0);
 *              otherwise DOCUMENT_EXPIRING_SOON at the CLOSEST reached
 *              configured interval (BD-37: type override > global default
 *              > built-in), or nothing.
 * Lifecycle key  the expiry date (YYYY-MM-DD, Bratislava); a corrected
 *              expiry date is a new lifecycle. 'NO_EXPIRY' when absent.
 *
 * Pure functions here; the callers do the I/O.
 */
import { bratislavaDate, calendarDaysUntil, dueInterval, effectiveReminderDays } from './delivery-policy';
import { NOTIF_EVENTS } from './notification-events';

export type DocumentReminderEvent = 'DOCUMENT_EXPIRING_SOON' | 'DOCUMENT_EXPIRED' | 'DOCUMENT_REJECTED';
export const DOCUMENT_REMINDER_EVENTS: readonly DocumentReminderEvent[] = [
  NOTIF_EVENTS.DOCUMENT_EXPIRING_SOON, NOTIF_EVENTS.DOCUMENT_EXPIRED, NOTIF_EVENTS.DOCUMENT_REJECTED,
] as DocumentReminderEvent[];

export interface ReminderDocument {
  id: string;
  status?: string | null;
  expiryDate?: Date | string | null;
  tenantId?: string | null;
  entityType?: string | null;
  entityId?: string | null;
  deletedAt?: Date | string | null;
  archivedAt?: Date | string | null;
  notificationsMutedAt?: Date | string | null;
  documentType?: { expiryReminderDays?: number[] | null } | null;
}
export interface ReminderOwner {
  tenantId?: string | null;
  deletedAt?: Date | string | null;
  agency?: { tenantId?: string | null } | null;
}

export type Ineligible =
  | 'DOCUMENT_DELETED' | 'DOCUMENT_ARCHIVED' | 'DOCUMENT_MUTED' | 'OWNER_UNSUPPORTED'
  | 'OWNER_MISSING' | 'OWNER_DELETED' | 'TENANT_CONFLICT' | 'TENANT_MISSING';

/**
 * The owning tenant of a document (resolveSubject() rule): the person's
 * own tenant and its agency's tenant must agree, and the document's stamp
 * (when set) must agree with the owner's. null = conflicting or absent.
 */
export function documentOwnerTenant(docTenant: string | null | undefined, owner: ReminderOwner | null | undefined): string | null {
  if (!owner) return null;
  const stamped = owner.tenantId ?? null;
  const viaAgency = owner.agency?.tenantId ?? null;
  if (stamped && viaAgency && stamped !== viaAgency) return null;
  const ownerTenant = stamped ?? viaAgency;
  if (!ownerTenant) return null;
  if (docTenant && docTenant !== ownerTenant) return null;
  return ownerTenant;
}

/** Lifecycle + ownership. ok → the authoritative tenant. */
export function documentReminderSubject(
  doc: ReminderDocument | null | undefined,
  owner: ReminderOwner | null | undefined,
): { ok: true; tenantId: string } | { ok: false; reason: Ineligible } {
  if (!doc || doc.deletedAt) return { ok: false, reason: 'DOCUMENT_DELETED' };
  if (doc.archivedAt) return { ok: false, reason: 'DOCUMENT_ARCHIVED' };
  if (doc.notificationsMutedAt) return { ok: false, reason: 'DOCUMENT_MUTED' };
  if (doc.entityType !== 'EMPLOYEE' && doc.entityType !== 'APPLICANT') return { ok: false, reason: 'OWNER_UNSUPPORTED' };
  if (!owner) return { ok: false, reason: 'OWNER_MISSING' };
  if (owner.deletedAt) return { ok: false, reason: 'OWNER_DELETED' };
  const stamped = owner.tenantId ?? null;
  const viaAgency = owner.agency?.tenantId ?? null;
  if (!stamped && !viaAgency) return { ok: false, reason: 'TENANT_MISSING' };
  const tenantId = documentOwnerTenant(doc.tenantId ?? null, owner);
  if (!tenantId) return { ok: false, reason: 'TENANT_CONFLICT' };
  return { ok: true, tenantId };
}

export const lifecycleOf = (expiry: Date | string | null | undefined): string =>
  expiry ? bratislavaDate(new Date(expiry)) : 'NO_EXPIRY';

/**
 * The reminder due for `doc` at `at` (the evaluation instant), or null.
 * `includeRejected` — the digest also reports rejected documents (the
 * in-app scanner does not: rejection has its own immediate notification).
 */
export function dueDocumentReminder(
  doc: ReminderDocument,
  at: Date,
  globalDays: number[] | null,
  opts: { includeRejected: boolean },
): { event: DocumentReminderEvent; interval: number; lifecycle: string; daysLeft: number | null } | null {
  const lifecycle = lifecycleOf(doc.expiryDate);
  if (doc.status === 'REJECTED') {
    return opts.includeRejected ? { event: 'DOCUMENT_REJECTED', interval: 0, lifecycle, daysLeft: null } : null;
  }
  const expiry = doc.expiryDate ? new Date(doc.expiryDate) : null;
  const daysLeft = expiry ? calendarDaysUntil(expiry, at) : null;
  if (doc.status === 'EXPIRED' || (daysLeft !== null && daysLeft < 0)) {
    return { event: 'DOCUMENT_EXPIRED', interval: 0, lifecycle, daysLeft };
  }
  if (daysLeft === null) return null;
  const due = dueInterval(daysLeft, effectiveReminderDays(doc.documentType?.expiryReminderDays ?? null, globalDays));
  return due == null ? null : { event: 'DOCUMENT_EXPIRING_SOON', interval: due, lifecycle, daysLeft };
}

/**
 * Delivery-time check of one logical reminder (event / interval / lifecycle
 * chosen earlier) against the CURRENT document: still the same lifecycle,
 * still in the state the reminder announces. An EXPIRING_SOON reminder
 * whose document has meanwhile expired is obsolete (the EXPIRED reminder
 * follows); a reminder of a document whose expiry date was corrected is
 * obsolete (a new lifecycle starts); a REJECTED reminder of a document that
 * is no longer rejected is obsolete.
 */
export function reminderStillCurrent(
  doc: ReminderDocument,
  item: { eventType: string; expiryLifecycle: string; intervalDays?: number | null },
  now: Date,
  /**
   * Phase 7A (REV-076): the CURRENT reminder configuration (the global
   * default intervals). When given, an EXPIRING_SOON reminder is delivered
   * only if its interval is still one of the effective intervals of the
   * document's CURRENT type (its override, else the global default) — an
   * interval removed, or a document re-typed to a type without it, between
   * the scan and the delivery cancels it (CONFIG_CHANGED).
   */
  config?: { globalDays: number[] | null },
): { ok: true } | { ok: false; reason: 'LIFECYCLE_CHANGED' | 'STATE_CHANGED' | 'CONFIG_CHANGED' } {
  if (lifecycleOf(doc.expiryDate) !== item.expiryLifecycle) return { ok: false, reason: 'LIFECYCLE_CHANGED' };
  if (config && item.eventType === 'DOCUMENT_EXPIRING_SOON' && item.intervalDays != null) {
    const days = effectiveReminderDays(doc.documentType?.expiryReminderDays ?? null, config.globalDays);
    if (!days.includes(Number(item.intervalDays))) return { ok: false, reason: 'CONFIG_CHANGED' };
  }
  const expiry = doc.expiryDate ? new Date(doc.expiryDate) : null;
  const expired = doc.status === 'EXPIRED' || (!!expiry && calendarDaysUntil(expiry, now) < 0);
  switch (item.eventType) {
    case 'DOCUMENT_REJECTED': return doc.status === 'REJECTED' ? { ok: true } : { ok: false, reason: 'STATE_CHANGED' };
    case 'DOCUMENT_EXPIRED': return doc.status !== 'REJECTED' && expired ? { ok: true } : { ok: false, reason: 'STATE_CHANGED' };
    case 'DOCUMENT_EXPIRING_SOON': return doc.status !== 'REJECTED' && !expired ? { ok: true } : { ok: false, reason: 'STATE_CHANGED' };
    default: return { ok: false, reason: 'STATE_CHANGED' };
  }
}

/** Digest row label of an event (the e-mail template's "reason" column). */
export function reasonLabel(event: string): string {
  if (event === 'DOCUMENT_REJECTED') return 'Rejected';
  if (event === 'DOCUMENT_EXPIRED') return 'Expired';
  if (event === 'DOCUMENT_EXPIRING_SOON') return 'Expiring soon';
  return 'Document notification';
}
