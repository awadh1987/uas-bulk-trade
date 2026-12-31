import type { Metadata } from "next";
import { headers } from "next/headers";
import { prisma } from "@/lib/prisma";
import {
  DEFAULT_TAB_TITLE,
  resolveEffectiveBrandInfo,
} from "@/lib/branding";
import { resolvePublicFilePath } from "@/lib/brandingAssets";
import { normalizeCommercialLandingCopy } from "@/lib/commercialLandingCopy";
import { getOrSeedMasterSettings } from "@/lib/cms/cmsService";
import { isSafeMediaUrl } from "@/lib/security/safeUrl";
import {
  extractSubdomainSlugFromHost,
  findTenantBySlug,
  resolveMarketplaceHostInfo,
  resolveTenantBySlugAsync,
  runWithTenant,
} from "@/lib/tenant";
import { resolveTenantBrand } from "@/lib/tenant/tenantBrandResolver";
import { resolveActiveCustomDomainSlugSync } from "@/lib/tenant/customDomainService";

export type TenantMetadataRouteKind = "root" | "portal" | "commercial" | "workspace";

const DEFAULT_DESCRIPTION_AR =
  "منصة تجارة الجملة والتجزئة الموحدة — إدارة المستودعات، الكتالوج متعدد الوحدات، بوابات العملاء، ومحاسبة القيد المزدوج اللحظية.";

const DEFAULT_UAS_ICONS: Metadata["icons"] = {
  icon: [
    { url: "/favicon.ico", sizes: "any" },
    { url: "/favicon-32x32.png", sizes: "32x32", type: "image/png" },
    { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
    { url: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
    { url: "/uas-logo.png", sizes: "512x512", type: "image/png" },
  ],
  shortcut: [{ url: "/favicon-32x32.png", type: "image/png" }],
  apple: [
    { url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
    { url: "/icons/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
  ],
};

function normalizeOriginFromHeaders(rawHost: string, rawProto: string): string {
  const host = (rawHost || "").split(",")[0].trim().toLowerCase();
  if (!host || host.startsWith("127.0.0.1") || host.startsWith("localhost")) {
    const fallbackDomain = (
      process.env.APP_DOMAIN ||
      process.env.NEXT_PUBLIC_APP_DOMAIN ||
      "trading-ye.online"
    )
      .trim()
      .replace(/^https?:\/\//, "")
      .replace(/\/.*$/, "");
    return `https://${fallbackDomain || "trading-ye.online"}`;
  }
  const proto = (rawProto || "https").split(",")[0].trim().toLowerCase() === "http" ? "http" : "https";
  return `${proto}://${host}`;
}

function truncateDescription(text: string, maxLen = 190): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

export async function buildTenantPageMetadata(options?: {
  routeKind?: TenantMetadataRouteKind;
  pathname?: string;
}): Promise<Metadata> {
  const routeKind = options?.routeKind || "root";
  const pathname = options?.pathname || "/";

  let origin = "https://trading-ye.online";
  let slug = "default";
  let siteName = DEFAULT_TAB_TITLE;
  let title = DEFAULT_TAB_TITLE;
  let description = DEFAULT_DESCRIPTION_AR;
  let icons: Metadata["icons"] = DEFAULT_UAS_ICONS;
  let ogImagePath = "/og/default/og-image.png";

  if (process.env.CAPACITOR_EXPORT !== "1") {
    try {
      const reqHeaders = await headers();
      const rawHost = reqHeaders.get("x-forwarded-host") || reqHeaders.get("host") || "";
      const rawProto = reqHeaders.get("x-forwarded-proto") || "https";
      origin = normalizeOriginFromHeaders(rawHost, rawProto);

      const marketHost = resolveMarketplaceHostInfo(rawHost);
      const customSlug = resolveActiveCustomDomainSlugSync(rawHost);
      const hostSlug =
        marketHost.tenantSlug || customSlug || extractSubdomainSlugFromHost(rawHost);
      const matched = hostSlug
        ? (await resolveTenantBySlugAsync(hostSlug)) || findTenantBySlug(hostSlug)
        : null;

      if (!hostSlug || (matched && matched.status === "ACTIVE")) {
        const targetTenantId = matched ? matched.tenantId : "default";
        const rawProfile = await runWithTenant(targetTenantId, async () =>
          prisma.enterpriseProfile.findUnique({ where: { id: "default" } })
        );
        const profile = normalizeCommercialLandingCopy(rawProfile) || rawProfile;

        const effectiveSlug = (hostSlug || profile?.tenantSlug || "default")
          .trim()
          .toLowerCase();
        slug = effectiveSlug || "default";

        const brand = resolveEffectiveBrandInfo(profile, effectiveSlug === "default" ? null : effectiveSlug);
        const canonical = resolveTenantBrand(rawProfile, effectiveSlug === "default" ? null : effectiveSlug, matched);
        const displayNameAr = canonical.nameAr || brand.tabTitleEn;
        siteName = effectiveSlug === "default" ? DEFAULT_TAB_TITLE : displayNameAr;

        const baseDescription = truncateDescription(
          effectiveSlug === "default"
            ? profile?.taglineAr?.trim() ||
              profile?.heroSubtitleAr?.trim() ||
              DEFAULT_DESCRIPTION_AR
            : canonical.descriptionAr
        );

        if (routeKind === "portal") {
          title =
            effectiveSlug === "default"
              ? `بوابة العملاء | ${DEFAULT_TAB_TITLE}`
              : `بوابة العملاء — ${displayNameAr}`;
          description = truncateDescription(
            `بوابة العملاء الذاتية لـ ${displayNameAr} — تصفح الأصناف والأسعار، تقديم طلبات الشراء، متابعة إيصالات السداد وكشف الحساب الفوري.`
          );
        } else if (routeKind === "commercial") {
          title =
            effectiveSlug === "default"
              ? `العمليات التجارية والمخزون | ${DEFAULT_TAB_TITLE}`
              : `العمليات التجارية والمخزون — ${displayNameAr}`;
          description = truncateDescription(
            `إدارة الكتالوج متعدد الوحدات، المستودعات، الباركود، والمبيعات التجارية لـ ${displayNameAr}.`
          );
        } else if (routeKind === "workspace") {
          title =
            effectiveSlug === "default"
              ? DEFAULT_TAB_TITLE
              : `${displayNameAr} | ${brand.tabTitleEn}`;
          description = baseDescription;
        } else {
          title =
            effectiveSlug === "default"
              ? DEFAULT_TAB_TITLE
              : `${displayNameAr} — نظام التجارة وبوابة العملاء`;
          description = baseDescription;
        }

        const safeSlug = slug.replace(/[^a-z0-9-]/g, "");
        const hasStaticOg = Boolean(
          safeSlug && resolvePublicFilePath(`og/${safeSlug}/og-image.png`)
        );
        const hasStaticIcon = Boolean(
          safeSlug && resolvePublicFilePath(`og/${safeSlug}/icon-512.png`)
        );

        ogImagePath = hasStaticOg
          ? `/og/${safeSlug}/og-image.png`
          : `/api/public/tenant/og-image?slug=${encodeURIComponent(safeSlug || "default")}`;

        if (effectiveSlug !== "default") {
          // Always serve the tenant's live uploaded favicon/logo (or brand monogram SVG) first,
          // never a stale static /og/<slug>/icon-512.png snapshot or generic UAS icon.
          icons = {
            icon: [{ url: canonical.faviconUrl }],
            shortcut: [{ url: canonical.faviconUrl }],
            apple: [{ url: canonical.faviconUrl }],
          };
        } else if (hasStaticIcon) {
          const staticIconUrl = `/og/${safeSlug}/icon-512.png`;
          icons = {
            icon: [
              { url: staticIconUrl, sizes: "512x512", type: "image/png" },
              ...(brand.hasCustomBrand
                ? [{ url: canonical.faviconUrl }]
                : [
                    { url: "/favicon-32x32.png", sizes: "32x32", type: "image/png" },
                    { url: "/favicon.ico", sizes: "any" },
                  ]),
            ],
            shortcut: [{ url: staticIconUrl, type: "image/png" }],
            apple: [{ url: staticIconUrl, sizes: "512x512", type: "image/png" }],
          };
        } else if (brand.hasCustomBrand) {
          icons = {
            icon: [{ url: canonical.faviconUrl }],
            shortcut: [{ url: canonical.faviconUrl }],
            apple: [{ url: canonical.faviconUrl }],
          };
        }

        // On root platform host, let Master Settings supply SEO defaults when profile is generic
        if (effectiveSlug === "default") {
          try {
            const cms = await getOrSeedMasterSettings();
            if (cms.platformNameAr?.trim()) {
              siteName = cms.platformNameAr.trim();
              if (routeKind === "root" || routeKind === "workspace") {
                title = `${cms.platformNameAr.trim()}${cms.platformNameEn?.trim() ? ` | ${cms.platformNameEn.trim()}` : ""}`;
              } else if (routeKind === "portal") {
                title = `بوابة العملاء | ${cms.platformNameAr.trim()}`;
              } else if (routeKind === "commercial") {
                title = `العمليات التجارية والمخزون | ${cms.platformNameAr.trim()}`;
              }
            }
            if (cms.taglineAr?.trim()) {
              description = truncateDescription(cms.taglineAr.trim());
            }
            if (
              !brand.hasCustomBrand &&
              cms.faviconUrl &&
              isSafeMediaUrl(cms.faviconUrl) &&
              !/\.svg(\?|$)/i.test(cms.faviconUrl)
            ) {
              icons = {
                icon: [{ url: cms.faviconUrl }],
                shortcut: [{ url: cms.faviconUrl }],
                apple: [{ url: cms.faviconUrl }],
              };
            }
          } catch {
            // Keep existing defaults if CMS settings are unavailable
          }
        }
      }
    } catch {
      // Preserve safe defaults when headers/DB are unavailable (e.g. static build fallback)
    }
  }

  const normalizedPath = pathname.startsWith("/") ? pathname : `/${pathname}`;
  const canonicalUrl = `${origin}${normalizedPath === "/" ? "/" : normalizedPath}`;
  const absoluteOgImageUrl = ogImagePath.startsWith("http")
    ? ogImagePath
    : `${origin}${ogImagePath}`;

  return {
    metadataBase: new URL(origin),
    title,
    description,
    manifest: "/manifest.webmanifest",
    icons,
    openGraph: {
      type: "website",
      locale: "ar_YE",
      url: canonicalUrl,
      siteName,
      title,
      description,
      images: [
        {
          url: absoluteOgImageUrl,
          secureUrl: absoluteOgImageUrl,
          width: 1200,
          height: 630,
          type: "image/png",
          alt: siteName,
        },
      ],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [absoluteOgImageUrl],
    },
    appleWebApp: {
      capable: true,
      statusBarStyle: "black-translucent",
      title: siteName,
    },
  };
}
