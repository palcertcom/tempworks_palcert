/**
 * Phase 1.1-B — the supported way for DB harness scripts to call the
 * document-related services (documents, compliance, recycle bin, employee
 * document views, contracts), which since Phase 1.1-B REQUIRE an explicit
 * caller and never authorise an omitted one.
 *
 * It builds the principal with the SAME function the HTTP controllers use
 * (documentPrincipal), so the central document policy is exercised exactly
 * as for a request:
 *   • inside an ALS tenant frame — a tenant user whose selected tenant is
 *     the frame's tenant (what a real session switched to that tenant is);
 *   • outside any frame — a platform principal (PlatformAdmin) with no
 *     tenant selected: since Phase 1.1-B the only principal that sees every
 *     tenant. Harness cases named "legacy / pilot OFF union" use this.
 * Evaluate it at the call site, inside the frame callback. Test-only.
 */
import { documentPrincipal, DocumentPrincipal } from '../../src/documents/document-access.policy';
import { TenantContext } from '../../src/saas/context/als';

const HARNESS_USER_ID = '00000000-0000-4000-8000-0000000ha001'.replace('ha', 'aa');

export function harnessDocumentCaller(userId: string = HARNESS_USER_ID, role = 'HR Manager'): DocumentPrincipal {
  const tenant = TenantContext.optional();
  if (tenant) return documentPrincipal({ id: userId, role, tenantId: tenant.id, agencyIsSystem: false });
  return documentPrincipal({ id: userId, role, agencyIsSystem: true });
}
