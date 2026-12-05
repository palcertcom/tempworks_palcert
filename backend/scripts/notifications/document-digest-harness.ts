/**
 * DocumentDigestCron unit harness (pure rules, no database).
 *
 * Phase 3 (REV-053): the digest's recipients now come from the tenant
 * notification audience (memberships, tenant roles, effective permissions),
 * which a stubbed Prisma cannot model faithfully. The recipient, tenant
 * isolation, Send Me, preference and deep-link cases of the former stub
 * harness moved to the database-backed security test
 *   backend/test/security/tests/35-phase3-document-digest.test.mjs
 * (real Prisma, real preference resolver, real e-mail template, captured
 * delivery). Mapping of the former cases:
 *   Case 1 Send All          → P3-DIGEST-RECIPIENTS-01, P3-DIGEST-PLATFORM-01
 *   Case 2 tenant isolation  → P3-DIGEST-RECIPIENTS-01, P3-DIGEST-MEMBERSHIP-01
 *   Case 3 reasons / people / links → P3-DIGEST-EXPIRY-01, P3-DIGEST-LINKS-01
 *   Case 4/4b Send Me        → P3-DIGEST-PLATFORM-01
 *   Case 5 nothing to send   → P3-DIGEST-PLATFORM-01 (SEND_ME_REMOVED: no e-mail)
 *   Case 6 opt-out           → P3-DIGEST-PREFS-01
 *
 * This harness keeps the database-free rules: the reason derived from the
 * shared BD-22 expiry rule, and the owner-tenant resolution.
 *
 * Run:
 *   npx ts-node backend/scripts/notifications/document-digest-harness.ts
 *
 * Exits 0 when all cases pass.
 */
/* eslint-disable no-console */
import { DocumentDigestCron } from '../../src/notifications/document-digest.cron';

let pass = 0, fail = 0;
function check(name: string, ok: boolean, extra?: string) {
  if (ok) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${extra ? ` — ${extra}` : ''}`); }
}

function main() {
  console.log('document-digest harness (rules)');
  const reason = (status: string, expiry: string | null, now: string) =>
    DocumentDigestCron.deriveReason({ status, expiryDate: expiry ? new Date(expiry) : null }, new Date(now));

  // ── Reasons (BD-22: valid through the end of the expiry day, Europe/Bratislava) ──
  const beforeMidnight = '2026-03-28T22:30:00Z'; // 23:30 CET, 28 Mar
  const atMidnight = '2026-03-28T23:00:00Z';     // 00:00 CET, 29 Mar (DST starts 02:00)
  check('reason: rejected wins', reason('REJECTED', '2020-01-01T00:00:00Z', beforeMidnight) === 'Rejected');
  check('reason: stored EXPIRED', reason('EXPIRED', null, beforeMidnight) === 'Expired');
  check('reason: today (UTC-midnight storage) not expired before local midnight',
    reason('VERIFIED', '2026-03-28T00:00:00Z', beforeMidnight) === 'Expiring soon');
  check('reason: today (local-midnight storage) not expired before local midnight',
    reason('VERIFIED', '2026-03-27T23:00:00Z', beforeMidnight) === 'Expiring soon');
  check('reason: expired at local midnight', reason('VERIFIED', '2026-03-28T00:00:00Z', atMidnight) === 'Expired');
  check('reason: yesterday expired', reason('VERIFIED', '2026-03-27T00:00:00Z', beforeMidnight) === 'Expired');
  check('reason: today + 60 expiring soon', reason('VERIFIED', '2026-05-27T00:00:00Z', beforeMidnight) === 'Expiring soon');
  check('reason: today + 61 outside the window', reason('VERIFIED', '2026-05-28T00:00:00Z', beforeMidnight) === 'Document notification');
  // Autumn DST change (25 Oct 2026, 03:00 CEST → 02:00 CET).
  check('reason: autumn DST — 23:59 CET same day not expired',
    reason('VERIFIED', '2026-10-25T00:00:00Z', '2026-10-25T22:59:00Z') === 'Expiring soon');
  check('reason: autumn DST — 00:00 CET next day expired',
    reason('VERIFIED', '2026-10-25T00:00:00Z', '2026-10-25T23:00:00Z') === 'Expired');

  // ── Owner tenant (resolveSubject rule; null = fail closed) ──
  const ot = DocumentDigestCron.ownerTenant;
  check('tenant: person stamp', ot(null, { tenantId: 't1', agency: { tenantId: null } }) === 't1');
  check('tenant: agency tenant when unstamped', ot(null, { tenantId: null, agency: { tenantId: 't1' } }) === 't1');
  check('tenant: person stamp and agency agree', ot('t1', { tenantId: 't1', agency: { tenantId: 't1' } }) === 't1');
  check('tenant: person stamp vs agency conflict → excluded', ot(null, { tenantId: 't1', agency: { tenantId: 't2' } }) === null);
  check('tenant: document stamp vs owner conflict → excluded', ot('t2', { tenantId: 't1', agency: { tenantId: 't1' } }) === null);
  check('tenant: no tenant anywhere → excluded', ot(null, { tenantId: null, agency: null }) === null);
  check('tenant: document stamp alone does not decide', ot('t1', { tenantId: null, agency: { tenantId: null } }) === null);

  console.log(`\n${pass} passed · ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
