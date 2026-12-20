# 18 — Authentication Deployment, Session Migration and Safe Rollback (Phase 1.1-A, corrected in Phase 1.1-B)

| Item | Value |
|---|---|
| Phase | 1.1-A (authentication and session security); corrected in Phase 1.1-B Package A (REV-020 … REV-025, see `19`) |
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
| Normal use afterwards | Unchanged. Access tokens are refreshed silently; the selected tenant is kept across refresh and 2FA. |
| Tenant switch (Phase 1.1-B, REV-022) | The switch starts a **new session** for the target tenant; the previous tenant session's access and refresh tokens stop working at once. Other open tabs of the same browser **reload** so that no page keeps showing or acting on the previous tenant's data (unsaved input in those tabs can be lost). A request started in the previous tenant is never re-sent in the new one (REV-021). |
| Sign-out or sign-in as another user in one tab | Other tabs go to the login page (sign-out) or reload (other user). |
| Two devices or browsers (Option A) | Only **one** session per user. Signing in on device B ends device A's session **immediately**. Before this change device A was signed out at its next refresh, within one access-token lifetime. Tabs of one browser share a session and are not affected. |
| Password change | Every other session ends; the device that changed the password stays signed in (the server returns a fresh session). |
| Password reset, logout, deactivation, deletion | The session ends immediately (refresh and access tokens). A logout ends only the session that sent it: a delayed logout from an older session never ends a newer login (REV-024). |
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

## 5. Rollback (never to the vulnerable path, REV-016; boundary corrected by REV-025)

**Rollback boundary.** A build is a safe rollback target only if it contains the **complete approved authentication remediation**: Phase 1.1-A **and** the Phase 1.1-B Package A corrections (REV-020 … REV-024), and has passed independent review. An individual commit of this work (for example the first refresh-token fix) is **not** a rollback target: intermediate commits fix some session races but not others (tenant-switch session, 2FA consumption, session-scoped logout, request replay across tenants).

**No safe rollback target exists today.** No build containing the complete remediation has been reviewed and released. Until one has, the only allowed responses to a problem after deployment are **roll-forward** (a fix on top of the complete remediation) or **maintenance mode**.

| Problem | Allowed action | Not allowed |
|---|---|---|
| Server refuses to start (configuration) | Correct the secret(s) and restart | Removing or weakening the check; adding a bypass flag; reintroducing defaults |
| Functional defect in the new authentication code | **Roll forward** with a fix on top of the complete remediation. Once a reviewed release containing the complete remediation exists, rolling back **to that release** is also allowed | Redeploying any build that lacks part of the approved remediation (any pre-1.1-A build, or any intermediate commit of Phase 1.1-A/1.1-B) |
| No safe build is available | Maintenance mode (take the service offline) until a fix is deployed | Running an older or intermediate build "temporarily" |

There is **no runtime switch** that reopens an old session path. A rollback to a build without the complete remediation would reopen known session vulnerabilities (in the worst case, a Critical one that lets one user obtain another user's session). It needs the same explicit security sign-off as any decision to ship a known Critical finding. This document does not provide such a path.

A rollback between two reviewed releases that both contain the complete remediation is safe: the token format and the stored credential format are the same.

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
- [ ] After a switch, a second tab of the same browser reloads into the new tenant; the previous tenant session is no longer accepted.
- [ ] Logout in one tab sends the other tabs to `/login`; a new sign-in in one tab is not ended by a logout sent earlier from an old tab.
- [ ] 2FA: a code can be used once; after five wrong codes the challenge is closed; "resend" is refused after several requests in a short time.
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
- **Rate limiting (Phase 1.1-B, REV-023).** Abuse of login and 2FA is limited per account (login lockout after `MAX_LOGIN_ATTEMPTS`; five code checks per 2FA login, not reset by "resend"; at most five 2FA challenges per account in 15 minutes). The per-IP limit is the existing global throttler only (100 requests/min per route and client address, in-memory, per server instance). It is **not** distributed across instances, and its client address is `req.ip` without a configured trusted proxy, so behind the platform load balancer it may count all users as one client. Endpoint-specific per-IP limits were deliberately **not** tightened for that reason: with an unverified proxy configuration a tight limit could lock every user out. Verifying the proxy configuration (`trust proxy`) and a shared rate-limit store is a deployment item (`08`, BD-44).
- **Unscoped legacy sessions.** A user whose agency was never assigned to a tenant receives a session without a tenant (as before). It is recorded in the audit log (`LOGIN`, `scope: unscoped-legacy-agency`) and ends as soon as the agency gets a tenant (no silent re-scoping). Whether such sessions should be refused altogether is a business decision (`08`, BD-45).

A per-session table (Option B in `14`) would remove the first three limitations. It needs a schema change and a separate authorization.

## 9. Phase 1.1-B Package B: document security deployment notes

Package B (document security, `20`) does not change authentication, tokens or the session format. The procedures in §1–§8 are unchanged. Package B adds the following deployment items. As with the rest of this document, **nothing was executed against production**.

### 9.1 Release blocker: SEC-16 (private storage)

Unauthenticated file paths still exist:
- `main.ts` serves local `/uploads` with `express.static`;
- Spaces objects are `public-read`.

The authorised `GET /documents/:id/file` path now enforces the document policy, but these paths bypass it for anyone who knows or guesses a file URL. **A production release that relies on document confidentiality is blocked until SEC-16 is resolved** (`04` §7, `20` §6). Resolving it is a storage-model change that needs a separate authorisation:
1. a private bucket and object ACLs;
2. removing or authenticating the static route;
3. the frontend using the authorised proxy or signed URLs;
4. a migration plan for existing links.

### 9.2 Configuration

| Variable | Purpose | Default |
|---|---|---|
| `STORAGE_LEGACY_PUBLIC_URLS` (optional, **new**) | Comma-separated list of **additional** public base URLs whose objects may be read by key through the configured S3 client. Use it when historical rows reference an older bucket or CDN host. Without it, such files answer 404 `DOCUMENT.FILE_UNAVAILABLE` | none (only `DO_SPACES_PUBLIC_URL`) |
| `DOCUMENT_READ_MAX_BYTES` (optional, **new**) | Upper size limit for one document read (preview, download, bulk) | 52428800 (50 MiB) |
| `DOCUMENT_READ_TIMEOUT_MS` (optional, **new**) | Timeout for one remote object read | 20000 |

**Pre-deployment check (read-only, on a replica).** List the distinct remote bases stored in `documents."fileUrl"` (`20` §6). Every base that must remain readable must equal `DO_SPACES_PUBLIC_URL` or be listed in `STORAGE_LEGACY_PUBLIC_URLS`. Bases that are not approved are not fetched; that is the intended SSRF protection.

### 9.3 Data visibility

Documents whose stored tenant disagrees with their owner, whose owner is missing, or that are NULL-tenant become invisible to tenant users (fail closed; platform administrators still reach them by id).

Before release, the product owner should authorise a **read-only** run of `scripts/saas/document-tenant-inconsistency-report.ts` on a replica, executed by operations, to size the effect. The reviewed remediation (BD-09) follows `20` §5. **No production data change is part of this phase.**

### 9.4 Rollback

Package B has no schema change and no data migration, so a code rollback is mechanically possible. It is **not** a safe security rollback, however. Any build without Package B reopens these Critical and High findings: SEC-02 (mass-assignment, server-side file read, SSRF), SEC-05 and SEC-14. The rule of §5 therefore applies unchanged:
- the only safe targets are reviewed releases that contain the complete remediation (Phase 1.1-A, Package A and Package B);
- otherwise roll forward, or use maintenance mode.

Two runtime levers are allowed:
- **`STORAGE_LEGACY_PUBLIC_URLS`.** Adding a missing legacy base is a safe forward fix for historical files that become unreadable.
- **New error codes.** These are translated in all six languages. An older frontend shows the backend's English message for them.

## 10. Phase 1.3 deployment notes (not authorised; for the future release of this branch)

**No schema change, no migration, no new environment variable, no dependency change.** Rollback is a redeploy of the previous build; nothing has to be reverted in the database.

Behaviour changes that users, support and integrations will notice:

| Area | Change | Who notices | Mitigation / communication |
|---|---|---|---|
| Notifications | Recipients are members of the subject's tenant with the right tenant role and permission; no more cross-tenant copies; platform staff get only platform events (BD-08 pending) | HQ staff who used to receive every tenant's document notifications | Communicate before release; BD-08 decides whether HQ needs a digest |
| Notification preferences | Unknown or ill-typed keys → 400 `NOTIFICATION.PREFERENCE_INVALID` | Custom API clients | The UI's GET → PUT round trip is accepted |
| Reports | Every table restricted to the session tenant; rows whose tenant cannot be resolved (NULL / drifted, BD-09) disappear from tenant reports; a tenant user without a selected tenant gets 403 `REPORT.TENANT_REQUIRED` | Report users on legacy data | Run the BD-09 dry run first to know the volume |
| Aggregate views | Multi-tenant users see only tenants where their tenant role allows the action; unsupported aggregate views return 400 `TENANT.AGGREGATE_NOT_SUPPORTED` | Multi-tenant users | — |
| Attendance | Impossible dates 400; a bulk run with one invalid date or foreign employee writes nothing; export refuses a foreign company profile | Attendance clerks, scripts | Error texts localized in 6 languages |
| Audit logs | Tenant System Admins see only their session tenant's rows; NULL-stamped rows only for platform | Tenant admins | — |
| Platform staff | Level per operation: SUPPORT can run reports and bulk downloads; approvals, restore and state-changing GETs need OPERATOR | Support staff | Check PlatformAdmin levels before release |
| Updates via API | Unknown / protected fields in employee, settings, work-permit, visa and company-profile updates are dropped or refused | Custom API clients | — |

**Smoke checks after a future deployment (read-only where possible):** one tenant user opens notifications, runs a saved report, exports attendance with the own company profile, lists audit logs; one platform SUPPORT user runs a report preview; the security suite has already proven the refusals on the fixture.
