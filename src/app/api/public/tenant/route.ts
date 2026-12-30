import { NextRequest, NextResponse } from "next/server";
import type { EnterpriseProfile } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  buildTenantWorkspaceUrl,
  getTenantMetadata,
  isInfraDnsHostSlug,
  isReservedOrInfraTenantSlug,
  listRegisteredTenants,
  runWithTenant,
} from "@/lib/tenant";
import { resolvePublicTenantFromRequest } from "@/lib/publicTenantResolver";
import { resolveEffectiveBrandInfo } from "@/lib/branding";
import { normalizeCommercialLandingCopy } from "@/lib/commercialLandingCopy";
import { isSyntheticPublicTenant } from "@/lib/testRecordHygiene";
import {
  extractCloudRootDomainFromOriginOrHost,
  LEGACY_CLOUD_DOMAIN,
} from "@/lib/serverConnection";
import { jsonError } from "@/lib/apiHelpers";
import { listMarketplaceMerchantsSummary } from "@/lib/marketplace/marketplaceService";

export const dynamic = "force-dynamic";

function resolvePublicRequestRootDomain(req: NextRequest): string {
  const hostRaw = (
    req.headers.get("x-forwarded-host") ||
    req.headers.get("host") ||
    ""
  )
    .split(",")[0]
    .trim()
    .toLowerCase()
    .split(":")[0];

  const fromHost = extractCloudRootDomainFromOriginOrHost(hostRaw);
  if (fromHost) return fromHost;

  const configured = (
    process.env.APP_DOMAIN ||
    process.env.NEXT_PUBLIC_APP_DOMAIN ||
    ""
  )
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "");

  return configured || "trading-ye.online";
}

function mapPublicProfile(profile: EnterpriseProfile | null, effectiveSlug: string | null) {
  if (!profile) return null;
  const normalized = normalizeCommercialLandingCopy(profile) || profile;
  const brand = resolveEffectiveBrandInfo(normalized, effectiveSlug);
  return {
    id: normalized.id,
    legalNameAr: normalized.legalNameAr,
    legalNameEn: normalized.legalNameEn,
    taxNumber: normalized.taxNumber || "",
    commercialReg: normalized.commercialReg || "",
    currencyCode: normalized.currencyCode,
    brandColor: normalized.brandColor,
    logoUrl: normalized.logoUrl,
    faviconUrl: normalized.faviconUrl,
    taglineAr: normalized.taglineAr || "",
    taglineEn: normalized.taglineEn || "",
    effectiveLogoUrl: brand.effectiveLogoUrl,
    effectiveFaviconUrl: brand.effectiveFaviconUrl,
    hasCustomLogo: brand.hasCustomLogo,
    hasCustomFavicon: brand.hasCustomFavicon,
    hasCustomBrand: brand.hasCustomBrand,
    tabTitleEn: brand.tabTitleEn,
    showUasLogo: normalized.showUasLogo,
    uasLogoStyle: normalized.uasLogoStyle,
    uasLogoCustomUrl: normalized.uasLogoCustomUrl,
    showEnterpriseLogo: normalized.showEnterpriseLogo,
    enterpriseLogoStyle: normalized.enterpriseLogoStyle,
    enterpriseLogoCustomUrl: normalized.enterpriseLogoCustomUrl,
    heroBadgeAr: normalized.heroBadgeAr,
    heroBadgeEn: normalized.heroBadgeEn,
    heroTitleAr: normalized.heroTitleAr,
    heroTitleEn: normalized.heroTitleEn,
    heroSubtitleAr: normalized.heroSubtitleAr,
    heroSubtitleEn: normalized.heroSubtitleEn,
    aboutMissionAr: normalized.aboutMissionAr,
    aboutMissionEn: normalized.aboutMissionEn,
    contactPhone: normalized.contactPhone,
    contactWhatsApp: normalized.contactWhatsApp,
    contactAddress: normalized.contactAddress,
    supportEmail: normalized.supportEmail || normalized.email || "",
    welcomeNoticeAr: normalized.welcomeNoticeAr || "",
    welcomeNoticeEn: normalized.welcomeNoticeEn || "",
    showPublicMetrics: normalized.showPublicMetrics,
    showPublicVerify: normalized.showPublicVerify,
    ctaPrimaryTextAr: normalized.ctaPrimaryTextAr,
    ctaPrimaryTextEn: normalized.ctaPrimaryTextEn,
    tenantSlug: effectiveSlug,
    whiteLabelEnabled: normalized.whiteLabelEnabled ?? false,
    brandDisplayNameAr: normalized.brandDisplayNameAr ?? null,
    brandDisplayNameEn: normalized.brandDisplayNameEn ?? null,
    brandShortMark: normalized.brandShortMark ?? null,
    primaryColor: normalized.primaryColor ?? null,
    accentColor: normalized.accentColor ?? null,
    surfaceThemeDefault: normalized.surfaceThemeDefault ?? null,
    logoLightUrl: normalized.logoLightUrl ?? null,
    logoDarkUrl: normalized.logoDarkUrl ?? null,
    effectiveLogoLightUrl: brand.effectiveLogoLightUrl,
    effectiveLogoDarkUrl: brand.effectiveLogoDarkUrl,
    loginBannerUrl: normalized.loginBannerUrl ?? null,
    loginHeadlineAr: normalized.loginHeadlineAr ?? null,
    loginHeadlineEn: normalized.loginHeadlineEn ?? null,
    loginSubtitleAr: normalized.loginSubtitleAr ?? null,
    loginSubtitleEn: normalized.loginSubtitleEn ?? null,
    footerCopyrightAr: normalized.footerCopyrightAr ?? null,
    footerCopyrightEn: normalized.footerCopyrightEn ?? null,
    documentFooterNoteAr: normalized.documentFooterNoteAr ?? null,
    documentFooterNoteEn: normalized.documentFooterNoteEn ?? null,
  };
}

/**
 * GET /api/public/tenant
 * Returns ONLY the resolved tenant's public landing & branding payload.
 * Never leaks data across tenants or from the root trading-ye.online marketing portal.
 * Supports `?slug=<slug>` on root/IP hosts to resolve a matching registered tenant workspace.
 */
export async function GET(req: NextRequest) {
  try {
    const lookup = await resolvePublicTenantFromRequest(req);
    if (!lookup.found) {
      return NextResponse.json(
        {
          success: false,
          code: "TENANT_NOT_FOUND",
          error: `لم يتم العثور على مساحة منشأة مسجلة للنطاق "${lookup.explicitQuerySlug}" / Registered tenant workspace not found`,
        },
        {
          status: 404,
          headers: {
            "Cache-Control": "no-store, no-cache, must-revalidate",
          },
        }
      );
    }

    const targetTenantId = lookup.tenantId;
    const resolvedSlug = lookup.resolvedSlug;
    const resolutionSource = lookup.resolutionSource;

    const meta = getTenantMetadata(targetTenantId);
    const { profile, settings } = await runWithTenant(targetTenantId, async () => {
      const [p, s] = await Promise.all([
        prisma.enterpriseProfile.findUnique({ where: { id: "default" } }),
        prisma.systemSettings.findUnique({ where: { id: "default" } }),
      ]);
      return { profile: p, settings: s };
    });

    const effectiveSlug =
      resolvedSlug ||
      profile?.tenantSlug ||
      (meta?.slug && meta.slug !== "default" ? meta.slug : null);
    const isTenantWorkspace = Boolean(effectiveSlug && effectiveSlug !== "default");
    const brandInfo = resolveEffectiveBrandInfo(profile, effectiveSlug);

    const effectiveRootDomain = resolvePublicRequestRootDomain(req);
    const defaultRootUrl = `https://${effectiveRootDomain}`;

    const merchantMetricsBySlug = !isTenantWorkspace
      ? new Map(
          (await listMarketplaceMerchantsSummary(effectiveRootDomain).catch(() => [])).map((m) => [
            m.slug,
            m,
          ])
        )
      : new Map();

    const activeTenants = !isTenantWorkspace
      ? listRegisteredTenants()
        .filter(
          (t) =>
            t.status === "ACTIVE" &&
            t.showOnHomepage !== false &&
            t.slug &&
            t.slug !== "default" &&
            !isInfraDnsHostSlug(t.slug) &&
            !isInfraDnsHostSlug(t.tenantId) &&
            !isReservedOrInfraTenantSlug(t.slug) &&
            !isSyntheticPublicTenant(t)
        )
        .map((t) => {
          const rawUrl = t.tenantUrl || "";
          const legacyRe = new RegExp(`\\.${LEGACY_CLOUD_DOMAIN.replace(/\./g, "\\.")}(?=\\/|$)`, "i");
          const shouldRewriteUrl =
            !rawUrl ||
            (effectiveRootDomain !== LEGACY_CLOUD_DOMAIN && legacyRe.test(rawUrl)) ||
            (effectiveRootDomain !== "trading-ye.online" && /\.trading-ye\.online(\/|$)/i.test(rawUrl));
          const summary = merchantMetricsBySlug.get(t.slug);
          return {
            slug: t.slug,
            nameAr: summary?.nameAr || t.nameAr || t.companyName || t.slug,
            nameEn: summary?.nameEn || t.nameEn || t.companyName || t.slug,
            tenantUrl: shouldRewriteUrl
              ? buildTenantWorkspaceUrl(t.slug, effectiveRootDomain)
              : rawUrl,
            logoUrl: summary?.logoUrl ?? t.logoUrl ?? null,
            brandColor: summary?.brandColor || t.brandColor || "#059669",
            sector: summary?.sector || t.sector || "GENERAL_TRADING",
            taglineAr: summary?.taglineAr || t.taglineAr || "",
            taglineEn: summary?.taglineEn || t.taglineEn || "",
            publishedItemCount: summary?.publishedItemCount ?? 0,
          };
        })
      : [];

    // Security: never expose active customer directory cards to unauthenticated public callers
    const clientCards: Array<never> = [];

    const resolvedTenantUrl = (() => {
      if (!effectiveSlug) return defaultRootUrl;
      const metaUrl = meta?.tenantUrl || "";
      const legacyRe = new RegExp(`\\.${LEGACY_CLOUD_DOMAIN.replace(/\./g, "\\.")}(?=\\/|$)`, "i");
      if (
        !metaUrl ||
        (effectiveRootDomain !== LEGACY_CLOUD_DOMAIN && legacyRe.test(metaUrl)) ||
        (effectiveRootDomain !== "trading-ye.online" && /\.trading-ye\.online(\/|$)/i.test(metaUrl))
      ) {
        return buildTenantWorkspaceUrl(effectiveSlug, effectiveRootDomain);
      }
      return metaUrl;
    })();

    return NextResponse.json(
      {
        success: true,
        isTenantWorkspace,
        tenantId: targetTenantId,
        tenantSlug: effectiveSlug,
        tenantUrl: resolvedTenantUrl,
        resolutionSource,
        branding: brandInfo,
        profile: mapPublicProfile(profile, effectiveSlug),
        activeTenants,
        clientCards,
        defaults: {
          defaultLang: settings?.defaultLang || "ar",
          defaultTheme: settings?.defaultTheme || "emerald",
          defaultCurrency: settings?.defaultCurrency || "YER",
        },
      },
      {
        headers: {
          "Cache-Control": "no-store, no-cache, must-revalidate",
          "x-uas-tenant-id": targetTenantId,
          ...(effectiveSlug ? { "x-uas-tenant-slug": effectiveSlug } : {}),
        },
      }
    );
  } catch (err) {
    console.error("GET /api/public/tenant error:", err);
    return jsonError("تعذر تحميل بيانات بوابة المنشأة / Failed to load tenant portal", 500);
  }
}
