# 11 — Dependency Security Triage (REV-005)

| Item | Value |
|---|---|
| Commit | `63527e88f8b4b93c02cddeb78912b69be2028526` (lockfiles unchanged in Phase 1.0) |
| Tool | `npm audit --json` (full tree) and `npm audit --omit=dev --json` (runtime tree), in the repository root and in `backend/` |
| Changes made | **None.** No package was added, removed, upgraded or pinned. This document is a register only. |
| Decision owner | Product owner (BD-14: separate, approved dependency-maintenance item) |

## 1. Totals

| Package set | Tree | Critical | High | Moderate | Low | Total |
|---|---|---|---|---|---|---|
| Root (frontend) | full | 1 | 8 | 2 | 1 | 12 |
| Root (frontend) | runtime (`--omit=dev`) | 0 | 2 | 1 | 0 | 3 |
| `backend/` | full | 2 | 32 | 22 | 4 | 60 |
| `backend/` | runtime (`--omit=dev`) | 2 | 27 | 13 | 1 | 43 |

The runtime figures equal the Phase 0 baseline (`04` §4.2, `07` §5). The full-tree figures add the dev-only entries that Phase 0 did not list.

## 2. Method and column meanings

- **Direct / transitive:** whether the package is declared in that `package.json`. "Transitive" entries are often listed by `npm audit` only because a vulnerable child lies beneath them (the "via" column).
- **Runtime / dev:** "runtime" = present in the `--omit=dev` tree, so it ships in the production image (backend) or may reach the browser bundle (root). "dev-only" = absent from that tree.
- **Fix:**
  - "in range" means `npm audit` reports a fix within the declared semver range.
  - "major" names the version a fix needs, which is a breaking upgrade.
  - Neither was applied.
- **Exposure assessment:** whether an external request can reach the vulnerable code in **this** application. It is based on code search at the baseline commit; the references are given in the column. "Not request-reachable" means the code runs only at build, migration or tooling time.
- **Advisories:** the column lists the advisory ids captured for each package; `npm audit --json` gives the complete list.

Reproduce:

```bash
npm audit --json > /tmp/audit-root-all.json
```

```bash
npm audit --omit=dev --json > /tmp/audit-root-prod.json
```

```bash
cd backend && npm audit --json > /tmp/audit-be-all.json
```

```bash
cd backend && npm audit --omit=dev --json > /tmp/audit-be-prod.json
```

## 3. Register

### 3.1 Backend (`backend/`)

| # | Severity | Package | Direct / transitive | Runtime / dev | Advisory (or vulnerable child) | Fix (`npm audit`) | Exposure assessment |
|---|---|---|---|---|---|---|---|
| B1 | critical | `cross-spawn` | transitive | runtime | GHSA-ghv9-86vm-4v8m, GHSA-m6qr-m48x-3xhh | in range | Not exposed. Windows-only (batch files); production runs in a Linux container. |
| B2 | critical | `proxy-addr` | transitive | runtime | GHSA-jqcg-44mw-7w3h | in range | Not exposed today. The advisory needs a configured `trust proxy` subnet; `main.ts` sets none. Re-check if `trust proxy` is ever enabled (BD-02). |
| B3 | high | `@chevrotain/cst-dts-gen` | transitive | runtime | via `@chevrotain/gast`, `lodash` | in range | Not request-reachable. Prisma schema tooling (via `prisma` → `@mrleebo/prisma-ast`), not used by the served app. |
| B4 | high | `@chevrotain/gast` | transitive | runtime | via `lodash` | in range | Not request-reachable (Prisma tooling, as above). |
| B5 | high | `@hono/node-server` | transitive | runtime | GHSA-wc8c-qw6v-h7f6, GHSA-92pp-h63 | in range | Not exposed. Pulled in by `@prisma/dev` (local Prisma dev server); never started by the application. |
| B6 | high | `@mrleebo/prisma-ast` | transitive | runtime | via `chevrotain` | in range | Not request-reachable (Prisma tooling). |
| B7 | high | `@nestjs/config` | direct | runtime | via `lodash` | major: `@nestjs/config@12.1.1` | Indirect (lodash). Configuration loading from the process environment; no attacker-controlled templates. |
| B8 | high | `@nestjs/platform-express` | direct | runtime | via `@nestjs/core`, `body-parser`, `multer` | major: `@nestjs/platform-express@12.6.3` | **Exposed** through its children `multer` and `body-parser` (below). Fix needs a major upgrade. |
| B9 | high | `@nestjs/swagger` | direct | runtime | via `@nestjs/core`, `js-yaml`, `lodash` | major: `@nestjs/swagger@12.1.3` | **Reachable surface**: Swagger UI is mounted at `/api/docs` in production (`main.ts:729-732`). The vulnerable children (`js-yaml`, `lodash`) process the app's own spec, not request input. |
| B10 | high | `@prisma/config` | transitive | runtime | via `deepmerge-ts`, `effect` | in range | Not request-reachable (Prisma CLI configuration). |
| B11 | high | `@prisma/dev` | transitive | runtime | via `@hono/node-server`, `@mrleebo/prisma-ast`, `hono`, `valibot` | in range | Not exposed (local dev server, not started). |
| B12 | high | `adm-zip` | direct | runtime | GHSA-xcpc-8h2w-3j85, GHSA-vwc7-r8mq-g2x9 | major: `adm-zip@0.6.1` | Low. Used only to **create** the bulk-download ZIP (`documents.service.ts:1489`); no extraction of uploaded archives, so the extraction/symlink advisories are not reachable. Memory-allocation advisory concerns crafted input ZIPs (not read). |
| B13 | high | `body-parser` | transitive | runtime | GHSA-v422-hmwv-36x6 | major: `@nestjs/platform-express@12.6.3` | Low. The 'invalid limit disables size enforcement' advisory needs a misconfigured `limit`; the app sets none (defaults apply). Kept on the list because it parses every request body. |
| B14 | high | `brace-expansion` | transitive | runtime | GHSA-f886-m6hf-6m8v | in range | Not request-reachable (glob patterns are not user input). |
| B15 | high | `chevrotain` | transitive | runtime | via `@chevrotain/cst-dts-gen`, `@chevrotain/gast`, `lodash` | in range | Not request-reachable (Prisma tooling). |
| B16 | high | `compression` | direct | runtime | GHSA-vc2v-76pw-4v95 | in range | Not exposed. Declared dependency but not imported anywhere in `backend/src` (dead dependency). |
| B17 | high | `deepmerge-ts` | transitive | runtime | GHSA-ggr8-5vv4-36mx | in range | Not request-reachable (Prisma config). |
| B18 | high | `defu` | transitive | runtime | GHSA-737v-mqg7-c878 | in range | Not request-reachable (Prisma config). |
| B19 | high | `effect` | transitive | runtime | GHSA-38f7-945m-qr2g, GHSA-7589-6fvf-x4pw | in range | Not request-reachable (Prisma config). |
| B20 | high | `hono` | transitive | runtime | GHSA-9r54-q6cx-xmh5, GHSA-6wqw-2p9w-4vw4 | in range | Not exposed (via `@prisma/dev`). |
| B21 | high | `js-yaml` | transitive | runtime | GHSA-mh29-5h37-fv8m, GHSA-h67p-54hq-rp68 | major: `@nestjs/swagger@12.1.3` | Low. Via `@nestjs/swagger`; parses no request input. |
| B22 | high | `lodash` | transitive | runtime | GHSA-r5fr-rjxr-66jc, GHSA-xxjr-mmjv-4gpg | major: `@nestjs/swagger@12.1.3` | Low. Via `@nestjs/config`/`@nestjs/swagger`/chevrotain; `_.template` is not called with external input. |
| B23 | high | `multer` | direct | runtime | GHSA-xf7r-hgr6-v32p, GHSA-v52c-386h-88mc | major: `multer@2.5.0` | **Exposed (DoS).** Handles every upload route, including the **unauthenticated** `POST /documents/public/upload` (SEC-15). Fix needs a major upgrade. |
| B24 | high | `mysql2` | transitive | runtime | GHSA-3f6p-5ww8-9rcr, GHSA-rgwj-5xj2-c3m3 | in range | Not exposed (via `@prisma/dev`; the app uses PostgreSQL). |
| B25 | high | `nanoid` | transitive | runtime | GHSA-28wg-ghj8-5hjv, GHSA-xwg4-73v4-xw9w | in range | Not request-reachable (no attacker-controlled size argument). |
| B26 | high | `nodemailer` | direct | runtime | GHSA-vvjj-xcjg-gr5g, GHSA-268h-hp4c-crq3 | major: `nodemailer@10.6.3` | Not exposed. Declared dependency but not imported anywhere in `backend/src` (mail goes through `resend`). |
| B27 | high | `path-to-regexp` | transitive | runtime | GHSA-37ch-88jc-xwx2, GHSA-j3q9-mxjg-w52f | in range | **Potentially exposed (ReDoS)** through Express routing; depends on route shapes with several parameters in one segment. Needs a route review in the maintenance item. |
| B28 | high | `prisma` | direct | runtime | via `@prisma/config`, `@prisma/dev`, `mysql2` | in range | Runtime **in the container** (`migrate deploy` at start-up) but not request-reachable; children above. |
| B29 | high | `tmp` | transitive | runtime | GHSA-52f5-9888-hmc6, GHSA-ph9p-34f9-6g65 | in range | Not request-reachable (temporary paths are not user input). |
| B30 | high | `@faker-js/faker` | direct | dev-only | GHSA-qxc2-j82w-r537 | in range | Dev-only (seed and test data). |
| B31 | high | `@nestjs/cli` | direct | dev-only | via `@angular-devkit/core`, `@angular-devkit/schematics`, `@angular-devkit/schematics-cli`, `@nestjs/schematics` | in range | Dev-only (build tooling). |
| B32 | high | `browserslist` | transitive | dev-only | GHSA-c83g-rgw3-j3cx, GHSA-73wf-gq98-2v4g | in range | Dev-only. |
| B33 | high | `glob` | transitive | dev-only | GHSA-5j98-mcp5-4vw2, GHSA-3g3m-2fjr-6pw4 | in range | Dev-only. |
| B34 | high | `picomatch` | transitive | dev-only | GHSA-3v7f-55p6-f55p | major: `@nestjs/schematics@12.0.17` | Dev-only. |
| B35 | moderate | `@nestjs/common` | direct | runtime | via `file-type` | in range | Indirect (`file-type`); the app does not use `FileTypeValidator`/`ParseFilePipe`, so `file-type` does not parse uploads. |
| B36 | moderate | `@nestjs/core` | direct | runtime | GHSA-36xv-jgw5-4q75 | major: `@nestjs/core@12.6.3` | **Needs review.** Framework core on every request; the advisory (output neutralisation) must be assessed against how the app renders errors. Fix needs a major upgrade. |
| B37 | moderate | `@nestjs/schedule` | direct | runtime | via `@nestjs/core`, `uuid` | major: `@nestjs/schedule@12.0.4` | Indirect (`uuid`); no request input. |
| B38 | moderate | `@nestjs/throttler` | direct | runtime | via `@nestjs/core` | major: `@nestjs/throttler@6.8.0` | Indirect (`@nestjs/core`). |
| B39 | moderate | `exceljs` | direct | runtime | via `uuid` | major: `exceljs@3.4.0` | Indirect (`uuid`); export only. |
| B40 | moderate | `fast-xml-parser` | transitive | runtime | GHSA-474x-hrwr-fgx4, GHSA-7cfw-w2rf-f3jc | in range | Low. Via `@aws-sdk` (Spaces storage); parses responses from the storage provider, not user input. |
| B41 | moderate | `fflate` | transitive | runtime | GHSA-px8p-9vwx-vf98 | in range | Not request-reachable (no ZIP64 parsing of user input). |
| B42 | moderate | `file-type` | transitive | runtime | GHSA-5v7r-6r5c-r473, GHSA-j47w-4g3g-c36v | in range | Not reachable (see `@nestjs/common`). |
| B43 | moderate | `qs` | transitive | runtime | GHSA-q8mj-m7cp-5q26 | in range | Low. The advisory concerns `qs.stringify`; Express uses `qs.parse` for query strings. |
| B44 | moderate | `resend` | direct | runtime | via `svix` | in range | Indirect (`svix` → `uuid`). |
| B45 | moderate | `svix` | transitive | runtime | via `uuid` | in range | Indirect (`uuid`). |
| B46 | moderate | `uuid` | direct | runtime | GHSA-w5hq-g745-h8pq | major: `uuid@14.0.3` | Not exposed. The app calls only `v4()`; the advisory concerns v3/v5/v6 with a caller-supplied buffer. |
| B47 | moderate | `valibot` | transitive | runtime | GHSA-5qjj-4xww-7phc | in range | Not request-reachable (Prisma tooling). |
| B48 | moderate | `@angular-devkit/core` | transitive | dev-only | via `ajv`, `picomatch` | major: `@nestjs/schematics@12.0.17` | Dev-only. |
| B49 | moderate | `@angular-devkit/schematics` | transitive | dev-only | via `@angular-devkit/core` | in range | Dev-only. |
| B50 | moderate | `@angular-devkit/schematics-cli` | transitive | dev-only | via `@angular-devkit/core`, `@angular-devkit/schematics`, `inquirer` | in range | Dev-only. |
| B51 | moderate | `@nestjs/schematics` | direct | dev-only | via `@angular-devkit/core`, `@angular-devkit/schematics` | major: `@nestjs/schematics@12.0.17` | Dev-only. |
| B52 | moderate | `@nestjs/testing` | direct | dev-only | via `@nestjs/core`, `@nestjs/platform-express` | major: `@nestjs/testing@12.6.3` | Dev-only. |
| B53 | moderate | `ajv` | transitive | dev-only | GHSA-2g4f-4pwh-qvx6 | major: `@nestjs/schematics@12.0.17` | Dev-only. |
| B54 | moderate | `baseline-browser-mapping` | transitive | dev-only | GHSA-w5vr-8v7q-w6rv | in range | Dev-only. |
| B55 | moderate | `minimatch` | transitive | dev-only | GHSA-g3hv-75wg-m249, GHSA-c859-jr93-m5j4 | in range | Dev-only. |
| B56 | moderate | `terser` | transitive | dev-only | GHSA-6jpm-p5cq-9q44 | in range | Dev-only. |
| B57 | low | `@aws-sdk/xml-builder` | transitive | runtime | via `fast-xml-parser` | in range | Indirect (`fast-xml-parser`). |
| B58 | low | `external-editor` | transitive | dev-only | via `tmp` | in range | Dev-only. |
| B59 | low | `inquirer` | transitive | dev-only | via `external-editor` | in range | Dev-only. |
| B60 | low | `webpack` | transitive | dev-only | GHSA-8fgc-7cc6-rx7x, GHSA-38r7-794h-5758 | in range | Dev-only. |

### 3.2 Frontend (repository root)

| # | Severity | Package | Direct / transitive | Runtime / dev | Advisory (or vulnerable child) | Fix (`npm audit`) | Exposure assessment |
|---|---|---|---|---|---|---|---|
| R1 | critical | `tar` | transitive | dev-only | GHSA-vmf3-w455-68vh | in range | Dev-only (tooling); not shipped to the browser. |
| R2 | high | `lodash` | transitive | runtime | GHSA-r5fr-rjxr-66jc, GHSA-f23m-r3pf-42rh | in range | Shipped to the browser (via `recharts`); `_.template` is not called with external input. Low. |
| R3 | high | `react-router` | direct | runtime | GHSA-49rj-9fvp-4h2h | `react-router@7.18.7` | Not exposed. The turbo-stream deserialisation advisory needs server rendering / data-router server responses; the app is a client-side SPA (`createBrowserRouter`, `src/app/routes.ts`). |
| R4 | high | `browserslist` | transitive | dev-only | GHSA-c83g-rgw3-j3cx, GHSA-73wf-gq98-2v4g | in range | Dev-only. |
| R5 | high | `nanoid` | transitive | dev-only | GHSA-28wg-ghj8-5hjv, GHSA-2v37-7h3g-55p8 | in range | Dev-only. |
| R6 | high | `picomatch` | transitive | dev-only | GHSA-3v7f-55p6-f55p, GHSA-c2c7-rcm5-vvqj | in range | Dev-only. |
| R7 | high | `postcss` | transitive | dev-only | GHSA-qx2v-qp2m-jg93, GHSA-6g55-p6wh-862q | in range | Dev-only (build). |
| R8 | high | `source-map-js` | transitive | dev-only | GHSA-68fv-2mgg-jv7q | in range | Dev-only. |
| R9 | high | `vite` | direct | dev-only | GHSA-g4jq-h2w9-997c, GHSA-jqfw-vq24-v9c3 | `vite@6.4.6` | Dev-only (dev server; production serves the built bundle). |
| R10 | moderate | `i18next` | direct | runtime | GHSA-6jcc-5g8w-32mx | in range | Low. Shipped to the browser; resources are static bundle files, not user input. |
| R11 | moderate | `baseline-browser-mapping` | transitive | dev-only | GHSA-w5vr-8v7q-w6rv | in range | Dev-only. |
| R12 | low | `@babel/core` | transitive | dev-only | GHSA-4x5r-pxfx-6jf8 | in range | Dev-only. |

## 4. Exposure summary

| Group | Packages | Assessment |
|---|---|---|
| **Exposed to request input** | `multer` (B, via `@nestjs/platform-express`), `path-to-regexp` (route-dependent), `@nestjs/core` (needs review) | `multer` handles all uploads, including the unauthenticated public upload (SEC-15). These three are the only candidates for priority treatment. All need **major** framework upgrades (`@nestjs/*` 10 → 12, `multer` 1 → 2). |
| Reachable surface, input not attacker-controlled | `@nestjs/swagger` (`/api/docs` is public in production), `body-parser` (defaults only), `qs`, `fast-xml-parser`, `adm-zip` (creation only) | Low. Whether Swagger UI should be served in production is a separate product decision (it publishes the full API description). |
| Not exposed (code present but unused or platform-specific) | `cross-spawn` (Windows), `proxy-addr` (no `trust proxy`), `compression` and `nodemailer` (declared, never imported), `uuid` (v4 only), `file-type` (no file-type validation) | `compression` and `nodemailer` are dead dependencies; removing them is a dependency change and needs approval. |
| Runtime in the container but not request-reachable | `prisma` CLI and its tooling chain (`@prisma/dev` → `hono`, `@hono/node-server`, `mysql2`; `@prisma/config` → `effect`, `defu`, `deepmerge-ts`; `@mrleebo/prisma-ast` → `chevrotain`, `lodash`) | Used for `migrate deploy` at start-up; the Prisma dev server is never started |
| Frontend runtime | `lodash` (via `recharts`), `i18next`, `react-router` | Low / not exposed: no `_.template` with external input; static i18n resources; SPA without server rendering |
| Dev-only | All 26 dev-only entries (17 backend, 9 root) | Not shipped |

## 5. Recommendation (proposal; requires product-owner approval under BD-14)

1. Keep dependency work **out** of the security fix slices of Phase 1.1, so that each fix can be reviewed in isolation and the baseline suite measures only the code change.
2. Open a separate maintenance item, in this order:
   - (a) assess `multer` DoS with a production-shaped upload test before and after the `@nestjs/platform-express`/`multer` major upgrade;
   - (b) review Express routes for multi-parameter segments (`path-to-regexp`);
   - (c) review the `@nestjs/core` advisory against the app's error rendering;
   - (d) decide whether Swagger UI is served in production;
   - (e) remove the dead `compression` and `nodemailer` dependencies.
3. Re-run this triage (same commands) and the Phase 1.0 suite after any dependency change. The suite's result must be unchanged.
4. Re-check `proxy-addr` the moment a `trust proxy` setting is introduced (BD-02 asks whether one exists at the platform level).

## 6. Phase 1.3 re-triage (Section 5 of the Phase 1.3 authorization)

**Tooling and result.** The same four `npm audit` commands (§2) were re-run on the Phase 1.3 branch with the existing lockfiles:

| Package set | Tree | Critical | High | Moderate | Low | Total | Change vs §1 |
|---|---|---|---|---|---|---|---|
| Root (frontend) | full | 1 | 8 | 2 | 1 | 12 | none |
| Root (frontend) | runtime | 0 | 2 | 1 | 0 | 3 | none |
| `backend/` | full | 2 | 32 | 22 | 4 | 60 | none |
| `backend/` | runtime | 2 | 27 | 13 | 1 | 43 | none |

No package was added, removed or upgraded in Phases 1.0 – 1.3; the lockfiles are those of the baseline.

**Reachability re-check of the request-exposed group (§4):**

| Package | Installed (path) | Advisories (summary) | Reachability in this application | Minimal fix | Decision |
|---|---|---|---|---|---|
| `multer` | 2.0.2 under `@nestjs/platform-express` (used by every `FileInterceptor`); 1.4.5-lts.2 direct (only `memoryStorage` is imported) | 9 DoS / resource advisories (< 2.1 … < 2.5), incl. a file-size bypass that needs an **async** `fileFilter` | Reachable: all uploads, including the public application upload (SEC-15, now behind an HMAC capability, which limits who can reach it). The application's `fileFilter` is synchronous, so the size-limit bypass (GHSA-qvfw-j98x-7q72) does not apply; the DoS advisories do | Within the 2.x line: 2.0.2 → ≥ 2.5.0 for the nested copy needs either `@nestjs/platform-express` 11/12 (major framework upgrade) or an npm `overrides` entry; the direct 1.x copy needs 1 → 2 (major) | **Not changed.** An override of a version pinned by the framework is a dependency-maintenance change under BD-14 (open). It is the **first** recommended item of that maintenance PR, with the upload tests of `13`, `21`, `25` as its regression gate |
| `path-to-regexp` | 0.1.12 (Express 4 router), 3.3.0 (Nest) | ReDoS for routes with multiple parameters in one segment | No controller route uses two parameters in one segment (route review: no `:a-:b` / `:a.:b` patterns) | Express / Nest major | Not changed; exposure low |
| `body-parser` | 1.20.4 | DoS with an invalid `limit` value | The application sets no custom `limit` | `@nestjs/platform-express` major | Not changed; not reachable |
| `proxy-addr` (critical) | via Express | IP spoofing via IPv4-mapped IPv6 trust subnets | Reachable only with `trust proxy` configured; none is set | Express major | Not changed; re-check with BD-44 |
| `cross-spawn` (critical) | dev / tooling | Windows command injection | Linux containers; tooling only | — | Not changed; not reachable |

**Conclusion.** No minimal, in-range update addresses a reachable advisory: every request-exposed fix is either a framework major upgrade or an override of a framework-pinned version. Under BD-14 (open: a separate, approved maintenance PR) **no dependency change is made in Phase 1.3**. The recommended order of §5 stands, with item (a) refined: an `overrides` pin of the nested `multer` to the latest 2.x, regression-tested with the full security suite and every upload test, before the Nest 10 → 11 upgrade. `npm audit` totals are a release blocker in `36` §2 until that maintenance item is approved and done.

## Phase 7A update (BD-14, approval 1.3; `71` §1)

BD-14 was approved on 2026-12-05 (`77` 1.3): minimal compatible updates, manifests and lockfiles may change in that scope, and incompatible majors need separate approval. The full remediation record is in `71` §1. This section only summarizes it.

| Tree | Before (total / critical / high) | After |
|---|---|---|
| Frontend, full | 12 / 1 / 8 | **0 / 0 / 0** |
| Frontend, runtime | 3 / 0 / 2 | **0 / 0 / 0** |
| Backend, full | 64 / 2 / 32 | **28 / 0 / 2** (adm-zip; tmp, dev only) |
| Backend, runtime | 48 / 2 / 27 | **17 / 0 / 1** (adm-zip) |

- **Commits:** `2e79900` (frontend same-major), `5d820d5` (backend `npm audit fix`, no `--force`), `8637c15` (same-major overrides: multer 2.5.0 under `@nestjs/platform-express`, body-parser, js-yaml, lodash, effect, glob, picomatch), `63e6bb6` (unused `nodemailer` removed).
- **Gate:** step 15, `backend/scripts/ci/dependency-audit.mjs`. It fails on any frontend advisory, any backend advisory not listed in `backend/scripts/ci/dependency-residuals.json`, or a listed advisory that got more severe.
- **Reachability:** no unresolved high or critical advisory is reachable from a request.
  - The direct multer 1.x contributes only `memoryStorage()`; request parsing uses multer 2.5.0.
  - adm-zip only builds archives the application creates itself.
  - tmp is used in development only.
- **Residuals stay open** and need separate approval of the major upgrades: adm-zip 0.6, direct multer 2.x, the coordinated @nestjs/* lift, uuid, and @nestjs/cli.

The earlier status lines in this document describe the pre-Phase-7A tree. Where they differ, this section and `71` §1 apply.
