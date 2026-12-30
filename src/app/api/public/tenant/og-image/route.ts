import fs from "node:fs";
import { NextRequest, NextResponse } from "next/server";
import { resolvePublicTenantFromRequest } from "@/lib/publicTenantResolver";
import {
  readTenantBrandAssetFile,
  resolvePublicFilePath,
  RASTER_ASSET_SECURITY_HEADERS,
} from "@/lib/brandingAssets";

export const dynamic = "force-dynamic";

function servePngBuffer(buf: Buffer, headers: Record<string, string>) {
  return new NextResponse(new Uint8Array(buf), {
    status: 200,
    headers: {
      "Content-Type": "image/png",
      "Content-Length": String(buf.byteLength),
      "Cache-Control": "public, max-age=300, stale-while-revalidate=3600",
      ...RASTER_ASSET_SECURITY_HEADERS,
      ...headers,
    },
  });
}

/**
 * GET /api/public/tenant/og-image
 * Public, unauthenticated Open Graph image endpoint (always 200 image/png or image/jpeg)
 * for WhatsApp / Facebook / Telegram / X link previews across all tenants.
 */
export async function GET(req: NextRequest) {
  try {
    const lookup = await resolvePublicTenantFromRequest(req);
    const tenantId = lookup.found ? lookup.tenantId : "default";
    const resolvedSlug = (lookup.resolvedSlug || "default")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, "");
    const tenantHeaders: Record<string, string> = {
      "x-uas-tenant-id": tenantId,
      ...(resolvedSlug ? { "x-uas-tenant-slug": resolvedSlug } : {}),
    };

    // 1) Prefer pre-rendered 1200x630 static OG card for this tenant
    if (resolvedSlug) {
      const staticOg = resolvePublicFilePath(`og/${resolvedSlug}/og-image.png`);
      if (staticOg) {
        return servePngBuffer(fs.readFileSync(staticOg), tenantHeaders);
      }
    }

    // 2) Fallback to raster uploaded tenant logo (PNG/JPEG) on disk
    const diskLogo = readTenantBrandAssetFile(resolvedSlug || tenantId, "logo");
    if (diskLogo && (diskLogo.contentType === "image/png" || diskLogo.contentType === "image/jpeg")) {
      return new NextResponse(new Uint8Array(diskLogo.buffer), {
        status: 200,
        headers: {
          "Content-Type": diskLogo.contentType,
          "Content-Length": String(diskLogo.buffer.byteLength),
          "Cache-Control": "public, max-age=300, stale-while-revalidate=3600",
          ...RASTER_ASSET_SECURITY_HEADERS,
          ...tenantHeaders,
        },
      });
    }

    // 3) Fallback to default 1200x630 platform OG card or uas-logo.png
    const fallbackOg =
      resolvePublicFilePath("og/default/og-image.png") ||
      resolvePublicFilePath("uas-logo.png");
    if (fallbackOg) {
      return servePngBuffer(fs.readFileSync(fallbackOg), tenantHeaders);
    }

    return new NextResponse(null, { status: 404, headers: tenantHeaders });
  } catch (err) {
    console.error("GET /api/public/tenant/og-image error:", err);
    const fallback =
      resolvePublicFilePath("og/default/og-image.png") ||
      resolvePublicFilePath("uas-logo.png");
    if (fallback) {
      return servePngBuffer(fs.readFileSync(fallback), {});
    }
    return new NextResponse(null, { status: 404 });
  }
}
