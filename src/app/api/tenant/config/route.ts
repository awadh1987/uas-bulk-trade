import { NextRequest, NextResponse } from "next/server";
import { defaultPrisma, prisma, withTenantRoute } from "@/lib/prisma";
import { ensureSqliteDatabaseReady, isSqliteRuntime } from "@/lib/sqliteBootstrap";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { recordAuditDiffTx } from "@/lib/accounting/ledgerService";
import { appendAuditLogTx, getBootstrapState } from "@/lib/serverBootstrap";
import {
  buildTenantWorkspaceUrl,
  getActiveTenantId,
  getTenantMetadata,
  updateTenantMetadata,
} from "@/lib/tenant";
import { invalidateMarketplaceCache } from "@/lib/marketplace/marketplaceService";
import {
  extractCloudRootDomainFromOriginOrHost,
  LEGACY_CLOUD_DOMAIN,
} from "@/lib/serverConnection";
import { checkProfileUpdateAgainstLock } from "@/lib/licensing/companyLock";
import { loadActiveLockedLicense } from "@/lib/licensing/companyLockServer";
import {
  validateBrandShortMark,
  validateHexColor,
  validateSafeBrandAssetUrl,
  validateSurfaceThemeDefault,
} from "@/lib/branding";
import {
  decodeDataUrlAsset,
  deleteTenantBrandAssetFile,
  saveTenantBrandAssetFile,
  type TenantBrandAssetKind,
} from "@/lib/brandingAssets";
import type { UasTenantAdminConfig } from "@/types/uas";

export const dynamic = "force-dynamic";

async function resolveTenantConfigWorkspaceUrl(
  req: NextRequest | undefined,
  slug: string
): Promise<string> {
  const cleanSlug = String(slug || "").trim().toLowerCase();
  if (cleanSlug && cleanSlug !== "default") {
    const activeCustom = await defaultPrisma.tenantCustomDomain
      .findFirst({
        where: { tenantSlug: cleanSlug, status: "ACTIVE" },
        orderBy: [{ isPrimary: "desc" }, { updatedAt: "desc" }],
        select: { domain: true },
      })
      .catch(() => null);
    if (activeCustom?.domain) {
      return `https://${activeCustom.domain.trim().toLowerCase()}`;
    }
  }

  const hostRaw = (
    req?.headers.get("x-forwarded-host") ||
    req?.headers.get("host") ||
    ""
  )
    .split(",")[0]
    .trim()
    .toLowerCase()
    .split(":")[0];
  const fromHost = extractCloudRootDomainFromOriginOrHost(hostRaw);
  const envRootRaw = String(
    process.env.APP_DOMAIN || process.env.NEXT_PUBLIC_APP_DOMAIN || ""
  )
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .split("/")[0]
    ?.split(":")[0]
    ?.replace(/^www\./, "");

  const effectiveRootDomain =
    fromHost && fromHost !== LEGACY_CLOUD_DOMAIN
      ? fromHost
      : envRootRaw && envRootRaw !== LEGACY_CLOUD_DOMAIN
      ? envRootRaw
      : "trading-ye.online";

  return buildTenantWorkspaceUrl(cleanSlug || "default", effectiveRootDomain);
}

function buildTenantAdminConfig(params: {
  tenantId: string;
  slug: string;
  tenantUrl: string;
  profile: Awaited<ReturnType<typeof prisma.enterpriseProfile.findUnique>>;
  settings: Awaited<ReturnType<typeof prisma.systemSettings.findUnique>>;
  showOnHomepage?: boolean;
}): UasTenantAdminConfig {
  const { tenantId, slug, tenantUrl, profile, settings, showOnHomepage } = params;
  return {
    tenantId,
    slug,
    tenantUrl,
    legalNameAr: profile?.legalNameAr || "اسم المنشأة",
    legalNameEn: profile?.legalNameEn || "Enterprise Name",
    brandColor: profile?.brandColor || "#059669",
    logoUrl: profile?.enterpriseLogoCustomUrl || profile?.logoUrl || "/uas-logo.png",
    faviconUrl: profile?.faviconUrl ?? null,
    taglineAr: profile?.taglineAr || "",
    taglineEn: profile?.taglineEn || "",
    welcomeNoticeAr: profile?.welcomeNoticeAr || "",
    welcomeNoticeEn: profile?.welcomeNoticeEn || "",
    supportEmail: profile?.supportEmail || profile?.email || "",
    contactPhone: profile?.contactPhone || profile?.phone || "",
    contactWhatsApp: profile?.contactWhatsApp || "",
    contactAddress: profile?.contactAddress || profile?.address || "",
    defaultLang: settings?.defaultLang === "en" ? "en" : "ar",
    defaultCurrency:
      settings?.defaultCurrency === "SAR" || settings?.defaultCurrency === "USD"
        ? settings.defaultCurrency
        : "YER",
    requireApprovalWorkflow: Boolean(settings?.requireApprovalWorkflow),
    periodLockDate: settings?.periodLockDate ?? null,
    autoSyncEnabled: settings?.autoSyncEnabled ?? true,
    autoSyncIntervalSec: settings?.autoSyncIntervalSec ?? 60,
    defaultDeviceSyncMode: settings?.defaultDeviceSyncMode === "MANUAL" ? "MANUAL" : "AUTO",
    requireDeviceApproval: Boolean(settings?.requireDeviceApproval),
    showPublicMetrics: profile?.showPublicMetrics ?? true,
    showPublicVerify: profile?.showPublicVerify ?? true,
    showOnHomepage: showOnHomepage !== false,
    whiteLabelEnabled: profile?.whiteLabelEnabled ?? false,
    brandDisplayNameAr: profile?.brandDisplayNameAr ?? null,
    brandDisplayNameEn: profile?.brandDisplayNameEn ?? null,
    brandShortMark: profile?.brandShortMark ?? null,
    primaryColor: profile?.primaryColor ?? null,
    accentColor: profile?.accentColor ?? null,
    surfaceThemeDefault: profile?.surfaceThemeDefault ?? null,
    logoLightUrl: profile?.logoLightUrl ?? null,
    logoDarkUrl: profile?.logoDarkUrl ?? null,
    loginBannerUrl: profile?.loginBannerUrl ?? null,
    loginHeadlineAr: profile?.loginHeadlineAr ?? null,
    loginHeadlineEn: profile?.loginHeadlineEn ?? null,
    loginSubtitleAr: profile?.loginSubtitleAr ?? null,
    loginSubtitleEn: profile?.loginSubtitleEn ?? null,
    footerCopyrightAr: profile?.footerCopyrightAr ?? null,
    footerCopyrightEn: profile?.footerCopyrightEn ?? null,
    documentFooterNoteAr: profile?.documentFooterNoteAr ?? null,
    documentFooterNoteEn: profile?.documentFooterNoteEn ?? null,
  };
}

export const GET = withTenantRoute(async function GET(req?: NextRequest) {
  try {
    if (isSqliteRuntime()) {
      await ensureSqliteDatabaseReady();
    }
    const tenantId = getActiveTenantId();
    const meta = getTenantMetadata(tenantId);
    const [profile, settings] = await Promise.all([
      prisma.enterpriseProfile.findUnique({ where: { id: "default" } }),
      prisma.systemSettings.findUnique({ where: { id: "default" } }),
    ]);

    const slug = profile?.tenantSlug || meta?.slug || tenantId;
    const tenantUrl = await resolveTenantConfigWorkspaceUrl(req, slug);
    const config = buildTenantAdminConfig({
      tenantId,
      slug,
      tenantUrl,
      profile,
      settings,
      showOnHomepage: meta?.showOnHomepage !== false,
    });

    return NextResponse.json({
      success: true,
      config,
    });
  } catch (err) {
    console.error("GET /api/tenant/config error:", err);
    return jsonError("تعذر تحميل إعدادات إدارة المنشأة / Failed to load tenant admin config", 500);
  }
});

function resolveOrPersistAsset(
  rawVal: string | null | undefined,
  tenantKey: string,
  kind: TenantBrandAssetKind
): string | null | undefined {
  if (rawVal === undefined) return undefined;
  if (rawVal === null) {
    deleteTenantBrandAssetFile(tenantKey, kind);
    return null;
  }
  if (rawVal.startsWith("data:")) {
    const decoded = decodeDataUrlAsset(rawVal);
    if (decoded) {
      return saveTenantBrandAssetFile({
        tenantKey,
        kind,
        buffer: decoded.buffer,
        contentType: decoded.contentType,
        ext: decoded.ext,
      }).publicUrl;
    }
  }
  return rawVal;
}

async function handleSaveTenantConfig(req: NextRequest) {
  try {
    if (isSqliteRuntime()) {
      await ensureSqliteDatabaseReady();
    }

    let body: Record<string, unknown>;
    try {
      body = (await req.clone().json()) as Record<string, unknown>;
    } catch {
      return jsonError("تنسيق JSON غير صالح / Invalid JSON payload", 400);
    }

    const auth = await authorizeApiAction(body, req, {
      moduleId: "system",
      action: "settings",
    });
    if (!auth.ok) return auth.response;

    return withIdempotency(
      req,
      async () => {
        const tenantId = getActiveTenantId();
        const meta = getTenantMetadata(tenantId);
        const existingProfile = await prisma.enterpriseProfile.findUnique({ where: { id: "default" } });
        const tenantKey = existingProfile?.tenantSlug || meta?.slug || tenantId;

        const legalNameAr =
          typeof body.legalNameAr === "string" ? body.legalNameAr.trim() : undefined;
        const legalNameEn =
          typeof body.legalNameEn === "string" ? body.legalNameEn.trim() : undefined;

        const lockedLicense = loadActiveLockedLicense();
        if (lockedLicense) {
          const check = checkProfileUpdateAgainstLock(
            lockedLicense.company_name as string,
            existingProfile
              ? {
                  legalNameAr: existingProfile.legalNameAr,
                  legalNameEn: existingProfile.legalNameEn,
                  isConfigured: existingProfile.isConfigured,
                }
              : null,
            { legalNameAr, legalNameEn }
          );
          if (!check.ok) {
            return NextResponse.json(
              { error: check.error, code: "COMPANY_NAME_LOCKED" },
              { status: 403 }
            );
          }
        }

        const strOpt = (k: string) =>
          typeof body[k] === "string" ? String(body[k]).trim() : undefined;
        const nullableStrOpt = (k: string) =>
          body[k] !== undefined
            ? typeof body[k] === "string" && body[k].trim()
              ? body[k].trim()
              : null
            : undefined;
        const boolOpt = (k: string) =>
          typeof body[k] === "boolean" ? Boolean(body[k]) : undefined;

        // Validate Hex Colors
        let validatedBrandColor: string | null | undefined = undefined;
        if (body.brandColor !== undefined) {
          const chk = validateHexColor(body.brandColor);
          if (!chk.ok) {
            return NextResponse.json({ error: chk.error, code: "INVALID_HEX_COLOR" }, { status: 400 });
          }
          validatedBrandColor = chk.value;
        }
        let validatedPrimaryColor: string | null | undefined = undefined;
        if (body.primaryColor !== undefined) {
          const chk = validateHexColor(body.primaryColor);
          if (!chk.ok) {
            return NextResponse.json({ error: chk.error, code: "INVALID_HEX_COLOR" }, { status: 400 });
          }
          validatedPrimaryColor = chk.value;
        }
        let validatedAccentColor: string | null | undefined = undefined;
        if (body.accentColor !== undefined) {
          const chk = validateHexColor(body.accentColor);
          if (!chk.ok) {
            return NextResponse.json({ error: chk.error, code: "INVALID_HEX_COLOR" }, { status: 400 });
          }
          validatedAccentColor = chk.value;
        }

        // Validate surfaceThemeDefault & brandShortMark
        let validatedSurfaceTheme: string | null | undefined = undefined;
        if (body.surfaceThemeDefault !== undefined) {
          const chk = validateSurfaceThemeDefault(body.surfaceThemeDefault);
          if (!chk.ok) {
            return NextResponse.json({ error: chk.error, code: "INVALID_SURFACE_THEME" }, { status: 400 });
          }
          validatedSurfaceTheme = chk.value;
        }

        let validatedShortMark: string | null | undefined = undefined;
        if (body.brandShortMark !== undefined) {
          const chk = validateBrandShortMark(body.brandShortMark);
          if (!chk.ok) {
            return NextResponse.json({ error: chk.error, code: "INVALID_BRAND_SHORT_MARK" }, { status: 400 });
          }
          validatedShortMark = chk.value;
        }

        // Validate Asset Paths / Data URLs
        const assetFields: Array<[string, TenantBrandAssetKind]> = [
          ["logoUrl", "logo"],
          ["faviconUrl", "favicon"],
          ["logoLightUrl", "logo-light"],
          ["logoDarkUrl", "logo-dark"],
          ["loginBannerUrl", "login-banner"],
        ];
        const validatedAssetInputs: Partial<Record<string, string | null>> = {};
        for (const [field] of assetFields) {
          if (body[field] !== undefined) {
            const chk = validateSafeBrandAssetUrl(body[field]);
            if (!chk.ok) {
              return NextResponse.json({ error: chk.error, code: "INVALID_ASSET_URL" }, { status: 400 });
            }
            validatedAssetInputs[field] = chk.value;
          }
        }

        const intervalSecRaw = Number(body.autoSyncIntervalSec);
        const autoSyncIntervalSec =
          Number.isFinite(intervalSecRaw) && intervalSecRaw >= 10 && intervalSecRaw <= 3600
            ? Math.round(intervalSecRaw)
            : undefined;
        const defaultDeviceSyncMode =
          body.defaultDeviceSyncMode === "MANUAL" || body.defaultDeviceSyncMode === "AUTO"
            ? body.defaultDeviceSyncMode
            : undefined;
        const periodLockDate =
          body.periodLockDate === null || body.periodLockDate === ""
            ? null
            : typeof body.periodLockDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.periodLockDate.trim())
            ? body.periodLockDate.trim()
            : undefined;

        const resetBrand = body.resetToDefaultBrand === true;
        let resolvedLogoUrl: string | null | undefined;
        let resolvedFaviconUrl: string | null | undefined;
        let resolvedLogoLightUrl: string | null | undefined;
        let resolvedLogoDarkUrl: string | null | undefined;
        let resolvedLoginBannerUrl: string | null | undefined;

        if (resetBrand) {
          deleteTenantBrandAssetFile(tenantKey, "all");
        } else {
          resolvedLogoUrl = resolveOrPersistAsset(validatedAssetInputs.logoUrl, tenantKey, "logo");
          resolvedFaviconUrl = resolveOrPersistAsset(validatedAssetInputs.faviconUrl, tenantKey, "favicon");
          resolvedLogoLightUrl = resolveOrPersistAsset(validatedAssetInputs.logoLightUrl, tenantKey, "logo-light");
          resolvedLogoDarkUrl = resolveOrPersistAsset(validatedAssetInputs.logoDarkUrl, tenantKey, "logo-dark");
          resolvedLoginBannerUrl = resolveOrPersistAsset(validatedAssetInputs.loginBannerUrl, tenantKey, "login-banner");
        }

        const effectiveBrandColor =
          resetBrand
            ? "#059669"
            : validatedBrandColor || validatedPrimaryColor || undefined;

        const currentSettingsRow = await prisma.systemSettings.findUnique({ where: { id: "default" } });
        let existingAdminCfg: Record<string, unknown> = {};
        try {
          if (currentSettingsRow?.tenantAdminConfigJson) {
            const parsed = JSON.parse(currentSettingsRow.tenantAdminConfigJson);
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              existingAdminCfg = parsed as Record<string, unknown>;
            }
          }
        } catch {
          existingAdminCfg = {};
        }

        const whiteLabelUpdatePatch = resetBrand
          ? {
              logoUrl: "/uas-logo.png",
              faviconUrl: null,
              enterpriseLogoCustomUrl: null,
              enterpriseLogoStyle: "agri-leaf",
              showEnterpriseLogo: false,
              showUasLogo: true,
              uasLogoStyle: "official-brand",
              uasLogoCustomUrl: "/uas-logo.png",
              taglineAr: "",
              taglineEn: "",
              brandColor: "#059669",
              whiteLabelEnabled: false,
              brandDisplayNameAr: null,
              brandDisplayNameEn: null,
              brandShortMark: null,
              primaryColor: null,
              accentColor: null,
              surfaceThemeDefault: null,
              logoLightUrl: null,
              logoDarkUrl: null,
              loginBannerUrl: null,
              loginHeadlineAr: null,
              loginHeadlineEn: null,
              loginSubtitleAr: null,
              loginSubtitleEn: null,
              footerCopyrightAr: null,
              footerCopyrightEn: null,
              documentFooterNoteAr: null,
              documentFooterNoteEn: null,
            }
          : {
              ...(effectiveBrandColor ? { brandColor: effectiveBrandColor } : {}),
              ...(resolvedLogoUrl !== undefined
                ? {
                    logoUrl: resolvedLogoUrl || "/uas-logo.png",
                    ...(resolvedLogoUrl && resolvedLogoUrl !== "/uas-logo.png"
                      ? {
                          enterpriseLogoCustomUrl: resolvedLogoUrl,
                          enterpriseLogoStyle: "custom",
                          showEnterpriseLogo: true,
                        }
                      : {
                          enterpriseLogoCustomUrl: null,
                          enterpriseLogoStyle: "agri-leaf",
                          showEnterpriseLogo: false,
                        }),
                  }
                : {}),
              ...(resolvedFaviconUrl !== undefined ? { faviconUrl: resolvedFaviconUrl } : {}),
              ...(strOpt("taglineAr") !== undefined ? { taglineAr: strOpt("taglineAr") } : {}),
              ...(strOpt("taglineEn") !== undefined ? { taglineEn: strOpt("taglineEn") } : {}),
              ...(boolOpt("whiteLabelEnabled") !== undefined
                ? { whiteLabelEnabled: boolOpt("whiteLabelEnabled") }
                : {}),
              ...(nullableStrOpt("brandDisplayNameAr") !== undefined
                ? { brandDisplayNameAr: nullableStrOpt("brandDisplayNameAr") }
                : {}),
              ...(nullableStrOpt("brandDisplayNameEn") !== undefined
                ? { brandDisplayNameEn: nullableStrOpt("brandDisplayNameEn") }
                : {}),
              ...(validatedShortMark !== undefined ? { brandShortMark: validatedShortMark } : {}),
              ...(validatedPrimaryColor !== undefined ? { primaryColor: validatedPrimaryColor } : {}),
              ...(validatedAccentColor !== undefined ? { accentColor: validatedAccentColor } : {}),
              ...(validatedSurfaceTheme !== undefined ? { surfaceThemeDefault: validatedSurfaceTheme } : {}),
              ...(resolvedLogoLightUrl !== undefined ? { logoLightUrl: resolvedLogoLightUrl } : {}),
              ...(resolvedLogoDarkUrl !== undefined ? { logoDarkUrl: resolvedLogoDarkUrl } : {}),
              ...(resolvedLoginBannerUrl !== undefined ? { loginBannerUrl: resolvedLoginBannerUrl } : {}),
              ...(nullableStrOpt("loginHeadlineAr") !== undefined
                ? { loginHeadlineAr: nullableStrOpt("loginHeadlineAr") }
                : {}),
              ...(nullableStrOpt("loginHeadlineEn") !== undefined
                ? { loginHeadlineEn: nullableStrOpt("loginHeadlineEn") }
                : {}),
              ...(nullableStrOpt("loginSubtitleAr") !== undefined
                ? { loginSubtitleAr: nullableStrOpt("loginSubtitleAr") }
                : {}),
              ...(nullableStrOpt("loginSubtitleEn") !== undefined
                ? { loginSubtitleEn: nullableStrOpt("loginSubtitleEn") }
                : {}),
              ...(nullableStrOpt("footerCopyrightAr") !== undefined
                ? { footerCopyrightAr: nullableStrOpt("footerCopyrightAr") }
                : {}),
              ...(nullableStrOpt("footerCopyrightEn") !== undefined
                ? { footerCopyrightEn: nullableStrOpt("footerCopyrightEn") }
                : {}),
              ...(nullableStrOpt("documentFooterNoteAr") !== undefined
                ? { documentFooterNoteAr: nullableStrOpt("documentFooterNoteAr") }
                : {}),
              ...(nullableStrOpt("documentFooterNoteEn") !== undefined
                ? { documentFooterNoteEn: nullableStrOpt("documentFooterNoteEn") }
                : {}),
            };

        const { profile, settings } = await prisma.$transaction(async (tx) => {
          const savedProfile = await tx.enterpriseProfile.upsert({
            where: { id: "default" },
            update: {
              isConfigured: true,
              ...(legalNameAr ? { legalNameAr } : {}),
              ...(legalNameEn ? { legalNameEn } : {}),
              ...whiteLabelUpdatePatch,
              ...(strOpt("welcomeNoticeAr") !== undefined
                ? { welcomeNoticeAr: strOpt("welcomeNoticeAr") }
                : {}),
              ...(strOpt("welcomeNoticeEn") !== undefined
                ? { welcomeNoticeEn: strOpt("welcomeNoticeEn") }
                : {}),
              ...(strOpt("supportEmail") !== undefined ? { supportEmail: strOpt("supportEmail") } : {}),
              ...(strOpt("contactPhone") !== undefined ? { contactPhone: strOpt("contactPhone") } : {}),
              ...(strOpt("contactWhatsApp") !== undefined
                ? { contactWhatsApp: strOpt("contactWhatsApp") }
                : {}),
              ...(strOpt("contactAddress") !== undefined
                ? { contactAddress: strOpt("contactAddress") }
                : {}),
              ...(boolOpt("showPublicMetrics") !== undefined
                ? { showPublicMetrics: boolOpt("showPublicMetrics") }
                : {}),
              ...(boolOpt("showPublicVerify") !== undefined
                ? { showPublicVerify: boolOpt("showPublicVerify") }
                : {}),
            },
            create: {
              id: "default",
              legalNameAr: legalNameAr || meta?.nameAr || "اسم المنشأة",
              legalNameEn: legalNameEn || meta?.nameEn || "Enterprise Name",
              tenantSlug: meta?.slug && meta.slug !== "default" ? meta.slug : null,
              brandColor: effectiveBrandColor || "#059669",
              welcomeNoticeAr: strOpt("welcomeNoticeAr") || "",
              welcomeNoticeEn: strOpt("welcomeNoticeEn") || "",
              supportEmail: strOpt("supportEmail") || "",
              contactPhone: strOpt("contactPhone") || "",
              contactWhatsApp: strOpt("contactWhatsApp") || "",
              contactAddress: strOpt("contactAddress") || "",
              isConfigured: true,
              ...whiteLabelUpdatePatch,
            },
          });

          const savedSettings = await tx.systemSettings.upsert({
            where: { id: "default" },
            update: {
              ...(body.defaultLang === "en" || body.defaultLang === "ar"
                ? { defaultLang: body.defaultLang }
                : {}),
              ...(typeof body.defaultCurrency === "string" && body.defaultCurrency.trim().length >= 2
                ? { defaultCurrency: body.defaultCurrency.trim().toUpperCase() }
                : {}),
              ...(boolOpt("requireApprovalWorkflow") !== undefined
                ? { requireApprovalWorkflow: boolOpt("requireApprovalWorkflow") }
                : {}),
              ...(periodLockDate !== undefined ? { periodLockDate } : {}),
              ...(boolOpt("autoSyncEnabled") !== undefined
                ? { autoSyncEnabled: boolOpt("autoSyncEnabled") }
                : {}),
              ...(autoSyncIntervalSec !== undefined ? { autoSyncIntervalSec } : {}),
              ...(defaultDeviceSyncMode ? { defaultDeviceSyncMode } : {}),
              ...(boolOpt("requireDeviceApproval") !== undefined
                ? { requireDeviceApproval: boolOpt("requireDeviceApproval") }
                : {}),
              tenantAdminConfigJson: JSON.stringify({
                ...existingAdminCfg,
                updatedAt: new Date().toISOString(),
                updatedBy: auth.actor.userId,
              }),
            },
            create: {
              id: "default",
              orgName: savedProfile.legalNameAr,
              defaultLang: body.defaultLang === "en" ? "en" : "ar",
              defaultCurrency:
                typeof body.defaultCurrency === "string"
                  ? body.defaultCurrency.trim().toUpperCase()
                  : "YER",
              requireApprovalWorkflow: Boolean(body.requireApprovalWorkflow),
              periodLockDate: periodLockDate ?? null,
              autoSyncEnabled: boolOpt("autoSyncEnabled") ?? true,
              autoSyncIntervalSec: autoSyncIntervalSec ?? 60,
              defaultDeviceSyncMode: defaultDeviceSyncMode || "AUTO",
              requireDeviceApproval: Boolean(body.requireDeviceApproval),
            },
          });

          await recordAuditDiffTx(tx, {
            userId: auth.actor.userId,
            action: "UPDATE",
            entity: "EnterpriseProfile",
            entityId: "default",
            before: existingProfile
              ? {
                  legalNameAr: existingProfile.legalNameAr,
                  whiteLabelEnabled: existingProfile.whiteLabelEnabled,
                  brandDisplayNameAr: existingProfile.brandDisplayNameAr,
                  brandDisplayNameEn: existingProfile.brandDisplayNameEn,
                  primaryColor: existingProfile.primaryColor,
                  accentColor: existingProfile.accentColor,
                  faviconUrl: existingProfile.faviconUrl,
                }
              : null,
            after: {
              legalNameAr: savedProfile.legalNameAr,
              whiteLabelEnabled: savedProfile.whiteLabelEnabled,
              brandDisplayNameAr: savedProfile.brandDisplayNameAr,
              brandDisplayNameEn: savedProfile.brandDisplayNameEn,
              primaryColor: savedProfile.primaryColor,
              accentColor: savedProfile.accentColor,
              faviconUrl: savedProfile.faviconUrl,
            },
            note: resetBrand ? "Reset branding to platform defaults" : "Updated tenant config & white-label branding",
          });

          await appendAuditLogTx(tx, {
            ...auth.actor,
            actionType: resetBrand
              ? "استعادة الهوية الافتراضية للمنشأة"
              : "تحديث إعدادات مساحة المنشأة والهوية البيضاء",
            entityReference: `TenantConfig:${tenantId}`,
            details: `تحديث إعدادات البوابة والهوية البيضاء والتشغيل لنطاق المنشأة (${meta?.slug || tenantId})`,
          });

          return { profile: savedProfile, settings: savedSettings };
        });

        const showOnHomepage = boolOpt("showOnHomepage");
        const sectorOpt = strOpt("sector");
        const effectiveLogoForRegistry =
          profile.logoLightUrl || profile.enterpriseLogoCustomUrl || profile.logoUrl || undefined;
        const effectiveColorForRegistry =
          profile.primaryColor || profile.brandColor || undefined;
        const updatedMeta = updateTenantMetadata(tenantId, {
          ...(showOnHomepage !== undefined ? { showOnHomepage } : {}),
          ...(sectorOpt !== undefined ? { sector: sectorOpt || undefined } : {}),
          ...(profile.legalNameAr ? { nameAr: profile.legalNameAr, companyName: profile.legalNameAr } : {}),
          ...(profile.legalNameEn ? { nameEn: profile.legalNameEn } : {}),
          ...(effectiveLogoForRegistry ? { logoUrl: effectiveLogoForRegistry } : {}),
          ...(effectiveColorForRegistry ? { brandColor: effectiveColorForRegistry } : {}),
          ...(profile.taglineAr ? { taglineAr: profile.taglineAr } : {}),
          ...(profile.taglineEn ? { taglineEn: profile.taglineEn } : {}),
        });
        invalidateMarketplaceCache();
        const effectiveShowOnHomepage =
          updatedMeta?.showOnHomepage !== undefined
            ? updatedMeta.showOnHomepage
            : showOnHomepage !== undefined
              ? showOnHomepage
              : meta?.showOnHomepage !== false;

        const slug = profile.tenantSlug || meta?.slug || tenantId;
        const tenantUrl = await resolveTenantConfigWorkspaceUrl(req, slug);
        const config = buildTenantAdminConfig({
          tenantId,
          slug,
          tenantUrl,
          profile,
          settings,
          showOnHomepage: effectiveShowOnHomepage,
        });
        const state = await getBootstrapState();

        return NextResponse.json({
          success: true,
          config,
          state,
        });
      },
      { userId: auth.actor.userId }
    );
  } catch (err) {
    console.error("PUT/PATCH /api/tenant/config error:", err);
    return jsonError("تعذر حفظ إعدادات مساحة المنشأة / Failed to save tenant admin config", 500);
  }
}

export const PUT = withTenantRoute(async function PUT(req: NextRequest) {
  return handleSaveTenantConfig(req);
});

export const PATCH = withTenantRoute(async function PATCH(req: NextRequest) {
  return handleSaveTenantConfig(req);
});
