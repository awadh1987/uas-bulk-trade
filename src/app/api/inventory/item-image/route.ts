import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction, corsOptionsResponse, jsonError } from "@/lib/apiHelpers";
import { ensureSqliteDatabaseReady } from "@/lib/sqliteBootstrap";
import { ensurePortalSchemaReady } from "@/lib/clientPortal/ensurePortalSchema";
import { getActiveTenantId, getActiveTenantSlug, getTenantMetadata } from "@/lib/tenant";
import {
  decodeItemImageDataUrl,
  saveItemImageFile,
  validateItemImageUpload,
} from "@/lib/itemImageAssets";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

async function authorizeItemMediaMutation(
  req: NextRequest,
  body: Record<string, unknown>,
  preferSalesModule: boolean
) {
  if (preferSalesModule) {
    const salesAuth = await authorizeApiAction(body, req, { moduleId: "sales", action: "edit" });
    if (salesAuth.ok) return salesAuth;
    const salesCreateAuth = await authorizeApiAction(body, req, {
      moduleId: "sales",
      action: "create",
    });
    if (salesCreateAuth.ok) return salesCreateAuth;
  }

  const invEditAuth = await authorizeApiAction(body, req, {
    moduleId: "inventory",
    action: "edit",
  });
  if (invEditAuth.ok) return invEditAuth;

  const invCreateAuth = await authorizeApiAction(body, req, {
    moduleId: "inventory",
    action: "create",
  });
  if (invCreateAuth.ok) return invCreateAuth;

  if (!preferSalesModule) {
    const salesFallback = await authorizeApiAction(body, req, {
      moduleId: "sales",
      action: "edit",
    });
    if (salesFallback.ok) return salesFallback;
  }

  return invCreateAuth;
}

function resolveTenantSlugWhere(): string | { in: string[] } {
  const tenantSlug = getActiveTenantSlug();
  const tenantId = getActiveTenantId();
  if (!tenantId || tenantId === "default" || tenantSlug === "default") {
    return "default";
  }
  const iso = getTenantMetadata(tenantId)?.isolationMode;
  const isDedicated =
    iso === "DEDICATED_DB" ||
    iso === "DEDICATED_HOST_PG" ||
    iso === "SCHEMA" ||
    iso === "LOCAL_SQLITE";
  const slugs = isDedicated
    ? Array.from(new Set([tenantSlug, tenantId, "default"].filter(Boolean)))
    : Array.from(new Set([tenantSlug, tenantId].filter(Boolean)));
  return slugs.length <= 1 ? slugs[0] || "default" : { in: slugs };
}

async function syncItemImageEverywhere(params: {
  tenantSlug: string;
  itemId?: string;
  boardItemId?: string;
  imageUrl: string | null;
}): Promise<{ resolvedItemId: string | null; resolvedBoardItemId: string | null }> {
  let resolvedItemId = params.itemId?.trim() || null;
  const resolvedBoardItemId = params.boardItemId?.trim() || null;

  if (resolvedBoardItemId) {
    await ensurePortalSchemaReady().catch(() => null);
    const boardRow = await prisma.portalCatalogBoardItem
      .findUnique({
        where: { id: resolvedBoardItemId },
        select: { id: true, inventoryItemId: true },
      })
      .catch(() => null);

    if (boardRow) {
      await prisma.portalCatalogBoardItem.update({
        where: { id: boardRow.id },
        data: { imageUrl: params.imageUrl },
      });
      if (!resolvedItemId && boardRow.inventoryItemId) {
        resolvedItemId = boardRow.inventoryItemId;
      }
    }
  }

  if (resolvedItemId) {
    await prisma.inventoryItem.updateMany({
      where: { id: resolvedItemId, tenantSlug: resolveTenantSlugWhere() },
      data: { imageUrl: params.imageUrl },
    });
    await prisma.portalCatalogBoardItem
      .updateMany({
        where: { inventoryItemId: resolvedItemId },
        data: { imageUrl: params.imageUrl },
      })
      .catch(() => null);
  }

  return { resolvedItemId, resolvedBoardItemId };
}

async function extractUploadBuffer(req: NextRequest): Promise<
  | {
      ok: true;
      mode: "UPLOAD";
      buffer: Buffer;
      ext: string;
      itemId?: string;
      boardItemId?: string;
      scopeKey?: string;
    }
  | {
      ok: true;
      mode: "CLEAR";
      itemId?: string;
      boardItemId?: string;
    }
  | { ok: false; error: string; status: number }
> {
  const contentType = (req.headers.get("content-type") || "").toLowerCase();

  if (contentType.includes("multipart/form-data")) {
    const form = await req.formData();
    const file = form.get("file");
    const itemIdRaw = form.get("itemId");
    const boardItemIdRaw = form.get("boardItemId");
    const scopeRaw = form.get("scopeKey");
    if (!(file instanceof File)) {
      return {
        ok: false,
        error: "يرجى إرفاق ملف صورة الصنف / Image file is required.",
        status: 400,
      };
    }
    const buffer = Buffer.from(await file.arrayBuffer());
    const checked = validateItemImageUpload({ buffer, mimeType: file.type });
    if (!checked.ok) {
      return { ok: false, error: checked.error, status: 400 };
    }
    return {
      ok: true,
      mode: "UPLOAD",
      buffer,
      ext: checked.ext,
      itemId: itemIdRaw ? String(itemIdRaw).trim() : undefined,
      boardItemId: boardItemIdRaw ? String(boardItemIdRaw).trim() : undefined,
      scopeKey: scopeRaw ? String(scopeRaw).trim() : undefined,
    };
  }

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const action = String(body.action || "UPLOAD").trim().toUpperCase();
  if (action === "CLEAR" || action === "REMOVE") {
    return {
      ok: true,
      mode: "CLEAR",
      itemId: body.itemId ? String(body.itemId).trim() : undefined,
      boardItemId: body.boardItemId ? String(body.boardItemId).trim() : undefined,
    };
  }

  const dataUrl = typeof body.dataUrl === "string" ? body.dataUrl : "";
  const decoded = decodeItemImageDataUrl(dataUrl);
  if (!decoded) {
    return {
      ok: false,
      error: "بيانات الصورة غير صالحة (PNG/JPG/WEBP/GIF بحد أقصى 5MB) / Invalid image payload.",
      status: 400,
    };
  }
  return {
    ok: true,
    mode: "UPLOAD",
    buffer: decoded.buffer,
    ext: decoded.ext,
    itemId: body.itemId ? String(body.itemId).trim() : undefined,
    boardItemId: body.boardItemId ? String(body.boardItemId).trim() : undefined,
    scopeKey: body.scopeKey ? String(body.scopeKey).trim() : undefined,
  };
}

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    await ensureSqliteDatabaseReady();
    const extracted = await extractUploadBuffer(req);
    if (!extracted.ok) {
      return jsonError(extracted.error, extracted.status);
    }

    const auth = await authorizeItemMediaMutation(
      req,
      {},
      Boolean(extracted.boardItemId && !extracted.itemId)
    );
    if (!auth.ok) return auth.response;

    const tenantSlug = getActiveTenantSlug();

    if (extracted.mode === "CLEAR") {
      if (!extracted.itemId && !extracted.boardItemId) {
        return jsonError("معرف الصنف مطلوب / Item ID is required.", 400);
      }
      const synced = await syncItemImageEverywhere({
        tenantSlug,
        itemId: extracted.itemId,
        boardItemId: extracted.boardItemId,
        imageUrl: null,
      });
      return NextResponse.json({
        success: true,
        imageUrl: null,
        itemId: synced.resolvedItemId,
        boardItemId: synced.resolvedBoardItemId,
      });
    }

    const saved = saveItemImageFile({
      tenantKey: tenantSlug,
      scopeKey: extracted.itemId || extracted.boardItemId || extracted.scopeKey || "item",
      buffer: extracted.buffer,
      ext: extracted.ext,
    });

    const synced = await syncItemImageEverywhere({
      tenantSlug,
      itemId: extracted.itemId,
      boardItemId: extracted.boardItemId,
      imageUrl: saved.imageUrl,
    });

    return NextResponse.json({
      success: true,
      imageUrl: saved.imageUrl,
      itemId: synced.resolvedItemId,
      boardItemId: synced.resolvedBoardItemId,
    });
  } catch (error) {
    console.error("POST /api/inventory/item-image error:", error);
    return jsonError("تعذر رفع صورة الصنف / Failed to upload item image", 500);
  }
});
