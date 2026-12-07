import { NextRequest, NextResponse } from "next/server";
import { resolvePublicTenantFromRequest } from "@/lib/publicTenantResolver";
import {
  readTenantBrandAssetFile,
  type TenantBrandAssetKind,
} from "@/lib/brandingAssets";

export const dynamic = "force-dynamic";

const ALLOWED_KINDS = new Set<TenantBrandAssetKind>([
  "logo",
  "logo-light",
  "logo-dark",
  "favicon",
  "login-banner",
]);

export async function GET(req: NextRequest) {
  try {
    const rawKind = (req.nextUrl?.searchParams.get("kind") || "").trim().toLowerCase();
    if (!ALLOWED_KINDS.has(rawKind as TenantBrandAssetKind)) {
      return new NextResponse(null, { status: 400 });
    }
    const kind = rawKind as TenantBrandAssetKind;

    const lookup = await resolvePublicTenantFromRequest(req);
    const tenantId = lookup.found ? lookup.tenantId : "default";
    const tenantKey = lookup.resolvedSlug || tenantId;
    const tenantHeaders: Record<string, string> = {
      "x-uas-tenant-id": tenantId,
      ...(lookup.resolvedSlug ? { "x-uas-tenant-slug": lookup.resolvedSlug } : {}),
    };

    const file = readTenantBrandAssetFile(tenantKey, kind);
    if (!file) {
      return new NextResponse(null, { status: 404, headers: tenantHeaders });
    }

    const extraSecurityHeaders: Record<string, string> =
      file.ext === "svg"
        ? {
            "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
          }
        : {};

    return new NextResponse(new Uint8Array(file.buffer), {
      status: 200,
      headers: {
        "Content-Type": file.contentType,
        "Cache-Control": "public, max-age=60, must-revalidate",
        "X-Content-Type-Options": "nosniff",
        ...extraSecurityHeaders,
        ...tenantHeaders,
      },
    });
  } catch (err) {
    console.error("GET /api/public/tenant/asset error:", err);
    return new NextResponse(null, { status: 500 });
  }
}
