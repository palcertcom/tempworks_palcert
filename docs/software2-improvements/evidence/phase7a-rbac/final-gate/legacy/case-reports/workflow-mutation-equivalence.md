# Phase 2.27 — Workflow Mutation Equivalence

Generated: 2026-12-06T22:11:25.530Z
Environment: SAFE_STAGING (host on staging allow-list (127.0.0.1))
Tenant A: `11111111-1111-1111-1111-111111111111`

- Cases passed: **11** / 11
- Cases failed: 0

| # | Case | Result | Detail |
|--:|------|:------:|--------|
| 1 | updateEmployeeWorkflowStage (legacy) mutates notes (tenant A principal; no principal refused) | PASS | notes=legacy-mxcebrga noPrincipal=NotFoundException |
| 2 | updateEmployeeWorkflowStage (pilot) mutates notes | PASS | notes=pilot-mxcebrga |
| 3 | setEmployeeCurrentStage (pilot) upserts an IN_PROGRESS row | PASS | status=IN_PROGRESS stageId=00000000-0000-0000-0000-00000000st02 |
| 4 | createWorkPermit response shape preserved | PASS | legacy.id=0d692e1b-1706-40c5-ad77-c1eafcd0f6fb pilot.id=89253e1a-69d4-4f2a-8917-9fc3c96e0392 |
| 5 | createWorkPermit legacy (pilot OFF): tenantId = owner tenant A (was NULL); no principal refused, no row | PASS | tenantId=11111111-1111-1111-1111-111111111111 noPrincipal=NotFoundException rows=0 |
| 6 | createWorkPermit pilot: tenantId=A | PASS | tenantId=11111111-1111-1111-1111-111111111111 |
| 7 | updateWorkPermit (pilot) mutates permitType | PASS | permitType=UPDATED-mxcebrga |
| 8 | createVisa shape preserved + tenantId = owner tenant A legacy (was NULL) / set pilot; no principal refused | PASS | legacy.tid=11111111-1111-1111-1111-111111111111 pilot.tid=11111111-1111-1111-1111-111111111111 noPrincipal=NotFoundException rows=0 |
| 9 | updateVisa (pilot) mutates visaType | PASS | visaType=UPDATED-mxcebrga |
| 10 | validation: NotFoundException for missing permit id in both modes | PASS | legacy=NotFoundException pilot=NotFoundException |
| 11 | pilot read-after-write: findWorkPermits sees the new pilot-created row | PASS | count=3 |