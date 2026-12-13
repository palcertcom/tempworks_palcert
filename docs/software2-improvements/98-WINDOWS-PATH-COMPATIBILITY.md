# 98 — Windows path compatibility correction

| | |
|---|---|
| Status | **Done in the commit that introduces this document**: documentation evidence renames only. The new release-candidate SHA is recorded in the next commit (`95` §1, `97`), subject to independent review and a green release gate. |
| Problem | Checkout on Windows failed: `error: invalid path '…/final-light-steps/static-agency-tenant:check.log.txt'`. Windows forbids `:` in file names. |
| Scope | 26 evidence log files under `docs/software2-improvements/evidence/phase7a/gate/final-light-steps/`. No code, script, migration, schema, policy or configuration file changed. |

## 1. Scan (whole branch tree)

The scan checks every file and every directory component of the tree for:
- invalid characters `< > : " \ | ? *` and control characters;
- reserved device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`9`, `LPT1`–`9`, with or without an extension);
- a trailing space or period;
- file or directory names that collide when case is ignored;
- path length.

| Check | Before | After |
|---|---|---|
| invalid characters (all `:`) | 26 | **0** |
| reserved names | 0 | 0 |
| trailing space / period | 0 | 0 |
| case-insensitive collisions | 0 | 0 |
| symbolic links | 0 | 0 |
| longest path | 167 characters | 167 (Windows checkouts under a short folder such as `C:\tw\src` stay far below 260) |

## 2. Renames (`git mv`, contents unchanged)

**Rule:** `:` becomes `_`. This is the same rule `backend/scripts/ci/release-gate.sh` (line 64) already applies to the logs it writes.

**Integrity:** every renamed file has the **same git blob id** as before (26/26), and a SHA-256 of the working file equal to the SHA-256 of the original blob (26/26). The contents of the evidence files, including script names such as `i18n:check-keys` inside the logs, are unchanged.

| # | Old name | New name | SHA-256 (content, unchanged) |
|---|---|---|---|
| 1 | `static-agency-tenant:check.log.txt` | `static-agency-tenant_check.log.txt` | `5dc7c3949cb81a61…` |
| 2 | `static-applicant-tenant:check.log.txt` | `static-applicant-tenant_check.log.txt` | `d5e02b1ef0fb4ced…` |
| 3 | `static-attendance-calc:check.log.txt` | `static-attendance-calc_check.log.txt` | `72f5eab3f68a2ff0…` |
| 4 | `static-attendance-calc:unit.log.txt` | `static-attendance-calc_unit.log.txt` | `d86026c39e42b998…` |
| 5 | `static-candidate-conversion:check.log.txt` | `static-candidate-conversion_check.log.txt` | `a10c79f6db19ff50…` |
| 6 | `static-dashboard-counter:check.log.txt` | `static-dashboard-counter_check.log.txt` | `41a2ff9d869e1a32…` |
| 7 | `static-date:check.log.txt` | `static-date_check.log.txt` | `7baf469afdd2d735…` |
| 8 | `static-doc:license-autofill-check.log.txt` | `static-doc_license-autofill-check.log.txt` | `941bef8cdbbea4b1…` |
| 9 | `static-doc:meta-check.log.txt` | `static-doc_meta-check.log.txt` | `4ccd97ce108ab05b…` |
| 10 | `static-doc:name-check.log.txt` | `static-doc_name-check.log.txt` | `230d7c87ecccf827…` |
| 11 | `static-dto-tenant:check.log.txt` | `static-dto-tenant_check.log.txt` | `0609d14db14f70c2…` |
| 12 | `static-i18n:check-backend.log.txt` | `static-i18n_check-backend.log.txt` | `3e114bc765cf88f2…` |
| 13 | `static-i18n:check-keys.log.txt` | `static-i18n_check-keys.log.txt` | `402d96a7df3c5d40…` |
| 14 | `static-i18n:check-literals.log.txt` | `static-i18n_check-literals.log.txt` | `ed62d60bebe5419a…` |
| 15 | `static-phase1:check.log.txt` | `static-phase1_check.log.txt` | `55a9f1a7daabdb73…` |
| 16 | `static-phone:check.log.txt` | `static-phone_check.log.txt` | `f77c995dbf5ce8b3…` |
| 17 | `static-rbac:check.log.txt` | `static-rbac_check.log.txt` | `994060799d98d092…` |
| 18 | `static-reports-phase-a:check.log.txt` | `static-reports-phase-a_check.log.txt` | `44206b0690e2a7d7…` |
| 19 | `static-reports-phase-b:check.log.txt` | `static-reports-phase-b_check.log.txt` | `a369210f0bc681ae…` |
| 20 | `static-reports-phase-c:check.log.txt` | `static-reports-phase-c_check.log.txt` | `46ba6d1fd65c89c6…` |
| 21 | `static-reports-phase-d:check.log.txt` | `static-reports-phase-d_check.log.txt` | `6748b93e1699fe3d…` |
| 22 | `static-reports-phase-e:check.log.txt` | `static-reports-phase-e_check.log.txt` | `a23f5518179c1fd0…` |
| 23 | `static-superuser:check.log.txt` | `static-superuser_check.log.txt` | `2f5077047763763a…` |
| 24 | `static-tenant-filter:check.log.txt` | `static-tenant-filter_check.log.txt` | `1fc03999714467d4…` |
| 25 | `static-tenant:check.log.txt` | `static-tenant_check.log.txt` | `7414cccb681744da…` |
| 26 | `static-ui:error-check.log.txt` | `static-ui_error-check.log.txt` | `1e0d1a0ff5f3fede…` |

**References.** No document, manifest or script in the tree referred to any of the 26 old names, so no reference needed updating.

## 3. Recurrence

The files came from an early gate run, before `release-gate.sh` started replacing `:` in log names. The CI artifact upload refuses colons in file names, so that fix was made at the time.

No current script writes a colon into a file name:
- the DR packages use `%H-%M-%S`;
- the frontend ZIP export replaces `:` and `.`;
- timestamps with colons appear only inside file contents.

**No code change was needed.**

## 4. What did not change

- **Non-docs tree:** `git diff 1ea5ed1 <new RC> -- . ':(exclude)docs'` is empty. Application logic, security and authorization policies, migrations, the schema and the release tools are byte-identical to the approved RC `1ea5ed1`.
- **Migration checksums:** `verifyManifest()` reports `MANIFEST OK`. All 13 historical and 14 release `migration.sql` files have the checksums of `backend/prisma/release/release-manifest.json` (`95` §9.2).
- **Guards:** the guards of `release-migrate.mjs` and `permission-admin.mjs` are unchanged (same files).

## 5. Windows checkout: line endings matter

Git for Windows converts LF to CRLF on checkout by default (`core.autocrlf=true`). The release tools hash the **raw bytes** of every `migration.sql`, so a converted checkout fails the manifest check. It then fails closed: `MANIFEST_INCONSISTENT`, and nothing runs. The shell scripts would also break.

**Always clone with `core.autocrlf=false`** (§6). `core.protectNTFS` and every other Git protection stay at their defaults.

**Native Windows was not available here.** The checkout was validated by the scan above, plus a Linux clone with `core.autocrlf=true` and with `core.autocrlf=false` (results in the commit message of the SHA-recording commit).

## 6. PowerShell: check out the corrected release on Windows

```powershell
git --version
git clone -c core.autocrlf=false -c core.longpaths=true --branch claude/tempworks-software2-improvements https://github.com/palcertcom/tempworks_palcert.git C:\tw\src
cd C:\tw\src
git checkout --detach <NEW_RC_SHA>
git rev-parse HEAD
git status --porcelain
node --input-type=module -e 'const m = await import(`./backend/scripts/release/release-manifest.mjs`); const d = m.verifyManifest(); console.log(d.length ? JSON.stringify(d) : `MANIFEST OK`)'
```

**Expected:**
- the clone finishes without `invalid path`;
- `git rev-parse HEAD` prints `<NEW_RC_SHA>`;
- `git status --porcelain` prints nothing;
- the last line prints `MANIFEST OK`.

GitHub sign-in happens in the browser (Git Credential Manager). **No token is typed into the console.**
