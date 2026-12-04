/**
 * Isomorphic core of the Payment Attachment & Scan-OCR engine: type/size validation, magic-byte
 * sniffing, and conservative extraction of payment fields from OCR text. No Node/DOM imports.
 */

export const PAYMENT_ATTACHMENT_MIME_TYPES = ["image/png", "image/jpeg", "image/webp", "application/pdf"] as const;
export type PaymentAttachmentMime = (typeof PAYMENT_ATTACHMENT_MIME_TYPES)[number];
export const PAYMENT_ATTACHMENT_ACCEPT = PAYMENT_ATTACHMENT_MIME_TYPES.join(",");
export const PAYMENT_ATTACHMENT_MAX_BYTES = 8 * 1024 * 1024;
export const PAYMENT_ATTACHMENT_MAX_PER_OWNER = 6;

export type AttachmentValidation =
  | { ok: true; mime: PaymentAttachmentMime }
  | { ok: false; code: "UNSUPPORTED_TYPE" | "TOO_LARGE" | "EMPTY"; messageAr: string; messageEn: string };

export function normalizeMime(raw: string | null | undefined): string {
  const m = String(raw || "").trim().toLowerCase();
  return m === "image/jpg" ? "image/jpeg" : m;
}

export function validatePaymentAttachment(meta: { type?: string | null; size: number }): AttachmentValidation {
  const mime = normalizeMime(meta.type);
  if (!meta.size || meta.size <= 0) {
    return { ok: false, code: "EMPTY", messageAr: "الملف فارغ", messageEn: "The file is empty" };
  }
  if (!(PAYMENT_ATTACHMENT_MIME_TYPES as readonly string[]).includes(mime)) {
    return {
      ok: false,
      code: "UNSUPPORTED_TYPE",
      messageAr: "الصيغة غير مدعومة (PNG أو JPEG أو WebP أو PDF فقط)",
      messageEn: "Unsupported file type (PNG, JPEG, WebP or PDF only)",
    };
  }
  if (meta.size > PAYMENT_ATTACHMENT_MAX_BYTES) {
    return {
      ok: false,
      code: "TOO_LARGE",
      messageAr: "الحجم يتجاوز 8 ميجابايت",
      messageEn: "File exceeds 8 MB",
    };
  }
  return { ok: true, mime: mime as PaymentAttachmentMime };
}

/** Detects the real type from magic bytes so a renamed/forged file cannot masquerade as an image/PDF. */
export function sniffAttachmentMime(bytes: Uint8Array): PaymentAttachmentMime | null {
  if (bytes.length >= 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) {
    return "application/pdf";
  }
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

export function sanitizeAttachmentFileName(name: string | null | undefined, mime: PaymentAttachmentMime): string {
  const ext = mime === "application/pdf" ? "pdf" : mime === "image/png" ? "png" : mime === "image/webp" ? "webp" : "jpg";
  const base = String(name || "")
    .replace(/\.[A-Za-z0-9]{1,5}$/, "")
    .replace(/[^\p{L}\p{N}_-]+/gu, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 60);
  return `${base || "payment-proof"}.${ext}`;
}

// ---------------------------------------------------------------------------
// OCR text → payment field suggestions
// ---------------------------------------------------------------------------
export interface PaymentFieldSuggestions {
  reference?: string;
  sender?: string;
  amount?: number;
  currency?: "YER" | "USD" | "SAR";
  /** ISO yyyy-mm-dd */
  date?: string;
}

const ARABIC_INDIC = "٠١٢٣٤٥٦٧٨٩";
const EXT_ARABIC_INDIC = "۰۱۲۳۴۵۶۷۸۹";

export function normalizeOcrText(raw: string): string {
  return String(raw || "")
    .replace(/[٠-٩]/g, (d) => String(ARABIC_INDIC.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String(EXT_ARABIC_INDIC.indexOf(d)))
    .replace(/[٫]/g, ".")
    .replace(/[٬،]/g, ",")
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/\r/g, "")
    .replace(/[ \t]+/g, " ");
}

function currencyFromToken(token: string | undefined): PaymentFieldSuggestions["currency"] {
  const t = String(token || "").toLowerCase().replace(/\s+/g, "");
  if (!t) return undefined;
  if (t.includes("usd") || t.includes("$") || t.includes("دولار")) return "USD";
  if (t.includes("sar") || t.includes("سعودي") || t === "ر.س" || t === "رس") return "SAR";
  if (t.includes("yer") || t.includes("يمني") || t === "ر.ي" || t === "ري") return "YER";
  return undefined;
}

function validIsoDate(y: number, m: number, d: number): string | undefined {
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return undefined;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return undefined;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

const REF_LABEL =
  "(?:رقم\\s*(?:المرجع|مرجع|الحوالة|الحواله|العملية|العمليه|الإشعار|الاشعار|التحويل)|مرجع\\s*التحويل|المرجع|Ref(?:erence)?(?:\\s*(?:No\\.?|Number|#|ID))?|Transaction\\s*(?:ID|No\\.?|Number)|Txn\\s*(?:ID|No\\.?)|Trx\\s*(?:ID|No\\.?)?|Operation\\s*(?:No\\.?|ID))";
const SENDER_LABEL =
  "(?:اسم\\s*(?:المحوّل|المحول|المرسل|المودع|الدافع|المحول\\s*منه)|المحوّل|المحول|المرسل|المودع|الدافع|From|Sender|Payer|Remitter|Sender\\s*Name)";
const AMOUNT_LABEL = "(?:المبلغ(?:\\s*المحول)?|مبلغ|الإجمالي|الاجمالي|Amount|Total(?:\\s*Amount)?)";

/** Best-effort, conservative extraction; every field is optional and meant to be user-editable. */
export function extractPaymentFields(rawText: string): PaymentFieldSuggestions {
  const text = normalizeOcrText(rawText);
  const out: PaymentFieldSuggestions = {};
  if (!text.trim()) return out;

  const ref = text.match(new RegExp(`${REF_LABEL}\\s*[:：#\\-]?\\s*([A-Za-z0-9][A-Za-z0-9\\-_/]{3,39})`, "i"));
  if (ref) out.reference = ref[1];

  const sender = text.match(new RegExp(`${SENDER_LABEL}\\s*[:：\\-]\\s*([^\\n]{2,70})`, "i"));
  if (sender) {
    const cleaned = sender[1].replace(/\s{2,}.*$/, "").replace(/[\d,.]+\s*$/, "").trim();
    if (cleaned.length >= 2) out.sender = cleaned.slice(0, 70);
  }

  const amt = text.match(
    new RegExp(
      `${AMOUNT_LABEL}\\s*[:：]?\\s*(YER|USD|SAR|\\$|ر\\.?\\s?[يس]\\.?|ريال(?:\\s*(?:يمني|سعودي))?|دولار)?\\s*([0-9][0-9,]*(?:\\.[0-9]{1,3})?)\\s*(YER|USD|SAR|\\$|ريال\\s*يمني|ريال\\s*سعودي|ريال|دولار)?`,
      "i"
    )
  );
  if (amt) {
    const n = Number(amt[2].replace(/,/g, ""));
    if (Number.isFinite(n) && n > 0) {
      out.amount = n;
      const cur = currencyFromToken(amt[1]) || currencyFromToken(amt[3]);
      if (cur) out.currency = cur;
    }
  }

  const iso = text.match(/\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b/);
  if (iso) {
    out.date = validIsoDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  }
  if (!out.date) {
    const dmy = text.match(/\b(\d{1,2})[-/.](\d{1,2})[-/.](20\d{2})\b/);
    if (dmy) out.date = validIsoDate(Number(dmy[3]), Number(dmy[2]), Number(dmy[1]));
  }
  if (!out.date) delete out.date;
  return out;
}

export interface FormSuggestionResult<T extends Record<string, string>> {
  values: T;
  /** Keys that were filled from OCR. */
  applied: Array<keyof T>;
}

/**
 * Applies OCR suggestions to form values WITHOUT overwriting any field the user edited.
 * `mapping` maps suggestion keys to form field names; non-listed suggestions are ignored.
 */
export function applySuggestionsToForm<T extends Record<string, string>>(
  values: T,
  userEdited: ReadonlySet<string>,
  suggestions: PaymentFieldSuggestions,
  mapping: Partial<Record<keyof PaymentFieldSuggestions, keyof T & string>>
): FormSuggestionResult<T> {
  const next = { ...values };
  const applied: Array<keyof T> = [];
  for (const [sugKey, field] of Object.entries(mapping) as Array<[keyof PaymentFieldSuggestions, keyof T & string]>) {
    const v = suggestions[sugKey];
    if (v === undefined || v === null || v === "") continue;
    if (userEdited.has(field)) continue;
    next[field] = String(v) as T[keyof T & string];
    applied.push(field);
  }
  return { values: next, applied };
}

// ---------------------------------------------------------------------------
// Scan cleanup math (pure; used by the browser canvas helper and unit-tested in Node)
// ---------------------------------------------------------------------------
export function lumaOf(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

/** Returns [lo, hi] luma percentiles used to stretch contrast (ignores extreme outliers). */
export function contrastBounds(luma: ArrayLike<number>, lowPct = 0.02, highPct = 0.98): [number, number] {
  const hist = new Uint32Array(256);
  for (let i = 0; i < luma.length; i++) hist[Math.max(0, Math.min(255, Math.round(luma[i])))]++;
  const total = luma.length;
  let acc = 0;
  let lo = 0;
  let hi = 255;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= total * lowPct) { lo = v; break; }
  }
  acc = 0;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= total * highPct) { hi = v; break; }
  }
  if (hi - lo < 16) return [0, 255];
  return [lo, hi];
}

export function stretchValue(v: number, lo: number, hi: number): number {
  return Math.max(0, Math.min(255, Math.round(((v - lo) / (hi - lo)) * 255)));
}

/**
 * Finds the content box (document on a plain background) from a luma plane. Returns null when the
 * detected box is implausible (too small or already ≈ the full frame) so no crop is applied.
 */
export function findContentBox(
  luma: ArrayLike<number>,
  width: number,
  height: number
): { x: number; y: number; w: number; h: number } | null {
  if (width < 8 || height < 8) return null;
  // Background = median of border pixels.
  const border: number[] = [];
  for (let x = 0; x < width; x += 2) { border.push(luma[x], luma[(height - 1) * width + x]); }
  for (let y = 0; y < height; y += 2) { border.push(luma[y * width], luma[y * width + width - 1]); }
  border.sort((a, b) => a - b);
  const bg = border[Math.floor(border.length / 2)];
  const thr = 28;
  let minX = width, minY = height, maxX = -1, maxY = -1;
  const rowHits = new Uint32Array(height);
  const colHits = new Uint32Array(width);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (Math.abs(luma[y * width + x] - bg) > thr) { rowHits[y]++; colHits[x]++; }
    }
  }
  const minRow = Math.max(2, Math.floor(width * 0.01));
  const minCol = Math.max(2, Math.floor(height * 0.01));
  for (let y = 0; y < height; y++) if (rowHits[y] >= minRow) { minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
  for (let x = 0; x < width; x++) if (colHits[x] >= minCol) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); }
  if (maxX < 0 || maxY < 0) return null;
  const padX = Math.round(width * 0.02);
  const padY = Math.round(height * 0.02);
  const x = Math.max(0, minX - padX);
  const y = Math.max(0, minY - padY);
  const w = Math.min(width - x, maxX - minX + 1 + padX * 2);
  const h = Math.min(height - y, maxY - minY + 1 + padY * 2);
  const area = (w * h) / (width * height);
  if (area < 0.25 || area > 0.96) return null;
  return { x, y, w, h };
}
