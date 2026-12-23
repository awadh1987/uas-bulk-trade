import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { corsOptionsResponse, jsonError } from "@/lib/apiHelpers";
import { ensurePortalSchemaReady } from "@/lib/clientPortal/ensurePortalSchema";
import {
  resolveAuthenticatedClient,
  resolveRequestTenantScope,
} from "@/lib/clientPortal/clientAuth";
import { listPublishedClientCatalogBoardPage } from "@/lib/clientPortal/catalogBoard";
import { allowedSectorsForMode, isSectorAllowed } from "@/lib/clientPortal/portalPolicy";
import { resolveClientSectorAccess } from "@/lib/clientPortal/portalService";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

/**
 * GET /api/client-portal/catalog
 * Public / client-facing tenant-scoped pricing, grading & availability board.
 * Supports server-side category / templateKey filtering + cursor/page pagination
 * (default 60 items/page, max 200) so mobile browsers never load 2,992+ cards at once.
 * Zero purchasePrice, internal cost, profit margin, or cross-tenant data.
 */
export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    await ensurePortalSchemaReady();
    const scope = resolveRequestTenantScope(req);
    const sp = new URL(req.url).searchParams;

    let wantedSector = (sp.get("sectorType") || sp.get("sector") || "COMMERCIAL")
      .trim()
      .toUpperCase();
    let allowedSectors: string[] | null = null;

    // Authenticated clients only receive catalog items of sectors enabled for their account (403 on explicit forbidden sector).
    const auth = await resolveAuthenticatedClient(req);
    if (auth.ok) {
      const access = await resolveClientSectorAccess(auth.account);
      const explicitWanted = (sp.get("sectorType") || sp.get("sector") || "").trim().toUpperCase();
      if (explicitWanted && explicitWanted !== "ALL" && !isSectorAllowed(access.sectorMode, explicitWanted)) {
        return jsonError("⛔ هذا القطاع غير متاح لحسابك", 403);
      }
      allowedSectors = allowedSectorsForMode(access.sectorMode);
      if (!explicitWanted) {
        wantedSector = allowedSectors.includes("COMMERCIAL") ? "COMMERCIAL" : allowedSectors[0] || "COMMERCIAL";
      }
    }

    const pageParam = Number.parseInt(sp.get("page") || "1", 10);
    const limitParam = Number.parseInt(sp.get("limit") || sp.get("pageSize") || "60", 10);

    const paged = await listPublishedClientCatalogBoardPage({
      sectorType: wantedSector,
      allowedSectors,
      category: sp.get("category") || null,
      templateKey: sp.get("templateKey") || null,
      grade: sp.get("grade") || null,
      unitCode: sp.get("unitCode") || null,
      availability: sp.get("availability") || null,
      currency: sp.get("currency") || null,
      search: sp.get("search") || sp.get("q") || null,
      page: Number.isFinite(pageParam) ? pageParam : 1,
      limit: Number.isFinite(limitParam) ? limitParam : 60,
      cursor: sp.get("cursor") || null,
    });

    return NextResponse.json({
      success: true,
      tenantSlug: scope.tenantSlug,
      items: paged.items,
      stats: paged.stats,
      totalCount: paged.totalCount,
      filteredTotalCount: paged.filteredTotalCount,
      pagination: paged.pagination,
      categoryFacets: paged.categoryFacets,
      templateFacets: paged.templateFacets,
    });
  } catch (err) {
    console.error("GET /api/client-portal/catalog error:", err);
    return jsonError("تعذر تحميل قائمة الأصناف والأسعار المنشورة", 500);
  }
});
