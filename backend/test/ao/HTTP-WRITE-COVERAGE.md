# مسارات الطلبات في وضع AO‑1

لإعادة إنتاج هذا الجدول من مجلد backend شغّل `node test/ao/http-inventory.mjs --markdown`.

يقارن الفحص نوع الطلب ومساره بين تعريفات POST وPATCH وPUT وDELETE في ملفات المتحكمات المعتادة ومعالجات AO‑1 المباشرة. يتجاهل أسماء معاملات المسار.

يقيس الجدول وجود معالج مباشر في الكود فقط. تشمل المسارات التصدير وطلبات الإدارة، ويبقى التنفيذ مشروطًا بصلاحيات المستخدم والمؤسسة وحالة السجل. لا يثبت العدّ النشر أو نجاح الاختبارات. لا يشمل مهام الخلفية أو إصدار التراجع.

يتحقق [اختبار الحدود](./recycle-http.mjs) من رفض العمليات الخمس أدناه برمز 503. تظل الاستعادة الفردية مقيدة بصلاحية السجل الأصلي، ويُرفض الحذف الذي يتسبب في فقد سجلات مرتبطة. يستخدم [اختبار النسخ](./backup-http.mjs) بدائل محلية لعمليات التخزين والنسخ الخارجية.

| المجموعة | الإجمالي | معالج مباشر | محظور |
| --- | ---: | ---: | ---: |
| `agencies` | 8 | 7 | 1 |
| `applicants` | 18 | 18 | 0 |
| `application-drafts` | 7 | 7 | 0 |
| `appointments` | 4 | 4 | 0 |
| `attendance` | 10 | 10 | 0 |
| `auth` | 15 | 15 | 0 |
| `backup` | 8 | 7 | 1 |
| `company-profiles` | 3 | 3 | 0 |
| `compliance` | 1 | 1 | 0 |
| `contracts/settings` | 2 | 2 | 0 |
| `employees/:employeeId/contracts` | 6 | 6 | 0 |
| `document-procurements` | 1 | 1 | 0 |
| `documents` | 13 | 13 | 0 |
| `employees/:employeeId/work-history` | 5 | 5 | 0 |
| `employees` | 9 | 9 | 0 |
| `finance` | 10 | 10 | 0 |
| `job-ads` | 3 | 3 | 0 |
| `logs` | 2 | 2 | 0 |
| `notifications/admin` | 8 | 8 | 0 |
| `notifications` | 10 | 10 | 0 |
| `workflows` | 25 | 23 | 2 |
| `profile-notes` | 9 | 9 | 0 |
| `recycle-bin` | 3 | 2 | 1 |
| `reports` | 9 | 9 | 0 |
| `roles` | 3 | 3 | 0 |
| `_platform/admin/grants` | 2 | 2 | 0 |
| `settings` | 24 | 24 | 0 |
| `tenants/:id/memberships` | 3 | 3 | 0 |
| `tenants` | 6 | 6 | 0 |
| `users` | 15 | 15 | 0 |
| `vehicles` | 19 | 19 | 0 |
| `workflow` | 6 | 6 | 0 |
| **المجموع** | **267** | **262** | **5** |

## التفاصيل

| الطلب | التعريف الأصلي | معالج AO‑1 المباشر |
| --- | --- | --- |
| `POST /agencies` | [`AgenciesController.create`](../../src/agencies/agencies.controller.ts#L79) | [`AgencyRoutes.create`](../../src/ao/agency-routes.ts#L86) |
| `PATCH /agencies/:id` | [`AgenciesController.update`](../../src/agencies/agencies.controller.ts#L92) | [`AgencyRoutes.edit`](../../src/ao/agency-routes.ts#L104) |
| `POST /agencies/bulk-assign-unassigned-tenant` | [`AgenciesController.bulkAssignUnassignedTenant`](../../src/agencies/agencies.controller.ts#L104) | إسناد جماعي يغيّر ملكية السجلات التاريخية، محظور بموجب [تعليمات المشروع](../../../AGENTS.md) |
| `POST /agencies/:id/permission-overrides` | [`AgenciesController.setPermissionOverride`](../../src/agencies/agencies.controller.ts#L132) | [`AgencyRoutes.grant`](../../src/ao/agency-routes.ts#L212) |
| `DELETE /agencies/:id/permission-overrides/:permission` | [`AgenciesController.removePermissionOverride`](../../src/agencies/agencies.controller.ts#L145) | [`AgencyRoutes.clear`](../../src/ao/agency-routes.ts#L218) |
| `PATCH /agencies/:id/logo` | [`AgenciesController.uploadLogo`](../../src/agencies/agencies.controller.ts#L158) | [`AgencyRoutes.logo`](../../src/ao/agency-routes.ts#L120) |
| `DELETE /agencies/:id` | [`AgenciesController.remove`](../../src/agencies/agencies.controller.ts#L173) | [`AgencyRoutes.remove`](../../src/ao/agency-routes.ts#L139) |
| `PATCH /agencies/:id/manager` | [`AgenciesController.setManager`](../../src/agencies/agencies.controller.ts#L183) | [`R2WriteRoutes.manager`](../../src/ao/write-routes.ts#L578) |
| `POST /applicants/public/submit` | [`ApplicantsController.publicSubmit`](../../src/applicants/applicants.controller.ts#L84) | [`R2WriteRoutes.submit`](../../src/ao/write-routes.ts#L542) |
| `POST /applicants` | [`ApplicantsController.create`](../../src/applicants/applicants.controller.ts#L93) | [`ApplicantRoutes.create`](../../src/ao/applicant-routes.ts#L66) |
| `PATCH /applicants/:id` | [`ApplicantsController.update`](../../src/applicants/applicants.controller.ts#L105) | [`ApplicantRoutes.update`](../../src/ao/applicant-routes.ts#L72) |
| `PATCH /applicants/:id/photo` | [`ApplicantsController.uploadPhoto`](../../src/applicants/applicants.controller.ts#L115) | [`ApplicantRoutes.photo`](../../src/ao/applicant-routes.ts#L78) |
| `PATCH /applicants/:id/status` | [`ApplicantsController.updateStatus`](../../src/applicants/applicants.controller.ts#L131) | [`ApplicantRoutes.status`](../../src/ao/applicant-routes.ts#L89) |
| `PATCH /applicants/:id/stage` | [`ApplicantsController.setCurrentStage`](../../src/applicants/applicants.controller.ts#L142) | [`ApplicantRoutes.stage`](../../src/ao/applicant-routes.ts#L100) |
| `PATCH /applicants/:id/owner` | [`ApplicantsController.assignOwner`](../../src/applicants/applicants.controller.ts#L155) | [`R2WriteRoutes.assign`](../../src/ao/write-routes.ts#L585) |
| `POST /applicants/:id/approve` | [`ApplicantsController.approveApplicant`](../../src/applicants/applicants.controller.ts#L171) | [`ApplicantRoutes.approve`](../../src/ao/applicant-routes.ts#L134) |
| `POST /applicants/:id/reject` | [`ApplicantsController.rejectApplicant`](../../src/applicants/applicants.controller.ts#L182) | [`ApplicantRoutes.reject`](../../src/ao/applicant-routes.ts#L140) |
| `POST /applicants/:id/convert-to-candidate` | [`ApplicantsController.convertLeadToCandidate`](../../src/applicants/applicants.controller.ts#L194) | [`ApplicantRoutes.promote`](../../src/ao/applicant-routes.ts#L147) |
| `PATCH /applicants/:id/agency` | [`ApplicantsController.reassignAgency`](../../src/applicants/applicants.controller.ts#L205) | [`ApplicantRoutes.assign`](../../src/ao/applicant-routes.ts#L153) |
| `PATCH /applicants/:id/financial` | [`ApplicantsController.upsertFinancialProfile`](../../src/applicants/applicants.controller.ts#L225) | [`ApplicantRoutes.money`](../../src/ao/applicant-routes.ts#L159) |
| `POST /applicants/bulk-action` | [`ApplicantsController.bulkAction`](../../src/applicants/applicants.controller.ts#L252) | [`ConversionRoutes.bulk`](../../src/ao/conversion-routes.ts#L38) |
| `POST /applicants/:id/convert` | [`ApplicantsController.convertToEmployee`](../../src/applicants/applicants.controller.ts#L359) | [`ConversionRoutes.one`](../../src/ao/conversion-routes.ts#L26) |
| `DELETE /applicants/:id` | [`ApplicantsController.remove`](../../src/applicants/applicants.controller.ts#L370) | [`ApplicantRoutes.delete`](../../src/ao/applicant-routes.ts#L182) |
| `POST /applicants/delete-requests` | [`ApplicantsController.getDeleteRequests`](../../src/applicants/applicants.controller.ts#L381) | [`ApplicantRoutes.requests`](../../src/ao/applicant-routes.ts#L208) |
| `PATCH /applicants/delete-requests/:requestId` | [`ApplicantsController.reviewDeleteRequest`](../../src/applicants/applicants.controller.ts#L389) | [`ApplicantRoutes.review`](../../src/ao/applicant-routes.ts#L235) |
| `POST /applicants/:id/delete-request` | [`ApplicantsController.requestDelete`](../../src/applicants/applicants.controller.ts#L404) | [`ApplicantRoutes.request`](../../src/ao/applicant-routes.ts#L187) |
| `PUT /application-drafts/mine` | [`ApplicationDraftsController.saveMine`](../../src/application-drafts/application-drafts.controller.ts#L44) | [`DraftRoutes.save`](../../src/ao/draft-routes.ts#L255) |
| `DELETE /application-drafts/mine` | [`ApplicationDraftsController.deleteMine`](../../src/application-drafts/application-drafts.controller.ts#L55) | [`DraftRoutes.discard`](../../src/ao/draft-routes.ts#L263) |
| `POST /application-drafts/mine/submit` | [`ApplicationDraftsController.submitMine`](../../src/application-drafts/application-drafts.controller.ts#L63) | [`DraftRoutes.submit`](../../src/ao/draft-routes.ts#L323) |
| `POST /application-drafts/mine/photo` | [`ApplicationDraftsController.uploadPhoto`](../../src/application-drafts/application-drafts.controller.ts#L80) | [`DraftRoutes.photo`](../../src/ao/draft-routes.ts#L267) |
| `DELETE /application-drafts/mine/photo` | [`ApplicationDraftsController.deletePhoto`](../../src/application-drafts/application-drafts.controller.ts#L124) | [`DraftRoutes.clearPhoto`](../../src/ao/draft-routes.ts#L274) |
| `POST /application-drafts/mine/documents` | [`ApplicationDraftsController.uploadDocument`](../../src/application-drafts/application-drafts.controller.ts#L133) | [`DraftRoutes.document`](../../src/ao/draft-routes.ts#L280) |
| `DELETE /application-drafts/mine/documents/:docId` | [`ApplicationDraftsController.deleteDocument`](../../src/application-drafts/application-drafts.controller.ts#L169) | [`DraftRoutes.remove`](../../src/ao/draft-routes.ts#L316) |
| `POST /appointments` | [`AppointmentsController.create`](../../src/appointments/appointments.controller.ts#L51) | [`CalendarRoutes.create`](../../src/ao/calendar-routes.ts#L177) |
| `PATCH /appointments/:id` | [`AppointmentsController.update`](../../src/appointments/appointments.controller.ts#L69) | [`CalendarRoutes.edit`](../../src/ao/calendar-routes.ts#L181) |
| `POST /appointments/:id/complete` | [`AppointmentsController.complete`](../../src/appointments/appointments.controller.ts#L75) | [`CalendarRoutes.complete`](../../src/ao/calendar-routes.ts#L185) |
| `POST /appointments/:id/cancel` | [`AppointmentsController.cancel`](../../src/appointments/appointments.controller.ts#L81) | [`CalendarRoutes.cancel`](../../src/ao/calendar-routes.ts#L189) |
| `POST /attendance` | [`AttendanceController.upsert`](../../src/attendance/attendance.controller.ts#L91) | [`PayrollRoutes.upsert`](../../src/ao/attendance.ts#L151) |
| `POST /attendance/bulk` | [`AttendanceController.bulkUpsert`](../../src/attendance/attendance.controller.ts#L100) | [`PayrollRoutes.bulk`](../../src/ao/attendance.ts#L158) |
| `POST /attendance/bulk-apply` | [`AttendanceController.bulkApply`](../../src/attendance/attendance.controller.ts#L110) | [`PayrollRoutes.apply`](../../src/ao/attendance.ts#L165) |
| `POST /attendance/locked-periods` | [`AttendanceController.lockPeriod`](../../src/attendance/attendance.controller.ts#L129) | [`LocksRoutes.lock`](../../src/ao/locks-routes.ts#L63) |
| `DELETE /attendance/locked-periods/:id` | [`AttendanceController.unlockPeriod`](../../src/attendance/attendance.controller.ts#L139) | [`LocksRoutes.unlock`](../../src/ao/locks-routes.ts#L101) |
| `PATCH /attendance/:id` | [`AttendanceController.update`](../../src/attendance/attendance.controller.ts#L149) | [`PayrollRoutes.update`](../../src/ao/attendance.ts#L172) |
| `DELETE /attendance/:id/attachments/:documentId` | [`AttendanceController.removeAttachment`](../../src/attendance/attendance.controller.ts#L158) | [`PayrollRoutes.attachment`](../../src/ao/attendance.ts#L194) |
| `DELETE /attendance/:id` | [`AttendanceController.remove`](../../src/attendance/attendance.controller.ts#L172) | [`PayrollRoutes.remove`](../../src/ao/attendance.ts#L187) |
| `POST /attendance/:id/clear` | [`AttendanceController.clear`](../../src/attendance/attendance.controller.ts#L186) | [`PayrollRoutes.clear`](../../src/ao/attendance.ts#L179) |
| `DELETE /attendance/employees/:employeeId/month/:year/:month` | [`AttendanceController.resetEmployeeMonth`](../../src/attendance/attendance.controller.ts#L197) | [`PayrollRoutes.reset`](../../src/ao/attendance.ts#L201) |
| `POST /auth/login` | [`AuthController.login`](../../src/auth/auth.controller.ts#L36) | [`R2WriteRoutes.legacy`](../../src/ao/write-routes.ts#L514) |
| `POST /auth/login-v2` | [`AuthController.loginV2`](../../src/auth/auth.controller.ts#L67) | [`R2WriteRoutes.login`](../../src/ao/write-routes.ts#L507) |
| `POST /auth/switch-tenant` | [`AuthController.switchTenant`](../../src/auth/auth.controller.ts#L81) | [`AccountRoutes.switch`](../../src/ao/account-routes.ts#L92) |
| `POST /auth/logout` | [`AuthController.logout`](../../src/auth/auth.controller.ts#L95) | [`R2WriteRoutes.logout`](../../src/ao/write-routes.ts#L614) |
| `POST /auth/refresh` | [`AuthController.refresh`](../../src/auth/auth.controller.ts#L114) | [`R2WriteRoutes.refresh`](../../src/ao/write-routes.ts#L521) |
| `POST /auth/change-password` | [`AuthController.changePassword`](../../src/auth/auth.controller.ts#L147) | [`AccountRoutes.password`](../../src/ao/account-routes.ts#L98) |
| `POST /auth/2fa/verify` | [`AuthController.verifyTwoFactor`](../../src/auth/auth.controller.ts#L167) | [`R2WriteRoutes.verify`](../../src/ao/write-routes.ts#L528) |
| `POST /auth/2fa/resend` | [`AuthController.resendTwoFactor`](../../src/auth/auth.controller.ts#L179) | [`R2WriteRoutes.resend`](../../src/ao/write-routes.ts#L535) |
| `POST /auth/2fa/enable` | [`AuthController.enableTwoFactor`](../../src/auth/auth.controller.ts#L188) | [`AccountRoutes.enable`](../../src/ao/account-routes.ts#L80) |
| `POST /auth/2fa/disable` | [`AuthController.disableTwoFactor`](../../src/auth/auth.controller.ts#L199) | [`AccountRoutes.disable`](../../src/ao/account-routes.ts#L86) |
| `POST /auth/activate` | [`AuthController.activateAccount`](../../src/auth/auth.controller.ts#L213) | [`R2WriteRoutes.activate`](../../src/ao/write-routes.ts#L459) |
| `POST /auth/forgot-password` | [`AuthController.forgotPassword`](../../src/auth/auth.controller.ts#L226) | [`R2WriteRoutes.forgot`](../../src/ao/write-routes.ts#L472) |
| `POST /auth/reset-password` | [`AuthController.resetPassword`](../../src/auth/auth.controller.ts#L237) | [`R2WriteRoutes.reset`](../../src/ao/write-routes.ts#L466) |
| `POST /auth/admin/reset-password/:userId` | [`AuthController.adminResetPassword`](../../src/auth/auth.controller.ts#L251) | [`R2WriteRoutes.adminReset`](../../src/ao/write-routes.ts#L478) |
| `POST /auth/resend-activation/:userId` | [`AuthController.resendActivation`](../../src/auth/auth.controller.ts#L268) | [`R2WriteRoutes.resendActivation`](../../src/ao/write-routes.ts#L484) |
| `POST /backup` | [`BackupController.createBackup`](../../src/backup/backup.controller.ts#L43) | [`BackupRoutes.create`](../../src/ao/backup-routes.ts#L165) |
| `POST /backup/direct-download` | [`BackupController.directDownload`](../../src/backup/backup.controller.ts#L50) | [`BackupRoutes.direct`](../../src/ao/backup-routes.ts#L170) |
| `POST /backup/storage-purge` | [`BackupController.runStoragePurge`](../../src/backup/backup.controller.ts#L98) | [`BackupRoutes.purge`](../../src/ao/backup-routes.ts#L204) |
| `POST /backup/legacy-inventory` | [`BackupController.legacyInventory`](../../src/backup/backup.controller.ts#L124) | [`BackupRoutes.inventory`](../../src/ao/backup-routes.ts#L181) |
| `POST /backup/reconcile` | [`BackupController.reconcile`](../../src/backup/backup.controller.ts#L130) | [`BackupRoutes.reconcile`](../../src/ao/backup-routes.ts#L186) |
| `POST /backup/:id/verify` | [`BackupController.verify`](../../src/backup/backup.controller.ts#L155) | [`BackupRoutes.verify`](../../src/ao/backup-routes.ts#L192) |
| `POST /backup/:id/restore` | [`BackupController.restore`](../../src/backup/backup.controller.ts#L192) | استعادة قاعدة البيانات تتطلب قاعدة جديدة معزولة وفق AO‑1 `9.8 |
| `DELETE /backup/:id` | [`BackupController.deleteBackup`](../../src/backup/backup.controller.ts#L205) | [`BackupRoutes.remove`](../../src/ao/backup-routes.ts#L198) |
| `POST /company-profiles` | [`CompanyProfilesController.create`](../../src/company-profiles/company-profiles.controller.ts#L46) | [`CompanyRoutes.create`](../../src/ao/company-routes.ts#L61) |
| `PATCH /company-profiles/:id` | [`CompanyProfilesController.update`](../../src/company-profiles/company-profiles.controller.ts#L53) | [`CompanyRoutes.update`](../../src/ao/company-routes.ts#L66) |
| `DELETE /company-profiles/:id` | [`CompanyProfilesController.remove`](../../src/company-profiles/company-profiles.controller.ts#L60) | [`CompanyRoutes.remove`](../../src/ao/company-routes.ts#L71) |
| `PATCH /compliance/alerts/:id` | [`ComplianceController.updateAlert`](../../src/compliance/compliance.controller.ts#L74) | [`OperationsRoutes.updateAlert`](../../src/ao/operations-routes.ts#L88) |
| `PUT /contracts/settings/document-types` | [`ContractsAdminController.setDocumentTypes`](../../src/contracts/contracts-admin.controller.ts#L29) | [`ContractRoutes.types`](../../src/ao/contract-routes.ts#L312) |
| `POST /contracts/settings/run-status-sweep` | [`ContractsAdminController.runStatusSweep`](../../src/contracts/contracts-admin.controller.ts#L47) | [`ContractRoutes.sweep`](../../src/ao/contract-routes.ts#L356) |
| `POST /employees/:employeeId/contracts` | [`ContractsController.create`](../../src/contracts/contracts.controller.ts#L35) | [`ContractRoutes.create`](../../src/ao/contract-routes.ts#L254) |
| `POST /employees/:employeeId/contracts/with-document` | [`ContractsController.createWithDocument`](../../src/contracts/contracts.controller.ts#L43) | [`ContractRoutes.createFile`](../../src/ao/contract-routes.ts#L259) |
| `PATCH /employees/:employeeId/contracts/:contractId` | [`ContractsController.update`](../../src/contracts/contracts.controller.ts#L59) | [`ContractRoutes.edit`](../../src/ao/contract-routes.ts#L271) |
| `PATCH /employees/:employeeId/contracts/:contractId/with-document` | [`ContractsController.updateWithDocument`](../../src/contracts/contracts.controller.ts#L72) | [`ContractRoutes.editFile`](../../src/ao/contract-routes.ts#L281) |
| `POST /employees/:employeeId/contracts/:contractId/end` | [`ContractsController.endContract`](../../src/contracts/contracts.controller.ts#L92) | [`ContractRoutes.end`](../../src/ao/contract-routes.ts#L294) |
| `DELETE /employees/:employeeId/contracts/:contractId` | [`ContractsController.remove`](../../src/contracts/contracts.controller.ts#L109) | [`ContractRoutes.remove`](../../src/ao/contract-routes.ts#L307) |
| `PUT /document-procurements` | [`DocumentProcurementController.set`](../../src/document-procurement/document-procurement.controller.ts#L37) | [`OperationsRoutes.track`](../../src/ao/operations-routes.ts#L62) |
| `POST /documents/bulk-download` | [`DocumentsController.bulkDownload`](../../src/documents/documents.controller.ts#L164) | [`DocumentRoutes.bulk`](../../src/ao/document-routes.ts#L86) |
| `POST /documents/public/upload` | [`DocumentsController.publicUpload`](../../src/documents/documents.controller.ts#L202) | [`R2WriteRoutes.upload`](../../src/ao/write-routes.ts#L548) |
| `POST /documents/upload` | [`DocumentsController.upload`](../../src/documents/documents.controller.ts#L241) | [`DocumentRoutes.create`](../../src/ao/document-routes.ts#L215) |
| `POST /documents/:id/renew` | [`DocumentsController.renew`](../../src/documents/documents.controller.ts#L276) | [`DocumentRoutes.renew`](../../src/ao/document-routes.ts#L222) |
| `POST /documents/:id/verify` | [`DocumentsController.verify`](../../src/documents/documents.controller.ts#L296) | [`DocumentRoutes.verify`](../../src/ao/document-routes.ts#L234) |
| `POST /documents/:id/revert-verification` | [`DocumentsController.revertVerification`](../../src/documents/documents.controller.ts#L317) | [`DocumentRoutes.undo`](../../src/ao/document-routes.ts#L261) |
| `PATCH /documents/:id` | [`DocumentsController.update`](../../src/documents/documents.controller.ts#L327) | [`DocumentRoutes.edit`](../../src/ao/document-routes.ts#L267) |
| `POST /documents/:id/archive` | [`DocumentsController.archive`](../../src/documents/documents.controller.ts#L338) | [`DocumentRoutes.archive`](../../src/ao/document-routes.ts#L286) |
| `POST /documents/:id/notifications/mute` | [`DocumentsController.muteNotifications`](../../src/documents/documents.controller.ts#L349) | [`R2WriteRoutes.mute`](../../src/ao/write-routes.ts#L599) |
| `DELETE /documents/:id/notifications/mute` | [`DocumentsController.unmuteNotifications`](../../src/documents/documents.controller.ts#L358) | [`R2WriteRoutes.unmute`](../../src/ao/write-routes.ts#L607) |
| `POST /documents/:id/unarchive` | [`DocumentsController.unarchive`](../../src/documents/documents.controller.ts#L367) | [`DocumentRoutes.restore`](../../src/ao/document-routes.ts#L299) |
| `DELETE /documents/:id` | [`DocumentsController.remove`](../../src/documents/documents.controller.ts#L378) | [`DocumentRoutes.remove`](../../src/ao/document-routes.ts#L320) |
| `POST /documents/type-permissions/:documentTypeId/:roleId` | [`DocumentsController.upsertDocTypePermission`](../../src/documents/documents.controller.ts#L397) | [`DocumentRoutes.permissions`](../../src/ao/document-routes.ts#L331) |
| `POST /employees/:employeeId/work-history` | [`EmployeeWorkHistoryController.create`](../../src/employee-work-history/employee-work-history.controller.ts#L36) | [`HistoryRoutes.create`](../../src/ao/history-routes.ts#L172) |
| `PATCH /employees/:employeeId/work-history/:entryId` | [`EmployeeWorkHistoryController.update`](../../src/employee-work-history/employee-work-history.controller.ts#L45) | [`HistoryRoutes.edit`](../../src/ao/history-routes.ts#L178) |
| `DELETE /employees/:employeeId/work-history/:entryId` | [`EmployeeWorkHistoryController.remove`](../../src/employee-work-history/employee-work-history.controller.ts#L58) | [`HistoryRoutes.remove`](../../src/ao/history-routes.ts#L189) |
| `POST /employees/:employeeId/work-history/:entryId/attachments` | [`EmployeeWorkHistoryController.addAttachment`](../../src/employee-work-history/employee-work-history.controller.ts#L71) | [`HistoryRoutes.addFile`](../../src/ao/history-routes.ts#L195) |
| `DELETE /employees/:employeeId/work-history/:entryId/attachments/:attachmentId` | [`EmployeeWorkHistoryController.removeAttachment`](../../src/employee-work-history/employee-work-history.controller.ts#L106) | [`HistoryRoutes.removeFile`](../../src/ao/history-routes.ts#L222) |
| `POST /employees/:id/agency-access` | [`EmployeesController.grantAgencyAccess`](../../src/employees/employees.controller.ts#L147) | [`StaffRoutes.grant`](../../src/ao/staff-routes.ts#L126) |
| `PATCH /employees/:id/agency-access/:agencyId` | [`EmployeesController.updateAgencyAccess`](../../src/employees/employees.controller.ts#L164) | [`StaffRoutes.edit`](../../src/ao/staff-routes.ts#L131) |
| `DELETE /employees/:id/agency-access/:agencyId` | [`EmployeesController.revokeAgencyAccess`](../../src/employees/employees.controller.ts#L177) | [`StaffRoutes.revoke`](../../src/ao/staff-routes.ts#L136) |
| `POST /employees` | [`EmployeesController.create`](../../src/employees/employees.controller.ts#L236) | [`R2WriteRoutes.createEmployee`](../../src/ao/write-routes.ts#L566) |
| `PATCH /employees/:id` | [`EmployeesController.update`](../../src/employees/employees.controller.ts#L251) | [`R2WriteRoutes.patchEmployee`](../../src/ao/write-routes.ts#L572) |
| `PATCH /employees/:id/photo` | [`EmployeesController.uploadPhoto`](../../src/employees/employees.controller.ts#L263) | [`StaffRoutes.photo`](../../src/ao/staff-routes.ts#L154) |
| `PATCH /employees/:id/status` | [`EmployeesController.updateStatus`](../../src/employees/employees.controller.ts#L277) | [`StaffRoutes.status`](../../src/ao/staff-routes.ts#L141) |
| `PATCH /employees/:id/profile-lock` | [`EmployeesController.setProfileLock`](../../src/employees/employees.controller.ts#L287) | [`R2WriteRoutes.profile`](../../src/ao/write-routes.ts#L592) |
| `DELETE /employees/:id` | [`EmployeesController.remove`](../../src/employees/employees.controller.ts#L304) | [`StaffRoutes.remove`](../../src/ao/staff-routes.ts#L177) |
| `POST /finance/bulk/preview` | [`FinanceController.bulkPreview`](../../src/finance/finance.controller.ts#L136) | [`OperationsRoutes.preview`](../../src/ao/operations-routes.ts#L32) |
| `POST /finance/bulk` | [`FinanceController.bulkConfirm`](../../src/finance/finance.controller.ts#L144) | [`OperationsRoutes.confirm`](../../src/ao/operations-routes.ts#L45) |
| `POST /finance` | [`FinanceController.create`](../../src/finance/finance.controller.ts#L182) | [`MoneyRoutes.create`](../../src/ao/money-routes.ts#L171) |
| `PATCH /finance/:id` | [`FinanceController.update`](../../src/finance/finance.controller.ts#L196) | [`MoneyRoutes.edit`](../../src/ao/money-routes.ts#L210) |
| `PATCH /finance/:id/status` | [`FinanceController.updateStatus`](../../src/finance/finance.controller.ts#L211) | [`MoneyRoutes.status`](../../src/ao/money-routes.ts#L243) |
| `DELETE /finance/:id` | [`FinanceController.remove`](../../src/finance/finance.controller.ts#L226) | [`MoneyRoutes.remove`](../../src/ao/money-routes.ts#L267) |
| `POST /finance/:id/deductions` | [`FinanceController.addDeduction`](../../src/finance/finance.controller.ts#L238) | [`MoneyRoutes.add`](../../src/ao/money-routes.ts#L282) |
| `DELETE /finance/deductions/:deductionId` | [`FinanceController.removeDeduction`](../../src/finance/finance.controller.ts#L251) | [`MoneyRoutes.undo`](../../src/ao/money-routes.ts#L334) |
| `POST /finance/:id/attachments` | [`FinanceController.addAttachment`](../../src/finance/finance.controller.ts#L262) | [`MoneyRoutes.attach`](../../src/ao/money-routes.ts#L379) |
| `DELETE /finance/:id/attachments/:attachmentId` | [`FinanceController.removeAttachment`](../../src/finance/finance.controller.ts#L304) | [`MoneyRoutes.detach`](../../src/ao/money-routes.ts#L415) |
| `POST /job-ads` | [`JobAdsController.create`](../../src/job-ads/job-ads.controller.ts#L118) | [`RequirementRoutes.createJobAd`](../../src/ao/requirement-routes.ts#L288) |
| `PATCH /job-ads/:id` | [`JobAdsController.update`](../../src/job-ads/job-ads.controller.ts#L129) | [`RequirementRoutes.updateJobAd`](../../src/ao/requirement-routes.ts#L294) |
| `DELETE /job-ads/:id` | [`JobAdsController.remove`](../../src/job-ads/job-ads.controller.ts#L144) | [`RequirementRoutes.deleteJobAd`](../../src/ao/requirement-routes.ts#L308) |
| `DELETE /logs` | [`LogsController.clearLogs`](../../src/logs/logs.controller.ts#L59) | [`LocksRoutes.clear`](../../src/ao/locks-routes.ts#L163) |
| `DELETE /logs/:id` | [`LogsController.deleteOne`](../../src/logs/logs.controller.ts#L78) | [`LocksRoutes.one`](../../src/ao/locks-routes.ts#L142) |
| `POST /notifications/admin/document-digest/send-me` | [`NotificationsAdminController.digestSendMe`](../../src/notifications/notifications-admin.controller.ts#L74) | [`BroadcastRoutes.mine`](../../src/ao/broadcast-routes.ts#L205) |
| `POST /notifications/admin/document-digest/send-all` | [`NotificationsAdminController.digestSendAll`](../../src/notifications/notifications-admin.controller.ts#L88) | [`BroadcastRoutes.all`](../../src/ao/broadcast-routes.ts#L213) |
| `PUT /notifications/admin/document-digest/schedule` | [`NotificationsAdminController.setDigestSchedule`](../../src/notifications/notifications-admin.controller.ts#L123) | [`BroadcastRoutes.schedule`](../../src/ao/broadcast-routes.ts#L130) |
| `PUT /notifications/admin/role-defaults/:roleId` | [`NotificationsAdminController.setRoleDefaults`](../../src/notifications/notifications-admin.controller.ts#L172) | [`BroadcastRoutes.defaults`](../../src/ao/broadcast-routes.ts#L114) |
| `POST /notifications/admin/maintenance` | [`NotificationsAdminController.announceMaintenance`](../../src/notifications/notifications-admin.controller.ts#L178) | [`BroadcastRoutes.maintenance`](../../src/ao/broadcast-routes.ts#L189) |
| `POST /notifications/admin/audit-alert` | [`NotificationsAdminController.announceAuditAlert`](../../src/notifications/notifications-admin.controller.ts#L216) | [`BroadcastRoutes.alert`](../../src/ao/broadcast-routes.ts#L193) |
| `POST /notifications/admin/bulk-job-result` | [`NotificationsAdminController.announceBulkJobResult`](../../src/notifications/notifications-admin.controller.ts#L250) | [`BroadcastRoutes.bulk`](../../src/ao/broadcast-routes.ts#L197) |
| `POST /notifications/admin/version-updated` | [`NotificationsAdminController.announceVersionUpdate`](../../src/notifications/notifications-admin.controller.ts#L293) | [`BroadcastRoutes.version`](../../src/ao/broadcast-routes.ts#L201) |
| `PATCH /notifications/:notificationId/read` | [`NotificationsController.markAsRead`](../../src/notifications/notifications.controller.ts#L95) | [`InboxRoutes.read`](../../src/ao/inbox-routes.ts#L162) |
| `PATCH /notifications/:notificationId/unread` | [`NotificationsController.markAsUnread`](../../src/notifications/notifications.controller.ts#L100) | [`InboxRoutes.unread`](../../src/ao/inbox-routes.ts#L166) |
| `PATCH /notifications/read-all` | [`NotificationsController.markAllAsRead`](../../src/notifications/notifications.controller.ts#L108) | [`InboxRoutes.all`](../../src/ao/inbox-routes.ts#L174) |
| `POST /notifications/mark-all-read` | [`NotificationsController.markAllAsReadPost`](../../src/notifications/notifications.controller.ts#L114) | [`InboxRoutes.mark`](../../src/ao/inbox-routes.ts#L178) |
| `POST /notifications/bulk-delete` | [`NotificationsController.bulkDelete`](../../src/notifications/notifications.controller.ts#L120) | [`InboxRoutes.bulkDismiss`](../../src/ao/inbox-routes.ts#L190) |
| `POST /notifications/bulk-mark-read` | [`NotificationsController.bulkMarkRead`](../../src/notifications/notifications.controller.ts#L127) | [`InboxRoutes.bulkRead`](../../src/ao/inbox-routes.ts#L182) |
| `POST /notifications/bulk-mark-unread` | [`NotificationsController.bulkMarkUnread`](../../src/notifications/notifications.controller.ts#L134) | [`InboxRoutes.bulkUnread`](../../src/ao/inbox-routes.ts#L186) |
| `DELETE /notifications/:notificationId` | [`NotificationsController.deleteOne`](../../src/notifications/notifications.controller.ts#L141) | [`InboxRoutes.dismiss`](../../src/ao/inbox-routes.ts#L170) |
| `PATCH /notifications/preferences` | [`NotificationsController.updatePreferences`](../../src/notifications/notifications.controller.ts#L151) | [`InboxRoutes.save`](../../src/ao/inbox-routes.ts#L199) |
| `PUT /notifications/preferences` | [`NotificationsController.updatePreferencesPut`](../../src/notifications/notifications.controller.ts#L158) | [`InboxRoutes.replace`](../../src/ao/inbox-routes.ts#L211) |
| `POST /workflows` | [`WorkflowController.createWorkflow`](../../src/pipeline/pipeline.controller.ts#L100) | [`PipelineRoutes.create`](../../src/ao/pipeline-routes.ts#L89) |
| `PATCH /workflows/:id` | [`WorkflowController.updateWorkflow`](../../src/pipeline/pipeline.controller.ts#L108) | [`PipelineRoutes.update`](../../src/ao/pipeline-routes.ts#L94) |
| `PATCH /workflows/:id/archive` | [`WorkflowController.archiveWorkflow`](../../src/pipeline/pipeline.controller.ts#L116) | [`PipelineRoutes.archive`](../../src/ao/pipeline-routes.ts#L105) |
| `POST /workflows/:id/copy` | [`WorkflowController.copyWorkflow`](../../src/pipeline/pipeline.controller.ts#L124) | [`PipelineRoutes.copy`](../../src/ao/pipeline-routes.ts#L128) |
| `DELETE /workflows/:id` | [`WorkflowController.deleteWorkflow`](../../src/pipeline/pipeline.controller.ts#L132) | [`PipelineRoutes.delete`](../../src/ao/pipeline-routes.ts#L168) |
| `POST /workflows/:id/access-users/:userId` | [`WorkflowController.addAccessUser`](../../src/pipeline/pipeline.controller.ts#L150) | [`PipelineRoutes.grant`](../../src/ao/pipeline-routes.ts#L192) |
| `DELETE /workflows/:id/access-users/:userId` | [`WorkflowController.removeAccessUser`](../../src/pipeline/pipeline.controller.ts#L158) | [`PipelineRoutes.revoke`](../../src/ao/pipeline-routes.ts#L206) |
| `POST /workflows/:id/stages` | [`WorkflowController.addStage`](../../src/pipeline/pipeline.controller.ts#L168) | [`PipelineRoutes.add`](../../src/ao/pipeline-routes.ts#L220) |
| `PATCH /workflows/:id/stages/reorder` | [`WorkflowController.reorderStages`](../../src/pipeline/pipeline.controller.ts#L176) | [`PipelineRoutes.order`](../../src/ao/pipeline-routes.ts#L225) |
| `PATCH /workflows/stages/:stageId` | [`WorkflowController.updateStage`](../../src/pipeline/pipeline.controller.ts#L192) | [`PipelineRoutes.stage`](../../src/ao/pipeline-routes.ts#L242) |
| `DELETE /workflows/stages/:stageId` | [`WorkflowController.deleteStage`](../../src/pipeline/pipeline.controller.ts#L200) | [`StageRoutes.remove`](../../src/ao/workflow.ts#L14) |
| `POST /workflows/assign` | [`WorkflowController.assignCandidate`](../../src/pipeline/pipeline.controller.ts#L210) | [`R2WriteRoutes.workflow`](../../src/ao/write-routes.ts#L560) |
| `POST /workflows/assign-bulk` | [`WorkflowController.assignCandidatesBulk`](../../src/pipeline/pipeline.controller.ts#L222) | [`MoveRoutes.bulk`](../../src/ao/move-routes.ts#L43) |
| `DELETE /workflows/candidate/:candidateId/assignments/:assignmentId` | [`WorkflowController.removeCandidateAssignment`](../../src/pipeline/pipeline.controller.ts#L254) | [`MoveRoutes.withdraw`](../../src/ao/move-routes.ts#L88) |
| `POST /workflows/assign-employee` | [`WorkflowController.assignEmployee`](../../src/pipeline/pipeline.controller.ts#L264) | مسار التوظيف مخصص للمرشحين وفق [سياسة الخدمة](../../src/pipeline/pipeline.service.ts#L1494) |
| `PATCH /workflows/employee/:employeeId/current-stage` | [`WorkflowController.setEmployeeCurrentStage`](../../src/pipeline/pipeline.controller.ts#L280) | مسار التوظيف مخصص للمرشحين وفق [سياسة الخدمة](../../src/pipeline/pipeline.service.ts#L1610) |
| `POST /workflows/employee/:employeeId/stages/:stageId/approve` | [`WorkflowController.approveEmployeeStage`](../../src/pipeline/pipeline.controller.ts#L289) | [`MoveRoutes.sign`](../../src/ao/move-routes.ts#L242) |
| `DELETE /workflows/employee/:employeeId/assignments/:workflowId` | [`WorkflowController.removeEmployeeWorkflow`](../../src/pipeline/pipeline.controller.ts#L298) | [`MoveRoutes.detach`](../../src/ao/move-routes.ts#L271) |
| `POST /workflows/assignments/:assignmentId/advance` | [`WorkflowController.advanceToStage`](../../src/pipeline/pipeline.controller.ts#L308) | [`MoveRoutes.advance`](../../src/ao/move-routes.ts#L104) |
| `PATCH /workflows/progress/:progressId` | [`WorkflowController.updateProgress`](../../src/pipeline/pipeline.controller.ts#L316) | [`MoveRoutes.update`](../../src/ao/move-routes.ts#L112) |
| `POST /workflows/progress/:progressId/complete` | [`WorkflowController.completeStage`](../../src/pipeline/pipeline.controller.ts#L324) | [`MoveRoutes.complete`](../../src/ao/move-routes.ts#L121) |
| `POST /workflows/progress/:progressId/notes` | [`WorkflowController.addNote`](../../src/pipeline/pipeline.controller.ts#L334) | [`MoveRoutes.note`](../../src/ao/move-routes.ts#L182) |
| `DELETE /workflows/notes/:noteId` | [`WorkflowController.deleteNote`](../../src/pipeline/pipeline.controller.ts#L342) | [`MoveRoutes.deleteNote`](../../src/ao/move-routes.ts#L209) |
| `PATCH /workflows/progress/:progressId/flag` | [`WorkflowController.toggleFlag`](../../src/pipeline/pipeline.controller.ts#L352) | [`MoveRoutes.flag`](../../src/ao/move-routes.ts#L136) |
| `POST /workflows/progress/:progressId/approve` | [`WorkflowController.submitApproval`](../../src/pipeline/pipeline.controller.ts#L370) | [`MoveRoutes.approve`](../../src/ao/move-routes.ts#L147) |
| `PATCH /profile-notes/reminders/:id` | [`NoteRemindersController.update`](../../src/profile-notes/note-reminders.controller.ts#L35) | [`CalendarRoutes.editReminder`](../../src/ao/calendar-routes.ts#L197) |
| `POST /profile-notes/reminders/:id/complete` | [`NoteRemindersController.complete`](../../src/profile-notes/note-reminders.controller.ts#L41) | [`CalendarRoutes.completeReminder`](../../src/ao/calendar-routes.ts#L201) |
| `POST /profile-notes/reminders/:id/cancel` | [`NoteRemindersController.cancel`](../../src/profile-notes/note-reminders.controller.ts#L47) | [`CalendarRoutes.cancelReminder`](../../src/ao/calendar-routes.ts#L205) |
| `POST /profile-notes/:noteId/reminders` | [`NoteRemindersController.create`](../../src/profile-notes/note-reminders.controller.ts#L65) | [`CalendarRoutes.addReminder`](../../src/ao/calendar-routes.ts#L193) |
| `POST /profile-notes` | [`ProfileNotesController.create`](../../src/profile-notes/profile-notes.controller.ts#L38) | [`CompatibleRoutes.add`](../../src/ao/application.ts#L62) |
| `PATCH /profile-notes/:id` | [`ProfileNotesController.update`](../../src/profile-notes/profile-notes.controller.ts#L44) | [`CompatibleRoutes.edit`](../../src/ao/application.ts#L66) |
| `DELETE /profile-notes/:id` | [`ProfileNotesController.remove`](../../src/profile-notes/profile-notes.controller.ts#L50) | [`CompatibleRoutes.remove`](../../src/ao/application.ts#L70) |
| `POST /profile-notes/:id/attachments` | [`ProfileNotesController.attach`](../../src/profile-notes/profile-notes.controller.ts#L56) | [`HistoryRoutes.attach`](../../src/ao/history-routes.ts#L250) |
| `DELETE /profile-notes/attachments/:attachmentId` | [`ProfileNotesController.removeAttachment`](../../src/profile-notes/profile-notes.controller.ts#L81) | [`HistoryRoutes.detach`](../../src/ao/history-routes.ts#L298) |
| `POST /recycle-bin/:entityType/:id/restore` | [`RecycleBinController.restoreRecord`](../../src/recycle-bin/recycle-bin.controller.ts#L73) | [`RecycleRoutes.restore`](../../src/ao/recycle-routes.ts#L281) |
| `DELETE /recycle-bin/:entityType/:id` | [`RecycleBinController.hardDeleteRecord`](../../src/recycle-bin/recycle-bin.controller.ts#L93) | [`RecycleRoutes.remove`](../../src/ao/recycle-routes.ts#L292) |
| `POST /recycle-bin/cleanup/execute` | [`RecycleBinController.cleanupExecute`](../../src/recycle-bin/recycle-bin.controller.ts#L119) | التنظيف الشامل لقاعدة البيانات محظور في AO‑1 `9.8 |
| `POST /reports` | [`ReportsController.create`](../../src/reports/reports.controller.ts#L96) | [`ReportRoutes.create`](../../src/ao/report-routes.ts#L142) |
| `POST /reports/preview` | [`ReportsController.preview`](../../src/reports/reports.controller.ts#L107) | [`ReportRoutes.preview`](../../src/ao/report-routes.ts#L191) |
| `PUT /reports/:id` | [`ReportsController.update`](../../src/reports/reports.controller.ts#L125) | [`ReportRoutes.update`](../../src/ao/report-routes.ts#L149) |
| `DELETE /reports/:id` | [`ReportsController.remove`](../../src/reports/reports.controller.ts#L134) | [`ReportRoutes.remove`](../../src/ao/report-routes.ts#L156) |
| `PATCH /reports/:id/visibility` | [`ReportsController.setVisibility`](../../src/reports/reports.controller.ts#L146) | [`ReportRoutes.visibility`](../../src/ao/report-routes.ts#L162) |
| `POST /reports/:id/share` | [`ReportsController.share`](../../src/reports/reports.controller.ts#L155) | [`ReportRoutes.share`](../../src/ao/report-routes.ts#L167) |
| `DELETE /reports/:id/share/:userId` | [`ReportsController.revoke`](../../src/reports/reports.controller.ts#L164) | [`ReportRoutes.revoke`](../../src/ao/report-routes.ts#L172) |
| `POST /reports/:id/run` | [`ReportsController.run`](../../src/reports/reports.controller.ts#L178) | [`ReportRoutes.run`](../../src/ao/report-routes.ts#L197) |
| `POST /reports/:id/export` | [`ReportsController.exportReport`](../../src/reports/reports.controller.ts#L195) | [`ReportRoutes.exportReport`](../../src/ao/report-routes.ts#L203) |
| `POST /roles` | [`RolesController.create`](../../src/roles/roles.controller.ts#L43) | [`RoleRoutes.create`](../../src/ao/role-routes.ts#L103) |
| `PATCH /roles/:id` | [`RolesController.update`](../../src/roles/roles.controller.ts#L53) | [`RoleRoutes.edit`](../../src/ao/role-routes.ts#L109) |
| `DELETE /roles/:id` | [`RolesController.remove`](../../src/roles/roles.controller.ts#L63) | [`RoleRoutes.remove`](../../src/ao/role-routes.ts#L115) |
| `POST /_platform/admin/grants` | [`PlatformAdminController.grant`](../../src/saas/platform-admin/platform-admin.controller.ts#L45) | [`RoleRoutes.grant`](../../src/ao/role-routes.ts#L229) |
| `DELETE /_platform/admin/grants/:userId` | [`PlatformAdminController.revoke`](../../src/saas/platform-admin/platform-admin.controller.ts#L59) | [`RoleRoutes.revoke`](../../src/ao/role-routes.ts#L237) |
| `PATCH /settings` | [`SettingsController.batchUpdate`](../../src/settings/settings.controller.ts#L44) | [`SettingsRoutes.batch`](../../src/ao/settings-routes.ts#L83) |
| `PATCH /settings/vehicle/:key` | [`SettingsController.updateVehicleSetting`](../../src/settings/settings.controller.ts#L70) | [`SettingsRoutes.vehicle`](../../src/ao/settings-routes.ts#L235) |
| `POST /settings/job-types` | [`SettingsController.createJobType`](../../src/settings/settings.controller.ts#L102) | [`RequirementRoutes.createJobType`](../../src/ao/requirement-routes.ts#L246) |
| `PATCH /settings/job-types/:id` | [`SettingsController.updateJobType`](../../src/settings/settings.controller.ts#L112) | [`RequirementRoutes.updateJobType`](../../src/ao/requirement-routes.ts#L253) |
| `DELETE /settings/job-types/:id` | [`SettingsController.deleteJobType`](../../src/settings/settings.controller.ts#L123) | [`RequirementRoutes.deleteJobType`](../../src/ao/requirement-routes.ts#L260) |
| `POST /settings/transaction-types` | [`SettingsController.createTransactionType`](../../src/settings/settings.controller.ts#L145) | [`SettingsRoutes.createTransactionType`](../../src/ao/settings-routes.ts#L270) |
| `PATCH /settings/transaction-types/:id` | [`SettingsController.updateTransactionType`](../../src/settings/settings.controller.ts#L158) | [`SettingsRoutes.updateTransactionType`](../../src/ao/settings-routes.ts#L282) |
| `POST /settings/work-history-event-types` | [`SettingsController.createWorkHistoryEventType`](../../src/settings/settings.controller.ts#L183) | [`SettingsRoutes.createWorkHistoryEventType`](../../src/ao/settings-routes.ts#L314) |
| `PATCH /settings/work-history-event-types/:id` | [`SettingsController.updateWorkHistoryEventType`](../../src/settings/settings.controller.ts#L196) | [`SettingsRoutes.updateWorkHistoryEventType`](../../src/ao/settings-routes.ts#L326) |
| `DELETE /settings/work-history-event-types/:id` | [`SettingsController.deleteWorkHistoryEventType`](../../src/settings/settings.controller.ts#L211) | [`SettingsRoutes.deleteWorkHistoryEventType`](../../src/ao/settings-routes.ts#L345) |
| `DELETE /settings/transaction-types/:id` | [`SettingsController.deleteTransactionType`](../../src/settings/settings.controller.ts#L223) | [`SettingsRoutes.deleteTransactionType`](../../src/ao/settings-routes.ts#L301) |
| `POST /settings/document-types` | [`SettingsController.createDocumentType`](../../src/settings/settings.controller.ts#L255) | [`SettingsRoutes.createDocumentType`](../../src/ao/settings-routes.ts#L203) |
| `PATCH /settings/document-types/:id` | [`SettingsController.updateDocumentType`](../../src/settings/settings.controller.ts#L265) | [`SettingsRoutes.updateDocumentType`](../../src/ao/settings-routes.ts#L210) |
| `DELETE /settings/document-types/:id` | [`SettingsController.deleteDocumentType`](../../src/settings/settings.controller.ts#L276) | [`SettingsRoutes.deleteDocumentType`](../../src/ao/settings-routes.ts#L229) |
| `POST /settings/workflow-stages` | [`SettingsController.createWorkflowStage`](../../src/settings/settings.controller.ts#L293) | [`RequirementRoutes.createStageTemplate`](../../src/ao/requirement-routes.ts#L267) |
| `PATCH /settings/workflow-stages/reorder` | [`SettingsController.reorderWorkflowStages`](../../src/settings/settings.controller.ts#L303) | [`SettingsRoutes.reorder`](../../src/ao/settings-routes.ts#L254) |
| `PATCH /settings/workflow-stages/:id` | [`SettingsController.updateWorkflowStage`](../../src/settings/settings.controller.ts#L313) | [`RequirementRoutes.updateStageTemplate`](../../src/ao/requirement-routes.ts#L274) |
| `DELETE /settings/workflow-stages/:id` | [`SettingsController.deleteWorkflowStage`](../../src/settings/settings.controller.ts#L324) | [`RequirementRoutes.deleteStageTemplate`](../../src/ao/requirement-routes.ts#L281) |
| `POST /settings/branding/logo` | [`SettingsController.uploadLogo`](../../src/settings/settings.controller.ts#L366) | [`SettingsRoutes.logo`](../../src/ao/settings-routes.ts#L143) |
| `PATCH /settings/system-info` | [`SettingsController.updateSystemInfo`](../../src/settings/settings.controller.ts#L396) | [`SettingsRoutes.information`](../../src/ao/settings-routes.ts#L129) |
| `PUT /settings/notifications/expiry-reminder-days` | [`SettingsController.setExpiryReminderDays`](../../src/settings/settings.controller.ts#L413) | [`SettingsRoutes.days`](../../src/ao/settings-routes.ts#L245) |
| `POST /settings/notification-rules` | [`SettingsController.createNotificationRule`](../../src/settings/settings.controller.ts#L427) | [`SettingsRoutes.createNotificationRule`](../../src/ao/settings-routes.ts#L358) |
| `PATCH /settings/notification-rules/:id` | [`SettingsController.updateNotificationRule`](../../src/settings/settings.controller.ts#L437) | [`SettingsRoutes.updateNotificationRule`](../../src/ao/settings-routes.ts#L373) |
| `DELETE /settings/notification-rules/:id` | [`SettingsController.deleteNotificationRule`](../../src/settings/settings.controller.ts#L448) | [`SettingsRoutes.deleteNotificationRule`](../../src/ao/settings-routes.ts#L398) |
| `POST /tenants/:id/memberships` | [`TenantMembersController.grant`](../../src/tenants/tenant-members.controller.ts#L66) | [`TenantRoutes.grant`](../../src/ao/tenant-routes.ts#L188) |
| `DELETE /tenants/:id/memberships/:userId` | [`TenantMembersController.revoke`](../../src/tenants/tenant-members.controller.ts#L74) | [`TenantRoutes.revoke`](../../src/ao/tenant-routes.ts#L196) |
| `PUT /tenants/:id/memberships/:userId/role` | [`TenantMembersController.setRole`](../../src/tenants/tenant-members.controller.ts#L80) | [`TenantRoutes.role`](../../src/ao/tenant-routes.ts#L203) |
| `POST /tenants` | [`TenantsController.create`](../../src/tenants/tenants.controller.ts#L59) | [`TenantRoutes.create`](../../src/ao/tenant-routes.ts#L117) |
| `PATCH /tenants/:id` | [`TenantsController.update`](../../src/tenants/tenants.controller.ts#L66) | [`TenantRoutes.patch`](../../src/ao/tenant-routes.ts#L123) |
| `POST /tenants/:id/archive` | [`TenantsController.archive`](../../src/tenants/tenants.controller.ts#L74) | [`TenantRoutes.archive`](../../src/ao/tenant-routes.ts#L128) |
| `POST /tenants/:id/activate` | [`TenantsController.activate`](../../src/tenants/tenants.controller.ts#L81) | [`TenantRoutes.activate`](../../src/ao/tenant-routes.ts#L133) |
| `POST /tenants/:id/restore` | [`TenantsController.restore`](../../src/tenants/tenants.controller.ts#L88) | [`TenantRoutes.restore`](../../src/ao/tenant-routes.ts#L144) |
| `DELETE /tenants/:id` | [`TenantsController.remove`](../../src/tenants/tenants.controller.ts#L95) | [`TenantRoutes.drop`](../../src/ao/tenant-routes.ts#L138) |
| `POST /users/bulk-import` | [`UsersController.bulkImport`](../../src/users/users.controller.ts#L44) | [`DirectoryRoutes.bulk`](../../src/ao/directory-routes.ts#L196) |
| `PATCH /users/profile` | [`UsersController.updateProfile`](../../src/users/users.controller.ts#L72) | [`R2WriteRoutes.account`](../../src/ao/write-routes.ts#L495) |
| `PATCH /users/preferences` | [`UsersController.updatePreferences`](../../src/users/users.controller.ts#L79) | [`R2WriteRoutes.preferences`](../../src/ao/write-routes.ts#L501) |
| `PATCH /users/me/profile` | [`UsersController.updateMeProfile`](../../src/users/users.controller.ts#L89) | [`R2WriteRoutes.account`](../../src/ao/write-routes.ts#L495) |
| `POST /users` | [`UsersController.create`](../../src/users/users.controller.ts#L121) | [`DirectoryRoutes.create`](../../src/ao/directory-routes.ts#L190) |
| `PATCH /users/:id` | [`UsersController.update`](../../src/users/users.controller.ts#L130) | [`DirectoryRoutes.patch`](../../src/ao/directory-routes.ts#L311) |
| `PUT /users/:id/platform-admin-level` | [`UsersController.setPlatformAdminLevel`](../../src/users/users.controller.ts#L146) | [`RoleRoutes.level`](../../src/ao/role-routes.ts#L222) |
| `DELETE /users/:id` | [`UsersController.remove`](../../src/users/users.controller.ts#L156) | [`DirectoryRoutes.delete`](../../src/ao/directory-routes.ts#L317) |
| `POST /users/me/photo` | [`UsersController.uploadOwnPhoto`](../../src/users/users.controller.ts#L181) | [`AccountRoutes.own`](../../src/ao/account-routes.ts#L194) |
| `POST /users/:id/photo` | [`UsersController.uploadPhoto`](../../src/users/users.controller.ts#L198) | [`AccountRoutes.other`](../../src/ao/account-routes.ts#L200) |
| `POST /users/:id/unlock` | [`UsersController.unlockUser`](../../src/users/users.controller.ts#L218) | [`AccountRoutes.unlock`](../../src/ao/account-routes.ts#L207) |
| `POST /users/:id/approve` | [`UsersController.approveAgencyUser`](../../src/users/users.controller.ts#L229) | [`AccountRoutes.approve`](../../src/ao/account-routes.ts#L228) |
| `POST /users/:id/manager-override` | [`UsersController.setManagerOverride`](../../src/users/users.controller.ts#L238) | [`AccountRoutes.flags`](../../src/ao/account-routes.ts#L252) |
| `POST /users/:id/permissions` | [`UsersController.setPermission`](../../src/users/users.controller.ts#L278) | [`RoleRoutes.set`](../../src/ao/role-routes.ts#L158) |
| `DELETE /users/:id/permissions/:permission` | [`UsersController.removePermission`](../../src/users/users.controller.ts#L292) | [`RoleRoutes.clear`](../../src/ao/role-routes.ts#L164) |
| `POST /vehicles/maintenance/types` | [`VehiclesController.createMaintenanceType`](../../src/vehicles/vehicles.controller.ts#L107) | [`FleetRoutes.createMaintenanceType`](../../src/ao/fleet-routes.ts#L467) |
| `PATCH /vehicles/maintenance/types/:id` | [`VehiclesController.updateMaintenanceType`](../../src/vehicles/vehicles.controller.ts#L116) | [`FleetRoutes.updateMaintenanceType`](../../src/ao/fleet-routes.ts#L473) |
| `DELETE /vehicles/maintenance/types/:id` | [`VehiclesController.deleteMaintenanceType`](../../src/vehicles/vehicles.controller.ts#L125) | [`FleetRoutes.deleteMaintenanceType`](../../src/ao/fleet-routes.ts#L483) |
| `POST /vehicles/maintenance/records` | [`VehiclesController.createMaintenance`](../../src/vehicles/vehicles.controller.ts#L205) | [`FleetRoutes.createMaintenanceRecord`](../../src/ao/fleet-routes.ts#L489) |
| `PATCH /vehicles/maintenance/records/:id` | [`VehiclesController.updateMaintenance`](../../src/vehicles/vehicles.controller.ts#L214) | [`FleetRoutes.updateMaintenanceRecord`](../../src/ao/fleet-routes.ts#L494) |
| `DELETE /vehicles/maintenance/records/:id` | [`VehiclesController.deleteMaintenance`](../../src/vehicles/vehicles.controller.ts#L223) | [`FleetRoutes.deleteMaintenanceRecord`](../../src/ao/fleet-routes.ts#L503) |
| `POST /vehicles/maintenance/records/:id/attachments` | [`VehiclesController.uploadMaintenanceAttachment`](../../src/vehicles/vehicles.controller.ts#L233) | [`FleetRoutes.attach`](../../src/ao/fleet-routes.ts#L387) |
| `DELETE /vehicles/maintenance/attachments/:id` | [`VehiclesController.deleteMaintenanceAttachment`](../../src/vehicles/vehicles.controller.ts#L269) | [`FleetRoutes.removeAttachment`](../../src/ao/fleet-routes.ts#L436) |
| `POST /vehicles/workshops` | [`VehiclesController.createWorkshop`](../../src/vehicles/vehicles.controller.ts#L290) | [`FleetRoutes.createWorkshop`](../../src/ao/fleet-routes.ts#L452) |
| `PATCH /vehicles/workshops/:id` | [`VehiclesController.updateWorkshop`](../../src/vehicles/vehicles.controller.ts#L308) | [`FleetRoutes.updateWorkshop`](../../src/ao/fleet-routes.ts#L457) |
| `DELETE /vehicles/workshops/:id` | [`VehiclesController.deleteWorkshop`](../../src/vehicles/vehicles.controller.ts#L317) | [`FleetRoutes.deleteWorkshop`](../../src/ao/fleet-routes.ts#L462) |
| `POST /vehicles` | [`VehiclesController.create`](../../src/vehicles/vehicles.controller.ts#L338) | [`FleetRoutes.createVehicle`](../../src/ao/fleet-routes.ts#L508) |
| `PATCH /vehicles/:id` | [`VehiclesController.update`](../../src/vehicles/vehicles.controller.ts#L347) | [`FleetRoutes.updateVehicle`](../../src/ao/fleet-routes.ts#L513) |
| `DELETE /vehicles/:id` | [`VehiclesController.remove`](../../src/vehicles/vehicles.controller.ts#L356) | [`FleetRoutes.deleteVehicle`](../../src/ao/fleet-routes.ts#L518) |
| `POST /vehicles/:vehicleId/drivers` | [`VehiclesController.assignDriver`](../../src/vehicles/vehicles.controller.ts#L377) | [`FleetRoutes.assign`](../../src/ao/fleet-routes.ts#L173) |
| `DELETE /vehicles/:vehicleId/drivers/:assignmentId` | [`VehiclesController.unassignDriver`](../../src/vehicles/vehicles.controller.ts#L386) | [`FleetRoutes.unassign`](../../src/ao/fleet-routes.ts#L200) |
| `POST /vehicles/:vehicleId/documents` | [`VehiclesController.addDocument`](../../src/vehicles/vehicles.controller.ts#L396) | [`FleetRoutes.addDocument`](../../src/ao/fleet-routes.ts#L234) |
| `PATCH /vehicles/:vehicleId/documents/:docId` | [`VehiclesController.updateDocument`](../../src/vehicles/vehicles.controller.ts#L430) | [`FleetRoutes.editDoc`](../../src/ao/fleet-routes.ts#L268) |
| `DELETE /vehicles/:vehicleId/documents/:docId` | [`VehiclesController.deleteDocument`](../../src/vehicles/vehicles.controller.ts#L444) | [`FleetRoutes.removeDoc`](../../src/ao/fleet-routes.ts#L278) |
| `PATCH /workflow/employees/:id/workflow-stage/:stageId` | [`WorkflowController.updateEmployeeWorkflowStage`](../../src/workflow/workflow.controller.ts#L68) | [`PermitRoutes.progress`](../../src/ao/permit-routes.ts#L170) |
| `PATCH /workflow/employees/:id/current-stage` | [`WorkflowController.setEmployeeCurrentStage`](../../src/workflow/workflow.controller.ts#L83) | [`PermitRoutes.current`](../../src/ao/permit-routes.ts#L163) |
| `POST /workflow/work-permits` | [`WorkflowController.createWorkPermit`](../../src/workflow/workflow.controller.ts#L107) | [`PermitRoutes.permit`](../../src/ao/permit-routes.ts#L102) |
| `PATCH /workflow/work-permits/:id` | [`WorkflowController.updateWorkPermit`](../../src/workflow/workflow.controller.ts#L115) | [`PermitRoutes.editPermit`](../../src/ao/permit-routes.ts#L107) |
| `POST /workflow/visas` | [`WorkflowController.createVisa`](../../src/workflow/workflow.controller.ts#L138) | [`PermitRoutes.visa`](../../src/ao/permit-routes.ts#L92) |
| `PATCH /workflow/visas/:id` | [`WorkflowController.updateVisa`](../../src/workflow/workflow.controller.ts#L146) | [`PermitRoutes.editVisa`](../../src/ao/permit-routes.ts#L97) |
