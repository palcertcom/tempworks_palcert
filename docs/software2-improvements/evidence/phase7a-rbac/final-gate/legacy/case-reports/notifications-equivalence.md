# Phase 2.10 — Notifications Equivalence

Generated: 2026-12-06T22:13:03.428Z
Environment: SAFE_STAGING (host on staging allow-list (127.0.0.1))
Tenant A: `e56c5207-eb0d-49d1-9e41-858fc6a9288b` · user: `3cab6d35-f9f2-4051-bada-434ab78b2818`

- Cases passed: **11** / 11
- Cases failed: 0

| # | Case | Result | Detail |
|--:|------|:------:|--------|
| 1 | legacy: pilot OFF reports pilotActive=false | PASS | TENANT_PRISMA_PILOT_ENABLED=false |
| 2 | pilot: ON + module allow-list ⇒ pilotActive=true | PASS | pilot ON, env=SAFE_STAGING |
| 3 | getUserNotifications: pilot total <= legacy total (filtered) | PASS | legacy=6 pilot=5 |
| 4 | getUserNotifications: pilot excludes NULL-tenant legacy row | PASS | pilotIds=5 ids |
| 5 | getUserNotifications: legacy includes NULL-tenant legacy row | PASS | legacyIds.includes legacy=true |
| 6 | getUnreadCount: pilot <= legacy | PASS | legacy=5 pilot=4 |
| 7 | wasHighBalanceAlertRecentlySent: legacy true (any tenant), pilot true (tenant A row exists) | PASS | legacy=true pilot=true |
| 8 | markAsRead(missing-id): pilot raises NotFoundException; legacy refuses (NotFoundException since Phase 1.3) | PASS | legacy=NotFoundException pilot=NotFoundException |
| 9 | getOrCreatePreferences: returns identical preferences id (per-user global record) | PASS | legacy=04f80cfe-271e-40a4-9a94-b5f6e5bed4ed pilot=04f80cfe-271e-40a4-9a94-b5f6e5bed4ed |
| 10 | markAllAsRead pilot ON: tenant A unread → 0; tenant B unread unchanged | PASS | A: 4→0; B: 3→3 |
| 11 | response shape preserved ({ data: [...], total: number }) | PASS | arrays + numeric total in both modes |