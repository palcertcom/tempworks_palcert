# 91 — Production RBAC Compatibility and Draft Change Sets (Phase 7B items 11, 12, 23 – 33)

**Status:** BLOCKED (observed part). No authorized read-only access to the operational database was available (`89` §2). This document contains:
- the compatibility analysis that follows from the code and the approved matrix;
- the effect of PD-REV082-01 on an existing installation;
- **template** change-set proposals.

The templates are documents only:
- **no** change set was drafted with `permission-admin.mjs` against any production target (the tool is local-only);
- none was applied;
- no grant or revocation was made;
- no permission was synchronized.

## 1. What was observed

Nothing. Items 11, 12 and 23 – 33 are BLOCKED. When access exists:
- the observation is the read-only P4 report (`npm run db:sync-permissions -- --out=7b-23.json`, a `READ ONLY` transaction) or Q-11 / Q-27 / Q-29 (`89` §5);
- it is preferably taken against a restored copy, which needs a separate authorization.

## 2. Expected state of an existing installation after the upgrade (from the code)

| Fact | Source |
|---|---|
| P2 registers the 7 new permission definitions and grants them to **nobody**. The new permissions are `tenants:manage-members`, `attendance:lock`, `applicants:request-delete` and `company-profiles:read/create/update/delete`. | `82` §2, `81` §9 |
| P4 (reconciliation) is read-only. It reports recorded custom grants, grants of unknown origin, recorded revocations and missing defaults with unknown history. It restores nothing and removes nothing. | `82` §2; A7-4/5/6/7 |
| Every difference from the final matrix is applied only by an approved, checksummed P5 change set. | `82` §3 |
| `membership_permission_overrides` is empty and inactive (REV-080). | `85` §5 |
| `finance:bulk-create` and `attendance:lock` are explicit-only: in no default role, granted only to named holders. | `81` §2 |

Compared with the pre-RBAC defaults, the final matrix adds **32** (role, permission) pairs and removes **6** (all from Read Only). The exact production differences are unknown until item 23: production may already differ from the pre-RBAC defaults through customizations.

| Role | Added in the final matrix | Removed |
|---|---|---|
| System Admin | `tenants:manage-members`, `company-profiles:read/create/update/delete` | — |
| HR Manager | `applicants:delete`, `workflow:create/delete`, `compliance:update`, `reports:create/delete`, `roles:read`, `vehicles:create/update`, `finance:read`, `attendance:create/update/delete`, `job-ads:delete`, `company-profiles:read` | — |
| Compliance Officer | `workflow:create`, `agencies:read`, `compliance:update`, `company-profiles:read` | — |
| Recruiter | `workflow:create/update/delete` | — |
| Agency Manager | `applicants:request-delete` | — |
| Agency User | `applicants:request-delete` | — |
| Finance | `reports:create/delete`, `company-profiles:read` | — |
| Read Only | — | `finance:read`, `logs:read`, `recycle-bin:read`, `roles:read`, `settings:read`, `users:read` |

**Fails closed until a change set is applied.** These functions are refused after the upgrade until their change set is applied:
- membership administration (`tenants:manage-members`);
- company profiles;
- payroll locking (`attendance:lock`);
- bulk finance (`finance:bulk-create`);
- the applicant deletion-request route (`applicants:request-delete`).

## 3. PD-REV082-01 on an existing installation

1. **Before the D-01 change set, every active company is an existing deficiency.**
   - The D-01 definition requires the System Admin role **and** `tenants:manage-members`.
   - After the upgrade, nobody holds `tenants:manage-members`, so every active company has **0** administrators. Item 29's expected value is 0 for every company.
   - PD-REV082-01 **reports** this as `existingDeficiency` and does **not** remediate it.
   - Recovery of companies without an administrator remains pending (`87` §4).
2. **The D-01 change set is addition-only.**
   - `GRANT System Admin tenants:manage-members` does not invoke the refusal: there is no revocation.
   - It establishes administration in every company whose System Admin users are active, so it should be applied before membership administration is needed.
3. **After the D-01 change set, a global revocation is refused** if it would leave an administered company without an administrator. Two paths are affected:
   - Roles UI: 409, with a platform-level diagnostic;
   - change set: `TENANT_LAST_ADMINISTRATOR`, fully rolled back, still eligible.
   In practice, revoking `tenants:manage-members` from System Admin then requires every company to keep another authorized administrator, for example through a home-agency override allow.
4. **The Read Only removals** (template CS-T3) do not touch the administrator capability. The administration guard runs and records nothing.

## 4. Grants that need business input (items 12, 26, 30 – 32)

| Permission | Default holders | Required input (product owner) |
|---|---|---|
| `finance:bulk-create` | none (explicit-only) | the named roles or people who run bulk finance |
| `attendance:lock` | none (explicit-only) | who locks / unlocks payroll periods |
| `tenants:manage-members` | System Admin (CS-T1) | confirmation; companies without an active System Admin user stay deficient (recovery pending) |
| `company-profiles:*` | System Admin (create/update/delete/read), HR / Compliance / Finance (read) | confirmation |
| Unknown-origin grants and unknown-history absences (items 24 – 26) | — | keep / change / no decision, per entry; nothing is inferred from the data |

## 5. Template change-set proposals (documents only; drafting against a production target is not authorized)

Each template becomes a real change set only by this sequence:
1. A local `permission-admin.mjs draft` against a **restored copy** of the newest backup, under a separate authorization. This binds the change set to that copy's fingerprints.
2. Review.
3. An approval reference.
4. Application in a later authorized phase.

Entries whose expected previous state differs on the observed production state are removed or re-classified at that point. None is applied automatically.

| Template | Entries | Approval basis | Notes |
|---|---|---|---|
| CS-T1 D-01 administration | GRANT System Admin `tenants:manage-members` | D-01, `80` / `81` | addition-only; establishes administration (§3) |
| CS-T2 company profiles | GRANT System Admin `company-profiles:read/create/update/delete`; GRANT HR Manager, Compliance Officer, Finance `company-profiles:read` | R-04, `81` | |
| CS-T3 Read Only narrowing | REVOKE Read Only `finance:read`, `logs:read`, `recycle-bin:read`, `roles:read`, `settings:read`, `users:read` | R-11, `81` | removes access: review the holders first (item 23) |
| CS-T4 role completions | the remaining additions of §2 (HR Manager 14, Compliance Officer 3, Recruiter 3, Agency Manager / Agency User `applicants:request-delete`, Finance 2) | D-02, `81` | split per role for review |
| CS-T5 explicit grants | GRANT `finance:bulk-create` / `attendance:lock` to the roles named by the product owner (§4) | P7-FINANCE-PERMISSION, R-02 | requires §4 input; no default |

## 6. Compatibility risks to check when observed

- **Custom roles holding `tenants:manage-members`.** They do not create administrators: the role must be named System Admin.
- **Agency overrides of `tenants:manage-members`.** An allow keeps an administrator through a later global revocation; a deny removes administration. Item 27 counts them.
- **Platform administrators.** Platform authority is **not** company administration (PD-REV082-01).
- **System Admin users without an ACTIVE membership or home company.** They administer no company (D-01); item 29 lists the companies with 0 or 1 administrators.
