# Staff access and password recovery (handoff 2026-12-30)

Branch `claude/kind-sagan-eq13k0`, based on PR 49 head `a2b4098` (not merged). Synthetic local PostgreSQL only. No production connection, data, grant, membership or account change; no real mail.

## Policy (decided before the change)

**SP-1 Expired password.** A correct password for an account whose `passwordExpiresAt` has passed opens a session limited to `GET /auth/me`, `POST /auth/change-password` and `POST /auth/logout`. Every other route answers 403 `AUTH.PASSWORD_EXPIRED`. The limit is read from the stored expiry on every request (`JwtStrategy`), so it survives refresh and applies after a second factor. A login never moves the expiry; only a password change or reset sets a new one (existing 30-day rule). A wrong password on an expired account counts toward lockout. Account, membership and tenant status checks are unchanged. A platform-level second-factor marker is not issued on such a session (existing rule).

**SP-2 Self-service recovery.** Forgot-password and reset-by-token accept an ACTIVE, non-deleted account with at least one ACTIVE membership in an ACTIVE tenant, home or not (home agency and role must not be deleted, as at login). Recovery changes the password only: it never changes user, membership or tenant status and never activates an account. Each tenant still decides at its own login. Admin-initiated reset and activation keep the home-tenant rule. The recovery record is stamped with the home tenant when that membership is active, else the first active tenant by id.

**SP-3 Delivery.** Request acceptance, token creation, provider acceptance and mailbox delivery are different facts. A `200` answer or `PASSWORD_RESET_REQUESTED` proves only the first two. After commit the provider result is recorded in `ao_events` as `PASSWORD_RESET_EMAIL_ACCEPTED` / `PASSWORD_RESET_EMAIL_NOT_ACCEPTED` (activation: `ACTIVATION_EMAIL_*`) with the account id only. Mailbox delivery is not observable by the application (provider dashboard or webhooks: operator). Admin reset and activation resend answer 503 when the provider does not accept. The public answer stays neutral and does not wait for the provider. Without a provider key, reset and activation links are not sent and not logged.

**SP-4 Logs.** Mail logs carry no recipient, subject, body, provider answer or key prefix.

Unchanged: `+99` addresses are separate accounts (no folding); reCAPTCHA and the PR 49 behaviour; admin permissions, tenant isolation, second factor, last-admin protection.

## Defects reproduced (before the fix, PG 18.3, `backend/test/ao/access-recovery-http.mjs`)

| Id | Defect | Cause | Files |
|---|---|---|---|
| H-1 | Correct password on an expired account → 401 "Invalid credentials"; no forced change; no lockout counting | `loginUnderLocks` excluded expired accounts in SQL and refused a `passwordExpired` result (added in `ae82ba6`) | `backend/src/ao/write-session.ts` |
| H-2 | Member active only in a secondary tenant: neutral 200, no mail; reset token unusable | recovery joined only the home-agency membership | `backend/src/ao/recovery.ts` |
| H-3 | Provider refusal silent; admin reset 200 instead of 503 | send methods resolved `void`, the 503 branch was unreachable | `backend/src/email/email.service.ts`, `backend/src/ao/write-routes.ts` |
| H-4 | Recipient address and provider body in logs; key prefix at start-up; full link in key-less fallback log | log statements | `backend/src/email/email.service.ts` |
| H-5 | Recovery answer waited for the provider (1514 ms with a 1500 ms fake delay, unknown address immediate) | delivery awaited before answering | `backend/src/ao/write-routes.ts` |
| H-6 | Reset mail always in the default language | locale not passed | `backend/src/auth/auth.service.ts` |

Controls that held before and after: suspended membership with expired password refused; no mail without an active membership or for an INACTIVE account; `+99` mail only to that address.

## Tests

Eighteen named cases in `access-recovery-http.mjs`, run inside `additive-compat` after `recovery-http.mjs`: six synthetic accounts in two tenants (HR Manager / Read Only, ar / de / en, active / suspended / secondary-only, expired / valid, ACTIVE / INACTIVE). The provider is a fake at the `https` transport. Unauthorized requests: restricted session on employees, logs, users, tenant switch and second-factor enable (403); admin reset by a reader (403) and by another tenant (404). One browser case (Arabic UI, shipped build): expired sign-in → change page, another page → back to it, change → employee list loads.

## Residual and follow-ups

- The unknown-address branch still skips a token insert: a sub-millisecond-to-millisecond database difference remains, not the provider round trip.
- Reset and activation mails are sent in-process after the answer; a crash between commit and send loses that mail (the user can ask again). An outbox would give retries.
- During a restricted session the dashboard shell may show denied-request messages before the redirect.
- Without a provider key, activation links are no longer visible in development logs.

## Operator verification (not provable here)

- `FRONTEND_URL` value against every host staff and applicants use (App Platform hosts, custom domains, `careers.tempworks.eu`). reCAPTCHA requires `hostname === new URL(FRONTEND_URL).hostname` and a site key valid for that domain; any other host gets 400 on recovery.
- Provider acceptance versus mailbox delivery for reported cases (provider dashboard), sender domain verification.
- Counts of expired accounts per tenant and of members active only in a secondary tenant (aggregate counts only).
