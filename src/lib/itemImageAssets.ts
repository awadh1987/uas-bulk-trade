import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { sanitizeTenantAssetKey } from "@/lib/brandingAssets";
import { getDynamicDataDirectory } from "@/lib/tenant/tenantRegistry";

export const MAX_ITEM_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB

const ALLOWED_ITEM_IMAGE_MIME: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

const EXT_TO_ITEM_IMAGE_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

function resolveProjectRoot(): string {
  const baseDir = getDynamicDataDirectory();
  const normalized = baseDir.replace(/\\/g, "/").replace(/\/+$/, "");
  if (normalized.endsWith("/.next/standalone/prisma")) {
    return path.resolve(/*turbopackIgnore: true*/ baseDir, "..", "..", "..");
  }
  if (normalized.endsWith("/.next/standalone/data")) {
    return path.resolve(/*turbopackIgnore: true*/ baseDir, "..", "..", "..");
  }
  if (normalized.endsWith("/.next/standalone")) {
    return path.resolve(/*turbopackIgnore: true*/ baseDir, "..", "..");
  }
  if (normalized.endsWith("/prisma") || normalized.endsWith("/data")) {
    return path.resolve(/*turbopackIgnore: true*/ baseDir, "..");
  }
  return baseDir;
}

export function resolveItemImagesDir(tenantKey: string): string {
  const safeTenant = sanitizeTenantAssetKey(tenantKey);
  return path.join(/*turbopackIgnore: true*/ resolveProjectRoot(), "data", "item-images", safeTenant);
}

/**
 * Validates raw PNG/JPEG/WEBP magic bytes so disguised HTML/SVG/executables are rejected.
 */
export function detectItemImageTypeFromBuffer(
  buffer: Buffer
): { ext: string; contentType: string } | null {
  if (buffer.length < 12 || buffer.length > MAX_ITEM_IMAGE_BYTES) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { ext: "png", contentType: "image/png" };
  }

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { ext: "jpg", contentType: "image/jpeg" };
  }

  // WEBP: RIFF....WEBP
  const riff = buffer.subarray(0, 4).toString("ascii");
  const webp = buffer.subarray(8, 12).toString("ascii");
  if (riff === "RIFF" && webp === "WEBP") {
    return { ext: "webp", contentType: "image/webp" };
  }

  // GIF: GIF87a or GIF89a
  const gifSig = buffer.subarray(0, 6).toString("ascii");
  if (gifSig === "GIF87a" || gifSig === "GIF89a") {
    return { ext: "gif", contentType: "image/gif" };
  }

  return null;
}

export function validateItemImageUpload(params: {
  buffer: Buffer;
  mimeType?: string | null;
}): { ok: true; ext: string; contentType: string } | { ok: false; error: string } {
  if (params.buffer.length === 0) {
    return { ok: false, error: "ملف الصورة فارغ / Image file is empty." };
  }
  if (params.buffer.length > MAX_ITEM_IMAGE_BYTES) {
    return {
      ok: false,
      error: "حجم صورة الصنف يجب أن لا يتجاوز 5 ميجابايت / Item image must be <= 5 MB.",
    };
  }

  const cleanMime = String(params.mimeType || "").trim().toLowerCase().split(";")[0];
  if (cleanMime && !ALLOWED_ITEM_IMAGE_MIME[cleanMime]) {
    return {
      ok: false,
      error: "صيغة الصورة غير مدعومة (المسموح: PNG, JPG, WEBP, GIF) / Unsupported image format.",
    };
  }

  const detected = detectItemImageTypeFromBuffer(params.buffer);
  if (!detected) {
    return {
      ok: false,
      error: "محتوى الملف ليس صورة صالحة (PNG/JPG/WEBP/GIF) / Invalid or corrupted image content.",
    };
  }

  return { ok: true, ext: detected.ext, contentType: detected.contentType };
}

export function decodeItemImageDataUrl(
  dataUrl: string
): { buffer: Buffer; ext: string; contentType: string } | null {
  const match = dataUrl
    .trim()
    .match(/^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=\r\n]+)$/i);
  if (!match) return null;
  const buffer = Buffer.from(match[2], "base64");
  const check = validateItemImageUpload({ buffer, mimeType: match[1] });
  if (!check.ok) return null;
  return { buffer, ext: check.ext, contentType: check.contentType };
}

export function saveItemImageFile(params: {
  tenantKey: string;
  scopeKey?: string;
  buffer: Buffer;
  ext: string;
}): { filename: string; imageUrl: string; filePath: string } {
  const safeTenant = sanitizeTenantAssetKey(params.tenantKey);
  const rawScope = String(params.scopeKey || "item")
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .slice(0, 40) || "item";
  const rand = crypto.randomBytes(4).toString("hex");
  const filename = `${rawScope}-${Date.now()}-${rand}.${params.ext}`;

  const dir = resolveItemImagesDir(safeTenant);
  fs.mkdirSync(/*turbopackIgnore: true*/ dir, { recursive: true });
  const filePath = path.join(/*turbopackIgnore: true*/ dir, filename);
  fs.writeFileSync(/*turbopackIgnore: true*/ filePath, params.buffer);

  return {
    filename,
    imageUrl: `/api/public/item-image/${encodeURIComponent(safeTenant)}/${encodeURIComponent(filename)}`,
    filePath,
  };
}

export function readItemImageFile(
  rawTenantKey: string,
  rawFilename: string
): { buffer: Buffer; contentType: string } | null {
  if (
    !rawTenantKey ||
    !rawFilename ||
    !/^[a-zA-Z0-9_-]+$/.test(rawTenantKey) ||
    !/^[a-zA-Z0-9._-]+$/.test(rawFilename) ||
    rawFilename.includes("..")
  ) {
    return null;
  }

  const safeTenant = sanitizeTenantAssetKey(rawTenantKey);
  const ext = path.extname(rawFilename).replace(/^\./, "").toLowerCase();
  const contentType = EXT_TO_ITEM_IMAGE_MIME[ext];
  if (!contentType) return null;

  const primaryDir = resolveItemImagesDir(safeTenant);
  const legacyNestedDir = path.join(
    /*turbopackIgnore: true*/ resolveProjectRoot(),
    "data",
    "data",
    "item-images",
    safeTenant
  );
  for (const candidateDir of [primaryDir, legacyNestedDir]) {
    const candidate = path.join(/*turbopackIgnore: true*/ candidateDir, rawFilename);
    try {
      if (fs.existsSync(/*turbopackIgnore: true*/ candidate)) {
        const buffer = fs.readFileSync(/*turbopackIgnore: true*/ candidate);
        if (buffer.length > 0) {
          return { buffer, contentType };
        }
      }
    } catch {
      // continue to fallback
    }
  }
  return null;
}

export function isValidSafeItemImageUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/api/public/item-image/") || /^https?:\/\/[^\s"'<>]+$/i.test(trimmed)) {
    return trimmed.slice(0, 500);
  }
  return null;
}
