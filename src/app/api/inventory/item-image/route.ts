import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction, corsOptionsResponse, jsonError } from "@/lib/apiHelpers";
import { ensureSqliteDatabaseReady } from "@/lib/sqliteBootstrap";
import { ensurePortalSchemaReady } from "@/lib/clientPortal/ensurePortalSchema";
import { getActiveTenantId, getActiveTenantSlug, getTenantMetadata } from "@/lib/tenant";
import {
  decodeItemImageDataUrl,
  isValidSafeItemImageUrl,
  parseLocalItemMediaUrl,
  readItemImageFile,
  saveItemImageFile,
  saveItemVideoFile,
  validateItemImageUpload,
  validateItemVideoUpload,
} from "@/lib/itemImageAssets";
import {
  ItemMediaEntry,
  makeMediaId,
  MAX_ITEM_GALLERY_IMAGES,
  MAX_ITEM_VIDEO_SIZE_BYTES,
  normalizeItemMedia,
  normalizeMediaGallery,
  serializeMediaGallery,
} from "@/lib/itemMediaTypes";
import {
  compressVideoHdFirst,
  isFfmpegAvailable,
} from "@/lib/serverVideoCompressor";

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

interface MediaStatePatch {
  imageUrl?: string | null;
  mediaGalleryJson?: string;
  shortVideoUrl?: string | null;
  videoPosterUrl?: string | null;
  videoDurationSec?: number | null;
}

async function loadExistingItemMedia(params: {
  itemId?: string;
  boardItemId?: string;
}): Promise<{
  resolvedItemId: string | null;
  resolvedBoardItemId: string | null;
  imageUrl: string | null;
  mediaGallery: ItemMediaEntry[];
  shortVideoUrl: string | null;
  videoPosterUrl: string | null;
  videoDurationSec: number | null;
}> {
  let resolvedItemId = params.itemId?.trim() || null;
  const resolvedBoardItemId = params.boardItemId?.trim() || null;
  let source: {
    imageUrl?: string | null;
    mediaGalleryJson?: string | null;
    shortVideoUrl?: string | null;
    videoPosterUrl?: string | null;
    videoDurationSec?: number | null;
  } | null = null;

  if (resolvedBoardItemId) {
    await ensurePortalSchemaReady().catch(() => null);
    const boardRow = await prisma.portalCatalogBoardItem
      .findUnique({
        where: { id: resolvedBoardItemId },
        select: {
          id: true,
          inventoryItemId: true,
          imageUrl: true,
          mediaGalleryJson: true,
          shortVideoUrl: true,
          videoPosterUrl: true,
          videoDurationSec: true,
        },
      })
      .catch(() => null);
    if (boardRow) {
      source = boardRow;
      if (!resolvedItemId && boardRow.inventoryItemId) {
        resolvedItemId = boardRow.inventoryItemId;
      }
    }
  }

  if (resolvedItemId) {
    const invRow = await prisma.inventoryItem
      .findFirst({
        where: { id: resolvedItemId, tenantSlug: resolveTenantSlugWhere() },
        select: {
          id: true,
          imageUrl: true,
          mediaGalleryJson: true,
          shortVideoUrl: true,
          videoPosterUrl: true,
          videoDurationSec: true,
        },
      })
      .catch(() => null);
    if (invRow) {
      source = invRow;
    }
  }

  const normalized = normalizeItemMedia({
    imageUrl: source?.imageUrl ?? null,
    mediaGalleryJson: source?.mediaGalleryJson ?? "[]",
    shortVideoUrl: source?.shortVideoUrl ?? null,
    videoPosterUrl: source?.videoPosterUrl ?? null,
    videoDurationSec: source?.videoDurationSec ?? null,
  });

  return {
    resolvedItemId,
    resolvedBoardItemId,
    ...normalized,
  };
}

async function syncItemMediaEverywhere(params: {
  tenantSlug: string;
  itemId?: string;
  boardItemId?: string;
  patch: MediaStatePatch;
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
        data: params.patch,
      });
      if (!resolvedItemId && boardRow.inventoryItemId) {
        resolvedItemId = boardRow.inventoryItemId;
      }
    }
  }

  if (resolvedItemId) {
    await prisma.inventoryItem.updateMany({
      where: { id: resolvedItemId, tenantSlug: resolveTenantSlugWhere() },
      data: params.patch,
    });
    await prisma.portalCatalogBoardItem
      .updateMany({
        where: { inventoryItemId: resolvedItemId },
        data: params.patch,
      })
      .catch(() => null);
  }

  return { resolvedItemId, resolvedBoardItemId };
}

type ExtractedRequest =
  | {
    ok: true;
    mode: "UPLOAD_IMAGE" | "UPLOAD_GALLERY_IMAGE" | "REPLACE_GALLERY_IMAGE" | "UPLOAD_VIDEO_POSTER";
    buffer: Buffer;
    ext: string;
    contentType: string;
    sizeBytes: number;
    itemId?: string;
    boardItemId?: string;
    scopeKey?: string;
    replaceMediaId?: string;
    alt?: string;
    isPublic: boolean;
    setPrimary: boolean;
  }
  | {
    ok: true;
    mode: "UPLOAD_VIDEO";
    buffer: Buffer;
    ext: "mp4" | "webm";
    contentType: "video/mp4" | "video/webm";
    sizeBytes: number;
    durationSec: number | null;
    compress: boolean;
    posterBuffer?: Buffer;
    posterExt?: string;
    originalSizeBytes?: number;
    compressionProfile?: string;
    width?: number;
    height?: number;
    itemId?: string;
    boardItemId?: string;
    scopeKey?: string;
    isPublic: boolean;
  }
  | {
    ok: true;
    mode: "RECOMPRESS_VIDEO";
    itemId?: string;
    boardItemId?: string;
  }
  | {
    ok: true;
    mode: "CLEAR";
    itemId?: string;
    boardItemId?: string;
  }
  | {
    ok: true;
    mode: "CLEAR_VIDEO";
    itemId?: string;
    boardItemId?: string;
  }
  | {
    ok: true;
    mode: "UPDATE_MEDIA_GALLERY";
    itemId?: string;
    boardItemId?: string;
    mediaGallery: ItemMediaEntry[];
    shortVideoUrl?: string | null;
    videoPosterUrl?: string | null;
    videoDurationSec?: number | null;
    imageUrl?: string | null;
  }
  | { ok: false; error: string; status: number; code?: string };

async function extractUploadRequest(req: NextRequest): Promise<ExtractedRequest> {
  const contentType = (req.headers.get("content-type") || "").toLowerCase();

  if (contentType.includes("multipart/form-data")) {
    const form = await req.formData();
    const file = form.get("file");
    const itemIdRaw = form.get("itemId");
    const boardItemIdRaw = form.get("boardItemId");
    const scopeRaw = form.get("scopeKey");
    const mediaKindRaw = String(form.get("mediaKind") || "primary_image").trim().toLowerCase();
    const isPublicRaw = form.get("isPublic");
    const setPrimaryRaw = form.get("setPrimary");
    const altRaw = form.get("alt");
    const durationRaw = form.get("durationSec");
    const compressRaw = form.get("compress");
    const replaceMediaIdRaw = form.get("replaceMediaId");
    const posterFileRaw = form.get("posterFile");
    const originalSizeRaw = form.get("originalSizeBytes");
    const compressionProfileRaw = form.get("compressionProfile");
    const widthRaw = form.get("width");
    const heightRaw = form.get("height");

    const isPublic = isPublicRaw === null ? true : String(isPublicRaw).toLowerCase() !== "false";
    const setPrimary = String(setPrimaryRaw || "").toLowerCase() === "true";
    const compress = String(compressRaw || "").toLowerCase() === "true";

    if (!(file instanceof File)) {
      return {
        ok: false,
        error: "يرجى إرفاق الملف المطلوب / Media file is required.",
        status: 400,
      };
    }

    const buffer = Buffer.from(await file.arrayBuffer());

    if (mediaKindRaw === "short_video" || mediaKindRaw === "video") {
      const clientDuration =
        durationRaw !== null && String(durationRaw).trim() !== ""
          ? Number(String(durationRaw).trim())
          : null;
      const allowRawPreCompress = compress && isFfmpegAvailable();
      if (compress && !isFfmpegAvailable() && buffer.byteLength > MAX_ITEM_VIDEO_SIZE_BYTES) {
        return {
          ok: false,
          code: "FFMPEG_UNAVAILABLE",
          error:
            "ضغط الخادم غير متاح وحجم الفيديو يتجاوز 5 ميجابايت — سيتم الضغط عبر المتصفح / Server compressor unavailable and video > 5 MB.",
          status: 400,
        };
      }
      const checked = validateItemVideoUpload({
        buffer,
        mimeType: file.type,
        clientDurationSec: Number.isFinite(clientDuration) ? clientDuration : null,
        allowRawPreCompress,
      });
      if (!checked.ok) {
        return { ok: false, error: checked.error, status: 400 };
      }

      let posterBuffer: Buffer | undefined;
      let posterExt: string | undefined;
      if (posterFileRaw instanceof File && posterFileRaw.size > 0) {
        const pBuf = Buffer.from(await posterFileRaw.arrayBuffer());
        const pCheck = validateItemImageUpload({ buffer: pBuf, mimeType: posterFileRaw.type });
        if (pCheck.ok) {
          posterBuffer = pBuf;
          posterExt = pCheck.ext;
        }
      }

      const parsedOrigSize = originalSizeRaw ? Number(String(originalSizeRaw)) : NaN;
      const parsedW = widthRaw ? Number(String(widthRaw)) : NaN;
      const parsedH = heightRaw ? Number(String(heightRaw)) : NaN;

      return {
        ok: true,
        mode: "UPLOAD_VIDEO",
        buffer,
        ext: checked.ext,
        contentType: checked.contentType,
        sizeBytes: buffer.byteLength,
        durationSec: checked.durationSec,
        compress,
        posterBuffer,
        posterExt,
        originalSizeBytes:
          Number.isFinite(parsedOrigSize) && parsedOrigSize > 0
            ? Math.floor(parsedOrigSize)
            : undefined,
        compressionProfile: compressionProfileRaw
          ? String(compressionProfileRaw).trim().slice(0, 64)
          : undefined,
        width: Number.isFinite(parsedW) && parsedW > 0 ? Math.floor(parsedW) : undefined,
        height: Number.isFinite(parsedH) && parsedH > 0 ? Math.floor(parsedH) : undefined,
        itemId: itemIdRaw ? String(itemIdRaw).trim() : undefined,
        boardItemId: boardItemIdRaw ? String(boardItemIdRaw).trim() : undefined,
        scopeKey: scopeRaw ? String(scopeRaw).trim() : undefined,
        isPublic,
      };
    }

    const checked = validateItemImageUpload({ buffer, mimeType: file.type });
    if (!checked.ok) {
      return { ok: false, error: checked.error, status: 400 };
    }
    const mode =
      mediaKindRaw === "replace_gallery_image"
        ? "REPLACE_GALLERY_IMAGE"
        : mediaKindRaw === "video_poster"
          ? "UPLOAD_VIDEO_POSTER"
          : mediaKindRaw === "gallery_image"
            ? "UPLOAD_GALLERY_IMAGE"
            : "UPLOAD_IMAGE";
    return {
      ok: true,
      mode,
      buffer,
      ext: checked.ext,
      contentType: checked.contentType,
      sizeBytes: buffer.byteLength,
      itemId: itemIdRaw ? String(itemIdRaw).trim() : undefined,
      boardItemId: boardItemIdRaw ? String(boardItemIdRaw).trim() : undefined,
      scopeKey: scopeRaw ? String(scopeRaw).trim() : undefined,
      replaceMediaId: replaceMediaIdRaw ? String(replaceMediaIdRaw).trim() : undefined,
      alt: altRaw ? String(altRaw).trim().slice(0, 160) : undefined,
      isPublic,
      setPrimary,
    };
  }

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const action = String(body.action || "UPLOAD").trim().toUpperCase();
  const itemId = body.itemId ? String(body.itemId).trim() : undefined;
  const boardItemId = body.boardItemId ? String(body.boardItemId).trim() : undefined;

  if (action === "CLEAR" || action === "REMOVE") {
    return { ok: true, mode: "CLEAR", itemId, boardItemId };
  }

  if (action === "CLEAR_VIDEO" || action === "REMOVE_VIDEO") {
    return { ok: true, mode: "CLEAR_VIDEO", itemId, boardItemId };
  }

  if (action === "RECOMPRESS_VIDEO") {
    return { ok: true, mode: "RECOMPRESS_VIDEO", itemId, boardItemId };
  }

  if (action === "UPDATE_MEDIA_GALLERY" || action === "SYNC_MEDIA") {
    const mediaGallery = normalizeMediaGallery(body.mediaGallery ?? body.mediaGalleryJson ?? []);
    const shortVideoUrl =
      body.shortVideoUrl === null
        ? null
        : body.shortVideoUrl !== undefined
          ? isValidSafeItemImageUrl(body.shortVideoUrl)
          : undefined;
    const videoPosterUrl =
      body.videoPosterUrl === null
        ? null
        : body.videoPosterUrl !== undefined
          ? isValidSafeItemImageUrl(body.videoPosterUrl)
          : undefined;
    const rawDur = body.videoDurationSec;
    const videoDurationSec =
      rawDur === null
        ? null
        : typeof rawDur === "number" && Number.isFinite(rawDur) && rawDur >= 0
          ? Math.min(15, Math.round(rawDur * 10) / 10)
          : undefined;
    const imageUrl =
      body.imageUrl === null
        ? null
        : body.imageUrl !== undefined
          ? isValidSafeItemImageUrl(body.imageUrl)
          : undefined;

    return {
      ok: true,
      mode: "UPDATE_MEDIA_GALLERY",
      itemId,
      boardItemId,
      mediaGallery,
      shortVideoUrl,
      videoPosterUrl,
      videoDurationSec,
      imageUrl,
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
    mode: "UPLOAD_IMAGE",
    buffer: decoded.buffer,
    ext: decoded.ext,
    contentType: decoded.contentType,
    sizeBytes: decoded.buffer.byteLength,
    itemId,
    boardItemId,
    scopeKey: body.scopeKey ? String(body.scopeKey).trim() : undefined,
    isPublic: body.isPublic === false ? false : true,
    setPrimary: true,
  };
}

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    await ensureSqliteDatabaseReady();
    const extracted = await extractUploadRequest(req);
    if (!extracted.ok) {
      return NextResponse.json(
        { success: false, error: extracted.error, ...(extracted.code ? { code: extracted.code } : {}) },
        { status: extracted.status }
      );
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
      const existing = await loadExistingItemMedia({
        itemId: extracted.itemId,
        boardItemId: extracted.boardItemId,
      });
      // Remove legacy/primary image while preserving other gallery images if any
      const remaining = existing.mediaGallery.filter(
        (m) => !(m.type === "image" && m.url === existing.imageUrl)
      );
      const normalized = normalizeMediaGallery(remaining);
      const nextPrimary = normalized.find((m) => m.type === "image" && m.isPrimary)?.url ?? null;

      const synced = await syncItemMediaEverywhere({
        tenantSlug,
        itemId: extracted.itemId,
        boardItemId: extracted.boardItemId,
        patch: {
          imageUrl: nextPrimary,
          mediaGalleryJson: serializeMediaGallery(normalized),
        },
      });
      return NextResponse.json({
        success: true,
        imageUrl: nextPrimary,
        mediaGallery: normalized,
        itemId: synced.resolvedItemId,
        boardItemId: synced.resolvedBoardItemId,
      });
    }

    if (extracted.mode === "CLEAR_VIDEO") {
      if (!extracted.itemId && !extracted.boardItemId) {
        return jsonError("معرف الصنف مطلوب / Item ID is required.", 400);
      }
      const existing = await loadExistingItemMedia({
        itemId: extracted.itemId,
        boardItemId: extracted.boardItemId,
      });
      const withoutVideo = normalizeMediaGallery(
        existing.mediaGallery.filter((m) => m.type !== "video")
      );
      const synced = await syncItemMediaEverywhere({
        tenantSlug,
        itemId: extracted.itemId,
        boardItemId: extracted.boardItemId,
        patch: {
          shortVideoUrl: null,
          videoPosterUrl: null,
          videoDurationSec: null,
          mediaGalleryJson: serializeMediaGallery(withoutVideo),
        },
      });
      return NextResponse.json({
        success: true,
        shortVideoUrl: null,
        videoPosterUrl: null,
        videoDurationSec: null,
        mediaGallery: withoutVideo,
        itemId: synced.resolvedItemId,
        boardItemId: synced.resolvedBoardItemId,
      });
    }

    if (extracted.mode === "UPDATE_MEDIA_GALLERY") {
      if (!extracted.itemId && !extracted.boardItemId) {
        return jsonError("معرف الصنف مطلوب / Item ID is required.", 400);
      }
      const existing = await loadExistingItemMedia({
        itemId: extracted.itemId,
        boardItemId: extracted.boardItemId,
      });
      const normalized = normalizeMediaGallery(extracted.mediaGallery);
      const primaryImg =
        normalized.find((m) => m.type === "image" && m.isPrimary)?.url ??
        normalized.find((m) => m.type === "image")?.url ??
        (extracted.imageUrl !== undefined ? extracted.imageUrl : null);

      const videoEntry = normalized.find((m) => m.type === "video") || null;
      const resolvedVideoUrl =
        extracted.shortVideoUrl !== undefined
          ? extracted.shortVideoUrl
          : videoEntry?.url ?? existing.shortVideoUrl;
      const resolvedVideoDuration =
        extracted.videoDurationSec !== undefined
          ? extracted.videoDurationSec
          : videoEntry?.durationSec ?? (resolvedVideoUrl ? existing.videoDurationSec : null);
      const resolvedPosterUrl =
        extracted.videoPosterUrl !== undefined
          ? extracted.videoPosterUrl
          : resolvedVideoUrl
            ? existing.videoPosterUrl
            : null;

      const synced = await syncItemMediaEverywhere({
        tenantSlug,
        itemId: extracted.itemId,
        boardItemId: extracted.boardItemId,
        patch: {
          imageUrl: primaryImg,
          mediaGalleryJson: serializeMediaGallery(normalized),
          shortVideoUrl: resolvedVideoUrl ?? null,
          videoPosterUrl: resolvedPosterUrl ?? null,
          videoDurationSec: resolvedVideoDuration ?? null,
        },
      });
      return NextResponse.json({
        success: true,
        imageUrl: primaryImg,
        mediaGallery: normalized,
        shortVideoUrl: resolvedVideoUrl ?? null,
        videoPosterUrl: resolvedPosterUrl ?? null,
        videoDurationSec: resolvedVideoDuration ?? null,
        itemId: synced.resolvedItemId,
        boardItemId: synced.resolvedBoardItemId,
      });
    }

    if (extracted.mode === "RECOMPRESS_VIDEO") {
      if (!extracted.itemId && !extracted.boardItemId) {
        return jsonError("معرف الصنف مطلوب / Item ID is required.", 400);
      }
      const existing = await loadExistingItemMedia({
        itemId: extracted.itemId,
        boardItemId: extracted.boardItemId,
      });
      if (!existing.shortVideoUrl) {
        return jsonError("لا يوجد فيديو قصير لهذا الصنف لإعادة ضغطه / No short video to re-compress.", 404);
      }
      const parsedLoc = parseLocalItemMediaUrl(existing.shortVideoUrl);
      if (!parsedLoc) {
        return jsonError(
          "لا يمكن إعادة ضغط فيديو خارجي — يرجى رفع الفيديو محلياً / External video URL cannot be re-compressed on server.",
          400
        );
      }
      const fileData = readItemImageFile(parsedLoc.tenantKey, parsedLoc.filename);
      if (!fileData) {
        return jsonError("ملف الفيديو غير موجود على الخادم / Stored video file not found.", 404);
      }
      const ext = parsedLoc.filename.toLowerCase().endsWith(".webm") ? "webm" : "mp4";
      const compressed = await compressVideoHdFirst(fileData.buffer, ext);
      if (!compressed.ok) {
        return NextResponse.json(
          { success: false, error: compressed.error, code: compressed.code },
          { status: 400 }
        );
      }

      const savedVid = saveItemVideoFile({
        tenantKey: tenantSlug,
        scopeKey: extracted.itemId || extracted.boardItemId || "item",
        buffer: compressed.buffer,
        ext: "mp4",
      });

      let nextPosterUrl = existing.videoPosterUrl;
      if (!nextPosterUrl && compressed.posterBuffer) {
        const savedPoster = saveItemImageFile({
          tenantKey: tenantSlug,
          scopeKey: `${extracted.itemId || extracted.boardItemId || "item"}-poster`,
          buffer: compressed.posterBuffer,
          ext: "jpg",
        });
        nextPosterUrl = savedPoster.imageUrl;
      }

      const existingVideoEntry = existing.mediaGallery.find((m) => m.type === "video");
      const videoEntry: ItemMediaEntry = {
        id: existingVideoEntry?.id || makeMediaId("vid"),
        url: savedVid.videoUrl,
        type: "video",
        isPrimary: false,
        sortOrder: MAX_ITEM_GALLERY_IMAGES,
        durationSec: compressed.durationSec ?? existing.videoDurationSec ?? undefined,
        mimeType: compressed.mimeType,
        sizeBytes: compressed.sizeBytes,
        width: compressed.width ?? undefined,
        height: compressed.height ?? undefined,
        originalSizeBytes: compressed.originalSizeBytes,
        compressionProfile: compressed.compressionProfile,
        isPublic: existingVideoEntry ? existingVideoEntry.isPublic !== false : true,
      };

      const existingImages = existing.mediaGallery.filter((m) => m.type === "image");
      const nextGallery = normalizeMediaGallery([...existingImages, videoEntry]);
      const synced = await syncItemMediaEverywhere({
        tenantSlug,
        itemId: extracted.itemId,
        boardItemId: extracted.boardItemId,
        patch: {
          mediaGalleryJson: serializeMediaGallery(nextGallery),
          shortVideoUrl: savedVid.videoUrl,
          videoPosterUrl: nextPosterUrl ?? null,
          videoDurationSec: compressed.durationSec ?? existing.videoDurationSec ?? null,
        },
      });

      return NextResponse.json({
        success: true,
        url: savedVid.videoUrl,
        shortVideoUrl: savedVid.videoUrl,
        posterUrl: nextPosterUrl ?? null,
        videoPosterUrl: nextPosterUrl ?? null,
        durationSec: compressed.durationSec ?? existing.videoDurationSec ?? null,
        videoDurationSec: compressed.durationSec ?? existing.videoDurationSec ?? null,
        width: compressed.width,
        height: compressed.height,
        originalSizeBytes: compressed.originalSizeBytes,
        sizeBytes: compressed.sizeBytes,
        compressionProfile: compressed.compressionProfile,
        mimeType: compressed.mimeType,
        mediaEntry: videoEntry,
        mediaGallery: nextGallery,
        itemId: synced.resolvedItemId,
        boardItemId: synced.resolvedBoardItemId,
      });
    }

    if (extracted.mode === "UPLOAD_VIDEO_POSTER") {
      const savedPoster = saveItemImageFile({
        tenantKey: tenantSlug,
        scopeKey: `${extracted.itemId || extracted.boardItemId || extracted.scopeKey || "item"}-poster`,
        buffer: extracted.buffer,
        ext: extracted.ext,
      });

      let synced: { resolvedItemId: string | null; resolvedBoardItemId: string | null } = {
        resolvedItemId: extracted.itemId || null,
        resolvedBoardItemId: extracted.boardItemId || null,
      };
      if (extracted.itemId || extracted.boardItemId) {
        synced = await syncItemMediaEverywhere({
          tenantSlug,
          itemId: extracted.itemId,
          boardItemId: extracted.boardItemId,
          patch: {
            videoPosterUrl: savedPoster.imageUrl,
          },
        });
      }

      return NextResponse.json({
        success: true,
        posterUrl: savedPoster.imageUrl,
        videoPosterUrl: savedPoster.imageUrl,
        itemId: synced.resolvedItemId,
        boardItemId: synced.resolvedBoardItemId,
      });
    }

    if (extracted.mode === "UPLOAD_VIDEO") {
      let finalBuffer = extracted.buffer;
      let finalExt: "mp4" | "webm" = extracted.ext;
      let finalContentType: "video/mp4" | "video/webm" = extracted.contentType;
      let finalDuration = extracted.durationSec;
      let finalWidth = extracted.width ?? null;
      let finalHeight = extracted.height ?? null;
      let originalSizeBytes = extracted.originalSizeBytes ?? extracted.sizeBytes;
      let compressionProfile = extracted.compressionProfile ?? null;
      let autoPosterBuffer: Buffer | null = extracted.posterBuffer ?? null;
      let autoPosterExt: string = extracted.posterExt ?? "jpg";

      if (extracted.compress && isFfmpegAvailable()) {
        const compressed = await compressVideoHdFirst(extracted.buffer, extracted.ext);
        if (!compressed.ok) {
          return NextResponse.json(
            { success: false, error: compressed.error, code: compressed.code },
            { status: 400 }
          );
        }
        finalBuffer = compressed.buffer;
        finalExt = compressed.ext;
        finalContentType = compressed.mimeType;
        finalDuration = compressed.durationSec ?? finalDuration;
        finalWidth = compressed.width;
        finalHeight = compressed.height;
        originalSizeBytes = compressed.originalSizeBytes;
        compressionProfile = compressed.compressionProfile;
        if (!autoPosterBuffer && compressed.posterBuffer) {
          autoPosterBuffer = compressed.posterBuffer;
          autoPosterExt = "jpg";
        }
      }

      if (finalBuffer.byteLength > MAX_ITEM_VIDEO_SIZE_BYTES) {
        return jsonError(
          "حجم الفيديو النهائي يتجاوز 5 ميجابايت — يرجى تفعيل الضغط الذكي HD-First / Final video exceeds hard 5 MB limit.",
          400
        );
      }

      const saved = saveItemVideoFile({
        tenantKey: tenantSlug,
        scopeKey: extracted.itemId || extracted.boardItemId || extracted.scopeKey || "item",
        buffer: finalBuffer,
        ext: finalExt,
      });

      let savedPosterUrl: string | null = null;
      if (autoPosterBuffer && autoPosterBuffer.byteLength > 0) {
        const savedPoster = saveItemImageFile({
          tenantKey: tenantSlug,
          scopeKey: `${extracted.itemId || extracted.boardItemId || extracted.scopeKey || "item"}-poster`,
          buffer: autoPosterBuffer,
          ext: autoPosterExt,
        });
        savedPosterUrl = savedPoster.imageUrl;
      }

      const videoEntry: ItemMediaEntry = {
        id: makeMediaId("vid"),
        url: saved.videoUrl,
        type: "video",
        isPrimary: false,
        sortOrder: MAX_ITEM_GALLERY_IMAGES,
        durationSec: finalDuration ?? undefined,
        mimeType: finalContentType,
        sizeBytes: finalBuffer.byteLength,
        ...(finalWidth ? { width: finalWidth } : {}),
        ...(finalHeight ? { height: finalHeight } : {}),
        ...(originalSizeBytes ? { originalSizeBytes } : {}),
        ...(compressionProfile ? { compressionProfile } : {}),
        isPublic: extracted.isPublic,
      };

      let nextGallery: ItemMediaEntry[] = [videoEntry];
      let nextPosterUrl: string | null = savedPosterUrl;
      let synced: { resolvedItemId: string | null; resolvedBoardItemId: string | null } = {
        resolvedItemId: extracted.itemId || null,
        resolvedBoardItemId: extracted.boardItemId || null,
      };

      if (extracted.itemId || extracted.boardItemId) {
        const existing = await loadExistingItemMedia({
          itemId: extracted.itemId,
          boardItemId: extracted.boardItemId,
        });
        const existingImages = existing.mediaGallery.filter((m) => m.type === "image");
        if (existingImages.length === 0 && existing.imageUrl) {
          existingImages.push({
            id: makeMediaId("img"),
            url: existing.imageUrl,
            type: "image",
            isPrimary: true,
            sortOrder: 0,
            isPublic: true,
          });
        }
        nextPosterUrl = savedPosterUrl || existing.videoPosterUrl || null;
        nextGallery = normalizeMediaGallery([...existingImages, videoEntry]);
        synced = await syncItemMediaEverywhere({
          tenantSlug,
          itemId: extracted.itemId,
          boardItemId: extracted.boardItemId,
          patch: {
            mediaGalleryJson: serializeMediaGallery(nextGallery),
            shortVideoUrl: saved.videoUrl,
            videoPosterUrl: nextPosterUrl,
            videoDurationSec: finalDuration,
          },
        });
      }

      return NextResponse.json({
        success: true,
        url: saved.videoUrl,
        shortVideoUrl: saved.videoUrl,
        posterUrl: nextPosterUrl,
        videoPosterUrl: nextPosterUrl,
        durationSec: finalDuration,
        videoDurationSec: finalDuration,
        width: finalWidth,
        height: finalHeight,
        originalSizeBytes,
        sizeBytes: finalBuffer.byteLength,
        compressionProfile,
        mimeType: finalContentType,
        mediaEntry: videoEntry,
        mediaGallery: nextGallery,
        itemId: synced.resolvedItemId,
        boardItemId: synced.resolvedBoardItemId,
      });
    }

    if (extracted.mode === "REPLACE_GALLERY_IMAGE") {
      const saved = saveItemImageFile({
        tenantKey: tenantSlug,
        scopeKey: extracted.itemId || extracted.boardItemId || extracted.scopeKey || "item",
        buffer: extracted.buffer,
        ext: extracted.ext,
      });

      if (!extracted.itemId && !extracted.boardItemId) {
        const replacement: ItemMediaEntry = {
          id: extracted.replaceMediaId || makeMediaId("img"),
          url: saved.imageUrl,
          type: "image",
          isPrimary: extracted.setPrimary,
          sortOrder: 0,
          alt: extracted.alt,
          mimeType: extracted.contentType,
          sizeBytes: extracted.sizeBytes,
          isPublic: extracted.isPublic,
        };
        return NextResponse.json({
          success: true,
          imageUrl: saved.imageUrl,
          uploadedUrl: saved.imageUrl,
          mediaEntry: replacement,
          itemId: null,
          boardItemId: null,
        });
      }

      const existing = await loadExistingItemMedia({
        itemId: extracted.itemId,
        boardItemId: extracted.boardItemId,
      });
      const images = existing.mediaGallery.filter((m) => m.type === "image");
      const videos = existing.mediaGallery.filter((m) => m.type === "video");
      if (images.length === 0 && existing.imageUrl) {
        images.push({
          id: extracted.replaceMediaId || "legacy-img",
          url: existing.imageUrl,
          type: "image",
          isPrimary: true,
          sortOrder: 0,
          isPublic: true,
        });
      }

      let replaced = false;
      const updatedImages = images.map((img) => {
        if (extracted.replaceMediaId && img.id === extracted.replaceMediaId) {
          replaced = true;
          return {
            ...img,
            url: saved.imageUrl,
            mimeType: extracted.contentType,
            sizeBytes: extracted.sizeBytes,
          };
        }
        return img;
      });
      if (!replaced) {
        updatedImages.push({
          id: makeMediaId("img"),
          url: saved.imageUrl,
          type: "image",
          isPrimary: updatedImages.length === 0,
          sortOrder: updatedImages.length,
          mimeType: extracted.contentType,
          sizeBytes: extracted.sizeBytes,
          isPublic: extracted.isPublic,
        });
      }

      const nextGallery = normalizeMediaGallery([...updatedImages.slice(0, MAX_ITEM_GALLERY_IMAGES), ...videos]);
      const primaryUrl =
        nextGallery.find((m) => m.type === "image" && m.isPrimary)?.url || saved.imageUrl;

      const synced = await syncItemMediaEverywhere({
        tenantSlug,
        itemId: extracted.itemId,
        boardItemId: extracted.boardItemId,
        patch: {
          imageUrl: primaryUrl,
          mediaGalleryJson: serializeMediaGallery(nextGallery),
        },
      });

      return NextResponse.json({
        success: true,
        imageUrl: primaryUrl,
        uploadedUrl: saved.imageUrl,
        mediaGallery: nextGallery,
        shortVideoUrl: existing.shortVideoUrl,
        videoPosterUrl: existing.videoPosterUrl,
        videoDurationSec: existing.videoDurationSec,
        itemId: synced.resolvedItemId,
        boardItemId: synced.resolvedBoardItemId,
      });
    }

    // UPLOAD_IMAGE (legacy single image) or UPLOAD_GALLERY_IMAGE (additive gallery image)
    const existing =
      extracted.itemId || extracted.boardItemId
        ? await loadExistingItemMedia({
          itemId: extracted.itemId,
          boardItemId: extracted.boardItemId,
        })
        : null;

    if (extracted.mode === "UPLOAD_GALLERY_IMAGE" && existing) {
      const currentImages = existing.mediaGallery.filter((m) => m.type === "image");
      const seededCount =
        currentImages.length === 0 && existing.imageUrl ? 1 : currentImages.length;
      if (seededCount >= MAX_ITEM_GALLERY_IMAGES) {
        return jsonError(
          `الحد الأقصى للصور هو ${MAX_ITEM_GALLERY_IMAGES} صور لكل صنف / Maximum ${MAX_ITEM_GALLERY_IMAGES} images per item.`,
          400
        );
      }
    }

    const saved = saveItemImageFile({
      tenantKey: tenantSlug,
      scopeKey: extracted.itemId || extracted.boardItemId || extracted.scopeKey || "item",
      buffer: extracted.buffer,
      ext: extracted.ext,
    });

    const newEntry: ItemMediaEntry = {
      id: makeMediaId("img"),
      url: saved.imageUrl,
      type: "image",
      isPrimary: extracted.mode === "UPLOAD_IMAGE" || extracted.setPrimary,
      sortOrder: 0,
      alt: extracted.alt,
      mimeType: extracted.contentType,
      sizeBytes: extracted.sizeBytes,
      isPublic: extracted.isPublic,
    };

    if (!existing) {
      return NextResponse.json({
        success: true,
        imageUrl: saved.imageUrl,
        uploadedUrl: saved.imageUrl,
        mediaEntry: newEntry,
        mediaGallery: [newEntry],
        itemId: null,
        boardItemId: null,
      });
    }

    let images = existing.mediaGallery.filter((m) => m.type === "image");
    const videos = existing.mediaGallery.filter((m) => m.type === "video");

    // Preserve legacy single image in gallery when upgrading item to multi-image
    if (images.length === 0 && existing.imageUrl && extracted.mode === "UPLOAD_GALLERY_IMAGE") {
      images.push({
        id: makeMediaId("img"),
        url: existing.imageUrl,
        type: "image",
        isPrimary: !extracted.setPrimary,
        sortOrder: 0,
        isPublic: true,
      });
    }

    if (extracted.mode === "UPLOAD_IMAGE") {
      // Legacy primary upload: prepend/replace primary slot, keeping up to 8 images
      images = images.map((m) => ({ ...m, isPrimary: false }));
      images = [newEntry, ...images].slice(0, MAX_ITEM_GALLERY_IMAGES);
    } else {
      if (extracted.setPrimary || images.length === 0) {
        images = images.map((m) => ({ ...m, isPrimary: false }));
        newEntry.isPrimary = true;
      }
      newEntry.sortOrder = images.length;
      images = [...images, newEntry].slice(0, MAX_ITEM_GALLERY_IMAGES);
    }

    const nextGallery = normalizeMediaGallery([...images, ...videos]);
    const primaryUrl =
      nextGallery.find((m) => m.type === "image" && m.isPrimary)?.url || saved.imageUrl;

    const synced = await syncItemMediaEverywhere({
      tenantSlug,
      itemId: extracted.itemId,
      boardItemId: extracted.boardItemId,
      patch: {
        imageUrl: primaryUrl,
        mediaGalleryJson: serializeMediaGallery(nextGallery),
      },
    });

    return NextResponse.json({
      success: true,
      imageUrl: primaryUrl,
      uploadedUrl: saved.imageUrl,
      mediaEntry: newEntry,
      mediaGallery: nextGallery,
      shortVideoUrl: existing.shortVideoUrl,
      videoPosterUrl: existing.videoPosterUrl,
      videoDurationSec: existing.videoDurationSec,
      itemId: synced.resolvedItemId,
      boardItemId: synced.resolvedBoardItemId,
    });
  } catch (error) {
    console.error("POST /api/inventory/item-image error:", error);
    return jsonError("تعذر رفع ملف وسائط الصنف / Failed to upload item media", 500);
  }
});
