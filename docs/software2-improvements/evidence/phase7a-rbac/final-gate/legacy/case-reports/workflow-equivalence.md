# Phase 2.26 — Workflow Equivalence

Generated: 2026-12-06T22:10:56.893Z
Environment: SAFE_STAGING (host on staging allow-list (127.0.0.1))
Tenant A: `11111111-1111-1111-1111-111111111111`

- Cases passed: **12** / 12
- Cases failed: 0

| # | Case | Result | Detail |
|--:|------|:------:|--------|
| 1 | legacy: pilot OFF reports pilotActive=false | PASS | TENANT_PRISMA_PILOT_ENABLED=false |
| 2 | pilot OFF, no principal: tenant-owned reads fail closed (catalog unchanged) | PASS | stages=3 inProgress=0 employees=0 timeline=null permits=0 visas=0 |
| 3 | pilot: pilot ON + workflow allow-list ⇒ pilotActive=true | PASS | pilot ON, env=SAFE_STAGING |
| 4 | getStages: catalog identical in both modes | PASS | legacy=3 pilot=3 |
| 5 | getOverview: pilot first-stage inProgress count <= legacy | PASS | legacy=2 pilot=1 |
| 6 | getAnalytics.totalEmployees: pilot <= legacy | PASS | legacy=20 pilot=1 |
| 7 | getTimeline: legacy + pilot resolve the tenant A employee id | PASS | legacy=eeeeeeea-aaaa-aaaa-aaaa-aaaaaaaaaaaa pilot=eeeeeeea-aaaa-aaaa-aaaa-aaaaaaaaaaaa |
| 8 | error path: NotFoundException for missing employee id in both modes | PASS | legacy=NotFoundException pilot=NotFoundException |
| 9 | getStageDetails: pilot employee count <= legacy (tenant filter) | PASS | legacy=2 pilot=1 |
| 10 | findWorkPermits: pilot total <= legacy total | PASS | legacy=2 pilot=1 |
| 11 | findVisas: pilot total <= legacy total | PASS | legacy=2 pilot=1 |
| 12 | response shape preserved | PASS | legacy=true pilot=true |