# Phase 2.63 — workflow config tenant-scope isolation

**19/19 PASS**

- PASS — 1. pilot off: no principal refused (MUTATION_TENANT_REQUIRED, no row); tenant A principal stamps A; platform w/o tenant ⇒ tenantId=null (existing semantics, BD-06 pending) — noPrincipal=MUTATION_TENANT_REQUIRED rows=0 A.tenantId=e56c5207 platform.tenantId=null
- PASS — 2. pilot A: createWorkflow stamps tenantId=A — tenantId=e56c5207
- PASS — 3. pilot A: createWorkflow(isDefault=true) flips ONLY own-tenant defaults — A.isDefault=false B.isDefault=true new=true
- PASS — 4. listWorkflows pilot A: own + NULL-global only (no B rows) — A=true B=false global=true
- PASS — 5. listWorkflows pilot B: own + NULL-global only (no A rows) — A=false B=true global=true
- PASS — 6. getWorkflow pilot A: own workflow visible — id=00000000
- PASS — 7. getWorkflow pilot A: NULL-global template visible — id=00000000
- PASS — 8. getWorkflow pilot A: tenant B workflow → NotFound — NotFound
- PASS — 9. updateWorkflow pilot A: NULL-global template refused (403 GLOBAL_TEMPLATE_READ_ONLY; was NotFound) and untouched — GLOBAL_TEMPLATE_READ_ONLY untouched=true
- PASS — 10. updateWorkflow pilot A: tenant B workflow → NotFound — NotFound
- PASS — 11. updateWorkflow pilot A: own workflow → success — description=owned-update
- PASS — 12. deleteWorkflow pilot A: NULL-global → 403 GLOBAL_TEMPLATE_READ_ONLY (was NotFound), untouched — GLOBAL_TEMPLATE_READ_ONLY untouched=true
- PASS — 13. archiveWorkflow pilot A: tenant B → NotFound — NotFound
- PASS — 14. addStage pilot A: tenant B parent → NotFound + no row inserted — threw=true before=1 after=1
- PASS — 15. updateStage pilot A: stage in NULL-global → 403 GLOBAL_TEMPLATE_READ_ONLY (was NotFound), template untouched — GLOBAL_TEMPLATE_READ_ONLY untouched=true
- PASS — 16. deleteStage pilot A: stage in NULL-global → 403 GLOBAL_TEMPLATE_READ_ONLY (was NotFound), template untouched — GLOBAL_TEMPLATE_READ_ONLY untouched=true
- PASS — 17. addAccessUser pilot A: tenant B parent → NotFound — NotFound
- PASS — 18. concurrent ALS frames remain isolated for updateWorkflow — A.blocked=true B.blocked=true
- PASS — 19. source-level: helpers defined + wired into update/archive/delete/stage routes + createWorkflow stamps the mutation tenant (was: tenantData()) — readWhere=true mutWhere=true mutOrFail=true gated=true createStamped=true (spread=true fromMutationTenant=true requireMutationTenant=true)
