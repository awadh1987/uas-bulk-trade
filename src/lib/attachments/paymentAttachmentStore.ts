import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  PAYMENT_ATTACHMENT_MAX_PER_OWNER,
  sanitizeAttachmentFileName,
  sniffAttachmentMime,
  validatePaymentAttachment,
  type PaymentAttachmentMime,
} from "./paymentAttachment";

export type AttachmentScope =
  | "SUBSCRIPTION_PROOF"
  | "PAYMENT_VOUCHER"
  | "RECEIPT_VOUCHER"
  | "CLIENT_PAYMENT"
  | "JOURNAL_ENTRY";
const SCOPES: readonly AttachmentScope[] = [
  "SUBSCRIPTION_PROOF",
  "PAYMENT_VOUCHER",
  "RECEIPT_VOUCHER",
  "CLIENT_PAYMENT",
  "JOURNAL_ENTRY",
];

export interface StoredAttachmentMeta {
  id: string;
  scope: AttachmentScope;
  /** Tenant slug (or "platform" for subscription proofs). */
  tenantKey: string;
  ownerId: string | null;
  fileName: string;
  mime: PaymentAttachmentMime;
  size: number;
  sha256: string;
  uploadedBy: string;
  createdAt: string;
}

export class AttachmentError extends Error {
  constructor(message: string, public readonly code: string, public readonly status = 400) {
    super(message);
    this.name = "AttachmentError";
  }
}

const ID_RE = /^att_[a-f0-9]{16}$/;
const KEY_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;
const OWNER_RE = /^[A-Za-z0-9_-]{3,64}$/;

function baseDir(): string {
  const override = (process.env.TRADING_YE_ATTACHMENTS_DIR || "").trim();
  return override
    ? path.resolve(/*turbopackIgnore: true*/ override)
    : path.join(/*turbopackIgnore: true*/(process.env.UAS_DATA_DIR || "").trim() || path.join(process.cwd(), "data"), "payment-attachments");
}

function dirFor(scope: AttachmentScope, tenantKey: string): string {
  if (!SCOPES.includes(scope)) throw new AttachmentError("Invalid scope", "INVALID_SCOPE");
  const key = String(tenantKey || "").trim().toLowerCase();
  if (!KEY_RE.test(key)) throw new AttachmentError("Invalid tenant key", "INVALID_TENANT");
  const dir = path.join(/*turbopackIgnore: true*/ baseDir(), scope, key);
  fs.mkdirSync(/*turbopackIgnore: true*/ dir, { recursive: true, mode: 0o700 });
  return dir;
}

function listMetas(dir: string): StoredAttachmentMeta[] {
  const out: StoredAttachmentMeta[] = [];
  for (const name of fs.readdirSync(/*turbopackIgnore: true*/ dir)) {
    if (!name.endsWith(".json")) continue;
    try {
      out.push(JSON.parse(fs.readFileSync(/*turbopackIgnore: true*/ path.join(dir, name), "utf8")) as StoredAttachmentMeta);
    } catch {
      // skip unreadable metadata
    }
  }
  return out;
}

/** Validates (declared type, size, magic bytes) and persists an attachment with 0600 permissions. */
export function saveAttachment(input: {
  scope: AttachmentScope;
  tenantKey: string;
  ownerId?: string | null;
  fileName?: string | null;
  declaredMime?: string | null;
  buffer: Buffer;
  uploadedBy: string;
}): StoredAttachmentMeta {
  const v = validatePaymentAttachment({ type: input.declaredMime, size: input.buffer.byteLength });
  if (!v.ok) throw new AttachmentError(`${v.messageEn} / ${v.messageAr}`, v.code, v.code === "TOO_LARGE" ? 413 : 400);
  const sniffed = sniffAttachmentMime(input.buffer);
  if (!sniffed) {
    throw new AttachmentError("File content is not a valid PNG, JPEG, WebP or PDF", "CONTENT_MISMATCH");
  }
  const ownerId = input.ownerId ? String(input.ownerId) : null;
  if (ownerId && !OWNER_RE.test(ownerId)) throw new AttachmentError("Invalid owner id", "INVALID_OWNER");

  const dir = dirFor(input.scope, input.tenantKey);
  const sha256 = crypto.createHash("sha256").update(input.buffer).digest("hex");
  const existing = listMetas(dir);
  const sameOwner = existing.filter((m) => m.ownerId === ownerId);
  const dup = sameOwner.find((m) => m.sha256 === sha256);
  if (ownerId && dup) return dup;
  if (ownerId && sameOwner.length >= PAYMENT_ATTACHMENT_MAX_PER_OWNER) {
    throw new AttachmentError(`At most ${PAYMENT_ATTACHMENT_MAX_PER_OWNER} attachments per record`, "TOO_MANY", 409);
  }

  const id = `att_${crypto.randomBytes(8).toString("hex")}`;
  const meta: StoredAttachmentMeta = {
    id,
    scope: input.scope,
    tenantKey: String(input.tenantKey).trim().toLowerCase(),
    ownerId,
    fileName: sanitizeAttachmentFileName(input.fileName, sniffed),
    mime: sniffed,
    size: input.buffer.byteLength,
    sha256,
    uploadedBy: String(input.uploadedBy || "unknown").slice(0, 120),
    createdAt: new Date().toISOString(),
  };
  fs.writeFileSync(/*turbopackIgnore: true*/ path.join(dir, `${id}.bin`), input.buffer, { mode: 0o600 });
  fs.writeFileSync(/*turbopackIgnore: true*/ path.join(dir, `${id}.json`), JSON.stringify(meta, null, 2), { mode: 0o600 });
  return meta;
}

export function getAttachment(
  id: string,
  scope: AttachmentScope,
  tenantKey: string
): { meta: StoredAttachmentMeta; buffer: Buffer } | null {
  if (!ID_RE.test(String(id))) return null;
  const dir = dirFor(scope, tenantKey);
  try {
    const meta = JSON.parse(fs.readFileSync(/*turbopackIgnore: true*/ path.join(dir, `${id}.json`), "utf8")) as StoredAttachmentMeta;
    const buffer = fs.readFileSync(/*turbopackIgnore: true*/ path.join(dir, `${id}.bin`));
    return { meta, buffer };
  } catch {
    return null;
  }
}

export function listOwnerAttachments(scope: AttachmentScope, tenantKey: string, ownerId: string): StoredAttachmentMeta[] {
  if (!OWNER_RE.test(ownerId)) return [];
  return listMetas(dirFor(scope, tenantKey)).filter((m) => m.ownerId === ownerId);
}

/** Links previously uploaded, still-unowned attachments to a saved record. Returns linked metas. */
export function linkAttachments(input: {
  scope: AttachmentScope;
  tenantKey: string;
  ownerId: string;
  ids: string[];
}): StoredAttachmentMeta[] {
  if (!OWNER_RE.test(input.ownerId)) throw new AttachmentError("Invalid owner id", "INVALID_OWNER");
  const dir = dirFor(input.scope, input.tenantKey);
  const linked: StoredAttachmentMeta[] = [];
  for (const id of Array.from(new Set(input.ids)).slice(0, PAYMENT_ATTACHMENT_MAX_PER_OWNER)) {
    if (!ID_RE.test(id)) continue;
    const file = path.join(dir, `${id}.json`);
    try {
      const meta = JSON.parse(fs.readFileSync(/*turbopackIgnore: true*/ file, "utf8")) as StoredAttachmentMeta;
      if (meta.ownerId && meta.ownerId !== input.ownerId) continue; // never steal another record's file
      meta.ownerId = input.ownerId;
      fs.writeFileSync(/*turbopackIgnore: true*/ file, JSON.stringify(meta, null, 2), { mode: 0o600 });
      linked.push(meta);
    } catch {
      // missing id: ignore
    }
  }
  return linked;
}

export function toPublicAttachment(m: StoredAttachmentMeta) {
  return { id: m.id, fileName: m.fileName, mime: m.mime, size: m.size, createdAt: m.createdAt };
}
