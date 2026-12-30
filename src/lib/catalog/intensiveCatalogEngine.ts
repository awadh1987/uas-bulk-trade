import type { Prisma } from "@prisma/client";
import {
  convertToBaseQty,
  formatCompoundStockBreakdown,
  slugifyLookupCode,
  type UnitBreakdownTier,
} from "@/lib/multiUnitInventoryEngine";
import { dAdd, dDiv, dMul, dSub, round2Decimal, round4Decimal, toDecimalNumber, type DecimalLike } from "@/lib/decimalMath";

export const CATALOG_ITEM_STATUSES = [
  "ACTIVE",
  "SEASONAL",
  "OUT_OF_STOCK",
  "PAUSED",
  "ARCHIVED",
] as const;

export type CatalogItemStatus = (typeof CATALOG_ITEM_STATUSES)[number];

export interface CommercialSectorPreset {
  code: string;
  nameAr: string;
  nameEn: string;
  defaultCategoryCode: string;
  defaultCategoryAr: string;
  defaultCategoryEn: string;
  defaultSubCategory: string;
  recommendedBaseUnitCode: string;
  recommendedPackUnits: Array<{
    unitCode: string;
    unitNameAr: string;
    unitNameEn: string;
    multiplierToBase: number;
    allowBulk: boolean;
    allowPartial: boolean;
  }>;
  sampleOptionGroups: Array<{
    code: string;
    nameAr: string;
    nameEn: string;
    values: string[];
  }>;
}

export const COMMERCIAL_SECTOR_PRESETS: CommercialSectorPreset[] = [
  {
    code: "FOOD_GROCERY",
    nameAr: "المواد الغذائية والتموين",
    nameEn: "Food & Groceries",
    defaultCategoryCode: "FOOD_GROCERY",
    defaultCategoryAr: "المواد الغذائية والتموين",
    defaultCategoryEn: "Food & Groceries",
    defaultSubCategory: "معلبات ومواد تموينية",
    recommendedBaseUnitCode: "PIECE",
    recommendedPackUnits: [
      { unitCode: "CARTON", unitNameAr: "كرتون", unitNameEn: "Carton", multiplierToBase: 24, allowBulk: true, allowPartial: false },
      { unitCode: "PACK", unitNameAr: "باكت / عبوة", unitNameEn: "Pack", multiplierToBase: 6, allowBulk: true, allowPartial: true },
      { unitCode: "PIECE", unitNameAr: "حبة", unitNameEn: "Piece", multiplierToBase: 1, allowBulk: false, allowPartial: true },
    ],
    sampleOptionGroups: [
      { code: "SIZE", nameAr: "الحجم / الوزن", nameEn: "Size / Weight", values: ["صغير", "وسط", "عائلي"] },
      { code: "FLAVOR", nameAr: "النكهة / الصنف", nameEn: "Flavor", values: ["أصلي", "حار", "بالليمون"] },
    ],
  },
  {
    code: "GRAINS_OILS",
    nameAr: "الحبوب والدقيق والزيوت",
    nameEn: "Grains, Flour & Oils",
    defaultCategoryCode: "GRAINS_OILS",
    defaultCategoryAr: "الحبوب والدقيق والزيوت",
    defaultCategoryEn: "Grains, Flour & Oils",
    defaultSubCategory: "أكياس وعبوات جملة",
    recommendedBaseUnitCode: "KG",
    recommendedPackUnits: [
      { unitCode: "BAG", unitNameAr: "كيس 50 كجم", unitNameEn: "50kg Bag", multiplierToBase: 50, allowBulk: true, allowPartial: false },
      { unitCode: "GALLON", unitNameAr: "جالون 20 لتر", unitNameEn: "20L Gallon", multiplierToBase: 20, allowBulk: true, allowPartial: true },
      { unitCode: "KG", unitNameAr: "كجم", unitNameEn: "Kilogram", multiplierToBase: 1, allowBulk: false, allowPartial: true },
    ],
    sampleOptionGroups: [
      { code: "GRADE", nameAr: "الدرجة / النقاء", nameEn: "Grade", values: ["درجة أولى فاخرة", "تجاري قياسي"] },
      { code: "ORIGIN", nameAr: "بلد المنشأ", nameEn: "Origin", values: ["محلي", "مستورد"] },
    ],
  },
  {
    code: "BEVERAGES",
    nameAr: "المشروبات والعصائر والمياه",
    nameEn: "Beverages, Juices & Water",
    defaultCategoryCode: "BEVERAGES",
    defaultCategoryAr: "المشروبات والعصائر",
    defaultCategoryEn: "Beverages & Drinks",
    defaultSubCategory: "كراتين وربطات",
    recommendedBaseUnitCode: "PIECE",
    recommendedPackUnits: [
      { unitCode: "CARTON", unitNameAr: "كرتون 24 عبوة", unitNameEn: "Carton 24", multiplierToBase: 24, allowBulk: true, allowPartial: false },
      { unitCode: "BUNDLE", unitNameAr: "ربطة 6 عبوات", unitNameEn: "6-Pack Shrink", multiplierToBase: 6, allowBulk: true, allowPartial: true },
      { unitCode: "PIECE", unitNameAr: "حبة", unitNameEn: "Bottle / Can", multiplierToBase: 1, allowBulk: false, allowPartial: true },
    ],
    sampleOptionGroups: [
      { code: "VOLUME", nameAr: "السعة", nameEn: "Volume", values: ["250 مل", "330 مل", "1.5 لتر"] },
    ],
  },
  {
    code: "CLEANING_HOUSEHOLD",
    nameAr: "المنظفات والمستلزمات المنزلية",
    nameEn: "Cleaning & Household",
    defaultCategoryCode: "CLEANING_HOUSEHOLD",
    defaultCategoryAr: "المنظفات والمستلزمات المنزلية",
    defaultCategoryEn: "Cleaning & Household",
    defaultSubCategory: "مساحيق وسوائل تنظيف",
    recommendedBaseUnitCode: "PIECE",
    recommendedPackUnits: [
      { unitCode: "CARTON", unitNameAr: "كرتون 12 عبوة", unitNameEn: "Carton 12", multiplierToBase: 12, allowBulk: true, allowPartial: false },
      { unitCode: "DOZEN", unitNameAr: "دزينة 12", unitNameEn: "Dozen", multiplierToBase: 12, allowBulk: true, allowPartial: true },
      { unitCode: "PIECE", unitNameAr: "عبوة مفردة", unitNameEn: "Single Unit", multiplierToBase: 1, allowBulk: false, allowPartial: true },
    ],
    sampleOptionGroups: [
      { code: "SCENT", nameAr: "الرائحة", nameEn: "Scent", values: ["لافندر", "ليمون", "صنوبر"] },
    ],
  },
  {
    code: "PACKAGING",
    nameAr: "مواد التعبئة والتغليف",
    nameEn: "Packaging & Wrapping",
    defaultCategoryCode: "PACKAGING",
    defaultCategoryAr: "مواد التعبئة والتغليف",
    defaultCategoryEn: "Packaging & Wrapping",
    defaultSubCategory: "أكياس وعلب بلاستيك وكرتون",
    recommendedBaseUnitCode: "PIECE",
    recommendedPackUnits: [
      { unitCode: "BUNDLE", unitNameAr: "ربطة 50 رزمة", unitNameEn: "Bundle 50", multiplierToBase: 50, allowBulk: true, allowPartial: false },
      { unitCode: "PACK", unitNameAr: "باكت 100", unitNameEn: "Pack 100", multiplierToBase: 100, allowBulk: true, allowPartial: true },
    ],
    sampleOptionGroups: [
      { code: "GAUGE", nameAr: "المقاس / السماكة", nameEn: "Size / Gauge", values: ["صغير", "وسط", "جامبو"] },
    ],
  },
  {
    code: "HARDWARE",
    nameAr: "الأدوات ومواد البناء والكهرباء",
    nameEn: "Hardware & Building Supplies",
    defaultCategoryCode: "HARDWARE",
    defaultCategoryAr: "الأدوات ومواد البناء",
    defaultCategoryEn: "Hardware & Building Supplies",
    defaultSubCategory: "مستلزمات ورش ومقاولات",
    recommendedBaseUnitCode: "PIECE",
    recommendedPackUnits: [
      { unitCode: "BOX", unitNameAr: "صندوق", unitNameEn: "Box", multiplierToBase: 20, allowBulk: true, allowPartial: false },
      { unitCode: "DOZEN", unitNameAr: "دزينة", unitNameEn: "Dozen", multiplierToBase: 12, allowBulk: true, allowPartial: true },
      { unitCode: "PIECE", unitNameAr: "حبة", unitNameEn: "Piece", multiplierToBase: 1, allowBulk: false, allowPartial: true },
    ],
    sampleOptionGroups: [
      { code: "SPEC", nameAr: "المقاس / المواصفة", nameEn: "Specification", values: ["قياسي", "هيفي ديوتي"] },
    ],
  },
  {
    code: "ELECTRONICS_ACCESSORIES",
    nameAr: "الإلكترونيات والإكسسوارات",
    nameEn: "Electronics & Accessories",
    defaultCategoryCode: "ELECTRONICS_ACCESSORIES",
    defaultCategoryAr: "الإلكترونيات والإكسسوارات",
    defaultCategoryEn: "Electronics & Accessories",
    defaultSubCategory: "شواحن وكابلات وإكسسوارات",
    recommendedBaseUnitCode: "PIECE",
    recommendedPackUnits: [
      { unitCode: "BOX", unitNameAr: "صندوق 12", unitNameEn: "Box 12", multiplierToBase: 12, allowBulk: true, allowPartial: false },
      { unitCode: "DOZEN", unitNameAr: "درزن 12", unitNameEn: "Dozen 12", multiplierToBase: 12, allowBulk: true, allowPartial: true },
      { unitCode: "PIECE", unitNameAr: "حبة", unitNameEn: "Piece", multiplierToBase: 1, allowBulk: false, allowPartial: true },
    ],
    sampleOptionGroups: [
      { code: "COLOR", nameAr: "اللون", nameEn: "Color", values: ["أسود", "أبيض", "فضي"] },
    ],
  },
  {
    code: "BLANK_CUSTOM",
    nameAr: "نشاط تجاري مخصص (قالب مرن)",
    nameEn: "Custom Commercial Workspace",
    defaultCategoryCode: "GENERAL",
    defaultCategoryAr: "أصناف تجارية عامة",
    defaultCategoryEn: "General Commercial Items",
    defaultSubCategory: "عام",
    recommendedBaseUnitCode: "PIECE",
    recommendedPackUnits: [
      { unitCode: "CARTON", unitNameAr: "كرتون", unitNameEn: "Carton", multiplierToBase: 12, allowBulk: true, allowPartial: true },
    ],
    sampleOptionGroups: [],
  },
];

export function parseTagsJson(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.map((v) => String(v || "").trim()).filter(Boolean)
      : [];
  } catch {
    return [];
  }
}

export function normalizeTagsInput(input: unknown): string[] {
  if (Array.isArray(input)) {
    return Array.from(
      new Set(input.map((t) => String(t || "").trim()).filter(Boolean))
    );
  }
  if (typeof input === "string") {
    const trimmed = input.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith("[")) {
      return parseTagsJson(trimmed);
    }
    return Array.from(
      new Set(
        trimmed
          .split(/[،,;|\n]+/)
          .map((t) => t.trim())
          .filter(Boolean)
      )
    );
  }
  return [];
}

/**
 * Formats base quantity across item conversion tiers with explicit fallback when conversions omit unit label.
 */
export function computeCompoundOrderBaseQty(
  lines: Array<{ qty: number; multiplierToBase: number; label?: string }>,
  baseUnitLabel = "حبة",
  tiers: UnitBreakdownTier[] = []
): { totalBaseQty: number; formatted: string } {
  let totalBaseQty = 0;
  for (const line of lines) {
    totalBaseQty = dAdd(totalBaseQty, convertToBaseQty(line.qty, line.multiplierToBase), 4);
  }
  const effectiveTiers: UnitBreakdownTier[] =
    tiers.length > 0
      ? tiers
      : lines
        .filter((l) => l.multiplierToBase > 1 && l.label)
        .map((l) => ({ label: l.label!, factorToBase: l.multiplierToBase }));
  const breakdown = formatCompoundStockBreakdown(totalBaseQty, baseUnitLabel, effectiveTiers);
  return { totalBaseQty, formatted: breakdown.formatted };
}

export function validateUnitTierOrderRules(params: {
  qty: number;
  saleMode: "BULK" | "PARTIAL";
  allowBulk: boolean;
  allowPartial: boolean;
  minOrderQty: number;
  stepQty: number;
}): { ok: true } | { ok: false; code: string; error: string } {
  const qty = toDecimalNumber(params.qty, 0);
  const minQty = Math.max(0.0001, toDecimalNumber(params.minOrderQty, 1));
  const stepQty = Math.max(0.0001, toDecimalNumber(params.stepQty, 1));

  if (!Number.isFinite(qty) || qty <= 0) {
    return { ok: false, code: "INVALID_ORDER_QTY", error: "يجب أن تكون الكمية المطلوبة أكبر من الصفر." };
  }
  if (params.saleMode === "BULK" && !params.allowBulk) {
    return {
      ok: false,
      code: "BULK_DISABLED_FOR_UNIT",
      error: "البيع بنظام الجملة غير مفعل لهذه الوحدة.",
    };
  }
  if (params.saleMode === "PARTIAL" && !params.allowPartial) {
    return {
      ok: false,
      code: "PARTIAL_DISABLED_FOR_UNIT",
      error: "البيع بنظام التجزئة غير مفعل لهذه الوحدة.",
    };
  }
  if (dSub(qty, minQty, 4) < -1e-6) {
    return {
      ok: false,
      code: "BELOW_MIN_ORDER_QTY",
      error: `الكمية أقل من الحد الأدنى المسموح (${minQty}).`,
    };
  }
  // Exact scaled modulus check: (qty - minQty) % stepQty === 0 (or qty % stepQty === 0)
  const scaledQty = Math.round(qty * 10000);
  const scaledStep = Math.round(stepQty * 10000);
  if (scaledStep > 0 && scaledQty % scaledStep !== 0) {
    return {
      ok: false,
      code: "INVALID_STEP_QTY",
      error: `يجب أن تكون الكمية من مضاعفات خطوة الطلب (${stepQty}).`,
    };
  }
  return { ok: true };
}

export interface SpecialOfferInput {
  id: string;
  offerType: string;
  saleModeTarget: string;
  clientTier?: string | null;
  variantId?: string | null;
  discountPct?: DecimalLike;
  discountAmount?: DecimalLike;
  specialUnitPrice?: DecimalLike;
  minQty?: DecimalLike;
  unitCode?: string | null;
  buyQty?: DecimalLike;
  bonusQty?: DecimalLike;
  bonusUnitCode?: string | null;
  slabRulesJson?: string | null;
  startsAt?: Date | string | null;
  endsAt?: Date | string | null;
  badgeLabelAr?: string | null;
  titleAr?: string;
  isActive: boolean;
}

export interface OfferEvaluationResult {
  baseUnitPrice: number;
  optionPriceDelta: number;
  effectiveUnitPrice: number;
  grossTotal: number;
  discountTotal: number;
  lineTotal: number;
  bonusQtyEarned: number;
  bonusUnitCode: string | null;
  appliedOfferId: string | null;
  appliedOfferType: string | null;
  appliedBadgeAr: string | null;
}

interface SlabRule {
  minQty: number;
  unitPrice?: number;
  discountPct?: number;
}

function parseSlabRules(raw: string | null | undefined): SlabRule[] {
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr
      .map((r) => ({
        minQty: toDecimalNumber(r?.minQty, 0),
        unitPrice: r?.unitPrice !== undefined ? toDecimalNumber(r.unitPrice, 0) : undefined,
        discountPct: r?.discountPct !== undefined ? toDecimalNumber(r.discountPct, 0) : undefined,
      }))
      .filter((r) => r.minQty > 0)
      .sort((a, b) => b.minQty - a.minQty);
  } catch {
    return [];
  }
}

export function isOfferCurrentlyValid(offer: SpecialOfferInput, now: Date = new Date()): boolean {
  if (!offer.isActive) return false;
  if (offer.startsAt) {
    const s = offer.startsAt instanceof Date ? offer.startsAt : new Date(offer.startsAt);
    if (!Number.isNaN(s.getTime()) && now.getTime() < s.getTime()) return false;
  }
  if (offer.endsAt) {
    const e = offer.endsAt instanceof Date ? offer.endsAt : new Date(offer.endsAt);
    if (!Number.isNaN(e.getTime()) && now.getTime() > e.getTime()) return false;
  }
  return true;
}

export function resolveDefaultSaleModeForClientTier(
  clientTier?: string | null
): "BULK" | "PARTIAL" {
  const tier = String(clientTier || "").trim().toUpperCase();
  if (tier === "PARTIAL_RETAIL" || tier === "RETAIL" || tier === "DIRECT_CLIENT") {
    return "PARTIAL";
  }
  return "BULK";
}

export function clientTierMatchesOfferTier(
  clientTier?: string | null,
  offerTier?: string | null
): boolean {
  const wanted = String(offerTier || "").trim().toUpperCase();
  if (!wanted) return true;
  const actual = String(clientTier || "").trim().toUpperCase();
  if (!actual) return false;
  if (actual === wanted) return true;
  if (actual === "BULK_WHOLESALE" && wanted === "WHOLESALE") return true;
  if (actual === "PARTIAL_RETAIL" && wanted === "RETAIL") return true;
  if (actual === "VIP_DISTRIBUTOR" && (wanted === "DISTRIBUTOR" || wanted === "WHOLESALE")) {
    return true;
  }
  return false;
}

/**
 * Evaluates bulk/partial price + option delta + best matching active special offer
 * using exact Decimal arithmetic (`round2Decimal` / `dMul` / `dSub`).
 */
export function resolveEffectiveCatalogPrice(params: {
  basePrice: number;
  qty: number;
  saleMode: "BULK" | "PARTIAL";
  unitCode?: string | null;
  variantId?: string | null;
  clientTier?: string | null;
  optionPriceDelta?: number;
  offers?: SpecialOfferInput[];
  now?: Date;
}): OfferEvaluationResult {
  const qty = Math.max(0, round4Decimal(params.qty));
  const optionDelta = round2Decimal(params.optionPriceDelta || 0);
  const startingUnitPrice = Math.max(0, dAdd(round2Decimal(params.basePrice), optionDelta, 2));
  const grossTotal = dMul(startingUnitPrice, qty, 2);
  const now = params.now || new Date();

  let best: OfferEvaluationResult = {
    baseUnitPrice: round2Decimal(params.basePrice),
    optionPriceDelta: optionDelta,
    effectiveUnitPrice: startingUnitPrice,
    grossTotal,
    discountTotal: 0,
    lineTotal: grossTotal,
    bonusQtyEarned: 0,
    bonusUnitCode: null,
    appliedOfferId: null,
    appliedOfferType: null,
    appliedBadgeAr: null,
  };

  for (const offer of params.offers || []) {
    if (!isOfferCurrentlyValid(offer, now)) continue;
    const targetMode = String(offer.saleModeTarget || "BOTH").toUpperCase();
    if (targetMode !== "BOTH" && targetMode !== params.saleMode) continue;
    if (offer.variantId && params.variantId && offer.variantId !== params.variantId) continue;
    if (offer.unitCode && params.unitCode && offer.unitCode.toUpperCase() !== params.unitCode.toUpperCase()) {
      continue;
    }
    if (!clientTierMatchesOfferTier(params.clientTier, offer.clientTier)) {
      continue;
    }

    const minQtyReq = toDecimalNumber(offer.minQty, 1);
    if (qty + 1e-6 < minQtyReq) continue;

    let candidateUnitPrice = startingUnitPrice;
    let candidateLineTotal = grossTotal;
    let bonusQtyEarned = 0;
    let bonusUnitCode: string | null = null;
    const offerType = String(offer.offerType || "PERCENTAGE").toUpperCase();

    if (offerType === "PERCENTAGE" || offerType === "FLASH_CLEARANCE") {
      const pct = Math.min(100, Math.max(0, toDecimalNumber(offer.discountPct, 0)));
      const factor = dSub(1, dDiv(pct, 100, 6), 6);
      candidateUnitPrice = dMul(startingUnitPrice, factor, 2);
      candidateLineTotal = dMul(candidateUnitPrice, qty, 2);
    } else if (offerType === "FIXED_DISCOUNT") {
      const disc = Math.max(0, toDecimalNumber(offer.discountAmount, 0));
      candidateUnitPrice = Math.max(0, dSub(startingUnitPrice, disc, 2));
      candidateLineTotal = dMul(candidateUnitPrice, qty, 2);
    } else if (offerType === "FIXED_PRICE" || offerType === "CLIENT_TIER") {
      const special = offer.specialUnitPrice !== null && offer.specialUnitPrice !== undefined
        ? Math.max(0, toDecimalNumber(offer.specialUnitPrice, startingUnitPrice))
        : startingUnitPrice;
      const pct = Math.min(100, Math.max(0, toDecimalNumber(offer.discountPct, 0)));
      if (offer.specialUnitPrice !== null && offer.specialUnitPrice !== undefined) {
        candidateUnitPrice = round2Decimal(special);
      } else if (pct > 0) {
        candidateUnitPrice = dMul(startingUnitPrice, dSub(1, dDiv(pct, 100, 6), 6), 2);
      }
      candidateLineTotal = dMul(candidateUnitPrice, qty, 2);
    } else if (offerType === "VOLUME_SLAB") {
      const slabs = parseSlabRules(offer.slabRulesJson);
      const matched = slabs.find((s) => qty + 1e-6 >= s.minQty);
      if (!matched) continue;
      if (matched.unitPrice !== undefined && matched.unitPrice > 0) {
        candidateUnitPrice = round2Decimal(matched.unitPrice);
      } else if (matched.discountPct !== undefined && matched.discountPct > 0) {
        const pct = Math.min(100, matched.discountPct);
        candidateUnitPrice = dMul(startingUnitPrice, dSub(1, dDiv(pct, 100, 6), 6), 2);
      }
      candidateLineTotal = dMul(candidateUnitPrice, qty, 2);
    } else if (offerType === "BUY_X_GET_Y") {
      const buyQty = Math.max(0, toDecimalNumber(offer.buyQty, 0));
      const bonusPerLot = Math.max(0, toDecimalNumber(offer.bonusQty, 0));
      if (buyQty <= 0 || bonusPerLot <= 0 || qty < buyQty) continue;
      const lots = Math.floor(dDiv(qty, buyQty, 6) + 1e-9);
      bonusQtyEarned = dMul(lots, bonusPerLot, 4);
      bonusUnitCode = offer.bonusUnitCode || params.unitCode || null;
    }

    const discountTotal = Math.max(0, dSub(grossTotal, candidateLineTotal, 2));
    // Prefer higher monetary discount, or bonus goods if monetary prices tie
    const isBetterMoney = discountTotal > best.discountTotal;
    const isBetterBonus = discountTotal === best.discountTotal && bonusQtyEarned > best.bonusQtyEarned;

    if (isBetterMoney || isBetterBonus || (offerType === "CLIENT_TIER" && discountTotal > 0 && best.appliedOfferId === null)) {
      best = {
        baseUnitPrice: round2Decimal(params.basePrice),
        optionPriceDelta: optionDelta,
        effectiveUnitPrice: candidateUnitPrice,
        grossTotal,
        discountTotal,
        lineTotal: candidateLineTotal,
        bonusQtyEarned,
        bonusUnitCode,
        appliedOfferId: offer.id,
        appliedOfferType: offerType,
        appliedBadgeAr: offer.badgeLabelAr || offer.titleAr || "عرض خاص",
      };
    }
  }

  return best;
}

function omitKeys(obj: Record<string, unknown>, keys: Set<string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (!keys.has(k)) out[k] = v;
  }
  return out;
}

const PORTAL_STRIPPED_ITEM_KEYS = new Set([
  "purchasePrice",
  "dispatchCost",
  "inventoryAccountId",
  "cogsAccountId",
  "revenueAccountId",
]);

/**
 * Strips all internal cost, COGS/GL account IDs, and profit margin fields before returning item payloads to Client Portal APIs.
 */
export function sanitizeCatalogItemForPortal<T extends Record<string, unknown>>(item: T) {
  const safeRest = omitKeys(item, PORTAL_STRIPPED_ITEM_KEYS);

  const balances = Array.isArray(item.balances)
    ? (item.balances as Array<Record<string, unknown>>).map((b) =>
      omitKeys(b, new Set(["avgUnitCostBase"]))
    )
    : undefined;

  const conversions = Array.isArray(item.conversions)
    ? (item.conversions as Array<Record<string, unknown>>).map((c) =>
      omitKeys(c, new Set(["purchasePrice"]))
    )
    : undefined;

  const variants = Array.isArray(item.variants)
    ? (item.variants as Array<Record<string, unknown>>).map((v) =>
      omitKeys(v, new Set(["purchaseCostOverride"]))
    )
    : undefined;

  return {
    ...safeRest,
    ...(balances ? { balances } : {}),
    ...(conversions ? { conversions } : {}),
    ...(variants ? { variants } : {}),
  };
}

/**
 * Transactional lookup helper supporting inline `"OTHER"` (`"أخرى / مخصص"`) creation for UOM, Category, or Warehouse.
 */
export async function resolveOrCreateCustomUomTx(
  tx: Prisma.TransactionClient,
  opts: { unitId?: string | null; unitCode?: string | null; customUnitLabel?: string | null }
): Promise<{ id: string; code: string; nameAr: string }> {
  const rawId = String(opts.unitId || "").trim();
  const rawCode = String(opts.unitCode || "").trim().toUpperCase();
  const customLabel = String(opts.customUnitLabel || "").trim();

  if (rawId && rawId !== "OTHER") {
    const found = await tx.unitOfMeasure.findUnique({ where: { id: rawId } });
    if (found) return { id: found.id, code: found.code, nameAr: found.nameAr };
  }
  if (rawCode && rawCode !== "OTHER") {
    const foundByCode = await tx.unitOfMeasure.findUnique({ where: { code: rawCode } });
    if (foundByCode) return { id: foundByCode.id, code: foundByCode.code, nameAr: foundByCode.nameAr };
  }
  if (customLabel) {
    const matchedByLabel = await tx.unitOfMeasure.findFirst({
      where: {
        OR: [{ code: customLabel.toUpperCase() }, { nameAr: customLabel }, { nameEn: customLabel }],
      },
    });
    if (matchedByLabel) {
      return { id: matchedByLabel.id, code: matchedByLabel.code, nameAr: matchedByLabel.nameAr };
    }
    const generatedCode =
      rawCode && rawCode !== "OTHER" ? rawCode : slugifyLookupCode(customLabel, "UOM");
    const created = await tx.unitOfMeasure.upsert({
      where: { code: generatedCode },
      update: { nameAr: customLabel },
      create: {
        code: generatedCode,
        nameAr: customLabel,
        nameEn: customLabel,
        isBaseDefault: false,
        isCustom: true,
      },
    });
    return { id: created.id, code: created.code, nameAr: created.nameAr };
  }

  const fallback = await tx.unitOfMeasure.findFirst({ orderBy: { isBaseDefault: "desc" } });
  if (fallback) return { id: fallback.id, code: fallback.code, nameAr: fallback.nameAr };

  const seeded = await tx.unitOfMeasure.create({
    data: { code: "PIECE", nameAr: "حبة", nameEn: "Piece", isBaseDefault: true, isCustom: false },
  });
  return { id: seeded.id, code: seeded.code, nameAr: seeded.nameAr };
}

export async function resolveOrCreateCustomCategoryTx(
  tx: Prisma.TransactionClient,
  opts: { categoryId?: string | null; categoryCode?: string | null; customCategoryName?: string | null }
): Promise<{ id: string; code: string; nameAr: string } | null> {
  const rawId = String(opts.categoryId || "").trim();
  const rawCode = String(opts.categoryCode || "").trim().toUpperCase();
  const customName = String(opts.customCategoryName || "").trim();

  if (rawId && rawId !== "OTHER") {
    const found = await tx.itemCategory.findUnique({ where: { id: rawId } });
    if (found) return { id: found.id, code: found.code, nameAr: found.nameAr };
  }
  if (rawCode && rawCode !== "OTHER") {
    const byCode = await tx.itemCategory.findUnique({ where: { code: rawCode } });
    if (byCode) return { id: byCode.id, code: byCode.code, nameAr: byCode.nameAr };
  }
  if (customName) {
    const byLabel = await tx.itemCategory.findFirst({
      where: { OR: [{ nameAr: customName }, { nameEn: customName }] },
    });
    if (byLabel) return { id: byLabel.id, code: byLabel.code, nameAr: byLabel.nameAr };

    const code = rawCode && rawCode !== "OTHER" ? rawCode : slugifyLookupCode(customName, "CAT");
    const created = await tx.itemCategory.upsert({
      where: { code },
      update: { nameAr: customName },
      create: { code, nameAr: customName, nameEn: customName, isCustom: true },
    });
    return { id: created.id, code: created.code, nameAr: created.nameAr };
  }
  return null;
}

export async function resolveOrCreateCustomWarehouseTx(
  tx: Prisma.TransactionClient,
  opts: { warehouseId?: string | null; warehouseCode?: string | null; customWarehouseName?: string | null }
): Promise<{ id: string; code: string; nameAr: string } | null> {
  const rawId = String(opts.warehouseId || "").trim();
  const rawCode = String(opts.warehouseCode || "").trim().toUpperCase();
  const customName = String(opts.customWarehouseName || "").trim();

  if (rawId && rawId !== "OTHER") {
    const found = await tx.warehouse.findUnique({ where: { id: rawId } });
    if (found) return { id: found.id, code: found.code, nameAr: found.nameAr };
  }
  if (rawCode && rawCode !== "OTHER") {
    const byCode = await tx.warehouse.findUnique({ where: { code: rawCode } });
    if (byCode) return { id: byCode.id, code: byCode.code, nameAr: byCode.nameAr };
  }
  if (customName) {
    const byLabel = await tx.warehouse.findFirst({
      where: { OR: [{ nameAr: customName }, { nameEn: customName }] },
    });
    if (byLabel) return { id: byLabel.id, code: byLabel.code, nameAr: byLabel.nameAr };

    const code = rawCode && rawCode !== "OTHER" ? rawCode : slugifyLookupCode(customName, "WH");
    const created = await tx.warehouse.upsert({
      where: { code },
      update: { nameAr: customName, isActive: true },
      create: {
        code,
        nameAr: customName,
        nameEn: customName,
        isDefault: false,
        isCustom: true,
        isActive: true,
      },
    });
    return { id: created.id, code: created.code, nameAr: created.nameAr };
  }

  const def = await tx.warehouse.findFirst({ orderBy: { isDefault: "desc" } });
  if (def) return { id: def.id, code: def.code, nameAr: def.nameAr };

  const seeded = await tx.warehouse.create({
    data: {
      code: "WH-MAIN",
      nameAr: "المستودع الرئيسي",
      nameEn: "Main Warehouse",
      location: "المقر الرئيسي",
      isDefault: true,
      isCustom: false,
      isActive: true,
    },
  });
  return { id: seeded.id, code: seeded.code, nameAr: seeded.nameAr };
}
