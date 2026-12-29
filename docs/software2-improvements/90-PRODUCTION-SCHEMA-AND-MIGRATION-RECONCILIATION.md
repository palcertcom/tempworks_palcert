# 90 — Production Schema and Migration Reconciliation (Phase 7B items 2 – 7, 34, 35)

**Status:** BLOCKED. No authorized read-only access to the operational database was available (`89` §2), so nothing was observed. This document records two things:
- the **expected baseline** that the observed facts must be compared with;
- the **decision procedure** for each possible observation.

No production migration, `prisma migrate`, `db push`, seed or backfill was run or proposed for execution.

## 1. What was observed

Nothing. Items 2 – 7, 34 and 35 are BLOCKED. Query Q-00 (target, identity and read-only privileges) must pass before Q-02, Q-04 and Q-07 run (`89` §5).

## 2. Expected baseline (from the repository; release SHA of `94`)

**Release manifest:** `backend/prisma/release/release-manifest.json`.

**Baseline:** `original-import-baseline.sql`, from source revision `63527e88f8b4…` (the original `main`).

**Historical migrations (13).** These are expected in `_prisma_migrations` with matching checksums. The checksum prefix (sha256) is shown for each:

| # | Migration | Checksum prefix |
|---|---|---|
| H1 | `profile_notes` | `ff2c6ef0d70e` |
| H2 | `saas_phase0_foundations` | `6a299aac0378` |
| H3 | `saas_phase1_tenant_backfill_prepare` | `13948ddf56c7` |
| H4 | `saas_phase249_attendance_locked_period_tenant` | `832d534f93f7` |
| H5 | `saas_phase263_workflow_tenant_scope` | `5f112e1e5cd2` |
| H6 | `saas_phase29_jobads_tenantid` | `da39961e3366` |
| H7 | `saas_phase2_tenantid_denorm` | `13a255702edd` |
| H8 | `saas_phase310_platform_audit_log` | `7f351f6d3fb7` |
| H9 | `saas_phase316_jobtype_soft_delete` | `b69ed1178221` |
| H10 | `saas_phase319_workshop_tenant_scope` | `36dc8ffae477` |
| H11 | `saas_phase33_per_tenant_uniques` | `cb4036813d42` |
| H12 | `saas_phase34_drop_employee_global_uniques` | `c83bad89781a` |
| H13 | `saas_phase39_drop_agency_is_system` | `fe411ac9871f` |

**Release migrations (14).** These are expected to be **absent** before the upgrade:

| # | Migration | Checksum prefix |
|---|---|---|
| R1 | `saas_p7a_1_startup_schema_consolidation` | `22b0c10779fa` |
| R2 | `saas_sec35_attendance_lock_isolation` | `3fde0857e25d` |
| R3 | `saas_tw006_contract_termination_document` | `64783e9d47b7` |
| R4 | `saas_bd32_unified_profile_notes` | `28d646065576` |
| R5 | `saas_tw005_document_procurement` | `519930e29a30` |
| R6 | `saas_tw023_document_notification_mute` | `dd094ce3e56f` |
| R7 | `saas_tw022_expiry_reminder_intervals` | `c656fbab6f84` |
| R8 | `saas_tw021_notification_delivery_controls` | `0d921fcfda3c` |
| R9 | `saas_twp6_1_notification_reliability` | `5a7d88bfad2b` |
| R10 | `saas_twp6_2_document_requirement_refs` | `b249088249b5` |
| R11 | `saas_twp6_3_note_reminders` | `e831d642df6d` |
| R12 | `saas_twp6_4_appointments` | `8f5cd963a31f` |
| R13 | `saas_twp6_5_financial_batches` | `100c12de08f4` |
| R14 | `saas_p7a_rbac_1_role_permission_history` (D-07; item 34) | `f4d61a28e83f` |

PD-REV082-01 adds **no** migration.

**Expected schema catalog:** `backend/prisma/release/expected-schema.json`. This is the catalog after R14. Before the upgrade, production is expected to match the baseline plus H1 – H13. Recorded drift: the Prisma model still declares global `Employee.email` / `employeeNumber` uniques that the canonical schema does not have (`69` §4.1, `76`).

**PostgreSQL:** the application and the release tool support the server major versions validated in `69`. `deploy/provision-postgres-client-18.sh` provisions the matching client tools for backups.

## 3. Decision procedure (once observed)

| Observation (Q-04 / Q-05 / Q-06) | Meaning | Next step (each needs its own authorization) |
|---|---|---|
| H1 – H13 present, finished, checksums match; R1 – R14 absent | supported base for `release-migrate upgrade` | Phase 7C rehearsal on a restored copy (`75`), then the release migration |
| A historical row has `finished_at IS NULL` or `rolled_back_at IS NOT NULL` | a failed or incomplete migration | stop. Write a history-repair proposal for separate approval; `release-migrate upgrade` refuses this state |
| A historical checksum mismatch | the applied SQL differs from the repository | stop. Compare the catalog with the restored copy (item 3) and write a repair proposal. Applied migrations are never rewritten |
| Unknown migration names | out-of-band changes | catalog diff (item 3) and a proposal |
| Any of R1 – R14 already present | partial earlier deployment | stop and investigate before any upgrade |
| `role_permission_changes` present without R14 | out-of-band DDL | stop and investigate |

**Item 7 (role capabilities).**
- Since L-1, the application runs no DDL at start-up, so the application role can lack `CREATE`.
- A finding of superuser, `CREATEROLE` or `CREATEDB` on the application role becomes a **proposal** to narrow it. No role is changed in 7B.

## 4. Proposals (not executed)

- **P-90-1.** Run the migration-history comparison (Q-04) and the catalog export against a restored copy of the newest backup. This needs a **separate authorization** for the restore (item 22 / 36 exclusion).
- **P-90-2.** Narrow the production application role to the privileges the runtime needs: DML on application tables, no DDL. This depends on the item 7 finding and is a separate change authorization.
