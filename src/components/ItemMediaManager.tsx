"use client";

import { useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  FileArchive,
  Film,
  Image as ImageIcon,
  ImagePlus,
  Loader2,
  RefreshCw,
  Sparkles,
  Star,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  extractZipMediaEntries,
  matchMediaPathToSku,
} from "@/lib/zipMediaExtractor";
import {
  formatCompressionSummary,
  formatDurationBadge,
  formatFileSizeShort,
  MAX_ITEM_GALLERY_IMAGES,
  MAX_ITEM_IMAGE_SIZE_BYTES,
  MAX_ITEM_RAW_VIDEO_UPLOAD_BYTES,
  MAX_ITEM_VIDEO_DURATION_SEC,
  MAX_ITEM_VIDEO_DURATION_TOLERANCE_SEC,
  MAX_ITEM_VIDEO_SIZE_BYTES,
  normalizeMediaGallery,
  type ItemMediaEntry,
  type VideoCompressionMetadata,
} from "@/lib/itemMediaTypes";
import { compressVideoInBrowserHdFirst } from "@/lib/clientVideoCompressor";
import {
  getStoredSessionToken,
  getStoredTenantId,
  getStoredTenantSlug,
  isNativeAndroid,
} from "@/lib/apiClient";
import { extractSubdomainSlugFromHost } from "@/lib/tenant/tenantSlug";

function buildAuthHeaders(): Record<string, string> {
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

const ALLOWED_IMAGE_TYPES = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp"]);
const ALLOWED_VIDEO_TYPES = new Set(["video/mp4", "video/webm"]);

export async function probeVideoDurationSeconds(file: File): Promise<number> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const video = document.createElement("video");
    video.preload = "metadata";
    video.muted = true;
    const cleanup = () => {
      URL.revokeObjectURL(objectUrl);
      video.removeAttribute("src");
      video.load();
    };
    const timer = window.setTimeout(() => {
      cleanup();
      reject(new Error("TIMEOUT"));
    }, 8000);
    video.onloadedmetadata = () => {
      window.clearTimeout(timer);
      const dur = Number.isFinite(video.duration) ? video.duration : 0;
      cleanup();
      resolve(dur);
    };
    video.onerror = () => {
      window.clearTimeout(timer);
      cleanup();
      reject(new Error("INVALID_VIDEO"));
    };
    video.src = objectUrl;
  });
}

export interface ItemMediaStateSnapshot {
  imageUrl: string | null;
  mediaGallery: ItemMediaEntry[];
  shortVideoUrl: string | null;
  videoPosterUrl: string | null;
  videoDurationSec: number | null;
}

export interface ItemMediaManagerProps {
  itemId?: string | null;
  boardItemId?: string | null;
  scopeKey?: string;
  imageUrl?: string | null;
  mediaGallery?: ItemMediaEntry[];
  shortVideoUrl?: string | null;
  videoPosterUrl?: string | null;
  videoDurationSec?: number | null;
  uploadEndpoint?: string;
  lang?: "ar" | "en";
  onChange: (next: ItemMediaStateSnapshot) => void;
  onToast?: (msg: string) => void;
}

export function ItemMediaManager({
  itemId,
  boardItemId,
  scopeKey,
  imageUrl,
  mediaGallery = [],
  shortVideoUrl,
  videoPosterUrl,
  videoDurationSec,
  uploadEndpoint = "/api/inventory/item-image",
  lang = "ar",
  onChange,
  onToast,
}: ItemMediaManagerProps) {
  const isAr = lang === "ar";
  const imgInputRef = useRef<HTMLInputElement | null>(null);
  const replaceImgInputRef = useRef<HTMLInputElement | null>(null);
  const vidInputRef = useRef<HTMLInputElement | null>(null);
  const posterInputRef = useRef<HTMLInputElement | null>(null);

  const [busy, setBusy] = useState(false);
  const [busyLabel, setBusyLabel] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [replaceTargetId, setReplaceTargetId] = useState<string | null>(null);
  const [confirmDeleteImageId, setConfirmDeleteImageId] = useState<string | null>(null);
  const [confirmDeleteVideo, setConfirmDeleteVideo] = useState(false);

  // Optional HD-First compressor toggle (auto-highlighted when a selected file > 5 MB)
  const [useHdCompressor, setUseHdCompressor] = useState(false);
  const [compressorHighlighted, setCompressorHighlighted] = useState(false);
  const [lastCompressionMeta, setLastCompressionMeta] =
    useState<VideoCompressionMetadata | null>(null);

  const images = useMemo(() => {
    const list = mediaGallery.filter((m) => m.type === "image");
    if (list.length > 0) return list;
    if (imageUrl) {
      return [
        {
          id: "legacy-img",
          url: imageUrl,
          type: "image" as const,
          isPrimary: true,
          sortOrder: 0,
          isPublic: true,
        },
      ];
    }
    return [];
  }, [mediaGallery, imageUrl]);

  const videoEntry = useMemo(
    () => mediaGallery.find((m) => m.type === "video") || null,
    [mediaGallery]
  );

  const effectiveVideoUrl = shortVideoUrl || videoEntry?.url || null;
  const effectiveVideoDur = videoDurationSec ?? videoEntry?.durationSec ?? null;
  const effectiveVideoPublic = videoEntry ? videoEntry.isPublic !== false : true;
  const effectivePosterUrl =
    videoPosterUrl || images.find((i) => i.isPrimary)?.url || images[0]?.url || undefined;

  const activeCompressionBadge = useMemo(() => {
    if (lastCompressionMeta) {
      return formatCompressionSummary(lastCompressionMeta);
    }
    if (videoEntry?.compressionProfile || videoEntry?.originalSizeBytes) {
      return formatCompressionSummary({
        originalSizeBytes: videoEntry.originalSizeBytes,
        sizeBytes: videoEntry.sizeBytes,
        height: videoEntry.height,
        compressionProfile: videoEntry.compressionProfile,
      });
    }
    return "";
  }, [lastCompressionMeta, videoEntry]);

  const persistGalleryUpdate = async (
    nextGallery: ItemMediaEntry[],
    nextVideoUrl: string | null,
    nextVideoDur: number | null,
    nextPosterUrl: string | null = videoPosterUrl ?? null
  ) => {
    const normalized = normalizeMediaGallery(nextGallery);
    const nextPrimary =
      normalized.find((m) => m.type === "image" && m.isPrimary)?.url ||
      normalized.find((m) => m.type === "image")?.url ||
      null;

    onChange({
      imageUrl: nextPrimary,
      mediaGallery: normalized,
      shortVideoUrl: nextVideoUrl,
      videoPosterUrl: nextPosterUrl,
      videoDurationSec: nextVideoDur,
    });

    if (itemId || boardItemId) {
      try {
        const res = await fetch(uploadEndpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...buildAuthHeaders(),
          },
          body: JSON.stringify({
            action: "UPDATE_MEDIA_GALLERY",
            itemId: itemId || undefined,
            boardItemId: boardItemId || undefined,
            mediaGallery: normalized,
            imageUrl: nextPrimary,
            shortVideoUrl: nextVideoUrl,
            videoPosterUrl: nextPosterUrl,
            videoDurationSec: nextVideoDur,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.success) {
          setError(
            data?.error ||
              (isAr ? "تعذر حفظ ترتيب الوسائط" : "Failed to save media gallery changes")
          );
        }
      } catch {
        setError(isAr ? "تعذر الاتصال بالخادم لحفظ الوسائط" : "Network error saving media");
      }
    }
  };

  const handleUploadImages = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setError(null);
    setNotice(null);

    const remainingSlots = MAX_ITEM_GALLERY_IMAGES - images.length;
    if (remainingSlots <= 0) {
      setError(
        isAr
          ? `الحد الأقصى للصور هو ${MAX_ITEM_GALLERY_IMAGES} صور لكل صنف.`
          : `Maximum ${MAX_ITEM_GALLERY_IMAGES} images per item reached.`
      );
      return;
    }

    const selected = Array.from(files).slice(0, remainingSlots);
    setBusy(true);
    setBusyLabel(isAr ? "جاري رفع الصور..." : "Uploading photos...");
    let workingGallery: ItemMediaEntry[] = [
      ...images,
      ...(videoEntry ? [videoEntry] : []),
    ];
    let uploadedCount = 0;

    try {
      for (const file of selected) {
        if (!ALLOWED_IMAGE_TYPES.has(file.type.toLowerCase())) {
          setError(
            isAr
              ? `الصيغة غير مدعومة (${file.name}). المسموح: JPG, PNG, WEBP.`
              : `Unsupported image format (${file.name}). Allowed: JPG, PNG, WEBP.`
          );
          continue;
        }
        if (file.size > MAX_ITEM_IMAGE_SIZE_BYTES) {
          setError(
            isAr
              ? `حجم الصورة ${file.name} يتجاوز 5 ميجابايت.`
              : `Image ${file.name} exceeds the 5 MB limit.`
          );
          continue;
        }

        const fd = new FormData();
        fd.append("file", file);
        fd.append("mediaKind", "gallery_image");
        fd.append("isPublic", "true");
        if (itemId) fd.append("itemId", itemId);
        if (boardItemId) fd.append("boardItemId", boardItemId);
        if (scopeKey) fd.append("scopeKey", scopeKey);

        const res = await fetch(uploadEndpoint, {
          method: "POST",
          headers: buildAuthHeaders(),
          body: fd,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.success) {
          setError(
            data?.error ||
              (isAr ? `فشل رفع ${file.name}` : `Failed to upload ${file.name}`)
          );
          continue;
        }
        uploadedCount += 1;
        if (Array.isArray(data.mediaGallery) && (itemId || boardItemId)) {
          workingGallery = data.mediaGallery;
        } else if (data.mediaEntry) {
          workingGallery = normalizeMediaGallery([...workingGallery, data.mediaEntry]);
        }
      }

      if (uploadedCount > 0) {
        const normalized = normalizeMediaGallery(workingGallery);
        const primaryUrl =
          normalized.find((m) => m.type === "image" && m.isPrimary)?.url ||
          normalized.find((m) => m.type === "image")?.url ||
          imageUrl ||
          null;
        onChange({
          imageUrl: primaryUrl,
          mediaGallery: normalized,
          shortVideoUrl: effectiveVideoUrl,
          videoPosterUrl: videoPosterUrl ?? null,
          videoDurationSec: effectiveVideoDur,
        });
        const msg = isAr
          ? `تم رفع ${uploadedCount} صورة بنجاح`
          : `Uploaded ${uploadedCount} image(s)`;
        setNotice(msg);
        onToast?.(msg);
      }
    } finally {
      setBusy(false);
      setBusyLabel(null);
      if (imgInputRef.current) imgInputRef.current.value = "";
    }
  };

  const handleReplaceImageFile = async (files: FileList | null) => {
    const file = files?.[0];
    const targetId = replaceTargetId;
    if (!file || !targetId) return;
    setError(null);
    setNotice(null);

    if (!ALLOWED_IMAGE_TYPES.has(file.type.toLowerCase())) {
      setError(
        isAr
          ? "صيغة الصورة غير مدعومة (المسموح: JPG, PNG, WEBP)."
          : "Unsupported image format (JPG, PNG, WEBP only)."
      );
      if (replaceImgInputRef.current) replaceImgInputRef.current.value = "";
      return;
    }
    if (file.size > MAX_ITEM_IMAGE_SIZE_BYTES) {
      setError(
        isAr ? "حجم الصورة يتجاوز 5 ميجابايت." : "Image exceeds the 5 MB size limit."
      );
      if (replaceImgInputRef.current) replaceImgInputRef.current.value = "";
      return;
    }

    setBusy(true);
    setBusyLabel(isAr ? "جاري استبدال الصورة..." : "Replacing photo...");
    try {
      const targetImg = images.find((i) => i.id === targetId);
      const fd = new FormData();
      fd.append("file", file);
      fd.append("mediaKind", "replace_gallery_image");
      fd.append("replaceMediaId", targetId);
      fd.append("isPublic", targetImg?.isPublic === false ? "false" : "true");
      if (targetImg?.isPrimary) fd.append("setPrimary", "true");
      if (itemId) fd.append("itemId", itemId);
      if (boardItemId) fd.append("boardItemId", boardItemId);
      if (scopeKey) fd.append("scopeKey", scopeKey);

      const res = await fetch(uploadEndpoint, {
        method: "POST",
        headers: buildAuthHeaders(),
        body: fd,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        setError(data?.error || (isAr ? "فشل استبدال الصورة" : "Failed to replace image"));
        return;
      }

      const nextGallery: ItemMediaEntry[] =
        Array.isArray(data.mediaGallery) && (itemId || boardItemId)
          ? data.mediaGallery
          : normalizeMediaGallery([
              ...images.map((img) =>
                img.id === targetId
                  ? {
                      ...img,
                      url: data.uploadedUrl || data.imageUrl || img.url,
                      mimeType: file.type,
                      sizeBytes: file.size,
                    }
                  : img
              ),
              ...(videoEntry ? [videoEntry] : []),
            ]);
      const nextPrimary =
        nextGallery.find((m) => m.type === "image" && m.isPrimary)?.url ||
        data.imageUrl ||
        imageUrl ||
        null;

      onChange({
        imageUrl: nextPrimary,
        mediaGallery: nextGallery,
        shortVideoUrl: effectiveVideoUrl,
        videoPosterUrl: videoPosterUrl ?? null,
        videoDurationSec: effectiveVideoDur,
      });
      const msg = isAr ? "تم استبدال الصورة مع الحفاظ على الترتيب" : "Photo replaced in place";
      setNotice(msg);
      onToast?.(msg);
    } finally {
      setBusy(false);
      setBusyLabel(null);
      setReplaceTargetId(null);
      if (replaceImgInputRef.current) replaceImgInputRef.current.value = "";
    }
  };

  const handleUploadPoster = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    setError(null);
    setNotice(null);

    if (!ALLOWED_IMAGE_TYPES.has(file.type.toLowerCase())) {
      setError(
        isAr
          ? "صيغة غلاف الفيديو غير مدعومة (JPG, PNG, WEBP)."
          : "Unsupported poster format (JPG, PNG, WEBP only)."
      );
      if (posterInputRef.current) posterInputRef.current.value = "";
      return;
    }
    if (file.size > MAX_ITEM_IMAGE_SIZE_BYTES) {
      setError(isAr ? "حجم صورة الغلاف يتجاوز 5MB." : "Poster image exceeds 5 MB.");
      if (posterInputRef.current) posterInputRef.current.value = "";
      return;
    }

    setBusy(true);
    setBusyLabel(isAr ? "جاري رفع غلاف الفيديو..." : "Uploading video poster...");
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("mediaKind", "video_poster");
      if (itemId) fd.append("itemId", itemId);
      if (boardItemId) fd.append("boardItemId", boardItemId);
      if (scopeKey) fd.append("scopeKey", scopeKey);

      const res = await fetch(uploadEndpoint, {
        method: "POST",
        headers: buildAuthHeaders(),
        body: fd,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success || !data?.videoPosterUrl) {
        setError(data?.error || (isAr ? "تعذر رفع غلاف الفيديو" : "Failed to upload video poster"));
        return;
      }

      onChange({
        imageUrl: images.find((i) => i.isPrimary)?.url || imageUrl || null,
        mediaGallery: normalizeMediaGallery([...images, ...(videoEntry ? [videoEntry] : [])]),
        shortVideoUrl: effectiveVideoUrl,
        videoPosterUrl: data.videoPosterUrl,
        videoDurationSec: effectiveVideoDur,
      });
      const msg = isAr ? "تم تحديث غلاف الفيديو بنجاح" : "Video poster cover updated";
      setNotice(msg);
      onToast?.(msg);
    } finally {
      setBusy(false);
      setBusyLabel(null);
      if (posterInputRef.current) posterInputRef.current.value = "";
    }
  };

  const handleUploadVideo = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    setError(null);
    setNotice(null);
    setConfirmDeleteVideo(false);

    if (!ALLOWED_VIDEO_TYPES.has(file.type.toLowerCase())) {
      setError(
        isAr
          ? "صيغة الفيديو غير مدعومة (المسموح: MP4 أو WEBM فقط)."
          : "Unsupported video format (MP4 or WEBM only)."
      );
      if (vidInputRef.current) vidInputRef.current.value = "";
      return;
    }

    const exceeds5Mb = file.size > MAX_ITEM_VIDEO_SIZE_BYTES;
    if (exceeds5Mb) {
      setUseHdCompressor(true);
      setCompressorHighlighted(true);
    }

    if (file.size > MAX_ITEM_RAW_VIDEO_UPLOAD_BYTES) {
      setError(
        isAr
          ? `حجم الملف (${formatFileSizeShort(file.size)}) يتجاوز حد المعالجة (35MB). يرجى قص الفيديو قبل الرفع.`
          : `Raw video (${formatFileSizeShort(file.size)}) exceeds 35 MB processing limit.`
      );
      if (vidInputRef.current) vidInputRef.current.value = "";
      return;
    }

    const shouldCompress = useHdCompressor || exceeds5Mb;

    setBusy(true);
    setBusyLabel(
      shouldCompress
        ? isAr
          ? "جاري فحص وضغط الفيديو بأعلى دقة HD (≤ 5MB)..."
          : "Inspecting & compressing video (HD-First <= 5 MB)..."
        : isAr
          ? "جاري رفع الفيديو القصير..."
          : "Uploading short video..."
    );

    try {
      let durationSec = 0;
      try {
        durationSec = await probeVideoDurationSeconds(file);
      } catch {
        setError(
          isAr
            ? "تعذر قراءة مدة الفيديو، تأكد أن الملف MP4 أو WEBM سليم."
            : "Could not read video metadata. Please select a valid MP4/WEBM file."
        );
        return;
      }

      if (durationSec > MAX_ITEM_VIDEO_DURATION_TOLERANCE_SEC) {
        setError(
          isAr
            ? `الفيديو يتجاوز الحد الأقصى (${MAX_ITEM_VIDEO_DURATION_SEC} ثانية — مدة الملف ${Math.ceil(durationSec)}ث) / Video exceeds ${MAX_ITEM_VIDEO_DURATION_SEC}s max duration.`
            : `Video exceeds maximum ${MAX_ITEM_VIDEO_DURATION_SEC}s limit (${Math.ceil(durationSec)}s) / الفيديو يتجاوز 15 ثانية.`
        );
        return;
      }

      const sendVideoMultipart = async (params: {
        uploadFile: File;
        compressOnServer: boolean;
        posterFile?: File | null;
        originalSizeBytes?: number;
        compressionProfile?: string;
        width?: number;
        height?: number;
        durSec: number;
      }) => {
        const fd = new FormData();
        fd.append("file", params.uploadFile);
        fd.append("mediaKind", "short_video");
        fd.append("durationSec", String(Math.round(params.durSec * 10) / 10));
        fd.append("isPublic", effectiveVideoPublic ? "true" : "false");
        if (params.compressOnServer) fd.append("compress", "true");
        if (params.posterFile) fd.append("posterFile", params.posterFile);
        if (params.originalSizeBytes) fd.append("originalSizeBytes", String(params.originalSizeBytes));
        if (params.compressionProfile) fd.append("compressionProfile", params.compressionProfile);
        if (params.width) fd.append("width", String(params.width));
        if (params.height) fd.append("height", String(params.height));
        if (itemId) fd.append("itemId", itemId);
        if (boardItemId) fd.append("boardItemId", boardItemId);
        if (scopeKey) fd.append("scopeKey", scopeKey);

        const res = await fetch(uploadEndpoint, {
          method: "POST",
          headers: buildAuthHeaders(),
          body: fd,
        });
        const data = await res.json().catch(() => ({}));
        return { res, data };
      };

      let attempt = await sendVideoMultipart({
        uploadFile: file,
        compressOnServer: shouldCompress,
        durSec: durationSec,
      });

      // Fallback to browser HD-first compressor if server ffmpeg is unavailable
      if (!attempt.res.ok && attempt.data?.code === "FFMPEG_UNAVAILABLE") {
        setBusyLabel(
          isAr
            ? "جاري ضغط الفيديو في المتصفح (HD-First ≤ 5MB)..."
            : "Compressing video in browser (HD-First <= 5 MB)..."
        );
        try {
          const clientRes = await compressVideoInBrowserHdFirst(file);
          attempt = await sendVideoMultipart({
            uploadFile: clientRes.file,
            compressOnServer: false,
            posterFile: clientRes.posterFile,
            originalSizeBytes: clientRes.originalSizeBytes,
            compressionProfile: clientRes.compressionProfile,
            width: clientRes.width,
            height: clientRes.height,
            durSec: clientRes.durationSec,
          });
        } catch (err: unknown) {
          setError(
            err instanceof Error
              ? err.message
              : isAr
                ? "تعذر ضغط الفيديو إلى أقل من 5MB"
                : "Could not compress video under 5 MB"
          );
          return;
        }
      }

      const { res, data } = attempt;
      if (!res.ok || !data?.success) {
        setError(
          data?.error || (isAr ? "فشل رفع الفيديو القصير" : "Failed to upload short video")
        );
        return;
      }

      const nextVideoUrl: string = data.shortVideoUrl || data.url;
      const nextPosterUrl: string | null = data.videoPosterUrl ?? data.posterUrl ?? videoPosterUrl ?? null;
      const nextDuration: number | null =
        typeof data.videoDurationSec === "number"
          ? data.videoDurationSec
          : typeof data.durationSec === "number"
            ? data.durationSec
            : Math.min(MAX_ITEM_VIDEO_DURATION_SEC, Math.round(durationSec * 10) / 10);

      if (data.compressionProfile || (data.originalSizeBytes && data.sizeBytes)) {
        setLastCompressionMeta({
          url: nextVideoUrl,
          posterUrl: nextPosterUrl,
          durationSec: nextDuration,
          width: data.width ?? null,
          height: data.height ?? null,
          originalSizeBytes: data.originalSizeBytes ?? file.size,
          sizeBytes: data.sizeBytes ?? file.size,
          compressionProfile: data.compressionProfile || "HD",
        });
      }

      const nextGallery: ItemMediaEntry[] =
        Array.isArray(data.mediaGallery) && (itemId || boardItemId)
          ? data.mediaGallery
          : normalizeMediaGallery([
              ...images,
              {
                id: data.mediaEntry?.id || `vid_${Date.now()}`,
                url: nextVideoUrl,
                type: "video",
                isPrimary: false,
                sortOrder: images.length,
                durationSec: nextDuration ?? undefined,
                mimeType: data.mimeType || file.type,
                sizeBytes: data.sizeBytes || file.size,
                width: data.width ?? undefined,
                height: data.height ?? undefined,
                originalSizeBytes: data.originalSizeBytes ?? file.size,
                compressionProfile: data.compressionProfile ?? undefined,
                isPublic: effectiveVideoPublic,
              },
            ]);

      onChange({
        imageUrl: images.find((i) => i.isPrimary)?.url || imageUrl || null,
        mediaGallery: nextGallery,
        shortVideoUrl: nextVideoUrl,
        videoPosterUrl: nextPosterUrl,
        videoDurationSec: nextDuration,
      });

      const statsText = data.compressionProfile
        ? formatCompressionSummary({
            originalSizeBytes: data.originalSizeBytes ?? file.size,
            sizeBytes: data.sizeBytes,
            height: data.height,
            compressionProfile: data.compressionProfile,
          })
        : "";
      const msg = isAr
        ? `تم رفع الفيديو القصير (${formatDurationBadge(nextDuration)})${statsText ? ` • ${statsText}` : ""}`
        : `Short video uploaded (${formatDurationBadge(nextDuration)})${statsText ? ` • ${statsText}` : ""}`;
      setNotice(msg);
      onToast?.(msg);
    } finally {
      setBusy(false);
      setBusyLabel(null);
      if (vidInputRef.current) vidInputRef.current.value = "";
    }
  };

  const handleRecompressExistingVideo = async () => {
    if (!effectiveVideoUrl || (!itemId && !boardItemId)) return;
    setError(null);
    setNotice(null);
    setBusy(true);
    setBusyLabel(
      isAr ? "جاري إعادة ضغط الفيديو (HD-First ≤ 5MB)..." : "Re-compressing video (HD-First <= 5 MB)..."
    );
    try {
      const res = await fetch(uploadEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...buildAuthHeaders() },
        body: JSON.stringify({
          action: "RECOMPRESS_VIDEO",
          itemId: itemId || undefined,
          boardItemId: boardItemId || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        setError(
          data?.error || (isAr ? "تعذر إعادة ضغط الفيديو" : "Failed to re-compress video")
        );
        return;
      }

      const meta: VideoCompressionMetadata = {
        url: data.shortVideoUrl || data.url,
        posterUrl: data.videoPosterUrl ?? data.posterUrl ?? videoPosterUrl ?? null,
        durationSec: data.videoDurationSec ?? data.durationSec ?? effectiveVideoDur,
        width: data.width ?? null,
        height: data.height ?? null,
        originalSizeBytes: data.originalSizeBytes ?? videoEntry?.sizeBytes ?? 0,
        sizeBytes: data.sizeBytes ?? 0,
        compressionProfile: data.compressionProfile || "HD",
      };
      setLastCompressionMeta(meta);

      onChange({
        imageUrl: images.find((i) => i.isPrimary)?.url || imageUrl || null,
        mediaGallery: Array.isArray(data.mediaGallery)
          ? data.mediaGallery
          : normalizeMediaGallery([...images, ...(videoEntry ? [videoEntry] : [])]),
        shortVideoUrl: meta.url || effectiveVideoUrl,
        videoPosterUrl: meta.posterUrl ?? null,
        videoDurationSec: meta.durationSec ?? null,
      });

      const summary = formatCompressionSummary(meta);
      const msg = isAr
        ? `تم ضغط الفيديو بأعلى دقة ممكنة: ${summary}`
        : `Video re-compressed: ${summary}`;
      setNotice(msg);
      onToast?.(msg);
    } finally {
      setBusy(false);
      setBusyLabel(null);
    }
  };

  const handleSetPrimary = (id: string) => {
    const updatedImages = images.map((img) => ({ ...img, isPrimary: img.id === id }));
    void persistGalleryUpdate(
      [...updatedImages, ...(videoEntry ? [videoEntry] : [])],
      effectiveVideoUrl,
      effectiveVideoDur
    );
  };

  const handleMoveImage = (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (target < 0 || target >= images.length) return;
    const copy = [...images];
    const [moved] = copy.splice(idx, 1);
    copy.splice(target, 0, moved);
    const reordered = copy.map((img, i) => ({ ...img, sortOrder: i }));
    void persistGalleryUpdate(
      [...reordered, ...(videoEntry ? [videoEntry] : [])],
      effectiveVideoUrl,
      effectiveVideoDur
    );
  };

  const handleToggleImagePublic = (id: string) => {
    const updatedImages = images.map((img) =>
      img.id === id ? { ...img, isPublic: img.isPublic === false ? true : false } : img
    );
    void persistGalleryUpdate(
      [...updatedImages, ...(videoEntry ? [videoEntry] : [])],
      effectiveVideoUrl,
      effectiveVideoDur
    );
  };

  const handleConfirmRemoveImage = (id: string) => {
    setConfirmDeleteImageId(null);
    const remaining = images.filter((img) => img.id !== id);
    void persistGalleryUpdate(
      [...remaining, ...(videoEntry ? [videoEntry] : [])],
      effectiveVideoUrl,
      effectiveVideoDur
    );
  };

  const handleToggleVideoPublic = () => {
    if (!effectiveVideoUrl) return;
    const nextVid: ItemMediaEntry = videoEntry
      ? { ...videoEntry, isPublic: videoEntry.isPublic === false ? true : false }
      : {
          id: `vid_${Date.now()}`,
          url: effectiveVideoUrl,
          type: "video",
          isPrimary: false,
          sortOrder: images.length,
          durationSec: effectiveVideoDur ?? undefined,
          isPublic: false,
        };
    void persistGalleryUpdate([...images, nextVid], effectiveVideoUrl, effectiveVideoDur);
  };

  const handleRemoveVideo = async () => {
    setConfirmDeleteVideo(false);
    setError(null);
    setLastCompressionMeta(null);
    if (itemId || boardItemId) {
      setBusy(true);
      setBusyLabel(isAr ? "جاري إزالة الفيديو..." : "Removing video...");
      try {
        await fetch(uploadEndpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...buildAuthHeaders() },
          body: JSON.stringify({
            action: "CLEAR_VIDEO",
            itemId: itemId || undefined,
            boardItemId: boardItemId || undefined,
          }),
        });
      } finally {
        setBusy(false);
        setBusyLabel(null);
      }
    }
    onChange({
      imageUrl: images.find((i) => i.isPrimary)?.url || imageUrl || null,
      mediaGallery: normalizeMediaGallery(images),
      shortVideoUrl: null,
      videoPosterUrl: null,
      videoDurationSec: null,
    });
  };

  return (
    <div
      dir={isAr ? "rtl" : "ltr"}
      className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/50 p-3 space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-xs font-extrabold text-slate-800 dark:text-slate-100">
            {isAr
              ? `معرض وسائط الصنف (${images.length}/${MAX_ITEM_GALLERY_IMAGES} صور + فيديو ≤ 15ث / 5MB)`
              : `Item Media Manager (${images.length}/${MAX_ITEM_GALLERY_IMAGES} photos + 15s / 5 MB video)`}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            {isAr
              ? "الصور (JPG/PNG/WEBP ≤ 5MB) • الفيديو (MP4/WEBM ≤ 15ثانية و 5MB بضغط HD-First اختياري) • تحكم بالنشر/الاستبدال/الترتيب"
              : "Images (JPG/PNG/WEBP ≤ 5MB) • Video (MP4/WEBM ≤ 15s & 5MB with optional HD-First compressor) • Full control per file"}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <input id="fld-itemmediamanager-1" name="fld_itemmediamanager_2" aria-label="رفع ملف / Upload file"
            ref={imgInputRef}
            type="file"
            multiple
            accept="image/jpeg,image/png,image/webp"
            className="hidden"
            onChange={(e) => void handleUploadImages(e.target.files)}
          />
          <input id="fld-itemmediamanager-3" name="fld_itemmediamanager_4" aria-label="رفع ملف / Upload file"
            ref={replaceImgInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="hidden"
            onChange={(e) => void handleReplaceImageFile(e.target.files)}
          />
          <input id="fld-itemmediamanager-5" name="fld_itemmediamanager_6" aria-label="رفع ملف / Upload file"
            ref={vidInputRef}
            type="file"
            accept="video/mp4,video/webm"
            className="hidden"
            onChange={(e) => void handleUploadVideo(e.target.files)}
          />
          <input id="fld-itemmediamanager-7" name="fld_itemmediamanager_8" aria-label="رفع ملف / Upload file"
            ref={posterInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="hidden"
            onChange={(e) => void handleUploadPoster(e.target.files)}
          />

          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setUseHdCompressor((v) => !v);
              setCompressorHighlighted(false);
            }}
            title={
              isAr
                ? "ضغط ذكي يحافظ على دقة 1080p/720p HD أولاً ويضمن حجم ≤ 5MB تلقائياً"
                : "HD-First compressor keeps 1080p/720p quality first while staying <= 5 MB"
            }
            className={`px-2 py-1.5 rounded-lg border text-[11px] font-bold inline-flex items-center gap-1 transition ${
              useHdCompressor
                ? compressorHighlighted
                  ? "bg-amber-500/20 border-amber-500 text-amber-800 dark:text-amber-200 ring-1 ring-amber-400"
                  : "bg-indigo-100 dark:bg-indigo-950/60 border-indigo-400 text-indigo-800 dark:text-indigo-200"
                : "bg-white dark:bg-slate-800 border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700"
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>
              {isAr
                ? `ضغط HD-First: ${useHdCompressor ? "مفعّل" : "تلقائي > 5MB"}`
                : `HD-First: ${useHdCompressor ? "ON" : "Auto > 5MB"}`}
            </span>
          </button>

          <button
            type="button"
            disabled={busy || images.length >= MAX_ITEM_GALLERY_IMAGES}
            onClick={() => imgInputRef.current?.click()}
            className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-[11px] font-bold inline-flex items-center gap-1 transition"
          >
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ImagePlus className="w-3.5 h-3.5" />}
            <span>{isAr ? "إضافة صور" : "Add Photos"}</span>
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() => vidInputRef.current?.click()}
            className="px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-[11px] font-bold inline-flex items-center gap-1 transition"
          >
            <Film className="w-3.5 h-3.5" />
            <span>
              {effectiveVideoUrl
                ? isAr
                  ? "استبدال الفيديو"
                  : "Replace Video"
                : isAr
                  ? "رفع فيديو 15ث"
                  : "Upload 15s Video"}
            </span>
          </button>
        </div>
      </div>

      {busy && busyLabel && (
        <div className="rounded-lg bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800 px-2.5 py-1.5 text-[11px] font-bold text-indigo-700 dark:text-indigo-300 flex items-center gap-1.5">
          <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
          <span>{busyLabel}</span>
        </div>
      )}

      {error && (
        <div className="rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 px-2.5 py-1.5 text-[11px] font-bold text-rose-700 dark:text-rose-300 flex items-center gap-1.5">
          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {notice && !error && (
        <div className="rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 px-2.5 py-1.5 text-[11px] font-bold text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {/* Gallery Thumbnails Grid */}
      {images.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {images.map((img, idx) => {
            const isPub = img.isPublic !== false;
            const isConfirmingDelete = confirmDeleteImageId === img.id;
            return (
              <div
                key={img.id || img.url}
                className={`relative rounded-xl overflow-hidden border bg-white dark:bg-slate-900 ${
                  img.isPrimary
                    ? "border-emerald-500 ring-1 ring-emerald-500/40"
                    : "border-slate-200 dark:border-slate-700"
                }`}
              >
                <div className="relative aspect-square bg-slate-100 dark:bg-slate-950">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={img.url}
                    alt={img.alt || `Photo ${idx + 1}`}
                    loading="lazy"
                    className="w-full h-full object-cover"
                  />
                  {img.isPrimary && (
                    <span className="absolute top-1 start-1 px-1.5 py-0.5 rounded bg-emerald-600 text-white text-[9px] font-bold">
                      {isAr ? "رئيسية" : "Primary"}
                    </span>
                  )}
                  <span
                    className={`absolute top-1 end-1 px-1.5 py-0.5 rounded text-[9px] font-bold ${
                      isPub
                        ? "bg-sky-600/90 text-white"
                        : "bg-slate-800/90 text-amber-300"
                    }`}
                  >
                    {isPub ? (isAr ? "عام" : "Public") : isAr ? "داخلي" : "Internal"}
                  </span>
                </div>

                {isConfirmingDelete ? (
                  <div className="p-1.5 flex items-center justify-between gap-1 bg-rose-50 dark:bg-rose-950/60 border-t border-rose-200 dark:border-rose-800 text-[10px]">
                    <span className="font-bold text-rose-700 dark:text-rose-200">
                      {isAr ? "حذف؟" : "Remove?"}
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => handleConfirmRemoveImage(img.id)}
                        className="px-1.5 py-0.5 rounded bg-rose-600 text-white font-bold hover:bg-rose-700"
                      >
                        {isAr ? "نعم" : "Yes"}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteImageId(null)}
                        className="px-1.5 py-0.5 rounded bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-bold"
                      >
                        {isAr ? "لا" : "No"}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="p-1 flex items-center justify-between gap-0.5 bg-slate-50 dark:bg-slate-900 border-t border-slate-200/80 dark:border-slate-800">
                    <div className="flex items-center gap-0.5">
                      <button
                        type="button"
                        disabled={busy}
                        title={isAr ? "تعيين كصورة رئيسية" : "Set as primary"}
                        onClick={() => handleSetPrimary(img.id)}
                        className={`p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800 ${
                          img.isPrimary ? "text-amber-500" : "text-slate-500"
                        }`}
                      >
                        <Star className={`w-3 h-3 ${img.isPrimary ? "fill-current" : ""}`} />
                      </button>
                      <button
                        type="button"
                        disabled={busy || idx === 0}
                        title={isAr ? "تقديم" : "Move left"}
                        onClick={() => handleMoveImage(idx, -1)}
                        className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 disabled:opacity-30"
                      >
                        {isAr ? <ChevronRight className="w-3 h-3" /> : <ChevronLeft className="w-3 h-3" />}
                      </button>
                      <button
                        type="button"
                        disabled={busy || idx === images.length - 1}
                        title={isAr ? "تأخير" : "Move right"}
                        onClick={() => handleMoveImage(idx, 1)}
                        className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 disabled:opacity-30"
                      >
                        {isAr ? <ChevronLeft className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
                      </button>
                    </div>
                    <div className="flex items-center gap-0.5">
                      <button
                        type="button"
                        disabled={busy}
                        title={isAr ? "استبدال / تغيير الصورة" : "Replace / Change photo"}
                        onClick={() => {
                          setReplaceTargetId(img.id);
                          replaceImgInputRef.current?.click();
                        }}
                        className="p-1 rounded hover:bg-indigo-100 dark:hover:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400"
                      >
                        <RefreshCw className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        title={
                          isPub
                            ? isAr
                              ? "منشورة للعملاء (انقر لجعلها داخلية)"
                              : "Published to clients (click to make internal)"
                            : isAr
                              ? "داخلية للمستودع (انقر لنشرها للعملاء)"
                              : "Internal only (click to publish)"
                        }
                        onClick={() => handleToggleImagePublic(img.id)}
                        className={`p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800 ${
                          isPub ? "text-sky-600 dark:text-sky-400" : "text-amber-600 dark:text-amber-400"
                        }`}
                      >
                        {isPub ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        title={isAr ? "حذف الصورة" : "Remove photo"}
                        onClick={() => setConfirmDeleteImageId(img.id)}
                        className="p-1 rounded hover:bg-rose-100 dark:hover:bg-rose-950/60 text-rose-600"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* 15s Short Video Preview Slot */}
      {effectiveVideoUrl && (
        <div className="rounded-xl border border-indigo-200 dark:border-indigo-800/70 bg-white dark:bg-slate-900 p-2.5 flex flex-col sm:flex-row items-start sm:items-center gap-3">
          <video
            key={`${effectiveVideoUrl}-${effectivePosterUrl || ""}`}
            src={effectiveVideoUrl}
            poster={effectivePosterUrl}
            controls
            playsInline
            muted
            preload="metadata"
            className="w-full sm:w-44 h-28 rounded-lg bg-black object-contain shrink-0"
          />
          <div className="flex-1 min-w-0 space-y-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="px-2 py-0.5 rounded-full bg-indigo-100 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300 text-[10px] font-extrabold inline-flex items-center gap-1">
                <Film className="w-3 h-3" />
                <span>{formatDurationBadge(effectiveVideoDur)} / 0:15</span>
              </span>
              {videoEntry?.sizeBytes ? (
                <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[10px] font-bold">
                  {formatFileSizeShort(videoEntry.sizeBytes)} / 5 MB
                </span>
              ) : null}
              {activeCompressionBadge ? (
                <span
                  dir="ltr"
                  className="px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 text-[10px] font-extrabold inline-flex items-center gap-1"
                >
                  <Sparkles className="w-3 h-3" />
                  <span>{activeCompressionBadge}</span>
                </span>
              ) : null}
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                  effectiveVideoPublic
                    ? "bg-sky-100 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300"
                    : "bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300"
                }`}
              >
                {effectiveVideoPublic
                  ? isAr
                    ? "منشور للعملاء"
                    : "Published"
                  : isAr
                    ? "داخلي فقط"
                    : "Internal only"}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={busy}
                onClick={() => vidInputRef.current?.click()}
                className="px-2 py-1 rounded-lg border border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 text-[11px] font-bold inline-flex items-center gap-1 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 disabled:opacity-50"
              >
                <RefreshCw className="w-3 h-3" />
                <span>{isAr ? "تغيير الفيديو" : "Replace Video"}</span>
              </button>

              {(itemId || boardItemId) && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleRecompressExistingVideo()}
                  className="px-2 py-1 rounded-lg border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 text-[11px] font-bold inline-flex items-center gap-1 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 disabled:opacity-50"
                >
                  <Sparkles className="w-3 h-3" />
                  <span>{isAr ? "إعادة ضغط (HD-First)" : "Re-compress (HD-First)"}</span>
                </button>
              )}

              <button
                type="button"
                disabled={busy}
                onClick={() => posterInputRef.current?.click()}
                className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-bold inline-flex items-center gap-1 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
              >
                <ImageIcon className="w-3 h-3" />
                <span>{isAr ? "تعيين غلاف الفيديو" : "Set Video Poster"}</span>
              </button>

              <button
                type="button"
                disabled={busy}
                onClick={handleToggleVideoPublic}
                className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-bold inline-flex items-center gap-1 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
              >
                {effectiveVideoPublic ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                <span>
                  {effectiveVideoPublic
                    ? isAr
                      ? "اجعله داخلياً"
                      : "Make Internal"
                    : isAr
                      ? "نشر للعملاء"
                      : "Publish"}
                </span>
              </button>

              {confirmDeleteVideo ? (
                <div className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-300 dark:border-rose-800 text-[11px]">
                  <span className="font-bold text-rose-700 dark:text-rose-200">
                    {isAr ? "تأكيد حذف الفيديو؟" : "Delete video?"}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleRemoveVideo()}
                    className="px-1.5 py-0.5 rounded bg-rose-600 text-white font-bold hover:bg-rose-700"
                  >
                    {isAr ? "نعم" : "Yes"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteVideo(false)}
                    className="px-1.5 py-0.5 rounded bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 font-bold"
                  >
                    {isAr ? "إلغاء" : "Cancel"}
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmDeleteVideo(true)}
                  className="px-2 py-1 rounded-lg border border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400 text-[11px] font-bold inline-flex items-center gap-1 hover:bg-rose-50 dark:hover:bg-rose-950/40 disabled:opacity-50"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>{isAr ? "إزالة الفيديو" : "Remove Video"}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Optional SKU/Code multi-file media matcher for Import Items UI:
 * Matches filenames like `CODE_1.jpg`, `CODE_2.jpg`, `CODE_video.mp4` against known SKUs,
 * previews matches & validation errors (including >15s video rejection and HD-First auto-compress >5MB),
 * and uploads on confirm.
 */
export interface SkuMediaMatchTarget {
  id: string;
  sku: string;
  nameAr: string;
}

interface PendingMatchedFile {
  file: File;
  displayPath: string;
  source: "file" | "zip";
  matchedVia: "filename" | "folder" | "none";
  kind: "image" | "video";
  extractedSku: string;
  matchedItem: SkuMediaMatchTarget | null;
  isPrimaryHint?: boolean;
  sortOrderHint?: number;
  durationSec?: number;
  willCompress?: boolean;
  error?: string;
}

export function SkuMediaBatchMatcher({
  items,
  uploadEndpoint = "/api/inventory/item-image",
  lang = "ar",
  onUploadedAction,
}: {
  items: SkuMediaMatchTarget[];
  uploadEndpoint?: string;
  lang?: "ar" | "en";
  onUploadedAction?: (summary: { uploaded: number; failed: number }) => void;
}) {
  const isAr = lang === "ar";
  const inputRef = useRef<HTMLInputElement | null>(null);
  const zipInputRef = useRef<HTMLInputElement | null>(null);
  const [matches, setMatches] = useState<PendingMatchedFile[]>([]);
  const [extractingZip, setExtractingZip] = useState(false);
  const [zipSummary, setZipSummary] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{ done: number; total: number } | null>(null);
  const [resultMsg, setResultMsg] = useState<string | null>(null);

  const skuLookup = useMemo(() => {
    const map = new Map<string, SkuMediaMatchTarget>();
    for (const it of items) {
      if (it.sku) {
        map.set(it.sku.trim().toUpperCase(), it);
      }
    }
    return map;
  }, [items]);

  const validateSingleCandidate = async (params: {
    file: File;
    displayPath: string;
    parentFolder?: string | null;
    source: "file" | "zip";
  }): Promise<PendingMatchedFile> => {
    const { file, displayPath, parentFolder, source } = params;
    const matchRes = matchMediaPathToSku(file.name, skuLookup, parentFolder);

    const isVideo =
      ALLOWED_VIDEO_TYPES.has(file.type.toLowerCase()) ||
      /\.(mp4|webm)$/i.test(file.name);
    const isImage =
      ALLOWED_IMAGE_TYPES.has(file.type.toLowerCase()) ||
      /\.(jpe?g|png|webp|gif)$/i.test(file.name);

    if (!isVideo && !isImage) {
      return {
        file,
        displayPath,
        source,
        matchedVia: matchRes.matchedVia,
        kind: "image",
        extractedSku: matchRes.extractedSku,
        matchedItem: matchRes.matchedItem,
        isPrimaryHint: matchRes.isPrimaryHint,
        sortOrderHint: matchRes.sortOrderHint,
        error: isAr ? "صيغة ملف غير مدعومة" : "Unsupported file type",
      };
    }

    if (isVideo) {
      if (file.size > MAX_ITEM_RAW_VIDEO_UPLOAD_BYTES) {
        return {
          file,
          displayPath,
          source,
          matchedVia: matchRes.matchedVia,
          kind: "video",
          extractedSku: matchRes.extractedSku,
          matchedItem: matchRes.matchedItem,
          isPrimaryHint: false,
          sortOrderHint: matchRes.sortOrderHint,
          error: isAr ? "الفيديو أكبر من 35MB" : "Video > 35 MB",
        };
      }
      try {
        const dur = await probeVideoDurationSeconds(file);
        if (dur > MAX_ITEM_VIDEO_DURATION_TOLERANCE_SEC) {
          return {
            file,
            displayPath,
            source,
            matchedVia: matchRes.matchedVia,
            kind: "video",
            extractedSku: matchRes.extractedSku,
            matchedItem: matchRes.matchedItem,
            isPrimaryHint: false,
            sortOrderHint: matchRes.sortOrderHint,
            durationSec: dur,
            error: isAr
              ? `المدة ${Math.ceil(dur)}ث تتجاوز 15ث`
              : `Duration ${Math.ceil(dur)}s exceeds 15s`,
          };
        }
        return {
          file,
          displayPath,
          source,
          matchedVia: matchRes.matchedVia,
          kind: "video",
          extractedSku: matchRes.extractedSku,
          matchedItem: matchRes.matchedItem,
          isPrimaryHint: false,
          sortOrderHint: matchRes.sortOrderHint,
          durationSec: Math.round(dur * 10) / 10,
          willCompress: file.size > MAX_ITEM_VIDEO_SIZE_BYTES,
        };
      } catch {
        return {
          file,
          displayPath,
          source,
          matchedVia: matchRes.matchedVia,
          kind: "video",
          extractedSku: matchRes.extractedSku,
          matchedItem: matchRes.matchedItem,
          isPrimaryHint: false,
          sortOrderHint: matchRes.sortOrderHint,
          error: isAr ? "ملف فيديو غير صالح" : "Invalid video metadata",
        };
      }
    }

    if (file.size > MAX_ITEM_IMAGE_SIZE_BYTES) {
      return {
        file,
        displayPath,
        source,
        matchedVia: matchRes.matchedVia,
        kind: "image",
        extractedSku: matchRes.extractedSku,
        matchedItem: matchRes.matchedItem,
        isPrimaryHint: matchRes.isPrimaryHint,
        sortOrderHint: matchRes.sortOrderHint,
        error: isAr ? "الصورة أكبر من 5MB" : "Image > 5 MB",
      };
    }

    return {
      file,
      displayPath,
      source,
      matchedVia: matchRes.matchedVia,
      kind: "image",
      extractedSku: matchRes.extractedSku,
      matchedItem: matchRes.matchedItem,
      isPrimaryHint: matchRes.isPrimaryHint,
      sortOrderHint: matchRes.sortOrderHint,
    };
  };

  const applyPerSkuLimitsAndSort = (list: PendingMatchedFile[]): PendingMatchedFile[] => {
    const sorted = [...list].sort((a, b) => {
      const skuCmp = (a.matchedItem?.sku || a.extractedSku).localeCompare(
        b.matchedItem?.sku || b.extractedSku
      );
      if (skuCmp !== 0) return skuCmp;
      if (a.kind !== b.kind) return a.kind === "image" ? -1 : 1;
      if (Boolean(a.isPrimaryHint) !== Boolean(b.isPrimaryHint)) {
        return a.isPrimaryHint ? -1 : 1;
      }
      const orderDiff = (a.sortOrderHint ?? 9999) - (b.sortOrderHint ?? 9999);
      if (orderDiff !== 0) return orderDiff;
      return a.file.name.localeCompare(b.file.name);
    });

    const imageCounts = new Map<string, number>();
    const videoCounts = new Map<string, number>();

    return sorted.map((entry) => {
      if (!entry.matchedItem || entry.error) return entry;
      const key = entry.matchedItem.id;
      if (entry.kind === "image") {
        const nextCount = (imageCounts.get(key) || 0) + 1;
        imageCounts.set(key, nextCount);
        if (nextCount > MAX_ITEM_GALLERY_IMAGES) {
          return {
            ...entry,
            error: isAr
              ? `تجاوز حد ${MAX_ITEM_GALLERY_IMAGES} صور للصنف`
              : `Exceeds ${MAX_ITEM_GALLERY_IMAGES} images/item limit`,
          };
        }
      } else {
        const nextVids = (videoCounts.get(key) || 0) + 1;
        videoCounts.set(key, nextVids);
        if (nextVids > 1) {
          return {
            ...entry,
            error: isAr ? "فيديو قصير واحد فقط لكل صنف" : "Max 1 short video per item",
          };
        }
      }
      return entry;
    });
  };

  const handleSelectFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setResultMsg(null);
    setZipSummary(null);
    const next: PendingMatchedFile[] = [];
    let zipFilesProcessed = 0;
    let zipExtractedCount = 0;
    let zipSkippedCount = 0;

    try {
      for (const file of Array.from(fileList)) {
        const isZip =
          /\.zip$/i.test(file.name) ||
          file.type === "application/zip" ||
          file.type === "application/x-zip-compressed";

        if (isZip) {
          setExtractingZip(true);
          zipFilesProcessed += 1;
          try {
            const bytes = new Uint8Array(await file.arrayBuffer());
            const extracted = await extractZipMediaEntries(bytes);
            zipExtractedCount += extracted.entries.length;
            zipSkippedCount += extracted.skipped.length;
            for (const entry of extracted.entries) {
              const entryBuffer = new Uint8Array(entry.bytes.byteLength);
              entryBuffer.set(entry.bytes);
              const virtualFile = new File([entryBuffer], entry.fileName, {
                type: entry.mimeType,
              });
              next.push(
                await validateSingleCandidate({
                  file: virtualFile,
                  displayPath: `${file.name} :: ${entry.path}`,
                  parentFolder: entry.parentFolder,
                  source: "zip",
                })
              );
            }
          } catch (zipErr) {
            const msg = zipErr instanceof Error ? zipErr.message : "تعذر فك أرشيف ZIP";
            next.push({
              file,
              displayPath: file.name,
              source: "zip",
              matchedVia: "none",
              kind: "image",
              extractedSku: file.name,
              matchedItem: null,
              error: msg,
            });
          } finally {
            setExtractingZip(false);
          }
          continue;
        }

        next.push(
          await validateSingleCandidate({
            file,
            displayPath: file.name,
            source: "file",
          })
        );
      }

      if (zipFilesProcessed > 0) {
        setZipSummary(
          isAr
            ? `تم فك ${zipFilesProcessed} أرشيف ZIP: استخراج ${zipExtractedCount} ملف وسائط${zipSkippedCount > 0 ? ` (تخطي ${zipSkippedCount} ملف غير مدعوم)` : ""}`
            : `Extracted ${zipExtractedCount} media file(s) from ${zipFilesProcessed} ZIP archive(s)${zipSkippedCount > 0 ? ` (${zipSkippedCount} skipped)` : ""}`
        );
      }

      setMatches(applyPerSkuLimitsAndSort(next));
    } finally {
      setExtractingZip(false);
      if (inputRef.current) inputRef.current.value = "";
      if (zipInputRef.current) zipInputRef.current.value = "";
    }
  };

  const validMatched = matches.filter((m) => m.matchedItem && !m.error);
  const unmatchedCount = matches.filter((m) => !m.matchedItem && !m.error).length;
  const errorCount = matches.filter((m) => Boolean(m.error)).length;

  const handleCommitUploads = async () => {
    if (validMatched.length === 0) return;
    setUploading(true);
    setUploadProgress({ done: 0, total: validMatched.length });
    let uploaded = 0;
    let failed = 0;
    const primarySentForItem = new Set<string>();
    try {
      for (let i = 0; i < validMatched.length; i += 1) {
        const m = validMatched[i];
        const fd = new FormData();
        fd.append("file", m.file);
        fd.append("itemId", m.matchedItem!.id);
        fd.append("mediaKind", m.kind === "video" ? "short_video" : "gallery_image");
        fd.append("isPublic", "true");
        if (m.kind === "image" && m.isPrimaryHint && !primarySentForItem.has(m.matchedItem!.id)) {
          fd.append("setPrimary", "true");
          primarySentForItem.add(m.matchedItem!.id);
        }
        if (m.kind === "video") {
          if (m.durationSec !== undefined) fd.append("durationSec", String(m.durationSec));
          if (m.willCompress) fd.append("compress", "true");
        }
        const res = await fetch(uploadEndpoint, {
          method: "POST",
          headers: buildAuthHeaders(),
          body: fd,
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data?.success) {
          uploaded += 1;
        } else {
          failed += 1;
        }
        setUploadProgress({ done: i + 1, total: validMatched.length });
      }
      setResultMsg(
        isAr
          ? `تم حفظ ${uploaded} ملف بنجاح${failed > 0 ? ` (فشل ${failed})` : ""}`
          : `Saved ${uploaded} file(s)${failed > 0 ? ` (${failed} failed)` : ""}`
      );
      setMatches([]);
      setZipSummary(null);
      onUploadedAction?.({ uploaded, failed });
    } finally {
      setUploading(false);
      setUploadProgress(null);
    }
  };

  return (
    <div
      dir={isAr ? "rtl" : "ltr"}
      className="rounded-xl border border-dashed border-indigo-300 dark:border-indigo-700 bg-indigo-50/40 dark:bg-indigo-950/20 p-3 space-y-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-xs font-extrabold text-indigo-900 dark:text-indigo-200">
            {isAr
              ? "مطابقة ورفع ملفات الوسائط برمز الصنف — ملفات متعددة أو أرشيف ZIP (اختياري)"
              : "SKU/Code Media Matcher — Multi-File or .ZIP Archive (Optional)"}
          </div>
          <div className="text-[11px] text-slate-600 dark:text-slate-400">
            {isAr
              ? "يدعم أسماء الملفات (CODE_1.jpg، CODE_video.mp4) أو مجلدات داخل ZIP (CODE/1.jpg) بحد أقصى 8 صور وفيديو واحد ≤ 15ث لكل صنف."
              : "Supports filenames (CODE_1.jpg, CODE_video.mp4) or ZIP folders (CODE/1.jpg); max 8 photos & 1 video ≤15s per SKU."}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <input id="fld-itemmediamanager-9" name="fld_itemmediamanager_10" aria-label="رفع ملف / Upload file"
            ref={inputRef}
            type="file"
            multiple
            accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm,.zip,application/zip"
            className="hidden"
            onChange={(e) => void handleSelectFiles(e.target.files)}
          />
          <input id="fld-itemmediamanager-11" name="fld_itemmediamanager_12" aria-label="رفع ملف / Upload file"
            ref={zipInputRef}
            type="file"
            multiple
            accept=".zip,application/zip,application/x-zip-compressed"
            className="hidden"
            onChange={(e) => void handleSelectFiles(e.target.files)}
          />
          <button
            type="button"
            disabled={uploading || extractingZip}
            onClick={() => inputRef.current?.click()}
            className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-[11px] font-bold inline-flex items-center gap-1.5"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>{isAr ? "اختيار ملفات" : "Select Files"}</span>
          </button>
          <button
            type="button"
            disabled={uploading || extractingZip}
            onClick={() => zipInputRef.current?.click()}
            className="px-3 py-1.5 rounded-lg border border-indigo-400 bg-white dark:bg-slate-900 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 disabled:opacity-50 text-indigo-700 dark:text-indigo-200 text-[11px] font-bold inline-flex items-center gap-1.5"
          >
            {extractingZip ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <FileArchive className="w-3.5 h-3.5" />
            )}
            <span>{isAr ? "رفع أرشيف .ZIP" : "Upload .ZIP"}</span>
          </button>
        </div>
      </div>

      {zipSummary && (
        <div className="text-[11px] font-bold text-indigo-700 dark:text-indigo-300 flex items-center gap-1.5">
          <FileArchive className="w-3.5 h-3.5 shrink-0" />
          <span>{zipSummary}</span>
        </div>
      )}

      {resultMsg && (
        <div className="text-[11px] font-bold text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5">
          <CheckCircle2 className="w-3.5 h-3.5" />
          <span>{resultMsg}</span>
        </div>
      )}

      {matches.length > 0 && (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-3 text-[11px] font-bold">
            <span className="text-emerald-700 dark:text-emerald-300">
              {isAr ? `مطابق وجاهز: ${validMatched.length}` : `Matched: ${validMatched.length}`}
            </span>
            {unmatchedCount > 0 && (
              <span className="text-amber-600 dark:text-amber-400">
                {isAr ? `غير مطابق: ${unmatchedCount}` : `Unmatched: ${unmatchedCount}`}
              </span>
            )}
            {errorCount > 0 && (
              <span className="text-rose-600 dark:text-rose-400">
                {isAr ? `مرفوض/أخطاء: ${errorCount}` : `Errors: ${errorCount}`}
              </span>
            )}
          </div>
          <div className="max-h-48 overflow-y-auto divide-y divide-slate-200 dark:divide-slate-800 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-[11px]">
            {matches.map((m, idx) => (
              <div key={`${m.displayPath}-${idx}`} className="px-2.5 py-1.5 flex items-center justify-between gap-2">
                <div className="min-w-0 truncate flex items-center gap-1.5">
                  {m.source === "zip" && (
                    <span className="px-1 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[9px] font-mono text-slate-600 dark:text-slate-300 shrink-0">
                      ZIP
                    </span>
                  )}
                  <span className="font-mono font-bold text-slate-800 dark:text-slate-100 truncate">
                    {m.displayPath}
                  </span>
                  <span className="text-slate-400 shrink-0">→</span>
                  {m.matchedItem ? (
                    <span className="text-emerald-700 dark:text-emerald-300 font-bold truncate">
                      {m.matchedItem.sku} ({m.matchedItem.nameAr})
                      {m.matchedVia === "folder" ? (isAr ? " [مجلد]" : " [folder]") : ""}
                    </span>
                  ) : (
                    <span className="text-amber-600 dark:text-amber-400 font-semibold truncate">
                      {isAr ? `لم يُعثر على رمز ${m.extractedSku}` : `No match for ${m.extractedSku}`}
                    </span>
                  )}
                </div>
                <div className="shrink-0 flex items-center gap-1.5">
                  {m.error ? (
                    <span className="px-1.5 py-0.5 rounded bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 font-bold">
                      {m.error}
                    </span>
                  ) : m.kind === "video" ? (
                    <span className="px-1.5 py-0.5 rounded bg-indigo-100 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 font-bold">
                      ▶ {formatDurationBadge(m.durationSec)}
                      {m.willCompress ? (isAr ? " • ضغط HD" : " • HD compress") : ""}
                    </span>
                  ) : (
                    <span className="px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 font-bold">
                      {isAr ? (m.isPrimaryHint ? "صورة رئيسية" : "صورة") : m.isPrimaryHint ? "Primary" : "Photo"}
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={uploading}
                    onClick={() =>
                      setMatches((prev) => applyPerSkuLimitsAndSort(prev.filter((_, i) => i !== idx)))
                    }
                    className="p-0.5 rounded text-slate-400 hover:text-rose-600"
                    aria-label={isAr ? "إزالة من القائمة" : "Remove"}
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              </div>
            ))}
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
              {uploadProgress
                ? isAr
                  ? `جاري الرفع: ${uploadProgress.done} من ${uploadProgress.total}...`
                  : `Uploading: ${uploadProgress.done} / ${uploadProgress.total}...`
                : isAr
                  ? `ملفات جاهزة للرفع: ${validMatched.length} من ${matches.length}`
                  : `Ready to upload: ${validMatched.length} of ${matches.length}`}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={uploading}
                onClick={() => {
                  setMatches([]);
                  setZipSummary(null);
                }}
                className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 text-[11px] font-bold disabled:opacity-50"
              >
                {isAr ? "مسح" : "Clear"}
              </button>
              <button
                type="button"
                disabled={uploading || validMatched.length === 0}
                onClick={() => void handleCommitUploads()}
                className="px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-[11px] font-extrabold inline-flex items-center gap-1"
              >
                {uploading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>
                  {isAr ? `حفظ الملفات المطابقة (${validMatched.length})` : `Save Matched (${validMatched.length})`}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
