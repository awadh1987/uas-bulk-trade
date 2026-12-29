"use client";

import React, { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import {
  AlertCircle,
  Camera,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  Expand,
  Film,
  Image as ImageIcon,
  ImagePlus,
  Loader2,
  Package,
  Play,
  Upload,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  buildCleanItemDownloadFilename,
  buildItemImageDownloadHref,
} from "@/lib/itemMediaFilename";
import {
  filterPublicItemMedia,
  formatDurationBadge,
  normalizeItemMedia,
  type ItemMediaEntry,
} from "@/lib/itemMediaTypes";
import {
  getStoredSessionToken,
  getStoredTenantId,
  getStoredTenantSlug,
  isNativeAndroid,
} from "@/lib/apiClient";
import { extractSubdomainSlugFromHost } from "@/lib/tenant/tenantSlug";

function buildMediaAuthHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};
  const token = getStoredSessionToken();
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
    headers["x-uas-session-token"] = token;
  }
  const hostSub =
    !isNativeAndroid() && typeof window !== "undefined"
      ? extractSubdomainSlugFromHost(window.location.host)
      : null;
  const tid = hostSub || getStoredTenantSlug() || getStoredTenantId();
  if (tid && tid !== "default") {
    headers["x-uas-tenant-id"] = tid;
  }
  return headers;
}

const emptySubscribe = () => () => {};

function subscribeDesktopHover(onStoreChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => {};
  }
  const mq = window.matchMedia("(hover: hover) and (pointer: fine)");
  mq.addEventListener?.("change", onStoreChange);
  return () => mq.removeEventListener?.("change", onStoreChange);
}

function getDesktopHoverSnapshot(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(hover: hover) and (pointer: fine)").matches;
}

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB
const ALLOWED_MIMES = new Set(["image/png", "image/jpeg", "image/jpg", "image/webp", "image/gif"]);

export type ItemMediaSize = "xs" | "sm" | "md" | "lg" | "xl";

export interface ItemMediaControlProps {
  imageUrl?: string | null;
  mediaGallery?: ItemMediaEntry[] | null;
  shortVideoUrl?: string | null;
  videoPosterUrl?: string | null;
  videoDurationSec?: number | null;
  /** When true (client portal / public views), hides gallery/video entries marked internal (isPublic === false) */
  publicOnly?: boolean;
  itemName: string;
  sku?: string | null;
  unitLabel?: string | null;
  stockLabel?: string | null;
  priceLabel?: string | null;
  secondaryPriceLabel?: string | null;
  categoryLabel?: string | null;
  /** InventoryItem.id when linked to inventory */
  itemId?: string | null;
  /** PortalCatalogBoardItem.id when linked to published portal board */
  boardItemId?: string | null;
  /** Optional scope prefix when uploading before an item is saved */
  scopeKey?: string;
  /** Enable staff upload/replace controls (false for public/client buyers) */
  canUpload?: boolean;
  /** Override upload endpoint if needed (defaults to /api/inventory/item-image) */
  uploadEndpoint?: string;
  /** Called whenever a new image URL is saved (or cleared) */
  onImageUpdated?: (newImageUrl: string) => void;
  /** Optional toast callback */
  onToast?: (msg: string) => void;
  /** Preset thumbnail size when variant="thumbnail" */
  size?: ItemMediaSize;
  /** Custom size / aspect classes (overrides size preset when provided) */
  sizeClass?: string;
  /** "thumbnail" for compact square avatar/cell, "tile" for responsive catalog card header */
  variant?: "thumbnail" | "tile";
  /** Language direction/labels */
  lang?: "ar" | "en";
  /** Show quick floating action pills on tile/large thumbnails */
  showQuickActions?: boolean;
  className?: string;
  testId?: string;
}

const SIZE_CLASSES: Record<ItemMediaSize, string> = {
  xs: "w-8 h-8 rounded-lg",
  sm: "w-10 h-10 rounded-xl",
  md: "w-12 h-12 rounded-xl",
  lg: "w-16 h-16 rounded-2xl",
  xl: "w-24 h-24 rounded-2xl",
};

interface HoverPopoverState {
  visible: boolean;
  pctX: number;
  pctY: number;
  popoverLeft: number;
  popoverTop: number;
  popoverSize: number;
}

export function ItemMediaControl({
  imageUrl,
  mediaGallery,
  shortVideoUrl,
  videoPosterUrl,
  videoDurationSec,
  publicOnly = false,
  itemName,
  sku,
  unitLabel,
  stockLabel,
  priceLabel,
  secondaryPriceLabel,
  categoryLabel,
  itemId,
  boardItemId,
  scopeKey,
  canUpload = false,
  uploadEndpoint = "/api/inventory/item-image",
  onImageUpdated,
  onToast,
  size = "md",
  sizeClass,
  variant = "thumbnail",
  lang = "ar",
  showQuickActions = true,
  className = "",
  testId,
}: ItemMediaControlProps) {
  const uid = useId();
  const isAr = lang === "ar";
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const triggerRef = useRef<HTMLDivElement | null>(null);

  const [localImageUrl, setLocalImageUrl] = useState<string | null>(imageUrl ?? null);
  const [previewObjectUrl, setPreviewObjectUrl] = useState<string | null>(null);
  const [imgLoadFailed, setImgLoadFailed] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [lightboxTab, setLightboxTab] = useState<"photos" | "video">("photos");
  const [activeImageIdx, setActiveImageIdx] = useState(0);
  const [lightboxZoomed, setLightboxZoomed] = useState(false);
  const [lightboxPan, setLightboxPan] = useState({ x: 50, y: 50 });
  const [uploading, setUploading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadSuccess, setUploadSuccess] = useState<string | null>(null);
  const mounted = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false
  );
  const canDesktopHover = useSyncExternalStore(
    subscribeDesktopHover,
    getDesktopHoverSnapshot,
    () => false
  );
  const [prevImageUrl, setPrevImageUrl] = useState(imageUrl);
  if (prevImageUrl !== imageUrl) {
    setPrevImageUrl(imageUrl);
    setLocalImageUrl(imageUrl ?? null);
    setImgLoadFailed(false);
  }

  const [hoverState, setHoverState] = useState<HoverPopoverState>({
    visible: false,
    pctX: 50,
    pctY: 50,
    popoverLeft: 0,
    popoverTop: 0,
    popoverSize: 280,
  });

  useEffect(() => {
    return () => {
      if (previewObjectUrl) {
        URL.revokeObjectURL(previewObjectUrl);
      }
    };
  }, [previewObjectUrl]);

  const resolvedMedia = React.useMemo(() => {
    const input = {
      imageUrl: localImageUrl,
      mediaGallery: mediaGallery ?? undefined,
      shortVideoUrl: shortVideoUrl ?? null,
      videoPosterUrl: videoPosterUrl ?? null,
      videoDurationSec: videoDurationSec ?? null,
    };
    return publicOnly ? filterPublicItemMedia(input) : normalizeItemMedia(input);
  }, [localImageUrl, mediaGallery, shortVideoUrl, videoPosterUrl, videoDurationSec, publicOnly]);

  const galleryImages = React.useMemo(() => {
    const imgs = resolvedMedia.mediaGallery.filter((m) => m.type === "image");
    if (imgs.length > 0) return imgs;
    if (resolvedMedia.imageUrl) {
      return [
        {
          id: "legacy-primary",
          url: resolvedMedia.imageUrl,
          type: "image" as const,
          isPrimary: true,
          sortOrder: 0,
          isPublic: true,
        },
      ];
    }
    return [];
  }, [resolvedMedia]);

  const effectiveVideoUrl = resolvedMedia.shortVideoUrl;
  const effectiveVideoDuration = resolvedMedia.videoDurationSec;
  const effectivePosterUrl = resolvedMedia.videoPosterUrl || galleryImages[0]?.url || undefined;
  const extraImageCount = Math.max(0, galleryImages.length - 1);
  const primaryImageUrl = galleryImages[0]?.url || resolvedMedia.imageUrl || null;
  const effectiveUrl = previewObjectUrl || (!imgLoadFailed ? primaryImageUrl : null);
  const hasAnyMedia = Boolean(effectiveUrl || effectiveVideoUrl);
  const activeModalImageUrl =
    galleryImages[Math.min(activeImageIdx, Math.max(0, galleryImages.length - 1))]?.url ||
    effectiveUrl;

  useEffect(() => {
    if (!lightboxOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setLightboxOpen(false);
        setLightboxZoomed(false);
      } else if (lightboxTab === "photos" && galleryImages.length > 1) {
        if (e.key === "ArrowRight") {
          setLightboxZoomed(false);
          setActiveImageIdx((idx) => (idx + 1) % galleryImages.length);
        } else if (e.key === "ArrowLeft") {
          setLightboxZoomed(false);
          setActiveImageIdx((idx) => (idx - 1 + galleryImages.length) % galleryImages.length);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [lightboxOpen, lightboxTab, galleryImages.length]);

  const computePopoverPlacement = useCallback((clientX: number, clientY: number) => {
    if (typeof window === "undefined" || !triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const relX = rect.width > 0 ? ((clientX - rect.left) / rect.width) * 100 : 50;
    const relY = rect.height > 0 ? ((clientY - rect.top) / rect.height) * 100 : 50;
    const pctX = Math.max(0, Math.min(100, relX));
    const pctY = Math.max(0, Math.min(100, relY));

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const popW = Math.min(300, Math.max(220, Math.floor(vw * 0.24)));
    const popH = popW + 68;
    const gap = 14;

    // Prefer opening toward the center of the screen (left of thumbnail in RTL right-aligned columns, or right if more room)
    const spaceRight = vw - rect.right - gap;
    const spaceLeft = rect.left - gap;
    let left: number;
    if (isAr) {
      left = spaceLeft >= popW ? rect.left - popW - gap : spaceRight >= popW ? rect.right + gap : Math.max(12, (vw - popW) / 2);
    } else {
      left = spaceRight >= popW ? rect.right + gap : spaceLeft >= popW ? rect.left - popW - gap : Math.max(12, (vw - popW) / 2);
    }

    const idealTop = rect.top + rect.height / 2 - popH / 2;
    const top = Math.max(12, Math.min(vh - popH - 12, idealTop));

    setHoverState({
      visible: true,
      pctX,
      pctY,
      popoverLeft: Math.round(left),
      popoverTop: Math.round(top),
      popoverSize: popW,
    });
  }, [isAr]);

  const handleMouseEnter = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (!canDesktopHover || !effectiveUrl || lightboxOpen) return;
      computePopoverPlacement(e.clientX, e.clientY);
    },
    [canDesktopHover, effectiveUrl, lightboxOpen, computePopoverPlacement]
  );

  const handleMouseMove = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (!canDesktopHover || !effectiveUrl || lightboxOpen) return;
      computePopoverPlacement(e.clientX, e.clientY);
    },
    [canDesktopHover, effectiveUrl, lightboxOpen, computePopoverPlacement]
  );

  const handleMouseLeave = useCallback(() => {
    setHoverState((prev) => (prev.visible ? { ...prev, visible: false } : prev));
  }, []);

  const handleDownload = useCallback(
    async (e?: React.MouseEvent) => {
      e?.stopPropagation();
      const targetUrl =
        lightboxOpen && lightboxTab === "video" && effectiveVideoUrl
          ? effectiveVideoUrl
          : lightboxOpen && activeModalImageUrl
            ? activeModalImageUrl
            : effectiveUrl;
      if (!targetUrl || downloading) return;
      setDownloading(true);
      try {
        const info = buildItemImageDownloadHref({
          imageUrl: targetUrl,
          sku,
          itemName,
        });
        if (info.isInternalPublicAsset) {
          const a = document.createElement("a");
          a.href = info.href;
          a.download = info.downloadFilename;
          document.body.appendChild(a);
          a.click();
          a.remove();
          onToast?.(
            isAr
              ? `⬇️ جاري تنزيل (${itemName})`
              : `⬇️ Downloading (${info.downloadFilename})`
          );
          return;
        }

        // External media fallback: fetch blob for clean filename download
        const resp = await fetch(targetUrl, { mode: "cors" });
        if (!resp.ok) throw new Error("FETCH_FAILED");
        const blob = await resp.blob();
        const ext =
          blob.type === "image/png"
            ? "png"
            : blob.type === "image/webp"
              ? "webp"
              : blob.type === "image/gif"
                ? "gif"
                : blob.type === "video/mp4"
                  ? "mp4"
                  : blob.type === "video/webm"
                    ? "webm"
                    : "jpg";
        const { filenameUtf8 } = buildCleanItemDownloadFilename({
          sku,
          itemName,
          ext,
        });
        const blobUrl = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = blobUrl;
        a.download = filenameUtf8;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(blobUrl), 4000);
        onToast?.(isAr ? `⬇️ تم تنزيل (${filenameUtf8})` : `⬇️ Downloaded ${filenameUtf8}`);
      } catch {
        // Direct link fallback if cross-origin blocks fetch
        const { filenameUtf8 } = buildCleanItemDownloadFilename({
          sku,
          itemName,
          imageUrl: targetUrl,
        });
        const a = document.createElement("a");
        a.href = targetUrl;
        a.download = filenameUtf8;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        document.body.appendChild(a);
        a.click();
        a.remove();
      } finally {
        setDownloading(false);
      }
    },
    [
      lightboxOpen,
      lightboxTab,
      effectiveVideoUrl,
      activeModalImageUrl,
      effectiveUrl,
      downloading,
      sku,
      itemName,
      isAr,
      onToast,
    ]
  );

  const processUploadFile = useCallback(
    async (file: File) => {
      if (!canUpload) return;
      setUploadError(null);
      setUploadSuccess(null);

      const cleanMime = (file.type || "").toLowerCase().split(";")[0].trim();
      if (!ALLOWED_MIMES.has(cleanMime)) {
        const msg = isAr
          ? "صيغة الملف غير مدعومة. يرجى اختيار صورة PNG أو JPG أو WEBP أو GIF."
          : "Unsupported image format. Please choose PNG, JPG, WEBP, or GIF.";
        setUploadError(msg);
        onToast?.(msg);
        return;
      }

      if (file.size <= 0 || file.size > MAX_UPLOAD_BYTES) {
        const msg = isAr
          ? "حجم الصورة يتجاوز الحد المسموح (5 ميجابايت كحد أقصى)."
          : "Image size must not exceed 5 MB.";
        setUploadError(msg);
        onToast?.(msg);
        return;
      }

      const tempUrl = URL.createObjectURL(file);
      setPreviewObjectUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return tempUrl;
      });
      setImgLoadFailed(false);
      setUploading(true);

      try {
        const fd = new FormData();
        fd.append("file", file);
        if (itemId) fd.append("itemId", itemId);
        if (boardItemId) fd.append("boardItemId", boardItemId);
        if (scopeKey || sku) fd.append("scopeKey", scopeKey || sku || "item");

        const res = await fetch(uploadEndpoint, {
          method: "POST",
          headers: buildMediaAuthHeaders(),
          credentials: "include",
          body: fd,
        });
        const data = (await res.json().catch(() => ({}))) as {
          success?: boolean;
          imageUrl?: string;
          error?: string;
        };

        if (!res.ok || !data.success || !data.imageUrl) {
          throw new Error(
            data.error ||
              (isAr ? "تعذر رفع صورة الصنف" : "Failed to upload item picture")
          );
        }

        setLocalImageUrl(data.imageUrl);
        setPreviewObjectUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return null;
        });
        const okMsg = isAr
          ? `✅ تم تحديث صورة الصنف (${itemName}) بنجاح`
          : `✅ Updated picture for ${itemName}`;
        setUploadSuccess(okMsg);
        onImageUpdated?.(data.imageUrl);
        onToast?.(okMsg);
      } catch (err: unknown) {
        setPreviewObjectUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return null;
        });
        const errMsg =
          err instanceof Error
            ? err.message
            : isAr
              ? "حدث خطأ أثناء رفع الصورة"
              : "Error uploading image";
        setUploadError(errMsg);
        onToast?.(errMsg);
      } finally {
        setUploading(false);
        if (fileInputRef.current) {
          fileInputRef.current.value = "";
        }
      }
    },
    [canUpload, isAr, itemId, boardItemId, scopeKey, sku, uploadEndpoint, itemName, onImageUpdated, onToast]
  );

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      if (!canUpload) return;
      e.preventDefault();
      e.stopPropagation();
      setDragOver(false);
      const file = e.dataTransfer.files?.[0];
      if (file) {
        void processUploadFile(file);
      }
    },
    [canUpload, processUploadFile]
  );

  const openPicker = useCallback(
    (e?: React.MouseEvent) => {
      e?.stopPropagation();
      if (!canUpload || uploading) return;
      fileInputRef.current?.click();
    },
    [canUpload, uploading]
  );

  const resolvedContainerClass =
    variant === "tile"
      ? sizeClass || "w-full aspect-[4/3] rounded-xl"
      : sizeClass
        ? `${sizeClass} rounded-xl`
        : SIZE_CLASSES[size];

  const isCompactThumb =
    variant === "thumbnail" && (size === "xs" || size === "sm") && !sizeClass;

  return (
    <>
      {canUpload && (
        <input name="fld_itemmediacontrol_1"
          ref={fileInputRef}
          id={`${uid}-file`}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          className="hidden"
          aria-label={isAr ? `رفع صورة ${itemName}` : `Upload picture for ${itemName}`}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void processUploadFile(f);
          }}
        />
      )}

      <div
        ref={triggerRef}
        data-testid={testId || (sku ? `item-media-${sku}` : undefined)}
        onMouseEnter={handleMouseEnter}
        onMouseMove={handleMouseMove}
        onMouseLeave={handleMouseLeave}
        onDragOver={
          canUpload
            ? (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (!dragOver) setDragOver(true);
              }
            : undefined
        }
        onDragLeave={
          canUpload
            ? (e) => {
                e.preventDefault();
                e.stopPropagation();
                setDragOver(false);
              }
            : undefined
        }
        onDrop={canUpload ? handleDrop : undefined}
        onClick={(e) => {
          e.stopPropagation();
          if (hasAnyMedia || canUpload) {
            setHoverState((p) => ({ ...p, visible: false }));
            setUploadError(null);
            setUploadSuccess(null);
            setActiveImageIdx(0);
            setLightboxTab(!effectiveUrl && effectiveVideoUrl ? "video" : "photos");
            setLightboxOpen(true);
          }
        }}
        role={hasAnyMedia || canUpload ? "button" : undefined}
        tabIndex={hasAnyMedia || canUpload ? 0 : undefined}
        onKeyDown={(e) => {
          if ((e.key === "Enter" || e.key === " ") && (hasAnyMedia || canUpload)) {
            e.preventDefault();
            e.stopPropagation();
            setActiveImageIdx(0);
            setLightboxTab(!effectiveUrl && effectiveVideoUrl ? "video" : "photos");
            setLightboxOpen(true);
          }
        }}
        aria-label={
          effectiveUrl
            ? isAr
              ? `عرض ومعاينة صورة ${itemName}`
              : `View picture of ${itemName}`
            : canUpload
              ? isAr
                ? `رفع صورة للصنف ${itemName}`
                : `Upload picture for ${itemName}`
              : itemName
        }
        className={`group relative overflow-hidden shrink-0 select-none border transition-all ${resolvedContainerClass} ${
          dragOver
            ? "border-emerald-500 ring-2 ring-emerald-500/40 bg-emerald-50/70 dark:bg-emerald-950/40"
            : "border-slate-200/90 dark:border-slate-700/90 bg-slate-100/80 dark:bg-slate-800/80"
        } ${
          effectiveUrl
            ? "cursor-zoom-in hover:ring-2 hover:ring-emerald-500/70"
            : canUpload
              ? "cursor-pointer hover:border-emerald-400 hover:bg-emerald-50/40 dark:hover:bg-emerald-950/20"
              : ""
        } ${className}`}
      >
        {effectiveUrl ? (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={effectiveUrl}
              alt={itemName}
              loading="lazy"
              onError={() => setImgLoadFailed(true)}
              className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
            />

            {/* Tiny non-intrusive media badges (+N photos, ▶ 0:15 video) */}
            {(extraImageCount > 0 || effectiveVideoUrl) && (
              <div
                dir="ltr"
                className="pointer-events-none absolute top-1 start-1 flex items-center gap-1 z-10"
              >
                {extraImageCount > 0 && (
                  <span
                    data-testid="item-media-photo-badge"
                    className="px-1.5 py-0.5 rounded-md bg-slate-950/75 text-white text-[9px] leading-none font-extrabold backdrop-blur-xs shadow-sm"
                  >
                    +{extraImageCount}
                  </span>
                )}
                {effectiveVideoUrl && (
                  <span
                    data-testid="item-media-video-badge"
                    className="px-1.5 py-0.5 rounded-md bg-emerald-600/90 text-white text-[9px] leading-none font-extrabold inline-flex items-center gap-0.5 backdrop-blur-xs shadow-sm"
                  >
                    <Play className="w-2.5 h-2.5 fill-current" />
                    {!isCompactThumb && <span>{formatDurationBadge(effectiveVideoDuration)}</span>}
                  </span>
                )}
              </div>
            )}

            {/* Subtle hover action overlay on non-tiny thumbnails/tiles */}
            {showQuickActions && !isCompactThumb && (
              <div className="pointer-events-none opacity-0 group-hover:opacity-100 transition-opacity duration-150 absolute inset-x-0 bottom-0 p-1 bg-gradient-to-t from-slate-950/75 via-slate-950/35 to-transparent flex items-center justify-end gap-1">
                <button
                  type="button"
                  title={isAr ? "تكبير الصورة" : "View full image"}
                  onClick={(e) => {
                    e.stopPropagation();
                    setHoverState((p) => ({ ...p, visible: false }));
                    setLightboxOpen(true);
                  }}
                  className="pointer-events-auto p-1 rounded-md bg-white/90 hover:bg-white text-slate-900 shadow-sm transition"
                >
                  <Expand className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  title={isAr ? "تنزيل الصورة" : "Download image"}
                  onClick={(e) => void handleDownload(e)}
                  className="pointer-events-auto p-1 rounded-md bg-white/90 hover:bg-white text-slate-900 shadow-sm transition"
                >
                  <Download className="w-3 h-3" />
                </button>
                {canUpload && (
                  <button
                    type="button"
                    title={isAr ? "تغيير الصورة" : "Change image"}
                    onClick={openPicker}
                    className="pointer-events-auto p-1 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white shadow-sm transition"
                  >
                    <Camera className="w-3 h-3" />
                  </button>
                )}
              </div>
            )}
          </>
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center gap-1 text-slate-400 dark:text-slate-500 p-1 text-center">
            {effectiveVideoUrl ? (
              <>
                <Play className={variant === "tile" ? "w-7 h-7 text-emerald-600 fill-emerald-600/20" : "w-4 h-4 text-emerald-600"} />
                {variant === "tile" && (
                  <span className="text-[10px] font-bold text-emerald-700 dark:text-emerald-300">
                    ▶ {formatDurationBadge(effectiveVideoDuration)}
                  </span>
                )}
              </>
            ) : canUpload ? (
              <>
                <ImagePlus className={variant === "tile" ? "w-6 h-6 text-emerald-600/80" : "w-4 h-4 group-hover:text-emerald-600 transition-colors"} />
                {variant === "tile" && (
                  <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400">
                    {isAr ? "إضافة صورة" : "Add Photo"}
                  </span>
                )}
              </>
            ) : (
              <>
                <Package className={variant === "tile" ? "w-7 h-7 opacity-60" : "w-4 h-4 opacity-75"} />
                {variant === "tile" && (
                  <span className="text-[10px] font-semibold opacity-75">
                    {sku || (isAr ? "صنف تجاري" : "Catalog SKU")}
                  </span>
                )}
              </>
            )}
          </div>
        )}

        {uploading && (
          <div className="absolute inset-0 bg-slate-950/60 backdrop-blur-[1px] flex items-center justify-center text-white">
            <Loader2 className="w-4 h-4 animate-spin" />
          </div>
        )}
      </div>

      {/* Desktop Mouse-Over Floating High-Res Cursor-Tracking Zoom Popover (Zero Layout Shift) */}
      {mounted &&
        canDesktopHover &&
        hoverState.visible &&
        effectiveUrl &&
        !lightboxOpen &&
        createPortal(
          <div
            aria-hidden="true"
            style={{
              position: "fixed",
              left: `${hoverState.popoverLeft}px`,
              top: `${hoverState.popoverTop}px`,
              width: `${hoverState.popoverSize}px`,
              zIndex: 9990,
            }}
            className="pointer-events-none rounded-2xl overflow-hidden border border-slate-200/90 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 shadow-2xl backdrop-blur-md animate-in fade-in duration-100"
          >
            <div
              style={{ height: `${hoverState.popoverSize}px` }}
              className="relative w-full overflow-hidden bg-slate-100 dark:bg-slate-950"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={effectiveUrl}
                alt={itemName}
                style={{
                  transformOrigin: `${hoverState.pctX}% ${hoverState.pctY}%`,
                  transform: "scale(1.85)",
                }}
                className="w-full h-full object-cover transition-transform duration-75 ease-out will-change-transform"
              />
              <div className="absolute top-2 right-2 px-2 py-0.5 rounded-full bg-slate-950/70 text-white text-[10px] font-bold inline-flex items-center gap-1 backdrop-blur-xs">
                <ZoomIn className="w-3 h-3 text-emerald-400" />
                <span>1.85×</span>
              </div>
            </div>
            <div
              dir={isAr ? "rtl" : "ltr"}
              className="px-3 py-2 border-t border-slate-200/80 dark:border-slate-800 space-y-0.5"
            >
              <div className="text-xs font-black text-slate-900 dark:text-slate-100 truncate">
                {itemName}
              </div>
              <div className="flex items-center justify-between gap-2 text-[10px] text-slate-500 dark:text-slate-400">
                <span className="font-mono truncate">
                  {sku || categoryLabel || unitLabel || ""}
                </span>
                {priceLabel ? (
                  <span className="font-extrabold text-emerald-700 dark:text-emerald-300 shrink-0">
                    {priceLabel}
                  </span>
                ) : (
                  <span className="text-[10px] text-slate-400 shrink-0">
                    {isAr ? "انقر للعرض والتنزيل" : "Click to view"}
                  </span>
                )}
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* Full-Resolution Lightbox & Upload/Replace Modal */}
      {mounted &&
        lightboxOpen &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label={itemName}
            dir={isAr ? "rtl" : "ltr"}
            onClick={() => {
              setLightboxOpen(false);
              setLightboxZoomed(false);
            }}
            className="fixed inset-0 z-[9995] bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-3 sm:p-6"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              onDragOver={
                canUpload
                  ? (e) => {
                      e.preventDefault();
                      if (!dragOver) setDragOver(true);
                    }
                  : undefined
              }
              onDragLeave={
                canUpload
                  ? (e) => {
                      e.preventDefault();
                      setDragOver(false);
                    }
                  : undefined
              }
              onDrop={canUpload ? handleDrop : undefined}
              className={`relative w-full max-w-2xl rounded-2xl bg-white dark:bg-slate-900 border shadow-2xl overflow-hidden flex flex-col max-h-[92vh] ${
                dragOver
                  ? "border-emerald-500 ring-2 ring-emerald-500/40"
                  : "border-slate-200 dark:border-slate-700"
              }`}
            >
              {/* Header with Item Metadata */}
              <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-start justify-between gap-3 bg-slate-50/70 dark:bg-slate-900/80">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm sm:text-base font-black text-slate-900 dark:text-slate-100 break-words">
                      {itemName}
                    </h3>
                    {sku && (
                      <span className="px-2 py-0.5 rounded-md bg-slate-200/80 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-mono text-[11px] font-bold">
                        <bdi dir="ltr">{sku}</bdi>
                      </span>
                    )}
                    {categoryLabel && (
                      <span className="px-2 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 text-[11px] font-bold">
                        {categoryLabel}
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-600 dark:text-slate-400">
                    {unitLabel && (
                      <span className="font-semibold">
                        {isAr ? "الوحدة:" : "Unit:"} <strong>{unitLabel}</strong>
                      </span>
                    )}
                    {stockLabel && (
                      <span className="px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 font-bold">
                        {stockLabel}
                      </span>
                    )}
                    {priceLabel && (
                      <span className="px-2 py-0.5 rounded-full bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-200 font-extrabold font-mono">
                        {priceLabel}
                      </span>
                    )}
                    {secondaryPriceLabel && (
                      <span className="text-indigo-600 dark:text-indigo-300 font-bold font-mono">
                        {secondaryPriceLabel}
                      </span>
                    )}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setLightboxOpen(false);
                    setLightboxZoomed(false);
                  }}
                  aria-label={isAr ? "إغلاق المعاينة" : "Close preview"}
                  className="p-1.5 rounded-xl bg-slate-200/70 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 shrink-0 transition"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Media Tabs (Photos vs 15s Video) when video exists */}
              {effectiveVideoUrl && (
                <div className="px-4 py-2 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() => {
                      setLightboxTab("photos");
                      setLightboxZoomed(false);
                    }}
                    className={`px-3 py-1.5 rounded-xl font-bold inline-flex items-center gap-1.5 transition ${
                      lightboxTab === "photos"
                        ? "bg-slate-900 text-white dark:bg-emerald-600 dark:text-white shadow-xs"
                        : "bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700"
                    }`}
                  >
                    <ImageIcon className="w-3.5 h-3.5" />
                    <span>
                      {isAr ? `الصور (${galleryImages.length})` : `Photos (${galleryImages.length})`}
                    </span>
                  </button>
                  <button
                    type="button"
                    data-testid="item-media-video-tab"
                    onClick={() => {
                      setLightboxTab("video");
                      setLightboxZoomed(false);
                    }}
                    className={`px-3 py-1.5 rounded-xl font-bold inline-flex items-center gap-1.5 transition ${
                      lightboxTab === "video"
                        ? "bg-emerald-600 text-white shadow-xs"
                        : "bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700"
                    }`}
                  >
                    <Film className="w-3.5 h-3.5" />
                    <span>
                      {isAr
                        ? `فيديو قصير (${formatDurationBadge(effectiveVideoDuration)})`
                        : `15s Video (${formatDurationBadge(effectiveVideoDuration)})`}
                    </span>
                  </button>
                </div>
              )}

              {/* Image Carousel or Video Viewport */}
              {lightboxTab === "video" && effectiveVideoUrl ? (
                <div className="relative flex-1 min-h-[260px] max-h-[62vh] bg-slate-950 flex flex-col items-center justify-center p-3">
                  <video
                    key={effectiveVideoUrl}
                    src={effectiveVideoUrl}
                    poster={effectivePosterUrl}
                    controls
                    playsInline
                    muted
                    preload="metadata"
                    className="max-h-[56vh] w-full rounded-xl bg-black object-contain"
                  />
                  <div className="mt-2 text-[11px] text-slate-300 flex items-center gap-2">
                    <Film className="w-3.5 h-3.5 text-emerald-400" />
                    <span>
                      {isAr
                        ? `فيديو تعريفي قصير (≤ 15 ثانية • ${formatDurationBadge(effectiveVideoDuration)})`
                        : `Short product clip (<= 15s • ${formatDurationBadge(effectiveVideoDuration)})`}
                    </span>
                  </div>
                </div>
              ) : (
                <>
                  <div
                    onClick={() => {
                      if (activeModalImageUrl) setLightboxZoomed((z) => !z);
                    }}
                    onMouseMove={(e) => {
                      if (!lightboxZoomed) return;
                      const r = e.currentTarget.getBoundingClientRect();
                      const x = Math.max(0, Math.min(100, ((e.clientX - r.left) / r.width) * 100));
                      const y = Math.max(0, Math.min(100, ((e.clientY - r.top) / r.height) * 100));
                      setLightboxPan({ x, y });
                    }}
                    className={`relative flex-1 min-h-[240px] max-h-[56vh] bg-slate-100/90 dark:bg-slate-950 flex items-center justify-center overflow-hidden ${
                      activeModalImageUrl
                        ? lightboxZoomed
                          ? "cursor-zoom-out"
                          : "cursor-zoom-in"
                        : ""
                    }`}
                  >
                    {activeModalImageUrl ? (
                      /* eslint-disable-next-line @next/next/no-img-element */
                      <img
                        src={activeModalImageUrl}
                        alt={itemName}
                        style={
                          lightboxZoomed
                            ? {
                                transformOrigin: `${lightboxPan.x}% ${lightboxPan.y}%`,
                                transform: "scale(2.2)",
                              }
                            : undefined
                        }
                        className="max-h-[54vh] w-auto max-w-full object-contain transition-transform duration-150 select-none"
                      />
                    ) : (
                      <div className="p-8 text-center space-y-2 text-slate-400">
                        <Package className="w-12 h-12 mx-auto opacity-50" />
                        <div className="text-xs font-bold">
                          {isAr ? "لا توجد صورة مرفقة لهذا الصنف حالياً" : "No image uploaded for this item yet"}
                        </div>
                      </div>
                    )}

                    {/* Carousel Prev/Next controls */}
                    {galleryImages.length > 1 && (
                      <>
                        <button
                          type="button"
                          aria-label={isAr ? "الصورة السابقة" : "Previous image"}
                          onClick={(e) => {
                            e.stopPropagation();
                            setLightboxZoomed(false);
                            setActiveImageIdx(
                              (idx) => (idx - 1 + galleryImages.length) % galleryImages.length
                            );
                          }}
                          className="absolute start-2.5 top-1/2 -translate-y-1/2 p-2 rounded-full bg-slate-950/65 hover:bg-slate-950/85 text-white shadow-lg transition"
                        >
                          {isAr ? <ChevronRight className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}
                        </button>
                        <button
                          type="button"
                          aria-label={isAr ? "الصورة التالية" : "Next image"}
                          onClick={(e) => {
                            e.stopPropagation();
                            setLightboxZoomed(false);
                            setActiveImageIdx((idx) => (idx + 1) % galleryImages.length);
                          }}
                          className="absolute end-2.5 top-1/2 -translate-y-1/2 p-2 rounded-full bg-slate-950/65 hover:bg-slate-950/85 text-white shadow-lg transition"
                        >
                          {isAr ? <ChevronLeft className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                        </button>
                        <div
                          dir="ltr"
                          className="absolute bottom-2.5 end-2.5 px-2.5 py-0.5 rounded-full bg-slate-950/70 text-white text-[11px] font-bold"
                        >
                          {activeImageIdx + 1} / {galleryImages.length}
                        </div>
                      </>
                    )}

                    {uploading && (
                      <div className="absolute inset-0 bg-slate-950/60 flex flex-col items-center justify-center gap-2 text-white">
                        <Loader2 className="w-7 h-7 animate-spin text-emerald-400" />
                        <span className="text-xs font-bold">
                          {isAr ? "جاري رفع وحفظ الصورة بجودة عالية..." : "Uploading picture..."}
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Thumbnail Strip when multiple images exist */}
                  {galleryImages.length > 1 && (
                    <div
                      dir="auto"
                      className="px-4 py-2 border-t border-slate-200 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-900/90 flex items-center gap-2 overflow-x-auto"
                    >
                      {galleryImages.map((img, idx) => (
                        <button
                          key={img.id || img.url}
                          type="button"
                          onClick={() => {
                            setLightboxZoomed(false);
                            setActiveImageIdx(idx);
                          }}
                          className={`relative w-12 h-12 rounded-lg overflow-hidden shrink-0 border-2 transition ${
                            idx === activeImageIdx
                              ? "border-emerald-500 ring-2 ring-emerald-500/30"
                              : "border-slate-200 dark:border-slate-700 opacity-75 hover:opacity-100"
                          }`}
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={img.url}
                            alt={`${itemName} ${idx + 1}`}
                            loading="lazy"
                            className="w-full h-full object-cover"
                          />
                        </button>
                      ))}
                    </div>
                  )}
                </>
              )}

              {/* Status Alerts */}
              {(uploadError || uploadSuccess) && (
                <div className="px-4 pt-2.5">
                  {uploadError && (
                    <div className="rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 px-3 py-2 text-xs font-bold text-rose-700 dark:text-rose-300 flex items-center gap-2">
                      <AlertCircle className="w-4 h-4 shrink-0" />
                      <span>{uploadError}</span>
                    </div>
                  )}
                  {uploadSuccess && !uploadError && (
                    <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 px-3 py-2 text-xs font-bold text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                      <span>{uploadSuccess}</span>
                    </div>
                  )}
                </div>
              )}

              {/* Footer Toolbar: Zoom (images only), Download (Photo or Video), Staff Upload */}
              <div className="p-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/80 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  {lightboxTab !== "video" && activeModalImageUrl && (
                    <button
                      type="button"
                      onClick={() => setLightboxZoomed((z) => !z)}
                      className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-bold inline-flex items-center gap-1.5 hover:bg-slate-100 dark:hover:bg-slate-700 transition"
                    >
                      {lightboxZoomed ? (
                        <>
                          <ZoomOut className="w-3.5 h-3.5" />
                          <span>{isAr ? "تصغير (1×)" : "Reset Zoom"}</span>
                        </>
                      ) : (
                        <>
                          <ZoomIn className="w-3.5 h-3.5" />
                          <span>{isAr ? "تكبير دقيق (2.2×)" : "Zoom 2.2×"}</span>
                        </>
                      )}
                    </button>
                  )}

                  {(lightboxTab === "video" ? Boolean(effectiveVideoUrl) : Boolean(activeModalImageUrl)) && (
                    <button
                      type="button"
                      disabled={downloading}
                      data-testid="item-media-download-btn"
                      onClick={(e) => void handleDownload(e)}
                      className="px-3.5 py-1.5 rounded-xl border border-emerald-500/70 text-emerald-700 dark:text-emerald-300 bg-emerald-50/60 dark:bg-emerald-950/30 font-extrabold inline-flex items-center gap-1.5 hover:bg-emerald-100/70 dark:hover:bg-emerald-950/60 transition disabled:opacity-50"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>
                        {lightboxTab === "video"
                          ? isAr
                            ? "تنزيل الفيديو"
                            : "Download Video"
                          : isAr
                            ? "تنزيل الصورة"
                            : "Download Photo"}
                      </span>
                    </button>
                  )}
                </div>

                {canUpload && (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[10px] text-slate-500 hidden sm:inline">
                      {isAr
                        ? "اسحب وأفلت صورة هنا أو اضغط للرفع (PNG/JPG/WEBP ≤ 5MB)"
                        : "Drag & drop or pick image (<= 5MB)"}
                    </span>
                    <button
                      type="button"
                      disabled={uploading}
                      data-testid="item-media-upload-btn"
                      onClick={openPicker}
                      className="px-3.5 py-1.5 rounded-xl accent-bg font-extrabold inline-flex items-center gap-1.5 shadow-sm disabled:opacity-50"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      <span>
                        {effectiveUrl
                          ? isAr
                            ? "تغيير الصورة"
                            : "Replace Picture"
                          : isAr
                            ? "رفع صورة الصنف"
                            : "Upload Picture"}
                      </span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
