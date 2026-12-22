import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { resolveDataRootDirectory, sanitizeTenantAssetKey } from "@/lib/brandingAssets";

export const MAX_THREAD_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10 MB

export type ThreadAttachmentKind = "image" | "pdf" | "spreadsheet";

export interface StoredThreadAttachment {
  id: string;
  name: string;
  storedFilename: string;
  url: string;
  downloadUrl: string;
  mimeType: string;
  sizeBytes: number;
  kind: ThreadAttachmentKind;
  uploadedAt: string;
}

const ALLOWED_EXTENSIONS: Record<string, { contentType: string; kind: ThreadAttachmentKind }> = {
  jpg: { contentType: "image/jpeg", kind: "image" },
  jpeg: { contentType: "image/jpeg", kind: "image" },
  png: { contentType: "image/png", kind: "image" },
  webp: { contentType: "image/webp", kind: "image" },
  pdf: { contentType: "application/pdf", kind: "pdf" },
  xlsx: {
    contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    kind: "spreadsheet",
  },
  csv: { contentType: "text/csv; charset=utf-8", kind: "spreadsheet" },
};

const MIME_TO_EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "text/csv": "csv",
  "application/csv": "csv",
  "application/vnd.ms-excel": "csv",
};

export function resolveThreadAttachmentsDir(tenantKey: string): string {
  const safeTenant = sanitizeTenantAssetKey(tenantKey);
  return path.join(/*turbopackIgnore: true*/ resolveDataRootDirectory(), "portal-thread-attachments", safeTenant);
}

function resolveLegacyNestedThreadAttachmentsDir(tenantKey: string): string {
  const safeTenant = sanitizeTenantAssetKey(tenantKey);
  return path.join(/*turbopackIgnore: true*/ resolveDataRootDirectory(), "data", "portal-thread-attachments", safeTenant);
}

function cleanDisplayFilename(rawName: string, fallbackExt: string): string {
  const base = path.basename(String(rawName || "").trim())
    .replace(/[\r\n\0/\\]+/g, "_")
    .slice(0, 120);
  if (base) return base;
  return `attachment.${fallbackExt}`;
}

export function inferThreadAttachmentKind(nameOrExt: string, mimeType?: string | null): ThreadAttachmentKind | "file" {
  const cleanMime = String(mimeType || "").trim().toLowerCase().split(";")[0];
  if (cleanMime.startsWith("image/")) return "image";
  if (cleanMime === "application/pdf") return "pdf";
  if (
    cleanMime.includes("spreadsheet") ||
    cleanMime === "text/csv" ||
    cleanMime === "application/csv"
  ) {
    return "spreadsheet";
  }
  const ext = path.extname(nameOrExt || "").replace(/^\./, "").toLowerCase();
  return ALLOWED_EXTENSIONS[ext]?.kind || "file";
}

function validateMagicAndContent(buffer: Buffer, ext: string): boolean {
  if (buffer.length === 0 || buffer.length > MAX_THREAD_ATTACHMENT_BYTES) return false;

  if (ext === "png") {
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
  if (ext === "jpg" || ext === "jpeg") {
    return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (ext === "webp") {
    return (
      buffer.length >= 12 &&
      buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
      buffer.subarray(8, 12).toString("ascii") === "WEBP"
    );
  }
  if (ext === "pdf") {
    const header = buffer.subarray(0, Math.min(32, buffer.length)).toString("ascii");
    return header.includes("%PDF-");
  }
  if (ext === "xlsx") {
    // ZIP container signature PK\x03\x04
    return (
      buffer.length >= 4 &&
      buffer[0] === 0x50 &&
      buffer[1] === 0x4b &&
      buffer[2] === 0x03 &&
      buffer[3] === 0x04
    );
  }
  if (ext === "csv") {
    if (buffer.includes(0x00)) return false;
    // Reject PE/ELF/ZIP/HTML disguised payloads
    if (buffer[0] === 0x4d && buffer[1] === 0x5a) return false;
    const head = buffer.subarray(0, Math.min(512, buffer.length)).toString("utf8").trim().toLowerCase();
    if (head.startsWith("<!doctype html") || head.startsWith("<html") || head.includes("<script")) {
      return false;
    }
    return head.length > 0;
  }
  return false;
}

export function validateThreadAttachmentUpload(params: {
  buffer: Buffer;
  filename: string;
  mimeType?: string | null;
}):
  | { ok: true; ext: string; contentType: string; kind: ThreadAttachmentKind; displayName: string }
  | { ok: false; status: number; code: string; error: string } {
  if (!params.buffer || params.buffer.length === 0) {
    return {
      ok: false,
      status: 400,
      code: "EMPTY_ATTACHMENT",
      error: "ملف المرفق فارغ / Attachment file is empty.",
    };
  }
  if (params.buffer.length > MAX_THREAD_ATTACHMENT_BYTES) {
    return {
      ok: false,
      status: 413,
      code: "ATTACHMENT_TOO_LARGE",
      error: "حجم المرفق يتجاوز الحد الأقصى المسموح (10 ميجابايت) / Attachment exceeds 10 MB limit.",
    };
  }

  const extFromName = path.extname(params.filename || "").replace(/^\./, "").toLowerCase();
  const cleanMime = String(params.mimeType || "").trim().toLowerCase().split(";")[0];
  const extFromMime = cleanMime ? MIME_TO_EXT[cleanMime] || "" : "";

  // Never allow dangerous double-extension or mismatched HTML/executable uploads
  const candidateExt = extFromName || extFromMime;
  const spec = candidateExt ? ALLOWED_EXTENSIONS[candidateExt] : undefined;
  if (!spec) {
    return {
      ok: false,
      status: 400,
      code: "UNSUPPORTED_ATTACHMENT_TYPE",
      error:
        "نوع الملف غير مدعوم (المسموح: JPG, PNG, WEBP, PDF, XLSX, CSV بحد 10 ميجابايت) / Unsupported file type.",
    };
  }

  if (cleanMime && cleanMime !== "application/octet-stream") {
    const mapped = MIME_TO_EXT[cleanMime];
    const normCand = candidateExt === "jpeg" ? "jpg" : candidateExt;
    const normMapped = mapped === "jpeg" ? "jpg" : mapped;
    if (!normMapped || normMapped !== normCand) {
      return {
        ok: false,
        status: 400,
        code: "UNSUPPORTED_ATTACHMENT_TYPE",
        error:
          "صيغة MIME للملف لا تطابق امتداده (JPG, PNG, WEBP, PDF, XLSX, CSV) / File MIME does not match extension.",
      };
    }
  }

  if (!validateMagicAndContent(params.buffer, candidateExt)) {
    return {
      ok: false,
      status: 400,
      code: "UNSUPPORTED_ATTACHMENT_TYPE",
      error:
        "محتوى الملف غير مطابق للصيغة المعلنة أو غير صالح / Invalid or disguised attachment content.",
    };
  }

  const normalizedExt = candidateExt === "jpeg" ? "jpg" : candidateExt;
  return {
    ok: true,
    ext: normalizedExt,
    contentType: spec.contentType,
    kind: spec.kind,
    displayName: cleanDisplayFilename(params.filename, normalizedExt),
  };
}

export function saveThreadAttachmentFile(params: {
  tenantKey: string;
  buffer: Buffer;
  filename: string;
  mimeType?: string | null;
}):
  | { ok: true; attachment: StoredThreadAttachment; filePath: string }
  | { ok: false; status: number; code: string; error: string } {
  const checked = validateThreadAttachmentUpload({
    buffer: params.buffer,
    filename: params.filename,
    mimeType: params.mimeType,
  });
  if (!checked.ok) return checked;

  const safeTenant = sanitizeTenantAssetKey(params.tenantKey);
  const rand = crypto.randomBytes(16).toString("hex");
  const id = `att_${Date.now()}_${rand}`;
  const storedFilename = `${id}.${checked.ext}`;

  const dir = resolveThreadAttachmentsDir(safeTenant);
  fs.mkdirSync(/*turbopackIgnore: true*/ dir, { recursive: true });
  const filePath = path.join(/*turbopackIgnore: true*/ dir, storedFilename);
  fs.writeFileSync(/*turbopackIgnore: true*/ filePath, params.buffer);

  const encodedTenant = encodeURIComponent(safeTenant);
  const encodedFile = encodeURIComponent(storedFilename);
  const url = `/api/portal/thread-file/${encodedTenant}/${encodedFile}`;
  const downloadUrl = `${url}?download=1&name=${encodeURIComponent(checked.displayName)}`;

  return {
    ok: true,
    filePath,
    attachment: {
      id,
      name: checked.displayName,
      storedFilename,
      url,
      downloadUrl,
      mimeType: checked.contentType,
      sizeBytes: params.buffer.length,
      kind: checked.kind,
      uploadedAt: new Date().toISOString(),
    },
  };
}

export function readThreadAttachmentFile(
  rawTenantKey: string,
  rawFilename: string
): { buffer: Buffer; contentType: string; kind: ThreadAttachmentKind; ext: string } | null {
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
  const spec = ALLOWED_EXTENSIONS[ext];
  if (!spec) return null;

  const candidates = [
    path.join(/*turbopackIgnore: true*/ resolveThreadAttachmentsDir(safeTenant), rawFilename),
    path.join(/*turbopackIgnore: true*/ resolveLegacyNestedThreadAttachmentsDir(safeTenant), rawFilename),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(/*turbopackIgnore: true*/ candidate)) {
        const buffer = fs.readFileSync(/*turbopackIgnore: true*/ candidate);
        if (buffer.length > 0 && buffer.length <= MAX_THREAD_ATTACHMENT_BYTES) {
          return { buffer, contentType: spec.contentType, kind: spec.kind, ext };
        }
      }
    } catch {
      // Try next fallback location
    }
  }
  return null;
}

/**
 * Safely resolves an attachment URL belonging to `tenantSlug` and returns its file bytes.
 * Prevents reading arbitrary disk paths or another tenant's attachments.
 */
export function readTenantThreadAttachmentByUrl(
  tenantSlug: string,
  attachmentUrl: string
): { buffer: Buffer; ext: string; storedFilename: string } | null {
  const safeTenant = sanitizeTenantAssetKey(tenantSlug);
  const cleanUrl = String(attachmentUrl || "").trim().split("?")[0];
  const prefix = `/api/portal/thread-file/${encodeURIComponent(safeTenant)}/`;
  const altPrefix = `/api/portal/thread-file/${safeTenant}/`;
  let storedFilename = "";
  if (cleanUrl.startsWith(prefix)) {
    storedFilename = decodeURIComponent(cleanUrl.slice(prefix.length));
  } else if (cleanUrl.startsWith(altPrefix)) {
    storedFilename = decodeURIComponent(cleanUrl.slice(altPrefix.length));
  } else {
    return null;
  }

  const loaded = readThreadAttachmentFile(safeTenant, storedFilename);
  if (!loaded) return null;
  return { buffer: loaded.buffer, ext: loaded.ext, storedFilename };
}
