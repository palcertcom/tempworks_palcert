# Phase 7B — configuration assertion checklist (items 8 and 9)

Source: doc 93 §2 – §3. **BD-02 and BD-44 remain pending decisions.** A result here informs them. It does not close them, and the
toolkit changes no configuration.

How each assertion is answered:

- **A (automatic):** from the provider app-spec export (`raw/provider/app.json`, reduced by `assess-provider.mjs`).
- **M (manual):** an attestation in `operator-input.json`.

Values are recorded only for the non-secret names in `VALUE_ALLOWLIST` (`assess-provider.mjs`). For secrets, only *present* and the
storage type are recorded.

## Item 8 — BD-02 authentication configuration

| # | Assertion | Expected | How | VERIFIED when | FINDING when |
|---|---|---|---|---|---|
| C-01 | `NODE_ENV` | `production` | A | value is `production` | any other value |
| C-02 | `JWT_SECRET`, `JWT_REFRESH_SECRET`, `JWT_REFRESH_DIGEST_SECRET`, `FINANCE_PREVIEW_SECRET` | present, encrypted (type SECRET), long enough, pairwise distinct | A (presence, type) + M `config.C02_secretsDistinctAndLongEnough` | all four present as SECRET and the attestation is `true` | one is missing, one is stored as a plain (GENERAL) variable, or the attestation is `false` |
| C-03 | `JWT_REFRESH_EXPIRES_IN` | absent (default `7d`) or a valid duration | A | absent or valid | invalid |
| C-04 | `TENANT_LOGIN_REQUIRED` | the decided value (BD-02 pending) | A (value recorded) + M `config.C04_decided` | the attestation is `true` | — (stays BLOCKED until decided) |
| C-05 | `TENANT_SAFE_REPORTS_ENABLED`, `TENANT_PRISMA_PILOT_ENABLED`, `TENANT_PRISMA_PILOT_MODULES` | the decided values | A + M `config.C05_decided` | attestation `true` | — |
| C-06 | `PLATFORM_ADMIN_HTTP_ENABLED`, `AUDIT_LOG_GLOBAL_READ_ENABLED` | the decided values | A + M `config.C06_decided` | attestation `true` | — |
| C-07 | `UPLOAD_STORAGE_DRIVER` + `DO_SPACES_*` | private object storage configured | A | driver is S3 / Spaces and the access key is present | another driver (for example local disk) |
| C-08 | `BACKUP_*`, `PG_BIN_PATH` | backups configured | A | a backup engine or backup key is configured | neither |
| C-09 | `RECAPTCHA_SECRET_KEY`, `RESEND_API_KEY` / `SMTP_FROM` | presence only | A | a mail transport is configured | none |
| FE-01 | frontend (static site) build-time variable names | no secret-looking name | A | no name matches SECRET / TOKEN / API_KEY / PASSWORD / … | a secret-looking name (its value is in every browser) |

**C-02 procedure (M).** Compare the four values only where they are already shown to you: the provider console's reveal dialog, or
with the person who set them. Check that each is at least as long as the startup validation requires (`src/auth/auth-config.ts`),
and that no two are equal.

- **Never** copy a value into a file, a note, the clipboard history, a screenshot, a chat or this toolkit.
- If that is not possible, leave `null`. C-02 then stays `BLOCKED`, which is an honest result.
- **No** e-mail is sent, and no login or token is tried against production, to test any of this.

## Item 9 — BD-44 throttling and proxy topology (description only)

| # | Question | operator-input.json | Why it matters |
|---|---|---|---|
| T-01 | The proxy / load-balancer chain in front of the API (App Platform ingress, a CDN or WAF) | `topology.T01_proxyChain` (short description, no host names) | it decides the correct `trust proxy` setting |
| T-02 | The `trust proxy` value of the running service | `topology.T02_trustProxy` (`none` if not configured: the code default) | without it, every client shares the ingress IP for throttling |
| T-03 | The number of API instances | `topology.T03_instances`; also read from `app.json` | the throttler store is in memory: limits apply per instance |
| T-04 | Whether a shared throttling store (Redis or similar) exists | `topology.T04_sharedThrottleStore` (`true` / `false`) | needed for consistent limits across instances |

**Rules for item 9:**

- More than one instance without a shared store is a **FINDING**.
- A proxy chain with `trust proxy` = none is a **FINDING**.
- An unanswered question leaves the item **BLOCKED**.
- **No stress, load or throttling test** is run against production.
