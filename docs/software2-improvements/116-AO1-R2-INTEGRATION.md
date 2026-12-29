# 116 — R2 with AO-1 on disposable PostgreSQL

**Operational decision remains HOLD.** Use [policy 101](101-ADDITIVE-ONLY-DATABASE-POLICY.md), [design 102](102-AO-1A-ADDITIVE-ONLY-ANALYSIS.md), [R2](114-SOFTWARE2-PILOT-R2.md) and [customer scope 115](115-AO1-CUSTOMER-EXTENSIONS.md). Run the [test gate](../../backend/test/ao/README.md) in a disposable checkout. No current database, restored customer dump, external service, engine switch, release migration or real user is part of this procedure.

## Interpreting two different startup paths

1. The original entry point must still stop at schema readiness on the AO fixture. The chronological comparison removes 43 of 249 original findings, preserves 206 and exposes 22 more. Treat 228 as the exact reviewed set. An extra, absent or repeated key aborts the lab build. Counts alone cannot authorize any exception.
2. The isolated composition imports AppModule. It requires the physical catalog, the migration histories, the extension hashes, a single writer generation, a loopback-only database and the reviewed set above. The separate projection has zero DDL differences. The generated R2 query graph combines the physical scalar mappings with the named R2 relations. It is a **query input only**. Never use it for DDL or schema synchronization. Its fingerprint is pinned separately. A changed field or relation requires review.
3. The ordinary provider receives a read-only pool only in that composition. The test uses real guards with synthetic signed sessions. The initial version omitted login and password resets. [117](117-AO1-WRITE-QUALIFICATION.md) adds restricted company login to the lab. Password reset stays closed. It suspends nine worker or scheduler providers before initialization. Unauthorized mutations are closed before dispatch. Only the AO controllers receive the fenced client. The guard checks both the controller and request path. No runtime setting activates this in the ordinary server.
4. Authorization is checked again in the write transaction. A lease, current session, membership, tenant, permission and referenced objects are required as applicable. The original bootstrap, Prisma schema, legacy SQL, data and engine controls are unchanged. The independent CRB is still deliberately restricted. It cannot serve these additions.

## Screen map

The gate builds the real SPA on loopback with `VITE_AO_LAB=1` and a same-origin API. The default build hides the controls. Each mounted panel is keyed by session, company, screen and entity. Backend authorization remains authoritative.

| Requirement | Control location and exercise |
| --- | --- |
| TW-005 | Employee and applicant profiles. Allowed procurement transitions and deadline. |
| TW-006 | Employee profile. Contract and termination links from eligible verified documents. |
| TW-008 | Settings, document type and document preview. Retention review and legal hold. |
| TW-013 | Settings and employee profile. Active company categories, revision-checked assignment. |
| TW-016 | Applicant and candidate profiles. Return to an eligible stage with a reason and renewed checks. |
| TW-019 | Profile note and notification center. Recurrence, stop and due acknowledgement. |
| TW-020 | Appointments, applicant and agency profiles. Type catalog, visit scheduling and agency access. |
| TW-021 | Settings. Time zone, delivery interval and exceptions. No mail transport. |
| TW-022 | Settings, type and document preview. Expiry reminder precedence and mute handling. |
| TW-024 | Settings. Counts of inconsistent workflow ownership in the current tenant. |
| TW-025 | Settings. Counts of inconsistent document ownership, subject to visibility. |
| TW-026 | Finance dashboard. CSV preview and explicit, audited confirmation. |

The counts exclude rows without an explicit company. They do not authorize edits or infer historical KLC ownership. Limits in document 115 continue to apply. No automatic destruction, external calendar synchronization, new payroll policy or external delivery is included.

## Acceptance boundaries

The ordinary R2 security, browser and release regression suites run on their own fresh synthetic development fixtures. They do not certify every ordinary writer against AO. The AO gate separately covers read models, the application graph, real screen navigation, the customer API, conflict and denial cases, parent and dependant probes, permission matrices, payroll races, backup comparison and protected fallback. Inspect `application.r2`, `application.integratedStarts`, `application.customer`, `application.recovery`, `coverage.report` and `writers` separately. A disabled worker, an inventory entry or a 503 refusal is not a successful write.

Before release, qualify the remaining ordinary mutations and deletion semantics under the parent and tenant locks in design 102, including session lifecycle, attachments and background jobs. Repeat the ordinary regression suites against that configuration. Keep the original readiness gate active. Operational approval is separate.
