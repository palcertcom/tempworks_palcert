| Id | Outcome | Area | SEC / decision | Invariant / observation | Key requests |
|---|---|---|---|---|---|
| GUARD-EGRESS-01 | PASS | harness |  |  |  |
| GUARD-ENV-01 | PASS | harness |  |  |  |
| GUARD-OVERRIDE-01 | PASS | harness |  |  |  |
| GUARD-PILOT-01 | PASS | harness | SEC-03 |  |  |
| GUARD-URL-01 | PASS | harness |  |  |  |
| P7AR-APPLICANT-TENANT-01 | PASS | applicants | SEC-07, SEC-11 |  | GET /applicants/uuid → 404 APPLICANT.NOT_FOUND; GET /applicants/uuid → 404 APPLICANT.NOT_FOUND; GET /applicants/uuid/financial → 404 APPLICANT.NOT_FOUND |
| P7AR-C4-BULK-DOWNLOAD-01 | PASS | documents | D-02, BD-07 |  | POST /documents/bulk-download → 200; POST /documents/bulk-download → 403 GENERIC.FORBIDDEN |
| P7AR-C4-REPORT-EXPORT-01 | PASS | reports | D-02, BD-07 |  | POST /reports → 201; POST /reports/uuid/export → 201; POST /reports/uuid/export → 403 GENERIC.FORBIDDEN |
| P7AR-D01-ADMIN-DEFINITION-01 | PASS | tenants | D-01 |  | PUT /tenants/uuid/memberships/uuid/role → 200; DELETE /tenants/uuid/memberships/uuid → 409 TENANT.LAST_ADMINISTRATOR; PUT /tenants/uuid/memberships/uuid/role → 200 |
| P7AR-D01-AUDIT-ROLLBACK-01 | PASS | tenants | D-01 |  | DELETE /tenants/uuid/memberships/uuid → 500 GENERIC.UNEXPECTED; PUT /tenants/uuid/memberships/uuid/role → 500 GENERIC.UNEXPECTED |
| P7AR-D01-AUTHORIZED-01 | PASS | tenants | D-01 |  | POST /auth/login → 200; GET /tenants/uuid/memberships → 200; POST /tenants/uuid/memberships → 201 |
| P7AR-D01-CONCURRENT-01 | PASS | tenants | D-01 |  | DELETE /tenants/uuid/memberships/uuid → 200; DELETE /tenants/uuid/memberships/uuid → 200; DELETE /tenants/uuid/memberships/uuid → 200 |
| P7AR-D01-FOREIGN-TENANT-01 | PASS | tenants | D-01, BD-05 |  | POST /auth/login → 200; GET /tenants/uuid/memberships → 403 TENANT.NOT_A_MEMBER; POST /tenants/uuid/memberships → 403 TENANT.NOT_A_MEMBER |
| P7AR-D01-HIERARCHY-01 | PASS | tenants | D-01, Phase 3.17 |  | POST /tenants/uuid/memberships → 201; DELETE /tenants/uuid/memberships/U_PLATFORM → 403 TENANT.SUPER_REVOKE_REQUIRES_SUPER; PUT /tenants/uuid/memberships/U_PLATFORM/role → 403 TENANT.SUPER_ROLE_CHANGE_REQUIRES_SUPER |
| P7AR-D01-LAST-ADMIN-01 | PASS | tenants | D-01 |  | DELETE /tenants/uuid/memberships/uuid → 409 TENANT.LAST_ADMINISTRATOR; PUT /tenants/uuid/memberships/uuid/role → 409 TENANT.LAST_ADMINISTRATOR; PUT /tenants/uuid/memberships/uuid/role → 200 |
| P7AR-D01-NO-PERMISSION-01 | PASS | tenants | D-01, BD-07 |  | GET /tenants/uuid/memberships → 403 GENERIC.FORBIDDEN; DELETE /tenants/uuid/memberships/uuid → 403 GENERIC.FORBIDDEN; PUT /tenants/uuid/memberships/uuid/role → 403 GENERIC.FORBIDDEN |
| P7AR-D01-PLATFORM-01 | PASS | tenants | D-01, REV-081, BD-01 |  | GET /tenants/uuid/memberships → 200; POST /tenants/uuid/memberships → 201; POST /auth/login → 200 |
| P7AR-D01-REVOCATION-EFFECT-01 | PASS | tenants | D-01, SEC-12 |  | GET /auth/me → 200; DELETE /tenants/uuid/memberships/uuid → 200; GET /employees?limit=1 → 401 AUTH.TENANT_ACCESS_REVOKED |
| P7AR-D01-ROLE-ASSIGNMENT-01 | PASS | tenants | D-01 |  | PUT /tenants/uuid/memberships/uuid/role → 403 TENANT.ROLE_ASSIGNMENT_FORBIDDEN; PUT /tenants/uuid/memberships/uuid/role → 404 ROLE.NOT_FOUND; PUT /tenants/uuid/memberships/uuid/role → 200 |
| P7AR-D01-SELF-01 | PASS | tenants | D-01 |  | DELETE /tenants/uuid/memberships/uuid → 403 TENANT.SELF_REVOKE_FORBIDDEN; PUT /tenants/uuid/memberships/uuid/role → 403 TENANT.SELF_MODIFICATION_FORBIDDEN; POST /tenants/uuid/memberships → 403 TENANT.SELF_MODIFICATION_FO |
| P7AR-D01-STALE-PERMISSION-01 | PASS | tenants | D-01, B4 |  | DELETE /tenants/uuid/memberships/uuid → 403 AUTH.CAPABILITY_REVOKED |
| P7AR-D03-ACTIVATED-SCOPE-01 | PASS | users | D-03, BD-05 |  | POST /users/bulk-import → 201; POST /auth/login → 401 AUTH.INVALID_CREDENTIALS; POST /auth/login → 200 |
| P7AR-D03-AGENCY-MANAGER-01 | PASS | users | D-03 |  | POST /auth/login → 200; POST /users → 201 |
| P7AR-D03-AUDIT-ROLLBACK-01 | PASS | users | D-03 |  | POST /users → 500 GENERIC.UNEXPECTED |
| P7AR-D03-BULK-01 | PASS | users | D-03 |  | POST /auth/login → 200; POST /users/bulk-import → 201 |
| P7AR-D03-DUPLICATE-01 | PASS | users | D-03 |  | POST /users → 201; POST /users → 409 USER.EMAIL_EXISTS; POST /users → 409 USER.EMAIL_EXISTS |
| P7AR-D03-FOREIGN-AGENCY-01 | PASS | users | D-03, BD-05 |  | POST /users → 403 AGENCY.CROSS_TENANT |
| P7AR-D03-HISTORICAL-UNCHANGED-01 | PASS | users | D-03, BD-45 |  | POST /users → 201; POST /users/bulk-import → 201 |
| P7AR-D03-INVALID-ROLE-01 | PASS | users | D-03 |  | POST /users → 400 USER.ROLE_INVALID; POST /users → 400 USER.ROLE_INVALID |
| P7AR-D03-MEMBERSHIP-ROLLBACK-01 | PASS | users | D-03 |  | POST /users → 500 GENERIC.UNEXPECTED; POST /users/bulk-import → 201 |
| P7AR-D03-PLATFORM-TARGET-01 | PASS | users | D-03, BD-01 |  | POST /auth/login → 200; POST /users → 400 USER.TARGET_TENANT_REQUIRED; POST /users → 201 |
| P7AR-D03-SINGLE-01 | PASS | users | D-03 |  | POST /auth/login → 200; POST /users → 201 |
| P7AR-E1-EXPLICIT-GRANT-01 | PASS | rbac | E1, R-02, D-07 |  | POST /attendance/locked-periods → 201; DELETE /attendance/locked-periods/uuid → 200; POST /attendance/locked-periods → 403 GENERIC.FORBIDDEN |
| P7AR-E1-EXPLICIT-ONLY-REFUSED-01 | PASS | rbac | E1, R-02, D-02 |  | POST /auth/login → 200; POST /attendance/locked-periods → 403 GENERIC.FORBIDDEN; POST /attendance/locked-periods → 403 GENERIC.FORBIDDEN |
| P7AR-E1-PROFILE-B-01 | PASS | rbac | E1, D-02, D-07 |  |  |
| P7AR-E2-AGENCY-01 | PASS | rbac | E2, R-10, D-02 |  | POST /auth/login → 200; GET /applicants?limit=500 → 200; POST /applicants → 201 |
| P7AR-E2-COMPLIANCE-01 | PASS | rbac | E2, R-08, D-02 |  | POST /auth/login → 200; POST /documents/uuid/verify → 201; GET /documents?limit=5 → 200 |
| P7AR-E2-FINANCE-01 | PASS | rbac | E2, R-09, R-02, D-02 |  | POST /finance → 201; GET /finance?limit=5 → 200; GET /finance/constants → 200 |
| P7AR-E2-HR-01 | PASS | rbac | E2, R-03, D-02 |  | POST /applicants → 201; POST /workflows → 201; POST /workflows/assign → 201 |
| P7AR-E2-READ-ONLY-01 | PASS | rbac | E2, R-11, S-1 |  | POST /auth/login → 200; GET /employees?limit=5 → 200; GET /applicants?limit=5 → 200 |
| P7AR-E2-RECRUITER-01 | PASS | rbac | E2, R-07, D-02 |  | POST /auth/login → 200; POST /applicants → 201; POST /workflows/assign → 201 |
| P7AR-E2-SYSTEM-ADMIN-01 | PASS | rbac | E2, D-01, REV-081, D-07 |  | GET /users → 200; GET /roles → 200; GET /tenants/T_A/memberships → 200 |
| P7AR-E3-PLATFORM-CONFIDENTIAL-01 | PASS | rbac | E3, REV-040, BD-30 |  | POST /profile-notes → 201; GET /profile-notes?ownerType=CANDIDATE&ownerId=uuid → 200; GET /profile-notes?ownerType=CANDIDATE&ownerId=uuid&tenantId=T_A → 200 |
| P7AR-E3-PLATFORM-LEVELS-01 | PASS | rbac | E3, REV-081, REV-039 |  | POST /auth/login → 200; GET /documents?limit=500&tenantId=T_B → 200; POST /settings/job-types → 403 AUTH.PLATFORM_ADMIN_REQUIRED |
| P7AR-E3-PLATFORM-NEEDS-ROLE-AND-PERMISSION-01 | PASS | rbac | E3, REV-081, B6 |  | POST /settings/job-types → 403 GENERIC.FORBIDDEN; POST /settings/job-types → 403 GENERIC.FORBIDDEN |
| P7AR-PD082-AGENCY-REASSIGN-01 | PASS | agencies | PD-REV082-01, REV-082, D-01 |  | PATCH /agencies/uuid → 409 TENANT.LAST_ADMINISTRATOR; PATCH /agencies/uuid → 200 |
| P7AR-PD082-AUDIT-ROLLBACK-01 | PASS | roles | PD-REV082-01, D-07 |  | PATCH /roles/uuid → 500 GENERIC.UNEXPECTED |
| P7AR-PD082-CONCURRENT-DEACTIVATION-01 | PASS | roles | PD-REV082-01, D-01 |  | PATCH /users/uuid → 200; PATCH /roles/uuid → 409 TENANT.LAST_ADMINISTRATOR |
| P7AR-PD082-CONCURRENT-MEMBERSHIP-01 | PASS | roles | PD-REV082-01, D-01 |  | DELETE /tenants/uuid/memberships/uuid → 200; PATCH /roles/uuid → 409 TENANT.LAST_ADMINISTRATOR |
| P7AR-PD082-CONCURRENT-OVERRIDE-01 | PASS | roles | PD-REV082-01, D-01 |  | POST /auth/login → 200; POST /agencies/uuid/permission-overrides → 201; PATCH /roles/uuid → 409 TENANT.LAST_ADMINISTRATOR |
| P7AR-PD082-GLOBAL-FIRST-01 | PASS | roles | PD-REV082-01, D-01 |  | POST /auth/login → 200; PATCH /users/uuid → 409 TENANT.LAST_ADMINISTRATOR; PATCH /users/uuid → 200 |
| P7AR-PD082-MEMBERSHIP-OVERRIDES-INACTIVE-01 | PASS | rbac | PD-REV082-01, REV-080 |  |  |
| P7AR-PD082-REVOKED-ACTOR-01 | PASS | roles | PD-REV082-01, B4 |  | POST /auth/login → 200; PATCH /roles/uuid → 403 AUTH.TENANT_ACCESS_REVOKED |
| P7AR-PD082-ROLES-UI-REFUSED-01 | PASS | roles | PD-REV082-01, D-01, D-07 |  | POST /auth/login → 200; PATCH /roles/uuid → 409 TENANT.LAST_ADMINISTRATOR; PATCH /roles/uuid → 409 TENANT.LAST_ADMINISTRATOR |
| P7AR-PD082-SAFE-REVOCATION-01 | PASS | roles | PD-REV082-01, D-07 |  | PATCH /roles/uuid → 200; GET /roles/uuid → 200; PATCH /roles/uuid → 200 |
| P7AR-PD082-TENANT-LOCAL-01 | PASS | users | PD-REV082-01, REV-082, D-01 |  | PATCH /users/uuid → 409 TENANT.LAST_ADMINISTRATOR; DELETE /tenants/uuid/memberships/uuid → 409 TENANT.LAST_ADMINISTRATOR; POST /auth/login → 200 |
| P7AR-PD082-UNAUTHORIZED-01 | PASS | roles | PD-REV082-01, REV-081, BD-05 |  | PATCH /roles/uuid → 403 AUTH.PLATFORM_ADMIN_REQUIRED; GET /admin/tenant-audit?limit=200 → 200; GET /logs?limit=200 → 200 |
| P7AR-R01-AGENCY-CREATE-01 | PASS | agencies | R-01, D-02 |  | POST /agencies → 403 GENERIC.FORBIDDEN; POST /agencies → 201 |
| P7AR-R04-COMPANY-PROFILES-01 | PASS | company-profiles | R-04, D-02 |  | POST /company-profiles → 201; GET /company-profiles → 200; GET /company-profiles/uuid → 200 |
| P7AR-R05-GLOBAL-CATALOG-01 | PASS | recycle-bin | R-05, BD-01 |  | POST /recycle-bin/DOCUMENT_TYPE/uuid/restore → 403 AUTH.PLATFORM_ADMIN_REQUIRED |
| P7AR-R05-RESTORE-PERMISSIONS-01 | PASS | recycle-bin | R-05, BD-07 |  | POST /recycle-bin/APPLICANT/uuid/restore → 403 GENERIC.FORBIDDEN; POST /recycle-bin/APPLICANT/uuid/restore → 403 RECYCLE_BIN.ORIGINAL_RECORD_FORBIDDEN |
| P7AR-R05-RESTORE-ROLES-01 | PASS | recycle-bin | R-05, D-02 |  | POST /recycle-bin/APPLICANT/uuid/restore → 403 GENERIC.FORBIDDEN; POST /recycle-bin/APPLICANT/uuid/restore → 403 GENERIC.FORBIDDEN; POST /recycle-bin/APPLICANT/uuid/restore → 201 |
| P7AR-R06-FLEET-EXPORT-01 | PASS | vehicles | R-06, D-02 |  | GET /vehicles/export/excel → 403 GENERIC.FORBIDDEN; GET /vehicles/maintenance/records/export/excel → 403 GENERIC.FORBIDDEN; GET /vehicles → 403 GENERIC.FORBIDDEN |
| P7AR-R07-RECRUITER-ATTENDANCE-01 | PASS | attendance | R-07, D-02 |  | GET /attendance/employees/uuid?year=2041&month=3 → 200; POST /attendance → 403 GENERIC.FORBIDDEN; POST /attendance → 201 |
| P7AR-R08-COMPLIANCE-CASES-01 | PASS | workflow | R-08, D-02 |  | POST /workflow/work-permits → 201; POST /workflow/visas → 201; POST /workflows → 403 GENERIC.FORBIDDEN |
| P7AR-R09-FINANCE-DOCUMENTS-01 | PASS | documents | R-09, D-02 |  | GET /documents?limit=5 → 403 GENERIC.FORBIDDEN; GET /documents/D_A1 → 404 DOCUMENT.NOT_FOUND; GET /documents/D_A1/file → 404 DOCUMENT.NOT_FOUND |
| P7AR-R09-REPORT-SOURCES-01 | PASS | reports | R-09, D-02 |  | POST /reports → 403 REPORT.SOURCE_FORBIDDEN; POST /reports/preview → 403 REPORT.SOURCE_FORBIDDEN; POST /reports → 403 REPORT.SOURCE_FORBIDDEN |
| P7AR-R10-AGENCY-USER-01 | PASS | applicants | R-10 |  | POST /auth/login → 200; POST /applicants/uuid/delete-request → 201 |
| P7AR-R10-CONCURRENT-REVIEW-01 | PASS | applicants | R-10, REV-080 |  | POST /applicants/uuid/delete-request → 201; PATCH /applicants/delete-requests/uuid → 200; PATCH /applicants/delete-requests/uuid → 400 APPLICANT.DELETE_REQUEST_REVIEWED |
| P7AR-R10-FOREIGN-01 | PASS | applicants | R-10, SEC-30 |  | POST /applicants/uuid/delete-request → 404 APPLICANT.NOT_FOUND; POST /applicants/uuid/delete-request → 404 APPLICANT.NOT_FOUND |
| P7AR-R10-QUEUE-TENANT-01 | PASS | applicants | R-10, BD-05 |  | POST /applicants/delete-requests?limit=500 → 201; POST /applicants/delete-requests?limit=500 → 201; POST /applicants/delete-requests?limit=500 → 201 |
| P7AR-R10-REVIEW-01 | PASS | applicants | R-10 |  | POST /applicants/uuid/delete-request → 201; POST /auth/login → 200; PATCH /applicants/delete-requests/uuid → 404 APPLICANT.DELETE_REQUEST_NOT_FOUND |
| P7AR-R10-REVOCATION-01 | PASS | applicants | R-10, REV-080 |  | POST /applicants/uuid/delete-request → 403 AUTH.CAPABILITY_REVOKED |
| P7AR-R10-ROLE-AND-PERMISSION-01 | PASS | applicants | R-10, BD-07 |  | POST /auth/login → 200; POST /applicants/uuid/delete-request → 403 GENERIC.FORBIDDEN; POST /applicants/uuid/delete-request → 403 GENERIC.FORBIDDEN |
| P7AR-R10-SELF-REVIEW-01 | PASS | applicants | R-10 |  | PATCH /applicants/delete-requests/uuid → 403 APPLICANT.DELETE_REQUEST_SELF_REVIEW |
| P7AR-R10-SUBMIT-01 | PASS | applicants | R-10, D-02 |  | POST /auth/login → 200; POST /applicants/uuid/delete-request → 201; POST /applicants/uuid/delete-request → 400 APPLICANT.DELETE_REQUEST_PENDING |
| P7AR-R11-READ-ONLY-01 | PASS | rbac | R-11, D-02 |  | GET /employees?limit=1 → 200; GET /applicants?limit=1 → 200; GET /users?limit=1 → 403 GENERIC.FORBIDDEN |
| P7AR-REV082-AGENCY-OVERRIDE-01 | PASS | agencies | D-01, REV-082 |  | POST /agencies/uuid/permission-overrides → 409 TENANT.LAST_ADMINISTRATOR; POST /agencies/uuid/permission-overrides → 409 TENANT.LAST_ADMINISTRATOR; POST /agencies/uuid/permission-overrides → 201 |
| P7AR-REV082-AUDIT-ROLLBACK-01 | PASS | users | REV-082 |  | PATCH /users/uuid → 500 GENERIC.UNEXPECTED; PATCH /users/uuid → 500 GENERIC.UNEXPECTED; DELETE /users/uuid → 500 GENERIC.UNEXPECTED |
| P7AR-REV082-CONCURRENT-MEMBERSHIP-01 | PASS | users | D-01, REV-082 |  | DELETE /tenants/uuid/memberships/uuid → 200; PATCH /users/uuid → 409 TENANT.LAST_ADMINISTRATOR |
| P7AR-REV082-CONCURRENT-USERS-01 | PASS | users | D-01, REV-082 |  | PATCH /users/uuid → 200; PATCH /users/uuid → 409 TENANT.LAST_ADMINISTRATOR; POST /auth/login → 200 |
| P7AR-REV082-DEACTIVATE-LAST-01 | PASS | users | D-01, REV-082 |  | POST /auth/login → 200; POST /auth/login → 200; PATCH /users/uuid → 409 TENANT.LAST_ADMINISTRATOR |
| P7AR-REV082-DELETE-LAST-01 | PASS | users | D-01, REV-082 |  | DELETE /users/uuid → 409 TENANT.LAST_ADMINISTRATOR; DELETE /users/uuid → 409 TENANT.LAST_ADMINISTRATOR |
| P7AR-REV082-FOREIGN-TENANT-01 | PASS | users | REV-082, BD-05 |  | POST /auth/login → 200; PATCH /users/uuid → 404 USER.NOT_FOUND; PATCH /users/uuid → 404 USER.NOT_FOUND |
| P7AR-REV082-GLOBAL-IMPACT-01 | PASS | roles | D-01, D-07, REV-082, PD-REV082-01 |  | PATCH /roles/uuid → 409 TENANT.LAST_ADMINISTRATOR |
| P7AR-REV082-LEGIT-USER-MGMT-01 | PASS | users | REV-082, BD-07 |  | POST /auth/login → 200; PATCH /users/uuid → 200; PATCH /users/uuid → 200 |
| P7AR-REV082-MEMBERSHIP-01 | PASS | tenants | D-01, REV-082 |  | DELETE /tenants/uuid/memberships/uuid → 409 TENANT.LAST_ADMINISTRATOR; PUT /tenants/uuid/memberships/uuid/role → 409 TENANT.LAST_ADMINISTRATOR; DELETE /tenants/uuid/memberships/uuid → 200 |
| P7AR-REV082-MULTI-TENANT-01 | PASS | users | D-01, REV-082 |  | POST /auth/login → 200; PATCH /users/uuid → 409 TENANT.LAST_ADMINISTRATOR; DELETE /users/uuid → 409 TENANT.LAST_ADMINISTRATOR |
| P7AR-REV082-NON-LAST-01 | PASS | users | D-01, REV-082 |  | POST /auth/login → 200; POST /auth/login → 200; PATCH /users/uuid → 200 |
| P7AR-REV082-REVOKED-ACTOR-01 | PASS | users | REV-082, B4 |  | PATCH /users/uuid → 403 AUTH.TENANT_ACCESS_REVOKED |
| P7AR-REV082-ROLE-LAST-01 | PASS | users | D-01, REV-082 |  | PATCH /users/uuid → 409 TENANT.LAST_ADMINISTRATOR; PATCH /users/uuid → 409 TENANT.LAST_ADMINISTRATOR; PATCH /users/uuid → 409 TENANT.LAST_ADMINISTRATOR |
| P7AR-S1-ELIGIBILITY-01 | PASS | own-account | S-1, BD-45, SEC-01 |  | GET /users/me → 200; PATCH /users/profile → 401 AUTH.TENANT_ACCESS_REVOKED; GET /users/me → 401 AUTH.ACCOUNT_STATUS |
| P7AR-S1-IDENTITY-01 | PASS | own-account | S-1 |  | PATCH /users/profile?userId=U_A_HR&id=U_A_HR → 200; GET /users/me?userId=U_A_HR&id=U_A_HR → 200; PATCH /users/preferences → 200 |
| P7AR-S1-NO-ADMIN-01 | PASS | own-account | S-1, BD-07 |  | GET /users → 403 GENERIC.FORBIDDEN; GET /users/U_A_HR → 403 GENERIC.FORBIDDEN; PATCH /users/U_A_HR → 403 GENERIC.FORBIDDEN |
| P7AR-S1-PHOTO-VALIDATION-01 | PASS | own-account | S-1, BD-46 |  | POST /users/me/photo → 400 GENERIC.FILE_CONTENT_MISMATCH; POST /users/me/photo → 400 GENERIC.BAD_REQUEST; POST /users/me/photo → 201 |
| P7AR-S1-PREFS-VALIDATION-01 | PASS | own-account | S-1, SEC-25 |  | PATCH /users/preferences → 400 VALIDATION.ENUM_INVALID; PATCH /users/preferences → 400 VALIDATION.ENUM_INVALID; PATCH /users/preferences → 400 VALIDATION.ENUM_INVALID |
| P7AR-S1-RESTRICTED-FIELDS-01 | PASS | own-account | S-1 |  | PATCH /users/profile → 200; PATCH /users/me/profile → 200; PATCH /users/preferences → 200 |
| P7AR-S1-ROLES-01 | PASS | own-account | S-1, BD-07, BD-46 |  | POST /auth/login → 200; GET /users/me → 200; PATCH /users/profile → 200 |
