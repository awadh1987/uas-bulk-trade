import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import { appendAuditLogTx, getBootstrapState } from "@/lib/serverBootstrap";
import { getActiveTenantId, getTenantMetadata } from "@/lib/tenant";
import {
  decodeDataUrlAsset,
  deleteTenantBrandAssetFile,
  isSvgBufferSafe,
  normalizeAssetMimeType,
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
    const contentType = (req.headers.get("content-type") || "").toLowerCase();
    let kind: TenantBrandAssetKind = "logo";
    let assetBuffer: Buffer | null = null;
    let mimeInfo: { contentType: string; ext: string } | null = null;
    let bodyForAuth: Record<string, unknown> = {};

    if (contentType.includes("multipart/form-data")) {
      const formData = await req.formData();
      kind = parseAssetKind(String(formData.get("kind") || "logo"));
      const fileEntry = formData.get("file");
      if (fileEntry && typeof fileEntry === "object" && "arrayBuffer" in fileEntry) {
        const file = fileEntry as File;
        mimeInfo = normalizeAssetMimeType(file.type, file.name);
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
      const decoded = decodeDataUrlAsset(dataUrl);
      if (decoded) {
        assetBuffer = decoded.buffer;
        mimeInfo = { contentType: decoded.contentType, ext: decoded.ext };
      }
    }

    const auth = await authorizeApiAction(bodyForAuth, req, {
      moduleId: "system",
      action: "settings",
    });
    if (!auth.ok) return auth.response;

    if (!assetBuffer || !mimeInfo || assetBuffer.length === 0 || assetBuffer.length > 1024 * 1024) {
      return jsonError(
        "ملف الشعار أو الأيقونة غير صالح أو يتجاوز الحد المسموح (1 ميجابايت) / Invalid or oversized image file (max 1MB)",
        400
      );
    }

    if (mimeInfo.ext === "svg" && !isSvgBufferSafe(assetBuffer)) {
      return jsonError(
        "UNSAFE_SVG_ASSET: ملف SVG يحتوي على وسوم برمجية غير مسموحة / SVG contains disallowed active content",
        400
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
      contentType: mimeInfo.contentType,
      ext: mimeInfo.ext,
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
        details: `رفع وحفظ أصل الهوية (${kind}) لنطاق المنشأة (${tenantKey})`,
      });

      return profile;
    });

    const state = await getBootstrapState();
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
