# Phase 2.10 — Notifications Isolation

Generated: 2026-12-06T22:13:17.955Z
Environment: SAFE_STAGING (host on staging allow-list (127.0.0.1))
Tenants: A=`e56c5207-eb0d-49d1-9e41-858fc6a9288b` B=`2963fe5b-ff82-4c99-91c6-719c6f88100d`
Users: A=`3cab6d35-f9f2-4051-bada-434ab78b2818` B=`07660b9c-8d62-4834-998e-4e6b5de422cf`

- Cases passed: **11** / 11
- Cases failed: 0

| # | Case | Result | Detail |
|--:|------|:------:|--------|
| 1 | pilot ON, tenant A user: list returns ONLY tenant A rows | PASS | ids=5; allA=true; noB=true; noNull=true |
| 2 | pilot ON, tenant A user: unread count excludes tenant B + NULL-tenant | PASS | userA tenantA unread=4 (db A=4, db all=5); userB tenantB unread=3 (excluded) |
| 3 | pilot ON, tenant A: markAsRead(B-id) rejected; row.isRead unchanged | PASS | before.isRead=false after.isRead=false |
| 4 | pilot ON, tenant A: markAllAsRead does NOT mutate tenant B rows | PASS | B unread before=3 after=3 |
| 5 | concurrent ALS frames isolated (T_A no B-rows; T_B no A-rows) | PASS | seenA=5; seenB=4; aNoB=true; bNoA=true; ownSeen=true |
| 6 | pilot OFF: legacy includes NULL-tenant legacy row | PASS | ids=6; includesNull=true |
| 7 | allow-list =nothing ⇒ legacy union (notifications opt-out) | PASS | ids=6; includesNull=true |
| 8 | scheduler/background paths use legacyPrisma (untouched by Phase 2.10) | PASS | 4 check* methods source legacyPrisma.user.findMany: true |
| 9 | fanout cross-tenant isolation: tenant A fanout creates rows tenantId=A only | PASS | subject=Employee:39cc80e8-2b13-4414-9abd-2e33d8232148; created=1; allTaggedA=true; recipientsInA=true; sampleTids=e56c5207-eb0d-49d1-9e41-858fc6a9288b |
| 10 | fanout cross-tenant isolation: tenant B notification count unchanged after tenant A fanout | PASS | B before=4 after=4 |
| 11 | fanout about an unresolvable subject notifies nobody (no rows, no tenant borrowed) | PASS | created=0 rows=0 total 11→11 |