# PlatformOnly composition (REV-081)

Catalog: `prisma/permissions/permission-catalog.json` (PRE_RBAC_DEFAULTS). Routes: 62. Level alone suffices: 0. Unusable: 0.

| Method | Path | Level | Roles | Permissions | Satisfied by (catalog roles) |
|---|---|---|---|---|---|
| POST | `/agencies/bulk-assign-unassigned-tenant` | SUPER | System Admin | agencies:update | System Admin |
| POST | `/backup` | SUPER | System Admin | — | System Admin |
| POST | `/backup/direct-download` | SUPER | System Admin | — | System Admin |
| GET | `/backup/direct-history` | SUPER | System Admin | — | System Admin |
| GET | `/backup` | SUPER | System Admin | — | System Admin |
| GET | `/backup/status` | SUPER | System Admin | — | System Admin |
| GET | `/backup/schedule` | SUPER | System Admin | — | System Admin |
| POST | `/backup/storage-purge` | SUPER | System Admin | — | System Admin |
| GET | `/backup/preflight` | SUPER | System Admin | — | System Admin |
| GET | `/backup/legacy-inventory` | SUPER | System Admin | — | System Admin |
| POST | `/backup/legacy-inventory` | SUPER | System Admin | — | System Admin |
| POST | `/backup/reconcile` | SUPER | System Admin | — | System Admin |
| GET | `/backup/:id` | SUPER | System Admin | — | System Admin |
| GET | `/backup/:id/preview` | SUPER | System Admin | — | System Admin |
| POST | `/backup/:id/verify` | SUPER | System Admin | — | System Admin |
| GET | `/backup/:id/download` | SUPER | System Admin | — | System Admin |
| POST | `/backup/:id/restore` | SUPER | System Admin | — | System Admin |
| DELETE | `/backup/:id` | SUPER | System Admin | — | System Admin |
| PUT | `/contracts/settings/document-types` | OPERATOR | System Admin, HR Manager | settings:update | System Admin |
| POST | `/contracts/settings/run-status-sweep` | OPERATOR | System Admin | employees:update | System Admin |
| DELETE | `/logs` | SUPER | System Admin | logs:delete | System Admin |
| POST | `/notifications/admin/document-digest/send-me` | OPERATOR | System Admin | — | System Admin |
| POST | `/notifications/admin/document-digest/send-all` | SUPER | System Admin | — | System Admin |
| GET | `/notifications/admin/document-digest/runs` | OPERATOR | System Admin | — | System Admin |
| GET | `/notifications/admin/document-digest/schedule` | OPERATOR | System Admin | — | System Admin |
| PUT | `/notifications/admin/document-digest/schedule` | OPERATOR | System Admin | — | System Admin |
| GET | `/notifications/admin/role-defaults` | OPERATOR | System Admin | — | System Admin |
| GET | `/notifications/admin/role-defaults/:roleId` | OPERATOR | System Admin | — | System Admin |
| PUT | `/notifications/admin/role-defaults/:roleId` | OPERATOR | System Admin | — | System Admin |
| POST | `/notifications/admin/maintenance` | OPERATOR | System Admin | — | System Admin |
| POST | `/notifications/admin/audit-alert` | OPERATOR | System Admin | — | System Admin |
| POST | `/notifications/admin/bulk-job-result` | OPERATOR | System Admin | — | System Admin |
| POST | `/notifications/admin/version-updated` | OPERATOR | System Admin | — | System Admin |
| GET | `/recycle-bin/cleanup/preview` | SUPER | System Admin | recycle-bin:read | System Admin |
| POST | `/recycle-bin/cleanup/execute` | SUPER | System Admin | recycle-bin:create | System Admin |
| POST | `/roles` | OPERATOR | System Admin | roles:create | System Admin |
| PATCH | `/roles/:id` | OPERATOR | System Admin | roles:update | System Admin |
| DELETE | `/roles/:id` | SUPER | System Admin | roles:delete | System Admin |
| PATCH | `/settings` | OPERATOR | System Admin | settings:update | System Admin |
| PATCH | `/settings/vehicle/:key` | OPERATOR | System Admin | settings:update | System Admin |
| POST | `/settings/job-types` | OPERATOR | System Admin, HR Manager | settings:create | System Admin |
| PATCH | `/settings/job-types/:id` | OPERATOR | System Admin, HR Manager | settings:update | System Admin |
| DELETE | `/settings/job-types/:id` | OPERATOR | System Admin | settings:delete | System Admin |
| POST | `/settings/transaction-types` | OPERATOR | System Admin, HR Manager, Finance | settings:create | System Admin |
| PATCH | `/settings/transaction-types/:id` | OPERATOR | System Admin, HR Manager, Finance | settings:update | System Admin |
| POST | `/settings/work-history-event-types` | OPERATOR | System Admin, HR Manager | settings:create | System Admin |
| PATCH | `/settings/work-history-event-types/:id` | OPERATOR | System Admin, HR Manager | settings:update | System Admin |
| DELETE | `/settings/work-history-event-types/:id` | OPERATOR | System Admin | settings:delete | System Admin |
| DELETE | `/settings/transaction-types/:id` | OPERATOR | System Admin, Finance | settings:delete | System Admin |
| POST | `/settings/document-types` | OPERATOR | System Admin, HR Manager | settings:create | System Admin |
| PATCH | `/settings/document-types/:id` | OPERATOR | System Admin, HR Manager | settings:update | System Admin |
| DELETE | `/settings/document-types/:id` | OPERATOR | System Admin | settings:delete | System Admin |
| POST | `/settings/workflow-stages` | OPERATOR | System Admin | settings:create | System Admin |
| PATCH | `/settings/workflow-stages/reorder` | OPERATOR | System Admin | settings:update | System Admin |
| PATCH | `/settings/workflow-stages/:id` | OPERATOR | System Admin | settings:update | System Admin |
| DELETE | `/settings/workflow-stages/:id` | SUPER | System Admin | settings:delete | System Admin |
| POST | `/settings/branding/logo` | OPERATOR | System Admin | settings:create | System Admin |
| PATCH | `/settings/system-info` | OPERATOR | System Admin | settings:update | System Admin |
| PUT | `/settings/notifications/expiry-reminder-days` | OPERATOR | System Admin | settings:update | System Admin |
| POST | `/settings/notification-rules` | OPERATOR | System Admin, HR Manager | settings:create | System Admin |
| PATCH | `/settings/notification-rules/:id` | OPERATOR | System Admin, HR Manager | settings:update | System Admin |
| DELETE | `/settings/notification-rules/:id` | OPERATOR | System Admin | settings:delete | System Admin |
