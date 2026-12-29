| Id | Outcome | Area | SEC / decision | Invariant / observation | Key requests |
|---|---|---|---|---|---|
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
