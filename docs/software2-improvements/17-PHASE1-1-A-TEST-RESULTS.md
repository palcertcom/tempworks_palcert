# 17 — Phase 1.1-A: Test Results

| Item | Value |
|---|---|
| Code under test | Branch head after commits `ad357d8` … `b13f601` plus the tests commit (`16` §1) |
| Environment | Synthetic local fixture only: a dedicated disposable PostgreSQL 16 instance on loopback, the compiled server `dist/src/main.js` with `NODE_ENV=production` and pilot flags absent, egress blocked (`09`). Test-only secrets are generated per build. |
| Production | Not accessed. No transition step was executed outside the fixture. |

## 1. Commands and exit codes

| # | Command (directory) | Exit | Result |
|---|---|---|---|
| 1 | `env -i PATH="$PATH" HOME=/root node test/security/run.mjs` (`backend/`) | **0** | 211 declared / 211 executed; PASS 128, XFAIL 67, OBSERVED 16; FAIL 0, XPASS 0, SETUP_ERROR 0, INFRA_ERROR 0, BLOCKED 0. `node --test` exit 0. Pure self-tests 72 pass, 0 fail, 5 skipped; live self-tests 14 pass, 0 fail. Fixture `qualified` (attendance only, as before, `15`). |
| 2 | `npx tsc --noEmit -p tsconfig.json` (`backend/`) | **0** | Includes `scripts/**` (the Phase-3 harness scripts compile with the test-only config) |
| 3 | `npm run build` (`backend/`) | **0** | Nest build |
| 4 | `npm run build` (root, Vite) | **0** | Built in about 15 s; only the existing chunk-size warning |
| 5 | 26 root static checks (`07` §8 loop) | 19 × 0, 7 × 1 | **Identical to the baseline** (`07` §3). The same 7 pre-existing failures: `i18n:check-keys`, `i18n:check-backend`, `doc:license-autofill-check`, `agency-tenant:check`, `reports-phase-b:check`, `tenant-filter:check`, `phase1:check` |
| 6 | `npm run saas:validate` (`backend/`) | **0** | "All 6 suites passed" (unchanged) |
| 7 | `npm run saas:scan` (`backend/`) | **0** | Report-only: 392 findings (baseline 390); see §5 |
| 8 | `npm run saas:scan:annotations` (`backend/`) | **0** | 22 findings, warn-only (unchanged) |
| 9 | `node --test tests/10-frontend-session.test.mjs` against the **pre-fix** `src/app/services/api.ts` (temporarily restored from `0e25a6c`, then restored byte-identical) | 1 | 4 of 5 FE tests fail on the old code; the fifth is the positive control. Shows the tests detect the defect (§3). |
| 10 | Startup refusal check (`node dist/src/main.js` without secrets) | **1** | Refuses before any database work; names the three variables; no values printed |

Not run, as at the baseline: `npm run lint` (no ESLint configuration in the repository, `07` §2) and the Phase-3 DB harness scripts (they need their own database; 9 of 29 passed at the baseline, `07` §6). `saas:phase314-frontend-tenant-login-check` stops at its `DATABASE_URL` precondition, which makes it a DB harness, not a static check.

## 2. Before and after (production-mode suite)

| Run | Head | Tests | PASS | XFAIL | OBSERVED | FAIL / XPASS / SETUP / INFRA / BLOCKED | Runner exit |
|---|---|---|---|---|---|---|---|
| Phase 1.0-R final (REV-015 check) | `ad357d8` | 175 | 80 | 79 | 16 | 0 / 0 / 0 / 0 / 0 | 0 |
| After commits 3 and 4, expectations **not yet** removed | `72d0065` | 175 | 80 | 67 | 16 | 0 / **12** / 0 / 0 / 0 | 1 (XPASS is not acceptable) |
| After removing the 12 expectations and adding 36 tests | tests commit | 211 | **128** | **67** | 16 | 0 / 0 / 0 / 0 / 0 | **0** |

- The 12 removed expectations were removed **only after** their invariants passed (XPASS in the middle run). No assertion was changed or weakened.
- No previously passing test regressed: all 80 earlier PASS results are still PASS, and all 67 remaining XFAIL and 16 OBSERVED outcomes match the earlier run.
- Distinct findings still reproduced (XFAIL): 23. SEC-01, SEC-12, SEC-23 and SEC-27 are no longer among them. The other findings (SEC-02, 04–10, 14–16, 18, 21, 22, 24, 25, 28–34) stay **visible and open**.

### 2.1 Former XFAIL → PASS (12)

| Test | Finding | Invariant |
|---|---|---|
| `AUTH-LOGIN-TENANT-INJECT-01` | SEC-01 | `SESSION_TENANT_NOT_INJECTABLE` |
| `AUTH-LOGIN-TENANT-INJECT-02` | SEC-01 | `ACCESS_DENIED` |
| `AUTH-LOGIN-MEMBERSHIP-INJECT-01` | SEC-01 | `CLAIM_NOT_INJECTABLE` |
| `AUTH-REFRESH-PRESERVE-01` | SEC-12 | `SESSION_TENANT_PRESERVED` |
| `AUTH-SWITCH-REFRESH-01` | SEC-12 | `SESSION_TENANT_PRESERVED` |
| `AUTH-2FA-PRESERVE-01` | SEC-12 | `SESSION_TENANT_PRESERVED` |
| `AUTH-REVOKE-ACCESS-01` | SEC-12 | `MEMBERSHIP_REVALIDATED_PER_REQUEST` |
| `AUTH-REVOKE-REFRESH-01` | SEC-12 | `REFRESH_REJECTED_AFTER_REVOCATION` |
| `AUTH-JWT-BOOT-01` | SEC-23 | `PRODUCTION_REQUIRES_JWT_SECRETS` |
| `AUTH-JWT-DEFAULT-FORGE-01` | SEC-23 | `DEFAULT_SECRET_REJECTED` (the server no longer starts with the default, so no forged token can reach it) |
| `AUTH-REFRESH-FORGED-01` | SEC-27 | `REFRESH_TOKEN_VERIFIED` |
| `AUTH-REFRESH-PREFIX-01` | SEC-27 | `REFRESH_TOKEN_VERIFIED` |

## 3. New acceptance tests (36, all PASS)

`tests/09-session-security.test.mjs` (25 tests; server over HTTP). Some tests sign tokens with the fixture's **test-only** secrets to prove that a correctly signed token is still rejected when anything else is wrong.

| Area | Test IDs | What is verified |
|---|---|---|
| Valid flow | `AUTH-TOKEN-VALID-01` | Login and refresh issue `typ`/`aud`/`iss`/`jti`/`sid` as specified; rotation issues a new `jti`; the refreshed access token works |
| Bad signature | `AUTH-TOKEN-BADSIG-01` | Altered signature; token signed with an unknown secret |
| Expired | `AUTH-TOKEN-EXPIRED-01` | Valid signature, `exp` in the past |
| Issuer / audience | `AUTH-TOKEN-ISS-AUD-01` | Wrong `iss`; access audience at refresh; no `aud` |
| Purpose | `AUTH-TOKEN-PURPOSE-01` | `typ=access` or no `typ` at refresh |
| Algorithm | `AUTH-TOKEN-ALG-01` | `HS512` (with the right key), `alg: none` |
| Missing claims | `AUTH-TOKEN-MISSING-CLAIMS-01` | No `sid`; no `jti`; no `sub`; membership without tenant; malformed |
| Never issued | `AUTH-TOKEN-NEVER-ISSUED-01` | Correctly signed token with the current `sid`, never issued → rejected (digest); the genuine session is unaffected |
| Refresh token as access token | `AUTH-TOKEN-REFRESH-AS-ACCESS-01` | Refresh token as bearer; access claims signed with the refresh secret |
| Access token at refresh | `AUTH-REFRESH-FORGED-01` (existing) | — |
| Rotation and replay | `AUTH-ROTATE-REPLAY-01` | The old token is rejected after rotation; the current token still works (no account-wide revocation) |
| Concurrency | `AUTH-ROTATE-CONCURRENT-01` | 8 concurrent refreshes → statuses `200,401,401,401,401,401,401,401`; the winner's access and refresh tokens still work |
| Stored value | `AUTH-STORED-CREDENTIAL-01` | `rt1$<uuid>$<64 hex>`; neither the token nor a bcrypt hash |
| Audit | `AUTH-REUSE-AUDIT-01` | `REFRESH_REJECTED` with `suspectedReuse`; no token material in the row |
| Logout | `AUTH-LOGOUT-01` | Refresh rejected; access token rejected |
| Password change | `AUTH-PASSWORD-CHANGE-01` | Old refresh and access rejected; the fresh session returned to the caller works |
| Password reset | `AUTH-PASSWORD-RESET-01` | Refresh and access rejected |
| Disabled user | `AUTH-USER-DISABLED-01` | Status `SUSPENDED` with the credential deliberately **not** cleared → refresh and access rejected (proves the status check itself) |
| Deleted user | `AUTH-USER-DELETED-01` | Refresh and access rejected |
| Legacy session (transition, BD-11) | `AUTH-LEGACY-SESSION-01` | Pre-upgrade state recreated for a disposable user (bcrypt-stored credential, old-format tokens) → refresh and access rejected; a rejected refresh leaves the stored value unchanged; reauthentication works |
| Tenant: removed membership | `AUTH-TENANT-REMOVED-SWITCH-01` | Switch into a REMOVED membership rejected; the session stays in the home tenant |
| Tenant: suspension | `AUTH-TENANT-SUSPENDED-01` | Access and refresh bound to a suspended tenant rejected |
| 2FA: no fallback | `AUTH-2FA-NO-FALLBACK-01` | Membership removed between login-v2 and 2FA → 401, not a session in another tenant |
| 2FA: resend | `AUTH-2FA-RESEND-PRESERVE-01` | Resend keeps the selected tenant |
| 2FA: tampering | `AUTH-2FA-CHALLENGE-TAMPER-01` | An altered tenant binding in the challenge id matches no challenge (401) |
| PlatformAdmin | `AUTH-PLATFORM-REFRESH-01` | Cross-tenant read access preserved after refresh |

`tests/90-jwt-secrets.test.mjs` (6 new tests; each starts the real server with one configuration defect):

| Test | Verified |
|---|---|
| `AUTH-CFG-MISSING-DIGEST-01` | Missing digest secret → no start; the variable is named |
| `AUTH-CFG-WEAK-01` | Short secret and repeated-pattern secret → no start; **the values do not appear in the log** |
| `AUTH-CFG-DUPLICATE-01` | Access = refresh, refresh = digest → no start; values not logged |
| `AUTH-CFG-DEFAULT-01` | The former code default and the `.env.example` placeholder → no start |
| `AUTH-CFG-NO-BYPASS-01` | Missing secrets plus `AUTH_ALLOW_INSECURE_DEFAULTS=true` and `AUTH_REFRESH_V2=false` → no start; no such switch name in `src/` or `dist/src/` |
| `AUTH-CFG-VALID-01` | Three valid independent secrets → the server starts |

Each refusal must come from the auth configuration check, not from an unrelated crash. The startup log must contain `Invalid authentication configuration` and the variable's name.

`tests/10-frontend-session.test.mjs` (5 tests; the real `src/app/services/api.ts` bundled with the repository's esbuild and loaded as two tabs sharing one storage):

| Test | Verified | Against pre-fix `api.ts` |
|---|---|---|
| `FE-SESSION-STALE-FAILURE-01` | A 401 arriving after a newer session was stored does not erase it | **fails** |
| `FE-SESSION-TWO-TABS-01` | Two tabs → one network refresh; both keep the winner's tokens | **fails** |
| `FE-SESSION-TWO-TABS-NOLOCK-01` | Without Web Locks, the loser's 401 does not erase the winner's session | **fails** |
| `FE-SESSION-TRANSIENT-01` | A network error or 503 keeps the session | **fails** |
| `FE-SESSION-REJECTED-01` | A rejected current credential clears tokens and goes to `/login` (positive control) | passes |

## 4. REV-015 evidence

- Pure self-tests (`selftest/db-safety`):
  - a second holder is refused;
  - a nested holder inherits; a wrong inherited token is refused;
  - stale locks are taken over (dead pid and reused pid);
  - recent unreadable or in-takeover locks are refused;
  - `release()` never removes a foreign lock;
  - 8 concurrent contenders produce exactly one holder.
- LIVE self-test "a concurrent second runner and builder are refused and leave the first run untouched": PASS in the final run (live self-tests 14/14).

## 5. Scanner delta (`saas:scan`, report-only)

Findings went from 390 to 392 (+2), which is net, not new risk:
- `session-scope.ts` adds a `PrismaService` import and reads of `tenant` and `tenantMembership`;
- `auth.service.ts` gains reads and conditional writes of `users`, `tenants` and `tenant_memberships` for scope resolution and rotation;
- deleting `jwt-refresh.strategy.ts` removed its import and usage.

These are global identity tables. The new code exists precisely to validate the tenant. No `@tenant-reviewed` annotations were added, to avoid inventing policy tags.

## 6. Classification

"CLOSED" here means: the code defect is fixed on this branch and the behaviour is proven by PASS results in the production-mode suite on the synthetic fixture. Nothing is deployed. A release still requires the independent review, the product owner's authorization and the deployment gates in `18`.

| Finding | Classification | Evidence | Remaining |
|---|---|---|---|
| **SEC-27** (Critical) | **CLOSED** (code; not deployed) | `AUTH-REFRESH-FORGED-01`, `AUTH-REFRESH-PREFIX-01` XFAIL → PASS; 25 new tests in §3 | Option A limitations are accepted design limits, not open defects (`18` §8) |
| **SEC-23** (Low, conditional) | **CLOSED in code; deployment gated by BD-02** | `AUTH-JWT-BOOT-01`, `AUTH-JWT-DEFAULT-FORGE-01` XFAIL → PASS; 6 `AUTH-CFG-*` tests; 2FA codes use the CSPRNG | Production secret presence and strength are **unverified** (BD-02). With this code a weak or missing configuration cannot run (no start), but the operator check in `18` §1 is still required before deployment. SEC-23 is therefore **not** claimed to be resolved in production. |
| **SEC-01** (Critical, conditional) | **CLOSED** (code; not deployed) | 3 tests XFAIL → PASS; concrete DTOs; the service never reads a client tenant | None known. No longer dependent on `TENANT_LOGIN_REQUIRED`. |
| **SEC-12** (Medium) | **CLOSED** (code; not deployed) | 5 tests XFAIL → PASS; 2FA no-fallback, resend and tamper tests; suspended-tenant test | 2FA preservation was achieved **without** a schema change (no blocker). The cross-tab `/me` sync is a frontend behaviour without an automated browser test (manual check in `18` §7). |
| REV-015 | Done | §4 | — |
| REV-016 | Done | `AUTH-CFG-NO-BYPASS-01`; no switch in the code | — |
| REV-017 | Done | Order implemented in `refreshTokens`; tests in §3 | — |
| REV-018 | Done (Option A) | Concurrency, audit and FE tests | No token-family detection (not claimed) |
| REV-019 | Done (as specified in `16` §6) | Per-request membership and tenant tests; logout, password and status tests | Revocation applies at the next request through database checks (stated precisely in `16` §6) |
