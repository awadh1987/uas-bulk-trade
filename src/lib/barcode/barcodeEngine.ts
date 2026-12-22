/**
 * Universal Enterprise Barcode, Symbology, GS1 & Zero-Network SVG Engine
 * ---------------------------------------------------------------------------
 * Supports CODE128, EAN13, EAN8, UPCA, ITF14, GS1-128, and QR with strict
 * check-digit validation/generation, GS1 AI parsing, scan debouncing,
 * multi-tier / alias disambiguation, and 100% offline SVG rendering.
 */
import { normalizeArabicDigits } from "@/lib/multiUnitInventoryEngine";

export const BARCODE_SYMBOLOGIES = [
  "CODE128",
  "EAN13",
  "EAN8",
  "UPCA",
  "ITF14",
  "GS1-128",
  "QR",
] as const;

export type BarcodeSymbology = (typeof BARCODE_SYMBOLOGIES)[number];

export const BARCODE_ALIAS_TYPES = [
  "SUPPLIER",
  "LEGACY",
  "PACK",
  "RECODED",
] as const;

export type BarcodeAliasType = (typeof BARCODE_ALIAS_TYPES)[number];

export function normalizeSymbology(raw: unknown, fallback: BarcodeSymbology = "CODE128"): BarcodeSymbology {
  const s = String(raw ?? "")
    .trim()
    .toUpperCase()
    .replace(/[\s_]+/g, "-");
  if (s === "EAN-13" || s === "EAN13") return "EAN13";
  if (s === "EAN-8" || s === "EAN8") return "EAN8";
  if (s === "UPC-A" || s === "UPCA" || s === "UPC") return "UPCA";
  if (s === "ITF-14" || s === "ITF14" || s === "GTIN-14" || s === "GTIN14") return "ITF14";
  if (s === "GS1-128" || s === "GS1128" || s === "EAN128" || s === "UCC-128") return "GS1-128";
  if (s === "QR" || s === "QRCODE" || s === "QR-CODE") return "QR";
  if (s === "CODE128" || s === "CODE-128" || s === "C128") return "CODE128";
  return fallback;
}

export function normalizeAliasType(raw: unknown, fallback: BarcodeAliasType = "LEGACY"): BarcodeAliasType {
  const s = String(raw ?? "").trim().toUpperCase();
  if (s === "SUPPLIER" || s === "LEGACY" || s === "PACK" || s === "RECODED") {
    return s;
  }
  return fallback;
}

export interface ScanAffixConfig {
  prefix?: string;
  suffix?: string;
  stripAimIdentifier?: boolean;
}

export function stripScanAffixes(raw: string, config?: ScanAffixConfig): {
  cleaned: string;
  aimIdentifier: string | null;
} {
  let s = normalizeArabicDigits(String(raw ?? ""))
    .replace(/[\r\n\t]+/g, "")
    .trim();
  let aimIdentifier: string | null = null;

  if (config?.prefix && s.startsWith(config.prefix)) {
    s = s.slice(config.prefix.length);
  }
  if (config?.suffix && s.endsWith(config.suffix)) {
    s = s.slice(0, s.length - config.suffix.length);
  }

  if (config?.stripAimIdentifier !== false) {
    const aimMatch = s.match(/^(\][A-Za-z][0-9])(.*)$/);
    if (aimMatch) {
      aimIdentifier = aimMatch[1];
      s = aimMatch[2];
    }
  }

  return { cleaned: s.trim(), aimIdentifier };
}

/**
 * Standard GS1 Mod-10 check digit used by EAN-13, EAN-8, UPC-A, and ITF-14 / GTIN-14.
 * Weights alternate 3 and 1 starting from the rightmost data digit.
 */
export function computeGs1Mod10CheckDigit(dataDigits: string): number {
  const clean = normalizeArabicDigits(String(dataDigits ?? "")).replace(/\D/g, "");
  let sum = 0;
  for (let i = clean.length - 1, pos = 0; i >= 0; i--, pos++) {
    const d = clean.charCodeAt(i) - 48;
    sum += d * (pos % 2 === 0 ? 3 : 1);
  }
  return (10 - (sum % 10)) % 10;
}

export function verifyGs1Mod10(fullDigits: string): {
  valid: boolean;
  expectedCheckDigit: number;
  actualCheckDigit: number;
} {
  const clean = normalizeArabicDigits(String(fullDigits ?? "")).replace(/\D/g, "");
  if (clean.length < 2) {
    return { valid: false, expectedCheckDigit: -1, actualCheckDigit: -1 };
  }
  const body = clean.slice(0, -1);
  const actualCheckDigit = clean.charCodeAt(clean.length - 1) - 48;
  const expectedCheckDigit = computeGs1Mod10CheckDigit(body);
  return {
    valid: actualCheckDigit === expectedCheckDigit,
    expectedCheckDigit,
    actualCheckDigit,
  };
}

export interface ParsedGs1Data {
  isGs1: boolean;
  raw: string;
  gtin14: string | null;
  ean13: string | null;
  batchCode: string | null;
  expiresAt: string | null;
  manufacturedAt: string | null;
  serialNumber: string | null;
  quantity: number | null;
  netWeightKg: number | null;
  ais: Record<string, string>;
}

function parseGs1YyMmDd(yymmdd: string, endOfMonthOnZeroDay: boolean): string | null {
  if (!/^\d{6}$/.test(yymmdd)) return null;
  const yy = Number(yymmdd.slice(0, 2));
  const mm = Number(yymmdd.slice(2, 4));
  let dd = Number(yymmdd.slice(4, 6));
  if (mm < 1 || mm > 12) return null;
  const year = yy >= 70 ? 1900 + yy : 2000 + yy;
  if (dd === 0) {
    dd = endOfMonthOnZeroDay ? new Date(Date.UTC(year, mm, 0)).getUTCDate() : 1;
  }
  const dt = new Date(Date.UTC(year, mm - 1, dd));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== mm - 1 || dt.getUTCDate() !== dd) {
    return null;
  }
  return `${String(year).padStart(4, "0")}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`;
}

/**
 * Parses GS1-128 barcodes in either human-readable parenthesized format `(01)...(10)...(17)...`
 * or raw FNC1 (`\x1D` / `]C1`) format.
 */
export function parseGs1Barcode(rawInput: string): ParsedGs1Data {
  const { cleaned, aimIdentifier } = stripScanAffixes(rawInput, { stripAimIdentifier: true });
  const ais: Record<string, string> = {};
  let isGs1 = aimIdentifier === "]C1" || aimIdentifier === "]d2";

  if (/\(\d{2,4}\)/.test(cleaned)) {
    isGs1 = true;
    const regex = /\((\d{2,4})\)([^()]*)/g;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(cleaned)) !== null) {
      const ai = m[1];
      const val = m[2].replace(/\x1d/g, "").trim();
      if (ai && val) ais[ai] = val;
    }
  } else if (
    isGs1 ||
    cleaned.includes("\x1d") ||
    (/^01\d{14}/.test(cleaned) && cleaned.length > 16)
  ) {
    isGs1 = true;
    const gs = "\x1d";
    let idx = 0;
    const fixedLenAis: Record<string, number> = {
      "00": 18,
      "01": 14,
      "02": 14,
      "11": 6,
      "13": 6,
      "15": 6,
      "17": 6,
    };
    while (idx < cleaned.length) {
      if (cleaned[idx] === gs) {
        idx += 1;
        continue;
      }
      const ai2 = cleaned.slice(idx, idx + 2);
      const ai4 = cleaned.slice(idx, idx + 4);
      if (fixedLenAis[ai2] !== undefined) {
        const len = fixedLenAis[ai2];
        ais[ai2] = cleaned.slice(idx + 2, idx + 2 + len);
        idx += 2 + len;
      } else if (/^310[0-9]$/.test(ai4)) {
        ais[ai4] = cleaned.slice(idx + 4, idx + 10);
        idx += 10;
      } else if (ai2 === "10" || ai2 === "21" || ai2 === "30" || ai2 === "37") {
        const nextGs = cleaned.indexOf(gs, idx + 2);
        const end = nextGs === -1 ? cleaned.length : nextGs;
        ais[ai2] = cleaned.slice(idx + 2, end);
        idx = nextGs === -1 ? cleaned.length : nextGs + 1;
      } else {
        break;
      }
    }
  }

  const gtin14 = ais["01"] && /^\d{14}$/.test(ais["01"]) ? ais["01"] : ais["02"] && /^\d{14}$/.test(ais["02"]) ? ais["02"] : null;
  const ean13 = gtin14 && gtin14.startsWith("0") ? gtin14.slice(1) : null;
  const batchCode = ais["10"] || null;
  const expiresAt = ais["17"] ? parseGs1YyMmDd(ais["17"], true) : null;
  const manufacturedAt = ais["11"] ? parseGs1YyMmDd(ais["11"], false) : null;
  const serialNumber = ais["21"] || null;
  const qtyRaw = ais["37"] || ais["30"] || null;
  const quantity = qtyRaw && /^\d+$/.test(qtyRaw) ? Number(qtyRaw) : null;

  let netWeightKg: number | null = null;
  for (const [k, v] of Object.entries(ais)) {
    if (/^310[0-9]$/.test(k) && /^\d{6}$/.test(v)) {
      const decimals = Number(k[3]);
      netWeightKg = Number(v) / Math.pow(10, decimals);
      break;
    }
  }

  return {
    isGs1: isGs1 && Object.keys(ais).length > 0,
    raw: cleaned,
    gtin14,
    ean13,
    batchCode,
    expiresAt,
    manufacturedAt,
    serialNumber,
    quantity,
    netWeightKg,
    ais,
  };
}

export interface BarcodeValidationResult {
  valid: boolean;
  normalized: string;
  detectedSymbology: BarcodeSymbology;
  expectedCheckDigit?: number;
  actualCheckDigit?: number;
  gs1?: ParsedGs1Data;
  errorCode?: string;
  errorMessageAr?: string;
  errorMessageEn?: string;
}

export function detectBarcodeSymbology(raw: string): BarcodeSymbology {
  const { cleaned, aimIdentifier } = stripScanAffixes(raw);
  if (aimIdentifier === "]Q1" || aimIdentifier === "]Q3" || cleaned.startsWith("UAS|") || /^https?:\/\//i.test(cleaned)) {
    return "QR";
  }
  const gs1 = parseGs1Barcode(raw);
  if (gs1.isGs1) return "GS1-128";
  if (/^\d{8}$/.test(cleaned)) return "EAN8";
  if (/^\d{12}$/.test(cleaned)) return "UPCA";
  if (/^\d{13}$/.test(cleaned)) return "EAN13";
  if (/^\d{14}$/.test(cleaned)) return "ITF14";
  if (cleaned.length > 48 || /[^\x20-\x7e]/.test(cleaned)) return "QR";
  return "CODE128";
}

export function validateBarcode(
  raw: string,
  expectedSymbology?: BarcodeSymbology
): BarcodeValidationResult {
  const { cleaned } = stripScanAffixes(raw);
  if (!cleaned) {
    return {
      valid: false,
      normalized: "",
      detectedSymbology: expectedSymbology || "CODE128",
      errorCode: "EMPTY_BARCODE",
      errorMessageAr: "قيمة الباركود فارغة.",
      errorMessageEn: "Barcode value is empty.",
    };
  }

  const symbology = expectedSymbology || detectBarcodeSymbology(raw);

  if (symbology === "EAN13") {
    if (!/^\d{13}$/.test(cleaned)) {
      return {
        valid: false,
        normalized: cleaned,
        detectedSymbology: "EAN13",
        errorCode: "INVALID_EAN13_LENGTH",
        errorMessageAr: "باركود EAN-13 يجب أن يتكون من 13 رقماً بالضبط.",
        errorMessageEn: "EAN-13 must contain exactly 13 digits.",
      };
    }
    const chk = verifyGs1Mod10(cleaned);
    if (!chk.valid) {
      return {
        valid: false,
        normalized: cleaned,
        detectedSymbology: "EAN13",
        expectedCheckDigit: chk.expectedCheckDigit,
        actualCheckDigit: chk.actualCheckDigit,
        errorCode: "INVALID_CHECK_DIGIT",
        errorMessageAr: `رقم التحقق لـ EAN-13 غير صحيح (المتوقع ${chk.expectedCheckDigit} بدلاً من ${chk.actualCheckDigit}).`,
        errorMessageEn: `Invalid EAN-13 check digit (expected ${chk.expectedCheckDigit}, got ${chk.actualCheckDigit}).`,
      };
    }
    return {
      valid: true,
      normalized: cleaned,
      detectedSymbology: "EAN13",
      expectedCheckDigit: chk.expectedCheckDigit,
      actualCheckDigit: chk.actualCheckDigit,
    };
  }

  if (symbology === "EAN8") {
    if (!/^\d{8}$/.test(cleaned)) {
      return {
        valid: false,
        normalized: cleaned,
        detectedSymbology: "EAN8",
        errorCode: "INVALID_EAN8_LENGTH",
        errorMessageAr: "باركود EAN-8 يجب أن يتكون من 8 أرقام بالضبط.",
        errorMessageEn: "EAN-8 must contain exactly 8 digits.",
      };
    }
    const chk = verifyGs1Mod10(cleaned);
    if (!chk.valid) {
      return {
        valid: false,
        normalized: cleaned,
        detectedSymbology: "EAN8",
        expectedCheckDigit: chk.expectedCheckDigit,
        actualCheckDigit: chk.actualCheckDigit,
        errorCode: "INVALID_CHECK_DIGIT",
        errorMessageAr: `رقم التحقق لـ EAN-8 غير صحيح (المتوقع ${chk.expectedCheckDigit} بدلاً من ${chk.actualCheckDigit}).`,
        errorMessageEn: `Invalid EAN-8 check digit (expected ${chk.expectedCheckDigit}, got ${chk.actualCheckDigit}).`,
      };
    }
    return {
      valid: true,
      normalized: cleaned,
      detectedSymbology: "EAN8",
      expectedCheckDigit: chk.expectedCheckDigit,
      actualCheckDigit: chk.actualCheckDigit,
    };
  }

  if (symbology === "UPCA") {
    if (!/^\d{12}$/.test(cleaned)) {
      return {
        valid: false,
        normalized: cleaned,
        detectedSymbology: "UPCA",
        errorCode: "INVALID_UPCA_LENGTH",
        errorMessageAr: "باركود UPC-A يجب أن يتكون من 12 رقماً بالضبط.",
        errorMessageEn: "UPC-A must contain exactly 12 digits.",
      };
    }
    const chk = verifyGs1Mod10(cleaned);
    if (!chk.valid) {
      return {
        valid: false,
        normalized: cleaned,
        detectedSymbology: "UPCA",
        expectedCheckDigit: chk.expectedCheckDigit,
        actualCheckDigit: chk.actualCheckDigit,
        errorCode: "INVALID_CHECK_DIGIT",
        errorMessageAr: `رقم التحقق لـ UPC-A غير صحيح (المتوقع ${chk.expectedCheckDigit} بدلاً من ${chk.actualCheckDigit}).`,
        errorMessageEn: `Invalid UPC-A check digit (expected ${chk.expectedCheckDigit}, got ${chk.actualCheckDigit}).`,
      };
    }
    return {
      valid: true,
      normalized: cleaned,
      detectedSymbology: "UPCA",
      expectedCheckDigit: chk.expectedCheckDigit,
      actualCheckDigit: chk.actualCheckDigit,
    };
  }

  if (symbology === "ITF14") {
    if (!/^\d{14}$/.test(cleaned)) {
      return {
        valid: false,
        normalized: cleaned,
        detectedSymbology: "ITF14",
        errorCode: "INVALID_ITF14_LENGTH",
        errorMessageAr: "باركود ITF-14 (الكراتين) يجب أن يتكون من 14 رقماً بالضبط.",
        errorMessageEn: "ITF-14 must contain exactly 14 digits.",
      };
    }
    const chk = verifyGs1Mod10(cleaned);
    if (!chk.valid) {
      return {
        valid: false,
        normalized: cleaned,
        detectedSymbology: "ITF14",
        expectedCheckDigit: chk.expectedCheckDigit,
        actualCheckDigit: chk.actualCheckDigit,
        errorCode: "INVALID_CHECK_DIGIT",
        errorMessageAr: `رقم التحقق لـ ITF-14 غير صحيح (المتوقع ${chk.expectedCheckDigit} بدلاً من ${chk.actualCheckDigit}).`,
        errorMessageEn: `Invalid ITF-14 check digit (expected ${chk.expectedCheckDigit}, got ${chk.actualCheckDigit}).`,
      };
    }
    return {
      valid: true,
      normalized: cleaned,
      detectedSymbology: "ITF14",
      expectedCheckDigit: chk.expectedCheckDigit,
      actualCheckDigit: chk.actualCheckDigit,
    };
  }

  if (symbology === "GS1-128") {
    const gs1 = parseGs1Barcode(raw);
    if (!gs1.isGs1) {
      return {
        valid: false,
        normalized: cleaned,
        detectedSymbology: "GS1-128",
        errorCode: "INVALID_GS1_STRUCTURE",
        errorMessageAr: "صيغة GS1-128 غير صالحة — يجب أن تحتوي على معرفات تطبيق GS1 مثل (01) أو (10) أو (17).",
        errorMessageEn: "Invalid GS1-128 structure — expected GS1 Application Identifiers such as (01), (10), or (17).",
      };
    }
    if (gs1.gtin14) {
      const chk = verifyGs1Mod10(gs1.gtin14);
      if (!chk.valid) {
        return {
          valid: false,
          normalized: cleaned,
          detectedSymbology: "GS1-128",
          expectedCheckDigit: chk.expectedCheckDigit,
          actualCheckDigit: chk.actualCheckDigit,
          gs1,
          errorCode: "INVALID_GS1_GTIN_CHECK_DIGIT",
          errorMessageAr: `رقم تحقق GTIN-14 داخل GS1-128 غير صحيح (المتوقع ${chk.expectedCheckDigit}).`,
          errorMessageEn: `Invalid GS1-128 GTIN-14 check digit (expected ${chk.expectedCheckDigit}).`,
        };
      }
      return {
        valid: true,
        normalized: cleaned,
        detectedSymbology: "GS1-128",
        expectedCheckDigit: chk.expectedCheckDigit,
        actualCheckDigit: chk.actualCheckDigit,
        gs1,
      };
    }
    return {
      valid: true,
      normalized: cleaned,
      detectedSymbology: "GS1-128",
      gs1,
    };
  }

  if (symbology === "QR") {
    const byteLen = new TextEncoder().encode(cleaned).length;
    if (byteLen > 1024) {
      return {
        valid: false,
        normalized: cleaned,
        detectedSymbology: "QR",
        errorCode: "QR_PAYLOAD_TOO_LARGE",
        errorMessageAr: "محتوى رمز QR يتجاوز الحد المسموح (1024 بايت).",
        errorMessageEn: "QR payload exceeds 1024 bytes.",
      };
    }
    return { valid: true, normalized: cleaned, detectedSymbology: "QR" };
  }

  // CODE128: printable ASCII 32..126, 1..64 chars
  const upper = cleaned.toUpperCase();
  if (upper.length > 64 || /[^\x20-\x7e]/.test(upper)) {
    return {
      valid: false,
      normalized: upper,
      detectedSymbology: "CODE128",
      errorCode: "INVALID_CODE128_CHARS",
      errorMessageAr: "باركود CODE128 يقبل أحرف ASCII القياسية فقط (حتى 64 حرفاً).",
      errorMessageEn: "CODE128 supports printable ASCII characters only (max 64 chars).",
    };
  }
  return { valid: true, normalized: upper, detectedSymbology: "CODE128" };
}

function deterministicNumericHash(seed: string, length: number): string {
  let h1 = 2166136261 >>> 0;
  let h2 = 0x9e3779b9 >>> 0;
  for (let i = 0; i < seed.length; i++) {
    const ch = seed.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 16777619) >>> 0;
    h2 = Math.imul(h2 ^ (ch + i * 17), 2246822519) >>> 0;
  }
  const combined = `${String(h1).padStart(10, "0")}${String(h2).padStart(10, "0")}`;
  let out = "";
  for (let i = 0; i < length; i++) {
    out += combined[i % combined.length];
  }
  return out;
}

export interface GenerateBarcodeOptions {
  symbology: BarcodeSymbology;
  prefix?: string;
  seed?: string;
  tenantSlug?: string;
  sku?: string;
  tierCode?: string;
  packagingIndicator?: number;
  batchCode?: string;
  expiresAt?: string;
}

/**
 * Generates a strictly check-digit-valid barcode value for the requested symbology.
 */
export function generateBarcodeValue(opts: GenerateBarcodeOptions): string {
  const seedBase =
    opts.seed ||
    `${opts.tenantSlug || "default"}|${opts.sku || ""}|${opts.tierCode || ""}|${Date.now()}|${Math.random().toString(36).slice(2, 8)}`;

  switch (opts.symbology) {
    case "EAN13": {
      const pfx = normalizeArabicDigits(opts.prefix || "290").replace(/\D/g, "").slice(0, 6) || "290";
      const bodyLen = 12 - pfx.length;
      const body = `${pfx}${deterministicNumericHash(seedBase, Math.max(0, bodyLen))}`.slice(0, 12);
      const check = computeGs1Mod10CheckDigit(body);
      return `${body}${check}`;
    }
    case "EAN8": {
      const pfx = normalizeArabicDigits(opts.prefix || "20").replace(/\D/g, "").slice(0, 4) || "20";
      const bodyLen = 7 - pfx.length;
      const body = `${pfx}${deterministicNumericHash(seedBase, Math.max(0, bodyLen))}`.slice(0, 7);
      const check = computeGs1Mod10CheckDigit(body);
      return `${body}${check}`;
    }
    case "UPCA": {
      const pfx = normalizeArabicDigits(opts.prefix || "4").replace(/\D/g, "").slice(0, 4) || "4";
      const bodyLen = 11 - pfx.length;
      const body = `${pfx}${deterministicNumericHash(seedBase, Math.max(0, bodyLen))}`.slice(0, 11);
      const check = computeGs1Mod10CheckDigit(body);
      return `${body}${check}`;
    }
    case "ITF14": {
      const ind = Math.min(8, Math.max(1, Math.floor(opts.packagingIndicator ?? 1)));
      const pfx = normalizeArabicDigits(opts.prefix || "290").replace(/\D/g, "").slice(0, 6) || "290";
      const bodyLen = 12 - pfx.length;
      const body13 = `${ind}${pfx}${deterministicNumericHash(seedBase, Math.max(0, bodyLen))}`.slice(0, 13);
      const check = computeGs1Mod10CheckDigit(body13);
      return `${body13}${check}`;
    }
    case "GS1-128": {
      const gtin14 = generateBarcodeValue({ ...opts, symbology: "ITF14" });
      const parts = [`(01)${gtin14}`];
      if (opts.expiresAt && /^\d{4}-\d{2}-\d{2}$/.test(opts.expiresAt)) {
        const yymmdd = `${opts.expiresAt.slice(2, 4)}${opts.expiresAt.slice(5, 7)}${opts.expiresAt.slice(8, 10)}`;
        parts.push(`(17)${yymmdd}`);
      }
      if (opts.batchCode && opts.batchCode.trim()) {
        parts.push(`(10)${opts.batchCode.trim().replace(/[^A-Za-z0-9_-]/g, "").slice(0, 20)}`);
      }
      return parts.join("");
    }
    case "QR": {
      const parts = [
        "UAS",
        `T:${(opts.tenantSlug || "default").slice(0, 16)}`,
        `SKU:${(opts.sku || deterministicNumericHash(seedBase, 8)).slice(0, 24)}`,
      ];
      if (opts.tierCode) parts.push(`U:${opts.tierCode.slice(0, 12)}`);
      if (opts.batchCode) parts.push(`LOT:${opts.batchCode.slice(0, 16)}`);
      if (opts.expiresAt) parts.push(`EXP:${opts.expiresAt.slice(0, 10)}`);
      return parts.join("|");
    }
    case "CODE128":
    default: {
      const cleanSku = (opts.sku || "")
        .toUpperCase()
        .replace(/[^A-Z0-9-]/g, "")
        .slice(0, 16);
      const cleanTier = (opts.tierCode || "")
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, "")
        .slice(0, 6);
      const suffix = deterministicNumericHash(seedBase, 6);
      const pfx = (opts.prefix || "TY").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 4) || "TY";
      return [pfx, cleanSku || suffix, cleanTier, cleanSku ? suffix.slice(0, 4) : ""]
        .filter(Boolean)
        .join("-")
        .slice(0, 32);
    }
  }
}

/**
 * Creates a scan debouncer that suppresses duplicate reads of the exact same code within `windowMs`.
 */
export function createScanDebouncer(options?: { windowMs?: number; minLength?: number }) {
  const windowMs = Math.max(100, options?.windowMs ?? 1200);
  const minLength = Math.max(1, options?.minLength ?? 3);
  let lastCode = "";
  let lastAt = 0;

  return {
    accept(rawCode: string, nowMs = Date.now()): { accepted: boolean; code: string; reason?: "TOO_SHORT" | "DEBOUNCED" } {
      const { cleaned } = stripScanAffixes(rawCode);
      if (cleaned.length < minLength) {
        return { accepted: false, code: cleaned, reason: "TOO_SHORT" };
      }
      if (cleaned === lastCode && nowMs - lastAt < windowMs) {
        return { accepted: false, code: cleaned, reason: "DEBOUNCED" };
      }
      lastCode = cleaned;
      lastAt = nowMs;
      return { accepted: true, code: cleaned };
    },
    reset() {
      lastCode = "";
      lastAt = 0;
    },
  };
}

// ---------------------------------------------------------------------------
// Multi-Match Disambiguation Engine
// ---------------------------------------------------------------------------

export type BarcodeMatchSource =
  | "ITEM_PRIMARY"
  | "UNIT_TIER"
  | "VARIANT"
  | "ALIAS"
  | "SKU_FALLBACK";

export interface BarcodeResolutionCandidate {
  matchSource: BarcodeMatchSource;
  matchedBarcode: string;
  aliasId?: string | null;
  aliasType?: BarcodeAliasType | null;
  itemId: string;
  sku: string;
  nameAr: string;
  nameEn: string;
  conversionId?: string | null;
  unitId: string;
  unitCode: string;
  unitLabel: string;
  multiplierToBase: number;
  variantId?: string | null;
  variantSku?: string | null;
  variantTitleAr?: string | null;
  bulkUnitPrice?: number | null;
  partialUnitPrice?: number | null;
  wholesalePrice?: number | null;
  retailPrice?: number | null;
  /** Internal cost fields — MUST be omitted when `includeCost === false` (e.g. client portal) */
  purchasePrice?: number;
  avgUnitCostBase?: number;
  availableBaseQty: number;
  onHandBaseQty: number;
  reservedBaseQty: number;
  outboundStagedBaseQty: number;
  locationPath?: string | null;
  whZone?: string | null;
  zoneLocation?: string | null;
  zoneBin?: string | null;
  fefoLotHint?: {
    lotId: string;
    lotNumber: string;
    batchCode: string | null;
    expiresAt: string | null;
    expiryStatus: string;
    daysRemaining: number | null;
    currentQuantity: number;
    locationPath: string | null;
  } | null;
}

export interface BarcodeResolutionResult {
  rawInput: string;
  normalizedCode: string;
  detectedSymbology: BarcodeSymbology;
  gs1: ParsedGs1Data;
  matchKind: "EXACT_SINGLE" | "AMBIGUOUS" | "NOT_FOUND";
  needsDisambiguation: boolean;
  primaryMatch: BarcodeResolutionCandidate | null;
  matches: BarcodeResolutionCandidate[];
}

const MATCH_SOURCE_PRIORITY: Record<BarcodeMatchSource, number> = {
  UNIT_TIER: 1,
  VARIANT: 2,
  ITEM_PRIMARY: 3,
  ALIAS: 4,
  SKU_FALLBACK: 5,
};

/**
 * Ranks and deduplicates barcode matches across primary item codes, packaging tiers,
 * variants, and alias history, flagging ambiguity when multiple distinct item/tier targets match.
 */
export function resolveBarcodeCandidates(
  rawInput: string,
  candidates: BarcodeResolutionCandidate[]
): BarcodeResolutionResult {
  const { cleaned } = stripScanAffixes(rawInput);
  const gs1 = parseGs1Barcode(rawInput);
  const detectedSymbology = detectBarcodeSymbology(rawInput);

  // Deduplicate by (itemId, conversionId, variantId), preferring highest priority source
  const sorted = [...candidates].sort((a, b) => {
    const pDiff = MATCH_SOURCE_PRIORITY[a.matchSource] - MATCH_SOURCE_PRIORITY[b.matchSource];
    if (pDiff !== 0) return pDiff;
    if (b.multiplierToBase !== a.multiplierToBase) return b.multiplierToBase - a.multiplierToBase;
    return a.sku.localeCompare(b.sku);
  });

  const unique: BarcodeResolutionCandidate[] = [];
  const seenKeys = new Set<string>();
  for (const c of sorted) {
    const key = `${c.itemId}|${c.conversionId || ""}|${c.variantId || ""}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    unique.push(c);
  }

  if (unique.length === 0) {
    return {
      rawInput,
      normalizedCode: cleaned,
      detectedSymbology,
      gs1,
      matchKind: "NOT_FOUND",
      needsDisambiguation: false,
      primaryMatch: null,
      matches: [],
    };
  }

  // If a single exact primary/unit/variant match exists and only lower-priority aliases also exist for OTHER items,
  // still flag AMBIGUOUS whenever > 1 distinct candidate matches so operator chooses explicitly (`كرتون` vs `حبة`, `v1`–`v6`).
  const isAmbiguous = unique.length > 1;
  return {
    rawInput,
    normalizedCode: cleaned,
    detectedSymbology,
    gs1,
    matchKind: isAmbiguous ? "AMBIGUOUS" : "EXACT_SINGLE",
    needsDisambiguation: isAmbiguous,
    primaryMatch: unique[0],
    matches: unique,
  };
}

// ===========================================================================
// ZERO-NETWORK 1D & 2D SVG BARCODE RENDERING ENGINE
// ===========================================================================

// ISO/IEC 15417 Code 128 pattern table (indices 0..106)
const CODE128_PATTERNS: readonly string[] = [
  "212222","222122","222221","121223","121322","131222","122213","122312","132212","221213",
  "221312","231212","112232","122132","122231","113222","123122","123221","223211","221132",
  "221231","213212","223112","312131","311222","321122","321221","312212","322112","322211",
  "212123","212321","232121","111323","131123","131321","112313","132113","132311","211313",
  "231113","231311","112133","112331","132131","113123","113321","133121","313121","211331",
  "231131","213113","213311","213131","311123","311321","331121","312113","312311","332111",
  "314111","221411","431111","111224","111422","121124","121421","141122","141221","112214",
  "112412","122114","122411","142112","142211","241211","221114","413111","241112","134111",
  "111242","121142","121241","114212","124112","124211","411212","421112","421211","212141",
  "214121","412121","111143","111341","131141","114113","114311","411113","411311","113141",
  "114131","311141","411131","211412","211214","211232","2331112",
];

function patternsToBinaryBits(patterns: string[]): string {
  let bits = "";
  for (const p of patterns) {
    let isBar = true;
    for (let i = 0; i < p.length; i++) {
      const w = p.charCodeAt(i) - 48;
      bits += (isBar ? "1" : "0").repeat(w);
      isBar = !isBar;
    }
  }
  return bits;
}

export function encodeCode128Bits(rawValue: string, gs1Mode = false): string {
  // For GS1-128, strip parentheses around AIs and encode FNC1 (102) at start
  const value = gs1Mode
    ? rawValue.replace(/[()]/g, "").replace(/\x1d/g, "\x1d")
    : rawValue;

  const codes: number[] = [];
  const allDigits = /^\d+$/.test(value) && value.length >= 4 && value.length % 2 === 0;

  if (allDigits) {
    codes.push(105); // Start C
    if (gs1Mode) codes.push(102); // FNC1
    for (let i = 0; i < value.length; i += 2) {
      codes.push(Number(value.slice(i, i + 2)));
    }
  } else {
    codes.push(104); // Start B
    if (gs1Mode) codes.push(102); // FNC1
    for (let i = 0; i < value.length; i++) {
      const ch = value.charCodeAt(i);
      if (ch === 0x1d && gs1Mode) {
        codes.push(102); // FNC1 separator
      } else if (ch >= 32 && ch <= 126) {
        codes.push(ch - 32);
      } else {
        codes.push(0); // space fallback
      }
    }
  }

  // Mod-103 checksum
  let sum = codes[0];
  for (let i = 1; i < codes.length; i++) {
    sum += codes[i] * i;
  }
  codes.push(sum % 103);
  codes.push(106); // Stop

  return patternsToBinaryBits(codes.map((c) => CODE128_PATTERNS[c]));
}

// EAN / UPC encoding tables
const EAN_L = [
  "0001101","0011001","0010011","0111101","0100011",
  "0110001","0101111","0111011","0110111","0001011",
];
const EAN_G = [
  "0100111","0110011","0011011","0100001","0011101",
  "0111001","0000101","0010001","0001001","0010111",
];
const EAN_R = [
  "1110010","1100110","1101100","1000010","1011100",
  "1001110","1010000","1000100","1001000","1110100",
];
const EAN13_PARITY = [
  "LLLLLL","LLGLGG","LLGGLG","LLGGGL","LGLLGG",
  "LGGLLG","LGGGLL","LGLGLG","LGLGGL","LGGLGL",
];

export function encodeEan13Bits(digits: string): string {
  const clean = normalizeArabicDigits(digits).replace(/\D/g, "");
  const full = clean.length === 12 ? `${clean}${computeGs1Mod10CheckDigit(clean)}` : clean.padEnd(13, "0").slice(0, 13);
  const first = full.charCodeAt(0) - 48;
  const parity = EAN13_PARITY[first] || EAN13_PARITY[0];
  let bits = "101";
  for (let i = 1; i <= 6; i++) {
    const d = full.charCodeAt(i) - 48;
    bits += parity[i - 1] === "L" ? EAN_L[d] : EAN_G[d];
  }
  bits += "01010";
  for (let i = 7; i <= 12; i++) {
    const d = full.charCodeAt(i) - 48;
    bits += EAN_R[d];
  }
  bits += "101";
  return bits;
}

export function encodeEan8Bits(digits: string): string {
  const clean = normalizeArabicDigits(digits).replace(/\D/g, "");
  const full = clean.length === 7 ? `${clean}${computeGs1Mod10CheckDigit(clean)}` : clean.padEnd(8, "0").slice(0, 8);
  let bits = "101";
  for (let i = 0; i < 4; i++) bits += EAN_L[full.charCodeAt(i) - 48];
  bits += "01010";
  for (let i = 4; i < 8; i++) bits += EAN_R[full.charCodeAt(i) - 48];
  bits += "101";
  return bits;
}

export function encodeUpcaBits(digits: string): string {
  const clean = normalizeArabicDigits(digits).replace(/\D/g, "");
  const full = clean.length === 11 ? `${clean}${computeGs1Mod10CheckDigit(clean)}` : clean.padEnd(12, "0").slice(0, 12);
  let bits = "101";
  for (let i = 0; i < 6; i++) bits += EAN_L[full.charCodeAt(i) - 48];
  bits += "01010";
  for (let i = 6; i < 12; i++) bits += EAN_R[full.charCodeAt(i) - 48];
  bits += "101";
  return bits;
}

// ITF-14 (Interleaved 2 of 5): N=1 module, W=3 modules
const ITF_DIGIT_WEIGHTS = [
  "NNWWN","WNNNW","NWNNW","WWNNN","NNWNW",
  "WNWNN","NWWNN","NNNWW","WNNWN","NWNWN",
];

export function encodeItf14Bits(digits: string): string {
  const clean = normalizeArabicDigits(digits).replace(/\D/g, "");
  const full = clean.length === 13 ? `${clean}${computeGs1Mod10CheckDigit(clean)}` : clean.padEnd(14, "0").slice(0, 14);
  let bits = "1010"; // Start (N bar, N space, N bar, N space)
  for (let i = 0; i < 14; i += 2) {
    const barPat = ITF_DIGIT_WEIGHTS[full.charCodeAt(i) - 48];
    const spcPat = ITF_DIGIT_WEIGHTS[full.charCodeAt(i + 1) - 48];
    for (let j = 0; j < 5; j++) {
      bits += barPat[j] === "W" ? "111" : "1";
      bits += spcPat[j] === "W" ? "000" : "0";
    }
  }
  bits += "11101"; // Stop (W bar, N space, N bar)
  return bits;
}

// ---------------------------------------------------------------------------
// ISO/IEC 18004 QR Code Generator (Byte Mode, Error Correction Level M, V1-V8)
// 100% pure TypeScript, zero network, scannable by any phone or 2D scanner.
// ---------------------------------------------------------------------------

interface QrVersionSpec {
  version: number;
  size: number;
  totalCodewords: number;
  ecCodewordsPerBlock: number;
  numBlocks: number;
  dataCodewords: number;
  alignments: number[];
}

// Level M specifications for QR versions 1..8 (covers up to 152 UTF-8 bytes)
const QR_VERSIONS_M: readonly QrVersionSpec[] = [
  { version: 1, size: 21, totalCodewords: 26, ecCodewordsPerBlock: 10, numBlocks: 1, dataCodewords: 16, alignments: [] },
  { version: 2, size: 25, totalCodewords: 44, ecCodewordsPerBlock: 16, numBlocks: 1, dataCodewords: 28, alignments: [6, 18] },
  { version: 3, size: 29, totalCodewords: 70, ecCodewordsPerBlock: 26, numBlocks: 1, dataCodewords: 44, alignments: [6, 22] },
  { version: 4, size: 33, totalCodewords: 100, ecCodewordsPerBlock: 18, numBlocks: 2, dataCodewords: 64, alignments: [6, 26] },
  { version: 5, size: 37, totalCodewords: 134, ecCodewordsPerBlock: 24, numBlocks: 2, dataCodewords: 86, alignments: [6, 30] },
  { version: 6, size: 41, totalCodewords: 172, ecCodewordsPerBlock: 16, numBlocks: 4, dataCodewords: 108, alignments: [6, 34] },
  { version: 7, size: 45, totalCodewords: 196, ecCodewordsPerBlock: 18, numBlocks: 4, dataCodewords: 124, alignments: [6, 22, 38] },
  { version: 8, size: 49, totalCodewords: 242, ecCodewordsPerBlock: 22, numBlocks: 4, dataCodewords: 154, alignments: [6, 24, 42] },
];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree: number): number[] {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array<number>(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEcc(data: number[], ecLen: number): number[] {
  const gen = rsGeneratorPoly(ecLen);
  const rem = new Array<number>(ecLen).fill(0);
  for (const byte of data) {
    const factor = byte ^ rem[0];
    rem.shift();
    rem.push(0);
    if (factor !== 0) {
      for (let i = 0; i < ecLen; i++) {
        rem[i] ^= gfMul(gen[i + 1], factor);
      }
    }
  }
  return rem;
}

// Precomputed 15-bit format strings for Error Correction Level M (00) & Masks 0..7
const QR_FORMAT_BITS_M = [
  0x5412, 0x5125, 0x5e7c, 0x5b4b, 0x45f9, 0x40ce, 0x4f97, 0x4aa0,
];
// Version information bits (18-bit BCH) for Version 7 & 8
const QR_VERSION_BITS: Record<number, number> = {
  7: 0x07c94,
  8: 0x085bc,
};

export function encodeQrMatrix(text: string): { size: number; modules: boolean[][] } {
  const utf8 = Array.from(new TextEncoder().encode(text));
  const spec =
    QR_VERSIONS_M.find((v) => v.dataCodewords >= utf8.length + 2) ||
    QR_VERSIONS_M[QR_VERSIONS_M.length - 1];
  const payload = utf8.slice(0, spec.dataCodewords - 2);

  // Build bit stream: Mode 0100 (Byte) + 8-bit length + bytes + terminator + pad
  const bits: number[] = [];
  const pushBits = (val: number, count: number) => {
    for (let i = count - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };
  pushBits(0b0100, 4);
  pushBits(payload.length, 8);
  for (const b of payload) pushBits(b, 8);
  const maxBits = spec.dataCodewords * 8;
  for (let i = 0; i < 4 && bits.length < maxBits; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataCw: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
    dataCw.push(b);
  }
  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  while (dataCw.length < spec.dataCodewords) {
    dataCw.push(padBytes[padIdx % 2]);
    padIdx += 1;
  }

  // Split into blocks & compute Reed-Solomon ECC
  const shortBlockDataLen = Math.floor(spec.dataCodewords / spec.numBlocks);
  const numLongBlocks = spec.dataCodewords % spec.numBlocks;
  const numShortBlocks = spec.numBlocks - numLongBlocks;
  const dataBlocks: number[][] = [];
  const eccBlocks: number[][] = [];
  let offset = 0;
  for (let b = 0; b < spec.numBlocks; b++) {
    const len = shortBlockDataLen + (b >= numShortBlocks ? 1 : 0);
    const slice = dataCw.slice(offset, offset + len);
    offset += len;
    dataBlocks.push(slice);
    eccBlocks.push(rsComputeEcc(slice, spec.ecCodewordsPerBlock));
  }

  // Interleave data and ECC codewords
  const interleaved: number[] = [];
  const maxDataLen = shortBlockDataLen + (numLongBlocks > 0 ? 1 : 0);
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) {
      if (i < blk.length) interleaved.push(blk[i]);
    }
  }
  for (let i = 0; i < spec.ecCodewordsPerBlock; i++) {
    for (const blk of eccBlocks) interleaved.push(blk[i]);
  }

  const size = spec.size;
  const grid: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const isFunc: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));

  const setFunc = (r: number, c: number, val: boolean) => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      grid[r][c] = val;
      isFunc[r][c] = true;
    }
  };

  // Finder patterns + separators
  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const dist = Math.max(Math.abs(dr - 3), Math.abs(dc - 3));
        setFunc(r, c, dist !== 2 && dist !== 4);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // Alignment patterns
  for (const ar of spec.alignments) {
    for (const ac of spec.alignments) {
      if (isFunc[ar][ac]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFunc(ar + dr, ac + dc, dist !== 1);
        }
      }
    }
  }

  // Reserve format info areas & dark module
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      setFunc(8, i, false);
      setFunc(i, 8, false);
    }
  }
  for (let i = 0; i < 8; i++) {
    setFunc(8, size - 1 - i, false);
    setFunc(size - 1 - i, 8, false);
  }
  setFunc(size - 8, 8, true); // Dark module

  // Version info for V7+
  if (QR_VERSION_BITS[spec.version]) {
    const vBits = QR_VERSION_BITS[spec.version];
    for (let i = 0; i < 18; i++) {
      const bit = ((vBits >>> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = (i % 3) + size - 11;
      setFunc(a, b, bit);
      setFunc(b, a, bit);
    }
  }

  // Place data bits in zigzag upward/downward columns
  const allBits: boolean[] = [];
  for (const cw of interleaved) {
    for (let i = 7; i >= 0; i--) allBits.push(((cw >>> i) & 1) === 1);
  }
  let bitIdx = 0;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      const r = upward ? size - 1 - vert : vert;
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        if (!isFunc[r][c]) {
          grid[r][c] = bitIdx < allBits.length ? allBits[bitIdx] : false;
          bitIdx += 1;
        }
      }
    }
    upward = !upward;
  }

  // Apply Mask 0 ((r + c) % 2 === 0) and write format bits for Level M Mask 0
  const maskIdx = 0;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (!isFunc[r][c] && (r + c) % 2 === 0) {
        grid[r][c] = !grid[r][c];
      }
    }
  }

  const fmt = QR_FORMAT_BITS_M[maskIdx];
  const fmtBit = (i: number) => ((fmt >>> i) & 1) === 1;
  for (let i = 0; i <= 5; i++) grid[8][i] = fmtBit(14 - i);
  grid[8][7] = fmtBit(8);
  grid[8][8] = fmtBit(7);
  grid[7][8] = fmtBit(6);
  for (let i = 9; i < 15; i++) grid[14 - i][8] = fmtBit(14 - i);

  for (let i = 0; i < 8; i++) grid[8][size - 1 - i] = fmtBit(i);
  for (let i = 0; i < 7; i++) grid[size - 7 + i][8] = fmtBit(14 - i);
  grid[size - 8][8] = true;

  return { size, modules: grid };
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export interface RenderBarcodeSvgOptions {
  width?: number;
  height?: number;
  moduleWidth?: number;
  quietZone?: number;
  showText?: boolean;
  displayText?: string;
  background?: string;
  foreground?: string;
  bearerBars?: boolean;
}

/**
 * Renders any supported symbology (`CODE128`, `EAN13`, `EAN8`, `UPCA`, `ITF14`, `GS1-128`, `QR`)
 * into a crisp, zero-network, standards-compliant SVG string.
 */
export function renderBarcodeSvg(
  value: string,
  symbology?: BarcodeSymbology,
  options: RenderBarcodeSvgOptions = {}
): string {
  const clean = stripScanAffixes(value).cleaned || "0000000000000";
  const sym = symbology || detectBarcodeSymbology(clean);
  const bg = options.background ?? "#FFFFFF";
  const fg = options.foreground ?? "#0F172A";
  const showText = options.showText !== false;
  const labelText = options.displayText ?? clean;

  if (sym === "QR") {
    const { size, modules } = encodeQrMatrix(clean);
    const quiet = options.quietZone ?? 4;
    const mod = options.moduleWidth ?? 4;
    const total = (size + quiet * 2) * mod;
    const svgW = options.width ?? total;
    const svgH = options.height ?? total;
    const rects: string[] = [];
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (modules[r][c]) {
          rects.push(
            `<rect x="${(c + quiet) * mod}" y="${(r + quiet) * mod}" width="${mod}" height="${mod}" fill="${fg}"/>`
          );
        }
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${svgW}" height="${svgH}" viewBox="0 0 ${total} ${total}" role="img" aria-label="${escapeXml(labelText)}"><rect width="100%" height="100%" fill="${bg}"/>${rects.join("")}</svg>`;
  }

  let bits = "";
  switch (sym) {
    case "EAN13":
      bits = encodeEan13Bits(clean);
      break;
    case "EAN8":
      bits = encodeEan8Bits(clean);
      break;
    case "UPCA":
      bits = encodeUpcaBits(clean);
      break;
    case "ITF14":
      bits = encodeItf14Bits(clean);
      break;
    case "GS1-128":
      bits = encodeCode128Bits(clean, true);
      break;
    case "CODE128":
    default:
      bits = encodeCode128Bits(clean, false);
      break;
  }

  const modW = options.moduleWidth ?? 2;
  const quiet = options.quietZone ?? 10;
  const bearer = options.bearerBars ?? sym === "ITF14";
  const bearerPad = bearer ? 6 : 0;
  const barHeight = options.height ? Math.max(28, options.height - (showText ? 18 : 4) - bearerPad * 2) : 56;
  const textAreaH = showText ? 16 : 2;
  const totalW = (bits.length + quiet * 2) * modW + bearerPad * 2;
  const totalH = barHeight + textAreaH + bearerPad * 2 + 4;

  // Compress consecutive '1' bits into merged SVG <rect> runs for ultra-compact crisp printing
  const barRects: string[] = [];
  let i = 0;
  while (i < bits.length) {
    if (bits[i] === "1") {
      let j = i + 1;
      while (j < bits.length && bits[j] === "1") j++;
      const x = bearerPad + (quiet + i) * modW;
      const w = (j - i) * modW;
      barRects.push(`<rect x="${x}" y="${bearerPad + 2}" width="${w}" height="${barHeight}" fill="${fg}"/>`);
      i = j;
    } else {
      i++;
    }
  }

  const bearerSvg = bearer
    ? `<rect x="2" y="2" width="${totalW - 4}" height="${barHeight + bearerPad * 2}" fill="none" stroke="${fg}" stroke-width="4"/>`
    : "";

  const textSvg = showText
    ? `<text x="${totalW / 2}" y="${bearerPad + barHeight + 15}" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace" font-size="11" font-weight="700" fill="${fg}">${escapeXml(labelText)}</text>`
    : "";

  const outW = options.width ?? totalW;
  const outH = options.height ?? totalH;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${outW}" height="${outH}" viewBox="0 0 ${totalW} ${totalH}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="${escapeXml(labelText)}"><rect width="100%" height="100%" fill="${bg}"/>${bearerSvg}${barRects.join("")}${textSvg}</svg>`;
}

export function barcodeSvgToDataUri(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
