import { Actor, Tx, actor } from './access';
import { pilotLayout, terminations } from './pilot-layout';
import { catalog, exact, Fields, person, str } from './options';
import { checkTransition } from './scheduling';

// Only return choices that the authenticated user can act on. The write
// checks ownership, active status and any role override again.
export async function fileChoices(tx: Tx, u: Actor, d: Fields) {
  exact(d, 'employee');
  const id = str(d.employee);
  await person(tx, u, 'EMPLOYEE', id, 'update');
  await actor(tx, u, 'documents:read');
  return tx.$queryRaw`SELECT d.id,d.name,t.name AS type FROM documents d JOIN document_types t ON t.id=d."documentTypeId"
 WHERE d."tenantId"=${u.tenantId} AND d."entityId"=${id} AND d."entityType"='EMPLOYEE' AND d."deletedAt" IS NULL AND d."archivedAt" IS NULL AND d.status='VERIFIED'
 AND NOT EXISTS(SELECT 1 FROM document_type_permissions p WHERE p."documentTypeId"=t.id AND p."roleId"=${u.roleId} AND (NOT p."canView" OR NOT p."canEdit"))
 AND (NOT ${pilotLayout(tx)} OR lower(t.name) IN ('employment contract','work contract','contract termination','termination letter'))
 AND NOT EXISTS(SELECT 1 FROM ao_contract_files a WHERE a.document=d.id)
 AND NOT EXISTS(SELECT 1 FROM employment_contracts c WHERE c."documentId"=d.id)
 AND NOT EXISTS(SELECT 1 FROM ${terminations(tx)} l WHERE l."documentId"=d.id AND l."unlinkedAt" IS NULL)
 ORDER BY d.name,d.id`;
}
export async function requests(tx: Tx, u: Actor, d: Fields) {
  exact(d, 'ownerType ownerId');
  const kind = str(d.ownerType),
    id = str(d.ownerId);
  await person(tx, u, kind, id, 'update');
  await actor(tx, u, 'documents:read');
  const rows = await tx.$queryRaw<
    any[]
  >`SELECT t.id,t.name,r.status FROM document_types t LEFT JOIN document_procurements r
 ON r."documentTypeId"=t.id AND r."ownerType"=${kind}::"EntityType" AND r."ownerId"=${id}
 WHERE t."deletedAt" IS NULL AND t."isActive" AND (r.id IS NULL OR r."tenantId"=${u.tenantId})
 AND NOT EXISTS(SELECT 1 FROM document_type_permissions p WHERE p."documentTypeId"=t.id AND p."roleId"=${u.roleId} AND (NOT p."canView" OR NOT p."canEdit"))
 ORDER BY t.name,t.id`;
  return rows.map((row) => ({
    ...row,
    next: ['REQUESTED', 'APPLIED', 'IN_PROGRESS', 'RECEIVED', 'CANCELLED'].filter((k) => {
      try {
        checkTransition(row.status ?? undefined, k);
        return true;
      } catch {
        return false;
      }
    }),
  }));
}
export async function visitTypes(tx: Tx, u: Actor, d: Fields) {
  exact(d, 'applicant');
  await person(tx, u, 'APPLICANT', str(d.applicant), 'update');
  return (await catalog(tx, u)).filter((x) => x.active && x.kind === 'APPOINTMENT');
}
export async function cycles(tx: Tx, u: Actor, d: Fields) {
  exact(d, 'applicant');
  const id = str(d.applicant);
  await person(tx, u, 'APPLICANT', id, 'update');
  return tx.$queryRaw`SELECT DISTINCT a.id AS assignment, w.name AS workflow, last.id AS previous,s.id AS target,s.name
 FROM candidate_workflow_assignments a JOIN workflows w ON w.id=a."workflowId" AND w."tenantId"=a."tenantId" AND w."deletedAt" IS NULL
 JOIN LATERAL (SELECT p.id, p."stageId",p.status FROM candidate_stage_progress p WHERE p."assignmentId"=a.id AND
 ((a.status='ACTIVE' AND p.status IN ('ACTIVE','IN_PROGRESS')) OR a.status='COMPLETED') ORDER BY p."enteredAt" DESC,p.id LIMIT 1) last ON TRUE
 JOIN workflow_stages now ON now.id=last."stageId" AND now."workflowId"=w.id AND (now."tenantId"=w."tenantId" OR (${pilotLayout(tx)} AND now."tenantId" IS NULL))
 JOIN candidate_stage_progress older ON older."assignmentId"=a.id AND older.status='COMPLETED'
 JOIN workflow_stages s ON s.id=older."stageId" AND (s."tenantId"=w."tenantId" OR (${pilotLayout(tx)} AND s."tenantId" IS NULL)) AND s."workflowId"=w.id AND s."isActive"
 WHERE a."candidateId"=${id} AND a."tenantId"=${u.tenantId} AND (s."order"<now."order" OR (a.status='COMPLETED' AND s."order"=now."order"))
 ORDER BY workflow,s.name`;
}

// Company-level reconciliation counts. A record is in scope only by its
// own explicit tenant. Never disclose the conflicting owner or file name.
export async function review(tx: Tx, u: Actor, d: Fields) {
  exact(d, '');
  await actor(tx, u, 'documents:read');
  await actor(tx, u, 'workflow:read');
  const [counts] = await tx.$queryRaw<any[]>`SELECT
 (SELECT count(*)::int FROM candidate_workflow_assignments x
 LEFT JOIN applicants p ON p.id=x."candidateId"
 LEFT JOIN workflows w ON w.id=x."workflowId"
 LEFT JOIN agencies ag ON ag.id=p."agencyId"
 WHERE x."tenantId"=${u.tenantId} AND
 (p."tenantId" IS DISTINCT FROM x."tenantId" OR w."tenantId" IS DISTINCT FROM x."tenantId"
 OR (p."agencyId" IS NOT NULL AND ag."tenantId" IS DISTINCT FROM x."tenantId"))) AS workflow,
 (SELECT count(*)::int FROM documents d
 LEFT JOIN (SELECT id,'EMPLOYEE' kind,"tenantId","agencyId" FROM employees
 UNION ALL SELECT id,'APPLICANT',"tenantId","agencyId" FROM applicants) p
 ON d."entityId"=p.id AND d."entityType"::text=p.kind
 LEFT JOIN agencies ag ON ag.id=p."agencyId"
 WHERE d."tenantId"=${u.tenantId} AND d."entityType" IN ('EMPLOYEE','APPLICANT')
 AND NOT EXISTS(SELECT 1 FROM document_type_permissions k WHERE k."documentTypeId"=d."documentTypeId" AND k."roleId"=${u.roleId} AND NOT k."canView")
 AND (p."tenantId" IS DISTINCT FROM d."tenantId" OR (p."agencyId" IS NOT NULL AND ag."tenantId" IS DISTINCT FROM d."tenantId"))) AS documents`;
  return counts;
}
