| Id | Outcome | Area | SEC / decision | Invariant / observation | Key requests |
|---|---|---|---|---|---|
| AGG-ALL-DOCUMENTS-01 | PASS | documents | SEC-11 |  | POST /auth/login → 200; GET /documents?limit=500&tenantScope=all → 200; GET /documents/kpis?tenantScope=all → 200 |
| AGG-ALL-EMPLOYEES-01 | PASS | employees | SEC-11 |  | POST /auth/login → 200; GET /employees?limit=500&tenantScope=all → 200 |
| AGG-APPLICANTS-SESSION-01 | PASS | applicants | SEC-11 |  | POST /auth/login → 200; POST /auth/switch-tenant → 200; GET /applicants?limit=500 → 200 |
| AGG-DEFAULT-SESSION-01 | PASS | employees | SEC-11 |  | POST /auth/login → 200; GET /employees?limit=500 → 200 |
| AGG-EXPORT-SCOPE-01 | PASS | employees | SEC-11, SEC-04 |  | GET /employees/export/xlsx?ids=E_A1,E_B_SH,E_B1 → 200 |
| AGG-MUTATION-EXPLICIT-01 | PASS | employees | SEC-11 |  | POST /auth/login → 200; POST /employees?tenantScope=all → 400 TENANT.AGGREGATE_NOT_SUPPORTED; POST /employees?tenantId=T_B → 403 TENANT.SELECTION_NOT_AUTHORIZED |
| AGG-NOT-SUPPORTED-01 | PASS | auth | SEC-11 |  | POST /auth/login → 200; GET /job-ads?limit=5&tenantScope=all → 400 TENANT.AGGREGATE_NOT_SUPPORTED; GET /reports/dashboard?tenantScope=all → 400 TENANT.AGGREGATE_NOT_SUPPORTED |
| AGG-PAGINATION-01 | FAIL | employees | SEC-11 | LIST_COUNT_CONSISTENT; undeclared security violation: [LIST_COUNT_CONSISTENT] pages yielded 8 distinct rows, total 9 | POST /auth/login → 200; GET /employees?limit=500&tenantScope=all → 200; GET /employees?limit=1&page=1&tenantScope=all&sortBy=createdAt&sortOrder=asc → 200 |
| AGG-PLATFORM-01 | PASS | employees | SEC-11 |  | POST /auth/login → 200; GET /employees?limit=500&tenantScope=all → 200 |
| AGG-REVOKE-LIVE-01 | PASS | documents | SEC-12 |  | POST /auth/login → 200; GET /documents?limit=500&tenantScope=all → 200; GET /documents?limit=500&tenantScope=all → 200 |
| AGG-REVOKED-01 | PASS | documents | SEC-11, SEC-12 |  | POST /auth/login → 200; GET /documents?limit=500&tenantScope=all → 200; GET /documents?limit=500&tenantId=T_B → 403 TENANT.SELECTION_NOT_AUTHORIZED |
| AGG-SELECT-NARROW-01 | PASS | employees | SEC-11 |  | POST /auth/login → 200; GET /employees?limit=500&tenantId=T_B → 200; GET /employees?limit=500&tenantId=T_C → 403 TENANT.SELECTION_NOT_AUTHORIZED |
| ATT-BULK-UPSERT-CROSS-01 | PASS | attendance | SEC-10, BD-42 |  | POST /attendance/bulk → 404 EMPLOYEE.NOT_FOUND |
| ATT-BULK-UPSERT-SAME-01 | PASS | attendance | SEC-10, SEC-21, BD-42 |  | POST /attendance/bulk → 201 |
| ATT-BULK-UPSERT-VALIDATION-01 | PASS | attendance | SEC-21, BD-42 |  | POST /attendance/bulk → 400 VALIDATION.FAILED; POST /attendance/bulk → 400 VALIDATION.FAILED; POST /attendance/bulk → 400 VALIDATION.FAILED |
| ATT-BULKAPPLY-CROSS-01 | PASS | attendance | SEC-10 |  | POST /attendance/bulk-apply → 404 EMPLOYEE.NOT_FOUND |
| ATT-BULKAPPLY-INVALID-LIST-01 | PASS | attendance | SEC-22 |  | POST /attendance/bulk-apply → 400 ATTENDANCE.DATE_INVALID |
| ATT-BULKAPPLY-INVALID-RANGE-01 | PASS | attendance | SEC-22 |  | POST /attendance/bulk-apply → 400 ATTENDANCE.DATE_INVALID |
| ATT-BULKAPPLY-SAME-01 | PASS | attendance | SEC-10 |  | POST /attendance/bulk-apply → 201 |
| ATT-CREATE-CROSS-01 | PASS | attendance | SEC-10 |  | POST /attendance → 404 EMPLOYEE.NOT_FOUND |
| ATT-CREATE-SAME-01 | PASS | attendance | SEC-10 |  | POST /auth/login → 200; POST /attendance → 201 |
| ATT-DELETE-CROSS-01 | PASS | attendance | SEC-10 |  | DELETE /attendance/AT_B1 → 404 GENERIC.NOT_FOUND |
| ATT-EXPORT-PROFILE-CROSS-01 | PASS | attendance | SEC-10 |  | GET /attendance/export/excel?month=11&year=2026&employeeId=E_A1&companyProfileId=uuid → 200; GET /attendance/export/excel?month=11&year=2026&employeeId=E_A1&companyProfileId=uuid → 404 COMPANY_PROFILE.NOT_FOUND |
| ATT-INVALID-DATE-01 | PASS | attendance | SEC-22 |  | POST /attendance → 400 ATTENDANCE.DATE_INVALID |
| ATT-READ-CROSS-01 | PASS | attendance | SEC-10 |  | GET /attendance/employees/E_B1?year=2026&month=11 → 404 EMPLOYEE.NOT_FOUND |
| ATT-RESET-CROSS-01 | PASS | attendance | SEC-10 |  | DELETE /attendance/employees/E_B1/month/2026/11 → 404 EMPLOYEE.NOT_FOUND |
| ATT-UPDATE-CROSS-01 | PASS | attendance | SEC-10 |  | PATCH /attendance/AT_B_V → 404 GENERIC.NOT_FOUND |
| AUTH-2FA-ATTEMPTS-CONCURRENT-01 | PASS | auth | SEC-27 | attempts recorded: 5, codes checked (TWO_FACTOR_FAILED): 5 | POST /auth/login → 200; POST /auth/2fa/verify → 401 AUTH.TWO_FACTOR_INVALID; POST /auth/2fa/verify → 401 AUTH.TWO_FACTOR_INVALID |
| AUTH-2FA-CHALLENGE-TAMPER-01 | PASS | auth | SEC-12 |  | POST /auth/login-v2 → 200; POST /auth/2fa/verify → 401 AUTH.TWO_FACTOR_INVALID |
| AUTH-2FA-CONCURRENT-VERIFY-01 | PASS | auth | SEC-27 | statuses: 401,200,401,401,401,401,401,401 | POST /auth/login-v2 → 200; POST /auth/2fa/verify → 401 AUTH.TWO_FACTOR_INVALID; POST /auth/2fa/verify → 401 AUTH.TWO_FACTOR_INVALID |
| AUTH-2FA-LOGIN-POSITIVE-01 | PASS | auth | SEC-12 |  | POST /auth/login → 200; POST /auth/2fa/verify → 200; GET /auth/me → 200 |
| AUTH-2FA-NO-FALLBACK-01 | PASS | auth | SEC-12 | fixture step: two_factor_challenges.codeHash set to a known code; membership B removed before verification | POST /auth/login-v2 → 200; POST /auth/2fa/verify → 401 AUTH.TENANT_MEMBERSHIP_REQUIRED |
| AUTH-2FA-PRESERVE-01 | PASS | auth | SEC-12 | fixture step: two_factor_challenges.codeHash set to a known code | POST /auth/login-v2 → 200; POST /auth/2fa/verify → 200; GET /auth/me → 200 |
| AUTH-2FA-RESEND-LIMIT-01 | PASS | auth | SEC-27 | resend statuses: 200,200,200,429 | POST /auth/login → 200; POST /auth/2fa/resend → 200; POST /auth/2fa/resend → 200 |
| AUTH-2FA-RESEND-PRESERVE-01 | PASS | auth | SEC-12 |  | POST /auth/login-v2 → 200; POST /auth/2fa/resend → 200; POST /auth/2fa/verify → 200 |
| AUTH-2FA-RESEND-STALE-01 | PASS | auth | SEC-27 |  | POST /auth/login → 200; POST /auth/2fa/verify → 401 AUTH.TWO_FACTOR_INVALID; POST /auth/2fa/verify → 401 AUTH.TWO_FACTOR_INVALID |
| AUTH-2FA-REVALIDATE-01 | PASS | auth | SEC-27 |  | POST /auth/login → 200; POST /auth/2fa/verify → 401 AUTH.ACCOUNT_INACTIVE; POST /auth/login → 200 |
| AUTH-2FA-SUPERSEDED-01 | PASS | auth | SEC-27 |  | POST /auth/login → 200; POST /auth/login → 200; POST /auth/2fa/verify → 401 AUTH.TWO_FACTOR_INVALID |
| AUTH-ACTIVATE-CONCURRENT-01 | PASS | auth | SEC-27 | statuses: 200,400,400,400 | POST /auth/activate → 400 AUTH.ACTIVATION_INVALID; POST /auth/activate → 400 AUTH.ACTIVATION_INVALID; POST /auth/activate → 400 AUTH.ACTIVATION_INVALID |
| AUTH-ACTIVATE-SUSPENDED-01 | PASS | auth | SEC-27 |  | POST /auth/activate → 400 AUTH.ACTIVATION_INVALID |
| AUTH-CFG-DEFAULT-01 | PASS | auth | SEC-23 |  |  |
| AUTH-CFG-DUPLICATE-01 | PASS | auth | SEC-23 |  |  |
| AUTH-CFG-DUPLICATE-PREVIEW-01 | PASS | finance | REV-075 |  |  |
| AUTH-CFG-MISSING-DIGEST-01 | PASS | auth | SEC-23 |  |  |
| AUTH-CFG-MISSING-PREVIEW-01 | PASS | finance | REV-075 |  |  |
| AUTH-CFG-NO-BYPASS-01 | PASS | auth | SEC-23, SEC-27 |  |  |
| AUTH-CFG-VALID-01 | PASS | auth | SEC-23, REV-075 |  |  |
| AUTH-CFG-WEAK-01 | PASS | auth | SEC-23 |  |  |
| AUTH-JWT-BOOT-01 | PASS | auth | SEC-23 | start error: server exited during start (code 1, signal null); see .work/server-no-jwt-secret.log |  |
| AUTH-JWT-DEFAULT-FORGE-01 | PASS | auth | SEC-23 |  |  |
| AUTH-LEGACY-SESSION-01 | PASS | auth | SEC-27 |  | POST /auth/refresh → 401 AUTH.INVALID_REFRESH_TOKEN; GET /auth/me → 401 GENERIC.UNAUTHORIZED; POST /auth/login → 200 |
| AUTH-LOGIN-DERIVE-01 | PASS | auth | SEC-01 |  | POST /auth/login → 200; GET /auth/me → 200 |
| AUTH-LOGIN-MEMBERSHIP-INJECT-01 | PASS | auth | SEC-01 |  | POST /auth/login → 200 |
| AUTH-LOGIN-TENANT-INJECT-01 | PASS | auth | SEC-01 | JWT tenantId claim = T_A | POST /auth/login → 200; GET /auth/me → 200 |
| AUTH-LOGIN-TENANT-INJECT-02 | PASS | auth | SEC-01 |  | POST /auth/login → 200; GET /documents/D_B1 → 404 DOCUMENT.NOT_FOUND |
| AUTH-LOGINV2-FOREIGN-01 | PASS | auth | SEC-01 |  | POST /auth/login-v2 → 401 AUTH.INVALID_CREDENTIALS |
| AUTH-LOGINV2-OWN-01 | PASS | auth | SEC-01 |  | POST /auth/login-v2 → 200; GET /auth/me → 200 |
| AUTH-LOGINV2-REMOVED-01 | PASS | auth | SEC-01 |  | POST /auth/login-v2 → 401 AUTH.INVALID_CREDENTIALS |
| AUTH-LOGOUT-01 | PASS | auth | SEC-27 |  | POST /auth/login → 200; POST /auth/logout → 200; POST /auth/refresh → 401 AUTH.INVALID_REFRESH_TOKEN |
| AUTH-LOGOUT-CONCURRENT-LOGIN-01 | PASS | auth | SEC-27 | iterations: 8, new sessions ended by a racing logout: 0 | POST /auth/login → 200; POST /auth/logout → 200; POST /auth/login → 200 |
| AUTH-LOGOUT-STALE-01 | PASS | auth | SEC-27 |  | POST /auth/login → 200; POST /auth/login → 200; POST /auth/logout → 401 AUTH.SESSION_ENDED |
| AUTH-MEMBERSHIP-RACE-01 | PASS | auth | SEC-12 | iterations: 6, tokens usable after revocation: 0 | POST /auth/login-v2 → 200; POST /auth/refresh → 401 AUTH.INVALID_REFRESH_TOKEN; GET /auth/me → 401 AUTH.TENANT_ACCESS_REVOKED |
| AUTH-PASSWORD-CHANGE-01 | PASS | auth | SEC-27 |  | POST /auth/login → 200; POST /auth/change-password → 200; POST /auth/refresh → 401 AUTH.INVALID_REFRESH_TOKEN |
| AUTH-PASSWORD-RESET-01 | PASS | auth | SEC-27 |  | POST /auth/login → 200; POST /auth/reset-password → 200; POST /auth/refresh → 401 AUTH.INVALID_REFRESH_TOKEN |
| AUTH-PLATFORM-01 | PASS | auth | SEC-11 |  | POST /auth/login → 200; GET /documents/D_B1 → 200 |
| AUTH-PLATFORM-REFRESH-01 | PASS | auth | SEC-11 |  | POST /auth/login → 200; POST /auth/refresh → 200; GET /documents/D_B1 → 200 |
| AUTH-PWCHANGE-CONCURRENT-01 | PASS | auth | SEC-27 | statuses: 400,200,400 | POST /auth/login → 200; POST /auth/change-password → 400 AUTH.PASSWORD_CHANGE_CONFLICT; POST /auth/change-password → 200 |
| AUTH-REFRESH-FORGED-01 | PASS | auth | SEC-12, SEC-27 |  | POST /auth/login → 200; POST /auth/refresh → 401 AUTH.INVALID_REFRESH_TOKEN |
| AUTH-REFRESH-PREFIX-01 | PASS | auth | SEC-27 |  | POST /auth/login → 200; POST /auth/refresh → 401 AUTH.INVALID_REFRESH_TOKEN |
| AUTH-REFRESH-PRESERVE-01 | PASS | auth | SEC-12 |  | POST /auth/login-v2 → 200; GET /auth/me → 200; POST /auth/refresh → 200 |
| AUTH-RESET-CONCURRENT-01 | PASS | auth | SEC-27 | statuses: 200,400,400,400 | POST /auth/reset-password → 400 AUTH.RESET_INVALID; POST /auth/reset-password → 400 AUTH.RESET_INVALID; POST /auth/reset-password → 400 AUTH.RESET_INVALID |
| AUTH-REUSE-AUDIT-01 | PASS | auth | SEC-27 |  | POST /auth/login → 200; POST /auth/refresh → 200; POST /auth/refresh → 401 AUTH.INVALID_REFRESH_TOKEN |
| AUTH-REVOKE-ACCESS-01 | PASS | auth | SEC-12 |  | POST /auth/login-v2 → 200; GET /auth/me → 200; GET /documents/D_B1 → 401 AUTH.TENANT_ACCESS_REVOKED |
| AUTH-REVOKE-REFRESH-01 | PASS | auth | SEC-12 |  | POST /auth/login-v2 → 200; GET /auth/me → 200; POST /auth/refresh → 401 AUTH.INVALID_REFRESH_TOKEN |
| AUTH-ROTATE-CONCURRENT-01 | PASS | auth | SEC-27 | statuses: 200,401,401,401,401,401,401,401 | POST /auth/login → 200; POST /auth/refresh → 200; POST /auth/refresh → 401 AUTH.INVALID_REFRESH_TOKEN |
| AUTH-ROTATE-REPLAY-01 | PASS | auth | SEC-27 |  | POST /auth/login → 200; POST /auth/refresh → 200; POST /auth/refresh → 401 AUTH.INVALID_REFRESH_TOKEN |
| AUTH-STORED-CREDENTIAL-01 | PASS | auth | SEC-27 |  | POST /auth/login → 200 |
| AUTH-SWITCH-CONCURRENT-01 | PASS | auth | SEC-12, SEC-27 | statuses: 401,200,401,401,401,401 | POST /auth/login-v2 → 200; POST /auth/switch-tenant → 200; POST /auth/switch-tenant → 401 AUTH.SESSION_ENDED |
| AUTH-SWITCH-FOREIGN-01 | PASS | auth | SEC-12 |  | POST /auth/login → 200; POST /auth/switch-tenant → 401 AUTH.TENANT_MEMBERSHIP_REQUIRED |
| AUTH-SWITCH-NEWSID-01 | PASS | auth | SEC-12, SEC-27 |  | POST /auth/login-v2 → 200; POST /auth/switch-tenant → 200; GET /auth/me → 401 AUTH.SESSION_ENDED |
| AUTH-SWITCH-OWN-01 | PASS | auth | SEC-12 |  | POST /auth/login-v2 → 200; POST /auth/switch-tenant → 200; GET /auth/me → 200 |
| AUTH-SWITCH-REFRESH-01 | PASS | auth | SEC-12 |  | POST /auth/login-v2 → 200; POST /auth/switch-tenant → 200; POST /auth/refresh → 200 |
| AUTH-TENANT-REMOVED-SWITCH-01 | PASS | auth | SEC-12 |  | POST /auth/login → 200; POST /auth/switch-tenant → 401 AUTH.TENANT_MEMBERSHIP_REQUIRED; GET /auth/me → 200 |
| AUTH-TENANT-SUSPENDED-01 | PASS | auth | SEC-12 |  | POST /auth/login-v2 → 200; GET /auth/me → 401 AUTH.TENANT_ACCESS_REVOKED; POST /auth/refresh → 401 AUTH.INVALID_REFRESH_TOKEN |
| AUTH-TOKEN-ALG-01 | PASS | auth | SEC-27 |  | POST /auth/refresh → 401 AUTH.INVALID_REFRESH_TOKEN; POST /auth/refresh → 401 AUTH.INVALID_REFRESH_TOKEN |
| AUTH-TOKEN-BADSIG-01 | PASS | auth | SEC-27 |  | POST /auth/login → 200; POST /auth/refresh → 401 AUTH.INVALID_REFRESH_TOKEN; POST /auth/refresh → 401 AUTH.INVALID_REFRESH_TOKEN |
| AUTH-TOKEN-EXPIRED-01 | PASS | auth | SEC-27 |  | POST /auth/refresh → 401 AUTH.INVALID_REFRESH_TOKEN |
| AUTH-TOKEN-ISS-AUD-01 | PASS | auth | SEC-27 |  | POST /auth/refresh → 401 AUTH.INVALID_REFRESH_TOKEN; POST /auth/refresh → 401 AUTH.INVALID_REFRESH_TOKEN; POST /auth/refresh → 401 AUTH.INVALID_REFRESH_TOKEN |
| AUTH-TOKEN-MISSING-CLAIMS-01 | PASS | auth | SEC-27 |  | POST /auth/refresh → 401 AUTH.INVALID_REFRESH_TOKEN; POST /auth/refresh → 401 AUTH.INVALID_REFRESH_TOKEN; POST /auth/refresh → 401 AUTH.INVALID_REFRESH_TOKEN |
| AUTH-TOKEN-NEVER-ISSUED-01 | PASS | auth | SEC-27 |  | POST /auth/login → 200; POST /auth/refresh → 401 AUTH.INVALID_REFRESH_TOKEN; POST /auth/refresh → 200 |
| AUTH-TOKEN-PURPOSE-01 | PASS | auth | SEC-27 |  | POST /auth/refresh → 401 AUTH.INVALID_REFRESH_TOKEN; POST /auth/refresh → 401 AUTH.INVALID_REFRESH_TOKEN |
| AUTH-TOKEN-REFRESH-AS-ACCESS-01 | PASS | auth | SEC-27 |  | POST /auth/login → 200; GET /auth/me → 401 GENERIC.UNAUTHORIZED; GET /auth/me → 401 GENERIC.UNAUTHORIZED |
| AUTH-TOKEN-VALID-01 | PASS | auth | SEC-27 |  | POST /auth/login → 200; POST /auth/refresh → 200; GET /auth/me → 200 |
| AUTH-UNAUTH-01 | PASS | auth |  |  | GET /documents → 401 GENERIC.UNAUTHORIZED; GET /employees → 401 GENERIC.UNAUTHORIZED; GET /workflows → 401 GENERIC.UNAUTHORIZED |
| AUTH-UNSCOPED-LEGACY-01 | PASS | auth | SEC-01, SEC-12 |  | POST /auth/login → 200; GET /auth/me → 200; GET /auth/me → 401 AUTH.TENANT_ACCESS_REVOKED |
| AUTH-UNSCOPED-REJECTED-01 | PASS | auth | SEC-01, SEC-12 |  | POST /auth/login → 200; GET /auth/me → 401 AUTH.TENANT_ACCESS_REVOKED; GET /auth/me → 200 |
| AUTH-USER-DELETED-01 | PASS | auth | SEC-27 |  | POST /auth/login → 200; POST /auth/refresh → 401 AUTH.INVALID_REFRESH_TOKEN; GET /auth/me → 401 AUTH.USER_NOT_FOUND |
| AUTH-USER-DISABLED-01 | PASS | auth | SEC-27 |  | POST /auth/login → 200; POST /auth/refresh → 401 AUTH.INVALID_REFRESH_TOKEN; GET /auth/me → 401 AUTH.ACCOUNT_STATUS |
| BD01-AGENCY-BYID-CROSS-01 | PASS | agencies | SEC-11 |  | GET /agencies/AG_B1/permission-overrides → 404 GENERIC.NOT_FOUND; POST /agencies/AG_B1/permission-overrides → 404 GENERIC.NOT_FOUND |
| BD01-DOC-DELETE-CROSS-01 | PASS | documents | SEC-05, SEC-11 |  | DELETE /documents/D_B_V_DELETE → 404 DOCUMENT.NOT_FOUND |
| BD01-DOC-SCOPE-MATRIX-01 | PASS | documents | SEC-11, SEC-05 | ok platform, tenant B selected: D_B1 listed; ok platform by-id D_B1 allowed; ok tenant System Admin, tenant B selected: 403, nothing listed; ok tenant System Admin by-id D_B1 denied; ok multi-membership (tenant A selecte | POST /auth/login → 200; GET /documents?limit=500&search=D_B1&tenantId=T_B → 200; GET /documents/D_B1 → 200 |
| BD01-LOG-DELETE-CROSS-01 | PASS | logs | SEC-20, SEC-11 |  | DELETE /logs/AL_B_V → 404 LOG.NOT_FOUND |
| BD01-PA-OPERATOR-ROLES-01 | PASS | auth | SEC-11 |  | POST /auth/login → 200; POST /roles → 201; DELETE /roles/uuid → 403 AUTH.PLATFORM_ADMIN_REQUIRED |
| BD01-PA-SUPER-BACKUP-01 | PASS | auth | SEC-11 |  | GET /backup/schedule → 200; GET /backup/schedule → 403 AUTH.PLATFORM_ADMIN_REQUIRED |
| BD01-PA-SUPPORT-NOWRITE-01 | PASS | auth | SEC-11 |  | DELETE /documents/D_B_V_DELETE → 404 DOCUMENT.NOT_FOUND; POST /roles → 403 AUTH.PLATFORM_ADMIN_REQUIRED |
| BD01-PA-SUPPORT-READ-01 | PASS | auth | SEC-11 |  | POST /auth/login → 200; GET /documents?limit=500&search=D_B1&tenantId=T_B → 200 |
| BD01-PLATFORM-ONLY-BACKUP-01 | PASS | auth | SEC-11 |  | GET /backup → 403 AUTH.PLATFORM_ADMIN_REQUIRED; GET /backup/schedule → 403 AUTH.PLATFORM_ADMIN_REQUIRED |
| BD01-PLATFORM-ONLY-LOGCLEAR-01 | PASS | logs | SEC-20, SEC-11 |  | DELETE /logs?entity=SECFIX_NO_SUCH_ENTITY → 403 AUTH.PLATFORM_ADMIN_REQUIRED |
| BD01-PLATFORM-ONLY-ROLES-01 | PASS | auth | SEC-11 |  | POST /roles → 403 AUTH.PLATFORM_ADMIN_REQUIRED |
| BD01-PLATFORM-ONLY-SETTINGS-01 | PASS | auth | SEC-11 |  | PATCH /settings → 403 AUTH.PLATFORM_ADMIN_REQUIRED |
| BD01-RB-HARD-CROSS-01 | PASS | recycle-bin | SEC-07, SEC-11 |  | DELETE /recycle-bin/DOCUMENT/D_B_RB_HARD → 404 GENERIC.NOT_FOUND |
| BD01-ROLENAME-SELECTION-01 | PASS | auth | SEC-11 |  | POST /auth/login → 200; GET /documents?limit=200&tenantId=T_B → 403 TENANT.SELECTION_NOT_AUTHORIZED |
| BD01-SYSADMIN-TENANT-OVERRIDE-01 | PASS | documents | SEC-11 |  | GET /documents?limit=200&tenantId=T_B → 403 TENANT.SELECTION_NOT_AUTHORIZED |
| BD01-TENANT-ADMIN-OWN-01 | PASS | auth | SEC-11 |  | GET /documents?limit=500&search=D_A1 → 200; GET /users/U_A_HR/permissions → 200; GET /tenants/T_A/memberships → 200 |
| BD01-TENANT-MEMBERS-FOREIGN-01 | PASS | tenants | SEC-11 |  | GET /tenants/T_B/memberships → 403 TENANT.NOT_A_MEMBER |
| BD01-USER-BYID-CROSS-01 | PASS | users | SEC-11 |  | GET /users/U_B_HR/permissions → 404 USER.NOT_FOUND; POST /users/U_B_HR/permissions → 404 USER.NOT_FOUND |
| BD05-ALL-TENANTS-01 | PASS | employees | SEC-11 |  | GET /employees?limit=500 → 200; GET /employees?limit=500&tenantId=T_B → 200 |
| BD05-DIFFROLE-01 | PASS | auth | SEC-11 |  | POST /auth/login → 200; GET /auth/me → 200; POST /auth/login → 200 |
| BD05-KPI-LIST-CONSISTENT-01 | PASS | reports | SEC-11 |  | GET /reports/dashboard?tenantId=T_A → 200; GET /employees?limit=1&tenantId=T_A → 200; GET /reports/dashboard?tenantId=T_B → 200 |
| BD05-MEMBERSHIP-ROLE-SET-01 | PASS | tenants | SEC-11 |  | PUT /tenants/T_B/memberships/U_MEMBER_NOROLE/role → 403 TENANT.NOT_A_MEMBER; POST /auth/login → 200; PUT /tenants/T_B/memberships/U_MEMBER_NOROLE/role → 200 |
| BD05-MULTI-MEMBERSHIP-01 | PASS | auth | SEC-11 |  | POST /auth/login → 200; POST /auth/switch-tenant → 200; GET /documents?limit=500&search=D_B1 → 200 |
| BD05-MUTATION-BODY-TENANT-01 | PASS | employees | SEC-11 |  | POST /employees → 201 |
| BD05-MUTATION-NO-TENANT-01 | PASS | employees | SEC-11 |  | POST /auth/login → 200; POST /employees → 403 TENANT.MUTATION_TENANT_REQUIRED; POST /agencies → 403 TENANT.MUTATION_TENANT_REQUIRED |
| BD05-NOROLE-MEMBER-01 | PASS | auth | SEC-11, SEC-12 |  | POST /auth/login → 200; POST /auth/switch-tenant → 200; GET /auth/me → 200 |
| BD05-REMOVED-SUSPENDED-01 | PASS | auth | SEC-12 |  | POST /auth/login → 200; POST /auth/switch-tenant → 401 AUTH.TENANT_MEMBERSHIP_REQUIRED; POST /auth/login → 200 |
| BD05-SEARCH-FILTER-01 | PASS | employees | SEC-04, SEC-11 |  | GET /employees?limit=500&search=EB1 → 200; GET /employees?limit=500&search=EB1&tenantId=T_A → 200 |
| BD05-SELECT-FOREIGN-01 | PASS | employees | SEC-11 |  | GET /employees?limit=500&tenantId=T_B → 403 TENANT.SELECTION_NOT_AUTHORIZED; GET /reports/dashboard?tenantId=T_B → 403 TENANT.SELECTION_NOT_AUTHORIZED |
| BD05-SELECT-OWN-01 | PASS | documents | SEC-11 |  | POST /auth/login → 200; GET /employees?limit=500&tenantId=T_A → 200 |
| BD06-EXECUTION-ISOLATION-01 | PASS | workflow | BD-06, SEC-09 |  | POST /workflows/assign → 201; POST /workflows/assign → 201; GET /workflows/WF_GLOBAL/board → 200 |
| BD06-GLOBAL-TEMPLATE-01 | PASS | workflow | SEC-09, BD-06 | tenant PATCH HTTP 403 WORKFLOW.GLOBAL_TEMPLATE_READ_ONLY | GET /workflows → 200; PATCH /workflows/WF_GLOBAL → 403 WORKFLOW.GLOBAL_TEMPLATE_READ_ONLY; POST /auth/login → 200 |
| BD06-L12-PLATFORM-TENANT-FILTER-01 | PASS | workflow | SEC-09, BD-06 |  | POST /auth/login → 200; GET /workflows?tenantId=T_A → 200 |
| BD07-PERMISSION-REVOKE | PASS | rbac | SEC-17, BD-07 | fixture step: role_permissions row HR Manager/logs:read removed, restored afterwards | GET /logs?limit=1 → 200; GET /logs?limit=1 → 403 GENERIC.FORBIDDEN; GET /logs?limit=1 → 200 |
| BD08-PLATFORM-NOTIFICATIONS | PASS | notifications | SEC-06, BD-08 | recipients: U_MEMBER_NOROLE, U_DIFFROLE, U_PA_SUPPORT, U_PA_OPERATOR, U_SUSPENDED_B, U_A_COMPLIANCE, U_A_NOMEMBER, U_2FA, U_REVOKE, U_A_SYSADMIN, U_TRI, U_TRI_REV, U_MULTI, U_A_HR |  |
| BD09-DOC-MISMATCH | OBSERVED | documents | BD-09 | {"D_MISMATCH_TA_OWNER_B":{"inList":false,"detail":404},"D_MISMATCH_TB_OWNER_A":{"inList":false,"detail":404}} | GET /documents?limit=200 → 200; GET /documents/D_MISMATCH_TA_OWNER_B → 404 DOCUMENT.NOT_FOUND; GET /documents/D_MISMATCH_TB_OWNER_A → 404 DOCUMENT.NOT_FOUND |
| BD09-DOC-NULL-TENANT | OBSERVED | documents | BD-09 | detail HTTP 404; in list: false | GET /documents/D_NULL → 404 DOCUMENT.NOT_FOUND; GET /documents?limit=200 → 200 |
| BD09-WF-ASSIGNMENT-MISMATCH | OBSERVED | workflow | BD-09 | {"ASG_MIX_TA_ON_WFB/U_A_HR":"404","ASG_MIX_TA_ON_WFB/U_B_HR":"404","ASG_NULL_ON_WFA/U_A_HR":"200 flagged","ASG_NULL_ON_WFA/U_B_HR":"404"} | PATCH /workflows/progress/ASG_MIX_TA_ON_WFB_P1/flag → 404 WORKFLOW.PROGRESS_NOT_FOUND; PATCH /workflows/progress/ASG_MIX_TA_ON_WFB_P1/flag → 404 WORKFLOW.PROGRESS_NOT_FOUND; PATCH /workflows/progress/ASG_NULL_ON_WFA_P1/f |
| BD10-ATTENDANCE-ATTACHMENT-01 | PASS | documents | SEC-03, SEC-10 |  | GET /documents/D_A4_ATT/file → 403 GENERIC.FORBIDDEN; GET /attendance/employees/E_A4?year=2026&month=11 → 403 GENERIC.FORBIDDEN |
| BD10-CONTRACT-REFERENCE-01 | PASS | documents | SEC-03 |  | GET /employees/E_A4/contracts → 403 GENERIC.FORBIDDEN; GET /employees/E_A4/contracts → 200 |
| BD10-DOCS-HR-POSITIVE-01 | PASS | documents | SEC-03 |  | GET /documents/D_A4_SHARED/file → 200 |
| BD10-DOCS-NOT-SHARED-01 | PASS | documents | SEC-03, SEC-05 |  | GET /documents?limit=200&entityType=EMPLOYEE&entityId=E_A4 → 403 GENERIC.FORBIDDEN; GET /employees/E_A4/documents → 403 GENERIC.FORBIDDEN; GET /documents/D_A4_SHARED → 403 GENERIC.FORBIDDEN |
| BD10-EMPLOYEE-SHARED-01 | PASS | documents | SEC-03, SEC-05 |  | GET /employees/E_A4 → 200 |
| BD30-PRIVATE-NOTE-VISIBILITY-01 | PASS | workflow | SEC-09, BD-30 | candidate/fe327afc-b563-4a34-8e00-460ed81d7ae4: hidden; stages/3cdb2b5a-36ec-41e1-8450-a3fd71653a04: hidden; 9989e49a-d129-4631-8ba3-e7c8a671ab49/board: hidden; candidate/fe327afc-b563-4a34-8e00-460ed81d7ae4: hidden | POST /auth/login → 200; GET /workflows/candidate/AP_A_CAND/assignments → 200; GET /workflows/stages/WF_A_S1/details → 200 |
| BD31-REQUIRES-APPROVAL-NO-APPROVERS-01 | PASS | workflow | SEC-09, BD-31 | advance: HTTP 409 WORKFLOW.STAGE_HAS_NO_ELIGIBLE_APPROVERS | POST /workflows/assignments/ASG_A_NOAPR/advance → 409 WORKFLOW.STAGE_HAS_NO_ELIGIBLE_APPROVERS; PATCH /workflows/progress/ASG_A_NOAPR_P1 → 409 WORKFLOW.STAGE_HAS_NO_ELIGIBLE_APPROVERS; POST /workflows/progress/ASG_A_NOAP |
| BD32-NOTE-AUTHOR-01 | PASS | workflow | SEC-09, BD-32 |  | POST /auth/login → 200; DELETE /workflows/notes/ASG_A_N2 → 403 NOTE.AUTHOR_OR_ADMIN_REQUIRED |
| BD46-APPLICANT-PHOTO-01 | PASS | storage | SEC-16 |  | GET /applicants/AP_A_CAND/photo → 200; GET /applicants/AP_A_CAND/photo → 404 APPLICANT.NOT_FOUND |
| BD46-AVATAR-01 | PASS | storage | SEC-16 |  | GET /users/U_A_HR/avatar → 200; POST /auth/login → 200; GET /users/U_A_HR/avatar → 200 |
| BD46-DRAFT-CAPABILITY-01 | PASS | storage | SEC-16, SEC-15 |  | GET /application-drafts/mine/photo → 200; GET /application-drafts/mine/documents/secfix-draft-doc-1/file → 200; GET /application-drafts/mine/photo → 404 IMAGE.NOT_FOUND |
| BD46-EMP-PHOTO-CROSS-01 | PASS | storage | SEC-16, SEC-11 |  | GET /employees/E_B1/photo → 404 IMAGE.NOT_FOUND; POST /auth/login → 200; GET /employees/E_B1/photo → 404 IMAGE.NOT_FOUND |
| BD46-EMP-PHOTO-PERMISSION-01 | PASS | storage | SEC-16 |  | POST /auth/login → 200; GET /employees/E_A4/photo → 200; GET /employees/E_A1/photo → 404 IMAGE.NOT_FOUND |
| BD46-EMP-PHOTO-SAME-01 | PASS | storage | SEC-16 |  | POST /auth/login → 200; GET /employees/E_A4/photo → 200 |
| BD46-PERSONAL-IMAGE-STATIC-01 | PASS | storage | SEC-16 |  | GET /uploads/applicants/AP_A_CAND/photos/secfix-photo.png → 404 FILE.NOT_FOUND; HEAD /uploads/applicants/AP_A_CAND/photos/secfix-photo.png → 404; GET /uploads/employees/E_A4/photos/secfix-emp-a4.png → 404 FILE.NOT_FOUND |
| BD46-PHOTO-CLIENT-LOCATOR-01 | PASS | storage | SEC-16 |  | PATCH /employees/E_A4 → 403 GENERIC.FORBIDDEN |
| BD46-PHOTO-LOCATOR-ABUSE-01 | PASS | storage | SEC-16, SEC-02 |  | GET /employees/E_A2/photo → 404 IMAGE.NOT_FOUND |
| BD47-ERROR-NO-LOCATOR-01 | PASS | storage | SEC-16 |  | GET /documents/D_C_MISSING/file → 404 DOCUMENT.FILE_UNAVAILABLE |
| BD47-FLAGS-01 | PASS | storage | SEC-16 |  | GET /employees/E_A4 → 200; GET /documents/D_A1 → 200; GET /auth/me → 200 |
| BD47-NO-LOCATORS-01 | PASS | storage | SEC-16 |  | GET /employees/E_A4 → 200; GET /employees?limit=50 → 200; GET /applicants/AP_A_CAND → 200 |
| BD47-PUBLIC-LOGO-KEPT-01 | PASS | storage | SEC-16 |  | GET /agencies/AG_A1 → 200 |
| COMP-ALERT-UPDATE-CROSS-01 | PASS | compliance | SEC-07 |  | PATCH /compliance/alerts/CA_B_V → 404 COMPLIANCE.ALERT_NOT_FOUND |
| COMP-ALERTS-CROSS-01 | PASS | compliance | SEC-07 |  | GET /compliance/alerts?limit=200 → 200 |
| COMP-ALERTS-SAME-01 | PASS | compliance | SEC-07 |  | GET /compliance/alerts?limit=200 → 200 |
| COMP-EMP-CROSS-01 | PASS | compliance | SEC-07 |  | GET /compliance/employees/E_B1 → 404 GENERIC.NOT_FOUND |
| COMP-EXPIRING-CROSS-01 | PASS | compliance | SEC-07 |  | GET /compliance/expiring-documents?days=60 → 200 |
| CP-CROSS-01 | PASS | company-profiles | SEC-30, SEC-21 |  | GET /company-profiles/uuid → 404 GENERIC.NOT_FOUND; PATCH /company-profiles/uuid → 404 GENERIC.NOT_FOUND; DELETE /company-profiles/uuid → 404 GENERIC.NOT_FOUND |
| CP-OWN-01 | PASS | company-profiles | SEC-21 |  | POST /auth/login → 200; POST /company-profiles → 201; GET /company-profiles/uuid → 200 |
| CP-OWNER-B-01 | PASS | company-profiles | SEC-30 |  | POST /auth/login → 200; GET /company-profiles/uuid → 200 |
| D100-F2-CLEANUP-01 | PASS | recycle-bin | DOC100-F2 |  | POST /auth/login → 200; POST /recycle-bin/cleanup/execute → 409 RECYCLE_BIN.CLEANUP_PROTECTED_HISTORY |
| D100-F2-HISTORY-01 | PASS | recycle-bin | DOC100-F2, DOC100-F3 |  | POST /auth/login → 200; DELETE /recycle-bin/EMPLOYEE/uuid → 409 EMPLOYEE.PERMANENT_DELETE_PROTECTED_HISTORY; DELETE /recycle-bin/EMPLOYEE/uuid → 409 EMPLOYEE.PERMANENT_DELETE_PROTECTED_HISTORY |
| D100-F2-NOHISTORY-01 | PASS | recycle-bin | DOC100-F2 |  | DELETE /recycle-bin/EMPLOYEE/uuid → 200 |
| D100-F2-RACE-ATTENDANCE-01 | PASS | recycle-bin | DOC100-F2 |  | DELETE /recycle-bin/EMPLOYEE/uuid → 409 EMPLOYEE.PERMANENT_DELETE_PROTECTED_HISTORY |
| D100-F2-RACE-FINANCE-01 | PASS | finance | DOC100-F2 |  | POST /auth/login → 200; POST /finance → 404 EMPLOYEE.NOT_FOUND |
| D100-F3-FK-409-01 | PASS | recycle-bin | DOC100-F3 |  | DELETE /recycle-bin/EMPLOYEE/uuid → 409 GENERIC.REFERENCED_RECORDS |
| D100-F4-REPORT-EXPORT-01 | PASS | reports | DOC100-F4 |  | POST /reports → 201; POST /reports/uuid/export → 201 |
| D100-F4-REPORT-PLATFORM-01 | PASS | reports | DOC100-F4 |  | POST /reports/preview → 201 |
| D100-F4-REPORT-TENANT-01 | PASS | reports | DOC100-F4 |  | POST /reports/preview → 201; POST /auth/login → 200; POST /reports/preview → 201 |
| D100-F5-ORPHAN-CROSS-01 | PASS | attendance | DOC100-F5 |  | PATCH /documents/uuid → 404 DOCUMENT.NOT_FOUND; DELETE /documents/uuid → 404 DOCUMENT.NOT_FOUND; PATCH /attendance/uuid → 404 GENERIC.NOT_FOUND |
| D100-F5-ORPHAN-LEGACY-LOCK-01 | PASS | attendance | DOC100-F5 |  | PATCH /documents/uuid → 400 ATTENDANCE.PERIOD_LOCKED |
| D100-F5-ORPHAN-LOCK-01 | PASS | attendance | DOC100-F5 |  | POST /attendance/locked-periods → 201; PATCH /documents/uuid → 400 ATTENDANCE.PERIOD_LOCKED; DELETE /documents/uuid → 400 ATTENDANCE.PERIOD_LOCKED |
| D100-F5-ORPHAN-UNOWNED-01 | PASS | attendance | DOC100-F5, DOC100-F4 |  | PATCH /documents/uuid → 404 DOCUMENT.NOT_FOUND; GET /documents/uuid → 404 DOCUMENT.NOT_FOUND; PATCH /documents/uuid → 409 ATTENDANCE.HISTORICAL_RECORD_LOCK_UNVERIFIABLE |
| D100-F6-BOARD-01 | PASS | workflow | DOC100-F6 |  | GET /workflows/WF_A_FREE/board → 200; GET /workflows/WF_A_FREE/board → 200; GET /workflows/stages/WF_A_FREE_S1/details → 200 |
| D100-F6-MUTATION-01 | PASS | workflow | DOC100-F6 |  | POST /workflows/assignments/uuid/advance → 409 WORKFLOW.PERSON_MISSING; POST /workflows/progress/uuid/complete → 409 WORKFLOW.PERSON_MISSING; POST /workflows/progress/uuid/notes → 409 WORKFLOW.PERSON_MISSING |
| DOC-ARCHIVE-CROSS-01 | PASS | documents | SEC-05 |  | POST /documents/D_B_V_ARCHIVE/archive → 404 DOCUMENT.NOT_FOUND |
| DOC-ARCHIVE-SAME-01 | PASS | documents | SEC-05 |  | POST /documents/D_A_V_ARCHIVE/archive → 200; POST /documents/D_A_V_UNARCHIVE/unarchive → 200 |
| DOC-BULK-CROSS-01 | PASS | documents | SEC-05 |  | POST /documents/bulk-download → 200 |
| DOC-BULK-SAME-01 | PASS | documents | SEC-05 |  | POST /documents/bulk-download → 200 |
| DOC-BYENTITY-CROSS-01 | PASS | documents | SEC-07 |  | GET /documents/entity/EMPLOYEE/E_A1 → 200; GET /documents/entity/EMPLOYEE/E_B1 → 200 |
| DOC-CONTRACT-LINK-CROSS-01 | PASS | documents | SEC-18 |  | POST /employees/E_A1/contracts → 404 DOCUMENT.NOT_FOUND |
| DOC-CONTRACT-LIST-CROSS-01 | PASS | documents | SEC-18 |  | GET /employees/E_B1/contracts → 404 GENERIC.NOT_FOUND |
| DOC-CONTRACT-SAME-01 | PASS | documents | SEC-18 |  | POST /employees/E_A1/contracts → 201 |
| DOC-DELETE-SAME-01 | PASS | documents | SEC-05 |  | POST /auth/login → 200; DELETE /documents/D_A_V_DELETE → 200 |
| DOC-DETAIL-CROSS-01 | PASS | documents | SEC-05 |  | GET /documents/D_B1 → 404 DOCUMENT.NOT_FOUND |
| DOC-DETAIL-SAME-01 | PASS | documents | SEC-05 |  | GET /documents/D_A1 → 200 |
| DOC-EMP-SUBRES-CROSS-01 | PASS | documents | SEC-07 | documents: HTTP 403; compliance: HTTP 403; certifications: HTTP 403 | GET /employees/E_B1/documents → 403 GENERIC.FORBIDDEN; GET /employees/E_B1/compliance → 403 GENERIC.FORBIDDEN; GET /employees/E_B1/certifications → 403 GENERIC.FORBIDDEN |
| DOC-EXPIRING-CROSS-01 | PASS | documents | SEC-07 |  | GET /documents/expiring?days=60 → 200 |
| DOC-EXPIRING-SAME-01 | PASS | documents | SEC-07 |  | GET /documents/expiring?days=60 → 200 |
| DOC-FILE-CROSS-01 | PASS | documents | SEC-05 |  | GET /documents/D_B1/file → 404 DOCUMENT.NOT_FOUND |
| DOC-FILE-SAME-01 | PASS | documents | SEC-16 |  | GET /documents/D_A1/file → 200 |
| DOC-KPI-CROSS-01 | PASS | documents | SEC-07 |  | GET /documents/kpis → 200 |
| DOC-LIST-CROSS-01 | PASS | documents | SEC-07 |  | GET /documents?limit=200 → 200 |
| DOC-LIST-SAME-01 | PASS | documents | SEC-07 |  | POST /auth/login → 200; GET /documents?limit=200 → 200 |
| DOC-META-AUDIT-01 | PASS | documents | SEC-02 |  | PATCH /documents/D_A_V_META → 400 DOCUMENT.FIELD_NOT_EDITABLE |
| DOC-META-FILEURL-01 | PASS | documents | SEC-02 |  | PATCH /documents/D_A_V_META → 400 DOCUMENT.FIELD_NOT_EDITABLE |
| DOC-META-STATUS-01 | PASS | documents | SEC-02 |  | PATCH /documents/D_A_V_META → 400 DOCUMENT.FIELD_NOT_EDITABLE |
| DOC-META-TENANT-01 | PASS | documents | SEC-02 |  | PATCH /documents/D_A_V_META → 400 DOCUMENT.FIELD_NOT_EDITABLE |
| DOC-PATCH-CROSS-01 | PASS | documents | SEC-02, SEC-05 |  | PATCH /documents/D_B_V_PATCH → 404 DOCUMENT.NOT_FOUND |
| DOC-PATCH-SAME-01 | PASS | documents | SEC-02 |  | PATCH /documents/D_A_V_PATCH → 200 |
| DOC-PUBLIC-UPLOAD-01 | PASS | documents | SEC-15 |  | POST /documents/public/upload → 403 DOCUMENT.PUBLIC_UPLOAD_NOT_AUTHORIZED |
| DOC-REJECT-CROSS-01 | PASS | documents | SEC-05 |  | POST /documents/D_B_V_META/verify → 404 DOCUMENT.NOT_FOUND |
| DOC-RENEW-CROSS-01 | PASS | documents | SEC-05 |  | POST /documents/D_B_V_RENEW/renew → 404 DOCUMENT.NOT_FOUND |
| DOC-RENEW-SAME-01 | PASS | documents | SEC-05 |  | POST /documents/D_A_V_RENEW/renew → 201 |
| DOC-SEARCH-CROSS-01 | PASS | documents | SEC-07 |  | GET /documents?limit=200&search=SECFIX → 200 |
| DOC-STORAGE-SSRF-01 | PASS | documents | SEC-02 |  | POST /documents/bulk-download → 200 |
| DOC-STORAGE-SSRF-02 | PASS | documents | SEC-02 |  | GET /documents/D_A_SSRF/file → 404 DOCUMENT.FILE_UNAVAILABLE |
| DOC-STORAGE-STATIC-UNAUTH-01 | PASS | documents | SEC-16 |  | GET /uploads/secfix/d_b1.pdf → 404 FILE.NOT_FOUND |
| DOC-STORAGE-TRAVERSAL-01 | PASS | documents | SEC-02 |  | POST /documents/bulk-download → 200 |
| DOC-STORAGE-TRAVERSAL-02 | PASS | documents | SEC-02 |  | GET /documents/D_A_TRAVERSAL/file → 404 DOCUMENT.FILE_UNAVAILABLE |
| DOC-UNARCHIVE-CROSS-01 | PASS | documents | SEC-05 |  | POST /documents/D_B_V_UNARCHIVE/unarchive → 404 DOCUMENT.NOT_FOUND |
| DOC-UPLOAD-CROSS-01 | PASS | documents | SEC-14 |  | POST /documents/upload → 404 DOCUMENT.ENTITY_NOT_FOUND |
| DOC-UPLOAD-SAME-01 | PASS | documents | SEC-14 |  | POST /documents/upload → 201 |
| DOC-VERIFY-CROSS-01 | PASS | documents | SEC-05 |  | POST /documents/D_B_V_VERIFY/verify → 404 DOCUMENT.NOT_FOUND |
| DOC-VERIFY-SAME-01 | PASS | documents | SEC-05 |  | POST /documents/D_A_V_VERIFY/verify → 201 |
| DOCC-ATT-CROSS-01 | PASS | storage | SEC-16 |  | GET /finance/FR_C_B/attachments/FRA_C_B/file → 404 FILE.NOT_FOUND; GET /vehicles/VH_C_B/documents/VD_C_B/file → 404 FILE.NOT_FOUND; GET /employees/E_B1/work-history/WH_C_B/attachments/WHA_C_B/file → 404 FILE.NOT_FOUND |
| DOCC-ATT-PATH-01 | PASS | storage | SEC-16 |  | GET /employees/E_C_A/work-history/WH_C_B/attachments/WHA_C_B/file → 404 FILE.NOT_FOUND; GET /vehicles/VH_C_A/documents/VD_C_B/file → 404 FILE.NOT_FOUND |
| DOCC-ATT-SAME-01 | PASS | storage | SEC-16 |  | POST /auth/login → 200; GET /finance/FR_C_A/attachments/FRA_C_A/file → 200; GET /vehicles/VH_C_A/documents/VD_C_A/file → 200 |
| DOCC-BULK-LIMITS-01 | PASS | documents | SEC-02 |  | POST /documents/bulk-download → 413 DOCUMENT.BULK_TOO_MANY_FILES; POST /documents/bulk-download → 413 DOCUMENT.BULK_TOO_LARGE; POST /documents/bulk-download → 413 DOCUMENT.BULK_FILE_TOO_LARGE |
| DOCC-CAP-ATTENDANCE-01 | PASS | documents | SEC-02, BD-07 |  | POST /auth/login → 200; GET /documents/D_C_ATT_A/file → 403 GENERIC.FORBIDDEN; POST /auth/login → 200 |
| DOCC-CAP-ATTENDANCE-MUT-01 | PASS | documents | SEC-02 |  | PATCH /documents/D_C_ATT_A → 403 GENERIC.FORBIDDEN; POST /documents/D_C_ATT_A/verify → 403 GENERIC.FORBIDDEN; POST /documents/D_C_ATT_A/archive → 403 GENERIC.FORBIDDEN |
| DOCC-CAP-EMPREADER-01 | PASS | documents | SEC-02, BD-07 |  | POST /auth/login → 200; GET /employees/E_C_A → 403 GENERIC.FORBIDDEN; GET /employees/E_C_A → 200 |
| DOCC-CONTRACT-LINKS-01 | PASS | documents | SEC-18 |  | GET /employees/E_C_A/contracts → 200; GET /employees/E_C_A2/contracts → 200; GET /employees/E_A1/contracts → 200 |
| DOCC-FILE-ACTIVE-01 | PASS | storage | SEC-16 |  | GET /documents/D_C_HTML/file → 200 |
| DOCC-FILE-CROSS-01 | PASS | storage | SEC-16, SEC-02 |  | GET /documents/D_C_B_NEWKEY/file → 404 DOCUMENT.NOT_FOUND; GET /documents/D_C_NEWKEY/file → 401 GENERIC.UNAUTHORIZED; POST /auth/login → 200 |
| DOCC-FILE-HIST-01 | PASS | storage | SEC-16 |  | GET /documents/D_A1/file → 200; GET /documents/D_C_BAREKEY/file → 200 |
| DOCC-FILE-MISSING-01 | PASS | storage | SEC-16 |  | GET /documents/D_C_MISSING/file → 404 DOCUMENT.FILE_UNAVAILABLE |
| DOCC-FILE-SAME-01 | PASS | storage | SEC-16, SEC-02 |  | POST /auth/login → 200; GET /documents/D_C_NEWKEY/file → 200; GET /documents/D_C_NEWKEY/file?download=1 → 200 |
| DOCC-INVENTORY-01 | PASS | storage | SEC-16 |  |  |
| DOCC-OWNER-ATT-SPLIT-01 | PASS | documents | SEC-13 |  | GET /documents?limit=500&search=D_C_ATT_SPLIT → 200; GET /documents/D_C_ATT_SPLIT/file → 404 DOCUMENT.NOT_FOUND; GET /documents?limit=500&search=D_C_ATT_SPLIT → 200 |
| DOCC-OWNER-MOVE-01 | PASS | documents | SEC-13 |  | GET /documents/D_C_MOVE/file → 200; GET /documents/D_C_MOVE/file → 404 DOCUMENT.NOT_FOUND; GET /documents/D_C_MOVE → 404 DOCUMENT.NOT_FOUND |
| DOCC-OWNER-REPORT-01 | PASS | documents | SEC-13 |  |  |
| DOCC-PUBLIC-PHOTO-01 | PASS | documents | SEC-15 |  | POST /applicants/public/submit → 201; POST /documents/public/upload → 403 DOCUMENT.PUBLIC_UPLOAD_NOT_AUTHORIZED; POST /documents/public/upload → 403 DOCUMENT.PUBLIC_UPLOAD_NOT_AUTHORIZED |
| DOCC-PUBLIC-UPLOAD-01 | PASS | documents | SEC-15 |  | POST /applicants/public/submit → 201; POST /documents/public/upload → 403 DOCUMENT.PUBLIC_UPLOAD_NOT_AUTHORIZED; POST /documents/public/upload → 403 DOCUMENT.PUBLIC_UPLOAD_NOT_AUTHORIZED |
| DOCC-PUBLIC-UPLOAD-OK-01 | PASS | documents | SEC-15 |  | POST /applicants/public/submit → 201; POST /documents/public/upload → 201 |
| DOCC-RACE-RESTORE-PURGE-01 | PASS | recycle-bin | SEC-24 |  | POST /auth/login → 200; POST /recycle-bin/DOCUMENT/D_C_RACE_RB/restore → 404 DOCUMENT.NOT_FOUND; DELETE /recycle-bin/DOCUMENT/D_C_RACE_RB → 200 |
| DOCC-STATIC-CONF-01 | PASS | storage | SEC-16 |  | GET /uploads/documents/secfix/d_c_newkey.pdf → 404 FILE.NOT_FOUND; HEAD /uploads/documents/secfix/d_c_newkey.pdf → 404; GET /uploads/secfix/d_a1.pdf → 404 FILE.NOT_FOUND |
| DOCC-STATIC-PUBLIC-01 | PASS | storage | SEC-16 |  | GET /uploads/agencies/AG_A1/logos/secfix-logo.png → 200; POST /uploads/agencies/AG_A1/logos/secfix-logo.png → 404 FILE.NOT_FOUND |
| DOCC-STATIC-TRAVERSAL-01 | PASS | storage | SEC-16 |  | GET /uploads/agencies/AG_A1/logos/%2e%2e/%2e%2e/%2e%2e/documents/secfix/d_c_newkey.pdf → 404 FILE.NOT_FOUND; GET /uploads/agencies/AG_A1/logos/..%2f..%2f..%2fdocuments%2fsecfix%2fd_c_newkey.pdf → 404 FILE.NOT_FOUND; GET  |
| DOCP-ALLOWLIST-BULK-01 | PASS | documents | SEC-21 |  | POST /documents/bulk-download → 400 VALIDATION.FAILED; POST /documents/bulk-download → 400 VALIDATION.FAILED; POST /documents/bulk-download → 400 VALIDATION.FAILED |
| DOCP-ALLOWLIST-POSITIVE-01 | PASS | documents | SEC-02 |  | PATCH /documents/D_P_A_META → 200 |
| DOCP-ALLOWLIST-PROTECTED-01 | PASS | documents | SEC-02, SEC-21 |  | PATCH /documents/D_P_A_META → 400 DOCUMENT.FIELD_NOT_EDITABLE |
| DOCP-ALLOWLIST-TYPES-01 | PASS | documents | SEC-21 |  | PATCH /documents/D_P_A_META → 400 VALIDATION.FAILED; PATCH /documents/D_P_A_META → 400 VALIDATION.FAILED; PATCH /documents/D_P_A_META → 400 VALIDATION.FAILED |
| DOCP-ARCHIVED-01 | PASS | documents | SEC-05 |  | GET /documents/D_P_A_ARCHIVED → 200; GET /documents/D_P_B_ARCHIVED → 404 DOCUMENT.NOT_FOUND; POST /documents/D_P_B_ARCHIVED/unarchive → 404 DOCUMENT.NOT_FOUND |
| DOCP-CANDIDATE-01 | PASS | documents | SEC-05, SEC-07 |  | GET /documents/D_A_CAND → 200; GET /documents/D_B_CAND → 404 DOCUMENT.NOT_FOUND; GET /documents/entity/APPLICANT/AP_A_CAND → 200 |
| DOCP-CANDIDATE-UPLOAD-01 | PASS | documents | SEC-14 |  | POST /documents/upload → 201; POST /documents/upload → 404 DOCUMENT.ENTITY_NOT_FOUND |
| DOCP-COMP-ALERT-SAME-01 | PASS | compliance | SEC-07 |  | PATCH /compliance/alerts/CA_A_V → 200 |
| DOCP-COMP-DASHBOARD-01 | PASS | compliance | SEC-07 |  | GET /compliance/dashboard → 200; GET /compliance/employees/E_A1 → 200 |
| DOCP-CONTRACT-CROSS-EMP-01 | PASS | documents | SEC-18 |  | POST /employees/E_B1/contracts → 404 GENERIC.NOT_FOUND; PATCH /employees/E_B1/contracts/C_B1 → 404 GENERIC.NOT_FOUND; DELETE /employees/E_B1/contracts/C_B1 → 404 GENERIC.NOT_FOUND |
| DOCP-CONTRACT-OTHER-EMP-01 | PASS | documents | SEC-18 |  | POST /employees/E_A1/contracts → 400 CONTRACT.DOCUMENT_NOT_LINKABLE |
| DOCP-CONTRACT-UPDATE-CROSS-01 | PASS | documents | SEC-18 |  | PATCH /employees/E_A1/contracts/C_A1 → 404 DOCUMENT.NOT_FOUND |
| DOCP-DELETED-LIVE-OPS-01 | PASS | documents | SEC-05 |  | GET /documents/D_P_A_DELETED → 404 DOCUMENT.NOT_FOUND; GET /documents/D_P_A_DELETED/file → 404 DOCUMENT.NOT_FOUND; PATCH /documents/D_P_A_DELETED → 404 DOCUMENT.NOT_FOUND |
| DOCP-LIST-SCOPE-01 | PASS | documents | SEC-07 |  | POST /auth/login → 200; GET /documents?limit=500 → 200 |
| DOCP-MISMATCH-MUT-01 | PASS | documents | SEC-13 |  | GET /documents/D_P_MISMATCH_TA_OWNER_B → 404 DOCUMENT.NOT_FOUND; GET /documents?limit=500 → 200; PATCH /documents/D_P_MISMATCH_TA_OWNER_B → 404 DOCUMENT.NOT_FOUND |
| DOCP-ORPHAN-01 | PASS | documents | SEC-13 |  | POST /auth/login → 200; GET /documents?limit=500 → 200; GET /documents/D_P_ORPHAN_A → 404 DOCUMENT.NOT_FOUND |
| DOCP-PERM-AGENCY-01 | PASS | documents | SEC-02 |  | POST /auth/login → 200; GET /documents/D_A1 → 403 GENERIC.FORBIDDEN; GET /documents/D_A1/file → 403 GENERIC.FORBIDDEN |
| DOCP-PERM-READONLY-01 | PASS | documents | SEC-02 |  | POST /auth/login → 200; GET /documents/D_P_A_RO → 200; PATCH /documents/D_P_A_RO → 403 GENERIC.FORBIDDEN |
| DOCP-PERM-RECRUITER-01 | PASS | documents | SEC-02 |  | POST /auth/login → 200; PATCH /documents/D_P_A_RO → 403 GENERIC.FORBIDDEN; POST /documents/D_P_A_RO/verify → 403 GENERIC.FORBIDDEN |
| DOCP-PLATFORM-01 | PASS | documents | SEC-05 |  | POST /auth/login → 200; GET /documents/D_B1 → 200; GET /documents/D_B1/file → 200 |
| DOCP-PLATFORM-RB-01 | PASS | recycle-bin | SEC-24 |  | DELETE /recycle-bin/DOCUMENT/D_P_B_RB_PLAT → 200 |
| DOCP-RB-PREVIEW-01 | PASS | recycle-bin | SEC-07 |  | GET /recycle-bin/DOCUMENT/D_A_DELETED/preview-hard-delete → 200; GET /recycle-bin/DOCUMENT/D_A_DELETED/related → 200; GET /recycle-bin/DOCUMENT/D_B_DELETED/preview-hard-delete → 404 GENERIC.NOT_FOUND |
| DOCP-RB-RESTORE-LIVE-01 | PASS | recycle-bin | SEC-24 |  | POST /auth/login → 200; POST /recycle-bin/DOCUMENT/D_P_A_LIVE_RESTORE/restore → 409 GENERIC.CONFLICT |
| DOCP-STORAGE-SYMLINK-01 | PASS | documents | SEC-02 |  | GET /documents/D_P_A_SYMLINK/file → 404 DOCUMENT.FILE_UNAVAILABLE; POST /documents/bulk-download → 200 |
| EMP-DETAIL-CROSS-01 | PASS | employees | SEC-04 |  | GET /employees/E_B1 → 403 GENERIC.FORBIDDEN |
| EMP-DETAIL-SAME-01 | PASS | employees | SEC-04 |  | GET /employees/E_A1 → 200 |
| EMP-DRIVERS-SCOPE-01 | PASS | employees | SEC-04 |  | GET /employees?limit=200 → 200; GET /employees?limit=200&driversOnly=true → 200 |
| EMP-DRIVERS-SCOPE-02 | PASS | employees | SEC-04 |  | GET /employees?limit=200 → 200; GET /employees?limit=200&driversOnly=true → 200 |
| EMP-EXPORT-CROSS-01 | PASS | employees | SEC-04 |  | GET /employees/export/xlsx → 200 |
| EMP-GRANT-01 | PASS | employees | SEC-04 |  | GET /employees?limit=200 → 200 |
| EMP-LIST-CROSS-01 | PASS | employees | SEC-04 |  | GET /employees?limit=200 → 200 |
| EMP-LIST-SAME-01 | PASS | employees | SEC-04 |  | POST /auth/login → 200; GET /employees?limit=200 → 200 |
| EMP-MASS-CONTROL-01 | PASS | employees | SEC-21 |  | PATCH /employees/E_A_V_MASS → 200 |
| EMP-MASS-DELETEDAT-01 | PASS | employees | SEC-21 |  | PATCH /employees/E_A_V_MASS → 200; PATCH /employees/E_A_V_MASS → 200 |
| EMP-MASS-TENANT-01 | PASS | employees | SEC-21 |  | PATCH /employees/E_A_V_MASS → 200; PATCH /employees/E_A_V_MASS → 200 |
| EMP-SEARCH-SCOPE-01 | PASS | employees | SEC-04 |  | GET /employees?limit=200 → 200; GET /employees?limit=200&search=Secfixson → 200 |
| EMP-SEARCH-SCOPE-02 | PASS | employees | SEC-04 |  | POST /auth/login → 200; GET /employees?limit=200 → 200; GET /employees?limit=200&search=Secfixson → 200 |
| EMP-UPDATE-CROSS-01 | PASS | employees | SEC-04 |  | PATCH /employees/E_B3 → 403 GENERIC.FORBIDDEN |
| FE-REQ-NO-REPLAY-DURING-REFRESH-01 | PASS | auth | SEC-12 |  |  |
| FE-REQ-NO-REPLAY-LOGOUT-01 | PASS | auth | SEC-12 |  |  |
| FE-REQ-NO-REPLAY-SWITCH-01 | PASS | auth | SEC-12 |  |  |
| FE-REQ-NO-REPLAY-USER-01 | PASS | auth | SEC-12 |  |  |
| FE-REQ-PREEMPTIVE-CONTEXT-01 | PASS | auth | SEC-12 |  |  |
| FE-REQ-RETRY-SAME-CONTEXT-01 | PASS | auth | SEC-12 |  |  |
| FE-REQ-STALE-RESPONSE-01 | PASS | auth | SEC-12 |  |  |
| FE-SESSION-BOUNDED-WAIT-01 | PASS | auth | SEC-27 |  |  |
| FE-SESSION-LOGIN-DURING-REFRESH-01 | PASS | auth | SEC-27 |  |  |
| FE-SESSION-LOGOUT-DURING-REFRESH-01 | PASS | auth | SEC-27 |  |  |
| FE-SESSION-NOLOCK-ORDER2-01 | PASS | auth | SEC-27 |  |  |
| FE-SESSION-REJECTED-01 | PASS | auth | SEC-27 |  |  |
| FE-SESSION-STALE-FAILURE-01 | PASS | auth | SEC-27 |  |  |
| FE-SESSION-TABS-SYNC-01 | PASS | auth | SEC-12 |  |  |
| FE-SESSION-TRANSIENT-01 | PASS | auth | SEC-27 |  |  |
| FE-SESSION-TWO-TABS-01 | PASS | auth | SEC-27 |  |  |
| FE-SESSION-TWO-TABS-NOLOCK-01 | PASS | auth | SEC-27 |  |  |
| FN-APPSRCH-FULLNAME-01 | PASS | applicants | TW-014, BD-16 |  | GET /applicants?tier=CANDIDATE&search=%20%20quinlan%20%20%20CANDLEWOOD%20&limit=100 → 200; GET /applicants?tier=CANDIDATE&search=Maris%20Candlewood&limit=100 → 200; GET /applicants?tier=LEAD&search=Quinlan%20Applebridge& |
| FN-CAND-FILTER-01 | PASS | documents | TW-002, BD-17 |  | POST /auth/login → 200; GET /documents?entityType=CANDIDATE&search=Quillonia&limit=100 → 200 |
| FN-CAND-FILTER-02 | PASS | documents | TW-002, BD-17 |  | GET /documents?entityType=APPLICANT&search=Quillonia&limit=100 → 200; GET /documents?entityType=EMPLOYEE&search=Quillonia&limit=100 → 200; GET /documents?search=Quillonia&limit=100 → 200 |
| FN-CAND-FILTER-03 | PASS | documents | TW-002, TW-001 |  | GET /documents?entityType=CANDIDATE&search=Quillonia&status=PENDING&limit=100 → 200; GET /documents?entityType=CANDIDATE&search=Candora&limit=100 → 200; GET /documents?entityType=CANDIDATE&search=Leadwell&limit=100 → 200 |
| FN-CAND-FILTER-04 | PASS | documents | TW-002 |  | GET /documents?entityType=CANDIDATE&search=Quillonia&limit=1&page=1&sortBy=createdAt&sortOrder=desc → 200; GET /documents?entityType=CANDIDATE&search=Quillonia&limit=1&page=2&sortBy=createdAt&sortOrder=desc → 200; GET /d |
| FN-CAND-FILTER-05 | PASS | documents | TW-002 |  | GET /documents/kpis?entityType=CANDIDATE&search=Quillonia → 200; GET /documents?entityType=CANDIDATE&search=Quillonia&limit=1 → 200; GET /documents?entityType=CANDIDATE&search=Quillonia&status=PENDING&limit=1 → 200 |
| FN-CAND-FILTER-06 | PASS | documents | TW-002 |  | GET /documents?entityType=CANDIDATE&search=Quillonia&archived=archived&limit=100 → 200; GET /documents?entityType=CANDIDATE&search=Quillonia&archived=all&limit=100 → 200; GET /documents?entityType=APPLICANT&search=Quillo |
| FN-CAND-FILTER-07 | PASS | documents | TW-002, BD-05 |  | GET /documents?entityType=CANDIDATE&search=Quillonia&limit=100 → 200; POST /auth/login → 200; GET /documents?entityType=CANDIDATE&search=Quillonia&tenantScope=all&limit=100 → 200 |
| FN-CAND-FILTER-08 | PASS | documents | TW-002 |  | GET /documents?entityType=CANDIDATE&search=Promotable&limit=100 → 200; GET /documents?entityType=CANDIDATE&search=Promotable&limit=100 → 200; GET /documents?entityType=APPLICANT&search=Promotable&limit=100 → 200 |
| FN-CAND-FILTER-09 | PASS | documents | TW-002, TW-009 |  | GET /documents/uuid → 200; GET /documents/uuid → 200; GET /documents/uuid → 200 |
| FN-CAND-UI-01 | PASS | documents | TW-002, BD-17 |  |  |
| FN-DOCSRCH-ALLTENANTS-01 | PASS | documents | TW-001, BD-05 |  | POST /auth/login → 200; GET /documents?search=Quinlan&limit=200&tenantScope=all → 200; GET /documents?search=Quinlan&limit=200&tenantScope=all → 200 |
| FN-DOCSRCH-APPLICANT-01 | PASS | documents | TW-001, BD-15 |  | GET /documents?search=Quinlan%20Applebridge&limit=100 → 200 |
| FN-DOCSRCH-CANDIDATE-01 | PASS | documents | TW-001, BD-15 |  | GET /documents?search=Quinlan%20Candlewood&limit=100 → 200; GET /documents?search=Quinlan%20Maris%20Candlewood&limit=100 → 200 |
| FN-DOCSRCH-CASE-01 | PASS | documents | TW-001, BD-16 |  | GET /documents?search=qUINLAN%20vERMEER&limit=100 → 200 |
| FN-DOCSRCH-COMBINED-01 | PASS | documents | TW-001, BD-15 |  | GET /documents?search=Quinlan&entityType=EMPLOYEE&status=VERIFIED&limit=100 → 200; GET /documents?search=Quinlan&entityType=APPLICANT&limit=100 → 200; GET /documents?search=Quinlan&entityType=CANDIDATE&limit=100 → 200 |
| FN-DOCSRCH-CROSS-01 | PASS | documents | TW-001, SEC-03 |  | GET /documents?search=Bforeign&limit=100 → 200; GET /documents?search=Quinlan&limit=200 → 200; POST /auth/login → 200 |
| FN-DOCSRCH-DELETED-OWNER-01 | PASS | documents | TW-001, BD-15 |  | GET /documents?search=Deleteson&limit=100 → 200; GET /documents?search=Quinlan%20Deleteson&limit=100 → 200; GET /documents?ownerSearch=Deleteson&limit=100 → 200 |
| FN-DOCSRCH-FIRSTNAME-01 | PASS | documents | TW-001, BD-15 |  | POST /auth/login → 200; GET /documents?search=Quinlan&limit=100 → 200 |
| FN-DOCSRCH-FULLNAME-01 | PASS | documents | TW-001, BD-15 |  | GET /documents?search=Quinlan%20Vermeer&limit=100 → 200; GET /documents?search=Vermeer%20Quinlan&limit=100 → 200; GET /documents?search=quin%20verm&limit=100 → 200 |
| FN-DOCSRCH-KPI-01 | PASS | documents | TW-001, BD-15 |  | GET /documents/kpis?search=Vermeer → 200; GET /documents?search=Vermeer&limit=1 → 200; GET /documents/kpis?search=Vermeer&documentTypeId=DOCTYPE_PASSPORT → 200 |
| FN-DOCSRCH-PAGES-01 | PASS | documents | TW-001, BD-15 |  | GET /documents?search=Vermeer&limit=30&page=1 → 200; GET /documents?search=Vermeer&limit=30&page=2 → 200; GET /documents?ownerSearch=P2-S_E1&limit=30&page=2 → 200 |
| FN-DOCSRCH-SURNAME-01 | PASS | documents | TW-001, BD-15 |  | GET /documents?search=Vermeer&limit=100 → 200 |
| FN-DOCSRCH-TYPE-01 | PASS | documents | TW-001, BD-15 |  | GET /documents?search=Vermeer&documentTypeId=DOCTYPE_PASSPORT&limit=100 → 200; GET /documents?search=Vermeer&documentTypeId=uuid&limit=100 → 200 |
| FN-DOCSRCH-WHITESPACE-01 | PASS | documents | TW-001, BD-16 |  | GET /documents?search=%20%20%20Quinlan%20%20%20%20%20Vermeer%20%20&limit=100 → 200; GET /documents?search=%20%20%20%20&limit=1 → 200; GET /documents?limit=1 → 200 |
| FN-EMERG-BULK-01 | PASS | applicants | TW-012, BD-27 |  | POST /applicants/bulk-action → 201; POST /applicants/bulk-action → 201 |
| FN-EMERG-CONVERT-OK-01 | PASS | applicants | TW-012, BD-27 |  | POST /applicants/uuid/convert → 201; POST /applicants/uuid/convert → 201 |
| FN-EMERG-CONVERT-REFUSED-01 | PASS | applicants | TW-012, BD-27 |  | POST /applicants/uuid/convert → 400 APPLICANT.CONVERT_MISSING_EMERGENCY_CONTACT; POST /applicants/uuid/convert → 400 APPLICANT.CONVERT_MISSING_EMERGENCY_CONTACT; POST /applicants/uuid/convert → 400 APPLICANT.CONVERT_MISS |
| FN-EMERG-PUBLIC-01 | PASS | applicants | TW-012, BD-27 |  | POST /applicants/public/submit → 201 |
| FN-EMERG-STAFF-01 | PASS | applicants | TW-012, BD-27 |  | POST /applicants → 201 |
| FN-EMPLIST-AGENCY-01 | PASS | employees | TW-010, SEC-04 |  | POST /auth/login → 200; GET /employees?tenantScope=all&limit=1 → 200; GET /employees/kpis?tenantScope=all → 200 |
| FN-EMPLIST-AUTHZ-01 | PASS | employees | TW-010, SEC-03 |  | GET /employees/kpis → 401 GENERIC.UNAUTHORIZED |
| FN-EMPLIST-DEFAULT-01 | PASS | employees | TW-010, BD-25 |  | POST /auth/login → 200; GET /employees?status=ACTIVE&tenantScope=all&limit=1 → 200; GET /employees/kpis?status=ACTIVE&tenantScope=all → 200 |
| FN-EMPLIST-FILTERS-KPI-01 | PASS | employees | TW-010, BD-25 |  | GET /employees/kpis?status=ACTIVE&tenantScope=all&search=%20%20ysolde%20%20%20ACTIVA%20 → 200; GET /employees?status=ACTIVE&tenantScope=all&search=%20%20ysolde%20%20%20ACTIVA%20&limit=1 → 200; GET /employees/kpis?status= |
| FN-EMPLIST-RESET-01 | PASS | employees | TW-010, BD-25 |  | GET /employees?status=ACTIVE&tenantScope=all&limit=500 → 200; GET /employees?status=TERMINATED&tenantScope=all&search=Ysolde&driversOnly=true&limit=500 → 200; GET /employees?status=ACTIVE&tenantScope=all&limit=500 → 200 |
| FN-EMPLIST-STATUS-CHANGE-01 | PASS | employees | TW-010, TW-011, BD-25, BD-26 |  | GET /employees?status=ACTIVE&tenantScope=all&limit=1 → 200; GET /employees/kpis?status=ACTIVE&tenantScope=all → 200; GET /employees?status=ACTIVE&tenantScope=all&search=Ysolde&limit=100 → 200 |
| FN-EMPLIST-TENANTS-01 | PASS | employees | TW-010, BD-05, BD-25 |  | GET /employees?status=ACTIVE&tenantScope=all&limit=1 → 200; GET /employees/kpis?status=ACTIVE&tenantScope=all → 200; GET /employees?status=ACTIVE&limit=1 → 200 |
| FN-EMPLIST-UNAUTH-TENANT-01 | PASS | employees | TW-010, BD-05, SEC-04 |  | GET /employees?tenantScope=all&tenantId=T_B&limit=500 → 403 TENANT.SELECTION_NOT_AUTHORIZED; GET /employees/kpis?tenantScope=all&tenantId=T_B&limit=500 → 403 TENANT.SELECTION_NOT_AUTHORIZED |
| FN-EMPSRCH-COMBINED-01 | PASS | employees | TW-014, BD-29 |  | GET /employees?search=Quinlan&status=ACTIVE&limit=100 → 200; GET /employees?search=Quinlan&status=ON_LEAVE&limit=100 → 200; GET /employees?search=Quinlan&driversOnly=true&limit=100 → 200 |
| FN-EMPSRCH-FIELDS-01 | PASS | employees | TW-014, BD-29 |  | GET /employees?search=Quinlan&limit=100 → 200; GET /employees?search=Vermeer&limit=100 → 200; GET /employees?search=Quinlan%20Vermeer&limit=100 → 200 |
| FN-EMPSRCH-MULTI-01 | PASS | employees | TW-014, BD-05 |  | POST /auth/login → 200; GET /employees?search=Quinlan&limit=100&tenantScope=all → 200; POST /auth/login → 200 |
| FN-EMPSRCH-SCOPE-01 | PASS | employees | TW-014, SEC-04 |  | GET /employees?search=Quinlan&limit=100 → 200; GET /employees?search=Bforeign&limit=100 → 200; GET /employees?search=Bforeign&limit=100 → 200 |
| FN-EMPSTATUS-INVALID-01 | PASS | employees | TW-011, BD-26 |  | GET /employees?status=SUSPENDED → 400 EMPLOYEE.STATUS_INVALID; GET /employees/kpis?status=SUSPENDED → 400 EMPLOYEE.STATUS_INVALID; GET /employees?status=bogus → 400 EMPLOYEE.STATUS_INVALID |
| FN-EMPSTATUS-OPTIONS-01 | PASS | employees | TW-011, BD-26 |  |  |
| FN-EXPIRY-DASHBOARD-01 | PASS | reports | TW-007, BD-22 |  | GET /reports/dashboard → 200; GET /documents?status=EXPIRED&limit=100 → 200; GET /documents?status=EXPIRING_SOON&limit=1 → 200 |
| FN-EXPIRY-EXCLUSIONS-01 | PASS | reports | TW-007, BD-22 |  | GET /reports/dashboard → 200; GET /reports/dashboard → 200; GET /reports/dashboard → 200 |
| FN-EXPIRY-KPI-01 | PASS | documents | TW-007, BD-22 |  | GET /documents/kpis?search=Zephyrine → 200; GET /documents?status=EXPIRED&search=Zephyrine&limit=1 → 200; GET /documents?status=EXPIRING_SOON&search=Zephyrine&limit=1 → 200 |
| FN-EXPIRY-LIST-01 | PASS | documents | TW-007, BD-22 |  | POST /auth/login → 200; GET /documents?status=EXPIRED&search=Zephyrine&limit=100 → 200; GET /documents?status=EXPIRED&search=Zephyrine&archived=archived&limit=100 → 200 |
| FN-EXPIRY-SOON-01 | PASS | documents | TW-007, BD-22 |  | GET /documents?status=EXPIRING_SOON&search=Zephyrine&limit=100 → 200 |
| FN-EXPIRY-TENANTS-01 | PASS | reports | TW-007, BD-05 |  | POST /auth/login → 200; GET /reports/dashboard?tenantId=T_B → 200; GET /documents?status=EXPIRED&tenantId=T_B&limit=500 → 200 |
| FN-EXPIRY-UI-01 | PASS | documents | TW-007, BD-22 |  |  |
| FN-NAV-01 | PASS | documents | TW-003, BD-18 |  |  |
| FN-NAV-02 | PASS | documents | TW-003, BD-18 |  |  |
| FN-NAV-03 | PASS | documents | TW-003, BD-18 |  |  |
| FN-PREVIEW-01 | PASS | documents | TW-004, BD-19 |  |  |
| FN-PREVIEW-02 | PASS | documents | TW-004, BD-19, REV-026 |  | GET /documents/D_A1 → 200; GET /documents/D_A1/file → 200; GET /documents/D_B1 → 404 DOCUMENT.NOT_FOUND |
| FN-REVERT-CONCURRENT-01 | PASS | documents | TW-009, BD-24 |  | POST /documents/uuid/revert-verification → 200; POST /documents/uuid/revert-verification → 400 DOCUMENT.REVERT_NOT_ALLOWED; POST /documents/uuid/revert-verification → 400 DOCUMENT.REVERT_NOT_ALLOWED |
| FN-REVERT-CONCURRENT-02 | PASS | documents | TW-009, BD-24 |  | POST /documents/uuid/archive → 200; POST /documents/uuid/revert-verification → 400 DOCUMENT.REVERT_NOT_ALLOWED; POST /documents/uuid/revert-verification → 200 |
| FN-REVERT-INVALID-01 | PASS | documents | TW-009, BD-24 |  | POST /documents/uuid/revert-verification → 400 VALIDATION.FAILED; POST /documents/uuid/revert-verification → 400 VALIDATION.FAILED; POST /documents/uuid/revert-verification → 400 VALIDATION.FAILED |
| FN-REVERT-PERMISSION-01 | PASS | documents | TW-009, BD-24 |  | POST /documents/uuid/revert-verification → 403 GENERIC.FORBIDDEN; POST /documents/uuid/revert-verification → 403 GENERIC.FORBIDDEN; POST /auth/login → 200 |
| FN-REVERT-REJECTED-01 | PASS | documents | TW-009, BD-24 |  | POST /documents/uuid/revert-verification → 200; POST /documents/uuid/verify → 201 |
| FN-REVERT-UI-01 | PASS | documents | TW-009, BD-24 |  |  |
| FN-REVERT-VERIFIED-01 | PASS | documents | TW-009, BD-24 |  | POST /auth/login → 200; POST /documents/uuid/revert-verification → 200; GET /documents?status=PENDING&search=P2DOC%20C_R_VER&limit=10 → 200 |
| FN-REVERT-WORKFLOW-01 | PASS | documents | TW-009, BD-24 |  | POST /documents/uuid/revert-verification → 200 |
| FN-VERIFY-OWNER-01 | PASS | documents | TW-009 |  | GET /documents/uuid → 200; POST /documents/uuid/verify → 201; POST /documents/uuid/verify → 201 |
| FN-VERIFY-OWNER-02 | PASS | documents | TW-009 |  | GET /documents/uuid → 200; POST /documents/uuid/verify → 201; GET /documents/uuid → 200 |
| GUARD-EGRESS-01 | PASS | harness |  |  |  |
| GUARD-ENV-01 | PASS | harness |  |  |  |
| GUARD-OVERRIDE-01 | PASS | harness |  |  |  |
| GUARD-PILOT-01 | PASS | harness | SEC-03 |  |  |
| GUARD-URL-01 | PASS | harness |  |  |  |
| ISO-FINANCE-01 | PASS | finance | REV-047 |  | POST /auth/login → 200; GET /finance?limit=200 → 200; GET /finance/FR_C_A → 200 |
| ISO-FINANCE-NOTENANT-01 | PASS | finance | REV-047, BD-05 |  | POST /auth/login → 200; GET /finance?limit=200 → 403 TENANT.ASSOCIATION_REQUIRED; GET /finance/FR_C_A → 403 TENANT.ASSOCIATION_REQUIRED |
| ISO-JOB-ADS-01 | PASS | job-ads | REV-047 |  | GET /job-ads?limit=200 → 200; GET /job-ads/uuid → 200; GET /job-ads/uuid → 404 GENERIC.NOT_FOUND |
| ISO-JOB-ADS-NOTENANT-01 | PASS | job-ads | REV-047, BD-05 |  | POST /auth/login → 200; GET /job-ads?limit=200 → 403 TENANT.ASSOCIATION_REQUIRED; GET /job-ads/uuid → 403 TENANT.ASSOCIATION_REQUIRED |
| ISO-JOBBOARD-PUBLIC-01 | PASS | job-ads | REV-047 |  | GET /public/jobs?limit=200 → 200; GET /public/jobs/p2e-job-a-2c65200f → 200; GET /public/tenants/T_A/jobs?limit=200 → 200 |
| ISO-MAINTENANCE-01 | PASS | maintenance | REV-047 |  | GET /vehicles/maintenance/records?limit=200 → 200; GET /vehicles/maintenance/records/uuid → 200; GET /vehicles/maintenance/records/uuid → 404 GENERIC.NOT_FOUND |
| ISO-MAINTENANCE-NOTENANT-01 | PASS | maintenance | REV-047, BD-05 |  | POST /auth/login → 200; GET /vehicles/maintenance/records?limit=200 → 403 TENANT.ASSOCIATION_REQUIRED; GET /vehicles/maintenance/records/uuid → 403 TENANT.ASSOCIATION_REQUIRED |
| ISO-NOTENANT-SESSION-01 | PASS | auth | REV-047 | login HTTP 200 | POST /auth/login → 200; GET /auth/me → 200 |
| ISO-VEHICLES-01 | PASS | vehicles | REV-047 |  | GET /vehicles?limit=200 → 200; GET /vehicles/VH_C_A → 200; GET /vehicles/VH_C_B → 404 GENERIC.NOT_FOUND |
| ISO-VEHICLES-NOTENANT-01 | PASS | vehicles | REV-047, BD-05 |  | POST /auth/login → 200; GET /vehicles?limit=200 → 403 TENANT.ASSOCIATION_REQUIRED; GET /vehicles/VH_C_A → 403 TENANT.ASSOCIATION_REQUIRED |
| ISO-WORKSHOPS-01 | PASS | workshops | REV-047 |  | GET /vehicles/workshops?limit=200 → 200; GET /vehicles/workshops/uuid → 200; GET /vehicles/workshops/uuid → 404 GENERIC.NOT_FOUND |
| ISO-WORKSHOPS-NOTENANT-01 | PASS | workshops | REV-047, BD-05 |  | POST /auth/login → 200; GET /vehicles/workshops?limit=200 → 403 TENANT.ASSOCIATION_REQUIRED; GET /vehicles/workshops/uuid → 403 TENANT.ASSOCIATION_REQUIRED |
| LOG-DETAIL-CROSS-01 | PASS | logs | SEC-30 |  | GET /admin/tenant-audit/AL_A1 → 200; GET /admin/tenant-audit/AL_B1 → 404 GENERIC.NOT_FOUND |
| LOG-EXPORT-CROSS-01 | PASS | logs | SEC-30 |  | GET /admin/tenant-audit/export.csv?action=SECFIX_FIXTURE → 200; GET /admin/tenant-audit/export.csv?action=SECFIX_FIXTURE&userId=U_B_HR → 200 |
| LOG-FILTER-WIDEN-01 | PASS | logs | SEC-30 |  | GET /logs?limit=200&action=SECFIX_FIXTURE&tenantId=T_B → 403 TENANT.SELECTION_NOT_AUTHORIZED |
| LOG-LIST-CROSS-01 | PASS | logs | SEC-20 |  | GET /logs?limit=200 → 200 |
| LOG-LIST-SAME-01 | PASS | logs | SEC-20 |  | GET /logs?limit=200 → 200 |
| LOG-NULL-TENANT-01 | PASS | logs | SEC-30 |  | GET /logs?limit=200&action=SECFIX_NULL_TENANT → 200 |
| LOG-PLATFORM-01 | PASS | logs | SEC-30 |  | POST /auth/login → 200; GET /logs?limit=200&action=SECFIX_FIXTURE → 200 |
| LOG-STATS-CROSS-01 | PASS | logs | SEC-30 |  | GET /logs/stats → 200 |
| MASS-PUBLIC-APPLICANT-01 | PASS | applicants | REV-048, SEC-21 |  | POST /applicants/public/submit → 201 |
| MASS-STAFF-APPLICANT-01 | PASS | applicants | REV-048, SEC-21 |  | POST /applicants → 201 |
| MASS-STAGE-TEMPLATE-01 | PASS | settings | REV-048, SEC-21 |  | POST /auth/login → 200; PATCH /settings/workflow-stages/ST_SECFIX → 200 |
| NOTIF-ATTRIBUTION-01 | PASS | notifications | SEC-06 | in-app: U_2FA, U_REVOKE, U_PA_SUPPORT, U_A_NOMEMBER, U_PA_OPERATOR, U_SUSPENDED_B, U_MULTI, U_TRI_REV, U_A_HR, U_TRI, U_MEMBER_NOROLE, U_A_COMPLIANCE, U_DIFFROLE, U_A_SYSADMIN; email: U_A_COMPLIANCE, U_DIFFROLE, U_MULTI, | POST /auth/login → 200; POST /documents/upload → 201 |
| NOTIF-DELETE-CROSS-01 | PASS | notifications | SEC-06 |  | DELETE /notifications/N_B_HR_V_DELETE → 404 GENERIC.NOT_FOUND; POST /notifications/bulk-delete → 201 |
| NOTIF-FANOUT-CROSS-01 | PASS | notifications | SEC-06 |  |  |
| NOTIF-FANOUT-OWNER-01 | PASS | notifications | SEC-06 | recipients: U_B_SYSADMIN, U_B_HR, U_MULTI | POST /auth/login-v2 → 200; POST /documents/upload → 201 |
| NOTIF-FANOUT-SAME-01 | PASS | notifications | SEC-06 | recipients: U_MEMBER_NOROLE, U_DIFFROLE, U_PA_SUPPORT, U_PA_OPERATOR, U_SUSPENDED_B, U_A_COMPLIANCE, U_A_NOMEMBER, U_2FA, U_REVOKE, U_A_SYSADMIN, U_TRI, U_TRI_REV, U_MULTI, U_A_HR | POST /documents/upload → 201 |
| NOTIF-LIST-CROSS-01 | PASS | notifications | SEC-06 |  | POST /auth/login → 200; GET /notifications?limit=100 → 200 |
| NOTIF-LIST-SAME-01 | PASS | notifications | SEC-06 |  | POST /auth/login → 200; GET /notifications?limit=100 → 200 |
| NOTIF-OWN-MANAGE-01 | PASS | notifications | SEC-29 |  | PATCH /notifications/N_A_HR/read → 200; PATCH /notifications/N_A_HR/unread → 200; POST /notifications/bulk-mark-read → 201 |
| NOTIF-PREFS-MASS-01 | PASS | notifications | SEC-25 | HTTP 200; tenant-B user's preference rows before/after: 0/0 | POST /auth/login → 200; PATCH /notifications/preferences → 200 |
| NOTIF-PREFS-VALIDATION-01 | PASS | notifications | SEC-25 |  | POST /auth/login → 200; PATCH /notifications/preferences → 200; PATCH /notifications/preferences → 400 NOTIFICATION.PREFERENCE_INVALID |
| NOTIF-READ-CROSS-01 | PASS | notifications | SEC-06 |  | PATCH /notifications/N_B_HR_V_READ/read → 404 GENERIC.NOT_FOUND |
| NOTIF-READ-CROSS-02 | PASS | notifications | SEC-06 |  | POST /notifications/bulk-mark-read → 201 |
| NOTIF-TENANT-ROLE-01 | PASS | notifications | SEC-06 | in-app: U_B_HR, U_B_SYSADMIN, U_MULTI | POST /auth/login → 200; POST /documents/upload → 201 |
| NOTIF-THIRD-TENANT-01 | PASS | notifications | SEC-06 | in-app: U_TRI_REV | POST /auth/login-v2 → 200; POST /documents/upload → 201 |
| NOTIF-UNREAD-CROSS-01 | PASS | notifications | SEC-29 |  | PATCH /notifications/N_B_HR_V_READ/unread → 404 GENERIC.NOT_FOUND |
| NOTIF-WORKFLOW-MEMBERS-01 | PASS | notifications | SEC-06 | recipients: U_B_HR | POST /workflows/assignments/ASG_B_NOTIF/advance → 201 |
| P3-ARCH-AUDIT-01 | PASS | documents | TW-008 |  | POST /documents/uuid/archive → 200; POST /documents/uuid/unarchive → 200; POST /documents/uuid/unarchive → 200 |
| P3-ARCH-AUTHZ-01 | PASS | documents | TW-008 |  | POST /auth/login → 200; POST /documents/uuid/unarchive → 403 GENERIC.FORBIDDEN; POST /documents/uuid/archive → 403 GENERIC.FORBIDDEN |
| P3-ARCH-CONCURRENT-01 | PASS | documents | TW-008 |  | POST /documents/uuid/archive → 200; POST /documents/uuid/archive → 200; POST /documents/uuid/archive → 200 |
| P3-ARCH-EXPIRY-01 | PASS | documents | TW-008 |  | GET /documents/counters → 200; GET /documents/kpis?entityType=EMPLOYEE&entityId=uuid → 200; POST /documents/uuid/archive → 200 |
| P3-ARCH-NO-DESTROY-01 | PASS | documents | TW-008 |  | GET /documents/uuid/file → 200; GET /documents/uuid/file → 200; GET /documents/uuid/file → 200 |
| P3-ARCH-OWNERS-01 | PASS | documents | TW-008 |  | POST /auth/login → 200; POST /documents/uuid/archive → 200; POST /documents/uuid/unarchive → 200 |
| P3-ARCH-PREVIEW-01 | PASS | documents | TW-008 |  | GET /documents/uuid → 200; GET /documents/uuid/file → 200; GET /documents/uuid/file?download=1 → 200 |
| P3-ARCH-RENEWAL-01 | PASS | documents | TW-008 |  | POST /documents/uuid/unarchive → 409 DOCUMENT.RESTORE_SUPERSEDED; POST /documents/uuid/archive → 200; POST /documents/uuid/unarchive → 200 |
| P3-ARCH-VIEWS-01 | PASS | documents | TW-008 |  | POST /documents/uuid/archive → 200; GET /documents/entity/EMPLOYEE/uuid?limit=100 → 200; GET /documents/entity/EMPLOYEE/uuid?limit=100&archived=archived → 200 |
| P3-CONVERT-NATIONALITY-01 | PASS | applicants | REV-054 | nationality NULL: HTTP 400 APPLICANT.CONVERT_MISSING_NATIONALITY; nationality blank: HTTP 400 APPLICANT.CONVERT_MISSING_NATIONALITY | POST /auth/login → 200; POST /applicants/uuid/convert → 400 APPLICANT.CONVERT_MISSING_NATIONALITY; POST /applicants/uuid/convert → 400 APPLICANT.CONVERT_MISSING_NATIONALITY |
| P3-DASH-MULTI-01 | PASS | documents | TW-007, BD-05 |  | POST /auth/login → 200; GET /documents/counters → 200; GET /documents?status=EXPIRED&limit=500 → 200 |
| P3-DASH-NODOCS-01 | PASS | reports | TW-007, BD-05 |  | POST /auth/login → 200; GET /reports/dashboard → 403 GENERIC.FORBIDDEN; GET /documents/counters → 403 GENERIC.FORBIDDEN |
| P3-DASH-PERTENANT-01 | PASS | documents | TW-007, BD-05 |  | POST /auth/login → 200; GET /documents/counters?tenantScope=all → 200; GET /documents?status=EXPIRED&limit=500&tenantScope=all → 200 |
| P3-DASH-PLATFORM-01 | PASS | documents | TW-007, BD-05 |  | POST /auth/login → 200; GET /documents/counters?tenantId=T_B → 200; GET /documents?status=EXPIRED&limit=500&tenantId=T_B → 200 |
| P3-DASH-REVOKED-01 | PASS | documents | TW-007, BD-05 |  | POST /auth/login → 200; GET /documents/counters?tenantScope=all → 200; GET /documents/counters?tenantId=T_B → 403 TENANT.SELECTION_NOT_AUTHORIZED |
| P3-DASH-SCOPES-01 | PASS | documents | TW-007 |  | POST /auth/login → 200; GET /documents/counters → 200; GET /documents?status=EXPIRED&limit=1 → 200 |
| P3-DASH-SINGLE-01 | PASS | documents | TW-007, BD-05 |  | POST /auth/login → 200; GET /documents/counters → 200; GET /documents?status=EXPIRED&limit=500 → 200 |
| P3-DIGEST-EXCLUSIONS-01 | PASS | notifications | REV-053, BD-23 |  |  |
| P3-DIGEST-EXPIRY-01 | PASS | notifications | REV-053, BD-22 |  |  |
| P3-DIGEST-LINKS-01 | PASS | notifications | REV-053 |  |  |
| P3-DIGEST-MEMBERSHIP-01 | PASS | notifications | REV-053 |  |  |
| P3-DIGEST-PLATFORM-01 | PASS | notifications | REV-053, BD-08 |  |  |
| P3-DIGEST-PREFS-01 | PASS | notifications | REV-053 |  |  |
| P3-DIGEST-RECIPIENTS-01 | PASS | notifications | REV-053 |  |  |
| P3-JOBCAT-CONVERT-01 | PASS | employees | TW-013 |  | POST /applicants/uuid/convert → 201; GET /employees?limit=500&search=Jarmila&jobTypeId=uuid → 200 |
| P3-JOBCAT-EXPORT-01 | PASS | employees | TW-013 |  | GET /employees/export/xlsx?search=Jarmila&jobTypeId=uuid → 200 |
| P3-JOBCAT-FILTER-01 | PASS | employees | TW-013 |  | POST /auth/login → 200; GET /employees?limit=500&search=Jarmila → 200; GET /employees?limit=500&search=Jarmila&jobTypeId=uuid → 200 |
| P3-JOBCAT-INVALID-01 | PASS | employees | TW-013 |  | GET /employees?limit=500&search=Jarmila&jobTypeId=uuid → 400 EMPLOYEE.JOB_CATEGORY_INVALID; GET /employees/kpis?search=Jarmila&jobTypeId=uuid → 400 EMPLOYEE.JOB_CATEGORY_INVALID; GET /employees/export/xlsx?jobTypeId=uuid |
| P3-JOBCAT-TOTALS-01 | PASS | employees | TW-013 |  | GET /employees?limit=500&search=Jarmila&jobTypeId=uuid → 200; GET /employees?limit=1&page=1&search=Jarmila&jobTypeId=uuid → 200; GET /employees?limit=1&page=2&search=Jarmila&jobTypeId=uuid → 200 |
| P3-JOBCAT-WRITE-01 | PASS | employees | TW-013 |  | PATCH /employees/uuid → 400 EMPLOYEE.JOB_CATEGORY_INVALID; PATCH /employees/uuid → 400 EMPLOYEE.JOB_CATEGORY_INVALID; PATCH /employees/uuid → 400 VALIDATION.FAILED |
| P3-REVERT-ALERT-01 | PASS | documents | TW-009, REV-051 |  | POST /auth/login → 200; POST /documents/uuid/revert-verification → 200 |
| P3-REVERT-ALERT-02 | PASS | documents | TW-009, REV-051 |  | POST /auth/login → 200; POST /auth/login → 200; POST /documents/uuid/revert-verification → 200 |
| P3-REVERT-PERM-01 | PASS | documents | TW-009, BD-24, BD-07 |  | POST /auth/login → 200; POST /documents/uuid/revert-verification → 200; GET /auth/me → 200 |
| P3-REVERT-PERM-02 | PASS | documents | TW-009, BD-24, BD-05 |  | POST /auth/login → 200; POST /documents/uuid/revert-verification → 404 DOCUMENT.NOT_FOUND; POST /auth/login → 200 |
| P3-REVERT-WF-CANDIDATE-01 | PASS | documents | TW-009, REV-050, BD-24 |  | POST /auth/login → 200; POST /documents/uuid/revert-verification → 200 |
| P3-REVERT-WF-EMPLOYEE-01 | PASS | documents | TW-009, REV-050 |  | POST /auth/login → 200; POST /documents/uuid/revert-verification → 200; POST /documents/uuid/revert-verification → 200 |
| P3-REVERT-WF-UNRELATED-01 | PASS | documents | TW-009, REV-050 |  | POST /auth/login → 200; POST /documents/uuid/revert-verification → 200; POST /documents/uuid/revert-verification → 200 |
| P3-TERM-DENY-01 | PASS | documents | TW-006 |  | POST /employees/uuid/contracts/with-document → 201; POST /employees/uuid/contracts/uuid/end → 400 CONTRACT.TERMINATION_TYPE_INVALID; POST /employees/uuid/contracts/uuid/end → 404 GENERIC.NOT_FOUND |
| P3-TERM-FILES-01 | PASS | documents | TW-006 |  | GET /documents/uuid/file → 200; GET /documents/uuid/file?download=1 → 200; POST /auth/login → 200 |
| P3-TERM-HISTORICAL-01 | PASS | documents | TW-006 |  | GET /employees/E_C_A/contracts → 200; POST /employees/uuid/contracts/with-document → 201; POST /employees/uuid/contracts/uuid/end → 200 |
| P3-TERM-INDEPENDENT-01 | PASS | documents | TW-006 | contract 0add32a0-d315-435a-89f0-814d7785110b keeps 025ceb65-d206-4a18-9141-2f0212848256; termination a61b586c-098c-4b09-b4fb-3adb75dff1b2 | POST /auth/login → 200; POST /employees/uuid/contracts/with-document → 201; POST /employees/uuid/contracts/uuid/end → 200 |
| P3-TERM-LISTED-01 | PASS | documents | TW-006 |  | GET /documents?entityType=EMPLOYEE&entityId=uuid&limit=100 → 200; GET /documents?search=p3-termination-indep&limit=50 → 200; GET /documents?documentTypeId=uuid&limit=100 → 200 |
| P3-TERM-VERIFY-01 | PASS | documents | TW-006 |  | POST /documents/uuid/verify → 201; POST /documents/uuid/verify → 201 |
| P4-BOARD-COMPLETE-RULES-01 | PASS | workflow | BD-31, SEC-09 | parallel completes: 201 / 409 WORKFLOW.ALREADY_AT_STAGE | POST /workflows/assign → 201; POST /workflows/progress/uuid/complete → 403 WORKFLOW.APPROVAL_PENDING; POST /workflows/progress/uuid/approve → 201 |
| P4-CONVERT-BULK-01 | PASS | applicants | REV-054 |  | POST /applicants/bulk-action → 201 |
| P4-CONVERT-CONCURRENT-01 | PASS | applicants | REV-054 | accepted 1; refused 409 APPLICANT.ALREADY_CONVERTED, 409 APPLICANT.ALREADY_CONVERTED, 409 APPLICANT.ALREADY_CONVERTED, 409 APPLICANT.ALREADY_CONVERTED, 409 APPLICANT.ALREADY_CONVERTED | POST /applicants/uuid/convert → 201; POST /applicants/uuid/convert → 409 APPLICANT.ALREADY_CONVERTED; POST /applicants/uuid/convert → 409 APPLICANT.ALREADY_CONVERTED |
| P4-CONVERT-DOB-01 | PASS | applicants | REV-054 |  | POST /applicants/uuid/convert → 400 APPLICANT.CONVERT_MISSING_DATE_OF_BIRTH |
| P4-CONVERT-NOTES-01 | PASS | applicants | REV-054, BD-33, BD-32 |  | POST /auth/login → 200; POST /profile-notes → 201; POST /profile-notes → 201 |
| P4-CONVERT-ROLLBACK-01 | PASS | applicants | REV-054, BD-33 |  | POST /profile-notes → 201; POST /profile-notes → 201; POST /profile-notes → 201 |
| P4-LEGACY-AUTOCOMPLETE-01 | PASS | workflow | BD-31, BD-20 |  | POST /documents/uuid/verify → 201; POST /documents/uuid/verify → 201; POST /documents/uuid/verify → 201 |
| P4-NOTE-ASSIGNMENT-REMOVE-01 | PASS | workflow | BD-32 |  | DELETE /workflows/candidate/uuid/assignments/uuid → 409 WORKFLOW.ASSIGNMENT_HAS_UNMIGRATABLE_NOTES; DELETE /workflows/candidate/uuid/assignments/uuid → 200; GET /workflows/candidate/uuid/notes → 200 |
| P4-NOTE-BOARD-LATEST3-01 | PASS | workflow | BD-30 |  | POST /workflows/progress/uuid/notes → 201; POST /workflows/progress/uuid/notes → 201; POST /workflows/progress/uuid/notes → 201 |
| P4-NOTE-LEAD-TO-CANDIDATE-01 | PASS | applicants | BD-33 |  | POST /profile-notes → 201; POST /profile-notes → 201; POST /applicants/uuid/convert-to-candidate → 201 |
| P4-NOTE-PROFILE-PRIVATE-01 | PASS | profile-notes | BD-30, BD-32 |  | POST /profile-notes → 201; POST /profile-notes → 201; POST /profile-notes/uuid/attachments → 201 |
| P4-NOTE-STAGE-DELETE-RULE-01 | PASS | workflow | BD-32, BD-30 |  | POST /workflows/progress/uuid/notes → 201; POST /auth/login → 200; DELETE /workflows/notes/uuid → 404 WORKFLOW.NOTE_NOT_FOUND |
| P4-NOTE-STAGE-WRITE-01 | PASS | workflow | BD-32, BD-30 |  | POST /workflows/progress/uuid/notes → 201 |
| P4-NOTE-VIEWALL-01 | PASS | workflow | BD-30, BD-32 |  | POST /profile-notes → 201; POST /workflows/progress/uuid/notes → 201; DELETE /workflows/notes/uuid → 200 |
| P4-PROC-CONVERSION-01 | PASS | applicants | TW-005, REV-054 |  | PUT /document-procurements → 200; POST /applicants/uuid/convert → 201; GET /document-procurements/requirements?ownerType=EMPLOYEE&ownerId=uuid → 200 |
| P4-PROC-ISOLATION-01 | PASS | documents | TW-005, BD-20 |  | POST /workflows/assign → 201; POST /auth/login → 200; GET /document-procurements/requirements?ownerType=APPLICANT&ownerId=uuid → 404 DOCUMENT.ENTITY_NOT_FOUND |
| P4-PROC-NEVER-SATISFIES-01 | PASS | documents | TW-005, BD-20 |  | POST /workflows/assign → 201; PUT /document-procurements → 200; GET /document-procurements/requirements?ownerType=APPLICANT&ownerId=uuid → 200 |
| P4-RD-FOREIGN-AD-01 | PASS | documents | BD-20, BD-06 |  | POST /workflows/assign → 201; GET /document-procurements/requirements?ownerType=APPLICANT&ownerId=uuid → 200 |
| P4-RD-STATES-01 | PASS | documents | BD-20, BD-22 |  | POST /workflows/assign → 201; GET /document-procurements/requirements?ownerType=APPLICANT&ownerId=uuid → 200; GET /document-procurements/requirements?ownerType=APPLICANT&ownerId=uuid → 200 |
| P4-RD-UNION-01 | PASS | documents | BD-20 |  | POST /auth/login → 200; POST /workflows/assign → 201; GET /document-procurements/requirements?ownerType=APPLICANT&ownerId=uuid → 200 |
| P4-TERM-CONCURRENT-01 | PASS | documents | TW-006, REV-058 | statuses: 409,200,409,409,409,409 | POST /employees/uuid/contracts/with-document → 201; POST /employees/uuid/contracts/uuid/end → 409 CONTRACT.TERMINATION_ALREADY_RECORDED; POST /employees/uuid/contracts/uuid/end → 409 CONTRACT.TERMINATION_ALREADY_RECORDED |
| P4-TERM-ISOLATION-01 | PASS | documents | TW-006 |  | POST /auth/login → 200; POST /employees/uuid/contracts/uuid/end → 404 GENERIC.NOT_FOUND; GET /employees/uuid/contracts → 404 GENERIC.NOT_FOUND |
| P4-TERM-LINK-01 | PASS | documents | TW-006, REV-058 | contract 7bf8ad26-2da2-4b2c-a9aa-afec9e9a5c88: documentId=582d765f-a396-489c-81eb-54866d5bd1a6, terminationDocumentId=069be97b-6149-4abd-9dab-a6071d25a1d3 | POST /auth/login → 200; POST /employees/uuid/contracts/with-document → 201; POST /employees/uuid/contracts/uuid/end → 200 |
| P4-TERM-RETRY-01 | PASS | documents | TW-006, REV-058 |  | POST /employees/uuid/contracts/with-document → 201; POST /employees/uuid/contracts/uuid/end → 200; POST /employees/uuid/contracts/uuid/end → 409 CONTRACT.TERMINATION_ALREADY_RECORDED |
| P4-TERM-ROLLBACK-01 | PASS | documents | TW-006, REV-058 |  | POST /employees/uuid/contracts/with-document → 201; POST /employees/uuid/contracts/uuid/end → 500 GENERIC.UNEXPECTED; POST /employees/uuid/contracts/uuid/end → 200 |
| P4-TERM-SCHEMA-01 | PASS | documents | TW-006 |  |  |
| P4-TLOCK-AUDIT-ATOMIC-01 | PASS | attendance | REV-056 |  | POST /attendance/locked-periods → 500 GENERIC.UNEXPECTED; POST /attendance/locked-periods → 500 GENERIC.UNEXPECTED; POST /attendance → 201 |
| P4-TLOCK-AUTHORITATIVE-01 | PASS | attendance | BD-41-B |  | POST /attendance/locked-periods → 201; POST /auth/login → 200; POST /attendance → 400 ATTENDANCE.PERIOD_LOCKED |
| P4-TLOCK-BLOCKS-ALL-01 | PASS | attendance | BD-41-B, REV-055 | refused: create_other_employee, create_same_employee, update, clear, delete, reset_month, upload_proof, delete_proof_via_attendance, delete_proof_via_documents, edit_proof_metadata, archive_proof, bulk, bulk-apply | POST /auth/login → 200; POST /attendance → 201; POST /documents/upload → 201 |
| P4-TLOCK-FAILCLOSED-DOCS-01 | PASS | attendance | BD-41-B, REV-055 |  | POST /attendance → 201; POST /documents/upload → 503 ATTENDANCE.LOCK_STATE_UNAVAILABLE; POST /documents/upload → 201 |
| P4-TLOCK-INDEPENDENT-01 | PASS | attendance | BD-41-B, BD-41-A |  | POST /attendance/locked-periods → 201; POST /attendance → 201; POST /attendance → 400 ATTENDANCE.PERIOD_LOCKED |
| P4-TLOCK-ISOLATION-01 | PASS | attendance | BD-41-B |  | POST /attendance/locked-periods → 201; POST /auth/login → 200; POST /attendance → 201 |
| P4-TLOCK-RACE-LOCK-FIRST-01 | PASS | attendance | BD-41-B, REV-055 | committed: 0 of 4 | POST /attendance/locked-periods → 201; POST /attendance → 400 ATTENDANCE.PERIOD_LOCKED; POST /attendance → 400 ATTENDANCE.PERIOD_LOCKED |
| P4-TLOCK-RACE-WRITES-FIRST-01 | PASS | attendance | BD-41-B, REV-055 | committed before the lock: 4 of 4 | POST /attendance → 201; POST /attendance → 201; POST /attendance → 201 |
| P4-TRANSITION-DOC-RACE-01 | PASS | workflow | BD-31, BD-20 |  | POST /workflows/assign → 201; POST /workflows/progress/uuid/complete → 409 WORKFLOW.REQUIRED_DOCUMENTS_MISSING |
| P4-TRANSITION-DOCS-GATE-01 | PASS | workflow | BD-31, BD-20 | no document: 409 WORKFLOW.REQUIRED_DOCUMENTS_MISSING \| 409 WORKFLOW.REQUIRED_DOCUMENTS_MISSING \| 409 WORKFLOW.REQUIRED_DOCUMENTS_MISSING; pending document: 409 WORKFLOW.REQUIRED_DOCUMENTS_MISSING \| 409 WORKFLOW.REQUIR | POST /auth/login → 200; POST /workflows/assign → 201; POST /workflows/assignments/uuid/advance → 409 WORKFLOW.REQUIRED_DOCUMENTS_MISSING |
| P4-TRANSITION-FOREIGN-APPROVER-01 | PASS | workflow | BD-31, SEC-34 |  | POST /workflows/assign → 201; POST /workflows/assignments/uuid/advance → 409 WORKFLOW.STAGE_HAS_NO_ELIGIBLE_APPROVERS; PATCH /workflows/progress/uuid → 409 WORKFLOW.STAGE_HAS_NO_ELIGIBLE_APPROVERS |
| P4-TRANSITION-JOBTYPE-GATE-01 | PASS | workflow | BD-31, BD-20 |  | POST /workflows/assign → 201; POST /workflows/progress/uuid/complete → 409 WORKFLOW.REQUIRED_DOCUMENTS_MISSING; POST /workflows/progress/uuid/complete → 201 |
| P4-TRANSITION-NO-SKIP-01 | PASS | workflow | BD-31 | jump: 409 WORKFLOW.STAGE_SKIP_NOT_ALLOWED; SKIPPED: 409 WORKFLOW.STAGE_SKIP_NOT_ALLOWED | POST /workflows/assign → 201; POST /workflows/assignments/uuid/advance → 409 WORKFLOW.STAGE_SKIP_NOT_ALLOWED; PATCH /workflows/progress/uuid → 409 WORKFLOW.STAGE_SKIP_NOT_ALLOWED |
| P5-ARCHIVE-ALERTS-01 | PASS | documents | TW-023, BD-38 |  | POST /documents/uuid/archive → 200 |
| P5-AUDIENCE-01 | PASS | notifications | SEC-06, TW-021 |  |  |
| P5-BD48-GLOBAL-CONFIG-01 | PASS | settings | BD-48, BD-01 |  | POST /auth/login → 200; POST /settings/document-types → 403 AUTH.PLATFORM_ADMIN_REQUIRED; PATCH /settings/document-types/uuid → 403 AUTH.PLATFORM_ADMIN_REQUIRED |
| P5-BULK-CONVERT-CAPABILITY-01 | PASS | applicants | REV-060 |  | POST /auth/login → 200; POST /applicants/bulk-action → 201 |
| P5-CONVERT-ACTOR-REVOKED-01 | PASS | applicants | REV-060 |  | POST /auth/login → 200; POST /applicants/uuid/convert → 403 AUTH.TENANT_ACCESS_REVOKED |
| P5-CONVERT-DOB-BULK-01 | PASS | applicants | P4-DOB |  | POST /applicants/bulk-action → 201 |
| P5-CONVERT-DOB-INVALID-01 | PASS | applicants | P4-DOB |  | POST /applicants/uuid/convert → 400 APPLICANT.CONVERT_MISSING_NATIONALITY; POST /applicants/uuid/convert → 400 APPLICANT.CONVERT_MISSING_NATIONALITY; POST /applicants/uuid/convert → 400 APPLICANT.CONVERT_INVALID_DATE_OF_ |
| P5-CONVERT-FOREIGN-RECORDS-01 | PASS | applicants | REV-060, REV-061 |  | POST /applicants/uuid/convert → 409 APPLICANT.CONVERT_FOREIGN_RECORDS; POST /applicants/uuid/convert → 409 APPLICANT.CONVERT_FOREIGN_RECORDS |
| P5-CONVERT-STATE-CHANGED-01 | PASS | applicants | REV-060 |  | POST /applicants/uuid/convert → 409 APPLICANT.CONVERT_STATE_CHANGED |
| P5-CONVERT-TENANT-CONFLICT-01 | PASS | applicants | REV-060 |  | POST /auth/login → 200; POST /applicants/uuid/convert → 403 AUTH.ACCESS_DENIED; POST /applicants/uuid/convert → 409 APPLICANT.CONVERT_TENANT_CONFLICT |
| P5-CONVERT-TIER-CHANGED-01 | PASS | applicants | REV-060 |  | POST /applicants/uuid/convert → 403 APPLICANT.CONVERT_REQUIRES_CANDIDATE |
| P5-DEDUP-CONCURRENT-01 | PASS | notifications | TW-021 |  |  |
| P5-DIGEST-5000-01 | PASS | notifications | REV-059 |  |  |
| P5-DIGEST-PREF-01 | PASS | notifications | TW-021 |  |  |
| P5-DIGEST-WEEKEND-01 | PASS | notifications | TW-021, BD-36, REV-068 |  |  |
| P5-DOB-NOT-AT-APPLICATION-01 | PASS | applicants | P4-DOB |  | POST /applicants → 201 |
| P5-EXPIRY-EXPIRED-01 | PASS | notifications | TW-022, BD-22 |  |  |
| P5-EXPIRY-INTERVALS-01 | PASS | notifications | TW-022, BD-37 |  |  |
| P5-EXPIRY-NO-BURST-01 | PASS | notifications | TW-022, BD-37 |  |  |
| P5-INAPP-NOT-DEFERRED-01 | PASS | notifications | BD-36, TW-021 |  |  |
| P5-MUTE-01 | PASS | documents | TW-023, BD-38 |  | POST /auth/login → 200; POST /documents/uuid/notifications/mute → 400 VALIDATION.FAILED; POST /documents/uuid/notifications/mute → 400 DOCUMENT.MUTE_REASON_REQUIRED |
| P5-MUTE-AUTHZ-01 | PASS | documents | TW-023, BD-38, SEC-05 |  | POST /auth/login → 200; POST /documents/uuid/notifications/mute → 404 DOCUMENT.NOT_FOUND; POST /auth/login → 200 |
| P5-MUTE-COMPLIANCE-VIEW-01 | PASS | documents | TW-023, BD-38 |  | GET /compliance/generate-alerts → 200; GET /compliance/expiring-documents?days=30 → 200 |
| P5-MUTE-RENEWAL-01 | PASS | documents | TW-023, BD-38 |  | POST /documents/uuid/notifications/mute → 200; POST /documents/uuid/renew → 201 |
| P5-NOTE-CONFLICT-HIDDEN-01 | PASS | notes | REV-061, REV-062 |  | POST /profile-notes → 201; POST /profile-notes/uuid/attachments → 201; GET /profile-notes?ownerType=CANDIDATE&ownerId=uuid → 200 |
| P5-NOTE-MUTATION-REVALIDATED-01 | PASS | notes | REV-061 |  | POST /profile-notes → 201; PATCH /profile-notes/uuid → 403 AUTH.TENANT_ACCESS_REVOKED |
| P5-OUTBOX-CLAIM-01 | PASS | notifications | TW-021 |  |  |
| P5-OUTBOX-CLASSIFY-01 | PASS | notifications | TW-021, BD-36 |  |  |
| P5-OUTBOX-REVALIDATE-01 | PASS | notifications | TW-021, SEC-06 |  |  |
| P5-OUTBOX-TRANSPORT-01 | PASS | notifications | TW-021 |  |  |
| P5-OUTBOX-WEEKEND-01 | PASS | notifications | TW-021, BD-36 |  |  |
| P5-POLICY-CALENDAR-01 | PASS | notifications | TW-021, BD-36, BD-22 |  |  |
| P5-POLICY-CLASSES-01 | PASS | notifications | TW-021, BD-36 |  |  |
| P5-POLICY-INTERVALS-01 | PASS | notifications | TW-022, BD-37 |  |  |
| P5-PREF-FAIL-CLOSED-01 | PASS | notifications | TW-021 |  |  |
| P5-RD-FAIL-CLOSED-01 | PASS | documents | REV-063 |  | POST /workflows/assign → 201; GET /document-procurements/requirements?ownerType=APPLICANT&ownerId=uuid → 200; POST /workflows/progress/uuid/complete → 409 WORKFLOW.REQUIRED_DOCUMENTS_CONFIG_INVALID |
| P5-RD-ID-REFERENCE-01 | PASS | documents | P4-DOCUMENT-TYPE-ID, REV-063 |  | GET /document-procurements/requirements?ownerType=APPLICANT&ownerId=uuid → 200; GET /document-procurements/requirements?ownerType=APPLICANT&ownerId=uuid → 200 |
| P5-RD-RECHECK-UNDER-LOCK-01 | PASS | workflow | REV-063 |  | POST /workflows/assign → 201; POST /workflows/progress/uuid/complete → 409 WORKFLOW.REQUIRED_DOCUMENTS_MISSING |
| P5-SCAN-BATCHING-01 | PASS | notifications | REV-059, TW-021 |  |  |
| P5-STAGE-NOTE-CONFLICT-01 | PASS | workflow | REV-062 |  | POST /workflows/assign → 201; GET /workflows/candidate/uuid/notes → 200; GET /workflows/candidate/uuid/notes → 200 |
| P6-APT-CONCURRENT-01 | PASS | appointments | TW-020, BD-35 |  | POST /appointments → 201; POST /appointments → 201; POST /appointments → 201 |
| P6-APT-CONVERSION-01 | PASS | appointments | TW-020, BD-35, REV-054 |  | POST /appointments → 201; POST /appointments → 201; POST /appointments/uuid/cancel → 201 |
| P6-APT-CONVERSION-02 | PASS | appointments | TW-020, BD-35, REV-054 |  | POST /appointments → 201; POST /applicants/uuid/convert → 500 GENERIC.UNEXPECTED; POST /applicants/uuid/convert → 409 APPOINTMENT.CONVERSION_TENANT_CONFLICT |
| P6-APT-CREATE-01 | PASS | appointments | TW-020, BD-35 |  | POST /auth/login → 200; POST /appointments → 201; POST /appointments → 201 |
| P6-APT-FOREIGN-01 | PASS | appointments | TW-020, BD-35, BD-05, BD-10 |  | POST /appointments → 201; POST /appointments → 404 APPOINTMENT.OWNER_NOT_FOUND; GET /appointments/uuid → 404 APPOINTMENT.NOT_FOUND |
| P6-APT-LIST-01 | PASS | appointments | TW-020, BD-35, BD-05 |  | POST /appointments → 201; POST /appointments → 201; POST /appointments → 201 |
| P6-APT-REMINDER-01 | PASS | notifications | TW-020, BD-35, P6-NOTIFICATION-SCHEMA |  | POST /appointments → 201; GET /appointments/uuid → 200; POST /appointments → 201 |
| P6-APT-REMINDER-02 | PASS | notifications | TW-020, BD-35 |  | POST /appointments → 201; POST /appointments → 201; POST /appointments → 201 |
| P6-APT-REMINDER-03 | PASS | notifications | TW-020, BD-35, R-4 |  | POST /appointments → 201; POST /appointments → 201; POST /appointments → 201 |
| P6-APT-RESPONSIBLE-01 | PASS | appointments | TW-020, BD-35 |  | POST /appointments → 400 VALIDATION.FAILED; POST /appointments → 400 APPOINTMENT.RESPONSIBLE_INVALID; POST /appointments → 400 APPOINTMENT.RESPONSIBLE_INVALID |
| P6-APT-TIME-01 | PASS | appointments | TW-020, BD-35 |  | POST /appointments → 400 APPOINTMENT.TIME_INVALID; POST /appointments → 400 APPOINTMENT.TIME_INVALID; POST /appointments → 400 VALIDATION.FAILED |
| P6-APT-UPDATE-01 | PASS | appointments | TW-020, BD-35 |  | POST /appointments → 201; PATCH /appointments/uuid → 400 APPOINTMENT.NOTHING_TO_CHANGE; PATCH /appointments/uuid → 200 |
| P6-APT-VISA-01 | PASS | appointments | TW-020, BD-35 |  | POST /appointments → 201; PATCH /appointments/uuid → 200; POST /appointments/uuid/cancel → 201 |
| P6-BULK-AUDIT-FAIL-01 | PASS | finance | TW-026, BD-42, E9 |  | POST /finance/bulk/preview → 200; POST /finance/bulk → 500 GENERIC.UNEXPECTED |
| P6-BULK-COMMIT-01 | PASS | finance | TW-026, BD-40, BD-42 |  | POST /finance/bulk/preview → 200; POST /finance/bulk → 201; GET /finance/uuid → 200 |
| P6-BULK-IDEMPOTENCY-01 | PASS | finance | TW-026, E7 |  | POST /finance/bulk/preview → 200; POST /finance/bulk → 201; POST /finance/bulk → 201 |
| P6-BULK-IDEMPOTENCY-CONCURRENT-01 | PASS | finance | TW-026, E7 |  | POST /finance/bulk/preview → 200; POST /finance/bulk → 201; POST /finance/bulk → 201 |
| P6-BULK-LOCK-CONCURRENT-01 | PASS | finance | TW-026, BD-41-C |  | POST /finance/bulk/preview → 200; POST /finance/bulk → 409 FINANCE.BULK_PREVIEW_STALE; POST /finance/bulk/preview → 200 |
| P6-BULK-LOCK-EMPLOYEE-01 | PASS | finance | TW-026, BD-41-C |  | POST /auth/login → 200; POST /attendance/locked-periods → 201; POST /finance/bulk/preview → 200 |
| P6-BULK-LOCK-TENANT-01 | PASS | finance | TW-026, BD-41-C, BD-41-B |  | POST /attendance/locked-periods → 201; POST /finance/bulk/preview → 200; POST /attendance/locked-periods → 201 |
| P6-BULK-PERMISSION-01 | PASS | finance | TW-026, BD-42, E2 |  | POST /auth/login → 200; POST /finance → 201; POST /finance/bulk/preview → 403 GENERIC.FORBIDDEN |
| P6-BULK-PREVIEW-01 | PASS | finance | TW-026, BD-40 |  | POST /auth/login → 200; POST /finance/bulk/preview → 200; POST /finance/bulk/preview → 200 |
| P6-BULK-ROLLBACK-01 | PASS | finance | TW-026, BD-40, E6 |  | POST /finance/bulk/preview → 200; POST /finance/bulk → 500 GENERIC.UNEXPECTED; POST /finance/bulk → 201 |
| P6-BULK-SELECTION-01 | PASS | finance | TW-026, E3 |  | POST /finance/bulk/preview → 404 FINANCE.BULK_EMPLOYEES_NOT_FOUND; POST /finance/bulk → 400 VALIDATION.FAILED; POST /finance/bulk/preview → 404 FINANCE.BULK_EMPLOYEES_NOT_FOUND |
| P6-BULK-STALE-01 | PASS | finance | TW-026, E5 |  | POST /finance/bulk/preview → 200; POST /finance/bulk → 409 FINANCE.BULK_PREVIEW_INVALID; POST /finance/bulk → 409 FINANCE.BULK_PREVIEW_INVALID |
| P6-BULK-VALIDATION-01 | PASS | finance | TW-026, E4, E11 |  | POST /finance/bulk/preview → 400 FINANCE.BULK_TYPE_INVALID; POST /finance/bulk → 400 VALIDATION.FAILED; POST /finance/bulk/preview → 400 FINANCE.BULK_AMOUNT_INVALID |
| P6-DIGEST-BOUNDED-01 | PASS | notifications | REV-069, R-4 |  |  |
| P6-DIGEST-CALENDAR-01 | PASS | notifications | REV-068, BD-36 |  |  |
| P6-DIGEST-CRASH-RESUME-01 | PASS | notifications | REV-068, R-4, REV-069 |  |  |
| P6-DIGEST-DELIVERY-OUTCOMES-01 | PASS | notifications | R-4, REV-067 |  |  |
| P6-DIGEST-INSTANCES-01 | PASS | notifications | REV-068, R-4 |  |  |
| P6-DIGEST-MONDAY-EARLY-01 | PASS | notifications | REV-068, BD-36 |  |  |
| P6-DIGEST-NO-REPEAT-01 | PASS | notifications | REV-067, P6-DIGEST-POLICY |  |  |
| P6-DIGEST-PREF-EVENT-01 | PASS | notifications | REV-066, P6-DIGEST-POLICY |  |  |
| P6-DIGEST-PREF-QUEUED-01 | PASS | notifications | REV-066, REV-070 |  |  |
| P6-DIGEST-PREF-UNKNOWN-01 | PASS | notifications | REV-066 |  |  |
| P6-DIGEST-REVALIDATE-01 | PASS | notifications | REV-070, TW-023 |  |  |
| P6-DIGEST-SEND-ALL-AUTH-01 | PASS | notifications | REV-067, BD-01 |  | POST /auth/login → 200; POST /notifications/admin/document-digest/send-all → 403 AUTH.PLATFORM_ADMIN_REQUIRED; POST /auth/login → 200 |
| P6-DIGEST-WEEKEND-INTERVALS-01 | PASS | notifications | REV-067, REV-068, BD-36 |  |  |
| P6-DTREF-BD48-01 | PASS | settings | BD-48, P6-DOCUMENT-TYPE-SCHEMA |  | POST /settings/job-types → 201; POST /auth/login → 200; PATCH /settings/job-types/uuid → 403 AUTH.PLATFORM_ADMIN_REQUIRED |
| P6-DTREF-DEDUP-01 | PASS | documents | P6-DOCUMENT-TYPE-SCHEMA, BD-20 |  | POST /settings/job-types → 201; POST /job-ads → 201; GET /job-ads/uuid → 200 |
| P6-DTREF-FAILCLOSED-01 | PASS | workflow | P6-DOCUMENT-TYPE-SCHEMA, BD-31 |  | POST /job-ads → 201; POST /workflows/assign → 201; GET /document-procurements/requirements?ownerType=APPLICANT&ownerId=uuid → 200 |
| P6-DTREF-LEGACY-NAMES-01 | PASS | documents | P6-DOCUMENT-TYPE-SCHEMA |  | GET /document-procurements/requirements?ownerType=APPLICANT&ownerId=uuid → 200; PATCH /settings/job-types/uuid → 200; GET /document-procurements/requirements?ownerType=APPLICANT&ownerId=uuid → 200 |
| P6-DTREF-RECONCILE-01 | PASS | documents | P6-DOCUMENT-TYPE-SCHEMA |  | GET /document-procurements/requirements?ownerType=APPLICANT&ownerId=uuid → 200 |
| P6-DTREF-REFUSE-01 | PASS | documents | P6-DOCUMENT-TYPE-SCHEMA |  | POST /settings/job-types → 201; PATCH /settings/job-types/uuid → 400 DOCUMENT_TYPE.REQUIREMENT_NAME_AMBIGUOUS; PATCH /settings/job-types/uuid → 400 DOCUMENT_TYPE.REQUIREMENT_NAME_DELETED |
| P6-DTREF-RENAME-01 | PASS | documents | P6-DOCUMENT-TYPE-SCHEMA, BD-20 |  | POST /auth/login → 200; POST /settings/job-types → 201; PATCH /settings/document-types/uuid → 200 |
| P6-DTREF-STAGE-TEMPLATE-01 | PASS | workflow | P6-DOCUMENT-TYPE-SCHEMA, BD-48 |  | POST /settings/workflow-stages → 201; PATCH /settings/workflow-stages/uuid → 400 DOCUMENT_TYPE.REQUIREMENT_NAME_AMBIGUOUS; GET /settings/workflow-stages → 200 |
| P6-FIN-LOCK-INDIVIDUAL-01 | PASS | finance | BD-41-C, E8 |  | POST /finance → 201; POST /finance → 201; POST /attendance/locked-periods → 201 |
| P6-INAPP-OWNERSHIP-01 | PASS | notifications | REV-070 |  |  |
| P6-PLATFORM-DOWNGRADE-01 | PASS | auth | REV-071, BD-01 |  | POST /profile-notes → 201; PATCH /profile-notes/uuid → 403 AUTH.PLATFORM_AUTHORITY_REVOKED; PATCH /profile-notes/uuid → 200 |
| P6-PLATFORM-REMOVED-01 | PASS | auth | REV-071, BD-01 |  | POST /profile-notes → 201; PATCH /profile-notes/uuid → 403 AUTH.PLATFORM_AUTHORITY_REVOKED |
| P6-REM-ASSIGNEE-01 | PASS | notes | TW-019, BD-34 |  | POST /profile-notes → 201; POST /profile-notes/uuid/reminders → 400 VALIDATION.FAILED; POST /profile-notes/uuid/reminders → 400 NOTE_REMINDER.ASSIGNEE_INVALID |
| P6-REM-AUDIT-01 | PASS | notes | TW-019, BD-34, SEC-30 |  | POST /profile-notes → 201; POST /profile-notes/uuid/reminders → 201; PATCH /profile-notes/reminders/uuid → 200 |
| P6-REM-CONVERSION-01 | PASS | notes | TW-019, BD-33, REV-054 |  | POST /profile-notes → 201; POST /profile-notes/uuid/reminders → 201; GET /profile-notes/reminders?ownerType=CANDIDATE&ownerId=uuid → 200 |
| P6-REM-CREATE-01 | PASS | notes | TW-019, BD-34 |  | POST /auth/login → 200; POST /profile-notes → 201; POST /profile-notes/uuid/reminders → 201 |
| P6-REM-DUE-01 | PASS | notifications | TW-019, BD-34, P6-NOTIFICATION-SCHEMA |  | POST /profile-notes → 201; POST /profile-notes/uuid/reminders → 201 |
| P6-REM-FOREIGN-01 | PASS | notes | TW-019, BD-34, BD-05 |  | POST /auth/login → 200; POST /profile-notes → 201; POST /profile-notes/uuid/reminders → 201 |
| P6-REM-LIFECYCLE-01 | PASS | notes | TW-019, BD-34 |  | POST /profile-notes → 201; POST /profile-notes/uuid/reminders → 201; POST /profile-notes/uuid/reminders → 201 |
| P6-REM-PREFS-01 | PASS | notifications | TW-019, BD-34, BD-48 |  | POST /profile-notes → 201; POST /profile-notes/uuid/reminders → 201; POST /profile-notes/uuid/reminders → 201 |
| P6-REM-PRIVATE-01 | PASS | notes | TW-019, BD-34, BD-30 |  | POST /profile-notes → 201; POST /profile-notes/uuid/reminders → 400 NOTE_REMINDER.ASSIGNEE_NOT_AUTHORIZED; POST /profile-notes/uuid/reminders → 201 |
| P6-REM-RETRY-01 | PASS | notifications | TW-019, R-4 |  | POST /profile-notes → 201; POST /profile-notes/uuid/reminders → 201 |
| P6-REM-SUPPRESS-01 | PASS | notifications | TW-019, BD-34, BD-30 |  | POST /profile-notes → 201; POST /profile-notes → 201; POST /profile-notes → 201 |
| P6-REM-TIME-01 | PASS | notes | TW-019, BD-34 |  | POST /profile-notes → 201; POST /profile-notes/uuid/reminders → 201; POST /profile-notes/uuid/reminders → 400 NOTE_REMINDER.TIME_INVALID |
| P6-REM-WEEKEND-01 | PASS | notifications | TW-019, BD-36 |  | POST /profile-notes → 201; POST /profile-notes/uuid/reminders → 201 |
| P6-SUBJECT-CONTRACT-01 | PASS | notifications | R-3 |  |  |
| P6-SUBJECT-WORKFLOW-01 | PASS | notifications | R-3 |  |  |
| P7A-BD07-PERMISSION-WITHOUT-ROLE-01 | PASS | rbac | BD-07 |  | POST /auth/login → 200; POST /finance → 403 GENERIC.FORBIDDEN |
| P7A-BD07-SYSADMIN-NO-BYPASS-01 | PASS | rbac | BD-07, SEC-17 |  | POST /auth/login → 200; GET /logs?limit=1 → 200; GET /logs?limit=1 → 403 GENERIC.FORBIDDEN |
| P7A-BD07-UNLISTED-ROLE-01 | PASS | rbac | BD-07 |  | POST /auth/login → 200; GET /employees?limit=5 → 403 GENERIC.FORBIDDEN; GET /employees/E_A4 → 403 GENERIC.FORBIDDEN |
| P7A-BD08-SEND-ALL-01 | PASS | notifications | BD-08, REV-067 |  |  |
| P7A-BD45-INVENTORY-01 | PASS | tenancy | BD-45 |  |  |
| P7A-BD45-TENANTLESS-01 | PASS | tenancy | BD-45 |  | POST /auth/login → 200; GET /auth/me → 200; GET /employees → 403 TENANT.ASSOCIATION_REQUIRED |
| P7A-E3-AGENCY-01 | PASS | agencies | E3 |  | POST /agencies/AG_A1/permission-overrides → 400 VALIDATION.ENUM_INVALID; POST /agencies/AG_A1/permission-overrides → 400 VALIDATION.REQUIRED; POST /agencies/AG_A1/permission-overrides → 400 VALIDATION.BOOLEAN_EXPECTED |
| P7A-E3-APPLICANT-DELREQ-01 | PASS | applicants | E3 |  | PATCH /applicants/delete-requests/uuid → 400 VALIDATION.ENUM_INVALID; PATCH /applicants/delete-requests/uuid → 400 VALIDATION.ENUM_INVALID; PATCH /applicants/delete-requests/uuid → 400 VALIDATION.STRING_EXPECTED |
| P7A-E3-APPLICANT-NESTED-01 | PASS | applicants | E3, SEC-21, REV-048 |  | POST /applicants/public/submit → 201; POST /auth/login → 200; POST /applicants → 201 |
| P7A-E3-APPLICANT-OWNER-01 | PASS | applicants | E3, BD-05 |  | POST /auth/login → 200; PATCH /applicants/uuid/owner → 400 VALIDATION.STRING_EXPECTED; PATCH /applicants/uuid/owner → 400 APPLICANT.OWNER_NOT_FOUND |
| P7A-E3-BACKUP-01 | PASS | backup | E3, BD-01 |  | POST /backup/direct-download → 400 GENERIC.BAD_REQUEST; POST /backup/direct-download → 400 GENERIC.BAD_REQUEST; POST /backup/storage-purge → 400 VALIDATION.OUT_OF_RANGE |
| P7A-E3-COMPANY-PROFILE-01 | PASS | settings | E3 |  | POST /company-profiles → 400 COMPANY_PROFILE.INVALID_FIELD; POST /company-profiles → 400 COMPANY_PROFILE.INVALID_FIELD; POST /company-profiles → 400 COMPANY_PROFILE.INVALID_FIELD |
| P7A-E3-CONTRACT-DOCTYPES-01 | PASS | contracts | E3, BD-01 |  | POST /auth/login → 200; PUT /contracts/settings/document-types → 403 AUTH.PLATFORM_ADMIN_REQUIRED; PUT /contracts/settings/document-types → 403 AUTH.PLATFORM_ADMIN_REQUIRED |
| P7A-E3-EMPLOYEE-01 | PASS | employees | E3 |  | POST /employees/uuid/agency-access → 400 VALIDATION.STRING_EXPECTED; POST /employees/uuid/agency-access → 400 VALIDATION.BOOLEAN_EXPECTED; POST /employees/uuid/agency-access → 400 VALIDATION.STRING_EXPECTED |
| P7A-E3-FINANCE-DEDUCTION-01 | PASS | finance | E3, REV-073 |  | POST /auth/login → 200; POST /finance → 201; POST /finance/uuid/deductions → 400 VALIDATION.STRING_EXPECTED |
| P7A-E3-NOTIF-ADMIN-01 | PASS | notifications | E3, BD-01 |  | POST /notifications/admin/maintenance → 400 VALIDATION.STRING_EXPECTED; POST /notifications/admin/maintenance → 400 VALIDATION.ENUM_INVALID; POST /notifications/admin/maintenance → 400 VALIDATION.DATE_INVALID |
| P7A-E3-NOTIF-ADMIN-02 | PASS | notifications | E3, BD-01 |  | PUT /notifications/admin/role-defaults/uuid → 400 NOTIFICATION.PREFERENCE_INVALID; PUT /notifications/admin/role-defaults/uuid → 400 NOTIFICATION.PREFERENCE_INVALID; PUT /notifications/admin/role-defaults/uuid → 400 NOTI |
| P7A-E3-NOTIF-OWN-01 | PASS | notifications | E3, SEC-25 |  | POST /notifications/bulk-delete → 400 VALIDATION.ARRAY_EXPECTED; POST /notifications/bulk-delete → 400 VALIDATION.STRING_EXPECTED; POST /notifications/bulk-delete → 400 VALIDATION.ARRAY_EXPECTED |
| P7A-E3-ROLE-UPDATE-01 | PASS | roles | E3, BD-01 |  | POST /roles → 201; PATCH /roles/uuid → 400 VALIDATION.ARRAY_EXPECTED; PATCH /roles/uuid → 400 VALIDATION.ARRAY_EXPECTED |
| P7A-E3-SETTINGS-GLOBAL-TYPES-01 | PASS | settings | E3, BD-01 |  | POST /settings/transaction-types → 403 AUTH.PLATFORM_ADMIN_REQUIRED; POST /settings/work-history-event-types → 403 AUTH.PLATFORM_ADMIN_REQUIRED; POST /settings/transaction-types → 403 AUTH.PLATFORM_ADMIN_REQUIRED |
| P7A-E3-SETTINGS-PLATFORM-01 | PASS | settings | E3, BD-01 |  | PATCH /settings/vehicle/vehicleTypes → 400 VALIDATION.ARRAY_EXPECTED; PATCH /settings/vehicle/vehicleTypes → 400 VALIDATION.STRING_EXPECTED; PATCH /settings/vehicle/vehicleTypes → 403 AUTH.PLATFORM_ADMIN_REQUIRED |
| P7A-E3-TENANT-MEMBERS-01 | PASS | tenants | E3, BD-05 |  | POST /tenants/T_A/memberships → 400 VALIDATION.STRING_EXPECTED; POST /tenants/T_A/memberships → 400 VALIDATION.REQUIRED; POST /auth/login → 200 |
| P7A-E3-USERS-BULK-IMPORT-01 | PASS | users | E3, BD-07, BD-05 |  | POST /users/bulk-import → 400 VALIDATION.ARRAY_EXPECTED; POST /users/bulk-import → 400 VALIDATION.MAX_VALUE; POST /users/bulk-import → 403 GENERIC.FORBIDDEN |
| P7A-E3-USERS-OVERRIDES-01 | PASS | users | E3, BD-07 |  | POST /users/U_A_RECRUITER/permissions → 400 VALIDATION.ENUM_INVALID; POST /users/U_A_RECRUITER/permissions → 400 VALIDATION.REQUIRED; POST /users/U_A_RECRUITER/permissions → 400 VALIDATION.BOOLEAN_EXPECTED |
| P7A-E3-WORKFLOW-01 | PASS | workflow | E3, REV-041 |  | PATCH /workflows/WF_A → 400 VALIDATION.BOOLEAN_EXPECTED; PATCH /workflows/WF_A → 400 VALIDATION.STRING_EXPECTED; PATCH /workflows/WF_A → 400 VALIDATION.MAX_LENGTH |
| P7A-LEGACY-DEFERRAL-01 | PASS | notifications | TW-021, REV-066 |  |  |
| P7A-NC07-DB-CHECK-01 | PASS | documents | TW-006, NC-07, REV-058 | database evidence: 23514 employment_contracts_termination_not_contract_doc_chk (UPDATE), 23514 employment_contracts_termination_not_contract_doc_chk (INSERT) |  |
| P7A-REV072-LOCKS-01 | PASS | finance | REV-072, BD-41-C |  | POST /finance → 201; POST /finance → 201; POST /finance/uuid/deductions → 201 |
| P7A-REV073-AUDIT-IN-TX-01 | PASS | finance | REV-073 |  | POST /finance → 201; POST /finance/uuid/deductions → 500 GENERIC.UNEXPECTED |
| P7A-REV073-DEDUCTION-CONCURRENT-01 | PASS | finance | REV-073 |  | POST /finance → 201; POST /finance/uuid/deductions → 201; POST /finance/uuid/deductions → 201 |
| P7A-REV074-SYSADMIN-BULK-01 | PASS | finance | REV-074, BD-07 |  | POST /finance/bulk/preview → 403 GENERIC.FORBIDDEN; POST /finance/bulk/preview → 200; POST /finance/bulk → 403 GENERIC.FORBIDDEN |
| P7A-REV075-DISABLED-TYPE-01 | PASS | finance | REV-075 |  | POST /finance/bulk/preview → 400 FINANCE.BULK_TYPE_INVALID; POST /finance/bulk/preview → 400 FINANCE.BULK_TYPE_INVALID; GET /finance/constants → 200 |
| P7A-REV075-TOKEN-01 | PASS | finance | REV-075 |  | POST /auth/login → 200; POST /finance/bulk/preview → 200; POST /finance/bulk → 409 FINANCE.BULK_PREVIEW_INVALID |
| P7A-REV076-CONFIG-CHANGED-01 | PASS | notifications | REV-076 |  |  |
| P7A-REV077-ROLE-CHANGE-01 | PASS | finance | REV-077, BD-07 |  | POST /finance/bulk/preview → 200; POST /finance/bulk → 403 AUTH.CAPABILITY_REVOKED |
| P7AR-APPLICANT-TENANT-01 | PASS | applicants | SEC-07, SEC-11 |  | GET /applicants/uuid → 404 APPLICANT.NOT_FOUND; GET /applicants/uuid → 404 APPLICANT.NOT_FOUND; GET /applicants/uuid/financial → 404 APPLICANT.NOT_FOUND |
| P7AR-B4-PERMISSION-REVOKED-IN-TX-01 | PASS | rbac | B4, REV-081, D-07 |  | PATCH /roles/uuid → 200; PATCH /roles/uuid → 403 AUTH.CAPABILITY_REVOKED |
| P7AR-B4-PLATFORM-DOWNGRADE-IN-TX-01 | PASS | rbac | B4, REV-071 |  | PATCH /roles/uuid → 403 AUTH.PLATFORM_AUTHORITY_REVOKED |
| P7AR-B4-ROLE-CHANGED-IN-TX-01 | PASS | rbac | B4, REV-077 |  | PATCH /roles/uuid → 403 AUTH.CAPABILITY_REVOKED; PATCH /roles/uuid → 403 AUTH.TENANT_ACCESS_REVOKED |
| P7AR-B4-ROLE-ROW-ORDERING-01 | PASS | rbac | B4, REV-077 |  | POST /auth/login → 200; POST /finance/bulk/preview → 200; POST /finance/bulk → 403 AUTH.CAPABILITY_REVOKED |
| P7AR-B6-FOREIGN-TENANT-ID-01 | PASS | rbac | B6, BD-05 |  | GET /employees/E_B1 → 403 GENERIC.FORBIDDEN; GET /employees/E_A1 → 200 |
| P7AR-B6-FRONTEND-CONSISTENCY-01 | PASS | rbac | B6, BD-07 |  | GET /auth/me → 200; GET /logs?limit=1 → 200; GET /auth/me → 200 |
| P7AR-B6-MULTI-MEMBERSHIP-01 | PASS | rbac | B6, BD-05 |  | POST /auth/login → 200; POST /auth/switch-tenant → 200; GET /auth/me → 200 |
| P7AR-B6-PERMISSION-ONLY-01 | PASS | rbac | B6, BD-07 |  | POST /auth/login → 200; GET /document-procurements?ownerType=EMPLOYEE&ownerId=E_A1 → 403 DOCUMENT.ACTION_NOT_PERMITTED; GET /document-procurements?ownerType=EMPLOYEE&ownerId=E_A1 → 403 GENERIC.FORBIDDEN |
| P7AR-B6-PLATFORM-WITHOUT-GRANT-01 | PASS | rbac | B6, BD-07, BD-01 |  | GET /logs?limit=1 → 200; GET /logs?limit=1 → 403 GENERIC.FORBIDDEN |
| P7AR-B6-ROLE-ONLY-01 | PASS | rbac | B6, BD-07 |  | POST /auth/login → 200; GET /admin/tenant-audit/stats → 200; GET /admin/tenant-audit/stats → 403 GENERIC.FORBIDDEN |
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
| P7AR-R02-ADMIN-WITHOUT-GRANT-01 | PASS | attendance | R-02, BD-07 |  | POST /auth/login → 200; POST /attendance/locked-periods → 403 GENERIC.FORBIDDEN; POST /attendance/locked-periods → 403 GENERIC.FORBIDDEN |
| P7AR-R02-CREATE-NOT-LOCK-01 | PASS | attendance | R-02, BD-07 |  | POST /auth/login → 200; POST /attendance/locked-periods → 201; POST /attendance/locked-periods → 403 GENERIC.FORBIDDEN |
| P7AR-R02-ENFORCEMENT-01 | PASS | attendance | R-02, BD-41-B |  | POST /attendance/locked-periods → 201; POST /attendance → 400 ATTENDANCE.PERIOD_LOCKED; POST /attendance → 201 |
| P7AR-R02-EXPLICIT-ONLY-01 | PASS | attendance | R-02, D-02 |  |  |
| P7AR-R02-FOREIGN-LOCK-01 | PASS | attendance | R-02, SEC-35 |  | POST /auth/login → 200; POST /attendance/locked-periods → 201; GET /attendance/locked-periods → 200 |
| P7AR-R02-HR-FINANCE-WITH-LOCK-01 | PASS | attendance | R-02 |  | POST /attendance/locked-periods → 201; POST /attendance/locked-periods → 201; DELETE /attendance/locked-periods/uuid → 200 |
| P7AR-R02-REVOCATION-01 | PASS | attendance | R-02, B4 |  | POST /attendance/locked-periods → 403 GENERIC.FORBIDDEN; POST /attendance/locked-periods → 403 AUTH.CAPABILITY_REVOKED |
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
| P7AR-REV081-ROLE-ONLY-01 | PASS | rbac | REV-081 |  | GET /notifications/admin/role-defaults → 200; GET /notifications/admin/role-defaults → 403 GENERIC.FORBIDDEN |
| P7AR-REV081-TENANTLESS-PLATFORM-01 | PASS | rbac | REV-081, BD-45 |  | POST /auth/login → 200; PATCH /roles/uuid → 200; PATCH /roles/uuid → 403 GENERIC.FORBIDDEN |
| P7AR-REV081-TRUTH-TABLE-01 | PASS | rbac | REV-081, BD-01, BD-07 |  | POST /auth/login → 200; PATCH /roles/uuid → 200; PATCH /roles/uuid → 403 GENERIC.FORBIDDEN |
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
| PA-ACTION-BULK-DELETE-01 | PASS | applicants | SEC-11, SEC-17 |  | POST /auth/login → 200; POST /applicants/bulk-action → 201; POST /auth/login → 200 |
| PA-ACTION-BULK-MIXED-01 | PASS | applicants | SEC-07, SEC-11 |  | POST /applicants/bulk-action → 201 |
| PA-ACTION-GET-MUTATION-01 | PASS | compliance | SEC-11 |  | POST /auth/login → 200; GET /compliance/generate-alerts → 403 TENANT.ASSOCIATION_REQUIRED; POST /auth/login → 200 |
| PA-ACTION-POST-READ-01 | PASS | documents | SEC-11 |  | POST /auth/login → 200; POST /documents/bulk-download → 200 |
| PAY-LOCK-AUDIT-01 | PASS | attendance | SEC-35, SEC-30 |  | POST /attendance/locked-periods → 201; DELETE /attendance/locked-periods/uuid → 200 |
| PAY-LOCK-CONCURRENT-LOCKS-01 | PASS | attendance | SEC-35 |  | POST /attendance/locked-periods → 409 ATTENDANCE.PERIOD_ALREADY_LOCKED; POST /attendance/locked-periods → 409 ATTENDANCE.PERIOD_ALREADY_LOCKED; POST /attendance/locked-periods → 409 ATTENDANCE.PERIOD_ALREADY_LOCKED |
| PAY-LOCK-CONCURRENT-WRITES-01 | PASS | attendance | SEC-35 |  | POST /attendance → 201; POST /attendance → 201; POST /attendance → 201 |
| PAY-LOCK-CONFLICT-ROWS-01 | PASS | attendance | SEC-35 |  | GET /attendance/locked-periods → 200; POST /attendance → 400 ATTENDANCE.PERIOD_LOCKED; DELETE /attendance/locked-periods/uuid → 404 ATTENDANCE.LOCK_NOT_FOUND |
| PAY-LOCK-CROSS-BLOCK-01 | PASS | attendance | SEC-35 |  | POST /attendance/locked-periods → 201; POST /attendance/locked-periods → 404 EMPLOYEE.NOT_FOUND; POST /attendance → 201 |
| PAY-LOCK-CROSS-LIST-01 | PASS | attendance | SEC-35 |  | POST /attendance/locked-periods → 201; POST /auth/login → 200; GET /attendance/locked-periods → 200 |
| PAY-LOCK-CROSS-LOCK-01 | PASS | attendance | SEC-35 |  | POST /auth/login → 200; POST /attendance/locked-periods → 404 EMPLOYEE.NOT_FOUND; POST /attendance/locked-periods → 201 |
| PAY-LOCK-CROSS-UNLOCK-01 | PASS | attendance | SEC-35 |  | POST /attendance/locked-periods → 201; DELETE /attendance/locked-periods/uuid → 404 ATTENDANCE.LOCK_NOT_FOUND; DELETE /attendance/locked-periods/uuid → 404 ATTENDANCE.LOCK_NOT_FOUND |
| PAY-LOCK-DUPLICATE-01 | PASS | attendance | SEC-35 |  | POST /attendance/locked-periods → 201; POST /attendance/locked-periods → 409 ATTENDANCE.PERIOD_ALREADY_LOCKED; POST /attendance/locked-periods → 201 |
| PAY-LOCK-FINANCE-ROLE-01 | PASS | attendance | SEC-35 |  | POST /auth/login → 200; POST /attendance/locked-periods → 201; DELETE /attendance/locked-periods/uuid → 200 |
| PAY-LOCK-LEGACY-ROWS-01 | PASS | attendance | SEC-35, BD-41 |  | POST /attendance → 400 ATTENDANCE.PERIOD_LOCKED; GET /attendance/locked-periods → 200; GET /attendance/locked-periods → 200 |
| PAY-LOCK-LOOKUP-FAILURE-01 | PASS | attendance | SEC-35 |  | POST /attendance → 201; POST /attendance → 503 ATTENDANCE.LOCK_STATE_UNAVAILABLE; PATCH /attendance/uuid → 503 ATTENDANCE.LOCK_STATE_UNAVAILABLE |
| PAY-LOCK-MULTI-EMPLOYEE-01 | PASS | attendance | SEC-35, BD-41-A |  | POST /attendance/locked-periods → 201; POST /attendance/locked-periods → 201; POST /attendance/locked-periods → 201 |
| PAY-LOCK-OWN-PROTECT-01 | PASS | attendance | SEC-35 |  | POST /attendance → 201; POST /attendance/locked-periods → 201; POST /attendance → 400 ATTENDANCE.PERIOD_LOCKED |
| PAY-LOCK-PLATFORM-01 | PASS | attendance | SEC-35, BD-01 |  | POST /auth/login → 200; POST /attendance/locked-periods → 201; POST /attendance/locked-periods → 403 ATTENDANCE.LOCK_TENANT_REQUIRED |
| PAY-LOCK-REVOKED-RACE-01 | PASS | attendance | SEC-35, SEC-12 |  | POST /auth/login → 200; POST /attendance → 403 AUTH.TENANT_ACCESS_REVOKED; POST /attendance/locked-periods → 401 AUTH.TENANT_ACCESS_REVOKED |
| PAY-LOCK-TENANTLESS-01 | PASS | attendance | SEC-35, BD-45 |  | POST /auth/login → 200; GET /attendance/locked-periods → 403 TENANT.ASSOCIATION_REQUIRED; POST /attendance/locked-periods → 403 TENANT.ASSOCIATION_REQUIRED |
| PAY-LOCK-TENANTS-INDEPENDENT-01 | PASS | attendance | SEC-35, BD-41-A |  | POST /attendance/locked-periods → 201; POST /attendance/locked-periods → 201; POST /attendance/locked-periods → 201 |
| PN-CONC-DELETE-01 | PASS | profile-notes | SEC-19 |  | POST /profile-notes → 201; DELETE /profile-notes/uuid → 200; DELETE /profile-notes/uuid → 404 NOTE.NOT_FOUND |
| PN-CREATE-CROSS-01 | PASS | profile-notes | SEC-19 |  | POST /profile-notes → 404 NOTE.OWNER_NOT_FOUND |
| PN-DELETED-NOTE-01 | PASS | profile-notes | SEC-19 |  | POST /profile-notes → 201; POST /profile-notes/uuid/attachments → 201; DELETE /profile-notes/uuid → 200 |
| PN-LIST-CROSS-01 | PASS | profile-notes | SEC-19 |  | GET /profile-notes?ownerType=EMPLOYEE&ownerId=E_B1 → 404 NOTE.OWNER_NOT_FOUND |
| PN-LIST-SAME-01 | PASS | profile-notes | SEC-19 |  | GET /profile-notes?ownerType=EMPLOYEE&ownerId=E_A1 → 200 |
| PN-NULL-OWNER-01 | PASS | profile-notes | SEC-19 |  | GET /profile-notes?ownerType=EMPLOYEE&ownerId=E_NULL → 404 NOTE.OWNER_NOT_FOUND; POST /profile-notes → 404 NOTE.OWNER_NOT_FOUND; PATCH /profile-notes/PN_NULL → 404 NOTE.NOT_FOUND |
| PN-READONLY-ATTACH-01 | PASS | profile-notes | SEC-19 |  | POST /auth/login → 200; GET /profile-notes/attachments/PNA_C_A/file → 200; POST /profile-notes/PN_A1/attachments → 403 NOTE.ACTION_NOT_PERMITTED |
| PN-READONLY-NOTE-01 | PASS | profile-notes | SEC-19 |  | POST /auth/login → 200; GET /profile-notes?ownerType=EMPLOYEE&ownerId=E_A1 → 200; POST /profile-notes → 403 NOTE.ACTION_NOT_PERMITTED |
| PN-UPDATE-CROSS-01 | PASS | profile-notes | SEC-19 |  | PATCH /profile-notes/PN_B_V → 404 NOTE.NOT_FOUND; DELETE /profile-notes/PN_B_V → 404 NOTE.NOT_FOUND |
| PN-WRITE-SAME-01 | PASS | profile-notes | SEC-19 |  | POST /auth/login → 200; POST /profile-notes → 201; PATCH /profile-notes/uuid → 200 |
| RB-HARD-LIVE-01 | PASS | recycle-bin | SEC-24 |  | DELETE /recycle-bin/DOCUMENT/D_A_LIVE_HARD → 409 DOCUMENT.NOT_DELETED |
| RB-HARD-SAME-01 | PASS | recycle-bin | SEC-24 |  | DELETE /recycle-bin/DOCUMENT/D_A_RB_HARD → 200 |
| RB-LIST-CROSS-01 | PASS | recycle-bin | SEC-07 |  | GET /recycle-bin?entityType=DOCUMENT&limit=100 → 200 |
| RB-LIST-SAME-01 | PASS | recycle-bin | SEC-07 |  | GET /recycle-bin?entityType=DOCUMENT&limit=100 → 200 |
| RB-RELATED-CROSS-01 | PASS | recycle-bin | SEC-07 |  | GET /recycle-bin/DOCUMENT/D_B_DELETED/related → 404 GENERIC.NOT_FOUND; GET /recycle-bin/DOCUMENT/D_B_DELETED/preview-hard-delete → 404 GENERIC.NOT_FOUND; POST /auth/login → 200 |
| RB-RESTORE-CROSS-01 | PASS | recycle-bin | SEC-07 |  | POST /recycle-bin/DOCUMENT/D_B_RB_RESTORE/restore → 404 GENERIC.NOT_FOUND |
| RB-RESTORE-SAME-01 | PASS | recycle-bin | SEC-07, R-05 |  | POST /recycle-bin/DOCUMENT/D_A_RB_RESTORE/restore → 201 |
| RBAC-HR-LOGDELETE-01 | PASS | rbac | SEC-20 |  | DELETE /logs/AL_A1 → 403 GENERIC.FORBIDDEN |
| RBAC-READONLY-WRITE-01 | PASS | rbac | SEC-17 |  | PATCH /documents/D_A1 → 403 GENERIC.FORBIDDEN |
| RBAC-RECRUITER-DELETE-01 | PASS | rbac | SEC-17 |  | POST /auth/login → 200; DELETE /documents/D_A1 → 403 GENERIC.FORBIDDEN |
| REP-COUNT-CROSS-01 | PASS | reports | SEC-08 |  | POST /reports/preview → 201 |
| REP-EXPORT-CROSS-01 | PASS | reports | SEC-08 |  | POST /reports → 201; POST /reports/uuid/export → 201 |
| REP-FILTER-WIDEN-01 | PASS | reports | SEC-08 |  | POST /reports/preview → 201 |
| REP-JOIN-CROSS-01 | PASS | reports | SEC-08 |  | POST /reports/preview → 201 |
| REP-JOIN-SAME-01 | PASS | reports | SEC-08 |  | POST /auth/login → 200; POST /reports/preview → 201 |
| REP-PREVIEW-CROSS-01 | PASS | reports | SEC-08 |  | POST /reports/preview → 201 |
| REP-PREVIEW-SAME-01 | PASS | reports | SEC-08 |  | POST /reports/preview → 201 |
| REP-RUN-CROSS-DATA-01 | PASS | reports | SEC-08 |  | POST /reports/uuid/run → 201 |
| REP-RUN-IDOR-01 | PASS | reports | SEC-08 |  | POST /auth/login → 200; POST /reports → 201; POST /reports/uuid/run → 404 REPORT.NOT_FOUND |
| REP-RUN-SAME-01 | PASS | reports | SEC-08 |  | POST /auth/login → 200; POST /reports → 201; POST /reports/uuid/run → 201 |
| REP-TENANT-CONFLICT-01 | PASS | reports | REV-045, SEC-08 |  | POST /auth/login → 200; POST /reports/preview → 201; POST /auth/login → 200 |
| REP-TENANT-CONFLICT-02 | PASS | reports | REV-045, SEC-08 |  | POST /reports/preview → 201; POST /reports/preview → 201; POST /reports/preview → 201 |
| REP-TENANT-CONFLICT-03 | PASS | reports | REV-045 |  |  |
| REV034-CONCURRENT-LIMIT-01 | PASS | documents | SEC-15 | accepted 30, limited 8, other 0; rows 30; objects 30 | POST /applicants/public/submit → 201; POST /documents/public/upload → 201; POST /documents/public/upload → 201 |
| REV034-CONTENT-TYPE-01 | PASS | documents | SEC-15 |  | POST /applicants/public/submit → 201; POST /documents/public/upload → 400 DOCUMENT.CONTENT_TYPE_MISMATCH; POST /documents/public/upload → 400 DOCUMENT.CONTENT_TYPE_MISMATCH |
| REV034-LIFECYCLE-01 | PASS | documents | SEC-15 |  | POST /applicants/public/submit → 201; POST /documents/public/upload → 201; POST /documents/public/upload → 404 DOCUMENT.ENTITY_NOT_FOUND |
| REV034-PHOTO-ONCE-01 | PASS | documents | SEC-15 | winners 1, conflicts 4, objects 1 | POST /applicants/public/submit → 201; POST /documents/public/upload → 201; POST /documents/public/upload → 409 DOCUMENT.PUBLIC_PHOTO_ALREADY_SET |
| REV040-AUDIT-NESTED-01 | PASS | logs | SEC-16, SEC-30 |  | POST /auth/login → 200; GET /logs?limit=200&action=SECFIX_REV040 → 200 |
| REV040-FREE-TEXT-01 | PASS | profile-notes | SEC-16 |  | POST /auth/login → 200; POST /profile-notes → 201; GET /profile-notes?ownerType=EMPLOYEE&ownerId=E_A1 → 200 |
| REV040-LOGO-VALIDATED-01 | PASS | agencies | SEC-16 |  | GET /agencies/AG_A1 → 200; GET /agencies/AG_A1 → 200 |
| REV040-UNKNOWN-HOST-01 | PASS | documents | SEC-16 |  | GET /documents/D_A1 → 200 |
| REV042-APPROVAL-AFTER-CLOSE-01 | PASS | workflows | SEC-33 |  | POST /auth/login → 200; POST /workflows/progress/ASG_CC_CLOSE_P1/approve → 409 WORKFLOW.PROGRESS_NOT_OPEN |
| REV042-CONFIG-CHANGE-01 | PASS | workflows | SEC-33, SEC-34 |  | POST /workflows/progress/ASG_CC_CFG_P1/approve → 403 WORKFLOW.NOT_AN_APPROVER; POST /workflows/progress/ASG_CC_CFG_P1/approve → 201; POST /workflows/assignments/ASG_CC_CFG/advance → 403 WORKFLOW.APPROVAL_PENDING |
| REV042-DUPLICATE-DECISIONS-01 | PASS | workflows | SEC-33 |  | POST /workflows/progress/ASG_CC_DUP_P1/approve → 201; POST /workflows/progress/ASG_CC_DUP_P1/approve → 201; POST /workflows/progress/ASG_CC_DUP_P1/approve → 201 |
| REV042-REVOKE-VS-ADVANCE-01 | PASS | workflows | SEC-33 |  | POST /workflows/progress/ASG_CC_REVOKE_P1/approve → 201; POST /workflows/progress/ASG_CC_REVOKE_P1/approve → 201; POST /workflows/assignments/ASG_CC_REVOKE/advance → 403 WORKFLOW.APPROVAL_PENDING |
| SET-JOBTYPE-MASS-01 | PASS | settings | SEC-21 |  | POST /auth/login → 200; PATCH /settings/job-types/uuid → 200 |
| VISA-MASS-REPARENT-01 | PASS | workflow | SEC-21 |  | PATCH /workflow/visas/uuid → 200 |
| WF-ADVANCE-CROSS-01 | PASS | workflow | SEC-09 |  | POST /workflows/assignments/ASG_B_FREE/advance → 404 WORKFLOW.ASSIGNMENT_NOT_FOUND |
| WF-ADVANCE-NOOP-01 | PASS | workflow | SEC-33 |  | POST /workflows/assignments/ASG_A_RACE/advance → 409 WORKFLOW.ALREADY_AT_STAGE |
| WF-ADVANCE-SAME-01 | PASS | workflow | SEC-09 |  | POST /workflows/assignments/ASG_A_FREE/advance → 201 |
| WF-APPROVAL-BYPASS-COMPLETE-01 | PASS | workflow | SEC-33 |  | PATCH /workflows/progress/ASG_A_BYP_P1 → 403 WORKFLOW.APPROVAL_PENDING |
| WF-APPROVAL-GATE-ADVANCE-01 | PASS | workflow | SEC-09 | HTTP 403 WORKFLOW.APPROVAL_PENDING | POST /workflows/assignments/ASG_A2/advance → 403 WORKFLOW.APPROVAL_PENDING |
| WF-APPROVE-CROSS-01 | PASS | workflow | SEC-09, SEC-28 | refusal reason: HTTP 404 WORKFLOW.PROGRESS_NOT_FOUND (approver check, not a tenant check) | POST /workflows/progress/ASG_B_P1/approve → 404 WORKFLOW.PROGRESS_NOT_FOUND |
| WF-APPROVE-NONAPPROVER-01 | PASS | workflow | SEC-09 | HTTP 403 WORKFLOW.NOT_AN_APPROVER | POST /auth/login → 200; POST /workflows/progress/ASG_A_BYP_P1/approve → 403 WORKFLOW.NOT_AN_APPROVER |
| WF-APPROVE-SAME-01 | PASS | workflow | SEC-09 |  | POST /auth/login → 200; POST /workflows/progress/ASG_A_APR_P1/approve → 201; POST /workflows/assignments/ASG_A_APR/advance → 201 |
| WF-APPROVE-XTENANT-CONFIGURED-01 | PASS | workflow | SEC-28 |  | POST /workflows/progress/ASG_B_XA_P1/approve → 404 WORKFLOW.PROGRESS_NOT_FOUND |
| WF-APPROVE-XTENANT-GATE-01 | PASS | workflow | SEC-28 | no foreign approval exists (previous test secure): nothing can satisfy the gate |  |
| WF-APPROVER-CONFIG-FOREIGN-01 | PASS | workflow | SEC-34 |  | POST /auth/login → 200; PATCH /workflows/stages/WF_B_XA_S2 → 400 WORKFLOW.USER_NOT_TENANT_MEMBER |
| WF-ASSIGN-CROSS-01 | PASS | workflow | SEC-09 |  | POST /workflows/assign → 404 APPLICANT.NOT_FOUND |
| WF-ASSIGN-DEL-CROSS-01 | PASS | workflow | SEC-09 |  | DELETE /workflows/candidate/AP_B_CAND2/assignments/ASG_B2 → 404 WORKFLOW.ASSIGNMENT_NOT_FOUND |
| WF-ASSIGN-SAME-01 | PASS | workflow | SEC-09 |  | POST /workflows/assign → 201 |
| WF-ASSIGN-STAMP-01 | PASS | workflow | SEC-09 |  |  |
| WF-BOARD-SAME-01 | PASS | workflow | SEC-09 |  | GET /workflows/WF_A/board → 200 |
| WF-BYID-CROSS-01 | PASS | workflow | SEC-09 | GET /workflows/WF_B: HTTP 404; GET /workflows/WF_B/board: HTTP 404; GET /workflows/WF_B/candidates: HTTP 404; GET /workflows/WF_B/stats: HTTP 404 | GET /workflows/WF_B → 404 WORKFLOW.NOT_FOUND; GET /workflows/WF_B/board → 404 WORKFLOW.NOT_FOUND; GET /workflows/WF_B/candidates → 404 WORKFLOW.NOT_FOUND |
| WF-CAND-ASSIGN-CROSS-01 | PASS | workflow | SEC-09 |  | GET /workflows/candidate/AP_B_CAND/assignments → 200 |
| WF-CONC-ADVANCE-01 | PASS | workflow | SEC-09, SEC-33 | responses: 1 accepted, 7 ALREADY_AT_STAGE; progress rows 2; open 1 | POST /workflows/assignments/ASG_A_RACE/advance → 409 WORKFLOW.ALREADY_AT_STAGE; POST /workflows/assignments/ASG_A_RACE/advance → 409 WORKFLOW.ALREADY_AT_STAGE; POST /workflows/assignments/ASG_A_RACE/advance → 409 WORKFLO |
| WF-CONC-ASSIGN-01 | PASS | workflow | SEC-09, SEC-28 | responses: 1 accepted, 7 ALREADY_ASSIGNED, other: none; rows 1; progress 1 | POST /workflows/assign → 409 WORKFLOW.ALREADY_ASSIGNED; POST /workflows/assign → 409 WORKFLOW.ALREADY_ASSIGNED; POST /workflows/assign → 409 WORKFLOW.ALREADY_ASSIGNED |
| WF-EMP-APPROVE-CROSS-01 | PASS | workflow | SEC-09 |  | POST /workflows/employee/E_B1/stages/WF_B_S1/approve → 404 WORKFLOW.ASSIGNMENT_NOT_FOUND |
| WF-EMP-READ-CROSS-01 | PASS | workflow | SEC-09 |  | GET /workflows/employee/E_B1/assignments → 200 |
| WF-EMP-READ-SAME-01 | PASS | workflow | SEC-09 |  | GET /workflows/employee/E_A1/assignments → 200 |
| WF-EMP-REMOVE-CROSS-01 | PASS | workflow | SEC-09 |  | DELETE /workflows/employee/E_B2/assignments/WF_B → 404 WORKFLOW.ASSIGNMENT_NOT_FOUND |
| WF-FLAG-CROSS-01 | PASS | workflow | SEC-09 |  | PATCH /workflows/progress/ASG_B_P1/flag → 404 WORKFLOW.PROGRESS_NOT_FOUND |
| WF-GLOBAL-READONLY-01 | PASS | workflow | SEC-09 | PATCH 403 WORKFLOW.GLOBAL_TEMPLATE_READ_ONLY; POST stage 403; archive 403 | POST /auth/login → 200; GET /workflows → 200; PATCH /workflows/WF_GLOBAL → 403 WORKFLOW.GLOBAL_TEMPLATE_READ_ONLY |
| WF-GLOBAL-SHARED-CROSS-01 | PASS | workflow | SEC-09 |  | GET /workflows/WF_GLOBAL/board → 200; GET /workflows/WF_GLOBAL/candidates → 200; GET /workflows/stages/WF_GLOBAL_S1/details → 200 |
| WF-INCONSISTENCY-REPORT-01 | PASS | workflow | SEC-28, SEC-34 |  |  |
| WF-LEGACY-OVERVIEW-CROSS-01 | PASS | workflow | SEC-09 |  | GET /workflow/overview → 200 |
| WF-LEGACY-PEOPLE-CROSS-01 | PASS | workflow | SEC-09 |  | GET /workflow/stages/ST_SECFIX/people → 200 |
| WF-LEGACY-PEOPLE-SAME-01 | PASS | workflow | SEC-09 |  | GET /workflow/stages/ST_SECFIX/people → 200 |
| WF-LEGACY-TIMELINE-CROSS-01 | PASS | workflow | SEC-09 |  | GET /workflow/timeline/E_B1 → 404 EMPLOYEE.NOT_FOUND |
| WF-LIST-CROSS-01 | PASS | workflow | SEC-09 |  | GET /workflows → 200 |
| WF-LIST-SAME-01 | PASS | workflow | SEC-09 |  | POST /auth/login → 200; GET /workflows → 200 |
| WF-MASS-TENANT-01 | PASS | workflow | SEC-21 |  | PATCH /workflows/WF_A_FREE → 200 |
| WF-MISMATCH-FAILS-CLOSED-01 | PASS | workflow | SEC-28 | U_A_HR: 404; U_B_HR: 404 | PATCH /workflows/progress/ASG_MIX_TA_ON_WFB_P1/flag → 404 WORKFLOW.PROGRESS_NOT_FOUND; POST /auth/login → 200; PATCH /workflows/progress/ASG_MIX_TA_ON_WFB_P1/flag → 404 WORKFLOW.PROGRESS_NOT_FOUND |
| WF-MISMATCH-READ-01 | PASS | workflow | SEC-28 |  | GET /workflows/WF_B/candidates → 200 |
| WF-NO-LOCATORS-01 | PASS | workflow | SEC-16 |  | GET /workflows/WF_A/board → 200; GET /workflows/WF_A/candidates → 200; GET /workflows/stages/WF_A_S1/details → 200 |
| WF-NOTE-ADD-CROSS-01 | PASS | workflow | SEC-09 |  | POST /workflows/progress/ASG_B_P1/notes → 404 WORKFLOW.PROGRESS_NOT_FOUND |
| WF-NOTE-ADD-SAME-01 | PASS | workflow | SEC-09 |  | POST /workflows/progress/ASG_A_P1/notes → 201 |
| WF-NOTE-DEL-CROSS-01 | PASS | workflow | SEC-09 |  | DELETE /workflows/notes/ASG_B_N2 → 404 WORKFLOW.NOTE_NOT_FOUND |
| WF-NOTE-DELETED-HIDDEN-01 | PASS | workflow | SEC-09 |  | GET /workflows/candidate/AP_A_CAND/assignments → 200; GET /workflows/candidate/AP_A_CAND/assignments → 200; GET /workflows/stages/WF_A_S1/details → 200 |
| WF-PICKER-FOREIGN-WF-01 | PASS | workflow | SEC-09 |  | GET /workflows/unassigned-candidates?search=Secfixson&workflowId=WF_B → 404 WORKFLOW.NOT_FOUND |
| WF-PICKER-SAME-01 | PASS | workflow | SEC-09 |  | GET /workflows/unassigned-candidates?search=Secfixson → 200 |
| WF-PICKER-SEARCH-CROSS-01 | PASS | workflow | SEC-09 |  | GET /workflows/unassigned-candidates → 200; GET /workflows/unassigned-candidates?search=Secfixson → 200; GET /workflows/unassigned-candidates?search=Secfixson&workflowId=WF_A → 200 |
| WF-PICKER-SYSADMIN-01 | PASS | workflow | SEC-09, SEC-11 |  | GET /workflows/unassigned-candidates?search=Secfixson → 200 |
| WF-PROGRESS-PATCH-CROSS-01 | PASS | workflow | SEC-09, SEC-28 |  | PATCH /workflows/progress/ASG_B_FREE_P1 → 404 WORKFLOW.PROGRESS_NOT_FOUND |
| WF-PROGRESS-SKIP-GATE-01 | PASS | workflow | SEC-33, BD-31 | HTTP 409 WORKFLOW.STAGE_SKIP_NOT_ALLOWED | POST /auth/login → 200; PATCH /workflows/progress/ASG_A_BYP_P1 → 409 WORKFLOW.STAGE_SKIP_NOT_ALLOWED |
| WF-PROGRESS-STATUS-INVALID-01 | PASS | workflow | SEC-09, SEC-33 |  | PATCH /workflows/progress/ASG_A_P1 → 400 WORKFLOW.INVALID_PROGRESS_STATUS |
| WF-REORDER-CROSS-01 | PASS | workflow | SEC-09 |  | PATCH /workflows/WF_A/stages/reorder → 400 WORKFLOW.STAGE_NOT_IN_WORKFLOW |
| WF-STAGE-DETAILS-CROSS-01 | PASS | workflow | SEC-09 |  | GET /workflows/stages/WF_B_S1/details → 404 WORKFLOW.STAGE_NOT_FOUND |
| WF-STAGE-UPDATE-CROSS-01 | PASS | workflow | SEC-09 |  | PATCH /workflows/stages/WF_B_S1 → 404 WORKFLOW.NOT_FOUND |
| WF-UPDATE-CROSS-01 | PASS | workflow | SEC-09 |  | PATCH /workflows/WF_B → 404 WORKFLOW.NOT_FOUND |
| WP-MASS-REPARENT-01 | PASS | workflow | SEC-21 |  | PATCH /workflow/work-permits/uuid → 200 |
