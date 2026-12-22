/**
 * Browser- & Node-safe (zero external deps) ZIP archive extractor and SKU media matcher.
 * Supports STORE (0) and DEFLATE (8 via native Web DecompressionStream("deflate-raw"))
 * with strict Zip-Slip and Zip-Bomb safeguards.
 */

export const MAX_ZIP_ARCHIVE_BYTES = 150 * 1024 * 1024; // 150 MB archive cap
export const MAX_ZIP_ENTRIES = 500;
export const MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES = 250 * 1024 * 1024; // 250 MB uncompressed cap
export const MAX_ZIP_SINGLE_ENTRY_BYTES = 40 * 1024 * 1024; // 40 MB single file cap (supports <= 35 MB raw HD videos)

export interface ExtractedZipMediaEntry {
  path: string;
  fileName: string;
  parentFolder: string | null;
  kind: "image" | "video" | "unsupported";
  mimeType: string;
  bytes: Uint8Array;
  sizeBytes: number;
}

export interface ZipExtractionSkippedEntry {
  path: string;
  reason: string;
}

export interface ZipMediaExtractionResult {
  entries: ExtractedZipMediaEntry[];
  skipped: ZipExtractionSkippedEntry[];
  totalArchiveEntries: number;
}

const IMAGE_EXT_TO_MIME: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
};

const VIDEO_EXT_TO_MIME: Record<string, string> = {
  mp4: "video/mp4",
  webm: "video/webm",
};

function detectMediaKindAndMime(fileName: string): {
  kind: "image" | "video" | "unsupported";
  mimeType: string;
} {
  const match = /\.([a-zA-Z0-9]{2,5})$/.exec(fileName.trim());
  if (!match) return { kind: "unsupported", mimeType: "application/octet-stream" };
  const ext = match[1].toLowerCase();
  if (IMAGE_EXT_TO_MIME[ext]) {
    return { kind: "image", mimeType: IMAGE_EXT_TO_MIME[ext] };
  }
  if (VIDEO_EXT_TO_MIME[ext]) {
    return { kind: "video", mimeType: VIDEO_EXT_TO_MIME[ext] };
  }
  return { kind: "unsupported", mimeType: "application/octet-stream" };
}

function isIgnoredSystemZipPath(normalizedPath: string, fileName: string): boolean {
  const lowerPath = normalizedPath.toLowerCase();
  const lowerName = fileName.toLowerCase();
  if (!fileName || normalizedPath.endsWith("/")) return true;
  if (lowerPath.startsWith("__macosx/") || lowerPath.includes("/__macosx/")) return true;
  if (lowerName.startsWith("._") || lowerName === ".ds_store" || lowerName === "thumbs.db" || lowerName === "desktop.ini") {
    return true;
  }
  return false;
}

function sanitizeZipPath(rawPath: string): {
  ok: true;
  normalizedPath: string;
  fileName: string;
  parentFolder: string | null;
} | {
  ok: false;
  reason: string;
} {
  if (!rawPath || rawPath.includes("\0")) {
    return { ok: false, reason: "INVALID_PATH_NULL_BYTE" };
  }
  const normalized = rawPath.replace(/\\/g, "/");
  if (normalized.startsWith("/") || /^[a-zA-Z]:/.test(normalized)) {
    return { ok: false, reason: "ZIP_SLIP_ABSOLUTE_PATH" };
  }
  const segments = normalized.split("/").filter((s) => s.length > 0);
  if (segments.some((s) => s === ".." || s === ".")) {
    return { ok: false, reason: "ZIP_SLIP_PATH_TRAVERSAL" };
  }
  const fileName = segments[segments.length - 1] || "";
  const parentFolder = segments.length >= 2 ? segments[segments.length - 2] : null;
  return {
    ok: true,
    normalizedPath: segments.join("/") + (normalized.endsWith("/") ? "/" : ""),
    fileName,
    parentFolder,
  };
}

async function defaultInflateRaw(compressed: Uint8Array, maxBytes: number): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") {
    throw new Error("ZIP_DEFLATE_UNSUPPORTED_RUNTIME: المتصفح لا يدعم فك ضغط deflate-raw.");
  }
  const ds = new DecompressionStream("deflate-raw");
  const writer = ds.writable.getWriter();
  const copy = new Uint8Array(compressed.byteLength);
  copy.set(compressed);
  void writer.write(copy).then(() => writer.close()).catch(() => {});

  const reader = ds.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error("ZIP_BOMB_ENTRY_LIMIT_EXCEEDED: تجاوز حجم ملف داخل الأرشيف الحد المسموح.");
      }
      chunks.push(value);
    }
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function findEndOfCentralDirectoryOffset(bytes: Uint8Array, view: DataView): number {
  const minPos = Math.max(0, bytes.byteLength - 65557);
  for (let pos = bytes.byteLength - 22; pos >= minPos; pos -= 1) {
    if (view.getUint32(pos, true) === 0x06054b50) {
      const commentLen = view.getUint16(pos + 20, true);
      if (pos + 22 + commentLen <= bytes.byteLength) {
        return pos;
      }
    }
  }
  return -1;
}

export async function extractZipMediaEntries(
  archiveBytes: Uint8Array,
  options?: {
    maxArchiveBytes?: number;
    maxEntries?: number;
    maxTotalUncompressedBytes?: number;
    maxSingleEntryBytes?: number;
    inflateRaw?: (compressed: Uint8Array, maxBytes: number) => Promise<Uint8Array> | Uint8Array;
  }
): Promise<ZipMediaExtractionResult> {
  const maxArchiveBytes = options?.maxArchiveBytes ?? MAX_ZIP_ARCHIVE_BYTES;
  const maxEntries = options?.maxEntries ?? MAX_ZIP_ENTRIES;
  const maxTotalUncompressedBytes =
    options?.maxTotalUncompressedBytes ?? MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES;
  const maxSingleEntryBytes = options?.maxSingleEntryBytes ?? MAX_ZIP_SINGLE_ENTRY_BYTES;
  const inflateFn = options?.inflateRaw ?? defaultInflateRaw;

  if (archiveBytes.byteLength < 22) {
    throw new Error("INVALID_ZIP_ARCHIVE: ملف ZIP فارغ أو غير صالح.");
  }
  if (archiveBytes.byteLength > maxArchiveBytes) {
    throw new Error(
      `ZIP_ARCHIVE_TOO_LARGE: حجم ملف ZIP يتجاوز الحد الأقصى (${Math.round(maxArchiveBytes / (1024 * 1024))}MB).`
    );
  }

  const view = new DataView(archiveBytes.buffer, archiveBytes.byteOffset, archiveBytes.byteLength);
  const eocdOffset = findEndOfCentralDirectoryOffset(archiveBytes, view);
  if (eocdOffset < 0) {
    throw new Error("INVALID_ZIP_EOCD: تعذر قراءة فهرس ملف ZIP — تأكد أن الملف أرشيف ZIP صالح.");
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);

  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new Error("ZIP64_UNSUPPORTED: ملفات ZIP64 الضخمة غير مدعومة — قسّم الأرشيف إلى ملفات أصغر.");
  }
  if (totalEntries > maxEntries) {
    throw new Error(`ZIP_TOO_MANY_ENTRIES: عدد الملفات داخل ZIP (${totalEntries}) يتجاوز الحد الأقصى (${maxEntries}).`);
  }
  if (cdOffset + cdSize > archiveBytes.byteLength) {
    throw new Error("CORRUPT_ZIP_CENTRAL_DIRECTORY: هيكل ملف ZIP تالف أو مبتور.");
  }

  const decoder = new TextDecoder("utf-8", { fatal: false });
  const entries: ExtractedZipMediaEntry[] = [];
  const skipped: ZipExtractionSkippedEntry[] = [];

  let cursor = cdOffset;
  let cumulativeUncompressed = 0;

  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > archiveBytes.byteLength) {
      throw new Error("CORRUPT_ZIP_ENTRY_HEADER: تعذر قراءة رأس ملف داخل أرشيف ZIP.");
    }
    const sig = view.getUint32(cursor, true);
    if (sig !== 0x02014b50) {
      throw new Error("CORRUPT_ZIP_ENTRY_SIGNATURE: توقيع فهرس ZIP غير صحيح.");
    }

    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    const nameBytes = archiveBytes.subarray(cursor + 46, cursor + 46 + nameLen);
    const rawName = decoder.decode(nameBytes);
    cursor += 46 + nameLen + extraLen + commentLen;

    const pathCheck = sanitizeZipPath(rawName);
    if (!pathCheck.ok) {
      skipped.push({ path: rawName, reason: pathCheck.reason });
      continue;
    }
    if (isIgnoredSystemZipPath(pathCheck.normalizedPath, pathCheck.fileName)) {
      continue;
    }

    // Encrypted entry check (bit 0 of general purpose bit flag)
    if ((flags & 0x0001) !== 0) {
      skipped.push({ path: pathCheck.normalizedPath, reason: "ENCRYPTED_ENTRY_UNSUPPORTED" });
      continue;
    }

    if (uncompressedSize > maxSingleEntryBytes) {
      skipped.push({ path: pathCheck.normalizedPath, reason: "ENTRY_EXCEEDS_SIZE_LIMIT" });
      continue;
    }

    const mediaInfo = detectMediaKindAndMime(pathCheck.fileName);
    if (mediaInfo.kind === "unsupported") {
      skipped.push({ path: pathCheck.normalizedPath, reason: "UNSUPPORTED_MEDIA_EXTENSION" });
      continue;
    }

    if (localHeaderOffset + 30 > archiveBytes.byteLength) {
      skipped.push({ path: pathCheck.normalizedPath, reason: "CORRUPT_LOCAL_HEADER" });
      continue;
    }
    const localSig = view.getUint32(localHeaderOffset, true);
    if (localSig !== 0x04034b50) {
      skipped.push({ path: pathCheck.normalizedPath, reason: "INVALID_LOCAL_HEADER_SIGNATURE" });
      continue;
    }
    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > archiveBytes.byteLength) {
      skipped.push({ path: pathCheck.normalizedPath, reason: "TRUNCATED_ENTRY_DATA" });
      continue;
    }

    const compressedPayload = archiveBytes.subarray(dataStart, dataEnd);
    let outputBytes: Uint8Array;
    if (method === 0) {
      outputBytes = new Uint8Array(compressedPayload.byteLength);
      outputBytes.set(compressedPayload);
    } else if (method === 8) {
      outputBytes = await inflateFn(compressedPayload, maxSingleEntryBytes);
    } else {
      skipped.push({ path: pathCheck.normalizedPath, reason: `UNSUPPORTED_COMPRESSION_METHOD_${method}` });
      continue;
    }

    cumulativeUncompressed += outputBytes.byteLength;
    if (cumulativeUncompressed > maxTotalUncompressedBytes) {
      throw new Error(
        `ZIP_BOMB_TOTAL_LIMIT_EXCEEDED: الحجم الإجمالي المفكوك يتجاوز الحد المسموح (${Math.round(maxTotalUncompressedBytes / (1024 * 1024))}MB).`
      );
    }

    entries.push({
      path: pathCheck.normalizedPath,
      fileName: pathCheck.fileName,
      parentFolder: pathCheck.parentFolder,
      kind: mediaInfo.kind,
      mimeType: mediaInfo.mimeType,
      bytes: outputBytes,
      sizeBytes: outputBytes.byteLength,
    });
  }

  return {
    entries,
    skipped,
    totalArchiveEntries: totalEntries,
  };
}

export interface SkuMediaPathExtraction {
  candidates: string[];
  primaryCandidate: string;
  isPrimaryHint: boolean;
  sortOrderHint: number;
}

/**
 * Extracts ordered SKU match candidates from filename and optional parent ZIP folder.
 * Examples:
 *  - `FOOD-RICE-001_1.jpg` -> ["FOOD-RICE-001", "FOOD-RICE-001_1"] (primaryHint: true, order: 1)
 *  - `FOOD-RICE-001_video.mp4` -> ["FOOD-RICE-001", "FOOD-RICE-001_VIDEO"]
 *  - `FOOD-RICE-001/front.webp` -> ["FRONT", "FOOD-RICE-001"]
 */
export function extractSkuCandidatesFromMediaPath(
  fileName: string,
  parentFolder?: string | null
): SkuMediaPathExtraction {
  const base = fileName.replace(/\.[^.]+$/, "").trim();
  const suffixMatch = /(?:[_-](video|vid|clip|main|primary|cover|front|back|side|gallery|img|pic|\d+)|\s*\((\d+)\))$/i.exec(base);
  const stripped = base
    .replace(/(?:[_-](?:video|vid|clip|main|primary|cover|front|back|side|gallery|img|pic|\d+)|\s*\(\d+\))$/i, "")
    .trim();

  const candidates: string[] = [];
  const pushKey = (raw?: string | null) => {
    const key = String(raw || "").trim().toUpperCase();
    if (key && !candidates.includes(key)) candidates.push(key);
  };

  pushKey(stripped);
  pushKey(base);
  if (parentFolder) {
    pushKey(parentFolder);
  }

  let sortOrderHint = 9999;
  let isPrimaryHint = false;
  if (!suffixMatch) {
    isPrimaryHint = true;
    sortOrderHint = 0;
  } else {
    const token = (suffixMatch[1] || suffixMatch[2] || "").toLowerCase();
    if (token === "main" || token === "primary" || token === "cover" || token === "front") {
      isPrimaryHint = true;
      sortOrderHint = 0;
    } else if (/^\d+$/.test(token)) {
      const n = Number(token);
      sortOrderHint = n;
      if (n === 1) isPrimaryHint = true;
    }
  }

  return {
    candidates,
    primaryCandidate: candidates[0] || base.toUpperCase(),
    isPrimaryHint,
    sortOrderHint,
  };
}

export function matchMediaPathToSku<T extends { sku: string }>(
  fileName: string,
  skuLookup: Map<string, T>,
  parentFolder?: string | null
): {
  matchedItem: T | null;
  extractedSku: string;
  matchedVia: "filename" | "folder" | "none";
  isPrimaryHint: boolean;
  sortOrderHint: number;
} {
  const info = extractSkuCandidatesFromMediaPath(fileName, parentFolder);
  const folderKey = parentFolder ? parentFolder.trim().toUpperCase() : "";

  for (const key of info.candidates) {
    const hit = skuLookup.get(key);
    if (hit) {
      const via = folderKey && key === folderKey && key !== info.candidates[0] ? "folder" : "filename";
      return {
        matchedItem: hit,
        extractedSku: hit.sku,
        matchedVia: via,
        isPrimaryHint: info.isPrimaryHint,
        sortOrderHint: info.sortOrderHint,
      };
    }
  }

  return {
    matchedItem: null,
    extractedSku: info.primaryCandidate,
    matchedVia: "none",
    isPrimaryHint: info.isPrimaryHint,
    sortOrderHint: info.sortOrderHint,
  };
}
