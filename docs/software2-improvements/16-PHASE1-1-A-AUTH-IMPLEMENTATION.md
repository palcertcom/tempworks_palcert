# 16 — Phase 1.1-A: Authentication and Session Security, Implementation

| Item | Value |
|---|---|
| Phase | 1.1-A (authorized: "Independent Review — Phase 1.1-A Authorization, GO WITH MANDATORY CONDITIONS") |
| Base | `0e25a6c4bd5e9249a727fc559faab75339a45412` (reviewed head of Phase 1.0-R) |
| Branch | `claude/tempworks-software2-improvements` (draft PR #1; not merged, not deployed) |
| Decisions applied | BD-11 approved (one-time forced reauthentication); BD-43 approved (Option A: one stored refresh credential per user, **no schema change**); BD-02 **open** (deployment gate, `18` §1) |
| Schema / migrations | **None.** No Prisma schema change and no migration. |
| New dependencies | **None.** `jsonwebtoken`, `@nestjs/jwt`, `crypto` and the frontend's `esbuild` (used only by a test) were already present. |
| Production | Not accessed. Nothing was deployed, and no production data or configuration was read or changed. |
| Test results | `17` |
| Deployment, session migration, rollback | `18` |

## 1. Commits

| # | Commit | Scope |
|---|---|---|
| 1 | `ad357d8` | REV-015: fixture lock ownership and concurrent execution (test infrastructure only) |
| 2 | `6011e70` | SEC-23: centralized, validated JWT configuration; CSPRNG 2FA codes |
| 3 | `e9d6db9` | SEC-27 (+ REV-016/017/018): verified refresh, HMAC digest, atomic rotation, session-bound access tokens |
| 4 | `72d0065` | SEC-01, SEC-12, REV-019: server-side tenant resolution, per-request membership and tenant checks |
| 5 | `33af114` | REV-018 frontend: refresh consistency (no stale request erases a newer session) |
| 5b | `b13f601` | SEC-12 frontend: displayed tenant kept in sync across tabs (`/auth/me` re-read) |
| 6 | (tests and docs commit) | Acceptance tests (`09-…`, `10-…`, extended `90-…`), expectations, manifest, docs `16`–`18`, updates to `04`, `08`, `12`, `14`, PROGRESS |

## 2. REV-015: fixture lock ownership (commit 1)

| Requirement | Implementation (`backend/test/security/lib/lock.mjs`, `run.mjs`) |
|---|---|
| A process that does not obtain the lock never stops or modifies another process's instance | `cleanup()` touches the instance only when `lock && !lock.inherited && lock.held()`. Otherwise it reports "lock not acquired: this execution owns no fixture resources". |
| Never remove another live process's lock | `release()` removes the lock file only when it still carries this holder's random token. A lock from a live holder (pid plus `/proc` start time, which protects against pid reuse) is never taken over. |
| Partially written lock files | The lock is created atomically: complete content is written to a temp file, fsynced, then `link(2)`ed to the lock path. A lock that is unreadable or partial and younger than 60 s is treated as live. |
| Stale-takeover races | A takeover is serialised by an atomic `mkdir` guard. Inside the guard the lock is re-read and removed only if it is still the **same** stale lock. |
| Cleanup failures are visible and fail the run | Every cleanup error is printed (`CLEANUP FAILED: …`) and forces runner exit 1. `runner-report.json` is written only by the owner, and a failure to write it also forces exit 1. |
| Real concurrent-run test | LIVE self-test: a second `run.mjs` and a second `fixture/build.mjs` are started while the first run holds the lock. Both exit 2 with "another fixture process holds the lock", and the first run's lock token, instance, database identity and marker row are unchanged. Pure self-test: 8 concurrent contenders produce exactly one holder. |

## 3. SEC-23: configuration (commit 2)

- `src/auth/auth-config.ts` is the **only** place that reads `JWT_SECRET`, `JWT_REFRESH_SECRET` and the new `JWT_REFRESH_DIGEST_SECRET`. Rules:
  - each secret is set, ≥ 32 characters, ≥ 10 distinct characters, has no surrounding whitespace, and is not and does not contain a known public placeholder (including the former code defaults and the `.env.example` values);
  - all three differ (case-insensitive);
  - the optional lifetimes are valid durations.

  Errors list variable names and rules, never values.
- `main.ts` waits for `.env` loading (`ConfigModule.envVariablesLoaded`), then validates **before any database work**. An invalid configuration logs the problems and exits with code 1. `AuthModule` provides `AUTH_CONFIG` through the same validator, so a context created any other way fails too.
- All `'default-…-change-in-prod'` fallbacks are removed. The unused passport `jwt-refresh` strategy and `JwtRefreshGuard` (no route used them; they carried a public default) are deleted.
- **No bypass exists** (REV-016): there is no `AUTH_ALLOW_INSECURE_DEFAULTS`, no `AUTH_REFRESH_V2`, and no production exception. A test asserts that none of these names occurs in `src/` or `dist/src/`.
- 2FA codes use `crypto.randomInt(100000, 1000000)` instead of `Math.random()`.
- Callers updated:
  - the ops and CI scripts (`image-checks.sh`, `tls-local-test.sh`, `container-test.sh`, `drill.sh`) generate random per-run secrets, including the digest secret;
  - `.env.example` documents the three required secrets;
  - the Phase-3 DB harness scripts that construct `JwtStrategy`/`AuthService` directly receive an explicit **test-only** configuration (`scripts/saas/phase3/harness-auth-config.ts`: random secrets checked by the same validator);
  - the security fixture generates an independent test-only digest secret.

## 4. SEC-27: token verification, digest, rotation (commit 3)

### 4.1 Token format (`src/auth/session-tokens.service.ts`)

| | Access token | Refresh token |
|---|---|---|
| Algorithm | HS256 (pinned at verification) | HS256 (pinned) |
| Secret | `JWT_SECRET` | `JWT_REFRESH_SECRET` |
| `iss` | `tempworks-api` | `tempworks-api` |
| `aud` | `tempworks-web` | `tempworks-refresh` |
| `typ` | `access` | `refresh` |
| `sub`, `jti` (random UUID), `sid` (login session id), `iat`, `exp` | yes | yes |
| `tenantId`, `membershipId` | when scoped | when scoped |
| `email`, `role` | yes (informational; authorization reads the database) | no |

Required claims are checked after the signature (`checkTokenClaims`):
- `typ`, `sub`, `sid` and `jti` are non-empty strings, and `exp` and `iat` are numbers;
- `tenantId` and `membershipId` are strings when present;
- a membership claim without a tenant claim is rejected.

### 4.2 Stored credential (Option A, BD-43)

`users.refreshToken = "rt1$<sid>$<HMAC-SHA-256(JWT_REFRESH_DIGEST_SECRET, full refresh token)>"`

- The digest covers the **whole** token (the bcrypt 72-byte truncation is gone) and is compared in constant time (`timingSafeEqual` over equal-length buffers).
- Any other stored value is never accepted, including the legacy bcrypt hashes; such a request is rejected as `legacy-credential`.
- The column type, its name and the schema are unchanged.

### 4.3 Refresh order (REV-017), `AuthService.refreshTokens`

1. Cryptographic verification: signature, algorithm, issuer, refresh audience, expiry. The controller no longer calls `jwtService.decode`.
2. Claim validation (`typ = refresh`, required claims).
3. The user exists, is not deleted and is `ACTIVE`.
4. Tenant and membership are re-validated in the database (`checkSessionScope`, §6). There is no fallback.
5. The stored credential is the current one for this session (`assertCurrentCredential`).
6. **Atomic conditional replacement:** `updateMany({ id, refreshToken: <old value>, deletedAt: null, status: ACTIVE })` must update exactly one row.
7. Tokens are returned **only after** step 6 succeeds.

Every rejection returns the same `401 AUTH.INVALID_REFRESH_TOKEN`. It is audited as `REFRESH_REJECTED` with a reason code and `suspectedReuse: true` for `not-current-credential` or `concurrent-rotation`, and the audit row contains no token material.

### 4.4 Concurrency and reuse (REV-018)

- Of N concurrent refreshes with one token, exactly one passes the conditional update. The rest fail without writing anything, so a losing competitor **cannot** revoke the winner's new credential. Test: 8 concurrent requests → one 200, seven 401, and the winner's tokens keep working.
- No account-wide revocation on reuse: that would let anyone holding an old token sign the user out (DoS). Reuse is audited.
- **Not claimed:** token-family replay detection and independent device sessions (Option A limitation, `18` §8).

### 4.5 Session-bound access tokens (REV-019)

`JwtStrategy` accepts an access token only while its `sid` equals the session id in the user's stored credential. So the following end the access token **at its next request**, not at expiry:
- logout and password reset (credential cleared);
- password change (cleared, then a new session for the caller);
- deactivation (`users.service` clears it; status is checked independently as well);
- a newer login (new `sid`).

Rotation and tenant switch keep the `sid`, so tabs of one browser are not disturbed.

### 4.6 All writers, readers and revocation paths

| Path | Before | After |
|---|---|---|
| Login, login-v2, 2FA verify (`finalizeLogin`) | bcrypt hash of token | `SessionTokensService.issue` → digest credential, new `sid` |
| Account activation | bcrypt hash | digest credential, scope resolved server-side |
| Switch tenant | bcrypt hash, unconditional | same `sid`; conditional on the caller's session still being current |
| Refresh | unverified decode, bcrypt compare, unconditional write | §4.3 |
| Logout | credential cleared | unchanged (now also ends access tokens via `sid`) |
| Password reset | credential cleared | unchanged (also ends access tokens) |
| Password change | **credential NOT cleared** | cleared; a fresh session is issued to the caller only if their scope is still valid |
| User status change (`users.service.ts:548`) | credential cleared | unchanged; access tokens end via `sid` and status check |
| User deletion | `deletedAt` | refresh and access lookups filter `deletedAt: null`; the conditional update does too |
| Passport `jwt-refresh` strategy and guard | unused, default secret | **deleted** |
| Readers of `refreshToken` in `users.service` | strip it from responses | unchanged |

## 5. SEC-01: tenant from the client (commit 4)

- `/auth/login` now uses a concrete `LoginDto` class (`email`, `password`, optional `agencyId` pin, optional `company`). The global `ValidationPipe` (`whitelist: true`) strips anything else. Previously an intersection type made the pipe skip validation entirely.
- `AuthService.login` passes only email, password and the agency pin to `authenticate`. A client-supplied `tenantId` or `membershipId` is never read, even by an internal caller.
- Concrete DTOs were also added for `/auth/switch-tenant`, `/auth/2fa/verify` and `/auth/2fa/resend`.
- `resolveLoginScope`:
  - with a membership selected server-side by login-v2, the session uses that membership's tenant;
  - otherwise it uses the user's **home tenant** (agency binding, server-side data) and, when one exists, the user's ACTIVE membership in it;
  - in both cases the result is validated by `checkSessionScope`, and an invalid scope is rejected (401, audited).
- Login-v2's existing behaviour is unchanged: it resolves the tenant by slug or domain, backfills a membership only for the user's own agency tenant, and requires an ACTIVE membership.
- **PlatformAdmin authority** still comes only from the `PlatformAdmin` table (`AUTH-PLATFORM-01`, `AUTH-PLATFORM-REFRESH-01`). **System Admin role semantics are unchanged** (out of scope).

## 6. SEC-12 and REV-019: tenant preservation and revocation (commits 4, 5b)

`checkSessionScope` (`src/auth/session-scope.ts`) runs at login, 2FA verification, switch-tenant, refresh and **every authenticated request** (`JwtStrategy`). It requires:
- the tenant exists and is `ACTIVE`;
- with a membership: the membership exists, belongs to this user and this tenant, and is `ACTIVE`;
- without a membership: only the home tenant, and only if the user has no non-ACTIVE membership row for it.

| Flow | Behaviour |
|---|---|
| Login (legacy) | Home tenant, resolved server-side |
| Login-v2 | Selected tenant (membership verified) |
| Refresh | Same tenant and membership as the presented token, re-validated; rejected if no longer valid |
| Switch tenant | Target membership ACTIVE and tenant ACTIVE; same `sid` |
| **2FA (no schema change)** | The selected membership id is bound into the server-generated challenge identifier (`<48 hex>.m.<membershipId>`). That identifier is stored in `two_factor_challenges.challenge` and looked up by exact match, so a client that alters it matches no challenge (`AUTH-2FA-CHALLENGE-TAMPER-01`). At verification the membership is re-validated with no fallback (`AUTH-2FA-NO-FALLBACK-01`); resend preserves it (`AUTH-2FA-RESEND-PRESERVE-01`). |
| Frontend `/me` | The server keeps the tenant across refresh, so a refresh no longer changes the displayed tenant. When another tab replaces the shared tokens (tenant switch or new login), `Topbar` re-reads `/auth/me`. |

The 2FA tenant preservation was implemented **without a schema change**, so it is not reported as a blocker.

**Revocation guarantees (REV-019), stated precisely:**

| Event | Refresh token | Access token |
|---|---|---|
| Membership removed or suspended in the session tenant | Rejected | Rejected at the next request (per-request check) |
| Tenant suspended or inactive | Rejected | Rejected at the next request |
| User deactivated or suspended | Rejected | Rejected at the next request (status check, plus `sid` when the credential was cleared) |
| User deleted | Rejected | Rejected at the next request |
| Logout, password change or reset | Rejected | Rejected at the next request (`sid`) |
| Admin-initiated password reset | Session ends when the user completes the reset | Same |
| Membership removed in a tenant **other than** the session tenant | Not affected (correct) | Not affected |
| Role or permission change | Not a session event; authorization reads role and permissions from the database on each request (unchanged) | — |

An access token is a stateless JWT. "Rejected at the next request" depends on the database checks in `JwtStrategy`; if the database is unreachable, requests receive 503 rather than being allowed.

## 7. REV-018 frontend (commits 5, 5b), `src/app/services/api.ts`

- Refreshes are serialised across tabs with the Web Locks API when it is available. Inside the lock the stored token is re-read, and the request is skipped if another tab has already rotated it.
- Tokens are cleared, with a redirect to `/login`, **only** when the server rejected (400/401/403) the credential that is **still** the stored one. A stale or losing response, a network error or a 5xx never erases a newer session.
- A refresh response is stored only if no newer token was stored meanwhile.
- `authApi.changePassword` stores the fresh session the server returns.
- Tests: `FE-SESSION-*` load the real `api.ts` as two tabs sharing one storage. Four of the five fail against the pre-fix `api.ts`; the fifth is the positive control (`17` §3).

## 8. Deviations from the plan in `14`

| Plan (`14`) | Implemented | Reason |
|---|---|---|
| `AUTH_REFRESH_V2` kill switch and `AUTH_ALLOW_INSECURE_DEFAULTS` emergency switch | **Not implemented** | REV-016: no runtime configuration may reopen SEC-27 or allow default secrets |
| Boot check only in production | All environments | No bypass; development needs real secrets too (`.env.example`) |
| Revoke the session on reuse | Reuse is audited only | REV-018: no account-wide revocation (DoS); Option A has no token families |
| Access tokens valid until expiry | Bound to the current session (`sid`) and re-checked per request | REV-019 |
| — | 2FA tenant binding in the challenge id | SEC-12 without a schema change |
| — | Tenant status checked at login, refresh and per request | REV-019 (tenant suspension) |
| — | Password change issues a fresh session for the caller | Keeps the caller signed in while ending all other sessions |

## 9. Known limitations and items left open (honest list)

1. **Option A** (`18` §8): one session per user, no device list, no family replay detection, and no key ids for rotation.
2. **BD-02** remains a deployment gate: production secret presence and strength are unverified. With this code an invalid configuration cannot run (the server refuses to start), but the deployment still needs the operator check in `18` §1.
3. The Phase-3 DB harness scripts that call `JwtStrategy.validate({ sub })` with a bare payload now get 401, because claims are required. Those scripts are pre-existing, not part of the production-mode suite, and were already largely failing at the baseline (`07` §6, 9 of 29 passing). They were made to compile, not updated to the new token format.
4. The `saas:scan` report-only count moved from 390 to 392 (`17` §5). The new Prisma reads are on global identity tables (users, tenants, tenant memberships), which is where tenant validation is performed.
5. Login and refresh are not rate-limited beyond the global throttler (100 requests per minute per route and IP). Unchanged; not in scope.
