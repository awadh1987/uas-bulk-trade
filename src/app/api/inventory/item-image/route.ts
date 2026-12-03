import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import { ensureSqliteDatabaseReady } from "@/lib/sqliteBootstrap";
import { getActiveTenantSlug } from "@/lib/tenant";
import {
  decodeItemImageDataUrl,
  saveItemImageFile,
  validateItemImageUpload,
} from "@/lib/itemImageAssets";

export const dynamic = "force-dynamic";

async function extractUploadBuffer(req: NextRequest): Promise<{
  ok: true;
  buffer: Buffer;
  ext: string;
  itemId?: string;
  scopeKey?: string;
} | { ok: false; error: string; status: number }> {
  const contentType = (req.headers.get("content-type") || "").toLowerCase();

  if (contentType.includes("multipart/form-data")) {
    const form = await req.formData();
    const file = form.get("file");
    const itemIdRaw = form.get("itemId");
    const scopeRaw = form.get("scopeKey");
    if (!(file instanceof File)) {
      return { ok: false, error: "يرجى إرفاق ملف صورة الصنف / Image file is required.", status: 400 };
    }
    const buffer = Buffer.from(await file.arrayBuffer());
    const checked = validateItemImageUpload({ buffer, mimeType: file.type });
    if (!checked.ok) {
      return { ok: false, error: checked.error, status: 400 };
    }
    return {
      ok: true,
      buffer,
      ext: checked.ext,
      itemId: itemIdRaw ? String(itemIdRaw).trim() : undefined,
      scopeKey: scopeRaw ? String(scopeRaw).trim() : undefined,
    };
  }

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const dataUrl = typeof body.dataUrl === "string" ? body.dataUrl : "";
  const decoded = decodeItemImageDataUrl(dataUrl);
  if (!decoded) {
    return {
      ok: false,
      error: "بيانات الصورة غير صالحة (PNG/JPG/WEBP بحد أقصى 2MB) / Invalid image payload.",
      status: 400,
    };
  }
  return {
    ok: true,
    buffer: decoded.buffer,
    ext: decoded.ext,
    itemId: body.itemId ? String(body.itemId).trim() : undefined,
    scopeKey: body.scopeKey ? String(body.scopeKey).trim() : undefined,
  };
}

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    await ensureSqliteDatabaseReady();
    const auth = await authorizeApiAction({}, req, { moduleId: "inventory", action: "create" });
    if (!auth.ok) return auth.response;

    const extracted = await extractUploadBuffer(req);
    if (!extracted.ok) {
      return jsonError(extracted.error, extracted.status);
    }

    const tenantSlug = getActiveTenantSlug();
    const saved = saveItemImageFile({
      tenantKey: tenantSlug,
      scopeKey: extracted.itemId || extracted.scopeKey || "item",
      buffer: extracted.buffer,
      ext: extracted.ext,
    });

    if (extracted.itemId) {
      await prisma.inventoryItem.updateMany({
        where: { id: extracted.itemId, tenantSlug },
        data: { imageUrl: saved.imageUrl },
      });
      await prisma.portalCatalogBoardItem.updateMany({
        where: { inventoryItemId: extracted.itemId },
        data: { imageUrl: saved.imageUrl },
      });
    }

    return NextResponse.json({
      success: true,
      imageUrl: saved.imageUrl,
      itemId: extracted.itemId ?? null,
    });
  } catch (error) {
    console.error("POST /api/inventory/item-image error:", error);
    return jsonError("تعذر رفع صورة الصنف / Failed to upload item image", 500);
  }
});
