import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { corsOptionsResponse } from "@/lib/apiHelpers";
import { requireSuperadminRootAuth } from "@/lib/licensing/superadminLicenseService";
import {
  decodeDataUrlAsset,
  deleteTenantBrandAssetFile,
  detectRasterImageMagic,
  isSvgPayload,
  isSvgUploadAttempt,
  MAX_BRAND_ASSET_BYTES,
  saveTenantBrandAssetFile,
} from "@/lib/brandingAssets";
import { consumeSlidingRateLimit, extractTrustedClientIp } from "@/lib/security/clientIp";
import {
  ensureRegistryInitialized,
  findTenantBySlug,
  getTenantMetadata,
  resetRegistryForTests,
  runWithTenant,
} from "@/lib/tenant";
import { appendControlPanelAudit } from "@/lib/controlPanel/governanceStore";
import {
  handleControlPanelError,
  NO_STORE_HEADERS,
} from "@/lib/controlPanel/routeHelper";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

function resolveTargetTenant(rawSlug: string) {
  const slug = String(rawSlug || "").trim().toLowerCase();
  resetRegistryForTests();
  ensureRegistryInitialized();
  const meta = findTenantBySlug(slug) || getTenantMetadata(slug);
  if (!meta || meta.tenantId === "default") {
    return null;
  }
  return { slug, meta };
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ slug: string }> }
) {
  try {
    const clientIp = extractTrustedClientIp(req);
    const rl = consumeSlidingRateLimit(`cp-logo-upload:${clientIp}`, 15, 60_000);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "تم تجاوز حد رفع الشعار مؤقتاً / Rate limit exceeded", code: "RATE_LIMITED" },
        { status: 429, headers: { ...NO_STORE_HEADERS, "Retry-After": String(rl.retryAfterSec) } }
      );
    }

    const auth = await requireSuperadminRootAuth(req);
    if (!auth.ok) return auth.response;

    const { slug: rawSlug } = await context.params;
    const target = resolveTargetTenant(rawSlug);
    if (!target) {
      return NextResponse.json(
        { error: "المنشأة غير موجودة / Tenant not found", code: "TENANT_NOT_FOUND" },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }

    const contentType = (req.headers.get("content-type") || "").toLowerCase();
    let assetBuffer: Buffer | null = null;
    let svgAttempt = false;

    if (contentType.includes("multipart/form-data")) {
      const formData = await req.formData();
      const fileEntry = formData.get("file") || formData.get("logo");
      if (fileEntry && typeof fileEntry === "object" && "arrayBuffer" in fileEntry) {
        const file = fileEntry as File;
        svgAttempt = isSvgUploadAttempt(file.type, file.name);
        assetBuffer = Buffer.from(await file.arrayBuffer());
      }
    } else {
      const json = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      const dataUrl = typeof json.dataUrl === "string" ? json.dataUrl : "";
      if (isSvgUploadAttempt(null, typeof json.fileName === "string" ? json.fileName : null, dataUrl)) {
        svgAttempt = true;
      } else {
        const decoded = decodeDataUrlAsset(dataUrl, MAX_BRAND_ASSET_BYTES);
        if (decoded) {
          assetBuffer = decoded.buffer;
        }
      }
    }

    if (svgAttempt || (assetBuffer && isSvgPayload(assetBuffer))) {
      return NextResponse.json(
        {
          error: "SVG uploads are disabled for security. Use PNG, JPEG, WebP, or ICO.",
          code: "SVG_UPLOAD_DISALLOWED",
        },
        { status: 415, headers: NO_STORE_HEADERS }
      );
    }

    if (!assetBuffer || assetBuffer.length === 0) {
      return NextResponse.json(
        {
          error: "ملف الشعار غير صالح / Invalid or missing logo file",
          code: "INVALID_LOGO_FILE",
        },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    if (assetBuffer.length > MAX_BRAND_ASSET_BYTES) {
      return NextResponse.json(
        {
          error: "ملف الشعار يتجاوز 1 ميجابايت / Logo file exceeds 1MB limit",
          code: "FILE_TOO_LARGE",
        },
        { status: 413, headers: NO_STORE_HEADERS }
      );
    }

    const detected = detectRasterImageMagic(assetBuffer);
    if (!detected) {
      return NextResponse.json(
        {
          error: "File magic bytes do not match allowed raster image formats (PNG, JPEG, WebP, ICO).",
          code: "INVALID_IMAGE_MAGIC_BYTES",
        },
        { status: 415, headers: NO_STORE_HEADERS }
      );
    }

    const saved = saveTenantBrandAssetFile({
      tenantKey: target.slug,
      kind: "logo",
      buffer: assetBuffer,
    });

    await runWithTenant(target.meta.tenantId, async () => {
      await prisma.enterpriseProfile.upsert({
        where: { id: "default" },
        update: {
          isConfigured: true,
          logoUrl: saved.publicUrl,
          logoLightUrl: saved.publicUrl,
          enterpriseLogoCustomUrl: saved.publicUrl,
          enterpriseLogoStyle: "custom",
          showEnterpriseLogo: true,
        },
        create: {
          id: "default",
          legalNameAr: target.meta.nameAr || target.meta.companyName || target.slug,
          legalNameEn: target.meta.nameEn || target.meta.companyName || target.slug,
          tenantSlug: target.slug,
          isConfigured: true,
          logoUrl: saved.publicUrl,
          logoLightUrl: saved.publicUrl,
          enterpriseLogoCustomUrl: saved.publicUrl,
          enterpriseLogoStyle: "custom",
          showEnterpriseLogo: true,
        },
      });
    });

    appendControlPanelAudit({
      actorEmail: auth.actor.email,
      actorRole: auth.actor.role,
      actionType: "UPLOAD_TENANT_LOGO",
      targetTenantSlug: target.slug,
      targetEntityType: "TENANT",
      targetEntityId: target.slug,
      details: `Updated official brand logo for ${target.meta.companyName} (${saved.publicUrl})`,
    });

    return NextResponse.json(
      {
        success: true,
        slug: target.slug,
        logoUrl: saved.publicUrl,
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    return handleControlPanelError(err, "Failed to upload tenant logo");
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ slug: string }> }
) {
  try {
    const auth = await requireSuperadminRootAuth(req);
    if (!auth.ok) return auth.response;

    const { slug: rawSlug } = await context.params;
    const target = resolveTargetTenant(rawSlug);
    if (!target) {
      return NextResponse.json(
        { error: "المنشأة غير موجودة / Tenant not found", code: "TENANT_NOT_FOUND" },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }

    deleteTenantBrandAssetFile(target.slug, "logo");
    deleteTenantBrandAssetFile(target.slug, "logo-light");

    await runWithTenant(target.meta.tenantId, async () => {
      await prisma.enterpriseProfile.updateMany({
        where: { id: "default" },
        data: {
          logoUrl: "/uas-logo.png",
          logoLightUrl: null,
          enterpriseLogoCustomUrl: null,
          enterpriseLogoStyle: "agri-leaf",
          showEnterpriseLogo: false,
        },
      });
    });

    appendControlPanelAudit({
      actorEmail: auth.actor.email,
      actorRole: auth.actor.role,
      actionType: "RESET_TENANT_LOGO",
      targetTenantSlug: target.slug,
      targetEntityType: "TENANT",
      targetEntityId: target.slug,
      details: `Reset brand logo for ${target.meta.companyName} to default`,
    });

    return NextResponse.json(
      {
        success: true,
        slug: target.slug,
        logoUrl: null,
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    return handleControlPanelError(err, "Failed to reset tenant logo");
  }
}
