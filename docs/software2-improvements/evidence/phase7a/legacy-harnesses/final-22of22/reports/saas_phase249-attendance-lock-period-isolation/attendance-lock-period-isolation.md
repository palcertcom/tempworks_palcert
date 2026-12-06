# Phase 2.49 — attendance lock-period isolation

**13/13 PASS**

- PASS — 1. caller-less lockPeriod refused; no NULL-tenant row written — refusal=403:ATTENDANCE.CALLER_REQUIRED nullTenantRows=0
- PASS — 2. tenant A lockPeriod stamps tenantId = A — tenantId=e56c5207
- PASS — 3. tenant B lockPeriod for SAME (year, month) succeeds — idA=04e8d34f idB=035aaa47
- PASS — 4. tenant A listLockedPeriods returns only A rows — count=1 hasA=true
- PASS — 5. tenant B listLockedPeriods returns only B rows — count=1 hasB=true
- PASS — 6. tenant A unlock on tenant B row rejected; B row intact — threw=true count=1
- PASS — 7. tenant B lock (Y,9) does NOT block tenant A mutation in (Y,9) — id=96f7014c
- PASS — 8. tenant A employee lock (same month as A tenant-wide lock) blocks tenant A mutation — BadRequest (locked) refusal=400:Payroll period 2099-11 is locked written=0; tenant B's tenant-wide lock blocks tenant B's employee in (Y, 9) (BD-41-B; the same rule is asserted for (Y, M) in case 11)=true
- PASS — 9. tenant A lock (Y,M) does NOT block tenant B mutation in (Y,10) — id=d53b39a3
- PASS — 10. NULL-tenant global lock does NOT block tenant A pilot mutation — id=2ce84a15
- PASS — 11. concurrent ALS frames: lock checks isolated — A(Y,M)=true B(Y,M)=true A(Y,9 only B locked)=false B(Y,10 only A context)=false
- PASS — 12. unique constraint permits SAME (year, month) across tenants — idA=04e8d34f idB=035aaa47
- PASS — 13. duplicate (tenantId, year, month) on same tenant rejected — refused (already locked)
