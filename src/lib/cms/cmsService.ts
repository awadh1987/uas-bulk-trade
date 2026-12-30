import { NextRequest, NextResponse } from "next/server";
import { defaultPrisma } from "@/lib/prisma";
import { consumeSlidingRateLimit, extractTrustedClientIp } from "@/lib/security/clientIp";
import {
  isSafeActionUrl,
  isSafeMediaUrl,
  isValidHexColor,
  isValidPolicySlug,
  sanitizePlainText,
} from "@/lib/security/safeUrl";
import { sanitizeEmailHtml } from "./emailTemplateEngine";
import {
  DEFAULT_LANDING_SECTIONS,
  DEFAULT_MASTER_SETTINGS,
  DEFAULT_POLICY_PAGES,
} from "./cmsDefaults";
import {
  PLATFORM_TENANT_SLUG,
  type BroadcastSeverity,
  type BroadcastTargetScope,
  type CmsLandingSectionDto,
  type CmsLocale,
  type CmsPolicyPageDto,
  type CmsPolicyPageSummaryDto,
  type PlatformMasterSettingsDto,
  type PublicMasterSettingsDto,
  type PolicySectionBlock,
  type SystemBroadcastDto,
} from "./cmsTypes";

const PROTECTED_POLICY_SLUGS = new Set(["privacy", "terms"]);

export function toPublicMasterSettings(
  s: PlatformMasterSettingsDto
): PublicMasterSettingsDto {
  return {
    platformNameAr: s.platformNameAr,
    platformNameEn: s.platformNameEn,
    taglineAr: s.taglineAr,
    taglineEn: s.taglineEn,
    logoLightUrl: s.logoLightUrl,
    logoDarkUrl: s.logoDarkUrl,
    faviconUrl: s.faviconUrl,
    loginBannerUrl: s.loginBannerUrl,
    primaryColor: s.primaryColor,
    secondaryColor: s.secondaryColor,
    accentColor: s.accentColor,
    defaultTheme: s.defaultTheme,
    supportEmail: s.supportEmail,
    supportPhone: s.supportPhone,
    supportWhatsApp: s.supportWhatsApp,
    footerLocationAr: s.footerLocationAr,
    footerLocationEn: s.footerLocationEn,
    footerCopyrightAr: s.footerCopyrightAr,
    footerCopyrightEn: s.footerCopyrightEn,
    legalTermsUrl: isSafeActionUrl(s.legalTermsUrl) ? s.legalTermsUrl : "/terms",
    privacyPolicyUrl: isSafeActionUrl(s.privacyPolicyUrl) ? s.privacyPolicyUrl : "/privacy",
    enableSovereigntyBadge: s.enableSovereigntyBadge,
    sovereigntyBadgeTitleAr: s.sovereigntyBadgeTitleAr,
    sovereigntyBadgeTitleEn: s.sovereigntyBadgeTitleEn,
    sovereigntyBadgeTextAr: s.sovereigntyBadgeTextAr,
    sovereigntyBadgeTextEn: s.sovereigntyBadgeTextEn,
    dataResidencyRegion: s.dataResidencyRegion,
    emailRecoveryEnabled: s.emailRecoveryEnabled,
    smsRecoveryEnabled: s.smsRecoveryEnabled,
    updatedAt: s.updatedAt,
  };
}

const ALLOWED_SECTION_KEYS = new Set([
  "hero",
  "features",
  "metrics",
  "faq",
  "footer",
  "pricing",
  "testimonials",
  "about",
]);

const ALLOWED_SEVERITIES = new Set<BroadcastSeverity>([
  "info",
  "warning",
  "critical",
  "maintenance",
]);

const ALLOWED_SCOPES = new Set<BroadcastTargetScope>(["all", "public", "tenants"]);

export class CmsValidationError extends Error {
  status: number;
  code: string;
  constructor(message: string, status = 400, code = "CMS_VALIDATION_ERROR") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function enforceCmsRateLimit(
  req: NextRequest,
  bucketPrefix: string,
  limit: number,
  windowMs = 60_000
): NextResponse | null {
  const clientIp = extractTrustedClientIp(req);
  const res = consumeSlidingRateLimit(`${bucketPrefix}:${clientIp}`, limit, windowMs);
  if (!res.allowed) {
    return NextResponse.json(
      {
        success: false,
        code: "RATE_LIMITED",
        error: "تم تجاوز حد الطلبات مؤقتاً / Rate limit exceeded",
      },
      {
        status: 429,
        headers: {
          "Retry-After": String(res.retryAfterSec),
          "Cache-Control": "no-store",
        },
      }
    );
  }
  return null;
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function sanitizeJsonValue(val: unknown, depth = 0): unknown {
  if (depth > 5) return null;
  if (val === null || val === undefined) return null;
  if (typeof val === "string") return sanitizePlainText(val, 4000);
  if (typeof val === "number" || typeof val === "boolean") return val;
  if (Array.isArray(val)) return val.slice(0, 50).map((item) => sanitizeJsonValue(item, depth + 1));
  if (typeof val === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>).slice(0, 40)) {
      const cleanKey = sanitizePlainText(k, 80);
      if (!cleanKey) continue;
      if (/url$/i.test(cleanKey) && typeof v === "string") {
        const trimmed = v.trim();
        if (trimmed && !isSafeActionUrl(trimmed) && !isSafeMediaUrl(trimmed)) {
          throw new CmsValidationError(`Unsafe URL rejected for field '${cleanKey}'.`, 400, "UNSAFE_URL");
        }
        out[cleanKey] = trimmed;
      } else {
        out[cleanKey] = sanitizeJsonValue(v, depth + 1);
      }
    }
    return out;
  }
  return null;
}

function mapMasterSettings(row: {
  id: string;
  platformNameAr: string;
  platformNameEn: string;
  taglineAr: string;
  taglineEn: string;
  logoLightUrl: string | null;
  logoDarkUrl: string | null;
  faviconUrl: string | null;
  loginBannerUrl: string | null;
  primaryColor: string;
  secondaryColor: string;
  accentColor: string;
  defaultTheme: string;
  supportEmail: string;
  supportPhone: string;
  supportWhatsApp: string;
  footerLocationAr: string;
  footerLocationEn: string;
  footerCopyrightAr: string;
  footerCopyrightEn: string;
  legalTermsUrl: string;
  privacyPolicyUrl: string;
  enableSovereigntyBadge: boolean;
  sovereigntyBadgeTitleAr: string;
  sovereigntyBadgeTitleEn: string;
  sovereigntyBadgeTextAr: string;
  sovereigntyBadgeTextEn: string;
  emailRecoveryEnabled: boolean;
  smsRecoveryEnabled: boolean;
  emailHeaderHtml: string;
  emailFooterHtml: string;
  emailFromNameAr: string;
  emailFromNameEn: string;
  dataResidencyRegion: string;
  auditRetentionDays: number;
  enforceTenantIsolation: boolean;
  allowTenantCustomDomains: boolean;
  metadataJson: string;
  updatedBy: string | null;
  updatedAt: Date;
}): PlatformMasterSettingsDto {
  return {
    id: row.id,
    platformNameAr: row.platformNameAr,
    platformNameEn: row.platformNameEn,
    taglineAr: row.taglineAr,
    taglineEn: row.taglineEn,
    logoLightUrl: row.logoLightUrl,
    logoDarkUrl: row.logoDarkUrl,
    faviconUrl: row.faviconUrl,
    loginBannerUrl: row.loginBannerUrl,
    primaryColor: row.primaryColor,
    secondaryColor: row.secondaryColor,
    accentColor: row.accentColor,
    defaultTheme: row.defaultTheme,
    supportEmail: row.supportEmail,
    supportPhone: row.supportPhone,
    supportWhatsApp: row.supportWhatsApp,
    footerLocationAr: row.footerLocationAr,
    footerLocationEn: row.footerLocationEn,
    footerCopyrightAr: row.footerCopyrightAr,
    footerCopyrightEn: row.footerCopyrightEn,
    legalTermsUrl: isSafeActionUrl(row.legalTermsUrl) ? row.legalTermsUrl : "/terms",
    privacyPolicyUrl: isSafeActionUrl(row.privacyPolicyUrl) ? row.privacyPolicyUrl : "/privacy",
    enableSovereigntyBadge: row.enableSovereigntyBadge,
    sovereigntyBadgeTitleAr: row.sovereigntyBadgeTitleAr,
    sovereigntyBadgeTitleEn: row.sovereigntyBadgeTitleEn,
    sovereigntyBadgeTextAr: row.sovereigntyBadgeTextAr,
    sovereigntyBadgeTextEn: row.sovereigntyBadgeTextEn,
    emailRecoveryEnabled: row.emailRecoveryEnabled,
    smsRecoveryEnabled: row.smsRecoveryEnabled,
    emailHeaderHtml: row.emailHeaderHtml,
    emailFooterHtml: row.emailFooterHtml,
    emailFromNameAr: row.emailFromNameAr,
    emailFromNameEn: row.emailFromNameEn,
    dataResidencyRegion: row.dataResidencyRegion,
    auditRetentionDays: row.auditRetentionDays,
    enforceTenantIsolation: row.enforceTenantIsolation,
    allowTenantCustomDomains: row.allowTenantCustomDomains,
    metadata: safeJsonParse<Record<string, unknown>>(row.metadataJson, {}),
    updatedBy: row.updatedBy,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function mapLandingSection(row: {
  id: string;
  tenantSlug: string;
  sectionKey: string;
  locale: string;
  title: string;
  subtitle: string;
  contentJson: string;
  sortOrder: number;
  isVisible: boolean;
  updatedBy: string | null;
  updatedAt: Date;
}): CmsLandingSectionDto {
  return {
    id: row.id,
    tenantSlug: row.tenantSlug,
    sectionKey: row.sectionKey,
    locale: row.locale === "en" ? "en" : "ar",
    title: row.title,
    subtitle: row.subtitle,
    content: safeJsonParse<Record<string, unknown>>(row.contentJson, {}),
    sortOrder: row.sortOrder,
    isVisible: row.isVisible,
    updatedBy: row.updatedBy,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function normalizePolicySections(raw: unknown): PolicySectionBlock[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 40).map((entry) => {
    const obj = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
    const toStrArr = (v: unknown) =>
      Array.isArray(v)
        ? v
            .slice(0, 30)
            .map((item) => sanitizePlainText(item, 2000))
            .filter(Boolean)
        : [];
    return {
      headingAr: sanitizePlainText(obj.headingAr, 200),
      headingEn: sanitizePlainText(obj.headingEn, 200),
      paragraphsAr: toStrArr(obj.paragraphsAr),
      paragraphsEn: toStrArr(obj.paragraphsEn),
      bulletsAr: toStrArr(obj.bulletsAr),
      bulletsEn: toStrArr(obj.bulletsEn),
    };
  });
}

function mapPolicyPage(row: {
  id: string;
  tenantSlug: string;
  slug: string;
  titleAr: string;
  titleEn: string;
  summaryAr: string;
  summaryEn: string;
  sectionsJson: string;
  version: string;
  effectiveDate: string;
  isPublished: boolean;
  updatedBy: string | null;
  updatedAt: Date;
}): CmsPolicyPageDto {
  return {
    id: row.id,
    tenantSlug: row.tenantSlug,
    slug: row.slug,
    titleAr: row.titleAr,
    titleEn: row.titleEn,
    summaryAr: row.summaryAr,
    summaryEn: row.summaryEn,
    sections: normalizePolicySections(safeJsonParse<unknown[]>(row.sectionsJson, [])),
    version: row.version,
    effectiveDate: row.effectiveDate,
    isPublished: row.isPublished,
    updatedBy: row.updatedBy,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function mapBroadcast(row: {
  id: string;
  titleAr: string;
  titleEn: string;
  messageAr: string;
  messageEn: string;
  severity: string;
  isActive: boolean;
  startsAt: Date;
  expiresAt: Date | null;
  isDismissible: boolean;
  targetScope: string;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}): SystemBroadcastDto {
  const sev = ALLOWED_SEVERITIES.has(row.severity as BroadcastSeverity)
    ? (row.severity as BroadcastSeverity)
    : "info";
  const scope = ALLOWED_SCOPES.has(row.targetScope as BroadcastTargetScope)
    ? (row.targetScope as BroadcastTargetScope)
    : "all";
  return {
    id: row.id,
    titleAr: row.titleAr,
    titleEn: row.titleEn,
    messageAr: row.messageAr,
    messageEn: row.messageEn,
    severity: sev,
    isActive: row.isActive,
    startsAt: row.startsAt.toISOString(),
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
    isDismissible: row.isDismissible,
    targetScope: scope,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function getOrSeedMasterSettings(): Promise<PlatformMasterSettingsDto> {
  try {
    const existing = await defaultPrisma.platformMasterSettings.findUnique({
      where: { id: "default" },
    });
    if (existing) return mapMasterSettings(existing);

    const created = await defaultPrisma.platformMasterSettings.upsert({
      where: { id: "default" },
      update: {},
      create: {
        id: "default",
        platformNameAr: DEFAULT_MASTER_SETTINGS.platformNameAr,
        platformNameEn: DEFAULT_MASTER_SETTINGS.platformNameEn,
        taglineAr: DEFAULT_MASTER_SETTINGS.taglineAr,
        taglineEn: DEFAULT_MASTER_SETTINGS.taglineEn,
        primaryColor: DEFAULT_MASTER_SETTINGS.primaryColor,
        secondaryColor: DEFAULT_MASTER_SETTINGS.secondaryColor,
        accentColor: DEFAULT_MASTER_SETTINGS.accentColor,
        defaultTheme: DEFAULT_MASTER_SETTINGS.defaultTheme,
        supportEmail: DEFAULT_MASTER_SETTINGS.supportEmail,
        supportPhone: DEFAULT_MASTER_SETTINGS.supportPhone,
        supportWhatsApp: DEFAULT_MASTER_SETTINGS.supportWhatsApp,
        footerLocationAr: DEFAULT_MASTER_SETTINGS.footerLocationAr,
        footerLocationEn: DEFAULT_MASTER_SETTINGS.footerLocationEn,
        footerCopyrightAr: DEFAULT_MASTER_SETTINGS.footerCopyrightAr,
        footerCopyrightEn: DEFAULT_MASTER_SETTINGS.footerCopyrightEn,
        legalTermsUrl: DEFAULT_MASTER_SETTINGS.legalTermsUrl,
        privacyPolicyUrl: DEFAULT_MASTER_SETTINGS.privacyPolicyUrl,
        enableSovereigntyBadge: DEFAULT_MASTER_SETTINGS.enableSovereigntyBadge,
        sovereigntyBadgeTitleAr: DEFAULT_MASTER_SETTINGS.sovereigntyBadgeTitleAr,
        sovereigntyBadgeTitleEn: DEFAULT_MASTER_SETTINGS.sovereigntyBadgeTitleEn,
        sovereigntyBadgeTextAr: DEFAULT_MASTER_SETTINGS.sovereigntyBadgeTextAr,
        sovereigntyBadgeTextEn: DEFAULT_MASTER_SETTINGS.sovereigntyBadgeTextEn,
        metadataJson: "{}",
      },
    });
    return mapMasterSettings(created);
  } catch (err) {
    console.warn("[cmsService] getOrSeedMasterSettings fallback:", err);
    return DEFAULT_MASTER_SETTINGS;
  }
}

export async function updateMasterSettings(
  body: Record<string, unknown>,
  actorEmail: string
): Promise<PlatformMasterSettingsDto> {
  const data: Record<string, unknown> = { updatedBy: sanitizePlainText(actorEmail, 160) };

  const textFields: Array<[string, number]> = [
    ["platformNameAr", 160],
    ["platformNameEn", 160],
    ["taglineAr", 300],
    ["taglineEn", 300],
    ["defaultTheme", 40],
    ["supportEmail", 160],
    ["supportPhone", 60],
    ["supportWhatsApp", 60],
    ["footerLocationAr", 200],
    ["footerLocationEn", 200],
    ["footerCopyrightAr", 260],
    ["footerCopyrightEn", 260],
    ["sovereigntyBadgeTitleAr", 200],
    ["sovereigntyBadgeTitleEn", 200],
    ["sovereigntyBadgeTextAr", 800],
    ["sovereigntyBadgeTextEn", 800],
  ];

  for (const [field, maxLen] of textFields) {
    if (body[field] !== undefined) {
      data[field] = sanitizePlainText(body[field], maxLen);
    }
  }

  for (const colorField of ["primaryColor", "secondaryColor", "accentColor"]) {
    if (body[colorField] !== undefined) {
      const val = String(body[colorField] ?? "").trim();
      if (val && !isValidHexColor(val)) {
        throw new CmsValidationError(`Invalid hex color for '${colorField}'.`, 400, "INVALID_HEX_COLOR");
      }
      if (val) data[colorField] = val.toLowerCase();
    }
  }

  for (const urlField of ["legalTermsUrl", "privacyPolicyUrl"]) {
    if (body[urlField] !== undefined) {
      const val = String(body[urlField] ?? "").trim();
      if (!isSafeActionUrl(val)) {
        throw new CmsValidationError(`Unsafe URL for '${urlField}'.`, 400, "UNSAFE_URL");
      }
      data[urlField] = val || (urlField === "legalTermsUrl" ? "/terms" : "/privacy");
    }
  }

  for (const mediaField of ["logoLightUrl", "logoDarkUrl", "faviconUrl", "loginBannerUrl"]) {
    if (body[mediaField] !== undefined) {
      const val = body[mediaField] === null ? null : String(body[mediaField] ?? "").trim() || null;
      if (val && /^data:image\/svg/i.test(val)) {
        throw new CmsValidationError("SVG assets are disabled for security.", 415, "SVG_UPLOAD_DISALLOWED");
      }
      if (val && !isSafeMediaUrl(val)) {
        throw new CmsValidationError(`Unsafe media URL for '${mediaField}'.`, 400, "UNSAFE_MEDIA_URL");
      }
      data[mediaField] = val;
    }
  }

  if (body.enableSovereigntyBadge !== undefined) {
    data.enableSovereigntyBadge = Boolean(body.enableSovereigntyBadge);
  }
  if (body.emailRecoveryEnabled !== undefined) {
    data.emailRecoveryEnabled = Boolean(body.emailRecoveryEnabled);
  }
  if (body.smsRecoveryEnabled !== undefined) {
    data.smsRecoveryEnabled = Boolean(body.smsRecoveryEnabled);
  }
  if (body.enforceTenantIsolation !== undefined) {
    data.enforceTenantIsolation = Boolean(body.enforceTenantIsolation);
  }
  if (body.allowTenantCustomDomains !== undefined) {
    data.allowTenantCustomDomains = Boolean(body.allowTenantCustomDomains);
  }
  if (body.dataResidencyRegion !== undefined) {
    data.dataResidencyRegion = sanitizePlainText(body.dataResidencyRegion, 64) || "YE-SANAA";
  }
  if (body.auditRetentionDays !== undefined) {
    const rawDays = Number(body.auditRetentionDays);
    const days = Math.floor(rawDays);
    if (!Number.isFinite(rawDays) || days < 30 || days > 3650) {
      throw new CmsValidationError(
        "auditRetentionDays must be an integer between 30 and 3650.",
        400,
        "INVALID_AUDIT_RETENTION"
      );
    }
    data.auditRetentionDays = days;
  }
  if (body.emailFromNameAr !== undefined) {
    data.emailFromNameAr = sanitizePlainText(body.emailFromNameAr, 160);
  }
  if (body.emailFromNameEn !== undefined) {
    data.emailFromNameEn = sanitizePlainText(body.emailFromNameEn, 160);
  }
  if (body.emailHeaderHtml !== undefined) {
    data.emailHeaderHtml = sanitizeEmailHtml(String(body.emailHeaderHtml ?? ""), 10_000);
  }
  if (body.emailFooterHtml !== undefined) {
    data.emailFooterHtml = sanitizeEmailHtml(String(body.emailFooterHtml ?? ""), 10_000);
  }

  if (body.metadata !== undefined && typeof body.metadata === "object" && body.metadata !== null) {
    data.metadataJson = JSON.stringify(sanitizeJsonValue(body.metadata));
  }

  const updated = await defaultPrisma.platformMasterSettings.upsert({
    where: { id: "default" },
    update: data,
    create: {
      id: "default",
      platformNameAr: DEFAULT_MASTER_SETTINGS.platformNameAr,
      platformNameEn: DEFAULT_MASTER_SETTINGS.platformNameEn,
      taglineAr: DEFAULT_MASTER_SETTINGS.taglineAr,
      taglineEn: DEFAULT_MASTER_SETTINGS.taglineEn,
      ...data,
    },
  });

  return mapMasterSettings(updated);
}

export async function getLandingSections(
  tenantSlug = PLATFORM_TENANT_SLUG,
  locale?: CmsLocale | null
): Promise<CmsLandingSectionDto[]> {
  try {
    const where: Record<string, unknown> = { tenantSlug };
    if (locale === "ar" || locale === "en") {
      where.locale = locale;
    }
    const rows = await defaultPrisma.cmsLandingSection.findMany({
      where,
      orderBy: [{ sortOrder: "asc" }, { sectionKey: "asc" }],
    });

    if (rows.length === 0) {
      const defaults =
        tenantSlug === PLATFORM_TENANT_SLUG
          ? DEFAULT_LANDING_SECTIONS
          : DEFAULT_LANDING_SECTIONS.map((s) => ({ ...s, tenantSlug }));
      return locale ? defaults.filter((s) => s.locale === locale) : defaults;
    }

    const mapped = rows.map(mapLandingSection);
    // Merge missing default keys so the UI always has a predictable baseline
    const existingKeys = new Set(mapped.map((m) => `${m.sectionKey}:${m.locale}`));
    const missingDefaults = DEFAULT_LANDING_SECTIONS.filter((d) => {
      if (locale && d.locale !== locale) return false;
      return !existingKeys.has(`${d.sectionKey}:${d.locale}`);
    }).map((d) => ({ ...d, tenantSlug }));

    return [...mapped, ...missingDefaults].sort((a, b) => a.sortOrder - b.sortOrder);
  } catch (err) {
    console.warn("[cmsService] getLandingSections fallback:", err);
    return locale
      ? DEFAULT_LANDING_SECTIONS.filter((s) => s.locale === locale)
      : DEFAULT_LANDING_SECTIONS;
  }
}

export async function upsertLandingSection(
  body: Record<string, unknown>,
  actorEmail: string,
  tenantSlug = PLATFORM_TENANT_SLUG
): Promise<CmsLandingSectionDto> {
  const sectionKey = String(body.sectionKey ?? "").trim().toLowerCase();
  if (!ALLOWED_SECTION_KEYS.has(sectionKey)) {
    throw new CmsValidationError(
      `Unsupported sectionKey '${sectionKey}'. Allowed: ${Array.from(ALLOWED_SECTION_KEYS).join(", ")}`,
      400,
      "INVALID_SECTION_KEY"
    );
  }
  const locale: CmsLocale = body.locale === "en" ? "en" : "ar";
  const title = sanitizePlainText(body.title, 260);
  const subtitle = sanitizePlainText(body.subtitle, 1000);
  const sortOrder = Number.isFinite(Number(body.sortOrder))
    ? Math.max(0, Math.min(100, Math.floor(Number(body.sortOrder))))
    : 0;
  const isVisible = body.isVisible !== undefined ? Boolean(body.isVisible) : true;
  const contentObj =
    body.content && typeof body.content === "object"
      ? (sanitizeJsonValue(body.content) as Record<string, unknown>)
      : {};

  const saved = await defaultPrisma.cmsLandingSection.upsert({
    where: {
      tenantSlug_sectionKey_locale: { tenantSlug, sectionKey, locale },
    },
    update: {
      title,
      subtitle,
      contentJson: JSON.stringify(contentObj),
      sortOrder,
      isVisible,
      updatedBy: sanitizePlainText(actorEmail, 160),
    },
    create: {
      tenantSlug,
      sectionKey,
      locale,
      title,
      subtitle,
      contentJson: JSON.stringify(contentObj),
      sortOrder,
      isVisible,
      updatedBy: sanitizePlainText(actorEmail, 160),
    },
  });

  return mapLandingSection(saved);
}

export async function resetLandingSections(
  actorEmail: string,
  tenantSlug = PLATFORM_TENANT_SLUG
): Promise<CmsLandingSectionDto[]> {
  const actor = sanitizePlainText(actorEmail, 160);
  await defaultPrisma.$transaction(async (tx) => {
    await tx.cmsLandingSection.deleteMany({ where: { tenantSlug } });
    for (const def of DEFAULT_LANDING_SECTIONS) {
      await tx.cmsLandingSection.create({
        data: {
          tenantSlug,
          sectionKey: def.sectionKey,
          locale: def.locale,
          title: def.title,
          subtitle: def.subtitle,
          contentJson: JSON.stringify(def.content),
          sortOrder: def.sortOrder,
          isVisible: def.isVisible,
          updatedBy: actor,
        },
      });
    }
  });
  return getLandingSections(tenantSlug);
}

export async function listPolicyPages(
  publishedOnly = true,
  tenantSlug = PLATFORM_TENANT_SLUG
): Promise<CmsPolicyPageDto[]> {
  try {
    const where: Record<string, unknown> = { tenantSlug };
    if (publishedOnly) where.isPublished = true;
    const rows = await defaultPrisma.cmsPolicyPage.findMany({
      where,
      orderBy: [{ slug: "asc" }],
    });
    if (rows.length === 0) {
      return DEFAULT_POLICY_PAGES.filter((p) => (publishedOnly ? p.isPublished : true));
    }
    return rows.map(mapPolicyPage);
  } catch (err) {
    console.warn("[cmsService] listPolicyPages fallback:", err);
    return DEFAULT_POLICY_PAGES.filter((p) => (publishedOnly ? p.isPublished : true));
  }
}

export function toPolicySummary(page: CmsPolicyPageDto): CmsPolicyPageSummaryDto {
  return {
    slug: page.slug,
    titleAr: page.titleAr,
    titleEn: page.titleEn,
    summaryAr: page.summaryAr,
    summaryEn: page.summaryEn,
    version: page.version,
    effectiveDate: page.effectiveDate,
    isPublished: page.isPublished,
    updatedAt: page.updatedAt,
  };
}

export async function getPolicyPageBySlug(
  rawSlug: string,
  publishedOnly = true,
  tenantSlug = PLATFORM_TENANT_SLUG
): Promise<CmsPolicyPageDto | null> {
  const slug = String(rawSlug || "").trim().toLowerCase();
  if (!isValidPolicySlug(slug)) return null;
  try {
    const row = await defaultPrisma.cmsPolicyPage.findUnique({
      where: { tenantSlug_slug: { tenantSlug, slug } },
    });
    if (row) {
      if (publishedOnly && !row.isPublished) return null;
      return mapPolicyPage(row);
    }
    // Check default fallback policies if not yet seeded in DB
    const fallback = DEFAULT_POLICY_PAGES.find((p) => p.slug === slug);
    if (fallback && (!publishedOnly || fallback.isPublished)) {
      return fallback;
    }
    return null;
  } catch (err) {
    console.warn("[cmsService] getPolicyPageBySlug fallback:", err);
    const fallback = DEFAULT_POLICY_PAGES.find((p) => p.slug === slug);
    return fallback && (!publishedOnly || fallback.isPublished) ? fallback : null;
  }
}

export async function upsertPolicyPage(
  body: Record<string, unknown>,
  actorEmail: string,
  tenantSlug = PLATFORM_TENANT_SLUG
): Promise<CmsPolicyPageDto> {
  const slug = String(body.slug ?? "").trim().toLowerCase();
  if (!isValidPolicySlug(slug)) {
    throw new CmsValidationError(
      "Invalid policy slug. Use lowercase letters, digits, and hyphens only.",
      400,
      "INVALID_POLICY_SLUG"
    );
  }
  const titleAr = sanitizePlainText(body.titleAr, 200);
  const titleEn = sanitizePlainText(body.titleEn, 200);
  if (!titleAr && !titleEn) {
    throw new CmsValidationError("Policy title (AR or EN) is required.", 400, "MISSING_TITLE");
  }
  const summaryAr = sanitizePlainText(body.summaryAr, 600);
  const summaryEn = sanitizePlainText(body.summaryEn, 600);
  const version = sanitizePlainText(body.version, 24) || "1.0";
  const effectiveDate = sanitizePlainText(body.effectiveDate, 20) || new Date().toISOString().slice(0, 10);
  const isPublished = body.isPublished !== undefined ? Boolean(body.isPublished) : true;
  const sections = normalizePolicySections(body.sections);

  const saved = await defaultPrisma.cmsPolicyPage.upsert({
    where: { tenantSlug_slug: { tenantSlug, slug } },
    update: {
      titleAr: titleAr || titleEn,
      titleEn: titleEn || titleAr,
      summaryAr,
      summaryEn,
      sectionsJson: JSON.stringify(sections),
      version,
      effectiveDate,
      isPublished,
      updatedBy: sanitizePlainText(actorEmail, 160),
    },
    create: {
      tenantSlug,
      slug,
      titleAr: titleAr || titleEn,
      titleEn: titleEn || titleAr,
      summaryAr,
      summaryEn,
      sectionsJson: JSON.stringify(sections),
      version,
      effectiveDate,
      isPublished,
      updatedBy: sanitizePlainText(actorEmail, 160),
    },
  });

  return mapPolicyPage(saved);
}

export async function deletePolicyPage(
  rawSlug: string,
  tenantSlug = PLATFORM_TENANT_SLUG
): Promise<boolean> {
  const slug = String(rawSlug || "").trim().toLowerCase();
  if (!isValidPolicySlug(slug)) {
    throw new CmsValidationError("Invalid policy slug.", 400, "INVALID_POLICY_SLUG");
  }
  if (PROTECTED_POLICY_SLUGS.has(slug)) {
    throw new CmsValidationError(
      "Core legal policy pages ('privacy', 'terms') cannot be deleted.",
      409,
      "PROTECTED_POLICY_SLUG"
    );
  }
  const res = await defaultPrisma.cmsPolicyPage.deleteMany({
    where: { tenantSlug, slug },
  });
  return res.count > 0;
}

export async function listActiveBroadcasts(
  scope: "all" | "public" | "tenants" = "public"
): Promise<SystemBroadcastDto[]> {
  try {
    const now = new Date();
    const rows = await defaultPrisma.systemBroadcast.findMany({
      where: {
        isActive: true,
        startsAt: { lte: now },
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
        ...(scope !== "all" ? { targetScope: { in: ["all", scope] } } : {}),
      },
      orderBy: [{ startsAt: "desc" }],
      take: 10,
    });
    return rows.map(mapBroadcast);
  } catch (err) {
    console.warn("[cmsService] listActiveBroadcasts fallback:", err);
    return [];
  }
}

export async function listAllBroadcasts(): Promise<SystemBroadcastDto[]> {
  const rows = await defaultPrisma.systemBroadcast.findMany({
    orderBy: [{ createdAt: "desc" }],
    take: 50,
  });
  return rows.map(mapBroadcast);
}

export async function createBroadcast(
  body: Record<string, unknown>,
  actorEmail: string
): Promise<SystemBroadcastDto> {
  const titleAr = sanitizePlainText(body.titleAr, 200);
  const titleEn = sanitizePlainText(body.titleEn, 200);
  const messageAr = sanitizePlainText(body.messageAr, 800);
  const messageEn = sanitizePlainText(body.messageEn, 800);
  if ((!titleAr && !titleEn) || (!messageAr && !messageEn)) {
    throw new CmsValidationError("Broadcast title and message are required.", 400, "MISSING_BROADCAST_CONTENT");
  }
  const severity: BroadcastSeverity = ALLOWED_SEVERITIES.has(body.severity as BroadcastSeverity)
    ? (body.severity as BroadcastSeverity)
    : "info";
  const targetScope: BroadcastTargetScope = ALLOWED_SCOPES.has(body.targetScope as BroadcastTargetScope)
    ? (body.targetScope as BroadcastTargetScope)
    : "all";
  const startsAt = body.startsAt ? new Date(String(body.startsAt)) : new Date();
  const expiresAt = body.expiresAt ? new Date(String(body.expiresAt)) : null;

  const created = await defaultPrisma.systemBroadcast.create({
    data: {
      titleAr: titleAr || titleEn,
      titleEn: titleEn || titleAr,
      messageAr: messageAr || messageEn,
      messageEn: messageEn || messageAr,
      severity,
      isActive: body.isActive !== undefined ? Boolean(body.isActive) : true,
      startsAt: Number.isNaN(startsAt.getTime()) ? new Date() : startsAt,
      expiresAt: expiresAt && !Number.isNaN(expiresAt.getTime()) ? expiresAt : null,
      isDismissible: body.isDismissible !== undefined ? Boolean(body.isDismissible) : true,
      targetScope,
      createdBy: sanitizePlainText(actorEmail, 160),
    },
  });
  return mapBroadcast(created);
}

export async function updateBroadcast(
  id: string,
  body: Record<string, unknown>
): Promise<SystemBroadcastDto> {
  const cleanId = String(id || "").trim();
  if (!cleanId) throw new CmsValidationError("Broadcast ID is required.", 400, "MISSING_ID");
  const data: Record<string, unknown> = {};
  if (body.titleAr !== undefined) data.titleAr = sanitizePlainText(body.titleAr, 200);
  if (body.titleEn !== undefined) data.titleEn = sanitizePlainText(body.titleEn, 200);
  if (body.messageAr !== undefined) data.messageAr = sanitizePlainText(body.messageAr, 800);
  if (body.messageEn !== undefined) data.messageEn = sanitizePlainText(body.messageEn, 800);
  if (body.severity !== undefined && ALLOWED_SEVERITIES.has(body.severity as BroadcastSeverity)) {
    data.severity = body.severity;
  }
  if (body.targetScope !== undefined && ALLOWED_SCOPES.has(body.targetScope as BroadcastTargetScope)) {
    data.targetScope = body.targetScope;
  }
  if (body.isActive !== undefined) data.isActive = Boolean(body.isActive);
  if (body.isDismissible !== undefined) data.isDismissible = Boolean(body.isDismissible);
  if (body.expiresAt !== undefined) {
    if (!body.expiresAt) {
      data.expiresAt = null;
    } else {
      const dt = new Date(String(body.expiresAt));
      if (!Number.isNaN(dt.getTime())) data.expiresAt = dt;
    }
  }

  const updated = await defaultPrisma.systemBroadcast.update({
    where: { id: cleanId },
    data,
  });
  return mapBroadcast(updated);
}

export async function deleteBroadcast(id: string): Promise<boolean> {
  const cleanId = String(id || "").trim();
  if (!cleanId) throw new CmsValidationError("Broadcast ID is required.", 400, "MISSING_ID");
  const res = await defaultPrisma.systemBroadcast.deleteMany({ where: { id: cleanId } });
  return res.count > 0;
}
