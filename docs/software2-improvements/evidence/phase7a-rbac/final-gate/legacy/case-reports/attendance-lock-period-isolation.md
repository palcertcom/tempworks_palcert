# Phase 2.49 — attendance lock-period isolation

**14/14 PASS**

- PASS — 1. caller-less lockPeriod refused; no NULL-tenant row written — refusal=403:ATTENDANCE.CALLER_REQUIRED nullTenantRows=0
- PASS — 0. R-02: lock-role user without explicit attendance:lock is refused; nothing written — role=HR Manager refusal=403:AUTH.CAPABILITY_REVOKED rows=0
- PASS — 2. tenant A lockPeriod stamps tenantId = A — tenantId=e56c5207
- PASS — 3. tenant B lockPeriod for SAME (year, month) succeeds — idA=9c248866 idB=c224c0ae
- PASS — 4. tenant A listLockedPeriods returns only A rows — count=1 hasA=true
- PASS — 5. tenant B listLockedPeriods returns only B rows — count=1 hasB=true
- PASS — 6. tenant A unlock on tenant B row rejected; B row intact — threw=true refusal=404:ATTENDANCE.LOCK_NOT_FOUND count=1
- PASS — 7. tenant B lock (Y,9) does NOT block tenant A mutation in (Y,9) — id=aa7aa76d
- PASS — 8. tenant A employee lock (same month as A tenant-wide lock) blocks tenant A mutation — BadRequest (locked) refusal=400:Payroll period 2099-11 is locked written=0; tenant B's tenant-wide lock blocks tenant B's employee in (Y, 9) (BD-41-B; the same rule is asserted for (Y, M) in case 11)=true
- PASS — 9. tenant A lock (Y,M) does NOT block tenant B mutation in (Y,10) — id=5d94f75a
- PASS — 10. NULL-tenant global lock does NOT block tenant A pilot mutation — id=ece682ee
- PASS — 11. concurrent ALS frames: lock checks isolated — A(Y,M)=true B(Y,M)=true A(Y,9 only B locked)=false B(Y,10 only A context)=false
- PASS — 12. unique constraint permits SAME (year, month) across tenants — idA=9c248866 idB=c224c0ae
- PASS — 13. duplicate (tenantId, year, month) on same tenant rejected — refused (409:ATTENDANCE.PERIOD_ALREADY_LOCKED)
