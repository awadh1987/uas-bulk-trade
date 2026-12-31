import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { invalidateMarketplaceCache } from "@/lib/marketplace/marketplaceService";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import { appendAuditLogTx, getBootstrapState } from "@/lib/serverBootstrap";
import { getActiveTenantId, getTenantMetadata } from "@/lib/tenant";
import { consumeSlidingRateLimit, extractTrustedClientIp } from "@/lib/security/clientIp";
import {
  decodeDataUrlAsset,
  deleteTenantBrandAssetFile,
  detectRasterImageMagic,
  getMaxBytesForBrandAssetKind,
  isSvgPayload,
  isSvgUploadAttempt,
  saveTenantBrandAssetFile,
  type TenantBrandAssetKind,
} from "@/lib/brandingAssets";

export const dynamic = "force-dynamic";

function parseAssetKind(raw?: string | null): TenantBrandAssetKind {
  const clean = String(raw || "logo").trim().toLowerCase();
  if (clean === "favicon") return "favicon";
  if (clean === "logo-light" || clean === "logolight" || clean === "logo_light") return "logo-light";
  if (clean === "logo-dark" || clean === "logodark" || clean === "logo_dark") return "logo-dark";
  if (clean === "login-banner" || clean === "loginbanner" || clean === "login_banner") {
    return "login-banner";
  }
  return "logo";
}

function buildKindProfilePatch(kind: TenantBrandAssetKind, publicUrl: string) {
  switch (kind) {
    case "favicon":
      return { isConfigured: true, faviconUrl: publicUrl };
    case "logo-light":
      return {
        isConfigured: true,
        logoLightUrl: publicUrl,
        logoUrl: publicUrl,
        enterpriseLogoCustomUrl: publicUrl,
        enterpriseLogoStyle: "custom",
        showEnterpriseLogo: true,
      };
    case "logo-dark":
      return { isConfigured: true, logoDarkUrl: publicUrl };
    case "login-banner":
      return { isConfigured: true, loginBannerUrl: publicUrl };
    case "logo":
    default:
      return {
        isConfigured: true,
        logoUrl: publicUrl,
        logoLightUrl: publicUrl,
        enterpriseLogoCustomUrl: publicUrl,
        enterpriseLogoStyle: "custom",
        showEnterpriseLogo: true,
      };
  }
}

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    const clientIp = extractTrustedClientIp(req);
    const rl = consumeSlidingRateLimit(`brand-upload:${clientIp}`, 15, 60_000);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "تم تجاوز حد رفع الصور مؤقتاً / Rate limit exceeded", code: "RATE_LIMITED" },
        { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } }
      );
    }

    const contentType = (req.headers.get("content-type") || "").toLowerCase();
    let kind: TenantBrandAssetKind = "logo";
    let assetBuffer: Buffer | null = null;
    let svgAttempt = false;
    let bodyForAuth: Record<string, unknown> = {};

    if (contentType.includes("multipart/form-data")) {
      const formData = await req.formData();
      kind = parseAssetKind(String(formData.get("kind") || "logo"));
      const fileEntry = formData.get("file");
      if (fileEntry && typeof fileEntry === "object" && "arrayBuffer" in fileEntry) {
        const file = fileEntry as File;
        svgAttempt = isSvgUploadAttempt(file.type, file.name);
        assetBuffer = Buffer.from(await file.arrayBuffer());
      }
      const actorRaw = formData.get("actor");
      if (typeof actorRaw === "string" && actorRaw.trim()) {
        try {
          bodyForAuth = { actor: JSON.parse(actorRaw) };
        } catch {
          bodyForAuth = {};
        }
      }
    } else {
      const json = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      bodyForAuth = json;
      kind = parseAssetKind(typeof json.kind === "string" ? json.kind : "logo");
      const dataUrl = typeof json.dataUrl === "string" ? json.dataUrl : "";
      if (isSvgUploadAttempt(null, typeof json.fileName === "string" ? json.fileName : null, dataUrl)) {
        svgAttempt = true;
      } else {
        const decoded = decodeDataUrlAsset(dataUrl, getMaxBytesForBrandAssetKind(kind));
        if (decoded) {
          assetBuffer = decoded.buffer;
        }
      }
    }

    const auth = await authorizeApiAction(bodyForAuth, req, {
      moduleId: "system",
      action: "settings",
    });
    if (!auth.ok) return auth.response;

    if (svgAttempt || (assetBuffer && isSvgPayload(assetBuffer))) {
      return NextResponse.json(
        {
          error:
            "رفع ملفات SVG غير مسموح لدواعي الأمان؛ يرجى استخدام PNG أو JPEG أو WebP أو ICO / SVG uploads are disabled for security. Use PNG, JPEG, WebP, or ICO.",
          code: "SVG_UPLOAD_DISALLOWED",
        },
        { status: 415 }
      );
    }

    const maxBytes = getMaxBytesForBrandAssetKind(kind);
    if (!assetBuffer || assetBuffer.length === 0) {
      return jsonError(
        "ملف الشعار أو الأيقونة غير صالح أو مفقود / Invalid or missing image file",
        400
      );
    }
    if (assetBuffer.length > maxBytes) {
      return NextResponse.json(
        {
          error: `حجم الملف يتجاوز الحد المسموح (${Math.round(maxBytes / (1024 * 1024))} ميجابايت) / File exceeds maximum allowed size`,
          code: "FILE_TOO_LARGE",
        },
        { status: 413 }
      );
    }

    // Strict binary magic-byte validation (zero extension fallback)
    const detected = detectRasterImageMagic(assetBuffer);
    if (!detected) {
      return NextResponse.json(
        {
          error:
            "محتوى الملف لا يطابق صيغ الصور المسموحة (PNG, JPEG, WebP, ICO) / File magic bytes do not match allowed raster image formats.",
          code: "INVALID_IMAGE_MAGIC_BYTES",
        },
        { status: 415 }
      );
    }

    const tenantId = getActiveTenantId();
    const meta = getTenantMetadata(tenantId);
    const existing = await prisma.enterpriseProfile.findUnique({ where: { id: "default" } });
    const tenantKey = existing?.tenantSlug || meta?.slug || tenantId;

    const savedFile = saveTenantBrandAssetFile({
      tenantKey,
      kind,
      buffer: assetBuffer,
    });

    const updated = await prisma.$transaction(async (tx) => {
      const patch = buildKindProfilePatch(kind, savedFile.publicUrl);

      const profile = await tx.enterpriseProfile.upsert({
        where: { id: "default" },
        update: patch,
        create: {
          id: "default",
          legalNameAr: meta?.nameAr || "اسم المنشأة",
          legalNameEn: meta?.nameEn || "Enterprise Name",
          tenantSlug: meta?.slug && meta.slug !== "default" ? meta.slug : null,
          ...patch,
        },
      });

      await appendAuditLogTx(tx, {
        ...auth.actor,
        actionType: `تحديث أصل الهوية البصرية (${kind})`,
        entityReference: "enterprise_profile",
        details: `رفع وحفظ أصل الهوية (${kind}) بصيغة ${detected.ext.toUpperCase()} لنطاق المنشأة (${tenantKey})`,
      });

      return profile;
    });

    const state = await getBootstrapState();
    invalidateMarketplaceCache();
    try {
      revalidatePath("/", "layout");
      revalidatePath("/marketplace");
      revalidatePath("/portal");
      revalidatePath("/admin");
    } catch {
      // Ignore outside request store
    }
    return NextResponse.json({
      success: true,
      kind,
      assetUrl: savedFile.publicUrl,
      enterpriseProfile: updated,
      state,
    });
  } catch (err) {
    console.error("POST /api/system/branding/upload error:", err);
    return jsonError("تعذر رفع وحفظ ملف الهوية البصرية / Failed to upload brand asset", 500);
  }
});

export const DELETE = withTenantRoute(async function DELETE(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, {
      moduleId: "system",
      action: "settings",
    });
    if (!auth.ok) return auth.response;

    const url = new URL(req.url, "http://localhost");
    const rawKind = (url.searchParams.get("kind") || "all").trim().toLowerCase();
    const kind: TenantBrandAssetKind | "all" =
      rawKind === "all" ? "all" : parseAssetKind(rawKind);

    const tenantId = getActiveTenantId();
    const meta = getTenantMetadata(tenantId);
    const existing = await prisma.enterpriseProfile.findUnique({ where: { id: "default" } });
    const tenantKey = existing?.tenantSlug || meta?.slug || tenantId;

    deleteTenantBrandAssetFile(tenantKey, kind);

    const updated = await prisma.$transaction(async (tx) => {
      const resetData =
        kind === "favicon"
          ? { faviconUrl: null }
          : kind === "logo-light"
          ? { logoLightUrl: null }
          : kind === "logo-dark"
          ? { logoDarkUrl: null }
          : kind === "login-banner"
          ? { loginBannerUrl: null }
          : kind === "logo"
          ? {
              logoUrl: "/uas-logo.png",
              logoLightUrl: null,
              enterpriseLogoCustomUrl: null,
              enterpriseLogoStyle: "agri-leaf",
              showEnterpriseLogo: false,
            }
          : {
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
            };

      const profile = await tx.enterpriseProfile.upsert({
        where: { id: "default" },
        update: resetData,
        create: {
          id: "default",
          legalNameAr: meta?.nameAr || "اسم المنشأة",
          legalNameEn: meta?.nameEn || "Enterprise Name",
          tenantSlug: meta?.slug && meta.slug !== "default" ? meta.slug : null,
          ...resetData,
        },
      });

      await appendAuditLogTx(tx, {
        ...auth.actor,
        actionType: "استعادة هوية UAS الافتراضية",
        entityReference: "enterprise_profile",
        details: `إزالة الأصول المخصصة (${kind}) والعودة إلى هوية UAS الافتراضية`,
      });

      return profile;
    });

    const state = await getBootstrapState();
    invalidateMarketplaceCache();
    try {
      revalidatePath("/", "layout");
      revalidatePath("/marketplace");
      revalidatePath("/portal");
      revalidatePath("/admin");
    } catch {
      // Ignore outside request store
    }
    return NextResponse.json({
      success: true,
      kind,
      enterpriseProfile: updated,
      state,
    });
  } catch (err) {
    console.error("DELETE /api/system/branding/upload error:", err);
    return jsonError("تعذر استعادة الهوية الافتراضية / Failed to reset brand assets", 500);
  }
});
