# 14 — Phase 1.1-A: Authentication and Session Security Implementation Plan (proposal)

| Item | Value |
|---|---|
| Status | **Implemented in Phase 1.1-A with the reviewer's mandatory modifications** (see `16`; test results `17`; deployment and rollback `18`). This document is kept as the original proposal. Where it differs from the implementation, `16` §8 governs. In particular, the `AUTH_REFRESH_V2` and `AUTH_ALLOW_INSECURE_DEFAULTS` switches in §5 were **rejected (REV-016) and do not exist**, and "revoke on reuse" was replaced by audit-only (REV-018). |
| Original status | Proposal only (Phase 1.0-R); implementation required independent review and product-owner authorization, both given for Phase 1.1-A (BD-11 and BD-43 approved; BD-02 open). |
| Findings addressed | **SEC-27** (Critical: refresh token not cryptographically verified), **SEC-23** (JWT secrets fall back to public defaults), **SEC-12** (session tenant drift on refresh), **SEC-01** (client-supplied tenant at legacy login; partly, see §3.6) |
| Decisions needed | **BD-11** (one-time forced re-login), **BD-02** (production configuration values), new **BD-43** (session model, §6) |
| Regression tests | `backend/test/security/tests/01-auth.test.mjs`, `90-jwt-secrets.test.mjs` (currently XFAIL: they must turn PASS, and the matching expectation entries are then removed) |
| Disclosure rule | This document describes the defect classes and the remediation design. It intentionally contains **no** reproduction recipe or token-construction details. Reproduction details stay in the git-ignored local evidence of the suite. |

---

## 1. Current state (defect classes, no reproduction detail)

| # | Defect class | Code location | Finding |
|---|---|---|---|
| D1 | The refresh endpoint **decodes** the presented token without verifying signature, expiry, algorithm, issuer, audience or purpose, and takes the user id from the unverified payload | `auth.controller.ts:111-117` (`jwtService.decode`) | SEC-27 |
| D2 | The stored refresh credential is a **bcrypt hash of the whole token**. bcrypt only processes a fixed-length prefix of its input, and the prefix of these tokens is predictable, so the comparison does not bind the full token | `auth.service.ts:481, 564, 570, 800, 1118` | SEC-27 |
| D3 | Access and refresh tokens carry the **same claims** and are distinguished only by the signing secret. No `typ`/purpose, `iss`, `aud` or `jti`. | `auth.service.ts:1146-1168` (`generateTokens`) | SEC-27, SEC-23 |
| D4 | Both secrets fall back to **hard-coded public defaults** when unset, in every environment including production | `auth.service.ts:1159, 1163`; `strategies/jwt.strategy.ts:40`; `strategies/jwt-refresh.strategy.ts:13` | SEC-23 |
| D5 | Refresh does not check user **status** (only `deletedAt`), and does not re-validate **tenant membership** | `auth.service.ts:554-578` | SEC-27, SEC-12 |
| D6 | Refresh re-issues tokens **without** `tenantId` / `membershipId`; the session silently falls back to the home-agency tenant | `auth.service.ts:569` | SEC-12 |
| D7 | The access-token strategy trusts `tenantId` / `membershipId` from the payload and does not re-validate membership per request | `strategies/jwt.strategy.ts:123-128` | SEC-12, SEC-01 |
| D8 | One `users.refreshToken` column per user. Rotation is a read-then-write (not atomic); there is no replay detection and no per-session revocation | `schema.prisma` `User.refreshToken`; `auth.service.ts:554-578` | SEC-27 |

An unused `JwtRefreshStrategy` (`strategies/jwt-refresh.strategy.ts`) already verifies the signature and expiry and checks status. It is registered in `auth.module.ts` but not applied to `POST /auth/refresh`.

## 2. Target properties (acceptance criteria)

| ID | Property | Verified by |
|---|---|---|
| P1 | **No claim is trusted before cryptographic verification.** Signature (refresh secret), `exp`, `nbf` (if present), algorithm allow-list (`HS256` only, `none` rejected), `iss`, `aud`, and purpose `typ = "refresh"` are verified before the database is read. | `AUTH-REFRESH-FORGED-01`, `AUTH-REFRESH-PREFIX-01` (PASS), plus new tests: wrong `typ`, wrong `aud`, wrong `iss`, expired, `alg` mismatch |
| P2 | **Access and refresh tokens are not interchangeable.** Different secrets, different `typ`, different `aud`. An access token presented to `/auth/refresh` and a refresh token presented as a bearer token are both rejected. | new `AUTH-TOKEN-PURPOSE-01/02` |
| P3 | **Full-token binding.** The server stores `HMAC-SHA-256(server pepper, full token)` (or `SHA-256` of a high-entropy opaque token), compared in constant time. No truncating hash is used. | unit test on the digest helper; `AUTH-REFRESH-PREFIX-01` |
| P4 | **Rotation with atomic replacement.** Each refresh consumes the presented token and issues a new pair. The swap is a conditional update (`UPDATE … WHERE id = $1 AND refresh_digest = $old`; success only if exactly one row changed). | new `AUTH-REFRESH-ROTATE-01` |
| P5 | **Concurrent refresh handling.** Of two simultaneous refreshes with the same token, exactly one succeeds; the other gets `401 AUTH.REFRESH_CONFLICT`. The frontend already serialises refreshes within one tab (`refreshPromise`). Cross-tab races are handled by the client re-reading storage and retrying once (frontend change, §3.7). | new `AUTH-REFRESH-RACE-01` (parallel requests) |
| P6 | **Replay protection.** Presenting a token that was already rotated away is treated as **reuse**: the session family is revoked and the event is audited. | new `AUTH-REFRESH-REPLAY-01` |
| P7 | **Revocation.** Logout, password change/reset, admin deactivation, role change and membership removal invalidate refresh tokens. | `AUTH-REFRESH-REVOKED-01` (exists), new `AUTH-REFRESH-PWCHANGE-01` |
| P8 | **Disabled / deleted users** cannot refresh (status ≠ `ACTIVE` or `deletedAt` set). | new `AUTH-REFRESH-DISABLED-01`, `AUTH-REFRESH-DELETED-01` |
| P9 | **Tenant and membership re-validation** on every refresh: the `tenantId` / `membershipId` carried by the session must still correspond to an `ACTIVE` membership of that user. Revoked or removed memberships end the tenant session. Refresh preserves the active tenant (fixes SEC-12). | `AUTH-SESSION-TENANT-*` (exist; XFAIL → PASS), new `AUTH-REFRESH-MEMBERSHIP-REVOKED-01` |
| P10 | **Access-token membership re-validation** per request (cached for at most the access-token lifetime, which is already 15 minutes) | `MEMBERSHIP_REVALIDATED_PER_REQUEST` tests (exist) |
| P11 | **No insecure defaults in production.** The server refuses to start when `NODE_ENV=production` and either JWT secret is unset, shorter than 32 bytes, equal to a known default, or equal to the other secret. Development keeps working with an explicit, logged development-only default. | `AUTH-JWT-BOOT-01`, `AUTH-JWT-DEFAULT-01` (exist; XFAIL → PASS) |
| P12 | **Existing stored tokens are handled safely** (§4) | migration dry-run + `AUTH-REFRESH-LEGACY-01` |

## 3. Design

### 3.1 Token format
- Claims: `sub`, `typ` (`access` / `refresh`), `iss` (`tempworks-api`), `aud` (`tempworks-web` for access, `tempworks-refresh` for refresh), `iat`, `exp`, `jti` (random 128-bit), `sid` (session id), plus `tenantId` / `membershipId` when a tenant session is active.
- Algorithm pinned to `HS256` on both `sign` and `verify` (`algorithms: ['HS256']`).
- Lifetimes unchanged (access 15 minutes, refresh 7 days) unless BD-02 says otherwise.

### 3.2 Verification order on `POST /auth/refresh`
1. `jwtService.verify(token, { secret: REFRESH_SECRET, algorithms: ['HS256'], issuer, audience })` → reject on any error, with the **same** generic `401 AUTH.INVALID_REFRESH_TOKEN` for every failure (no oracle).
2. Require `typ === 'refresh'`, `sub`, `sid`, `jti`.
3. Load the user (`deletedAt IS NULL`); require `status = 'ACTIVE'`.
4. Compute the digest of the presented token and atomically swap it for the digest of the new token (§3.4). Zero rows changed → reuse or race (§3.5).
5. If the session carries `tenantId` / `membershipId`: require an `ACTIVE` membership with that id for that user and tenant. Otherwise end the tenant session (issue a session without tenant claims only if the user has a home tenant; else `401`).
6. Issue the new pair carrying the **same** `sid`, tenant and membership claims.

The `JwtRefreshStrategy` can be reused for step 1–3 by applying `JwtRefreshGuard` to the route, after adding `issuer`, `audience`, `algorithms` and the `typ` check.

### 3.3 Storage
- **Option A (no schema change, recommended for 1.1-A):** keep `users.refreshToken`, but store `HMAC-SHA-256(REFRESH_DIGEST_PEPPER, token)` as hex instead of a bcrypt hash. One session per user remains the current behaviour, so this is not a behaviour change.
- **Option B (schema change, separate approval):** a `refresh_sessions` table (`id = sid`, `userId`, `tenantId`, `membershipId`, `currentDigest`, `previousDigest`, `familyRevokedAt`, `createdAt`, `lastUsedAt`, `userAgent hash`). This allows several concurrent devices, per-session logout and a short grace window for benign cross-tab races. Requires a migration and must follow `15` (migration readiness).
- The digest pepper is a separate secret (`JWT_REFRESH_DIGEST_PEPPER`), subject to the same production boot rule as P11.

### 3.4 Atomic rotation
`UPDATE users SET "refreshToken" = $new WHERE id = $sub AND "refreshToken" = $old AND "deletedAt" IS NULL AND status = 'ACTIVE'`, executed through `updateMany` and checked for `count === 1`. There is no read-modify-write window.

### 3.5 Reuse and races
- **Option A:** a zero-row swap means the presented token is not current. It is either a replay or the loser of a race, and the server cannot tell which. Policy: reject with `401`. Do **not** revoke on the first mismatch, otherwise a benign two-tab race would log users out. Instead, count mismatches per user in a short window and revoke (set the column to `NULL`) after a threshold, with an audit log entry.
- **Option B:** a token equal to `previousDigest` within a grace window (for example 10 s) returns the already-issued successor once. Any older token revokes the whole family.

### 3.6 Login hardening touching tokens
The legacy `POST /auth/login` copies a client-supplied `tenantId` / `membershipId` into the token (SEC-01). 1.1-A proposes: accept these fields only after verifying an `ACTIVE` membership of the authenticated user, and otherwise ignore them. Whether the legacy body fields are removed entirely depends on BD-02 (`TENANT_LOGIN_REQUIRED` in production).

### 3.7 Frontend
- Keep the single-flight refresh (`src/app/services/api.ts:142-175`).
- On `401 AUTH.REFRESH_CONFLICT`, re-read `refresh_token` from `localStorage`. If another tab already rotated it, retry once with the new value; otherwise redirect to login (existing behaviour).
- No UI or localisation change beyond an existing "session expired" message.

### 3.8 Secrets at boot (P11)
A `validateAuthSecrets()` call in `main.ts` before `app.listen`:
- in production, fail fast with a clear log line naming only the variable (never its value);
- outside production, warn and use a per-process random secret (not a public string), so development tokens are not portable.

The hard-coded defaults are removed from `generateTokens`, both strategies and any other `JWT_*` reader, and a single config accessor is used instead.

## 4. Tokens already stored (migration of live sessions)

Existing `users.refreshToken` values are bcrypt hashes of old-format tokens. Those tokens lack `typ`, `iss`, `aud`, `sid` and `jti`, so they **cannot** pass the new verification (P1).

| Strategy | Effect | Recommendation |
|---|---|---|
| **R1: one-time re-authentication (BD-11)** | At deploy, clear `users.refreshToken` (one `UPDATE … SET "refreshToken" = NULL`; no schema change). Every user logs in again once; access tokens already issued stay valid for at most 15 minutes. | **Recommended.** Simple, and closes SEC-27 immediately. **Requires product-owner approval (BD-11)** and a user announcement. |
| R2: transitional dual verification | Accept old tokens only if they verify cryptographically with the **refresh secret** and match the bcrypt hash, then immediately rotate them to the new format. | Not recommended. It keeps the bcrypt comparison alive during the transition, and it is only safe if production secrets were never the defaults, which BD-02 has not confirmed. |

If BD-02 shows that production ever ran with the default secrets, R1 is mandatory and both secrets must also be **rotated**.

## 5. Rollout and rollback (superseded: see `18`; the switches below were not implemented)

| Step | Action | Rollback |
|---|---|---|
| 0 | Confirm BD-02 values and BD-11; set the new secrets and pepper in the deployment secret store (operator; never in the repository) | Nothing deployed |
| 1 | Deploy code behind `AUTH_REFRESH_V2=true` (default **on** in production once approved; the flag exists only for rollback) together with the boot secret check | Set `AUTH_REFRESH_V2=false` and redeploy/restart: the old refresh path returns. **Caution:** the old path is the vulnerable one, so a rollback re-opens SEC-27 and must be time-boxed and approved. |
| 2 | Run R1 (clear stored refresh credentials) in the same maintenance window | No rollback needed. Users simply log in again. |
| 3 | Monitor: refresh `401` rate, `AUTH.REFRESH_CONFLICT` rate, login rate, audit entries for reuse/revocation | — |
| 4 | After a stable period (for example 14 days), remove the flag and the old path | Revert the commit (code-only; no schema involved under Option A) |

The **boot secret check (P11)** has its own kill switch only for emergencies: `AUTH_ALLOW_INSECURE_DEFAULTS=true`, refused when `NODE_ENV=production` unless an explicit override variable is also set, and logged as an error on every boot.

Under **Option A no schema change** is involved, so rollback is code-only. Option B needs a forward-only migration and would be planned separately (`15`).

## 6. Decisions requested

| ID | Question | Recommendation |
|---|---|---|
| BD-11 (existing) | Is a one-time forced re-login acceptable? | Yes (R1) |
| BD-02 (existing) | Production values of `NODE_ENV`, `TENANT_LOGIN_REQUIRED`, and confirmation (yes/no, never the value) that `JWT_SECRET` / `JWT_REFRESH_SECRET` are set and distinct | Needed before step 1 |
| **BD-43 (new)** | Session model: Option A (one session per user, as today) or Option B (per-device sessions, schema change)? | A for 1.1-A; B as a later, separately approved item |

## 7. Test plan

- The existing XFAIL tests for SEC-27, SEC-23 and SEC-12 must turn PASS. Their expectation entries are then **removed**, never relaxed. The runner reports XPASS otherwise, which fails the run.
- New tests are listed under P1–P12. Each one is a security test with a positive control (a legitimate login → refresh → access cycle must keep working).
- Frontend: a manual check of the two-tab refresh race, plus the existing auth E2E if available.
- The full Phase 1.0-R suite must stay green (runner exit 0) with no new FAIL, XPASS, SETUP_ERROR, INFRA_ERROR or BLOCKED outcome.

## 8. Out of scope for 1.1-A
Tenant-isolation fixes outside authentication (SEC-02 … SEC-10, SEC-28 … SEC-34), private file storage (SEC-16), 2FA code generation (SEC-23 part 2, `Math.random()`, proposed for 1.1-B), and dependency upgrades (`11`).
