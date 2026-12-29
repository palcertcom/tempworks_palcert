# Phase 2.61 — pipeline isolation

**12/12 PASS**

- PASS — 1. tenant A getWorkflowCandidates returns only tenant A (stamped A or owner-derived A) — count=2 notA=0
- PASS — 2. tenant A excludes tenant B candidates — B excluded
- PASS — 3. NULL-stamped assignment of a tenant-A candidate: visible to A (owner-derived), never to B — A.seesNull=true B.seesNull=false
- PASS — 4. tenant B getWorkflowCandidates returns only tenant B — count=1
- PASS — 5. tenant A getWorkflowStats counts only tenant A (incl. owner-derived NULL-stamped row) — active=3 completed=1
- PASS — 6. tenant B getWorkflowStats counts only tenant B — active=2 completed=0
- PASS — 7. tenant A board view counts only tenant A subjects in columns — totalCount=1
- PASS — 8. concurrent ALS frames stay isolated for getWorkflowCandidates — A=2 B=1
- PASS — 9. allow-list "nothing" ⇒ policy still isolates (no principal: 0 rows; tenant A principal: B hidden, own NULL-stamped row visible) — noPrincipal=0 A=2 B=false NULL=true notA=0
- PASS — 10. workflow CONFIG (getWorkflow) remains global — tenant A sees the global workflow id — id=00000000
- PASS — 11. mutation paths still flow through pilot.prisma (createWorkflow present) — createWorkflow present
- PASS — 12. audit emission routes through TenantAuditLogService (Phase 2.62) — helper=true noRawCreate=true
