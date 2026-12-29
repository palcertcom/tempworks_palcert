# 93 — BD-02 / BD-44 Operational Configuration Assessment (Phase 7B items 1, 8, 9)

**Status:** BLOCKED. No authorized read-only access to the application platform (deployment, specification, environment-variable **names / presence**) was available (`89` §2). Nothing was inspected or changed:
- no environment variable, setting or service was read, changed or restarted;
- no secret value was requested or seen.

BD-02 and BD-44 stay **pending** decisions (`87` §4). An operational finding would not close them; it would only inform them.

## 1. What was observed

Nothing.

## 2. BD-02 — authentication configuration assertions (item 8)

Each assertion is reported as **present / absent / distinct / valid**. Values are never reported; fingerprints are compared instead.

| # | Assertion | Expected (code) | Source |
|---|---|---|---|
| C-01 | `NODE_ENV` | `production` | startup safety (L-1) |
| C-02 | `JWT_SECRET`, `JWT_REFRESH_SECRET`, `JWT_REFRESH_DIGEST_SECRET`, `FINANCE_PREVIEW_SECRET` | present; long enough for the startup validation; **pairwise distinct** | `src/auth/auth-config.ts` (the server refuses to start otherwise) |
| C-03 | `JWT_REFRESH_EXPIRES_IN` | absent (default `7d`) or a valid duration | `auth-config.ts` |
| C-04 | `TENANT_LOGIN_REQUIRED` | the decided value (pending BD-02) | `auth.controller.ts` |
| C-05 | `TENANT_SAFE_REPORTS_ENABLED`, `TENANT_PRISMA_PILOT_ENABLED` / `TENANT_PRISMA_PILOT_MODULES` | the decided values (pending BD-02); the security suite runs with the pilot flags absent | `08` |
| C-06 | `PLATFORM_ADMIN_HTTP_ENABLED`, `AUDIT_LOG_GLOBAL_READ_ENABLED` | the decided values | platform-admin and audit modules |
| C-07 | `UPLOAD_STORAGE_DRIVER` and the `DO_SPACES_*` set | the private storage driver configured; `STORAGE_LEGACY_PUBLIC_URLS` per the SEC-16 conversion plan | SEC-16 (`24` – `26`) |
| C-08 | `BACKUP_*`, `PG_BIN_PATH` | backups configured; client tools of the server's major version | `70` |
| C-09 | `RECAPTCHA_SECRET_KEY`, `RESEND_API_KEY` / `SMTP_FROM` | presence only; **no e-mail is sent** during the assessment | public application, notifications |

## 3. BD-44 — throttling and proxy topology (item 9)

| # | Question (description only) | Why it matters |
|---|---|---|
| T-01 | The load-balancer / proxy chain in front of the service (App Platform ingress, any CDN or WAF) | the correct `trust proxy` setting for client IPs |
| T-02 | The `trust proxy` value of the running service | Express defaults to none: every client then shares the ingress IP for throttling |
| T-03 | The number of instances (horizontal scaling) | the throttler store is **in memory** (`ThrottlerModule.forRoot([{ ttl: 60000, limit: 100 }])`): limits are per instance |
| T-04 | Whether a shared store (Redis or similar) exists | needed for consistent limits across instances (BD-44 proposal) |

**No stress, load, exploit or penetration test** is part of 7B. Throttling behaviour is not probed against production.

## 4. Deployed revision (item 1)

**Method:** read the image tag / digest of the active App Platform deployment, or a version field of `GET /api/health` if one is exposed, with viewer access.

**Comparison:** the expected release revision is the engineering HEAD of `94` §5. The main branch is not the release revision: PR #1 is unmerged.

## 5. Proposals (not executed)

- **P-93-1.** Give the operator viewer access to the App Platform app, so C-01 – C-09 and T-01 – T-03 can be answered (names and presence only).
- **P-93-2.** After BD-44 is decided, configure `trust proxy` to the verified chain and a shared throttler store. This is a separate change authorization, after Phase 7C.
