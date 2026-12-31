import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { getDynamicDataDirectory } from "@/lib/tenant/tenantRegistry";

export type TenantBrandAssetKind =
  | "logo"
  | "logo-light"
  | "logo-dark"
  | "favicon"
  | "login-banner";

const ALL_BRAND_ASSET_KINDS: TenantBrandAssetKind[] = [
  "logo",
  "logo-light",
  "logo-dark",
  "favicon",
  "login-banner",
];

export const MAX_BRAND_ASSET_BYTES = 1024 * 1024; // 1 MB (logos / favicons)
export const MAX_BANNER_ASSET_BYTES = 2 * 1024 * 1024; // 2 MB (login banners)

export const RASTER_ASSET_SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; sandbox",
  "Cross-Origin-Resource-Policy": "same-site",
};

const MIME_TO_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/webp": "webp",
  "image/x-icon": "ico",
  "image/vnd.microsoft.icon": "ico",
};

const EXT_TO_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  ico: "image/x-icon",
};

const ALLOWED_RASTER_EXTS = new Set(["png", "jpg", "jpeg", "webp", "ico"]);

export function getMaxBytesForBrandAssetKind(kind: TenantBrandAssetKind): number {
  return kind === "login-banner" ? MAX_BANNER_ASSET_BYTES : MAX_BRAND_ASSET_BYTES;
}

export function isSvgUploadAttempt(
  mimeType?: string | null,
  filename?: string | null,
  dataUrl?: string | null
): boolean {
  const cleanMime = String(mimeType || "").trim().toLowerCase().split(";")[0];
  if (cleanMime === "image/svg+xml" || cleanMime.includes("svg")) return true;
  const ext = path.extname(String(filename || "")).replace(/^\./, "").toLowerCase();
  if (ext === "svg" || ext === "svgz") return true;
  if (dataUrl && /^data:image\/svg/i.test(dataUrl.trim())) return true;
  return false;
}

export function isSvgPayload(buffer: Buffer): boolean {
  if (!buffer || buffer.length === 0) return false;
  const head = buffer
    .subarray(0, Math.min(buffer.length, 2048))
    .toString("utf8")
    .trimStart()
    .toLowerCase();
  return head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"));
}

/**
 * Validates binary magic bytes strictly against allowed raster image formats
 * (PNG, JPEG, WebP, ICO). Zero extension fallback.
 */
export function hasValidRasterImageMagic(buffer: Buffer, ext: string): boolean {
  if (!buffer || buffer.length < 4) return false;
  const normalizedExt = ext.toLowerCase();
  if (normalizedExt === "png") {
    return (
      buffer.length >= 8 &&
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47 &&
      buffer[4] === 0x0d &&
      buffer[5] === 0x0a &&
      buffer[6] === 0x1a &&
      buffer[7] === 0x0a
    );
  }
  if (normalizedExt === "jpg" || normalizedExt === "jpeg") {
    return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (normalizedExt === "webp") {
    return (
      buffer.length >= 12 &&
      buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
      buffer.subarray(8, 12).toString("ascii") === "WEBP"
    );
  }
  if (normalizedExt === "ico") {
    return (
      buffer[0] === 0x00 &&
      buffer[1] === 0x00 &&
      (buffer[2] === 0x01 || buffer[2] === 0x02) &&
      buffer[3] === 0x00
    );
  }
  return false;
}

/**
 * Detects raster image format strictly from binary magic bytes only.
 * Returns null if the buffer does not match PNG, JPEG, WebP, or ICO signatures.
 */
export function detectRasterImageMagic(
  buffer: Buffer
): { contentType: string; ext: string } | null {
  if (!buffer || buffer.length < 4) return null;
  if (hasValidRasterImageMagic(buffer, "png")) {
    return { contentType: "image/png", ext: "png" };
  }
  if (hasValidRasterImageMagic(buffer, "jpg")) {
    return { contentType: "image/jpeg", ext: "jpg" };
  }
  if (hasValidRasterImageMagic(buffer, "webp")) {
    return { contentType: "image/webp", ext: "webp" };
  }
  if (hasValidRasterImageMagic(buffer, "ico")) {
    return { contentType: "image/x-icon", ext: "ico" };
  }
  return null;
}

export function sanitizeTenantAssetKey(rawTenantKey?: string | null): string {
  const clean = String(rawTenantKey || "default")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return clean || "default";
}

function resolveProjectRoot(): string {
  const baseDir = getDynamicDataDirectory();
  const normalized = baseDir.replace(/\\/g, "/").replace(/\/+$/, "");
  if (normalized.endsWith("/.next/standalone")) {
    return path.resolve(/*turbopackIgnore: true*/ baseDir, "..", "..");
  }
  return baseDir;
}

export function resolveDataRootDirectory(): string {
  const envDir = (process.env.UAS_DATA_DIR || process.env.DATA_DIR || "").trim();
  if (envDir) {
    return path.resolve(/*turbopackIgnore: true*/ envDir);
  }
  return path.join(/*turbopackIgnore: true*/ resolveProjectRoot(), "data");
}

export function resolveTenantBrandingDir(tenantKey?: string | null): string {
  const safeKey = sanitizeTenantAssetKey(tenantKey);
  return path.join(/*turbopackIgnore: true*/ resolveDataRootDirectory(), "branding", safeKey);
}

function resolveStandaloneBrandingDir(tenantKey?: string | null): string | null {
  const safeKey = sanitizeTenantAssetKey(tenantKey);
  const projectRoot = resolveProjectRoot();
  const standaloneRoot = path.join(/*turbopackIgnore: true*/ projectRoot, ".next", "standalone");
  try {
    if (fs.existsSync(/*turbopackIgnore: true*/ standaloneRoot)) {
      const target = path.join(/*turbopackIgnore: true*/ standaloneRoot, "data", "branding", safeKey);
      if (path.resolve(/*turbopackIgnore: true*/ target) !== path.resolve(/*turbopackIgnore: true*/ resolveTenantBrandingDir(safeKey))) {
        return target;
      }
    }
  } catch {
    // Non-fatal
  }
  return null;
}

export function resolvePublicFilePath(relativePublicPath: string): string | null {
  const cleanRel = relativePublicPath.split("?")[0].split("#")[0].replace(/^\/+/, "");
  if (!cleanRel || cleanRel.includes("..") || cleanRel.includes("\\") || cleanRel.includes("\0")) {
    return null;
  }
  const projectRoot = resolveProjectRoot();
  const roots = [
    path.resolve(/*turbopackIgnore: true*/ projectRoot, "public"),
    path.resolve(/*turbopackIgnore: true*/ process.cwd(), "public"),
    path.resolve(/*turbopackIgnore: true*/ projectRoot, ".next", "standalone", "public"),
  ];
  for (const pubRoot of roots) {
    const candidate = path.resolve(/*turbopackIgnore: true*/ pubRoot, cleanRel);
    if (!candidate.startsWith(pubRoot + path.sep)) continue;
    try {
      if (fs.existsSync(/*turbopackIgnore: true*/ candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // Ignore
    }
  }
  return null;
}

export function decodeDataUrlAsset(
  dataUrl: string,
  maxBytes = MAX_BRAND_ASSET_BYTES
): { buffer: Buffer; contentType: string; ext: string } | null {
  const trimmed = dataUrl.trim();
  const match = trimmed.match(/^data:(image\/[a-z0-9.+-]+)(?:;charset=[^;,]+)?(;base64)?,(.*)$/is);
  if (!match) return null;

  const declaredMime = match[1].toLowerCase();
  if (declaredMime.includes("svg") || !MIME_TO_EXT[declaredMime]) {
    return null;
  }

  const isBase64 = Boolean(match[2]);
  const rawPayload = match[3] || "";

  let buffer: Buffer;
  if (isBase64) {
    buffer = Buffer.from(rawPayload, "base64");
  } else {
    try {
      buffer = Buffer.from(decodeURIComponent(rawPayload), "utf8");
    } catch {
      buffer = Buffer.from(rawPayload, "utf8");
    }
  }

  if (buffer.length === 0 || buffer.length > maxBytes) {
    return null;
  }

  // Strictly validate magic bytes and derive canonical format from file content
  const detected = detectRasterImageMagic(buffer);
  if (!detected) return null;

  return { buffer, contentType: detected.contentType, ext: detected.ext };
}

export function normalizeAssetMimeType(
  mimeType?: string | null,
  filename?: string | null
): { contentType: string; ext: string } | null {
  const cleanMime = String(mimeType || "").trim().toLowerCase().split(";")[0];
  if (cleanMime.includes("svg")) return null;
  if (cleanMime && MIME_TO_EXT[cleanMime]) {
    return { contentType: cleanMime, ext: MIME_TO_EXT[cleanMime] };
  }
  const extFromName = path.extname(String(filename || "")).replace(/^\./, "").toLowerCase();
  if (extFromName === "svg" || extFromName === "svgz") return null;
  if (extFromName && EXT_TO_MIME[extFromName]) {
    return {
      contentType: EXT_TO_MIME[extFromName],
      ext: extFromName === "jpeg" ? "jpg" : extFromName,
    };
  }
  return null;
}

function removeKindFilesInDir(dir: string, kind: TenantBrandAssetKind): void {
  try {
    if (!fs.existsSync(/*turbopackIgnore: true*/ dir)) return;
    const entries = fs.readdirSync(/*turbopackIgnore: true*/ dir);
    for (const entry of entries) {
      if (entry.startsWith(`${kind}.`) || entry.startsWith(`${kind}-`)) {
        try {
          fs.unlinkSync(/*turbopackIgnore: true*/ path.join(dir, entry));
        } catch {
          // Non-fatal
        }
      }
    }
  } catch {
    // Non-fatal
  }
}

export function saveTenantBrandAssetFile(params: {
  tenantKey: string;
  kind: TenantBrandAssetKind;
  buffer: Buffer;
  contentType?: string;
  ext?: string;
}): { filePath: string; publicUrl: string; version: number; ext: string; contentType: string } {
  const safeKey = sanitizeTenantAssetKey(params.tenantKey);
  const maxBytes = getMaxBytesForBrandAssetKind(params.kind);
  if (!params.buffer || params.buffer.length === 0 || params.buffer.length > maxBytes) {
    throw new Error(`Brand asset file must be between 1 byte and ${Math.round(maxBytes / (1024 * 1024))} MB.`);
  }

  // Strictly enforce magic-byte validation with zero extension fallback
  const detected = detectRasterImageMagic(params.buffer);
  if (!detected) {
    throw new Error("INVALID_IMAGE_MAGIC_BYTES: Only valid PNG, JPEG, WebP, or ICO raster images are allowed.");
  }

  const primaryDir = path.resolve(/*turbopackIgnore: true*/ resolveTenantBrandingDir(safeKey));
  fs.mkdirSync(/*turbopackIgnore: true*/ primaryDir, { recursive: true });
  removeKindFilesInDir(primaryDir, params.kind);

  const hash = crypto.createHash("sha256").update(params.buffer).digest("hex").slice(0, 12);
  const fileName = `${params.kind}-${hash}.${detected.ext}`;
  const filePath = path.resolve(/*turbopackIgnore: true*/ primaryDir, fileName);
  if (!filePath.startsWith(primaryDir + path.sep)) {
    throw new Error("INVALID_ASSET_DESTINATION");
  }
  fs.writeFileSync(/*turbopackIgnore: true*/ filePath, params.buffer);

  const standaloneDir = resolveStandaloneBrandingDir(safeKey);
  if (standaloneDir) {
    try {
      const resolvedStandalone = path.resolve(/*turbopackIgnore: true*/ standaloneDir);
      fs.mkdirSync(/*turbopackIgnore: true*/ resolvedStandalone, { recursive: true });
      removeKindFilesInDir(resolvedStandalone, params.kind);
      const standaloneFile = path.resolve(/*turbopackIgnore: true*/ resolvedStandalone, fileName);
      if (standaloneFile.startsWith(resolvedStandalone + path.sep)) {
        fs.writeFileSync(/*turbopackIgnore: true*/ standaloneFile, params.buffer);
      }
    } catch {
      // Non-fatal standalone mirror
    }
  }

  const version = Date.now();
  const slugPart = safeKey !== "default" ? `slug=${encodeURIComponent(safeKey)}&` : "";
  const publicUrl =
    params.kind === "logo" || params.kind === "favicon"
      ? `/api/public/tenant/${params.kind}?${slugPart}v=${version}`
      : `/api/public/tenant/asset?kind=${encodeURIComponent(params.kind)}&${slugPart}v=${version}`;
  return { filePath, publicUrl, version, ext: detected.ext, contentType: detected.contentType };
}

export function deleteTenantBrandAssetFile(
  tenantKey: string,
  kind: TenantBrandAssetKind | "all"
): void {
  const safeKey = sanitizeTenantAssetKey(tenantKey);
  const dirs = [resolveTenantBrandingDir(safeKey), resolveStandaloneBrandingDir(safeKey)].filter(
    (d): d is string => Boolean(d)
  );
  const kinds: TenantBrandAssetKind[] = kind === "all" ? ALL_BRAND_ASSET_KINDS : [kind];
  for (const dir of dirs) {
    for (const k of kinds) {
      removeKindFilesInDir(dir, k);
    }
  }
}

export function readTenantBrandAssetFile(
  tenantKey: string,
  kind: TenantBrandAssetKind
): { buffer: Buffer; contentType: string; ext: string } | null {
  const safeKey = sanitizeTenantAssetKey(tenantKey);
  const dirs = [resolveTenantBrandingDir(safeKey), resolveStandaloneBrandingDir(safeKey)].filter(
    (d): d is string => Boolean(d)
  );
  for (const dir of dirs) {
    try {
      const resolvedDir = path.resolve(/*turbopackIgnore: true*/ dir);
      if (!fs.existsSync(/*turbopackIgnore: true*/ resolvedDir)) continue;
      const entries = fs.readdirSync(/*turbopackIgnore: true*/ resolvedDir);
      // Match both hashed filenames (`kind-<hash>.<ext>`) and legacy filenames (`kind.<ext>`)
      const match = entries.find((e) => {
        if (!e.startsWith(`${kind}-`) && !e.startsWith(`${kind}.`)) return false;
        const ext = path.extname(e).replace(/^\./, "").toLowerCase();
        return ALLOWED_RASTER_EXTS.has(ext);
      });
      if (!match) continue;
      const candidate = path.resolve(/*turbopackIgnore: true*/ resolvedDir, match);
      if (!candidate.startsWith(resolvedDir + path.sep)) continue;
      const buffer = fs.readFileSync(/*turbopackIgnore: true*/ candidate);
      if (buffer.length === 0) continue;
      const detected = detectRasterImageMagic(buffer);
      if (!detected) continue;
      return { buffer, contentType: detected.contentType, ext: detected.ext };
    } catch {
      // Try next dir
    }
  }
  return null;
}

/**
 * Authoritative server-side base64 logo resolver for PDF/print engines.
 * Resolves any stored raster logo representation into an inline `data:image/...;base64,...` URI.
 */
export function resolveTenantLogoDataUri(
  tenantKey?: string | null,
  rawLogoUrl?: string | null
): string | null {
  const safeKey = sanitizeTenantAssetKey(tenantKey);
  const raw = String(rawLogoUrl || "").trim();

  if (raw.toLowerCase().startsWith("data:image/")) {
    const decoded = decodeDataUrlAsset(raw, MAX_BANNER_ASSET_BYTES);
    if (decoded) {
      return `data:${decoded.contentType};base64,${decoded.buffer.toString("base64")}`;
    }
    return null;
  }

  const readConfinedFile = (absPath: string): string | null => {
    try {
      const resolved = path.resolve(/*turbopackIgnore: true*/ absPath);
      const projectRoot = path.resolve(/*turbopackIgnore: true*/ resolveProjectRoot());
      const dataRoot = path.resolve(/*turbopackIgnore: true*/ resolveDataRootDirectory());
      if (
        !resolved.startsWith(projectRoot + path.sep) &&
        !resolved.startsWith(dataRoot + path.sep)
      ) {
        return null;
      }
      if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) return null;
      const ext = path.extname(resolved).replace(/^\./, "").toLowerCase();
      if (!ALLOWED_RASTER_EXTS.has(ext)) return null;
      const buffer = fs.readFileSync(resolved);
      if (buffer.length === 0 || buffer.length > MAX_BANNER_ASSET_BYTES) return null;
      const detected = detectRasterImageMagic(buffer);
      if (!detected) return null;
      return `data:${detected.contentType};base64,${buffer.toString("base64")}`;
    } catch {
      return null;
    }
  };

  let normalizedPath = raw;
  let querySlug = safeKey;
  let queryKind: TenantBrandAssetKind = "logo";

  if (/^https?:\/\//i.test(raw)) {
    try {
      const parsed = new URL(raw);
      normalizedPath = parsed.pathname + parsed.search;
    } catch {
      normalizedPath = "";
    }
  }

  if (normalizedPath.startsWith("/api/public/tenant/")) {
    try {
      const parsed = new URL(normalizedPath, "http://localhost");
      const slugParam = parsed.searchParams.get("slug");
      if (slugParam) querySlug = sanitizeTenantAssetKey(slugParam);
      const kindParam = parsed.searchParams.get("kind");
      if (
        kindParam === "logo" ||
        kindParam === "logo-light" ||
        kindParam === "logo-dark" ||
        kindParam === "favicon" ||
        kindParam === "login-banner"
      ) {
        queryKind = kindParam;
      } else if (parsed.pathname.includes("/favicon")) {
        queryKind = "favicon";
      }
    } catch {
      // use defaults
    }
    const diskAsset =
      readTenantBrandAssetFile(querySlug, queryKind) ||
      (queryKind === "logo" ? readTenantBrandAssetFile(querySlug, "logo-light") : null);
    if (diskAsset) {
      return `data:${diskAsset.contentType};base64,${diskAsset.buffer.toString("base64")}`;
    }
  }

  if (normalizedPath.startsWith("/") && !normalizedPath.includes("..")) {
    const cleanRel = normalizedPath.split("?")[0].split("#")[0].replace(/^\/+/, "");
    const pubPath = resolvePublicFilePath(cleanRel);
    if (pubPath) {
      const encoded = readConfinedFile(pubPath);
      if (encoded) return encoded;
    }
    const dataCandidate = path.join(/*turbopackIgnore: true*/ resolveDataRootDirectory(), cleanRel);
    const dataEncoded = readConfinedFile(dataCandidate);
    if (dataEncoded) return dataEncoded;
  }

  const directDisk =
    readTenantBrandAssetFile(safeKey, "logo") ||
    readTenantBrandAssetFile(safeKey, "logo-light");
  if (directDisk) {
    return `data:${directDisk.contentType};base64,${directDisk.buffer.toString("base64")}`;
  }

  return null;
}
