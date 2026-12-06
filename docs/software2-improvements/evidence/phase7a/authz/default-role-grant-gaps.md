# Default-role grant gaps under BD-07 (role AND permission)

Read-only analysis. Generated from `prisma/sync-permissions.ts` (the default role grants of a fresh install / permission sync) and `scripts/security/route-authorization-inventory.mjs` (the declared requirements of every route). A gap is a route whose `@Roles` lists the role but whose `@RequirePermission` names a permission that role does not hold by default. Under the approved BD-07 rule (1.4) such a route now **refuses** that role (fail closed; previously the listed role was enough).

Routes with both a role list and a permission: 312. Gaps (route × role): 252.

By role: Compliance Officer 24, HR Manager 99, Recruiter 61, Finance 55, Agency Manager 1, Agency User 6, Officer 1, Read Only 5.

Nothing was granted or changed. Production grants may differ from the defaults (Phase 7B item 11). Deciding the intended grants per role is a pending business decision (`08`).

| Role | Missing permission | Routes | Routes refused |
|---|---|---|---|
| Agency Manager | applicants:delete | 1 | `POST /applicants/:id/delete-request` |
| Agency User | applicants:delete | 1 | `POST /applicants/:id/delete-request` |
| Agency User | users:create | 1 | `POST /users/me/photo` |
| Agency User | users:read | 1 | `GET /users/me` |
| Agency User | users:update | 3 | `PATCH /users/profile`, `PATCH /users/preferences`, `PATCH /users/me/profile` |
| Compliance Officer | agencies:read | 5 | `GET /agencies`, `GET /agencies/:id`, `GET /agencies/:id/users`, `GET /agencies/:id/employees`, `GET /agencies/:id/stats` |
| Compliance Officer | applicants:export | 2 | `GET /applicants/export/csv`, `GET /applicants/export/xlsx` |
| Compliance Officer | applicants:update | 2 | `PATCH /applicants/:id/stage`, `PATCH /applicants/:id/owner` |
| Compliance Officer | compliance:update | 1 | `PATCH /compliance/alerts/:id` |
| Compliance Officer | finance:read | 1 | `GET /employees/:id/financial-profile` |
| Compliance Officer | recycle-bin:create | 1 | `POST /recycle-bin/:entityType/:id/restore` |
| Compliance Officer | reports:create | 1 | `POST /reports/:id/export` |
| Compliance Officer | settings:read | 1 | `GET /company-profiles/:id` |
| Compliance Officer | users:create | 1 | `POST /users/me/photo` |
| Compliance Officer | users:read | 1 | `GET /users/me` |
| Compliance Officer | users:update | 3 | `PATCH /users/profile`, `PATCH /users/preferences`, `PATCH /users/me/profile` |
| Compliance Officer | vehicles:export | 3 | `GET /vehicles/export/excel`, `GET /vehicles/maintenance/records/export/excel`, `GET /vehicles/maintenance/records/export/pdf` |
| Compliance Officer | workflow:create | 2 | `POST /workflow/work-permits`, `POST /workflow/visas` |
| Finance | applicants:export | 2 | `GET /applicants/export/csv`, `GET /applicants/export/xlsx` |
| Finance | attendance:create | 1 | `POST /attendance/locked-periods` |
| Finance | attendance:delete | 1 | `DELETE /attendance/locked-periods/:id` |
| Finance | compliance:read | 1 | `GET /compliance/dashboard` |
| Finance | documents:create | 1 | `POST /documents/bulk-download` |
| Finance | documents:read | 6 | `GET /documents`, `GET /documents/kpis`, `GET /documents/counters`, `GET /documents/entity/:entityType/:entityId`, `GET /documents/:id`, `GET /documents/:id/file` |
| Finance | job-ads:read | 3 | `GET /job-ads/constants`, `GET /job-ads`, `GET /job-ads/:id` |
| Finance | reports:create | 3 | `POST /reports`, `PUT /reports/:id`, `POST /reports/:id/export` |
| Finance | reports:delete | 1 | `DELETE /reports/:id` |
| Finance | settings:create | 2 | `POST /company-profiles`, `POST /settings/transaction-types` |
| Finance | settings:delete | 2 | `DELETE /company-profiles/:id`, `DELETE /settings/transaction-types/:id` |
| Finance | settings:read | 1 | `GET /company-profiles/:id` |
| Finance | settings:update | 2 | `PATCH /company-profiles/:id`, `PATCH /settings/transaction-types/:id` |
| Finance | users:create | 1 | `POST /users/me/photo` |
| Finance | users:read | 1 | `GET /users/me` |
| Finance | users:update | 3 | `PATCH /users/profile`, `PATCH /users/preferences`, `PATCH /users/me/profile` |
| Finance | vehicles:export, vehicles:read | 3 | `GET /vehicles/export/excel`, `GET /vehicles/maintenance/records/export/excel`, `GET /vehicles/maintenance/records/export/pdf` |
| Finance | vehicles:read | 11 | `GET /vehicles`, `GET /vehicles/stats`, `GET /vehicles/maintenance/types`, `GET /vehicles/maintenance/records`, `GET /vehicles/maintenance/records/:id`, `GET /vehicles/maintenance/records/:id/attachments`, `GET /vehicles/workshops`, `GET /vehicles/workshops/:id`, `GET /vehicles/:id`, `GET /vehicles/:vehicleId/drivers`, `GET /vehicles/:vehicleId/documents/:docId/file` |
| Finance | workflow:read | 10 | `GET /workflows`, `GET /workflows/:id`, `GET /workflows/:id/board`, `GET /workflows/:id/candidates`, `GET /workflows/:id/stats`, `GET /workflows/:id/access-users`, `GET /workflows/stages/:stageId/details`, `GET /workflows/candidate/:candidateId/assignments`, `GET /workflows/candidate/:candidateId/notes`, `GET /workflows/employee/:employeeId/assignments` |
| HR Manager | agencies:create | 1 | `POST /agencies` |
| HR Manager | agencies:manage-permissions | 1 | `GET /agencies/:id/permission-overrides` |
| HR Manager | applicants:delete | 3 | `DELETE /applicants/:id`, `POST /applicants/delete-requests`, `PATCH /applicants/delete-requests/:requestId` |
| HR Manager | attendance:create | 4 | `POST /attendance`, `POST /attendance/bulk`, `POST /attendance/bulk-apply`, `POST /attendance/locked-periods` |
| HR Manager | attendance:delete | 3 | `DELETE /attendance/locked-periods/:id`, `DELETE /attendance/:id`, `DELETE /attendance/employees/:employeeId/month/:year/:month` |
| HR Manager | attendance:update | 3 | `PATCH /attendance/:id`, `DELETE /attendance/:id/attachments/:documentId`, `POST /attendance/:id/clear` |
| HR Manager | compliance:update | 1 | `PATCH /compliance/alerts/:id` |
| HR Manager | finance:create | 1 | `POST /finance` |
| HR Manager | finance:delete | 1 | `DELETE /finance/:id` |
| HR Manager | finance:export | 1 | `GET /finance/export` |
| HR Manager | finance:read | 10 | `GET /applicants/:id/financial`, `GET /employees/:id/financial-profile`, `GET /finance/constants`, `GET /finance`, `GET /finance/totals/:entityType/:entityId`, `GET /finance/person/:applicantId`, `GET /finance/bulk/:batchId`, `GET /finance/:id`, `GET /finance/:id/history`, `GET /finance/:id/attachments/:attachmentId/file` |
| HR Manager | finance:update | 4 | `PATCH /applicants/:id/financial`, `PATCH /finance/:id`, `POST /finance/:id/attachments`, `DELETE /finance/:id/attachments/:attachmentId` |
| HR Manager | job-ads:delete | 1 | `DELETE /job-ads/:id` |
| HR Manager | recycle-bin:create | 1 | `POST /recycle-bin/:entityType/:id/restore` |
| HR Manager | reports:create | 3 | `POST /reports`, `PUT /reports/:id`, `POST /reports/:id/export` |
| HR Manager | reports:delete | 1 | `DELETE /reports/:id` |
| HR Manager | roles:read | 3 | `GET /roles`, `GET /roles/permissions-matrix`, `GET /roles/:id` |
| HR Manager | settings:create | 6 | `POST /company-profiles`, `POST /settings/job-types`, `POST /settings/transaction-types`, `POST /settings/work-history-event-types`, `POST /settings/document-types`, `POST /settings/notification-rules` |
| HR Manager | settings:delete | 1 | `DELETE /company-profiles/:id` |
| HR Manager | settings:read | 2 | `GET /company-profiles/:id`, `GET /contracts/settings/document-types` |
| HR Manager | settings:update | 7 | `PATCH /company-profiles/:id`, `PUT /contracts/settings/document-types`, `PATCH /settings/job-types/:id`, `PATCH /settings/transaction-types/:id`, `PATCH /settings/work-history-event-types/:id`, `PATCH /settings/document-types/:id`, `PATCH /settings/notification-rules/:id` |
| HR Manager | vehicles:create | 7 | `POST /vehicles/maintenance/types`, `POST /vehicles/maintenance/records`, `POST /vehicles/maintenance/records/:id/attachments`, `POST /vehicles/workshops`, `POST /vehicles`, `POST /vehicles/:vehicleId/drivers`, `POST /vehicles/:vehicleId/documents` |
| HR Manager | vehicles:delete | 7 | `DELETE /vehicles/maintenance/types/:id`, `DELETE /vehicles/maintenance/records/:id`, `DELETE /vehicles/maintenance/attachments/:id`, `DELETE /vehicles/workshops/:id`, `DELETE /vehicles/:id`, `DELETE /vehicles/:vehicleId/drivers/:assignmentId`, `DELETE /vehicles/:vehicleId/documents/:docId` |
| HR Manager | vehicles:export | 3 | `GET /vehicles/export/excel`, `GET /vehicles/maintenance/records/export/excel`, `GET /vehicles/maintenance/records/export/pdf` |
| HR Manager | vehicles:update | 5 | `PATCH /vehicles/maintenance/types/:id`, `PATCH /vehicles/maintenance/records/:id`, `PATCH /vehicles/workshops/:id`, `PATCH /vehicles/:id`, `PATCH /vehicles/:vehicleId/documents/:docId` |
| HR Manager | workflow:create | 14 | `GET /workflows/unassigned-candidates`, `POST /workflows`, `POST /workflows/:id/copy`, `POST /workflows/:id/access-users/:userId`, `POST /workflows/:id/stages`, `POST /workflows/assign`, `POST /workflows/assign-bulk`, `POST /workflows/assign-employee`, `POST /workflows/employee/:employeeId/stages/:stageId/approve`, `POST /workflows/assignments/:assignmentId/advance`, `POST /workflows/progress/:progressId/notes`, `POST /workflows/progress/:progressId/approve`, `POST /workflow/work-permits`, `POST /workflow/visas` |
| HR Manager | workflow:delete | 5 | `DELETE /workflows/:id/access-users/:userId`, `DELETE /workflows/stages/:stageId`, `DELETE /workflows/candidate/:candidateId/assignments/:assignmentId`, `DELETE /workflows/employee/:employeeId/assignments/:workflowId`, `DELETE /workflows/notes/:noteId` |
| Officer | (role not in default sync) | 1 | `GET /company-profiles` |
| Read Only | documents:create | 1 | `POST /documents/bulk-download` |
| Read Only | users:create | 1 | `POST /users/me/photo` |
| Read Only | users:update | 3 | `PATCH /users/profile`, `PATCH /users/preferences`, `PATCH /users/me/profile` |
| Recruiter | attendance:create | 3 | `POST /attendance`, `POST /attendance/bulk`, `POST /attendance/bulk-apply` |
| Recruiter | attendance:delete | 2 | `DELETE /attendance/:id`, `DELETE /attendance/employees/:employeeId/month/:year/:month` |
| Recruiter | attendance:update | 3 | `PATCH /attendance/:id`, `DELETE /attendance/:id/attachments/:documentId`, `POST /attendance/:id/clear` |
| Recruiter | employees:update | 11 | `POST /employees/:employeeId/contracts`, `POST /employees/:employeeId/contracts/with-document`, `PATCH /employees/:employeeId/contracts/:contractId`, `PATCH /employees/:employeeId/contracts/:contractId/with-document`, `POST /employees/:employeeId/contracts/:contractId/end`, `DELETE /employees/:employeeId/contracts/:contractId`, `POST /employees/:employeeId/work-history`, `PATCH /employees/:employeeId/work-history/:entryId`, `DELETE /employees/:employeeId/work-history/:entryId`, `POST /employees/:employeeId/work-history/:entryId/attachments`, `DELETE /employees/:employeeId/work-history/:entryId/attachments/:attachmentId` |
| Recruiter | finance:read | 9 | `GET /applicants/:id/financial`, `GET /finance/constants`, `GET /finance`, `GET /finance/totals/:entityType/:entityId`, `GET /finance/person/:applicantId`, `GET /finance/bulk/:batchId`, `GET /finance/:id`, `GET /finance/:id/history`, `GET /finance/:id/attachments/:attachmentId/file` |
| Recruiter | job-ads:delete | 1 | `DELETE /job-ads/:id` |
| Recruiter | users:create | 1 | `POST /users/me/photo` |
| Recruiter | users:read | 1 | `GET /users/me` |
| Recruiter | users:update | 3 | `PATCH /users/profile`, `PATCH /users/preferences`, `PATCH /users/me/profile` |
| Recruiter | vehicles:read | 11 | `GET /vehicles`, `GET /vehicles/stats`, `GET /vehicles/maintenance/types`, `GET /vehicles/maintenance/records`, `GET /vehicles/maintenance/records/:id`, `GET /vehicles/maintenance/records/:id/attachments`, `GET /vehicles/workshops`, `GET /vehicles/workshops/:id`, `GET /vehicles/:id`, `GET /vehicles/:vehicleId/drivers`, `GET /vehicles/:vehicleId/documents/:docId/file` |
| Recruiter | workflow:create | 8 | `GET /workflows/unassigned-candidates`, `POST /workflows/assign`, `POST /workflows/assign-bulk`, `POST /workflows/assign-employee`, `POST /workflows/employee/:employeeId/stages/:stageId/approve`, `POST /workflows/assignments/:assignmentId/advance`, `POST /workflows/progress/:progressId/notes`, `POST /workflows/progress/:progressId/approve` |
| Recruiter | workflow:delete | 3 | `DELETE /workflows/candidate/:candidateId/assignments/:assignmentId`, `DELETE /workflows/employee/:employeeId/assignments/:workflowId`, `DELETE /workflows/notes/:noteId` |
| Recruiter | workflow:update | 5 | `PATCH /workflows/employee/:employeeId/current-stage`, `PATCH /workflows/progress/:progressId`, `POST /workflows/progress/:progressId/complete`, `PATCH /workflows/progress/:progressId/flag`, `PATCH /workflow/employees/:id/current-stage` |
