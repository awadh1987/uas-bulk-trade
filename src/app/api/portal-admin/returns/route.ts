import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction, corsOptionsResponse } from "@/lib/apiHelpers";
import { ensurePortalSchemaReady } from "@/lib/clientPortal/ensurePortalSchema";
import { resolveRequestTenantScope } from "@/lib/clientPortal/clientAuth";
import { portalErrorResponse } from "@/lib/clientPortal/portalRouteHelpers";
import { listStaffReturnRequests } from "@/lib/clientPortal/portalTradeService";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

/**
 * GET /api/portal-admin/returns?status= — tenant-scoped intake queue of client-initiated returns /
 * billing-deduction requests (review, QC & settlement processing are delivered by the Phase 4 returns engine).
 */
export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    await ensurePortalSchemaReady();
    const auth = await authorizeApiAction({}, req, { moduleId: "sales", action: "view" });
    if (!auth.ok) return auth.response;
    const scope = resolveRequestTenantScope(req);
    const status = (new URL(req.url).searchParams.get("status") || "ALL").trim().toUpperCase();
    const result = await listStaffReturnRequests({ tenantSlug: scope.tenantSlug, status });
    return NextResponse.json({ success: true, tenantSlug: scope.tenantSlug, ...result });
  } catch (err) {
    return portalErrorResponse(err, "تعذر تحميل طلبات الإرجاع");
  }
});
