import { NextRequest } from "next/server";
import { corsOptionsResponse } from "@/lib/apiHelpers";
import { billingJson } from "@/lib/billing/routeSupport";
import {
  listTenantUsersForControlPanel,
  type ControlPanelUserView,
} from "@/lib/controlPanel/controlPanelService";
import {
  listSuperadminTenantLicenses,
  requireSuperadminRootAuth,
} from "@/lib/licensing/superadminLicenseService";

export const dynamic = "force-dynamic";
const MAX_TENANTS = 60;

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

/**
 * GET /api/control-panel/users — cross-tenant user & session governance view (platform super-admin).
 * Actions reuse POST /api/control-panel/tenants/[slug]/users/[userId] (revoke_access | reactivate | reset_password).
 */
export async function GET(req: NextRequest) {
  const auth = await requireSuperadminRootAuth(req);
  if (!auth.ok) return auth.response;

  const rows = listSuperadminTenantLicenses()
    .filter((r) => r.provisioned !== false)
    .slice(0, MAX_TENANTS);
  const users: Array<ControlPanelUserView & { tenantSlug: string; tenantName: string }> = [];
  const failures: string[] = [];

  for (const row of rows) {
    try {
      const list = await listTenantUsersForControlPanel(row.slug);
      for (const u of list) users.push({ ...u, tenantSlug: row.slug, tenantName: row.companyName });
    } catch {
      failures.push(row.slug);
    }
  }
  return billingJson({
    success: true,
    users,
    tenantsScanned: rows.length,
    failedTenants: failures,
  });
}
