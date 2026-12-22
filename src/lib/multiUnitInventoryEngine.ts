import { dAdd, dDiv, dMul, dSub, round4Decimal } from "@/lib/decimalMath";

export interface UomSeedDef {
  code: string;
  nameAr: string;
  nameEn: string;
  isBaseDefault: boolean;
  isCustom: boolean;
}

export const DEFAULT_UOMS: UomSeedDef[] = [
  { code: "PIECE", nameAr: "حبة", nameEn: "Piece", isBaseDefault: true, isCustom: false },
  { code: "CARTON", nameAr: "كرتون", nameEn: "Carton", isBaseDefault: false, isCustom: false },
  { code: "PACK", nameAr: "عبوة / باكت", nameEn: "Pack", isBaseDefault: false, isCustom: false },
  { code: "BUNDLE", nameAr: "ربطة", nameEn: "Bundle", isBaseDefault: false, isCustom: false },
  { code: "BAG", nameAr: "كيس", nameEn: "Bag", isBaseDefault: false, isCustom: false },
  { code: "BOX", nameAr: "صندوق", nameEn: "Box", isBaseDefault: false, isCustom: false },
  { code: "GALLON", nameAr: "جالون", nameEn: "Gallon", isBaseDefault: false, isCustom: false },
  { code: "DOZEN", nameAr: "دزينة", nameEn: "Dozen", isBaseDefault: false, isCustom: false },
  { code: "KG", nameAr: "كجم", nameEn: "Kilogram", isBaseDefault: false, isCustom: false },
  { code: "GRAM", nameAr: "جرام", nameEn: "Gram", isBaseDefault: false, isCustom: false },
  { code: "LITER", nameAr: "لتر", nameEn: "Liter", isBaseDefault: false, isCustom: false },
  { code: "TON", nameAr: "طن", nameEn: "Metric Ton", isBaseDefault: false, isCustom: false },
];

export const DEFAULT_CATEGORIES = [
  { code: "FOOD_GROCERY", nameAr: "المواد الغذائية والتموين", nameEn: "Food & Groceries", isCustom: false },
  { code: "GRAINS_OILS", nameAr: "الحبوب والدقيق والزيوت", nameEn: "Grains, Flour & Oils", isCustom: false },
  { code: "BEVERAGES", nameAr: "المشروبات والعصائر", nameEn: "Beverages & Drinks", isCustom: false },
  { code: "CLEANING_HOUSEHOLD", nameAr: "المنظفات والمستلزمات المنزلية", nameEn: "Cleaning & Household", isCustom: false },
  { code: "PACKAGING", nameAr: "مواد التعبئة والتغليف", nameEn: "Packaging & Wrapping", isCustom: false },
  { code: "HARDWARE", nameAr: "الأدوات ومواد البناء", nameEn: "Hardware & Building Supplies", isCustom: false },
  { code: "GENERAL", nameAr: "أصناف تجارية عامة", nameEn: "General Commercial Items", isCustom: false },
  { code: "SERVICES", nameAr: "خدمات ومصاريف", nameEn: "Services & Charges", isCustom: false },
];

export const DEFAULT_WAREHOUSES = [
  {
    code: "WH-MAIN",
    nameAr: "المستودع الرئيسي",
    nameEn: "Main Warehouse",
    location: "المقر الرئيسي",
    isDefault: true,
    isCustom: false,
  },
];

export function slugifyLookupCode(label: string, prefix: string): string {
  const ascii = label
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (ascii.length >= 2) return `${prefix}_${ascii}`.slice(0, 32);
  let hash = 0;
  for (let i = 0; i < label.length; i++) {
    hash = (hash * 31 + label.charCodeAt(i)) >>> 0;
  }
  return `${prefix}_${hash.toString(36).toUpperCase()}`.slice(0, 32);
}

/**
 * Converts an entered quantity in a given unit into base units using exact Decimal multiplication.
 */
export function convertToBaseQty(enteredQty: number, factorToBase: number): number {
  if (!Number.isFinite(enteredQty) || enteredQty < 0) {
    throw new Error("الكمية المدخلة يجب أن تكون رقماً غير سالب / Entered quantity must be non-negative.");
  }
  if (!Number.isFinite(factorToBase) || factorToBase <= 0) {
    throw new Error("معامل التحويل إلى الوحدة الأساسية يجب أن يكون أكبر من الصفر / factorToBase must be > 0.");
  }
  return dMul(enteredQty, factorToBase, 4);
}

/**
 * Recalculates Weighted Average Cost (WAC) on incoming stock using exact Decimal arithmetic.
 * Outgoing movements keep the existing `prevAvgCostBase`.
 */
export function computeWeightedAverageCost(params: {
  prevQtyBase: number;
  prevAvgCostBase: number;
  incomingQtyBase: number;
  incomingUnitCostBase: number;
}): { newQtyBase: number; newAvgCostBase: number } {
  const actualPrevQty = round4Decimal(params.prevQtyBase);
  const prevCost = Math.max(0, round4Decimal(params.prevAvgCostBase));
  const inQty = Math.max(0, round4Decimal(params.incomingQtyBase));
  const inCost = Math.max(0, round4Decimal(params.incomingUnitCostBase));

  const newQtyBase = dAdd(actualPrevQty, inQty, 4);

  if (actualPrevQty < 0) {
    if (newQtyBase <= 0) {
      return { newQtyBase, newAvgCostBase: inCost > 0 ? inCost : prevCost };
    }
    // Prior negative stock was already issued; only the net positive recovered units remain at incoming cost
    return { newQtyBase, newAvgCostBase: inCost > 0 ? inCost : prevCost };
  }

  if (newQtyBase <= 0) {
    return { newQtyBase: 0, newAvgCostBase: prevCost };
  }
  const prevValue = dMul(actualPrevQty, prevCost, 4);
  const inValue = dMul(inQty, inCost, 4);
  const totalValue = dAdd(prevValue, inValue, 4);
  const newAvgCostBase = dDiv(totalValue, newQtyBase, 4);
  return { newQtyBase, newAvgCostBase };
}

export interface UnitBreakdownTier {
  label: string;
  factorToBase: number;
}

/**
 * Formats a total base-unit stock quantity into a human-readable compound breakdown
 * (e.g., 533 base pieces with `كرتون=240`, `ربطة=10`, `حبة=1` -> `"2 كرتون + 5 ربطة + 3 حبة"`).
 */
export function formatCompoundStockBreakdown(
  totalBaseQty: number,
  baseUnitLabel: string,
  conversions: UnitBreakdownTier[]
): {
  parts: Array<{ qty: number; label: string; factorToBase: number }>;
  formatted: string;
} {
  const cleanTotal = round4Decimal(totalBaseQty);
  const sign = cleanTotal < 0 ? "-" : "";
  let remaining = Math.abs(cleanTotal);

  const tiers = conversions
    .filter((c) => Number.isFinite(c.factorToBase) && c.factorToBase > 1)
    .sort((a, b) => b.factorToBase - a.factorToBase);

  const parts: Array<{ qty: number; label: string; factorToBase: number }> = [];

  for (const tier of tiers) {
    const cleanFactor = round4Decimal(tier.factorToBase);
    const count = Math.floor(dDiv(remaining, cleanFactor, 6) + 1e-9);
    if (count > 0) {
      parts.push({ qty: count, label: tier.label, factorToBase: cleanFactor });
      remaining = Math.max(0, dSub(remaining, dMul(count, cleanFactor, 4), 4));
    }
  }

  if (remaining > 0 || parts.length === 0) {
    const cleanRem = round4Decimal(remaining);
    parts.push({ qty: cleanRem, label: baseUnitLabel, factorToBase: 1 });
  }

  const formatted = `${sign}${parts.map((p) => `${p.qty} ${p.label}`).join(" + ")}`;
  return { parts, formatted };
}

/**
 * Enforces negative stock policy (`BLOCK` vs `WARN`).
 */
export function checkNegativeStockPolicy(params: {
  currentQtyBase: number;
  outgoingQtyBase: number;
  policy: "BLOCK" | "WARN";
}): { ok: true; warning?: string; resultingQtyBase: number } | { ok: false; error: string; resultingQtyBase: number } {
  const resultingQtyBase = dSub(params.currentQtyBase, params.outgoingQtyBase, 4);
  if (resultingQtyBase < 0) {
    if (params.policy === "BLOCK") {
      return {
        ok: false,
        resultingQtyBase,
        error: `⛔ الرصيد المخزني غير كافٍ (المتاح: ${round4Decimal(params.currentQtyBase)}، المطلوب: ${round4Decimal(params.outgoingQtyBase)}) / Insufficient stock balance (available: ${round4Decimal(params.currentQtyBase)}, requested: ${round4Decimal(params.outgoingQtyBase)}).`,
      };
    }
    return {
      ok: true,
      resultingQtyBase,
      warning: `⚠️ تحذير: الرصيد المخزني أصبح سالباً (${resultingQtyBase}) / Warning: stock balance is now negative (${resultingQtyBase}).`,
    };
  }
  return { ok: true, resultingQtyBase };
}

export interface StorageLocationFields {
  warehouseName?: string | null;
  whZone?: string | null;
  zoneLocation?: string | null;
  zoneBin?: string | null;
}

/**
 * Formats a hierarchical storage location path (`Warehouse → Zone → Location → Bin`),
 * omitting blank levels cleanly for UI badges, API responses, and pick hints.
 */
export function formatStorageLocationPath(loc: StorageLocationFields): string {
  const parts = [loc.warehouseName, loc.whZone, loc.zoneLocation, loc.zoneBin]
    .map((part) => (typeof part === "string" ? part.trim() : ""))
    .filter(Boolean);
  return parts.join(" → ");
}

export type ExpiryStatus = "NO_EXPIRY" | "FRESH" | "NEAR_EXPIRY" | "EXPIRED";

/**
 * Evaluates shelf-life status for a `YYYY-MM-DD` expiry date relative to `referenceDate`.
 */
export function evaluateExpiryStatus(
  expiresAt?: string | null,
  options?: { nearExpiryDays?: number; referenceDate?: Date }
): { status: ExpiryStatus; daysRemaining: number | null; expiresAt: string | null } {
  const normalized = parseFlexibleDateToYmd(expiresAt, { endOfMonthForMonthOnly: true });
  if (!normalized) {
    return { status: "NO_EXPIRY", daysRemaining: null, expiresAt: null };
  }
  const ref = options?.referenceDate ?? new Date();
  const refUtc = Date.UTC(ref.getUTCFullYear(), ref.getUTCMonth(), ref.getUTCDate());
  const [y, m, d] = normalized.split("-").map(Number);
  const expUtc = Date.UTC(y, m - 1, d);
  const daysRemaining = Math.floor((expUtc - refUtc) / 86_400_000);
  const threshold = Math.max(1, options?.nearExpiryDays ?? 30);

  if (daysRemaining < 0) {
    return { status: "EXPIRED", daysRemaining, expiresAt: normalized };
  }
  if (daysRemaining <= threshold) {
    return { status: "NEAR_EXPIRY", daysRemaining, expiresAt: normalized };
  }
  return { status: "FRESH", daysRemaining, expiresAt: normalized };
}

export interface PickableLotLike {
  expiresAt?: string | null;
  receivedDate?: Date | string | null;
  createdAt?: Date | string | null;
  remainingQty?: unknown;
}

/**
 * Orders inventory lots for outbound picking using FEFO (earliest `expiresAt` first)
 * whenever expiry dates are present, falling back cleanly to FIFO (`receivedDate` ascending).
 * Excludes already-EXPIRED lots by default so expired inventory is never auto-picked.
 */
export function sortLotsForFefoPick<T extends PickableLotLike>(
  lots: T[],
  options?: { excludeExpired?: boolean; referenceDate?: Date }
): T[] {
  const excludeExpired = options?.excludeExpired !== false;
  const filtered = excludeExpired
    ? lots.filter(
        (lot) =>
          evaluateExpiryStatus(lot.expiresAt, { referenceDate: options?.referenceDate }).status !==
          "EXPIRED"
      )
    : [...lots];

  return [...filtered].sort((a, b) => {
    const expA = parseFlexibleDateToYmd(a.expiresAt, { endOfMonthForMonthOnly: true });
    const expB = parseFlexibleDateToYmd(b.expiresAt, { endOfMonthForMonthOnly: true });

    if (expA && expB && expA !== expB) {
      return expA < expB ? -1 : 1;
    }
    if (expA && !expB) return -1;
    if (!expA && expB) return 1;

    const timeA = a.receivedDate
      ? new Date(a.receivedDate).getTime()
      : a.createdAt
        ? new Date(a.createdAt).getTime()
        : 0;
    const timeB = b.receivedDate
      ? new Date(b.receivedDate).getTime()
      : b.createdAt
        ? new Date(b.createdAt).getTime()
        : 0;
    return timeA - timeB;
  });
}

export interface GrnVarianceSummary {
  orderedTotalQty: number;
  receivedTotalQty: number;
  invoicedTotalQty: number;
  qtyVariance: number;
  invoiceVariance: number;
  hasVariance: boolean;
  varianceStatus: "MATCHED" | "SHORT" | "OVER" | "UNMATCHED_INVOICE";
}

/**
 * Computes PO -> GRN -> VendorBill three-way quantity variance metrics.
 */
export function computeGrnVarianceSummary(params: {
  orderedTotalQty?: number | null;
  receivedTotalQty?: number | null;
  invoicedTotalQty?: number | null;
}): GrnVarianceSummary {
  const orderedTotalQty = round4Decimal(Math.max(0, Number(params.orderedTotalQty ?? 0) || 0));
  const receivedTotalQty = round4Decimal(Math.max(0, Number(params.receivedTotalQty ?? 0) || 0));
  const invoicedTotalQty = round4Decimal(Math.max(0, Number(params.invoicedTotalQty ?? 0) || 0));
  const qtyVariance =
    orderedTotalQty > 0 ? round4Decimal(receivedTotalQty - orderedTotalQty) : 0;
  const invoiceVariance =
    invoicedTotalQty > 0 ? round4Decimal(invoicedTotalQty - receivedTotalQty) : 0;

  let varianceStatus: GrnVarianceSummary["varianceStatus"] = "MATCHED";
  if (Math.abs(qtyVariance) > 0.0001) {
    varianceStatus = qtyVariance < 0 ? "SHORT" : "OVER";
  } else if (Math.abs(invoiceVariance) > 0.0001) {
    varianceStatus = "UNMATCHED_INVOICE";
  }

  return {
    orderedTotalQty,
    receivedTotalQty,
    invoicedTotalQty,
    qtyVariance,
    invoiceVariance,
    hasVariance: Math.abs(qtyVariance) > 0.0001 || Math.abs(invoiceVariance) > 0.0001,
    varianceStatus,
  };
}

/**
 * Normalizes Arabic-Indic (`٠-٩`) and Extended Arabic-Indic (`۰-۹`) numerals to ASCII digits.
 */
export function normalizeArabicDigits(input: string): string {
  return input
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

/**
 * Parses comma/semicolon/newline batch lists and bounded sequential ranges (e.g. `LOT-101..LOT-103` or `100-102`)
 * while preserving single hyphenated batch codes such as `BATCH-2026-01`.
 */
export function parseBatchCodesList(raw?: string | null): string[] {
  if (!raw || typeof raw !== "string") return [];
  const normalized = normalizeArabicDigits(raw).trim();
  if (!normalized) return [];

  const tokens = normalized
    .split(/[,،;\n\r]+/)
    .map((t) => t.trim())
    .filter(Boolean);

  const results: string[] = [];
  const seen = new Set<string>();
  const pushCode = (code: string) => {
    const clean = code.trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    results.push(clean);
  };

  for (const token of tokens) {
    // Match `PREFIX-101..PREFIX-105` or `101..105` or `101-103` (numeric range <= 50 items)
    const dotRange = token.match(/^([A-Za-z_-]*?)(\d+)\s*\.\.\s*\1?(\d+)$/);
    if (dotRange) {
      const prefix = dotRange[1] ?? "";
      const startStr = dotRange[2];
      const endStr = dotRange[3];
      const start = Number(startStr);
      const end = Number(endStr);
      if (Number.isInteger(start) && Number.isInteger(end) && end >= start && end - start < 50) {
        for (let n = start; n <= end; n++) {
          pushCode(`${prefix}${String(n).padStart(startStr.length, "0")}`);
        }
        continue;
      }
    }

    const numericDashRange = token.match(/^(\d{1,6})\s*-\s*(\d{1,6})$/);
    if (numericDashRange) {
      const startStr = numericDashRange[1];
      const endStr = numericDashRange[2];
      const start = Number(startStr);
      const end = Number(endStr);
      if (Number.isInteger(start) && Number.isInteger(end) && end >= start && end - start < 50) {
        for (let n = start; n <= end; n++) {
          pushCode(String(n).padStart(startStr.length, "0"));
        }
        continue;
      }
    }

    pushCode(token);
  }

  return results;
}

/**
 * Parses heterogeneous human/Excel date strings (`YYYY-MM-DD`, `DD/MM/YYYY`, `DD-MM-YYYY`,
 * `MM/YYYY`, Excel serial dates, Arabic-Indic numerals) into canonical `YYYY-MM-DD`.
 */
export function parseFlexibleDateToYmd(
  raw: unknown,
  options?: { endOfMonthForMonthOnly?: boolean }
): string | null {
  if (raw == null || raw === "") return null;

  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    const y = raw.getUTCFullYear();
    const m = String(raw.getUTCMonth() + 1).padStart(2, "0");
    const d = String(raw.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  if (typeof raw === "number" && Number.isFinite(raw) && raw > 20000 && raw < 90000) {
    // Excel serial epoch (1899-12-30 UTC)
    const utcMs = Date.UTC(1899, 11, 30) + Math.floor(raw) * 86_400_000;
    const d = new Date(utcMs);
    if (!Number.isNaN(d.getTime())) {
      const y = d.getUTCFullYear();
      const m = String(d.getUTCMonth() + 1).padStart(2, "0");
      const day = String(d.getUTCDate()).padStart(2, "0");
      return `${y}-${m}-${day}`;
    }
  }

  const str = normalizeArabicDigits(String(raw)).trim();
  if (!str) return null;

  if (/^\d{5}(\.\d+)?$/.test(str)) {
    const serial = Number(str);
    if (serial > 20000 && serial < 90000) {
      return parseFlexibleDateToYmd(serial, options);
    }
  }

  const isoPrefix = str.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$/);
  if (isoPrefix) {
    const y = Number(isoPrefix[1]);
    const m = Number(isoPrefix[2]);
    const d = Number(isoPrefix[3]);
    return formatValidYmd(y, m, d);
  }

  const dmy = str.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
  if (dmy) {
    const first = Number(dmy[1]);
    const second = Number(dmy[2]);
    let year = Number(dmy[3]);
    if (year < 100) year += year >= 70 ? 1900 : 2000;
    // Prefer DD/MM/YYYY unless second > 12 (US MM/DD/YYYY)
    const month = second > 12 && first <= 12 ? first : second;
    const day = second > 12 && first <= 12 ? second : first;
    return formatValidYmd(year, month, day);
  }

  const my = str.match(/^(\d{1,2})[-/.](\d{4})$/);
  if (my) {
    const month = Number(my[1]);
    const year = Number(my[2]);
    if (month < 1 || month > 12) return null;
    const day = options?.endOfMonthForMonthOnly ? new Date(Date.UTC(year, month, 0)).getUTCDate() : 1;
    return formatValidYmd(year, month, day);
  }

  const ym = str.match(/^(\d{4})[-/.](\d{1,2})$/);
  if (ym) {
    const year = Number(ym[1]);
    const month = Number(ym[2]);
    if (month < 1 || month > 12) return null;
    const day = options?.endOfMonthForMonthOnly ? new Date(Date.UTC(year, month, 0)).getUTCDate() : 1;
    return formatValidYmd(year, month, day);
  }

  return null;
}

function formatValidYmd(year: number, month: number, day: number): string | null {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (year < 1970 || year > 2199 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) {
    return null;
  }
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}
