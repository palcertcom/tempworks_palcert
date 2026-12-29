# 19 — Authentication Corrections after the Independent Review (Phase 1.1-B, Package A)

| Item | Value |
|---|---|
| Authorization | Independent Review — Phase 1.1-B Authorization (CONDITIONAL GO), Package A |
| Reviewed base | `76cb8e7` (Phase 1.1-A) |
| Scope | REV-020 … REV-025, membership-revocation race, unscoped sessions, rate limiting, incompatible harness scripts, scanner delta |
| Schema / migrations | **None.** No Prisma schema change, no migration |
| Dependencies | **None added** |
| Production | Not accessed. Nothing was executed against production or staging |
| Test data | Synthetic only, on the disposable local fixture (`09`) |

---

## 1. Summary

| Item | Problem found by the review | Correction | Evidence (test IDs) |
|---|---|---|---|
| REV-020 | Without Web Locks, a losing refresh whose 401 arrives **before** the winner's 200 erased the winner's session | Session-operation markers shared by all tabs; a rejected refresh waits (bounded) for the other operations before it decides | `FE-SESSION-NOLOCK-ORDER2-01`, `FE-SESSION-BOUNDED-WAIT-01`, `FE-SESSION-LOGOUT-DURING-REFRESH-01`, `FE-SESSION-LOGIN-DURING-REFRESH-01` |
| REV-021 | `apiFetch` retried a 401 under whatever session was stored after the refresh, including another user or tenant | The request's session context (user, tenant, session id) is captured once and checked before sending, before the retry and on every response | `FE-REQ-RETRY-SAME-CONTEXT-01`, `FE-REQ-NO-REPLAY-SWITCH-01`, `FE-REQ-NO-REPLAY-USER-01`, `FE-REQ-NO-REPLAY-LOGOUT-01`, `FE-REQ-NO-REPLAY-DURING-REFRESH-01`, `FE-REQ-PREEMPTIVE-CONTEXT-01`, `FE-REQ-STALE-RESPONSE-01` |
| REV-022 | A tenant switch kept the session id, so earlier tenant-session tokens and concurrent switches stayed valid | A switch starts a new session id with an atomic conditional replacement; other tabs synchronise | `AUTH-SWITCH-NEWSID-01`, `AUTH-SWITCH-CONCURRENT-01`, `FE-SESSION-TABS-SYNC-01` |
| REV-023 | 2FA challenge read-check-update was not atomic; concurrent requests could consume a challenge several times and check more codes than allowed; resend reset the attempt budget | Atomic attempt reservation and atomic consumption; account and password state re-validated; resend consumes the old challenge, carries attempts over and is limited per account | `AUTH-2FA-CONCURRENT-VERIFY-01`, `AUTH-2FA-ATTEMPTS-CONCURRENT-01`, `AUTH-2FA-RESEND-STALE-01`, `AUTH-2FA-SUPERSEDED-01`, `AUTH-2FA-REVALIDATE-01`, `AUTH-2FA-RESEND-LIMIT-01`, `AUTH-2FA-LOGIN-POSITIVE-01` |
| REV-024 | Logout cleared the credential by user id only, so a delayed logout could end a newer login; similar races in login, password change/reset and activation | Logout conditional on its own session id; every session write goes through one conditional, transactional helper; reset and activation tokens are consumed atomically first | `AUTH-LOGOUT-STALE-01`, `AUTH-LOGOUT-CONCURRENT-LOGIN-01`, `AUTH-PWCHANGE-CONCURRENT-01`, `AUTH-RESET-CONCURRENT-01`, `AUTH-ACTIVATE-CONCURRENT-01`, `AUTH-ACTIVATE-SUSPENDED-01` |
| REV-025 | `18` named an intermediate commit as a safe rollback target | `18` §5 rewritten: only a reviewed release with the complete remediation is a rollback target; none exists yet, so roll-forward or maintenance mode | Document change |
| Membership race | Membership validated, then credential replaced: a revocation in between could still yield new tokens | Scope re-checked inside the write transaction with the membership and tenant rows locked `FOR SHARE`; every request re-validates anyway | `AUTH-MEMBERSHIP-RACE-01` |
| Unscoped sessions | A session without a tenant claim fell back to the home tenant on every request | No fallback: the session tenant is the signed claim only; a session without a tenant is accepted only while the user has no home tenant, and it is audited | `AUTH-UNSCOPED-REJECTED-01`, `AUTH-UNSCOPED-LEGACY-01` |

All 30 new tests pass. They were also run against the code **before** the corrections, to show that they detect the defects (§4).

## 2. Server-side corrections (`backend/src/auth/`)

### 2.1 One conditional, transactional session write (`AuthService.commitSession`)

Every place that stores a session credential now goes through `commitSession`: login, login-v2, 2FA completion, refresh, tenant switch, password change and activation. In **one** database transaction it:

1. re-checks the tenant scope with `checkSessionScope(tx, …, { lock: true })`. The membership row and the tenant row are read `FOR SHARE`, so a concurrent revocation or suspension (an `UPDATE` of those rows) waits for the write, or the write sees the revoked state;
2. writes the credential with `updateMany` conditional on: the user exists, is not deleted, is `ACTIVE`, **and** an operation-specific condition:

| Operation | Extra condition | Effect |
|---|---|---|
| Login, login-v2, 2FA completion | `passwordHash` = the hash that was verified | A password change or reset after the password was checked makes the login fail (401). Deactivation or deletion also makes it fail |
| Refresh | `refreshToken` = the exact credential that was checked | Exactly one concurrent refresh wins (unchanged from 1.1-A); a loser changes nothing |
| Tenant switch | `refreshToken` starts with `rt1$<caller's sid>$` | Only a switch from the current session succeeds; a newer login, logout or another switch wins |
| Password change | `passwordHash` = the hash the current password was checked against | Of concurrent changes exactly one succeeds; the others get 400 `AUTH.PASSWORD_CHANGE_CONFLICT` and change nothing |
| Activation | `passwordHash` = the hash just set by this activation | The session belongs to this activation |

Tokens are returned only after the write succeeded.

### 2.2 REV-022: tenant switch starts a new session

`switchTenant` now issues a **new** session id (`sid`). Effects:

- the previous tenant session's access tokens are rejected by `JwtStrategy` (`AUTH.SESSION_ENDED`, session id no longer current) and its refresh token by the digest check;
- concurrent switches from one session: the first conditional write changes the session id, so all the others match nothing and get 401 `AUTH.SESSION_ENDED`. There is never more than one valid session context;
- the target tenant is authorized server-side (ACTIVE membership, ACTIVE tenant), checked again under row locks;
- an **ordinary refresh keeps the session id** (asserted in `AUTH-SWITCH-NEWSID-01`);
- PlatformAdmin rights and the membership model are unchanged.

### 2.3 REV-023: two-factor challenge

`verifyTwoFactor` runs in this order:

1. The challenge must exist, be open (not consumed or superseded) and not be expired.
2. **One attempt is reserved atomically**: `updateMany … where attempts < 5 → attempts + 1`. Concurrent requests can therefore never check more than five codes per challenge. When the budget is spent, the challenge is closed (`AUTH.TWO_FACTOR_TOO_MANY_ATTEMPTS`).
3. The code is compared.
4. **The challenge is consumed atomically** (`updateMany … where consumedAt is null`). Exactly one request can consume it; the others get 401.
5. The account is re-validated: not deleted, `ACTIVE`, not locked. Then the session is written through `commitSession`, which is conditional on the password hash read **before** consumption and on the membership. A password change or reset after the login therefore defeats the challenge. Reset and change also close every open challenge.

No token is issued before step 4 has succeeded.

**Resend:**

- consumes the presented challenge atomically, so a stale, consumed or superseded challenge can never be revived, and concurrent resends create one new challenge;
- **carries the attempt count over**, so a resend never grants new guesses;
- is refused with 429 `AUTH.TWO_FACTOR_RESEND_LIMIT` once the account has created five challenges in 15 minutes (logins with 2FA plus resends).

**Supersession:** a new challenge closes every older open challenge of the user (older = earlier `createdAt`, ties broken by id). The newest challenge also wins when two are created at the same moment.

**Throttling (precise remaining limitation):** see §5.

### 2.4 REV-024: session-scoped logout and related races

**Logout** clears the credential with `updateMany … where refreshToken starts with rt1$<sid of the caller>$`. A delayed logout from an older session matches nothing and cannot end a newer login. The audit row records `sessionAlreadyEnded` when nothing was cleared. Possible orderings of a logout racing a new login:

| Order | Result |
|---|---|
| The guard runs after the new login | The old token is rejected (401); the new session stays |
| The logout completes before the new login's write | The new session is written afterwards and stays |
| The guard passes, the new login writes, then the logout writes | The conditional write matches nothing (**the case the review found**); the new session stays |

**Other paths:**

| Path | Before | After |
|---|---|---|
| Login finalization | Unconditional write | `commitSession` with the verified password hash and account state |
| Password change | Credential cleared, then a new one written in a second step | One conditional write (password, end of all sessions, this device's new session). Concurrent changes: exactly one wins. Open 2FA challenges are closed |
| Password reset | User updated, then the token marked used | **Token consumed atomically first** (one link changes the password at most once), then the user is updated (not if deleted). All sessions and 2FA challenges end |
| Activation | User updated, then the token marked used; status not checked | **Token consumed atomically first**. A suspended, terminated or deleted account is not activated. Session through `commitSession` |

**Validated request bodies:** `POST /auth/activate` and `POST /auth/reset-password` now use concrete DTO classes (`ActivateAccountDto`, `ResetPasswordDto`; string types and length limits). The password rules stay in the service, so the localized error codes are unchanged.

### 2.5 Membership-revocation race

The review found that the membership was validated and the credential replaced in two separate steps. The validation now happens inside the write transaction, with the membership and tenant rows read `FOR SHARE` (§2.1), so a revocation is serialized with the session write.

What remains, stated precisely:

- **A revocation committed after a session write.** It does not invalidate the tokens that were just issued, but `JwtStrategy` re-validates membership and tenant on **every** request, so the next request with those tokens is rejected (401 `AUTH.TENANT_ACCESS_REVOKED`), as is the next refresh. `AUTH-MEMBERSHIP-RACE-01` runs the race six times and checks that no token, issued before or during the revocation, authorizes a request or a refresh afterwards.
- **A request already past `JwtStrategy`** when the revocation commits finishes under the authorization it had (time-of-check/time-of-use at request granularity). This is inherent to per-request authorization and is not changed here.

### 2.6 Unscoped sessions and tenant fallback

All session issuance paths were reviewed:

| Path | Tenant scope |
|---|---|
| Login | Home tenant |
| Login-v2 | Selected membership |
| 2FA | Bound in the challenge |
| Refresh | Claims |
| Switch | Target membership |
| Password change | Caller's session scope |
| Activation | Home tenant |

Findings and corrections:

- `JwtStrategy` used `payload.tenantId ?? <home tenant>`. A token without a tenant was therefore silently scoped to the home tenant. **Removed:** the session tenant is now the signed claim only.
- `checkSessionScope` accepted any session without a tenant. Now a session without a tenant is accepted **only while the user has no home tenant at all**: a user of a legacy agency that was never assigned to a tenant. Explicitly approved legacy users and platform principals keep working as before:
  - platform administrators have a home tenant, and their cross-tenant authority comes from `PlatformAdmin`, which is unchanged;
  - legacy-agency users get the same unscoped session as before. It is now **audited** (`LOGIN` with `changes.scope = "unscoped-legacy-agency"`) and is **not re-scoped silently**: once the agency is assigned to a tenant, the unscoped session is rejected (`AUTH-UNSCOPED-LEGACY-01`).
- A tenant assignment that is unexpectedly missing (a user with a home tenant presenting a session without one) is rejected with 401 (`AUTH-UNSCOPED-REJECTED-01`).
- Whether legacy unscoped sessions should be refused altogether is **BD-45** (`08`).

## 3. Frontend corrections (`src/app/services/api.ts`)

### 3.1 REV-020: refresh ordering without Web Locks

Every operation that will store a new session registers a marker `auth.sessionOp.<id>` in `localStorage`, shared by all tabs, with an expiry 20 s ahead. The operations are: refresh, login, 2FA verification, activation, tenant switch and password change. When the server rejects a refresh:

1. If the stored token is already gone (intentional logout), the session is not restored.
2. Otherwise the tab **waits for the other live operations**, polling every 50 ms. The wait ends at the latest of the markers' expiries; an expired marker (a crashed tab) is ignored and removed.
3. If the stored token is still the rejected one afterwards, the session has really ended: the tokens are cleared and the tab goes to `/login`. If a newer token was stored meanwhile (the winning refresh, a login, a switch), it is kept.

A refresh request has a 15 s timeout, so its own marker never outlives it. With Web Locks, refreshes are still serialized as in Phase 1.1-A. A network error, a 5xx or a 429 never ends the session.

A refresh response is stored only if the stored token is still the one the refresh used. A response that arrives after a logout or a new login is therefore discarded.

### 3.2 REV-021: request identity and tenant consistency

`apiFetch` captures the request's **session context** once, before any refresh: the user (`sub`), the active tenant (`tenantId`) and the session generation (`sid`), decoded from the stored access token. The server verifies the token; the client only reads it. The context is checked:

| When | Check | If it differs |
|---|---|---|
| After the preemptive refresh, before sending | The stored context equals the captured one | The request is **not sent** |
| When the response arrives | The context is unchanged | The response is **discarded**, so a stale response cannot overwrite newer user or tenant state (for example `/auth/me` of the previous tenant) |
| On 401 | A refresh runs only if the context is known; the request is retried **once**, only if the context after the refresh is the same | The request is **not re-sent** |

In each of those cases the caller receives `{ statusCode: 409, error: 'SessionChanged' }`. Requests are therefore never replayed under another user, tenant or session, including after a tenant switch or logout. This applies to POST, PATCH, PUT and DELETE alike. An ordinary refresh keeps the context (same `sid` and tenant), so normal retries continue to work.

The public authentication endpoints (login, refresh, 2FA, activation, password reset) are not bound to an existing session and are not checked. A request without a known context is never retried.

### 3.3 REV-022: tab synchronization

A module-level `storage` listener reacts to changes of the shared access token in another tab:

| Change in another tab | This tab |
|---|---|
| Ordinary refresh (same user, tenant and session) | Nothing (the existing `Topbar` listener refreshes `/auth/me`) |
| Tenant switch, or sign-in as another user | Reloads, so no page keeps showing or acting on the previous tenant's or user's data |
| Sign-out | Goes to `/login` |

Unsaved input in other tabs can be lost on a tenant switch. This is documented in `18` §2. The switching tab itself is unchanged: it soft-navigates and bumps `TenantSync`. `authTenantApi.switch`, `authApi.changePassword`, `authApi.activateAccount`, `authApi.login` and `authApi.verifyTwoFactor` store their tokens inside a session operation. The existing callers that also store them write the same values.

## 4. Test evidence

New tests:

- `backend/test/security/tests/11-session-races.test.mjs`: 18 HTTP tests against the real server;
- 12 more in `backend/test/security/tests/10-frontend-session.test.mjs`, which loads the real `api.ts` twice as two tabs.

Disposable copies of fixture users are used, so no other test is affected.

**Mutation evidence (do the tests detect the defects?)**

| Run | Code | Result |
|---|---|---|
| Full suite with the **previous** backend (`src/auth/` temporarily restored from `76cb8e7`, rebuilt; restored afterwards) | Before REV-022 … 024 | 14 of the 18 new backend tests **FAIL** (runner exit 1). Among them: 6 of 6 concurrent switches succeeded; 6 new logins ended by a racing logout; 8 of 8 concurrent 2FA verifications succeeded; 12 codes checked for one challenge; 4 of 4 concurrent resets succeeded; a suspended account was re-activated. The 4 tests that pass on the old code are controls: `AUTH-LOGOUT-STALE-01` (the guard already rejects a replaced token), `AUTH-2FA-LOGIN-POSITIVE-01`, `AUTH-2FA-SUPERSEDED-01` (sequential supersession already worked), `AUTH-MEMBERSHIP-RACE-01` (per-request re-validation from 1.1-A) |
| `10-frontend-session.test.mjs` with the **previous** `api.ts` (from `76cb8e7`, restored afterwards) | Before REV-020 … 022 | 9 of the 12 new frontend tests **FAIL**. The 3 that pass are controls of behavior the old code already had: same-context retry, logout during refresh, login during refresh |

Full-suite results are in `21` §1 (Package A gate) and `21` §2 (final).

## 5. Rate limiting (REV-023): implemented controls and precise remaining limitation

**Implemented, per account:**

- login lockout after `MAX_LOGIN_ATTEMPTS` wrong passwords (existing);
- at most five code checks per 2FA login, enforced atomically and not reset by resend;
- at most five 2FA challenges per account in 15 minutes before resend is refused;
- reset and activation links are single-use, also under concurrency.

**Not implemented (remaining limitation):**

- endpoint-specific **per-IP** limits for login, 2FA, password reset and refresh;
- a **distributed** rate limit.

The only per-IP control is the existing global `ThrottlerGuard`: 100 requests/min per route and client address, in-memory, separately on each server instance. Its client address is `req.ip`, and the application does not configure `trust proxy`. Behind the platform's load balancer, all users may therefore share one address. A tight endpoint limit could then lock every user out, which is why none was added. Making per-IP limits safe needs the proxy configuration verified and a shared throttler store. This is recorded as **BD-44** and is a production-deployment item. It is not claimed as solved.

## 6. Read-only checks for a future authorized deployment (not executed)

These read-only counts help decide BD-45. They must be run only by an authorized operator, in a read-only transaction, and only with a separate authorization. They were **not** run against production.

```sql
BEGIN READ ONLY;
-- users who would receive an unscoped (legacy) session
SELECT count(*) FROM users u JOIN agencies a ON a.id = u."agencyId"
 WHERE u."deletedAt" IS NULL AND a."tenantId" IS NULL;
-- agencies without a tenant
SELECT count(*) FROM agencies WHERE "tenantId" IS NULL AND "deletedAt" IS NULL;
ROLLBACK;
```

## 7. Harness scripts and scanner (review §4)

**Phase-3 DB harness scripts.** Five scripts called `JwtStrategy.validate({ sub })` with a bare payload:

- `drop-agency-is-system`;
- `platform-admin-jwt-dual-read`;
- `platform-admin-runtime-retirement`;
- `tenant-aware-login`;
- `platform-admin-jwt-bake-check`.

`multi-tenant-login` called `switchTenant` without a session. These are now incompatible with the Phase 1.1-A controls. They now obtain a valid synthetic session through the supported path:

- `harnessSessionPayload()` (`scripts/saas/phase3/harness-auth-config.ts`) issues a session with `SessionTokensService` (same claims, stored credential and tenant rules as a login) for a harness-created user;
- it returns the verified access payload, which is exactly what passport passes to `validate()`;
- the bake-check opens its sessions before timing, so only `validate()` is measured;
- `multi-tenant-login` signs in through `loginV2` and passes the session id to `switchTenant`, then checks that the switch issued a new session id.

No control is bypassed. These scripts need their own database (`DATABASE_URL`). They are type-checked (`tsc` includes `scripts/**`) but were **not executed** here, as at the baseline (`07` §6). Running them requires a separate database instance; that is noted in `21` §4.

**Scanner (`saas:scan`, report-only).** Findings: 390 at the baseline, 392 after Phase 1.1-A, **389 now** (net −3).

- The decrease is **not** risk reduction. Session writes moved into the `commitSession` transaction (`tx.user.updateMany`), and `session-scope.ts` reads through the client it is given. The scanner's `this.prisma.<model>` pattern does not match either. The two-step helper `openSessionAfterPasswordChange` was removed.
- No `@tenant-reviewed` annotation was added, so no warning was suppressed.

**Why global identity-table access is necessary and safe in `src/auth/`:**

- Authentication runs **before** a tenant context exists, and it is what establishes that context. It must therefore read `users`, `tenants`, `tenant_memberships`, `two_factor_challenges`, `activation_tokens` and `password_reset_tokens` without a tenant filter.
- Every such query is keyed by a server-side identifier: the user id from a verified token, an e-mail with a password check, or a single-use random token or challenge id.
- These queries return identity data needed for the decision, never tenant business data.
- The resulting tenant scope is validated against the database on every request (`JwtStrategy`).

## 8. Classification after Package A (authentication findings)

| Finding | Status | Basis |
|---|---|---|
| SEC-27 (session theft through refresh) | **CLOSED in code** (not deployed) | 1.1-A evidence plus the Package A race corrections; 48 session tests pass; mutation runs show the tests detect the old races |
| SEC-01 (tenant from the client) | **CLOSED in code** | Unchanged from 1.1-A; the residual home-tenant fallback for unscoped tokens was removed (`AUTH-UNSCOPED-REJECTED-01`) |
| SEC-12 (tenant not preserved / revoked) | **CLOSED in code** | 1.1-A evidence plus: new session on switch, cross-tab synchronization and no cross-context replay (frontend tests), and the membership race (`AUTH-MEMBERSHIP-RACE-01`). Cross-tab behavior is tested with the real `api.ts` in Node, not in a real browser |
| SEC-23 (secrets and configuration) | **CLOSED in code; deployment gated by BD-02** | Unchanged from 1.1-A; not claimed resolved in production |

**Remaining, not closed by this package:**

- distributed and per-endpoint rate limiting (BD-44);
- unscoped legacy sessions are still allowed (BD-45);
- the Option A limitations in `18` §8.
