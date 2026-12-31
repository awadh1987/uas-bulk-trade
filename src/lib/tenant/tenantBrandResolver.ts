import type { UasEnterpriseProfile } from "@/types/uas";
import {
  DEFAULT_TAGLINE_AR,
  DEFAULT_TAGLINE_EN,
  DEFAULT_UAS_FAVICON_URL,
  DEFAULT_UAS_LOGO_URL,
  buildSvgMonogramFaviconDataUrl,
  formatSlugAsEnglishTitle,
  isDefaultUasAssetUrl,
  resolveBrandDisplayName,
  resolveBrandMonogram,
  resolveCustomFaviconUrl,
  resolveCustomLogoUrl,
} from "@/lib/branding";
import {
  COMMERCIAL_ABOUT_MISSION_AR,
  COMMERCIAL_ABOUT_MISSION_EN,
  COMMERCIAL_HERO_BADGE_AR,
  COMMERCIAL_HERO_BADGE_EN,
  COMMERCIAL_HERO_SUBTITLE_AR,
  COMMERCIAL_HERO_SUBTITLE_EN,
  COMMERCIAL_HERO_TITLE_AR,
  COMMERCIAL_HERO_TITLE_EN,
  COMMERCIAL_TAGLINE_AR,
  COMMERCIAL_TAGLINE_EN,
} from "@/lib/commercialLandingCopy";

const HEX_COLOR_RE = /^#[0-9A-Fa-f]{6}$/;

const PLATFORM_SAAS_COPY_SET = new Set<string>(
  [
    COMMERCIAL_TAGLINE_AR,
    COMMERCIAL_TAGLINE_EN,
    COMMERCIAL_HERO_BADGE_AR,
    COMMERCIAL_HERO_BADGE_EN,
    COMMERCIAL_HERO_TITLE_AR,
    COMMERCIAL_HERO_TITLE_EN,
    COMMERCIAL_HERO_SUBTITLE_AR,
    COMMERCIAL_HERO_SUBTITLE_EN,
    COMMERCIAL_ABOUT_MISSION_AR,
    COMMERCIAL_ABOUT_MISSION_EN,
    DEFAULT_TAGLINE_AR,
    DEFAULT_TAGLINE_EN,
  ]
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
);

const PLATFORM_SAAS_COPY_RE =
  /(تمكين المنشآت التجارية|كتالوج أصناف متعدد الوحدات \(جملة ومجزأ\)|المنصة المتكاملة لتجارة الجملة والتجزئة وإدارة المستودعات|Empowering wholesale and partial-goods merchants|Multi-unit bulk & partial catalog|Unified Platform for Wholesale & Partial Goods Trading|منظومة مالية ومحاسبية مؤسسية|Financial & Accounting Enterprise System)/i;

export function isPlatformSaasCopy(raw?: string | null): boolean {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return false;
  if (PLATFORM_SAAS_COPY_SET.has(trimmed.toLowerCase())) return true;
  return PLATFORM_SAAS_COPY_RE.test(trimmed);
}

export interface TenantBrandInputMeta {
  slug?: string | null;
  nameAr?: string | null;
  nameEn?: string | null;
  companyName?: string | null;
  logoUrl?: string | null;
  brandColor?: string | null;
  taglineAr?: string | null;
  taglineEn?: string | null;
}

export interface CanonicalTenantBrand {
  tenantSlug: string;
  isTenantHost: boolean;
  whiteLabelEnabled: boolean;
  nameAr: string;
  nameEn: string;
  brandShortMark: string;
  primaryColor: string;
  accentColor: string;
  hasCustomLogo: boolean;
  hasCustomFavicon: boolean;
  /** Real uploaded company logo URL (or `data:` URI), null if none uploaded */
  uploadedLogoUrl: string | null;
  /** Real uploaded favicon URL (or `data:` URI), null if none uploaded */
  uploadedFaviconUrl: string | null;
  /** Safe public URL to render for logo (`<img>`), never "UAS" on tenant hosts */
  logoUrl: string;
  /** Safe public URL to render for browser tab favicon, never "UAS" on tenant hosts */
  faviconUrl: string;
  /** Tenant's tagline / short brand subtitle (never platform SaaS slogan on tenant hosts) */
  taglineAr: string;
  taglineEn: string;
  /** Tenant storefront/meta description (never platform SaaS slogan on tenant hosts) */
  descriptionAr: string;
  descriptionEn: string;
  /** True if tenant has its own custom non-SaaS tagline saved */
  hasCustomTagline: boolean;
  /** Asset version token extracted from uploaded URLs for cache busting */
  assetVersion: string | null;
}

function extractVersion(url?: string | null): string | null {
  if (!url || url.startsWith("data:")) return null;
  const idx = url.indexOf("?");
  if (idx < 0) return null;
  const sp = new URLSearchParams(url.slice(idx + 1));
  const v = (sp.get("v") || "").trim();
  return v || null;
}

function normalizeColor(raw?: string | null): string | null {
  const clean = String(raw || "").trim();
  return HEX_COLOR_RE.test(clean) ? clean.toLowerCase() : null;
}

function buildTenantMonogramMark(nameEn: string, nameAr: string, slug: string, profile?: Partial<UasEnterpriseProfile> | null): string {
  const explicit = String(profile?.brandShortMark || "").trim();
  if (explicit) return explicit.slice(0, 4);

  const source = (nameAr || nameEn || formatSlugAsEnglishTitle(slug) || "CO")
    .replace(/\bUAS\b/gi, "")
    .replace(/Unified Accounting System/gi, "")
    .replace(/^(وكالة|شركة|مؤسسة|متجر|تموينات|محلات)\s+/u, "")
    .trim();
  const words = source.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    const isAscii = /^[a-z0-9]/i.test(words[0]);
    if (isAscii) {
      return `${words[0][0] ?? ""}${words[1][0] ?? ""}`.toUpperCase().slice(0, 3);
    }
    return words[0].slice(0, 1);
  }
  if (/^[a-z0-9]/i.test(source)) {
    return source.slice(0, 2).toUpperCase();
  }
  return (source || slug || "CO").slice(0, 1);
}

/**
 * Single canonical brand resolver for every tenant surface (Marketplaces, Landing, Admin, Portal, Metadata).
 * - Never returns the generic "UAS" logo/favicon for a non-default tenant host.
 * - Never returns the platform SaaS marketing slogan for a non-default tenant host.
 */
export function resolveTenantBrand(
  profile?: Partial<UasEnterpriseProfile> | null,
  tenantSlug?: string | null,
  meta?: TenantBrandInputMeta | null
): CanonicalTenantBrand {
  const cleanSlug = String(tenantSlug || meta?.slug || profile?.tenantSlug || "")
    .trim()
    .toLowerCase();
  const isTenantHost = Boolean(cleanSlug && cleanSlug !== "default");
  const whiteLabelEnabled = Boolean(profile?.whiteLabelEnabled);

  const primaryColor =
    normalizeColor(profile?.primaryColor) ||
    normalizeColor(profile?.brandColor) ||
    normalizeColor(meta?.brandColor) ||
    "#059669";
  const accentColor =
    normalizeColor(profile?.accentColor) ||
    primaryColor;

  const fallbackNameAr =
    (profile?.whiteLabelEnabled ? profile.brandDisplayNameAr : null)?.trim() ||
    profile?.legalNameAr?.trim() ||
    meta?.nameAr?.trim() ||
    meta?.companyName?.trim() ||
    resolveBrandDisplayName(profile, "ar", cleanSlug || null);
  const fallbackNameEn =
    (profile?.whiteLabelEnabled ? profile.brandDisplayNameEn : null)?.trim() ||
    profile?.legalNameEn?.trim() ||
    meta?.nameEn?.trim() ||
    meta?.companyName?.trim() ||
    resolveBrandDisplayName(profile, "en", cleanSlug || null);

  const nameAr = fallbackNameAr || (isTenantHost ? cleanSlug : "منصة التجارة الموحدة");
  const nameEn = fallbackNameEn || (isTenantHost ? formatSlugAsEnglishTitle(cleanSlug) || cleanSlug : "UAS | Trading Online");

  const brandShortMark = isTenantHost
    ? buildTenantMonogramMark(nameEn, nameAr, cleanSlug, profile)
    : resolveBrandMonogram(profile);

  // Uploaded logo priority: EnterpriseProfile (light -> enterpriseLogoCustomUrl -> logoUrl -> dark) -> Tenant metadata
  const profileLogo = resolveCustomLogoUrl(profile, "light") || resolveCustomLogoUrl(profile, "dark");
  const metaLogo =
    meta?.logoUrl && !isDefaultUasAssetUrl(meta.logoUrl) ? meta.logoUrl.trim() : null;
  const uploadedLogoUrl = profileLogo || metaLogo || null;

  // Uploaded favicon priority: EnterpriseProfile faviconUrl
  const uploadedFaviconUrl = resolveCustomFaviconUrl(profile);

  const hasCustomLogo = Boolean(uploadedLogoUrl);
  const hasCustomFavicon = Boolean(uploadedFaviconUrl);
  const assetVersion = extractVersion(uploadedFaviconUrl) || extractVersion(uploadedLogoUrl);

  const monogramDataUrl = buildSvgMonogramFaviconDataUrl(
    brandShortMark,
    primaryColor,
    accentColor
  );

  // Safe public logo URL
  let logoUrl: string;
  if (uploadedLogoUrl) {
    if (uploadedLogoUrl.startsWith("data:")) {
      logoUrl = isTenantHost
        ? `/api/public/tenant/logo?slug=${encodeURIComponent(cleanSlug)}${assetVersion ? `&v=${encodeURIComponent(assetVersion)}` : ""}`
        : uploadedLogoUrl;
    } else {
      logoUrl = uploadedLogoUrl;
    }
  } else {
    logoUrl = isTenantHost ? monogramDataUrl : DEFAULT_UAS_LOGO_URL;
  }

  // Safe public favicon URL (always served through /api/public/tenant-favicon on tenant hosts)
  let faviconUrl: string;
  if (isTenantHost) {
    const qs = new URLSearchParams({ slug: cleanSlug });
    if (assetVersion) qs.set("v", assetVersion);
    faviconUrl = `/api/public/tenant-favicon?${qs.toString()}`;
  } else if (hasCustomFavicon && uploadedFaviconUrl) {
    faviconUrl = uploadedFaviconUrl.startsWith("data:")
      ? "/api/public/tenant-favicon"
      : uploadedFaviconUrl;
  } else if (hasCustomLogo) {
    faviconUrl = "/api/public/tenant-favicon";
  } else {
    faviconUrl = DEFAULT_UAS_FAVICON_URL;
  }

  // Tagline & Description: strictly exclude SaaS placeholder copy on tenant hosts
  const pickTenantText = (...candidates: Array<string | null | undefined>): string => {
    for (const c of candidates) {
      const clean = String(c || "").trim();
      if (!clean) continue;
      if (isTenantHost && isPlatformSaasCopy(clean)) continue;
      return clean;
    }
    return "";
  };

  const rawTaglineAr = pickTenantText(profile?.taglineAr, meta?.taglineAr);
  const rawTaglineEn = pickTenantText(profile?.taglineEn, meta?.taglineEn);
  const hasCustomTagline = Boolean(rawTaglineAr || rawTaglineEn);

  const taglineAr =
    rawTaglineAr ||
    (isTenantHost
      ? `متجر جملة وتجزئة معتمد • طلب سريع وواتساب`
      : COMMERCIAL_TAGLINE_AR);
  const taglineEn =
    rawTaglineEn ||
    (isTenantHost
      ? `Verified wholesale & retail storefront • Fast cart & WhatsApp`
      : COMMERCIAL_TAGLINE_EN);

  const descriptionAr =
    rawTaglineAr ||
    pickTenantText(profile?.aboutMissionAr, profile?.heroSubtitleAr) ||
    (isTenantHost
      ? `تصفح أصناف وعروض ${nameAr} المباشرة للجملة والتجزئة مع طلب فوري عبر السلة أو واتساب.`
      : COMMERCIAL_HERO_SUBTITLE_AR);
  const descriptionEn =
    rawTaglineEn ||
    pickTenantText(profile?.aboutMissionEn, profile?.heroSubtitleEn) ||
    (isTenantHost
      ? `Shop wholesale & retail offers directly from ${nameEn} with fast cart & WhatsApp ordering.`
      : COMMERCIAL_HERO_SUBTITLE_EN);

  return {
    tenantSlug: cleanSlug || "default",
    isTenantHost,
    whiteLabelEnabled,
    nameAr,
    nameEn,
    brandShortMark,
    primaryColor,
    accentColor,
    hasCustomLogo,
    hasCustomFavicon,
    uploadedLogoUrl,
    uploadedFaviconUrl,
    logoUrl,
    faviconUrl,
    taglineAr,
    taglineEn,
    descriptionAr,
    descriptionEn,
    hasCustomTagline,
    assetVersion,
  };
}
