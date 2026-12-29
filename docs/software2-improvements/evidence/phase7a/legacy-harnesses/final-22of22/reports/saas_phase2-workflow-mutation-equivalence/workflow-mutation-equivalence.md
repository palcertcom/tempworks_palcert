# Phase 2.27 — Workflow Mutation Equivalence

Generated: 2026-12-06T07:11:37.599Z
Environment: SAFE_STAGING (host on staging allow-list (127.0.0.1))
Tenant A: `11111111-1111-1111-1111-111111111111`

- Cases passed: **11** / 11
- Cases failed: 0

| # | Case | Result | Detail |
|--:|------|:------:|--------|
| 1 | updateEmployeeWorkflowStage (legacy) mutates notes (tenant A principal; no principal refused) | PASS | notes=legacy-mxbi6ly0 noPrincipal=NotFoundException |
| 2 | updateEmployeeWorkflowStage (pilot) mutates notes | PASS | notes=pilot-mxbi6ly0 |
| 3 | setEmployeeCurrentStage (pilot) upserts an IN_PROGRESS row | PASS | status=IN_PROGRESS stageId=00000000-0000-0000-0000-00000000st02 |
| 4 | createWorkPermit response shape preserved | PASS | legacy.id=e0e9c6d8-5725-43e7-aace-c5329e38f355 pilot.id=62a8d7c2-015a-47fb-8263-c1604f903396 |
| 5 | createWorkPermit legacy (pilot OFF): tenantId = owner tenant A (was NULL); no principal refused, no row | PASS | tenantId=11111111-1111-1111-1111-111111111111 noPrincipal=NotFoundException rows=0 |
| 6 | createWorkPermit pilot: tenantId=A | PASS | tenantId=11111111-1111-1111-1111-111111111111 |
| 7 | updateWorkPermit (pilot) mutates permitType | PASS | permitType=UPDATED-mxbi6ly0 |
| 8 | createVisa shape preserved + tenantId = owner tenant A legacy (was NULL) / set pilot; no principal refused | PASS | legacy.tid=11111111-1111-1111-1111-111111111111 pilot.tid=11111111-1111-1111-1111-111111111111 noPrincipal=NotFoundException rows=0 |
| 9 | updateVisa (pilot) mutates visaType | PASS | visaType=UPDATED-mxbi6ly0 |
| 10 | validation: NotFoundException for missing permit id in both modes | PASS | legacy=NotFoundException pilot=NotFoundException |
| 11 | pilot read-after-write: findWorkPermits sees the new pilot-created row | PASS | count=3 |