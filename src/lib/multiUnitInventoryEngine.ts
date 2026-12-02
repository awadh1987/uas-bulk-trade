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
  const prevQty = Math.max(0, round4Decimal(params.prevQtyBase));
  const prevCost = Math.max(0, round4Decimal(params.prevAvgCostBase));
  const inQty = Math.max(0, round4Decimal(params.incomingQtyBase));
  const inCost = Math.max(0, round4Decimal(params.incomingUnitCostBase));

  const newQtyBase = dAdd(prevQty, inQty, 4);
  if (newQtyBase <= 0) {
    return { newQtyBase: 0, newAvgCostBase: prevCost };
  }
  const prevValue = dMul(prevQty, prevCost, 4);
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
