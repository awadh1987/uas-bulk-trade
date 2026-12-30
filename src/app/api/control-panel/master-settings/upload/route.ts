import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { corsOptionsResponse } from "@/lib/apiHelpers";
import { requireSuperadminRootAuth } from "@/lib/licensing/superadminLicenseService";
import { appendControlPanelAudit } from "@/lib/controlPanel/governanceStore";
import { handleControlPanelError, NO_STORE_HEADERS } from "@/lib/controlPanel/routeHelper";
import {
  decodeDataUrlAsset,
  detectRasterImageMagic,
  getMaxBytesForBrandAssetKind,
  isSvgPayload,
  isSvgUploadAttempt,
  saveTenantBrandAssetFile,
  type TenantBrandAssetKind,
} from "@/lib/brandingAssets";
import { enforceCmsRateLimit, updateMasterSettings } from "@/lib/cms/cmsService";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

function parseKind(raw: string | null | undefined): TenantBrandAssetKind {
  const clean = String(raw || "logo-light").trim().toLowerCase();
  if (clean === "favicon") return "favicon";
  if (clean === "logo-dark" || clean === "logo_dark") return "logo-dark";
  if (clean === "login-banner" || clean === "login_banner") return "login-banner";
  if (clean === "logo") return "logo";
  return "logo-light";
}

export async function POST(req: NextRequest) {
  const limited = enforceCmsRateLimit(req, "cp-master-upload", 15, 60_000);
  if (limited) return limited;

  try {
    const auth = await requireSuperadminRootAuth(req);
    if (!auth.ok) return auth.response;

    const contentType = (req.headers.get("content-type") || "").toLowerCase();
    let kind: TenantBrandAssetKind = "logo-light";
    let assetBuffer: Buffer | null = null;
    let svgAttempt = false;

    if (contentType.includes("multipart/form-data")) {
      const formData = await req.formData();
      kind = parseKind(String(formData.get("kind") || "logo-light"));
      const fileEntry = formData.get("file");
      if (fileEntry && typeof fileEntry === "object" && "arrayBuffer" in fileEntry) {
        const file = fileEntry as File;
        svgAttempt = isSvgUploadAttempt(file.type, file.name);
        assetBuffer = Buffer.from(await file.arrayBuffer());
      }
    } else {
      const json = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      kind = parseKind(typeof json.kind === "string" ? json.kind : "logo-light");
      const dataUrl = typeof json.dataUrl === "string" ? json.dataUrl : "";
      if (isSvgUploadAttempt(null, typeof json.fileName === "string" ? json.fileName : null, dataUrl)) {
        svgAttempt = true;
      } else {
        const decoded = decodeDataUrlAsset(dataUrl, getMaxBytesForBrandAssetKind(kind));
        if (decoded) assetBuffer = decoded.buffer;
      }
    }

    if (svgAttempt || (assetBuffer && isSvgPayload(assetBuffer))) {
      return NextResponse.json(
        {
          success: false,
          code: "SVG_UPLOAD_DISALLOWED",
          error: "SVG uploads are disabled for security. Use PNG, JPEG, WebP, or ICO.",
        },
        { status: 415, headers: NO_STORE_HEADERS }
      );
    }

    const maxBytes = getMaxBytesForBrandAssetKind(kind);
    if (!assetBuffer || assetBuffer.length === 0) {
      return NextResponse.json(
        { success: false, code: "INVALID_ASSET_FILE", error: "Missing or invalid image file." },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }
    if (assetBuffer.length > maxBytes) {
      return NextResponse.json(
        {
          success: false,
          code: "FILE_TOO_LARGE",
          error: `File exceeds maximum allowed size (${Math.round(maxBytes / (1024 * 1024))} MB).`,
        },
        { status: 413, headers: NO_STORE_HEADERS }
      );
    }

    const detected = detectRasterImageMagic(assetBuffer);
    if (!detected) {
      return NextResponse.json(
        {
          success: false,
          code: "INVALID_IMAGE_MAGIC_BYTES",
          error: "File magic bytes do not match allowed raster image formats (PNG, JPEG, WebP, ICO).",
        },
        { status: 415, headers: NO_STORE_HEADERS }
      );
    }

    const saved = saveTenantBrandAssetFile({
      tenantKey: "default",
      kind,
      buffer: assetBuffer,
    });

    const patchField =
      kind === "favicon"
        ? { faviconUrl: saved.publicUrl }
        : kind === "logo-dark"
        ? { logoDarkUrl: saved.publicUrl }
        : kind === "login-banner"
        ? { loginBannerUrl: saved.publicUrl }
        : { logoLightUrl: saved.publicUrl };

    const settings = await updateMasterSettings(patchField, auth.actor.email);

    try {
      revalidatePath("/");
      revalidatePath("/privacy");
      revalidatePath("/terms");
      revalidatePath("/policies/[slug]", "page");
    } catch {
      // ignore outside Next request context
    }

    appendControlPanelAudit({
      actorEmail: auth.actor.email,
      actorRole: auth.actor.role,
      actionType: "UPLOAD_PLATFORM_BRAND_ASSET",
      targetTenantSlug: null,
      targetEntityType: "PLATFORM",
      targetEntityId: "default",
      details: `Uploaded platform ${kind} (${detected.ext.toUpperCase()})`,
    });

    return NextResponse.json(
      { success: true, kind, assetUrl: saved.publicUrl, settings },
      { headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    return handleControlPanelError(err, "Failed to upload platform branding asset");
  }
}
