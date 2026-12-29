import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { corsOptionsResponse } from "@/lib/apiHelpers";
import { requireSuperadminRootAuth } from "@/lib/licensing/superadminLicenseService";
import {
  decodeDataUrlAsset,
  deleteTenantBrandAssetFile,
  isSvgBufferSafe,
  normalizeAssetMimeType,
  saveTenantBrandAssetFile,
} from "@/lib/brandingAssets";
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
    let mimeInfo: { contentType: string; ext: string } | null = null;

    if (contentType.includes("multipart/form-data")) {
      const formData = await req.formData();
      const fileEntry = formData.get("file") || formData.get("logo");
      if (fileEntry && typeof fileEntry === "object" && "arrayBuffer" in fileEntry) {
        const file = fileEntry as File;
        mimeInfo = normalizeAssetMimeType(file.type, file.name);
        assetBuffer = Buffer.from(await file.arrayBuffer());
      }
    } else {
      const json = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      const dataUrl = typeof json.dataUrl === "string" ? json.dataUrl : "";
      const decoded = decodeDataUrlAsset(dataUrl);
      if (decoded) {
        assetBuffer = decoded.buffer;
        mimeInfo = { contentType: decoded.contentType, ext: decoded.ext };
      }
    }

    if (!assetBuffer || !mimeInfo || assetBuffer.length === 0 || assetBuffer.length > 1024 * 1024) {
      return NextResponse.json(
        {
          error: "ملف الشعار غير صالح أو يتجاوز 1 ميجابايت / Invalid or oversized logo file (max 1MB)",
          code: "INVALID_LOGO_FILE",
        },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    if (mimeInfo.ext === "svg" && !isSvgBufferSafe(assetBuffer)) {
      return NextResponse.json(
        {
          error: "UNSAFE_SVG_ASSET: SVG contains disallowed active scripting content",
          code: "UNSAFE_SVG_ASSET",
        },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const saved = saveTenantBrandAssetFile({
      tenantKey: target.slug,
      kind: "logo",
      buffer: assetBuffer,
      contentType: mimeInfo.contentType,
      ext: mimeInfo.ext,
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
