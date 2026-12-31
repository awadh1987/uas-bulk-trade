import { NextRequest, NextResponse } from "next/server";
import { corsOptionsResponse } from "@/lib/apiHelpers";
import { requireSuperadminRootAuth } from "@/lib/licensing/superadminLicenseService";
import { listControlPanelAuditFeed } from "@/lib/controlPanel/controlPanelService";
import { triggerGovernanceDbBackfill } from "@/lib/controlPanel/governanceStore";
import { queryPlatformAuditLogsDb } from "@/lib/controlPanel/governanceDbStore";
import {
  handleControlPanelError,
  NO_STORE_HEADERS,
} from "@/lib/controlPanel/routeHelper";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export async function GET(req: NextRequest) {
  try {
    const auth = await requireSuperadminRootAuth(req);
    if (!auth.ok) return auth.response;

    const sp = req.nextUrl.searchParams;
    const slug = sp.get("slug") || undefined;
    const entityType = sp.get("entityType") || undefined;
    const action = sp.get("action") || undefined;
    const search = sp.get("search") || undefined;
    const page = sp.get("page") ? Number(sp.get("page")) : 1;
    const pageSize = sp.get("pageSize")
      ? Number(sp.get("pageSize"))
      : sp.get("limit")
        ? Number(sp.get("limit"))
        : 50;

    try {
      await triggerGovernanceDbBackfill();
      const dbResult = await queryPlatformAuditLogsDb({
        slug,
        entityType,
        action,
        search,
        page,
        pageSize,
      });
      return NextResponse.json(
        {
          success: true,
          auditLogs: dbResult.items,
          pagination: dbResult.pagination,
          source: dbResult.source,
        },
        { headers: NO_STORE_HEADERS }
      );
    } catch {
      const auditLogs = listControlPanelAuditFeed({
        slug,
        entityType,
        search,
        limit: pageSize,
      });
      return NextResponse.json(
        {
          success: true,
          auditLogs,
          pagination: {
            page: 1,
            pageSize: auditLogs.length || pageSize,
            total: auditLogs.length,
            totalPages: 1,
          },
          source: "json-fallback",
        },
        { headers: NO_STORE_HEADERS }
      );
    }
  } catch (err) {
    return handleControlPanelError(err, "Failed to load control panel audit logs");
  }
}
