# 00 — Project Governance

| Item | Value |
|---|---|
| Project | TempWorks Software Improvement Project ("Software 2" improvements) |
| Repository | `https://github.com/palcertcom/tempworks_palcert` (private) |
| Default branch | `main` (protected by process: no direct modification or push) |
| Verified baseline commit | `63527e88f8b4b93c02cddeb78912b69be2028526` |
| Development branch | `claude/tempworks-software2-improvements` (created from the baseline) |
| Current phase | **Phase 0: repository audit and requirements validation** (documentation only) |
| Document set | `docs/software2-improvements/` (files 00–08 and `PROGRESS.md`) |

## 1. Roles and responsibilities

| Role | Who | Responsibility |
|---|---|---|
| Implementer | Claude Code (AI engineering agent) | Implementation, tests, technical documentation, evidence. Works only on the development branch and opens pull requests in **draft** state. |
| Independent reviewer | ChatGPT (independent AI reviewer) | Reviews the actual commits, diffs, architecture decisions, security controls, migrations and test results. Records findings on the pull request. |
| Product owner | Customer-side product owner | Final approval authority. Decides open business questions (see `08-OPEN-BUSINESS-DECISIONS.md`), authorizes each phase and approves merges. |

## 2. Mandatory restrictions (binding for every phase)

The product owner's restrictions, restated verbatim:

- Never modify or push directly to `main`.
- Never merge a pull request without explicit approval.
- Never deploy to production.
- Never connect to or modify the production database.
- Never execute destructive database operations.
- Never delete existing business records.
- Never expose credentials, environment variables, tokens, or production secrets.
- Never weaken authentication, authorization, tenant isolation, or RBAC controls.
- Never disable existing tests to make the test suite pass.
- Never perform unrelated refactoring.
- Never introduce unnecessary dependencies or architectural complexity.
- Preserve the existing UI identity and design system.
- Preserve all supported languages and existing localization architecture (en, sk, de, ru, ar (RTL), tr; plus the dev-only `pseudo` locale).
- Reuse existing services, components, utilities, permissions, and infrastructure whenever possible.

Additional operating rules the implementer derived from the same instructions:

1. **Phase gate:** no phase starts without explicit written authorization from the product owner after the reviewer has examined the previous phase.
2. **Phase 0 is documentation only.** No functional code, schema or configuration was changed.
3. **No production access.** All runtime checks use a disposable local PostgreSQL fixture with synthetic data (see `07-BASELINE-VALIDATION-REPORT.md`). No production credential was requested, used or seen.
4. **Generated artefacts are never committed by accident.** Several existing harnesses and scanners rewrite tracked files under `backend/reports/saas/**`. After every run these files are restored (`git checkout -- backend/reports`) unless a phase explicitly decides to refresh them.
5. **Security write-ups describe vulnerability classes and code locations, not ready-to-use exploit payloads.**

## 3. Branching, commits and pull requests

| Rule | Detail |
|---|---|
| Branch | All work happens on `claude/tempworks-software2-improvements`. Existing branches (`main`, `claude/kind-sagan-eq13k0`) are not modified. |
| Pull requests | One draft PR per phase (or per reviewable slice inside a phase), targeting `main`. PRs stay in draft until the reviewer signs off; the product owner merges or authorizes the merge. |
| Commit scope | One logical change per commit, referencing requirement IDs (for example `TW-014: normalise whitespace in employee full-name search`). No unrelated refactoring in the same commit. |
| Migrations | Additive and reversible by default. Each new folder migration `backend/prisma/migrations/<name>/migration.sql` gets a matching `migration.down.sql` (the existing `saas_phase*` convention). Data backfills come first as dry-run reports and are never destructive. |
| Feature flags | Behaviour changes that could block in-flight work (for example enforcing required documents on stage transitions) ship behind a flag or a per-tenant setting that defaults to the current behaviour, unless the product owner decides otherwise. |
| Evidence | Every commit that changes behaviour is listed in `PROGRESS.md` with its test evidence: the command, the result, and whether it was executed or only statically checked. |

## 4. Evidence and status vocabulary

### 4.1 Requirement status values (used in the RTM and `PROGRESS.md`)

| Status | Meaning |
|---|---|
| `ALREADY_IMPLEMENTED` | The current code satisfies the requirement; evidence is cited. |
| `PARTIALLY_IMPLEMENTED` | Some of the requirement exists; the gaps are listed. |
| `CONFIRMED_BUG` | Defective behaviour is demonstrated by code evidence (and by execution where that was possible). |
| `NEW_FEATURE_REQUIRED` | Nothing equivalent exists; new functionality is needed. |
| `BUSINESS_CLARIFICATION_REQUIRED` | The implementation cannot be designed safely until the product owner decides. |
| `NOT_YET_VERIFIED` | The claim could not be verified in Phase 0 (for example it depends on production data or configuration). |

A requirement may have a **primary** status and **secondary** statuses (for example `PARTIALLY_IMPLEMENTED` + a `CONFIRMED_BUG` in one path).

### 4.2 Fact markers

| Marker | Meaning |
|---|---|
| `[V]` / "VERIFIED" | Verified by reading the code at the baseline commit (file:line cited) and/or by execution against the local fixture. |
| `[A]` / "ASSUMPTION" | An inference not yet proven (for example about production configuration or data, or about the customer's exact click path). |
| `NOT_YET_VERIFIED` | Explicitly unknown; the document states what is needed to verify it. |

All file:line references are against commit `63527e88f8b4b93c02cddeb78912b69be2028526`.

## 5. Phase lifecycle

```
Phase N authorized by product owner
   └─ Implementation on development branch (small commits, tests first where feasible)
        └─ Baseline + phase-specific checks re-run; PROGRESS.md updated with evidence
             └─ Draft PR updated; reviewer inspects commits, diffs, tests
                  └─ Reviewer findings addressed (or disputed with evidence)
                       └─ Product owner approves the phase and authorizes Phase N+1
```

### Definition of Done (per requirement)

1. Acceptance criteria in `02-REQUIREMENTS-TRACEABILITY-MATRIX.md` are met (or amended by a documented product-owner decision).
2. Automated tests listed for the requirement exist and pass. Tests that cannot run are reported as **not executed**, with the reason.
3. Tenant isolation, RBAC and audit logging are preserved or strengthened, never weakened.
4. All 6 production locales have the new UI strings; the `i18n:check-keys` result is no worse than the baseline (see `07`).
5. No new failures relative to the baseline in `07-BASELINE-VALIDATION-REPORT.md`.
6. `PROGRESS.md` row updated: status, commits, test evidence, review status, product-owner approval.

## 6. Change control

- Scope changes, new requirements, and the answers to open business decisions are recorded in `08-OPEN-BUSINESS-DECISIONS.md` (decision, date, decided by) before implementation depends on them.
- If implementation contradicts this documentation, the documentation is corrected in the same pull request.
- Security findings discovered during any phase are added to `04-SECURITY-AND-TENANT-RISK-ASSESSMENT.md` and reported to the product owner, even when they fall outside the current phase.

## 7. Phase 0 compliance statement

- Branch `claude/tempworks-software2-improvements` was created from `63527e88f8b4b93c02cddeb78912b69be2028526`. At the time of the audit `origin/main` pointed to the same commit, so there was no difference to report.
- The Phase 0 commit contains only files under `docs/software2-improvements/`.
- No production system, database or secret was accessed. The local fixture database contained only synthetic seed data and was stopped at the end of Phase 0.
- Phase 1 has **not** been started. It awaits the reviewer's examination and the product owner's explicit authorization.
