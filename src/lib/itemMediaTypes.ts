/**
 * Shared additive item media types, normalizers, visibility filters, and pure-TS
 * MP4/WebM container duration parsers (no external ffprobe dependency).
 */

export const MAX_ITEM_GALLERY_IMAGES = 8;
export const MAX_ITEM_IMAGE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_ITEM_VIDEO_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB hard stored cap
export const TARGET_COMPRESSED_VIDEO_BYTES = Math.floor(4.8 * 1024 * 1024); // 4.8 MB HD-first target
export const MAX_ITEM_RAW_VIDEO_UPLOAD_BYTES = 35 * 1024 * 1024; // 35 MB raw input when server compression is enabled
export const MAX_ITEM_VIDEO_DURATION_SEC = 15;
export const MAX_ITEM_VIDEO_DURATION_TOLERANCE_SEC = 15.05;

export interface VideoCompressionMetadata {
  url?: string;
  posterUrl?: string | null;
  durationSec?: number | null;
  width?: number | null;
  height?: number | null;
  originalSizeBytes: number;
  sizeBytes: number;
  compressionProfile: string;
}

export interface ItemMediaEntry {
  id: string;
  url: string;
  type: "image" | "video";
  isPrimary: boolean;
  sortOrder: number;
  alt?: string;
  durationSec?: number;
  mimeType?: string;
  sizeBytes?: number;
  width?: number;
  height?: number;
  originalSizeBytes?: number;
  compressionProfile?: string;
  isPublic?: boolean; // defaults to true when omitted so legacy/existing items stay published
}

export interface NormalizedItemMedia {
  imageUrl: string | null;
  mediaGallery: ItemMediaEntry[];
  shortVideoUrl: string | null;
  videoPosterUrl: string | null;
  videoDurationSec: number | null;
}

export function isSafeItemMediaUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (
    trimmed.startsWith("/api/public/item-image/") ||
    trimmed.startsWith("/api/v1/media/") ||
    /^https?:\/\/[^\s"'<>]+$/i.test(trimmed)
  ) {
    return trimmed.slice(0, 600);
  }
  return null;
}

export function makeMediaId(prefix = "med"): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function normalizeMediaGallery(raw: unknown): ItemMediaEntry[] {
  let list: unknown[] = [];
  if (Array.isArray(raw)) {
    list = raw;
  } else if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed.startsWith("[")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) list = parsed;
      } catch {
        list = [];
      }
    }
  }

  const images: ItemMediaEntry[] = [];
  let videoEntry: ItemMediaEntry | null = null;
  const seenUrls = new Set<string>();

  for (let i = 0; i < list.length; i += 1) {
    const row = list[i];
    if (!row || typeof row !== "object") continue;
    const rec = row as Record<string, unknown>;
    const url = isSafeItemMediaUrl(rec.url);
    if (!url || seenUrls.has(url)) continue;

    const rawType = String(rec.type || "image").toLowerCase();
    const type: "image" | "video" = rawType === "video" ? "video" : "image";
    const id =
      typeof rec.id === "string" && rec.id.trim()
        ? rec.id.trim().slice(0, 80)
        : makeMediaId(type === "video" ? "vid" : "img");
    const sortOrder =
      typeof rec.sortOrder === "number" && Number.isFinite(rec.sortOrder)
        ? Math.max(0, Math.floor(rec.sortOrder))
        : i;
    const isPrimary = Boolean(rec.isPrimary);
    const alt =
      typeof rec.alt === "string" && rec.alt.trim() ? rec.alt.trim().slice(0, 160) : undefined;
    const durationSec =
      typeof rec.durationSec === "number" && Number.isFinite(rec.durationSec) && rec.durationSec >= 0
        ? Math.min(MAX_ITEM_VIDEO_DURATION_SEC, Math.round(rec.durationSec * 10) / 10)
        : undefined;
    const mimeType =
      typeof rec.mimeType === "string" && rec.mimeType.trim()
        ? rec.mimeType.trim().slice(0, 64)
        : undefined;
    const sizeBytes =
      typeof rec.sizeBytes === "number" && Number.isFinite(rec.sizeBytes) && rec.sizeBytes >= 0
        ? Math.floor(rec.sizeBytes)
        : undefined;
    const width =
      typeof rec.width === "number" && Number.isFinite(rec.width) && rec.width > 0
        ? Math.floor(rec.width)
        : undefined;
    const height =
      typeof rec.height === "number" && Number.isFinite(rec.height) && rec.height > 0
        ? Math.floor(rec.height)
        : undefined;
    const originalSizeBytes =
      typeof rec.originalSizeBytes === "number" &&
      Number.isFinite(rec.originalSizeBytes) &&
      rec.originalSizeBytes >= 0
        ? Math.floor(rec.originalSizeBytes)
        : undefined;
    const compressionProfile =
      typeof rec.compressionProfile === "string" && rec.compressionProfile.trim()
        ? rec.compressionProfile.trim().slice(0, 64)
        : undefined;
    const isPublic = rec.isPublic === false ? false : true;

    const entry: ItemMediaEntry = {
      id,
      url,
      type,
      isPrimary: type === "image" ? isPrimary : false,
      sortOrder,
      ...(alt ? { alt } : {}),
      ...(durationSec !== undefined ? { durationSec } : {}),
      ...(mimeType ? { mimeType } : {}),
      ...(sizeBytes !== undefined ? { sizeBytes } : {}),
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
      ...(originalSizeBytes !== undefined ? { originalSizeBytes } : {}),
      ...(compressionProfile ? { compressionProfile } : {}),
      isPublic,
    };

    seenUrls.add(url);
    if (type === "video") {
      if (!videoEntry) videoEntry = entry;
    } else if (images.length < MAX_ITEM_GALLERY_IMAGES) {
      images.push(entry);
    }
  }

  images.sort((a, b) => a.sortOrder - b.sortOrder);
  let hasPrimary = false;
  for (let i = 0; i < images.length; i += 1) {
    images[i].sortOrder = i;
    if (images[i].isPrimary && !hasPrimary) {
      hasPrimary = true;
    } else {
      images[i].isPrimary = false;
    }
  }
  if (!hasPrimary && images.length > 0) {
    images[0].isPrimary = true;
  }

  if (videoEntry) {
    videoEntry.sortOrder = images.length;
    videoEntry.isPrimary = false;
    return [...images, videoEntry];
  }
  return images;
}

export function parseMediaGalleryJson(raw?: string | null): ItemMediaEntry[] {
  if (!raw) return [];
  return normalizeMediaGallery(raw);
}

export function serializeMediaGallery(entries: ItemMediaEntry[]): string {
  return JSON.stringify(normalizeMediaGallery(entries));
}

export function normalizeItemMedia(input: {
  imageUrl?: string | null;
  mediaGallery?: unknown;
  mediaGalleryJson?: string | null;
  shortVideoUrl?: string | null;
  videoPosterUrl?: string | null;
  videoDurationSec?: number | null;
}): NormalizedItemMedia {
  const gallery = normalizeMediaGallery(
    input.mediaGallery !== undefined ? input.mediaGallery : input.mediaGalleryJson
  );
  const legacyImageUrl = isSafeItemMediaUrl(input.imageUrl);
  const images = gallery.filter((g) => g.type === "image");
  const primaryImage = images.find((g) => g.isPrimary) || images[0] || null;
  const resolvedImageUrl = primaryImage?.url || legacyImageUrl || null;

  const videoFromGallery = gallery.find((g) => g.type === "video") || null;
  const shortVideoUrl = isSafeItemMediaUrl(input.shortVideoUrl) || videoFromGallery?.url || null;
  const videoPosterUrl = isSafeItemMediaUrl(input.videoPosterUrl) || null;
  const rawDuration =
    typeof input.videoDurationSec === "number" && Number.isFinite(input.videoDurationSec)
      ? input.videoDurationSec
      : videoFromGallery?.durationSec ?? null;
  const videoDurationSec =
    rawDuration !== null && rawDuration >= 0
      ? Math.min(MAX_ITEM_VIDEO_DURATION_SEC, Math.round(rawDuration * 10) / 10)
      : null;

  return {
    imageUrl: resolvedImageUrl,
    mediaGallery: gallery,
    shortVideoUrl,
    videoPosterUrl,
    videoDurationSec,
  };
}

/**
 * Filters item media for public/client-portal surfaces:
 * - Removes any gallery entry where `isPublic === false`
 * - Hides shortVideoUrl if the video entry in `mediaGallery` is explicitly marked `isPublic: false`
 * - Preserves legacy `imageUrl` seamlessly when `mediaGallery` has no image entries
 */
export function filterPublicItemMedia(input: {
  imageUrl?: string | null;
  mediaGallery?: unknown;
  mediaGalleryJson?: string | null;
  shortVideoUrl?: string | null;
  videoPosterUrl?: string | null;
  videoDurationSec?: number | null;
}): NormalizedItemMedia {
  const normalized = normalizeItemMedia(input);
  const allImages = normalized.mediaGallery.filter((e) => e.type === "image");
  const publicGallery = normalized.mediaGallery.filter((e) => e.isPublic !== false);
  const publicImages = publicGallery.filter((e) => e.type === "image");

  let publicImageUrl: string | null = null;
  if (publicImages.length > 0) {
    const primaryPublic = publicImages.find((e) => e.isPrimary) || publicImages[0];
    publicImageUrl = primaryPublic.url;
  } else if (allImages.length === 0) {
    // Legacy item with no gallery rows: default to published so existing behavior never changes
    publicImageUrl = isSafeItemMediaUrl(input.imageUrl);
  }

  const videoEntry = normalized.mediaGallery.find((e) => e.type === "video");
  const isVideoPrivate = videoEntry?.isPublic === false;
  const publicShortVideoUrl = isVideoPrivate ? null : normalized.shortVideoUrl;

  return {
    imageUrl: publicImageUrl,
    mediaGallery: publicGallery,
    shortVideoUrl: publicShortVideoUrl,
    videoPosterUrl: publicShortVideoUrl ? normalized.videoPosterUrl : null,
    videoDurationSec: publicShortVideoUrl ? normalized.videoDurationSec : null,
  };
}

export function parseGalleryUrlsInput(raw: unknown): ItemMediaEntry[] {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    const urls = raw
      .map((item) => (typeof item === "string" ? isSafeItemMediaUrl(item) : null))
      .filter((u): u is string => Boolean(u));
    return buildGalleryFromUrls(urls);
  }
  const str = String(raw).trim();
  if (!str) return [];
  if (str.startsWith("[")) {
    return normalizeMediaGallery(str);
  }
  const urls = str
    .split(/[|,\n;]+/)
    .map((s) => isSafeItemMediaUrl(s))
    .filter((u): u is string => Boolean(u));
  return buildGalleryFromUrls(urls);
}

export function buildGalleryFromUrls(urls: string[]): ItemMediaEntry[] {
  const unique = Array.from(new Set(urls.map((u) => u.trim()).filter(Boolean))).slice(
    0,
    MAX_ITEM_GALLERY_IMAGES
  );
  return unique.map((url, idx) => ({
    id: makeMediaId("img"),
    url,
    type: "image" as const,
    isPrimary: idx === 0,
    sortOrder: idx,
    isPublic: true,
  }));
}

export function formatDurationBadge(durationSec?: number | null): string {
  if (durationSec === undefined || durationSec === null || !Number.isFinite(durationSec) || durationSec <= 0) {
    return "0:15";
  }
  const total = Math.max(1, Math.min(MAX_ITEM_VIDEO_DURATION_SEC, Math.round(durationSec)));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

export function formatFileSizeShort(sizeBytes?: number | null): string {
  if (!sizeBytes || !Number.isFinite(sizeBytes) || sizeBytes <= 0) return "";
  if (sizeBytes < 1024) return `${sizeBytes} B`;
  if (sizeBytes < 1024 * 1024) return `${(sizeBytes / 1024).toFixed(0)} KB`;
  return `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatCompressionSummary(meta: {
  originalSizeBytes?: number | null;
  sizeBytes?: number | null;
  height?: number | null;
  compressionProfile?: string | null;
}): string {
  const after = meta.sizeBytes && meta.sizeBytes > 0 ? formatFileSizeShort(meta.sizeBytes) : "";
  const before =
    meta.originalSizeBytes && meta.originalSizeBytes > 0
      ? formatFileSizeShort(meta.originalSizeBytes)
      : "";
  const savingsPct =
    meta.originalSizeBytes &&
    meta.sizeBytes &&
    meta.originalSizeBytes > meta.sizeBytes &&
    meta.originalSizeBytes > 0
      ? Math.round(((meta.originalSizeBytes - meta.sizeBytes) / meta.originalSizeBytes) * 100)
      : null;
  const tier =
    meta.compressionProfile ||
    (meta.height && meta.height >= 1000
      ? "1080p HD"
      : meta.height && meta.height >= 700
        ? "720p HD"
        : meta.height
          ? `${meta.height}p`
          : "");
  const sizePart = before && after ? `${before} → ${after}` : after;
  const parts = [sizePart, tier].filter(Boolean);
  const base = parts.join(" · ");
  return savingsPct && savingsPct > 0 ? `${base} (-${savingsPct}%)` : base;
}

/**
 * Pure-TypeScript MP4 (`mvhd`) duration extractor (no ffprobe required).
 */
export function extractMp4DurationSeconds(buf: Uint8Array): number | null {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);

  const readType = (offset: number): string =>
    String.fromCharCode(buf[offset], buf[offset + 1], buf[offset + 2], buf[offset + 3]);

  const scanContainer = (start: number, end: number): number | null => {
    let offset = start;
    while (offset + 8 <= end) {
      let size = view.getUint32(offset, false);
      const type = readType(offset + 4);
      let headerSize = 8;
      if (size === 1) {
        if (offset + 16 > end) break;
        const hi = view.getUint32(offset + 8, false);
        const lo = view.getUint32(offset + 12, false);
        size = hi * 0x100000000 + lo;
        headerSize = 16;
      } else if (size === 0) {
        size = end - offset;
      }
      if (size < headerSize || offset + size > end) break;

      const bodyStart = offset + headerSize;
      const boxEnd = offset + size;

      if (type === "moov") {
        const found = scanContainer(bodyStart, boxEnd);
        if (found !== null) return found;
      } else if (type === "mvhd") {
        if (bodyStart + 20 <= boxEnd) {
          const version = buf[bodyStart];
          if (version === 0 && bodyStart + 20 <= boxEnd) {
            const timescale = view.getUint32(bodyStart + 12, false);
            const duration = view.getUint32(bodyStart + 16, false);
            if (timescale > 0) return duration / timescale;
          } else if (version === 1 && bodyStart + 32 <= boxEnd) {
            const timescale = view.getUint32(bodyStart + 20, false);
            const durHi = view.getUint32(bodyStart + 24, false);
            const durLo = view.getUint32(bodyStart + 28, false);
            const duration = durHi * 0x100000000 + durLo;
            if (timescale > 0) return duration / timescale;
          }
        }
      }
      offset = boxEnd;
    }
    return null;
  };

  return scanContainer(0, buf.byteLength);
}

/**
 * Pure-TypeScript WebM (EBML Segment -> Info -> TimecodeScale & Duration) extractor.
 */
export function extractWebmDurationSeconds(buf: Uint8Array): number | null {
  const len = buf.byteLength;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);

  const readVintId = (offset: number): { id: number; length: number } | null => {
    if (offset >= len) return null;
    const first = buf[offset];
    if (first === 0) return null;
    let mask = 0x80;
    let width = 1;
    while (width <= 4 && (first & mask) === 0) {
      mask >>= 1;
      width += 1;
    }
    if (width > 4 || offset + width > len) return null;
    let id = 0;
    for (let i = 0; i < width; i += 1) {
      id = id * 256 + buf[offset + i];
    }
    return { id, length: width };
  };

  const readVintSize = (offset: number): { size: number; length: number; unknown: boolean } | null => {
    if (offset >= len) return null;
    const first = buf[offset];
    if (first === 0) return null;
    let mask = 0x80;
    let width = 1;
    while (width <= 8 && (first & mask) === 0) {
      mask >>= 1;
      width += 1;
    }
    if (width > 8 || offset + width > len) return null;
    let value = first & (mask - 1);
    let allOnes = value === mask - 1;
    for (let i = 1; i < width; i += 1) {
      const b = buf[offset + i];
      if (b !== 0xff) allOnes = false;
      value = value * 256 + b;
    }
    return { size: value, length: width, unknown: allOnes };
  };

  const parseInfo = (start: number, end: number): number | null => {
    let timecodeScale = 1_000_000;
    let duration: number | null = null;
    let pos = start;
    while (pos < end) {
      const idRes = readVintId(pos);
      if (!idRes) break;
      pos += idRes.length;
      const szRes = readVintSize(pos);
      if (!szRes) break;
      pos += szRes.length;
      const elemEnd = szRes.unknown ? end : Math.min(end, pos + szRes.size);

      if (idRes.id === 0x2ad7b1 && szRes.size >= 1 && szRes.size <= 8 && pos + szRes.size <= end) {
        let v = 0;
        for (let i = 0; i < szRes.size; i += 1) v = v * 256 + buf[pos + i];
        if (v > 0) timecodeScale = v;
      } else if (idRes.id === 0x4489 && pos + szRes.size <= end) {
        if (szRes.size === 4) {
          duration = view.getFloat32(pos, false);
        } else if (szRes.size === 8) {
          duration = view.getFloat64(pos, false);
        }
      }
      pos = elemEnd;
    }
    if (duration !== null && Number.isFinite(duration) && duration > 0) {
      return (duration * timecodeScale) / 1e9;
    }
    return null;
  };

  let pos = 0;
  let guard = 0;
  while (pos < len && guard < 2000) {
    guard += 1;
    const idRes = readVintId(pos);
    if (!idRes) break;
    pos += idRes.length;
    const szRes = readVintSize(pos);
    if (!szRes) break;
    pos += szRes.length;
    const elemEnd = szRes.unknown ? len : Math.min(len, pos + szRes.size);

    if (idRes.id === 0x18538067) {
      // Segment: scan children for Info (0x1549a966)
      let segPos = pos;
      let segGuard = 0;
      while (segPos < elemEnd && segGuard < 500) {
        segGuard += 1;
        const cid = readVintId(segPos);
        if (!cid) break;
        segPos += cid.length;
        const csz = readVintSize(segPos);
        if (!csz) break;
        segPos += csz.length;
        const childEnd = csz.unknown ? elemEnd : Math.min(elemEnd, segPos + csz.size);
        if (cid.id === 0x1549a966) {
          return parseInfo(segPos, childEnd);
        }
        segPos = childEnd;
      }
      return null;
    }
    pos = elemEnd;
  }
  return null;
}

export function extractVideoDurationSeconds(
  buffer: Uint8Array,
  mimeType: string
): number | null {
  const clean = mimeType.toLowerCase().split(";")[0].trim();
  if (clean === "video/mp4") {
    return extractMp4DurationSeconds(buffer);
  }
  if (clean === "video/webm") {
    return extractWebmDurationSeconds(buffer);
  }
  return null;
}
