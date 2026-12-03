import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { corsOptionsResponse, jsonError } from "@/lib/apiHelpers";
import { ensurePortalSchemaReady } from "@/lib/clientPortal/ensurePortalSchema";
import { resolveRequestTenantScope } from "@/lib/clientPortal/clientAuth";
import { listPublishedClientCatalogBoard } from "@/lib/clientPortal/catalogBoard";
import { getTenantFormConfig } from "@/lib/clientPortal/portalConfig";
import { resolveEffectiveBrandInfo } from "@/lib/branding";
import { resolveDefaultTradingSector, type TradingSectorMode } from "@/lib/sectorTerminology";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

function resolveRequestPortalSector(req: NextRequest): {
  sector: TradingSectorMode;
  explicit: boolean;
  isQatWorldHost: boolean;
} {
  const url = new URL(req.url);
  const querySector = (url.searchParams.get("sector") || "").trim().toUpperCase();
  const hostHeader = req.headers.get("host") || url.host || "";
  const referer = req.headers.get("referer") || "";
  const isQatWorldHost = /qat\.world/i.test(hostHeader) || /qat\.world/i.test(url.host);

  if (querySector === "COMMERCIAL" || querySector === "HARVEST") {
    return { sector: querySector, explicit: true, isQatWorldHost };
  }
  if (/\/(?:client\/)?portal\/commercial(?:[/?#]|$)/i.test(referer)) {
    return { sector: "COMMERCIAL", explicit: true, isQatWorldHost };
  }
  if (/\/(?:client\/)?portal\/harvest(?:[/?#]|$)/i.test(referer)) {
    return { sector: "HARVEST", explicit: true, isQatWorldHost };
  }
  if (isQatWorldHost) {
    return { sector: "HARVEST", explicit: false, isQatWorldHost: true };
  }
  return { sector: resolveDefaultTradingSector(), explicit: false, isQatWorldHost: false };
}

/**
 * GET /api/client-portal/config
 * Public tenant-scoped endpoint returning portal form configuration, tenant branding,
 * and client-facing sellable items ONLY (zero purchasePrice / cost / vendor / secrets).
 */
export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    await ensurePortalSchemaReady();
    const scope = resolveRequestTenantScope(req);
    const sectorMeta = resolveRequestPortalSector(req);
    const [rawFormConfig, profile, catalogItems, publishedBoard] = await Promise.all([
      getTenantFormConfig({ sector: sectorMeta.sector }),
      prisma.enterpriseProfile.findUnique({ where: { id: "default" } }).catch(() => null),
      prisma.inventoryItem.findMany({
        where: { isActive: true },
        select: {
          id: true,
          sku: true,
          nameAr: true,
          nameEn: true,
          sectorType: true,
          grade: true,
          origin: true,
          wholesalePrice: true,
          retailPrice: true,
          baseUnit: { select: { code: true, nameAr: true, nameEn: true } },
          conversions: {
            select: {
              sellPrice: true,
              factorToBase: true,
              unit: { select: { code: true, nameAr: true, nameEn: true } },
            },
          },
        },
        orderBy: { nameAr: "asc" },
        take: 150,
      }),
      listPublishedClientCatalogBoard(),
    ]);

    const formConfig =
      sectorMeta.sector === "HARVEST" && sectorMeta.isQatWorldHost
        ? {
            ...rawFormConfig,
            unitOptions: rawFormConfig.unitOptions.map((u) =>
              u.code === "QAT_BUNCH" ? { ...u, labelAr: "طرد تجاري", labelEn: "Commercial Pack" } : u
            ),
          }
        : rawFormConfig;

    const brand = resolveEffectiveBrandInfo(profile, scope.tenantSlug === "default" ? null : scope.tenantSlug);
    const filteredBoardItems =
      sectorMeta.sector === "COMMERCIAL"
        ? publishedBoard.items.filter(
            (b) => String(b.sectorType || "COMMERCIAL").toUpperCase() !== "HARVEST"
          )
        : publishedBoard.items;
    const filteredCatalogItems =
      sectorMeta.sector === "COMMERCIAL"
        ? catalogItems.filter(
            (it) => String(it.sectorType || "COMMERCIAL").toUpperCase() !== "HARVEST"
          )
        : catalogItems;

    return NextResponse.json({
      success: true,
      tenantSlug: scope.tenantSlug,
      activeSector: sectorMeta.sector,
      tenantNameAr: profile?.legalNameAr || "النظام المحاسبي الموحد",
      tenantNameEn: profile?.legalNameEn || "Unified Accounting System",
      brandColor: profile?.brandColor || "#059669",
      effectiveLogoUrl: brand.effectiveLogoUrl,
      contactPhone: profile?.contactPhone || "",
      contactAddress: profile?.contactAddress || "",
      formConfig,
      boardItems: filteredBoardItems,
      boardStats: publishedBoard.stats,
      items: filteredCatalogItems.map((it) => {
        const basePrice = Number(it.wholesalePrice || it.retailPrice || 0);
        const unitPrices: Record<string, number> = {};
        if (it.baseUnit?.code && basePrice > 0) {
          unitPrices[it.baseUnit.code.toUpperCase()] = basePrice;
        }
        for (const c of it.conversions || []) {
          const uCode = c.unit?.code?.toUpperCase();
          const cPrice = Number(c.sellPrice || 0);
          if (uCode && cPrice > 0) {
            unitPrices[uCode] = cPrice;
          } else if (uCode && basePrice > 0 && Number(c.factorToBase || 0) > 0) {
            unitPrices[uCode] = Math.round(basePrice * Number(c.factorToBase) * 10000) / 10000;
          }
        }
        return {
          id: it.id,
          sku: it.sku,
          nameAr: it.nameAr,
          nameEn: it.nameEn,
          sectorType: it.sectorType || sectorMeta.sector,
          grade: it.grade,
          origin: it.origin,
          unitPrice: basePrice,
          baseUnit: it.baseUnit,
          unitPrices,
        };
      }),
    });
  } catch (err) {
    console.error("GET /api/client-portal/config error:", err);
    return jsonError("تعذر تحميل إعدادات بوابة العملاء", 500);
  }
});
