# 18 — Authentication Deployment, Session Migration and Safe Rollback (Phase 1.1-A)

| Item | Value |
|---|---|
| Phase | 1.1-A (authentication and session security) |
| Status | **Procedure only. Nothing in this document was executed against production, staging or any real environment.** Transition behaviour was tested only on the synthetic local fixture (`17` §4). |
| Decisions | BD-11 approved (one-time forced reauthentication at a future authorized deployment). BD-43 approved (Option A: one stored refresh credential per user, no schema change). **BD-02 open: production configuration is unverified; this is a deployment gate.** |
| Authorization | Approval of reauthentication does **not** authorize a deployment. A deployment requires a separate, explicit product-owner authorization after the independent review. |

---

## 1. Required configuration

The server refuses to start (exit code 1, before any database work) unless all three secrets are valid. There is **no** switch that relaxes this (no `AUTH_ALLOW_INSECURE_DEFAULTS`, no `AUTH_REFRESH_V2=false`, no legacy mode).

| Variable | Purpose | Rules (enforced at boot by `src/auth/auth-config.ts`) |
|---|---|---|
| `JWT_SECRET` | Signs and verifies **access** tokens | Set; ≥ 32 characters; ≥ 10 distinct characters; not a known public placeholder; no surrounding whitespace |
| `JWT_REFRESH_SECRET` | Signs and verifies **refresh** tokens | Same rules; must differ from the other two |
| `JWT_REFRESH_DIGEST_SECRET` (**new**) | HMAC key for the stored refresh credential | Same rules; must differ from the other two |
| `JWT_ACCESS_EXPIRES_IN` (optional) | Access token lifetime, default `15m` | Duration (`15m`, `8h`, …) |
| `JWT_REFRESH_EXPIRES_IN` (optional) | Refresh token lifetime, default `7d` | Duration |

Generate each secret independently, for example:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

Store them as **encrypted** secrets in the hosting platform (App Platform: type `SECRET`, `EV[...]` values). Never commit them, paste them into tickets, or print them. The boot check names a failing variable and the rule it broke; it never prints the value.

**BD-02 gate.** Before deployment an authorized operator must confirm, without revealing values, that production has `JWT_SECRET` and `JWT_REFRESH_SECRET` set and that each meets the rules above, and must add `JWT_REFRESH_DIGEST_SECRET`. If an existing secret fails the rules (for example it is a placeholder or the two are equal), replace it. The only effect is the forced reauthentication that the deployment causes anyway.

## 2. What users will see (BD-11)

| Situation | Behaviour after deployment |
|---|---|
| Any session opened before the deployment | **Ends once.** Old access tokens lack the new `typ`/`aud`/`sid` claims and are rejected (401). The old refresh token is rejected as well (old format; the stored value is a bcrypt hash, which is never accepted). The frontend sends the user to `/login`. Users sign in again, completing 2FA if enabled. |
| Open browser tabs | The next API call from each tab leads to `/login`. Unsaved form input in a tab can be lost; schedule the deployment outside working hours and announce it. |
| Normal use afterwards | Unchanged. Access tokens are refreshed silently; the selected tenant is kept across refresh, tenant switch and 2FA. |
| Two devices or browsers (Option A) | Only **one** session per user. Signing in on device B ends device A's session **immediately**. Before this change device A was signed out at its next refresh, within one access-token lifetime. Tabs of one browser share a session and are not affected. |
| Password change | Every other session ends; the device that changed the password stays signed in (the server returns a fresh session). |
| Password reset, logout, deactivation, deletion | The session ends immediately (refresh and access tokens). |
| Membership removed or suspended, or tenant suspended | Requests in that tenant are rejected immediately (401) and refresh is rejected. The user signs in again into a tenant where they still have an active membership. There is no silent move to another tenant. |

## 3. Is credential clearing needed?

**No.** No data change is required for the deployment:

- Old stored values (`users.refreshToken` = bcrypt hash) are rejected by format: only `rt1$<sid>$<hex>` is ever compared. A rejected request never modifies the stored value.
- Each user's old value is overwritten at their next sign-in.
- Old tokens stop working because of the token format, not because of stored data.

Clearing the old bcrypt values (`UPDATE users SET "refreshToken" = NULL WHERE "refreshToken" LIKE '$2%'`) would be **hygiene only**, with no security effect. It is a production data update, so it is **not** part of this phase and must not be run without a separate written authorization.

## 4. Operator procedure (for a future authorized deployment)

1. **Authorization.** Obtain the independent review result and the product owner's written deployment authorization naming the commit.
2. **Secrets (BD-02).** In the hosting console, verify the existing JWT secrets against §1 (names and rules only) and add `JWT_REFRESH_DIGEST_SECRET`. Record who did it and when, without values.
3. **Staging.** Deploy the authorized commit to staging with its **own** three secrets, independent of production. Run the checklist in §7.
4. **Announcement.** Tell users that they will have to sign in again once, and when.
5. **Production deployment** in the announced window.
6. **Observation (first hour).**
   - Boot log: there must be no `Invalid authentication configuration`. If it appears, the server did not start; fix the secret (§5). Do not try to bypass the check.
   - Audit log: a burst of `REFRESH_REJECTED` with reason `signature-or-claims` or `legacy-credential` right after the deployment is expected (old sessions). A sustained rate of `not-current-credential` / `concurrent-rotation` with `suspectedReuse` for one user afterwards should be investigated (§8).
   - Successful `LOGIN` audit entries resume.
7. **Close-out.** Record the deployed commit and the observations in PROGRESS.

## 5. Rollback (never to the vulnerable path, REV-016)

| Problem | Allowed action | Not allowed |
|---|---|---|
| Server refuses to start (configuration) | Correct the secret(s) and restart | Removing or weakening the check; adding a bypass flag; reintroducing defaults |
| Functional defect in the new authentication code | **Roll forward** with a fix on top of Phase 1.1-A; or roll back to an **earlier build that already contains the Phase 1.1-A authentication code** | Redeploying any build before `e9d6db9` (it contains SEC-27, SEC-01 and SEC-23) |
| No safe build is available | Maintenance mode (take the service offline) until a fix is deployed | Running the pre-1.1-A build "temporarily" |

There is **no runtime switch** that reopens the old refresh path. A rollback to a pre-1.1-A build would reopen a Critical vulnerability that lets one user obtain another user's session. It needs the same explicit security sign-off as any decision to ship a known Critical finding. This document does not provide such a path.

A rollback between two Phase 1.1-A builds is safe: the token format and the stored credential format are the same.

## 6. Secret rotation

Tokens carry no key id, so each rotation invalidates the tokens of that kind immediately. There is no dual-key grace period; this is a documented limitation.

| Rotated secret | Effect |
|---|---|
| `JWT_SECRET` | All access tokens are rejected; clients refresh silently (refresh tokens are still valid). Nearly invisible to users. |
| `JWT_REFRESH_SECRET` | All refresh tokens are rejected; each user signs in again when their access token expires (≤ `JWT_ACCESS_EXPIRES_IN`). |
| `JWT_REFRESH_DIGEST_SECRET` | All stored credentials stop matching; each user signs in again at their next refresh (≤ access-token lifetime). |
| All three (suspected compromise) | Every session ends within one access-token lifetime. To end sessions **immediately** as well, also rotate `JWT_SECRET`, which this row already includes. |

Rotation procedure: generate new values (§1), replace them in the console, and redeploy or restart. The boot check verifies the new values.

## 7. Validation checklist (staging, after deployment)

Each check is done with test accounts only.

- [ ] The server starts; the boot log has no configuration error.
- [ ] A session opened before the deployment is redirected to `/login` once.
- [ ] Login (legacy form, no company) works and binds the home tenant (`/auth/me` → `activeTenantId`).
- [ ] Login with company (login-v2) into a second tenant works and binds that tenant.
- [ ] After the access token expires, or after 15 minutes, the session continues and the tenant is unchanged.
- [ ] Switch tenant works; after a refresh the switched tenant is kept.
- [ ] 2FA login into a non-home tenant keeps that tenant after verification, and after "resend code".
- [ ] Logout: the old tab is redirected to `/login` at its next request.
- [ ] Password change: the user stays signed in; a second browser is signed out.
- [ ] Removing a test user's membership in the active tenant: their next request is rejected; signing in again lands in a tenant where they are still a member.
- [ ] Two tabs left open past the access-token lifetime: both continue working (no unexpected logout).
- [ ] PlatformAdmin keeps cross-tenant access after refresh.

## 8. Option A limitations (BD-43)

These limitations are accepted with Option A; they are not claimed as solved.

- **One session per user.** No per-device session list and no per-device logout.
- **No token-family replay detection.** Reuse of a consumed refresh token is rejected and audited (`REFRESH_REJECTED`, `suspectedReuse`), but it does **not** revoke the session family. Deliberately, there is also no account-wide revocation on reuse: that would let anyone holding an old token sign the user out (REV-018).
- **A stolen, still-current refresh token** can be used once by whoever presents it first. The other party is then rejected at its next refresh and must sign in again; the audit log shows the rejection. Detection is by monitoring, not automatic.
- **Access tokens** are checked on every request against the current session id and the current tenant membership and status. A revocation therefore takes effect at the next request, not at token expiry. Within one session, an access token stays valid until it expires even after the session's refresh token is rotated.
- **No key ids**, so secret rotation has no grace period (§6).

A per-session table (Option B in `14`) would remove the first three limitations. It needs a schema change and a separate authorization.
