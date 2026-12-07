import type { LanguageCode, UasEnterpriseProfile } from "@/types/uas";

export const DEFAULT_TAGLINE_AR = "منظومة مالية ومحاسبية مؤسسية";
export const DEFAULT_TAGLINE_EN = "Financial & Accounting Enterprise System";
export const DEFAULT_TAB_TITLE = "UAS | Trading Online";
export const DEFAULT_UAS_LOGO_URL = "/uas-logo.png";
export const DEFAULT_UAS_FAVICON_URL = "/favicon-32x32.png";
export const DEFAULT_UAS_APPLE_ICON_URL = "/apple-touch-icon.png";

const DEFAULT_UAS_ASSET_PATHS = new Set<string>([
  "/uas-logo.png",
  "/favicon.ico",
  "/favicon-16x16.png",
  "/favicon-32x32.png",
  "/apple-touch-icon.png",
  "/icons/apple-touch-icon.png",
  "/icons/apple-touch-icon-180x180.png",
  "/icons/icon-192.png",
  "/icons/icon-192x192.png",
  "/icons/icon-512.png",
  "/icons/icon-512x512.png",
  "/icons/icon-maskable-512.png",
  "/icons/icon.png",
  "/icons/icon.svg",
  "/icons/uas-logo.png",
]);

const ARABIC_CHAR_REGEX = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]+/g;

const GENERIC_EN_PLACEHOLDERS = new Set<string>([
  "enterprise name",
  "enterprise legal name",
  "unified accounting system",
  "unified accounting system (default)",
  "unified accounting system (uas)",
  "unified accounting system (uas enterprise)",
  "uas",
  "uas enterprise",
  "uas accounting system",
  "accounting system",
  "default",
  "(default)",
  "(uas)",
  "uas | trading online",
  "trading online",
  "uas wholesale & partial goods trading platform",
]);

const GENERIC_AR_PLACEHOLDERS = new Set<string>([
  "اسم المنشأة",
  "النظام المحاسبي الموحد",
  "منظومة uas المحاسبية",
  "منظومة uas المحاسبية والمالية الذكية",
  "منصة تجارة الجملة والتجزئة الموحدة (uas)",
  "منصة تجارة الجملة والتجزئة الموحدة | uas",
]);

const HEX_COLOR_RE = /^#[0-9A-Fa-f]{6}$/;
const ALLOWED_SURFACE_THEMES = new Set<string>(["light", "dark", "system", "emerald", "royal"]);

const ALLOWED_LOCAL_ASSET_PREFIXES = [
  "/api/public/tenant/logo",
  "/api/public/tenant/favicon",
  "/api/public/tenant/asset",
  "/icons/",
  "/branding/",
  "/uploads/branding/",
];

const ALLOWED_STATIC_ICON_FILES = new Set<string>([
  "/uas-logo.png",
  "/favicon.ico",
  "/favicon-16x16.png",
  "/favicon-32x32.png",
  "/apple-touch-icon.png",
]);

export function validateHexColor(raw: unknown): { ok: true; value: string | null } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== "string") {
    return { ok: false, error: "INVALID_HEX_COLOR: Color value must be a string." };
  }
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: null };
  if (!HEX_COLOR_RE.test(trimmed)) {
    return {
      ok: false,
      error: `INVALID_HEX_COLOR: "${trimmed}" must match #RRGGBB hex format.`,
    };
  }
  return { ok: true, value: trimmed.toLowerCase() };
}

export function validateSurfaceThemeDefault(
  raw: unknown
): { ok: true; value: string | null } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== "string") {
    return { ok: false, error: "INVALID_SURFACE_THEME: Surface theme must be a string." };
  }
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return { ok: true, value: null };
  if (!ALLOWED_SURFACE_THEMES.has(trimmed)) {
    return {
      ok: false,
      error: `INVALID_SURFACE_THEME: "${trimmed}" must be one of light, dark, system, emerald, royal.`,
    };
  }
  return { ok: true, value: trimmed };
}

export function validateBrandShortMark(
  raw: unknown
): { ok: true; value: string | null } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== "string") {
    return { ok: false, error: "INVALID_BRAND_SHORT_MARK: Short mark must be a string." };
  }
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: null };
  if (trimmed.length > 6 || /[<>]/.test(trimmed)) {
    return {
      ok: false,
      error: "INVALID_BRAND_SHORT_MARK: Short mark must be 1-6 characters without angle brackets.",
    };
  }
  return { ok: true, value: trimmed };
}

export function validateSafeBrandAssetUrl(
  raw: unknown
): { ok: true; value: string | null } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== "string") {
    return { ok: false, error: "INVALID_ASSET_URL: Asset path must be a string." };
  }
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: null };

  // 1. Validate safe inline image data URLs (SVG checked for scripts/event handlers)
  if (trimmed.toLowerCase().startsWith("data:")) {
    const match = trimmed.match(/^data:(image\/(?:png|jpeg|jpg|webp|svg\+xml|x-icon|vnd\.microsoft\.icon|gif))(?:;charset=[^;,]+)?(;base64)?,(.*)$/is);
    if (!match) {
      return {
        ok: false,
        error: "INVALID_ASSET_URL: Unsupported data URL media type.",
      };
    }
    const mime = match[1].toLowerCase();
    const isBase64 = Boolean(match[2]);
    const payload = match[3] || "";
    let bytes: Buffer;
    try {
      bytes = isBase64
        ? Buffer.from(payload, "base64")
        : Buffer.from(decodeURIComponent(payload), "utf8");
    } catch {
      return { ok: false, error: "INVALID_ASSET_URL: Malformed data URL payload." };
    }
    if (bytes.length === 0 || bytes.length > 1024 * 1024) {
      return { ok: false, error: "INVALID_ASSET_URL: Image payload must be between 1 byte and 1 MB." };
    }
    if (mime === "image/svg+xml") {
      const lowerSvg = bytes.toString("utf8", 0, Math.min(bytes.length, 65536)).toLowerCase();
      if (
        lowerSvg.includes("<script") ||
        lowerSvg.includes("<foreignobject") ||
        lowerSvg.includes("javascript:") ||
        /\bon[a-z]+\s*=/.test(lowerSvg)
      ) {
        return {
          ok: false,
          error: "UNSAFE_SVG_ASSET: SVG asset contains disallowed active scripting content.",
        };
      }
    }
    return { ok: true, value: trimmed };
  }

  // 2. Reject protocol-relative, external URLs, traversal, backslashes, or null bytes
  if (
    trimmed.startsWith("//") ||
    !trimmed.startsWith("/") ||
    trimmed.includes("\\") ||
    trimmed.includes("\0") ||
    trimmed.includes("..") ||
    /%2e|%2f|%5c/i.test(trimmed)
  ) {
    return {
      ok: false,
      error: "INVALID_ASSET_URL: Asset URL must be a safe local tenant asset path or sanitized image data URL.",
    };
  }

  const pathOnly = trimmed.split("?")[0].split("#")[0].toLowerCase();
  const isAllowedPath =
    ALLOWED_STATIC_ICON_FILES.has(pathOnly) ||
    ALLOWED_LOCAL_ASSET_PREFIXES.some((prefix) => pathOnly.startsWith(prefix));
  if (!isAllowedPath) {
    return {
      ok: false,
      error: "INVALID_ASSET_URL: Asset path must reference an uploaded tenant branding asset or approved local icon path.",
    };
  }

  return { ok: true, value: trimmed };
}

export function isDefaultUasAssetUrl(rawUrl?: string | null): boolean {
  const clean = (rawUrl || "").trim();
  if (!clean) return true;
  const withoutQuery = clean.split("?")[0].split("#")[0].toLowerCase();
  return DEFAULT_UAS_ASSET_PATHS.has(withoutQuery);
}

export function resolveCustomLogoUrl(
  profile?: Partial<UasEnterpriseProfile> | null,
  surfaceMode: "light" | "dark" = "light"
): string | null {
  if (!profile) return null;
  if (surfaceMode === "dark") {
    const darkUrl = (profile.logoDarkUrl || "").trim();
    if (darkUrl && !isDefaultUasAssetUrl(darkUrl)) return darkUrl;
  }
  const lightUrl = (profile.logoLightUrl || "").trim();
  if (lightUrl && !isDefaultUasAssetUrl(lightUrl)) return lightUrl;
  if (surfaceMode === "light") {
    const darkFallback = (profile.logoDarkUrl || "").trim();
    if (darkFallback && !isDefaultUasAssetUrl(darkFallback)) return darkFallback;
  }
  const entCustom = (profile.enterpriseLogoCustomUrl || "").trim();
  if (entCustom && !isDefaultUasAssetUrl(entCustom)) {
    return entCustom;
  }
  const logoUrl = (profile.logoUrl || "").trim();
  if (logoUrl && !isDefaultUasAssetUrl(logoUrl)) {
    return logoUrl;
  }
  return null;
}

export function resolveCustomFaviconUrl(
  profile?: Partial<UasEnterpriseProfile> | null
): string | null {
  if (!profile) return null;
  const fav = (profile.faviconUrl || "").trim();
  if (fav && !isDefaultUasAssetUrl(fav)) {
    return fav;
  }
  return null;
}

export function resolveBrandDisplayName(
  profile?: Partial<UasEnterpriseProfile> | null,
  lang: LanguageCode = "ar",
  tenantSlug?: string | null
): string {
  const isWhiteLabel = Boolean(profile?.whiteLabelEnabled);
  const customAr = (profile?.brandDisplayNameAr || "").trim();
  const customEn = (profile?.brandDisplayNameEn || "").trim();
  const legalAr = (profile?.legalNameAr || "").trim();
  const legalEn = (profile?.legalNameEn || "").trim();
  const slugFallback = formatSlugAsEnglishTitle(tenantSlug || profile?.tenantSlug);

  if (lang === "ar") {
    if (customAr) return customAr;
    if (legalAr && (!isWhiteLabel || !GENERIC_AR_PLACEHOLDERS.has(legalAr.toLowerCase()))) {
      return legalAr;
    }
    if (customEn) return customEn;
    if (isWhiteLabel) {
      return slugFallback || (legalEn && !GENERIC_EN_PLACEHOLDERS.has(legalEn.toLowerCase()) ? legalEn : "بوابة الأعمال");
    }
    return legalAr || "النظام المحاسبي الموحد";
  }

  if (customEn) return customEn;
  const strippedLegalEn = sanitizeEnglishBrandText(legalEn);
  if (strippedLegalEn && (!isWhiteLabel || !GENERIC_EN_PLACEHOLDERS.has(strippedLegalEn.toLowerCase()))) {
    return strippedLegalEn;
  }
  if (isWhiteLabel) {
    return slugFallback || "Enterprise Portal";
  }
  return strippedLegalEn || "UAS | Trading Online";
}

export function resolveBrandMonogram(
  profile?: Partial<UasEnterpriseProfile> | null,
  fallbackLogoText?: string | null
): string {
  const shortMark = (profile?.brandShortMark || "").trim();
  if (shortMark) return shortMark.slice(0, 6);

  if (profile?.whiteLabelEnabled) {
    const source = (
      profile.brandDisplayNameEn ||
      profile.brandDisplayNameAr ||
      profile.legalNameEn ||
      profile.legalNameAr ||
      formatSlugAsEnglishTitle(profile.tenantSlug) ||
      "CO"
    ).trim();
    const cleanSource = source
      .replace(/\bUAS\b/gi, "")
      .replace(/Unified Accounting System/gi, "")
      .trim();
    const words = (cleanSource || source).split(/\s+/).filter(Boolean);
    if (words.length >= 2) {
      return `${words[0][0] ?? ""}${words[1][0] ?? ""}`.toUpperCase().slice(0, 4) || "CO";
    }
    return (cleanSource || source).slice(0, 3).toUpperCase() || "CO";
  }

  return (fallbackLogoText || "UAS").slice(0, 4);
}

export function buildSvgMonogramMarkup(
  shortMark: string,
  primaryColor?: string | null,
  accentColor?: string | null
): string {
  const safeMark = String(shortMark || "CO")
    .trim()
    .slice(0, 4)
    .replace(/[<>&"']/g, "");
  const p = HEX_COLOR_RE.test((primaryColor || "").trim()) ? primaryColor!.trim() : "#059669";
  const a = HEX_COLOR_RE.test((accentColor || "").trim()) ? accentColor!.trim() : p;
  const fontSize = safeMark.length >= 3 ? 20 : 26;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${p}"/><stop offset="100%" stop-color="${a}"/></linearGradient></defs><rect width="64" height="64" rx="14" fill="url(#bg)"/><text x="32" y="40" text-anchor="middle" fill="#ffffff" font-family="Arial,sans-serif" font-weight="900" font-size="${fontSize}">${safeMark}</text></svg>`;
}

export function buildSvgMonogramFaviconDataUrl(
  shortMark: string,
  primaryColor?: string | null,
  accentColor?: string | null
): string {
  const svg = buildSvgMonogramMarkup(shortMark, primaryColor, accentColor);
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

export function resolveEffectiveTagline(
  profile?: Partial<UasEnterpriseProfile> | null,
  lang: LanguageCode = "ar"
): string {
  const raw =
    lang === "ar"
      ? (profile?.taglineAr || "").trim()
      : (profile?.taglineEn || "").trim();
  if (raw) return raw;
  return lang === "ar" ? DEFAULT_TAGLINE_AR : DEFAULT_TAGLINE_EN;
}

export function stripArabicChars(input: string): string {
  return input
    .replace(ARABIC_CHAR_REGEX, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s|•\-–—/]+|[\s|•\-–—/]+$/g, "")
    .trim();
}

export function sanitizeEnglishBrandText(input: string): string {
  return stripArabicChars(input)
    .replace(/\(\s*(?:default|uas)\s*\)/gi, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s|•\-–—/]+|[\s|•\-–—/]+$/g, "")
    .trim();
}

export function formatSlugAsEnglishTitle(slug?: string | null): string {
  const clean = String(slug || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!clean || clean === "default") return "";
  return clean
    .split("-")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

export interface EffectiveBrandInfo {
  whiteLabelEnabled: boolean;
  brandDisplayNameAr: string;
  brandDisplayNameEn: string;
  brandShortMark: string;
  primaryColor: string;
  accentColor: string;
  surfaceThemeDefault: string | null;
  hasCustomLogo: boolean;
  hasCustomFavicon: boolean;
  hasCustomBrand: boolean;
  customLogoUrl: string | null;
  customFaviconUrl: string | null;
  effectiveLogoUrl: string;
  effectiveLogoLightUrl: string;
  effectiveLogoDarkUrl: string;
  effectiveFaviconUrl: string;
  derivedFaviconFromLogo: boolean;
  tabTitleEn: string;
  taglineAr: string;
  taglineEn: string;
}

export function resolveEffectiveBrandInfo(
  profile?: Partial<UasEnterpriseProfile> | null,
  tenantSlug?: string | null
): EffectiveBrandInfo {
  const effectiveSlug =
    (tenantSlug || profile?.tenantSlug || "").trim().toLowerCase() || null;
  const isTenantWorkspace = Boolean(effectiveSlug && effectiveSlug !== "default");
  const whiteLabelEnabled = Boolean(profile?.whiteLabelEnabled);

  const primaryColor =
    HEX_COLOR_RE.test((profile?.primaryColor || "").trim())
      ? profile!.primaryColor!.trim().toLowerCase()
      : HEX_COLOR_RE.test((profile?.brandColor || "").trim())
        ? profile!.brandColor!.trim().toLowerCase()
        : "#059669";
  const accentColor =
    HEX_COLOR_RE.test((profile?.accentColor || "").trim())
      ? profile!.accentColor!.trim().toLowerCase()
      : primaryColor;
  const brandShortMark = resolveBrandMonogram(profile);
  const brandDisplayNameAr = resolveBrandDisplayName(profile, "ar", effectiveSlug);
  const brandDisplayNameEn = resolveBrandDisplayName(profile, "en", effectiveSlug);

  const customLogoLightUrl = resolveCustomLogoUrl(profile, "light");
  const customLogoDarkUrl = resolveCustomLogoUrl(profile, "dark");
  const customLogoUrl = customLogoLightUrl || customLogoDarkUrl;
  const customFaviconUrl = resolveCustomFaviconUrl(profile);
  const hasCustomLogo = Boolean(customLogoUrl);
  const hasCustomFavicon = Boolean(customFaviconUrl);
  const derivedFaviconFromLogo = !hasCustomFavicon && hasCustomLogo;
  const hasCustomBrand = whiteLabelEnabled || hasCustomLogo || hasCustomFavicon;

  const slugQuery = isTenantWorkspace && effectiveSlug ? `?slug=${encodeURIComponent(effectiveSlug)}` : "";
  const monogramDataUrl = buildSvgMonogramFaviconDataUrl(brandShortMark, primaryColor, accentColor);

  const toPublicImage = (raw: string | null, fallbackEndpoint: string) => {
    if (!raw) return whiteLabelEnabled ? monogramDataUrl : DEFAULT_UAS_LOGO_URL;
    if (raw.startsWith("data:")) {
      return isTenantWorkspace ? `${fallbackEndpoint}${slugQuery}` : raw;
    }
    return raw;
  };

  const effectiveLogoLightUrl = toPublicImage(customLogoLightUrl, "/api/public/tenant/logo");
  const effectiveLogoDarkUrl = toPublicImage(customLogoDarkUrl, "/api/public/tenant/logo");
  const effectiveLogoUrl = effectiveLogoLightUrl;

  const extractVersionParam = (url?: string | null): string => {
    if (!url || url.startsWith("data:")) return "";
    const qIdx = url.indexOf("?");
    if (qIdx < 0) return "";
    const params = new URLSearchParams(url.slice(qIdx + 1));
    return (params.get("v") || "").trim();
  };

  let effectiveFaviconUrl = whiteLabelEnabled ? monogramDataUrl : DEFAULT_UAS_FAVICON_URL;
  if (hasCustomFavicon) {
    effectiveFaviconUrl = customFaviconUrl!.startsWith("data:")
      ? `/api/public/tenant/favicon${slugQuery}`
      : customFaviconUrl!;
  } else if (hasCustomLogo) {
    const ver = extractVersionParam(customLogoUrl);
    const params = new URLSearchParams();
    if (isTenantWorkspace && effectiveSlug) params.set("slug", effectiveSlug);
    if (ver) params.set("v", ver);
    const qs = params.toString();
    effectiveFaviconUrl = `/api/public/tenant/favicon${qs ? `?${qs}` : ""}`;
  } else if (whiteLabelEnabled && isTenantWorkspace && effectiveSlug) {
    effectiveFaviconUrl = `/api/public/tenant/favicon?slug=${encodeURIComponent(effectiveSlug)}`;
  }

  const tabTitleEn = buildEnglishTabTitle(profile, effectiveSlug);

  return {
    whiteLabelEnabled,
    brandDisplayNameAr,
    brandDisplayNameEn,
    brandShortMark,
    primaryColor,
    accentColor,
    surfaceThemeDefault: (profile?.surfaceThemeDefault || "").trim() || null,
    hasCustomLogo,
    hasCustomFavicon,
    hasCustomBrand,
    customLogoUrl,
    customFaviconUrl,
    effectiveLogoUrl,
    effectiveLogoLightUrl,
    effectiveLogoDarkUrl,
    effectiveFaviconUrl,
    derivedFaviconFromLogo,
    tabTitleEn,
    taglineAr: resolveEffectiveTagline(profile, "ar"),
    taglineEn: resolveEffectiveTagline(profile, "en"),
  };
}

/**
 * Computes an English-only browser `<title>` for any tenant or the default UAS brand.
 * Never returns Arabic characters, regardless of active UI locale (`ar` / `en`).
 */
export function buildEnglishTabTitle(
  profile?: Partial<UasEnterpriseProfile> | null,
  tenantSlug?: string | null
): string {
  const cleanSlug = (tenantSlug || profile?.tenantSlug || "").trim().toLowerCase();
  const isTenantWorkspace = Boolean(cleanSlug && cleanSlug !== "default");
  const isWhiteLabel = Boolean(profile?.whiteLabelEnabled);

  const rawBrandEn = sanitizeEnglishBrandText(String(profile?.brandDisplayNameEn || ""));
  const rawLegalEn = sanitizeEnglishBrandText(String(profile?.legalNameEn || ""));
  const candidateEn = rawBrandEn || rawLegalEn;
  const isMeaningfulEn =
    Boolean(candidateEn) && !GENERIC_EN_PLACEHOLDERS.has(candidateEn.toLowerCase());

  if (isWhiteLabel) {
    if (isMeaningfulEn) return candidateEn;
    const slugTitle = formatSlugAsEnglishTitle(cleanSlug);
    return slugTitle || "Enterprise Portal";
  }

  const hasCustomAssets =
    Boolean(resolveCustomLogoUrl(profile)) || Boolean(resolveCustomFaviconUrl(profile));

  if (isTenantWorkspace) {
    const tenantEnglishName = isMeaningfulEn
      ? candidateEn
      : formatSlugAsEnglishTitle(cleanSlug);
    if (tenantEnglishName) {
      return hasCustomAssets ? tenantEnglishName : `${tenantEnglishName} | UAS`;
    }
    return DEFAULT_TAB_TITLE;
  }

  if (isMeaningfulEn) {
    return hasCustomAssets ? candidateEn : `${candidateEn} | UAS`;
  }

  return DEFAULT_TAB_TITLE;
}
