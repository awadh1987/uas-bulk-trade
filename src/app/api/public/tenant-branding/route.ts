import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError } from "@/lib/apiHelpers";
import { resolveEffectiveBrandInfo } from "@/lib/branding";
import { normalizeCommercialLandingCopy } from "@/lib/commercialLandingCopy";
import {
  isAdminPortalRequestHeaders,
  normalizeHostname,
} from "@/lib/licensing/adminPortalHost";
import { ensureSqliteDatabaseReady, isSqliteRuntime } from "@/lib/sqliteBootstrap";
import {
  extractSubdomainSlugFromHost,
  findTenantBySlug,
  resolveActiveCustomDomainSlugAsync,
  resolveMarketplaceHostInfo,
  resolveTenantBySlugAsync,
  runWithTenant,
  syncTenantRegistryWithDb,
} from "@/lib/tenant";
import { resolveTenantBrand } from "@/lib/tenant/tenantBrandResolver";

export const dynamic = "force-dynamic";

const ALLOWED_ROOT_OR_LOCAL_HOSTS = new Set<string>([
  "trading-ye.online",
  "www.trading-ye.online",
  "qat.world",
  "www.qat.world",
  "localhost",
  "127.0.0.1",
  "[::1]",
]);

/**
 * GET /api/public/tenant-branding
 * Public unauthenticated endpoint resolving tenant STRICTLY from verified Host / X-Forwarded-Host
 * (never query params, cookies, or x-uas-tenant-id headers) and returning ONLY safe public branding fields.
 */
export async function GET(req: NextRequest) {
  try {
    if (isAdminPortalRequestHeaders(req.headers)) {
      return NextResponse.json(
        { success: false, code: "NOT_FOUND", error: "Not found" },
        { status: 404, headers: { "Cache-Control": "no-store" } }
      );
    }

    if (isSqliteRuntime()) {
      await ensureSqliteDatabaseReady();
    } else {
      await syncTenantRegistryWithDb().catch(() => { });
    }

    const rawHost =
      req.headers.get("x-forwarded-host") ||
      req.headers.get("host") ||
      (() => {
        try {
          return new URL(req.url, "http://localhost").host;
        } catch {
          return "";
        }
      })();

    const hostname = normalizeHostname(rawHost);
    const marketHost = resolveMarketplaceHostInfo(rawHost);
    const subSlug = extractSubdomainSlugFromHost(rawHost);
    const customSlug = subSlug ? null : await resolveActiveCustomDomainSlugAsync(rawHost);
    const hostSlug = marketHost.tenantSlug || subSlug || customSlug;

    let targetTenantId = "default";
    let effectiveSlug: string | null = null;

    if (hostSlug) {
      const matched =
        (await resolveTenantBySlugAsync(hostSlug)) || findTenantBySlug(hostSlug);
      if (!matched || matched.status !== "ACTIVE") {
        return NextResponse.json(
          {
            success: false,
            code: "TENANT_NOT_FOUND",
            error: "Registered tenant workspace not found for host",
          },
          { status: 404, headers: { "Cache-Control": "no-store", Vary: "Host, X-Forwarded-Host" } }
        );
      }
      targetTenantId = matched.tenantId;
      effectiveSlug = matched.slug || hostSlug;
    } else if (ALLOWED_ROOT_OR_LOCAL_HOSTS.has(hostname)) {
      targetTenantId = "default";
      effectiveSlug = null;
    } else {
      return NextResponse.json(
        {
          success: false,
          code: "TENANT_NOT_FOUND",
          error: "Host is not bound to an active tenant workspace",
        },
        { status: 404, headers: { "Cache-Control": "no-store", Vary: "Host, X-Forwarded-Host" } }
      );
    }

    const { profile, settings } = await runWithTenant(targetTenantId, async () => {
      const [p, s] = await Promise.all([
        prisma.enterpriseProfile.findUnique({ where: { id: "default" } }),
        prisma.systemSettings.findUnique({
          where: { id: "default" },
          select: { defaultLang: true, defaultTheme: true },
        }),
      ]);
      return { profile: p, settings: s };
    });

    const normalized = normalizeCommercialLandingCopy(profile) || profile;
    const brand = resolveEffectiveBrandInfo(normalized, effectiveSlug);
    const canonical = resolveTenantBrand(profile, effectiveSlug);
    const isTenantWorkspace = Boolean(effectiveSlug && effectiveSlug !== "default");

    return NextResponse.json(
      {
        success: true,
        isTenantWorkspace,
        tenantSlug: effectiveSlug,
        branding: {
          whiteLabelEnabled: brand.whiteLabelEnabled,
          brandDisplayNameAr: canonical.nameAr,
          brandDisplayNameEn: canonical.nameEn,
          brandShortMark: canonical.brandShortMark,
          primaryColor: canonical.primaryColor,
          accentColor: canonical.accentColor,
          surfaceThemeDefault: brand.surfaceThemeDefault || settings?.defaultTheme || "emerald",
          logoLightUrl: normalized?.logoLightUrl ?? null,
          logoDarkUrl: normalized?.logoDarkUrl ?? null,
          effectiveLogoUrl: canonical.logoUrl,
          effectiveLogoLightUrl: canonical.logoUrl,
          effectiveLogoDarkUrl: brand.effectiveLogoDarkUrl,
          faviconUrl: normalized?.faviconUrl ?? null,
          effectiveFaviconUrl: canonical.faviconUrl,
          loginBannerUrl: normalized?.loginBannerUrl ?? null,
          loginHeadlineAr: normalized?.loginHeadlineAr ?? null,
          loginHeadlineEn: normalized?.loginHeadlineEn ?? null,
          loginSubtitleAr: normalized?.loginSubtitleAr ?? null,
          loginSubtitleEn: normalized?.loginSubtitleEn ?? null,
          footerCopyrightAr: normalized?.footerCopyrightAr ?? null,
          footerCopyrightEn: normalized?.footerCopyrightEn ?? null,
          documentFooterNoteAr: normalized?.documentFooterNoteAr ?? null,
          documentFooterNoteEn: normalized?.documentFooterNoteEn ?? null,
          taglineAr: canonical.taglineAr,
          taglineEn: canonical.taglineEn,
          descriptionAr: canonical.descriptionAr,
          descriptionEn: canonical.descriptionEn,
          welcomeNoticeAr: normalized?.welcomeNoticeAr || "",
          welcomeNoticeEn: normalized?.welcomeNoticeEn || "",
          tabTitleEn: brand.tabTitleEn,
          hasCustomLogo: canonical.hasCustomLogo,
          hasCustomFavicon: canonical.hasCustomFavicon,
          hasCustomBrand: brand.hasCustomBrand || canonical.hasCustomLogo || canonical.hasCustomFavicon,
          defaultLang: settings?.defaultLang === "en" ? "en" : "ar",
        },
      },
      {
        headers: {
          "Cache-Control": "no-store, no-cache, must-revalidate",
          Vary: "Host, X-Forwarded-Host",
          ...(effectiveSlug ? { "x-uas-tenant-slug": effectiveSlug } : {}),
        },
      }
    );
  } catch (err) {
    console.error("GET /api/public/tenant-branding error:", err);
    return jsonError("تعذر تحميل الهوية البصرية للمنشأة / Failed to load tenant branding", 500);
  }
}
