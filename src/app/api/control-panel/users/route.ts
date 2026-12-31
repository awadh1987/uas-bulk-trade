import { NextRequest } from "next/server";
import { corsOptionsResponse } from "@/lib/apiHelpers";
import { billingJson } from "@/lib/billing/routeSupport";
import {
  listTenantUsersForControlPanel,
  mapWithConcurrency,
  type ControlPanelUserView,
} from "@/lib/controlPanel/controlPanelService";
import {
  listSuperadminTenantLicenses,
  requireSuperadminRootAuth,
} from "@/lib/licensing/superadminLicenseService";

export const dynamic = "force-dynamic";
const MAX_TENANTS_SCAN = 200;

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

/**
 * GET /api/control-panel/users — cross-tenant user & session governance view (platform super-admin).
 * Supports `?tenant=<slug>` filtering and bounded concurrency across tenant DBs.
 */
export async function GET(req: NextRequest) {
  const auth = await requireSuperadminRootAuth(req);
  if (!auth.ok) return auth.response;

  const tenantFilter = (req.nextUrl.searchParams.get("tenant") || "").trim().toLowerCase();
  const rows = listSuperadminTenantLicenses()
    .filter((r) => r.provisioned !== false)
    .filter((r) => !tenantFilter || tenantFilter === "all" || r.slug.toLowerCase() === tenantFilter)
    .slice(0, MAX_TENANTS_SCAN);

  const failures: string[] = [];
  const results = await mapWithConcurrency(rows, 3, async (row) => {
    try {
      const list = await listTenantUsersForControlPanel(row.slug);
      return list.map((u) => ({
        ...u,
        tenantSlug: row.slug,
        tenantName: row.companyName,
      }));
    } catch {
      failures.push(row.slug);
      return [] as Array<ControlPanelUserView & { tenantSlug: string; tenantName: string }>;
    }
  });

  const users = results.flat();
  return billingJson({
    success: true,
    users,
    tenantsScanned: rows.length,
    failedTenants: failures,
  });
}
