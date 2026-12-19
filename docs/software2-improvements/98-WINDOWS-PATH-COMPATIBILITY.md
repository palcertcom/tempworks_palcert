# 98 — Windows path compatibility correction

> **2026-12-16 — BINDING ADDITIVE-ONLY DATABASE POLICY (`101`).** The product owner decided that the existing production database is authoritative (DB-01 … DB-07).
> - **R1 reconciliation (`99`) is NOT APPROVED. A-1 … A-13 are NOT APPROVED** as a migration package.
> - **Do not run** any R1 step (`reconcile-production-schema.mjs plan|apply|validate-exceptions`). Do not run `release-migrate upgrade` with the 14 pending migrations against production or a restored production copy.
> - The additive-only release path **AO-1** replaces R1. Analysis and design: `102` / `102A` (phase AO-1A, for review). Implementation phases are not yet authorized.
> - Every R1, reconciliation, NOT VALID-exception or 14-migration step below is **historical, kept for traceability only: NOT APPROVED – DO NOT RUN**.

| | |
|---|---|
| Superseded RC | The release candidate is now `ff368fc3991983db1a12d9faf2803ce1fb677dd3` (`100` §13.8: X-12 self-test password handling); before it `8a130bc51a9e313abdc603863d455528ae0f158b` (`100`: approved historical-orphan handling; before it `b73df95a30ca579df47f218d8dd901dcfe1adaee`, `99`: production schema reconciliation R1). The Windows checkout procedure below is unchanged; use that SHA (`99` §8.1). |
| Status | Renames done in `618ef80`; fixture fix in `39670dc` (§8); GHSA-2756-j7rr-9464 fixed by the `unzipper` 0.12.5 override (§9 – §10). **New release candidate `81878e72922d1b25086b2ed7a0e113d0e5489ab8`**, subject to independent review. Release gate: **every gate step passes**, 1 – 16 including 9b (security suite 837 PASS / 0 FAIL / 0 XPASS; Profile B 98 / 0; legacy harnesses, migrations, browser, backup-restore, private storage; **dependency audit OK, no undocumented advisory**). The workflow runs are marked failed only because the post-gate *Upload evidence* step was refused by GitHub: "Artifact storage quota has been hit" (an account storage limit, not a test result; the gate output is in the run logs). |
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

- **Non-docs tree:** `git diff 1ea5ed1 39670dc -- . ':(exclude)docs'` touches **one test file only**, `backend/test/security/fixture/seed-security.mjs` (§8). Application logic, security and authorization policies, migrations, the schema and the release tools are byte-identical to the approved RC `1ea5ed1`.
- **Migration checksums:** `verifyManifest()` reports `MANIFEST OK`. All 13 historical and 14 release `migration.sql` files have the checksums of `backend/prisma/release/release-manifest.json` (`95` §9.2).
- **Guards:** the guards of `release-migrate.mjs` and `permission-admin.mjs` are unchanged (same files).

## 5. Windows checkout: line endings matter

Git for Windows converts LF to CRLF on checkout by default (`core.autocrlf=true`). The release tools hash the **raw bytes** of every `migration.sql`, so a converted checkout fails the manifest check. It then fails closed: `MANIFEST_INCONSISTENT`, and nothing runs. The shell scripts would also break.

**Always clone with `core.autocrlf=false`** (§6). `core.protectNTFS` and every other Git protection stay at their defaults.

**Native Windows was not available here, so a native Windows checkout is untested.** A FAT-filesystem simulation was not possible either: the container's kernel has no `vfat` support. See §7 for what was validated.

## 6. PowerShell: check out the corrected release on Windows

```powershell
git --version
```

**A. Reuse the existing local clone** (for example, the folder left by the earlier failed checkout; replace `C:\tw\src` with its path). The objects already downloaded are reused; `fetch` only downloads the new commits.

```powershell
cd C:\tw\src
git config core.autocrlf false
git config core.longpaths true
git fetch origin claude/tempworks-software2-improvements
git checkout --force --detach 81878e72922d1b25086b2ed7a0e113d0e5489ab8
git rm -r --cached -q .
git reset --hard 81878e72922d1b25086b2ed7a0e113d0e5489ab8
```

`git rm -r --cached` followed by `git reset --hard` rewrites every tracked file from the repository with `core.autocrlf=false`, so no file keeps CRLF line endings from an earlier checkout. It changes only this local folder; no commit is made and nothing is pushed.

**B. Or start from a fresh clone:**

```powershell
git clone -c core.autocrlf=false -c core.longpaths=true --branch claude/tempworks-software2-improvements https://github.com/palcertcom/tempworks_palcert.git C:\tw\src
cd C:\tw\src
git checkout --detach 81878e72922d1b25086b2ed7a0e113d0e5489ab8
```

**Then, in both cases:**

```powershell
git rev-parse HEAD
git status --porcelain
node --input-type=module -e 'const m = await import(`./backend/scripts/release/release-manifest.mjs`); const d = m.verifyManifest(); console.log(d.length ? JSON.stringify(d) : `MANIFEST OK`)'
```

**Expected:**
- no `invalid path` error;
- `git rev-parse HEAD` prints `81878e72922d1b25086b2ed7a0e113d0e5489ab8`;
- `git status --porcelain` prints nothing. With A, leftover untracked files from the earlier failed checkout would be listed here: they are not part of the release, and the folder can be deleted and option B used instead;
- the last line prints `MANIFEST OK`.

GitHub sign-in happens in the browser (Git Credential Manager). **No token is typed into the console.**

## 7. Validation results (2026-12-13)

| Check | Result |
|---|---|
| Windows path scan of `39670dc` (2,877 files, 3,303 path components) | **0** invalid characters, reserved names, trailing spaces or periods, case-insensitive collisions or symbolic links; longest path 167 characters |
| Renamed evidence contents | 26/26 identical: same git blob id and the same SHA-256 as the original blob |
| Non-docs tree vs `1ea5ed1` | `618ef80`: identical. `39670dc`: only `backend/test/security/fixture/seed-security.mjs` (+7 / −2). |
| Migration checksums | `verifyManifest()` = `MANIFEST OK`: 13 historical + 14 release checksums unchanged |
| Clone + detached checkout, `core.autocrlf=false` | HEAD = `39670dc`; `git status --porcelain` empty; `MANIFEST OK` |
| Clone + detached checkout, `core.autocrlf=true` (Git for Windows default) | `MANIFEST FAIL`, 28 differences (`BASELINE_FILES_DIFFER`, …): the guard **fails closed**. `git status` shows nothing, so this setting must be checked as in §6. |
| Native Windows checkout | **not tested** (no Windows environment) |
| Release gate on `39670dc` | runs 49098680574 (push) and 49098685166 (pull_request): **23 of 24 steps pass**. These include the HTTP security suite (837 PASS, 0 FAIL, 0 XPASS), the legacy harnesses (98 / 0), migrations, browser acceptance, backup-restore and private storage. **Step 15, the dependency audit, fails** on the new advisory GHSA-2756-j7rr-9464 (§9). Fixed in `81878e7` (§9). |
| Windows path scan of `81878e7` | **0** problems (the new evidence folder `evidence/phase7a/unzipper-0.12.5/` included) |
| Non-docs tree of `81878e7` vs `39670dc` | only `backend/package.json` (+3) and `backend/package-lock.json` (`unzipper` subtree) |
| Migration checksums on `81878e7` | 27 / 27 (13 historical + 14 release) match the release manifest; `MANIFEST OK` |
| §6 option A (reuse an existing clone), simulated on Linux | (1) clone previously checked out with `core.autocrlf=true` (`MANIFEST FAIL`, 28 differences); (2) failed-checkout state: objects present, no index, 2,884 untracked files. In both cases, after the §6 A commands: HEAD = `81878e7`, `git status --porcelain` empty, `MANIFEST OK`. Native Windows: not tested. |
| Release gate on `81878e7` | runs 49113012914 (push) and 49113018146 (pull_request): **every gate step passes**, 1 – 16 including 9b (security suite 837 PASS / 0 FAIL / 0 XPASS; Profile B 98 / 0; legacy harnesses, migrations, browser, backup-restore, private storage; **dependency audit OK, no undocumented advisory**). The workflow runs are marked failed only because the post-gate *Upload evidence* step was refused by GitHub: "Artifact storage quota has been hit" (an account storage limit, not a test result; the gate output is in the run logs). |

## 8. Release-gate finding: a dated test fixture (pre-existing, fixed)

**What failed.** The gate on `618ef80` (renames only) failed step 9 (the HTTP security suite) with two tests:
- `DOC-EXPIRING-SAME-01`;
- `PA-ACTION-GET-MUTATION-01`.

The other 835 passed. The previously approved `1ea5ed1` passed on 2026-12-07.

**Cause.** The security seed uses a fixed `NOW = 2026-12-01`, and placed the expiry of `D_A_EXP` and `D_B_EXP` at NOW + 10 days, which is **2026-12-11**. The API compares expiry with the **real clock** (`/documents/expiring`, the compliance alert scan). So from 2026-12-11 on, both documents count as expired:
- the two positive tests fail;
- `DOC-EXPIRING-CROSS-01` and `COMP-EXPIRING-CROSS-01` pass without discriminating.

The failure depends only on the date, not on the renames: the previously approved `1ea5ed1`, re-run unchanged on 2026-12-13 (workflow_dispatch run 49098623137), fails with exactly the same two tests (835 PASS, 2 FAIL).

**Fix (test fixture only, `39670dc`).** The two documents expire at *run date + 10 days*. No assertion, application code, migration, policy or tool changed.

## 9. Release-gate finding: GHSA-2756-j7rr-9464 (fixed in `81878e7`)

**Finding.** The dependency audit (gate step 15) refused an advisory that is not in `backend/scripts/ci/dependency-residuals.json`. It was added to the advisory database after the 2026-12-07 approval, so the approved RC `1ea5ed1` and the candidate `39670dc` were affected in the same way.

| Fact | Value |
|---|---|
| Advisory | **GHSA-2756-j7rr-9464 / CVE-2026-59972**, `unzipper`, **high** (CVSS 3.1 8.1), CWE-22: "Zip Slip Arbitrary File Write via Sibling-Prefix Path Validation Bypass" |
| Affected / patched | `<= 0.12.4` / **`0.12.5`** (checked 2026-12-13: advisory page, last updated 2026-12-11; `npm view unzipper` shows 0.12.5 as the latest published version) |
| Vulnerable code | the extraction path check (`Extract`, `Open` → directory extraction) |
| Path in this repository | `exceljs@4.4.0` → `unzipper@0.10.14` (transitive; backend runtime). No other lock file contains `unzipper`. |
| Use in the application | `exceljs` is imported by 6 services (applicants, attendance, employees, finance, reports, vehicles) to **write** `.xlsx` exports. Inside `exceljs`, `unzipper` is used only by the streaming `WorkbookReader` (`unzipper.Parse`), not by any extraction call. |

**Decision (product owner, 2026-12-13): fix, do not record as a residual.** No residual entry was added; `dependency-residuals.json` is unchanged.

**Fix (`81878e7`, dependency change only).** `exceljs` 4.4.0 declares `unzipper` `^0.10.11`, so the patched version needs an `overrides` entry. It is scoped to `exceljs`, in the same style as the existing entries:

```json
"overrides": {
  "exceljs": { "unzipper": "0.12.5" }
}
```

- `exceljs` stays at **4.4.0** (no downgrade; `npm audit fix --force` was not used).
- `package-lock.json` changes only in the `unzipper` subtree:
  - `unzipper` 0.10.14 → **0.12.5**;
  - `bluebird` 3.4.7 → 3.7.2;
  - added `node-int64` 0.4.0 and `unzipper/node_modules/fs-extra` 11.3.1;
  - removed `big-integer`, `binary`, `buffer-indexof-polyfill`, `buffers`, `chainsaw`, `fstream` (+ its nested `glob`, `rimraf`), `listenercount` and `traverse`, which were only used by the old `unzipper`.
- `npm ls unzipper --all`: one copy, `exceljs@4.4.0` → `unzipper@0.12.5`. No version ≤ 0.12.4 remains.
- `npm audit` no longer reports `unzipper`; `node scripts/ci/dependency-audit.mjs`: "dependency audit gate: OK (no undocumented advisory)".

## 10. Excel export compatibility (`exceljs` 4.4.0 with `unzipper` 0.12.5)

Run against the local security fixture (synthetic data, loopback only). Each export was downloaded over HTTP from the built server and parsed twice:
- with `Workbook.xlsx.load`;
- with the streaming `WorkbookReader`, the only `exceljs` code path that uses `unzipper`.

Sheet and row counts had to agree between the two readers, and every first sheet had to contain at least one data row. The script and its output are in `evidence/phase7a/unzipper-0.12.5/`.

| Check | Request | Result |
|---|---|---|
| exceljs round trip | write 500 rows → `xlsx.load` + `WorkbookReader` | PASS, 501 / 501 rows |
| applicants | `GET /applicants/export/xlsx` | PASS, HTTP 200, sheet *Applicants* 96 rows |
| attendance | `GET /attendance/export/excel?month=11&year=2026&employeeId=E_A1` | PASS, HTTP 200, 53 rows |
| employees | `GET /employees/export/xlsx` | PASS, HTTP 200, sheet *Employees* 96 rows |
| finance | `GET /finance/export` | PASS, HTTP 200, sheets *Financial Records* 37 + *Deductions* 9 rows |
| reports | `POST /reports/:id/export` (`excel`) | PASS, HTTP 201, 253 rows |
| vehicles | `GET /vehicles/export/excel` | PASS, HTTP 200, sheet *Vehicles* 2 rows |
| vehicles | `GET /vehicles/maintenance/records/export/excel` | PASS, HTTP 200, sheet *Maintenance Records* 2 rows |

All responses: `Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` and a valid ZIP container.

The full local HTTP security suite on the same build (production mode) reported **837 PASS, 0 FAIL, 0 XFAIL, 0 XPASS** (840 executed, 3 OBSERVED). This includes the existing export isolation tests (EMP-EXPORT-CROSS-01, REP-EXPORT-CROSS-01, ATT-EXPORT-PROFILE-CROSS-01, AGG-EXPORT-SCOPE-01, P7AR-R06-FLEET-EXPORT-01).

Unchanged by the fix (verified):
- the application source (`backend/src`), Prisma schema and migrations, release tools and CI scripts, including `dependency-residuals.json`;
- the 26 Windows renames, with 0 paths containing `:`;
- the run-date-anchored security fixture (§8);
- all 27 migration checksums (13 historical + 14 release) match `prisma/release/release-manifest.json`, and `verifyManifest()` returns `MANIFEST OK`.
