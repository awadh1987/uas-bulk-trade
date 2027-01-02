import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { corsOptionsResponse, jsonError } from "@/lib/apiHelpers";
import { ensurePortalSchemaReady } from "@/lib/clientPortal/ensurePortalSchema";
import {
  resolveAuthenticatedClient,
  resolveRequestTenantScope,
} from "@/lib/clientPortal/clientAuth";
import { listPublishedClientCatalogBoardPage } from "@/lib/clientPortal/catalogBoard";
import { isApprovedWholesaleClient } from "@/lib/clientPortal/portalService";
import { getTenantFormConfig } from "@/lib/clientPortal/portalConfig";
import { resolveEffectiveBrandInfo } from "@/lib/branding";
import { getTenantMetadata } from "@/lib/tenant";
import { resolveTenantBrand } from "@/lib/tenant/tenantBrandResolver";
import { resolveDefaultTradingSector, type TradingSectorMode } from "@/lib/sectorTerminology";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

function resolveRequestPortalSector(_req: NextRequest): {
  sector: TradingSectorMode;
  explicit: boolean;
  isQatWorldHost: boolean;
} {
  void _req;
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
    const [authRes, rawFormConfig, profile, catalogItems, publishedBoard] = await Promise.all([
      resolveAuthenticatedClient(req).catch(() => ({ ok: false as const, status: 401, error: "" })),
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
      listPublishedClientCatalogBoardPage({
        sectorType: sectorMeta.sector,
        page: 1,
        limit: 60,
      }),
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

    const isApprovedWholesale = authRes.ok && isApprovedWholesaleClient(authRes.account);
    const tenantSlugForBrand = scope.tenantSlug === "default" ? null : scope.tenantSlug;
    const tenantMeta = scope.tenantId ? getTenantMetadata(scope.tenantId) : null;
    const brand = resolveEffectiveBrandInfo(profile, tenantSlugForBrand);
    const canonicalBrand = resolveTenantBrand(profile, tenantSlugForBrand, tenantMeta);
    const isTenantHost = canonicalBrand.isTenantHost;
    const effectiveLogoUrl = isTenantHost ? canonicalBrand.logoUrl : brand.effectiveLogoUrl;
    const effectiveLogoDarkUrl =
      isTenantHost && !canonicalBrand.hasCustomLogo
        ? canonicalBrand.logoUrl
        : brand.effectiveLogoDarkUrl;
    const filteredBoardItems = publishedBoard.items;
    const filteredCatalogItems =
      sectorMeta.sector === "COMMERCIAL"
        ? catalogItems.filter(
            (it) => String(it.sectorType || "COMMERCIAL").toUpperCase() !== "HARVEST"
          )
        : catalogItems;

    return NextResponse.json({
      success: true,
      tenantSlug: scope.tenantSlug,
      pricingTier: isApprovedWholesale ? "WHOLESALE" : "RETAIL",
      activeSector: sectorMeta.sector,
      tenantNameAr: isTenantHost
        ? canonicalBrand.nameAr
        : brand.whiteLabelEnabled
          ? brand.brandDisplayNameAr
          : profile?.legalNameAr || "النظام المحاسبي الموحد",
      tenantNameEn: isTenantHost
        ? canonicalBrand.nameEn
        : brand.whiteLabelEnabled
          ? brand.brandDisplayNameEn
          : profile?.legalNameEn || "Unified Accounting System",
      taglineAr: canonicalBrand.taglineAr,
      taglineEn: canonicalBrand.taglineEn,
      brandColor: canonicalBrand.primaryColor || brand.primaryColor || profile?.brandColor || "#059669",
      effectiveLogoUrl,
      hasCustomLogo: canonicalBrand.hasCustomLogo,
      contactPhone: profile?.contactPhone || "",
      contactAddress: profile?.contactAddress || "",
      whiteLabelBranding: {
        whiteLabelEnabled: brand.whiteLabelEnabled,
        brandDisplayNameAr: isTenantHost ? canonicalBrand.nameAr : brand.brandDisplayNameAr,
        brandDisplayNameEn: isTenantHost ? canonicalBrand.nameEn : brand.brandDisplayNameEn,
        brandShortMark: isTenantHost ? canonicalBrand.brandShortMark : brand.brandShortMark,
        primaryColor: canonicalBrand.primaryColor || brand.primaryColor,
        accentColor: canonicalBrand.accentColor || brand.accentColor,
        surfaceThemeDefault: brand.surfaceThemeDefault,
        logoLightUrl: profile?.logoLightUrl ?? null,
        logoDarkUrl: profile?.logoDarkUrl ?? null,
        effectiveLogoLightUrl: effectiveLogoUrl,
        effectiveLogoDarkUrl,
        effectiveFaviconUrl: isTenantHost ? canonicalBrand.faviconUrl : brand.effectiveFaviconUrl,
        loginBannerUrl: profile?.loginBannerUrl ?? null,
        loginHeadlineAr: profile?.loginHeadlineAr ?? null,
        loginHeadlineEn: profile?.loginHeadlineEn ?? null,
        loginSubtitleAr: profile?.loginSubtitleAr ?? null,
        loginSubtitleEn: profile?.loginSubtitleEn ?? null,
        footerCopyrightAr: profile?.footerCopyrightAr ?? null,
        footerCopyrightEn: profile?.footerCopyrightEn ?? null,
        documentFooterNoteAr: profile?.documentFooterNoteAr ?? null,
        documentFooterNoteEn: profile?.documentFooterNoteEn ?? null,
        tabTitleEn: brand.tabTitleEn,
      },
      formConfig,
      boardItems: filteredBoardItems,
      boardStats: publishedBoard.stats,
      boardTotalCount: publishedBoard.totalCount,
      boardPagination: publishedBoard.pagination,
      boardCategoryFacets: publishedBoard.categoryFacets,
      boardTemplateFacets: publishedBoard.templateFacets,
      items: filteredCatalogItems.map((it) => {
        const basePrice = isApprovedWholesale
          ? Number(it.wholesalePrice || it.retailPrice || 0)
          : Number(it.retailPrice || 0);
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
