import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { corsOptionsResponse } from "@/lib/apiHelpers";
import { requirePortalClient, portalErrorResponse } from "@/lib/clientPortal/portalRouteHelpers";
import { listPortalIntensiveCatalog, quotePortalCatalogLines, type PortalQuoteLineInput } from "@/lib/clientPortal/portalTradeService";
import { listPublishedClientCatalogBoardPage } from "@/lib/clientPortal/catalogBoard";
import { isSectorAllowed } from "@/lib/clientPortal/portalPolicy";
import { resolveClientSectorAccess } from "@/lib/clientPortal/portalService";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

/**
 * GET /api/portal/catalog
 * Tenant + client scoped intensive commercial catalogue (multi-unit tiers, variants, options,
 * client-tier offers, availability) with server-side category/template facets and pagination
 * (default 60 items/page, max 200) — strictly whitelisted, zero internal cost/margin fields.
 */
export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await requirePortalClient(req);
    if (!auth.ok) return auth.response;
    const access = await resolveClientSectorAccess(auth.ctx.account);
    if (!isSectorAllowed(access.sectorMode, "COMMERCIAL")) {
      return NextResponse.json(
        { success: false, code: "FORBIDDEN", error: "⛔ القطاع التجاري غير متاح لحسابك" },
        { status: 403 }
      );
    }
    const sp = new URL(req.url).searchParams;
    const pageParam = Number.parseInt(sp.get("page") || "1", 10);
    const limitParam = Number.parseInt(sp.get("limit") || sp.get("pageSize") || "60", 10);
    const search = sp.get("search") || sp.get("q") || "";
    const category = sp.get("category") || "";
    const templateKey = sp.get("templateKey") || "";
    const cursor = sp.get("cursor") || null;

    const [catalogPage, boardPage] = await Promise.all([
      listPortalIntensiveCatalog({
        tenantSlug: auth.ctx.tenantSlug,
        clientTier: auth.ctx.account.clientType,
        search,
        category,
        templateKey,
        page: Number.isFinite(pageParam) ? pageParam : 1,
        limit: Number.isFinite(limitParam) ? limitParam : 60,
        cursor,
      }),
      listPublishedClientCatalogBoardPage({
        sectorType: "COMMERCIAL",
        search,
        category: category || null,
        templateKey: templateKey || null,
        page: Number.isFinite(pageParam) ? pageParam : 1,
        limit: Number.isFinite(limitParam) ? limitParam : 60,
        cursor,
      }),
    ]);

    return NextResponse.json({
      success: true,
      tenantSlug: auth.ctx.tenantSlug,
      clientTier: auth.ctx.account.clientType,
      items: catalogPage.items,
      categories: catalogPage.categories,
      categoryFacets: catalogPage.categoryFacets,
      templateFacets: catalogPage.templateFacets,
      totalCount: catalogPage.totalCount,
      filteredTotalCount: catalogPage.filteredTotalCount,
      pagination: catalogPage.pagination,
      boardItems: boardPage.items,
      boardTotalCount: boardPage.totalCount,
      boardCategoryFacets: boardPage.categoryFacets,
      boardTemplateFacets: boardPage.templateFacets,
      boardPagination: boardPage.pagination,
      refreshedAt: new Date().toISOString(),
    });
  } catch (err) {
    return portalErrorResponse(err, "تعذر تحميل الكتالوج");
  }
});

/**
 * POST /api/portal/catalog  { action: "QUOTE", lines: [...] }
 * Server-side live pricing preview (bulk/partial tier + variant + options + active offers)
 * with base-unit normalization and compound breakdown (e.g. "12 كرتون + 6 حبة").
 */
export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    const auth = await requirePortalClient(req);
    if (!auth.ok) return auth.response;
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(body.action || "QUOTE").trim().toUpperCase();
    if (action !== "QUOTE") {
      return NextResponse.json({ success: false, code: "UNKNOWN_ACTION", error: "إجراء غير معروف" }, { status: 400 });
    }
    const rawLines = Array.isArray(body.lines) ? (body.lines as Array<Record<string, unknown>>) : [];
    const lines: PortalQuoteLineInput[] = rawLines.map((l) => ({
      inventoryItemId: String(l.inventoryItemId || ""),
      variantId: l.variantId ? String(l.variantId) : null,
      unitCode: l.unitCode ? String(l.unitCode) : null,
      saleMode: l.saleMode ? String(l.saleMode) : undefined,
      qty: Number(l.qty ?? l.requestedQty ?? 0),
      optionValueIds: Array.isArray(l.optionValueIds) ? l.optionValueIds.map(String) : [],
    }));
    const quote = await quotePortalCatalogLines({
      tenantSlug: auth.ctx.tenantSlug,
      clientTier: auth.ctx.account.clientType,
      customerId: auth.ctx.account.customerId,
      lines,
    });
    return NextResponse.json({ success: true, ...quote });
  } catch (err) {
    return portalErrorResponse(err, "تعذر احتساب عرض السعر");
  }
});
