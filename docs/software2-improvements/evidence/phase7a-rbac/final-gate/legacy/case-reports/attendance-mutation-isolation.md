# Phase 2.48 — attendance mutation isolation

**17/17 PASS**

- PASS — 1. pilot off: no caller refused (nothing written); tenant A create stamped with owner tenant A — noCaller=403:ATTENDANCE.CALLER_REQUIRED written=0; id=0d4cf1e1 tenantId=e56c5207
- PASS — 2. pilot A create stamps tenantId = A — tenantId=e56c5207
- PASS — 3. pilot A create for tenant B employee raises NotFound — tenantA=404:EMPLOYEE.NOT_FOUND noCaller=403:ATTENDANCE.CALLER_REQUIRED
- PASS — 4. rejected create produces no row — count=0
- PASS — 5. tenant A update on tenant A row succeeds — status=ABSENT
- PASS — 6. tenant A update on tenant B row rejected — tenantA=404:NotFoundException noCaller=404:NotFoundException
- PASS — 7. tenant B row unchanged after rejected update — status=PRESENT
- PASS — 8. tenant A delete on tenant A row succeeds — Attendance record deleted
- PASS — 9. tenant A delete on tenant B row rejected — tenantA=404:NotFoundException noCaller=404:NotFoundException
- PASS — 10. tenant B row unchanged after rejected delete — count=1
- PASS — 11. bulkApply tenant A creates rows tagged tenant A — created=2 tagged=2
- PASS — 12. bulkApply tenant B emp rejected; no rows — tenantA=404:EMPLOYEE.NOT_FOUND noCaller=403:ATTENDANCE.CALLER_REQUIRED count=0
- PASS — 13. NULL-tenant legacy row not mutated under pilot — tenantA=404:NotFoundException noCaller=404:NotFoundException status=PRESENT tenantId=null
- PASS — 14. concurrent ALS frames stamp correct tenantId — A=e56c5207 B=2963fe5b
- PASS — 15. audit row tenant A mutation carries tenantId=A (audit pilot ON) — tenantId=e56c5207
- PASS — 16. rejected tenant B mutation does not emit audit row — tenantA=404:NotFoundException noCaller=404:NotFoundException before=0 after=0
- PASS — 17. exportExcel under tenant A refuses tenant B employee — BadRequest
