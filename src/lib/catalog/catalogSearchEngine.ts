import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { parseTagsJson } from "@/lib/catalog/intensiveCatalogEngine";
import { dAdd, dSub, round2Decimal, round4Decimal, toDecimalNumber } from "@/lib/decimalMath";

const ARABIC_DIACRITICS_REGEX = /[\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g;
const ARABIC_INDIC_DIGITS = "٠١٢٣٤٥٦٧٨٩";
const PERSIAN_DIGITS = "۰۱۲۳۴۵۶۷۸۹";

/**
 * Normalizes Arabic & English text for instant catalog type-ahead search:
 * - Converts Arabic-Indic & Persian digits to ASCII 0-9
 * - Strips Arabic diacritics/tashkeel and tatweel
 * - Unifies Aleph variants (أ إ آ ٱ -> ا)
 * - Unifies Ya / Alif Maqsura / Hamza-on-Ya (ى ئ -> ي)
 * - Unifies Ta Marbuta (ة -> ه) and Waw-Hamza (ؤ -> و)
 * - Lowercases Latin letters and collapses whitespace
 */
export function normalizeCatalogSearchText(raw: string | null | undefined): string {
  if (!raw) return "";
  let s = String(raw).normalize("NFKC");
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    const arIdx = ARABIC_INDIC_DIGITS.indexOf(ch);
    if (arIdx >= 0) {
      out += String(arIdx);
      continue;
    }
    const faIdx = PERSIAN_DIGITS.indexOf(ch);
    if (faIdx >= 0) {
      out += String(faIdx);
      continue;
    }
    out += ch;
  }
  s = out
    .replace(ARABIC_DIACRITICS_REGEX, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/[ىئ]/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/ؤ/g, "و")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
  return s;
}

/**
 * Returns true if normalized haystack matches every whitespace-separated token in normalized query.
 * Works cleanly even on a 1-character/letter query.
 */
export function matchesNormalizedQuery(
  normalizedHaystack: string,
  normalizedQuery: string
): boolean {
  if (!normalizedQuery) return true;
  if (!normalizedHaystack) return false;
  if (normalizedHaystack.includes(normalizedQuery)) return true;
  const tokens = normalizedQuery.split(" ").filter(Boolean);
  if (tokens.length <= 1) return false;
  return tokens.every((tok) => normalizedHaystack.includes(tok));
}

export interface CatalogTypeaheadUnitTier {
  conversionId: string | null;
  unitId: string;
  unitCode: string;
  unitLabel: string;
  multiplierToBase: number;
  factorToBase: number;
  barcode: string | null;
  bulkUnitPrice: number;
  partialUnitPrice: number;
  unitPrice: number;
  isDefaultSalesUnit: boolean;
  allowPartial?: boolean;
  stepQty?: number;
  minOrderQty?: number;
}

export interface CatalogTypeaheadItem {
  id: string;
  sku: string;
  barcode: string | null;
  nameAr: string;
  nameEn: string;
  brand: string | null;
  tags: string[];
  status: string;
  sectorType: string;
  wholesalePrice: number;
  retailPrice: number;
  minSellPrice: number;
  allowPartial?: boolean;
  stepQty?: number;
  minOrderQty?: number;
  baseUnitId: string;
  baseUnit: { id: string; code: string; nameAr: string };
  defaultWarehouseId: string | null;
  warehouseId: string | null;
  onHandBaseQty: number;
  reservedBaseQty: number;
  outboundStagedBaseQty: number;
  availableBaseQty: number;
  warehouseAvailableBaseQty: number;
  totalAvailableBaseQty: number;
  conversions: Array<{
    id: string;
    unitId: string;
    unitCode: string;
    unitName: string;
    factorToBase: number;
    multiplierToBase: number;
    barcode: string | null;
    sellPrice: number;
    bulkUnitPrice: number;
    partialUnitPrice: number;
    isDefaultSalesUnit: boolean;
    unit: { id: string; code: string; nameAr: string };
  }>;
  unitTiers: CatalogTypeaheadUnitTier[];
  barcodeAliases: Array<{
    id: string;
    barcode: string;
    aliasType: string;
    conversionId: string | null;
  }>;
  matchedBy?: "BARCODE_EXACT" | "SKU_EXACT" | "PREFIX" | "WORD" | "CONTAINS" | "RECENT";
}

export interface CatalogTypeaheadSearchParams {
  tenantSlugWhere: string | { in: string[] };
  query?: string | null;
  warehouseId?: string | null;
  sectorType?: "COMMERCIAL" | "HARVEST" | null;
  limit?: number;
  allowEmptyQuery?: boolean;
  includeArchived?: boolean;
  includeOutOfStock?: boolean;
  client?: Prisma.TransactionClient | typeof prisma;
}

export interface CatalogTypeaheadSearchResult {
  items: CatalogTypeaheadItem[];
  totalCatalogCount: number;
  totalMatches: number;
  returnedCount: number;
  truncated: boolean;
  normalizedQuery: string;
}

function scoreCandidateMatch(
  normQuery: string,
  tokens: string[],
  fields: {
    skuNorm: string;
    barcodeNorm: string;
    nameArNorm: string;
    nameEnNorm: string;
    brandNorm: string;
    tagsNorm: string;
    aliasBarcodesNorm: string[];
    convBarcodesNorm: string[];
  }
): { score: number; matchedBy: CatalogTypeaheadItem["matchedBy"] } {
  if (!normQuery) {
    return { score: 1, matchedBy: "RECENT" };
  }

  // 1) Exact barcode / alias / conversion barcode / SKU match
  if (
    fields.barcodeNorm === normQuery ||
    fields.aliasBarcodesNorm.some((b) => b === normQuery) ||
    fields.convBarcodesNorm.some((b) => b === normQuery)
  ) {
    return { score: 1200, matchedBy: "BARCODE_EXACT" };
  }
  if (fields.skuNorm === normQuery) {
    return { score: 1150, matchedBy: "SKU_EXACT" };
  }

  // 2) Prefix matches
  if (
    fields.skuNorm.startsWith(normQuery) ||
    fields.barcodeNorm.startsWith(normQuery) ||
    fields.aliasBarcodesNorm.some((b) => b.startsWith(normQuery)) ||
    fields.convBarcodesNorm.some((b) => b.startsWith(normQuery))
  ) {
    return { score: 950, matchedBy: "PREFIX" };
  }
  if (fields.nameArNorm.startsWith(normQuery) || fields.nameEnNorm.startsWith(normQuery)) {
    return { score: 900, matchedBy: "PREFIX" };
  }
  if (fields.brandNorm && fields.brandNorm.startsWith(normQuery)) {
    return { score: 820, matchedBy: "PREFIX" };
  }

  // 3) Word-boundary start in nameAr / nameEn / brand
  const combinedName = `${fields.nameArNorm} ${fields.nameEnNorm} ${fields.brandNorm}`.trim();
  if (combinedName.includes(` ${normQuery}`)) {
    return { score: 750, matchedBy: "WORD" };
  }

  // 4) Substring matches across primary fields
  if (fields.nameArNorm.includes(normQuery) || fields.nameEnNorm.includes(normQuery)) {
    return { score: 620, matchedBy: "CONTAINS" };
  }
  if (
    fields.skuNorm.includes(normQuery) ||
    fields.barcodeNorm.includes(normQuery) ||
    fields.aliasBarcodesNorm.some((b) => b.includes(normQuery)) ||
    fields.convBarcodesNorm.some((b) => b.includes(normQuery))
  ) {
    return { score: 580, matchedBy: "CONTAINS" };
  }
  if (fields.brandNorm.includes(normQuery) || fields.tagsNorm.includes(normQuery)) {
    return { score: 520, matchedBy: "CONTAINS" };
  }

  // 5) Multi-token match across full searchable blob
  if (tokens.length > 1) {
    const fullBlob = [
      fields.nameArNorm,
      fields.nameEnNorm,
      fields.skuNorm,
      fields.barcodeNorm,
      fields.brandNorm,
      fields.tagsNorm,
      ...fields.aliasBarcodesNorm,
      ...fields.convBarcodesNorm,
    ]
      .filter(Boolean)
      .join(" ");
    if (tokens.every((t) => fullBlob.includes(t))) {
      return { score: 450, matchedBy: "CONTAINS" };
    }
  }

  return { score: 0, matchedBy: undefined };
}

/**
 * Full-catalog, bounded, mobile-safe instant type-ahead search across ALL tenant items
 * (no 1,000/2,500 cap — handles 3,000+ / 10,000+ items in milliseconds).
 * Supports 1-character/letter Arabic & English normalized matching across nameAr, nameEn,
 * sku, barcode/GTIN, conversion barcodes, BarcodeAlias, brand, and tags.
 */
export async function searchTenantCatalogTypeahead(
  params: CatalogTypeaheadSearchParams
): Promise<CatalogTypeaheadSearchResult> {
  const db = params.client || prisma;
  const safeLimit = Math.min(50, Math.max(1, Math.floor(Number(params.limit) || 40)));
  const normQuery = normalizeCatalogSearchText(params.query || "");
  const tokens = normQuery ? normQuery.split(" ").filter(Boolean) : [];
  const requestedWarehouseId = params.warehouseId ? String(params.warehouseId).trim() : null;

  const baseWhere: Prisma.InventoryItemWhereInput = {
    tenantSlug: params.tenantSlugWhere,
    ...(params.sectorType ? { sectorType: params.sectorType } : {}),
    ...(params.includeArchived
      ? {}
      : {
        isActive: true,
        status: { notIn: ["ARCHIVED", "PAUSED"] },
        archivedAt: null,
      }),
  };

  // Appear-on-typing contract: do NOT preload or return a capped catalog slice before the user types >= 1 char
  if (!normQuery && !params.allowEmptyQuery) {
    const totalCatalogCount = await db.inventoryItem.count({ where: baseWhere });
    return {
      items: [],
      totalCatalogCount,
      totalMatches: 0,
      returnedCount: 0,
      truncated: false,
      normalizedQuery: "",
    };
  }

  // Phase 1: Ultra-lightweight projection across ALL tenant items (no heavy galleries/lots/balances)
  const indexRows = await db.inventoryItem.findMany({
    where: baseWhere,
    select: {
      id: true,
      sku: true,
      barcode: true,
      nameAr: true,
      nameEn: true,
      brand: true,
      tagsJson: true,
      updatedAt: true,
      conversions: {
        where: { isActive: true },
        select: { barcode: true },
      },
      barcodeAliases: {
        where: { isActive: true },
        select: { barcode: true },
      },
    },
    orderBy: [{ updatedAt: "desc" }, { nameAr: "asc" }],
  });

  const totalCatalogCount = indexRows.length;
  const scored: Array<{
    id: string;
    score: number;
    matchedBy: CatalogTypeaheadItem["matchedBy"];
    updatedMs: number;
    nameAr: string;
  }> = [];

  for (const row of indexRows) {
    const { score, matchedBy } = scoreCandidateMatch(normQuery, tokens, {
      skuNorm: normalizeCatalogSearchText(row.sku),
      barcodeNorm: normalizeCatalogSearchText(row.barcode),
      nameArNorm: normalizeCatalogSearchText(row.nameAr),
      nameEnNorm: normalizeCatalogSearchText(row.nameEn),
      brandNorm: normalizeCatalogSearchText(row.brand),
      tagsNorm: normalizeCatalogSearchText(parseTagsJson(row.tagsJson).join(" ")),
      aliasBarcodesNorm: (row.barcodeAliases || [])
        .map((a) => normalizeCatalogSearchText(a.barcode))
        .filter(Boolean),
      convBarcodesNorm: (row.conversions || [])
        .map((c) => normalizeCatalogSearchText(c.barcode))
        .filter(Boolean),
    });
    if (score > 0) {
      scored.push({
        id: row.id,
        score,
        matchedBy,
        updatedMs: row.updatedAt.getTime(),
        nameAr: row.nameAr,
      });
    }
  }

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      b.updatedMs - a.updatedMs ||
      a.nameAr.localeCompare(b.nameAr, "ar")
  );

  const totalMatches = scored.length;
  const topScored = scored.slice(0, safeLimit);
  if (topScored.length === 0) {
    return {
      items: [],
      totalCatalogCount,
      totalMatches: 0,
      returnedCount: 0,
      truncated: false,
      normalizedQuery: normQuery,
    };
  }

  const topIds = topScored.map((s) => s.id);
  const rankMetaById = new Map(topScored.map((s, idx) => [s.id, { idx, matchedBy: s.matchedBy }]));

  // Phase 2: Hydrate full multi-unit conversions, warehouse stock buckets, and active aliases ONLY for top N matches
  const hydrated = await db.inventoryItem.findMany({
    where: { id: { in: topIds } },
    select: {
      id: true,
      sku: true,
      barcode: true,
      nameAr: true,
      nameEn: true,
      brand: true,
      tagsJson: true,
      status: true,
      sectorType: true,
      wholesalePrice: true,
      retailPrice: true,
      minSellPrice: true,
      allowPartial: true,
      stepQty: true,
      minOrderQty: true,
      baseUnitId: true,
      defaultWarehouseId: true,
      baseUnit: { select: { id: true, code: true, nameAr: true } },
      conversions: {
        where: { isActive: true },
        orderBy: [{ isDefaultSalesUnit: "desc" }, { sortOrder: "asc" }],
        select: {
          id: true,
          unitId: true,
          unitCode: true,
          unitName: true,
          customUnitLabel: true,
          factorToBase: true,
          multiplierToBase: true,
          barcode: true,
          sellPrice: true,
          bulkUnitPrice: true,
          partialUnitPrice: true,
          allowPartial: true,
          stepQty: true,
          minOrderQty: true,
          isDefaultSalesUnit: true,
          unit: { select: { id: true, code: true, nameAr: true } },
        },
      },
      balances: {
        select: {
          warehouseId: true,
          qtyOnHandBase: true,
          onHandBaseQty: true,
          reservedBaseQty: true,
          outboundStagedBaseQty: true,
        },
      },
      barcodeAliases: {
        where: { isActive: true },
        select: {
          id: true,
          barcode: true,
          aliasType: true,
          conversionId: true,
        },
      },
    },
  });

  const enriched: CatalogTypeaheadItem[] = hydrated
    .map((item) => {
      const targetWhId = requestedWarehouseId || item.defaultWarehouseId || null;

      let totalOnHand = 0;
      let totalReserved = 0;
      let totalStaged = 0;
      let whOnHand = 0;
      let whReserved = 0;
      let whStaged = 0;
      let foundTargetWhBalance = false;

      for (const b of item.balances) {
        const legacyOnHand = toDecimalNumber(b.qtyOnHandBase, 0);
        const phase2OnHand = toDecimalNumber(b.onHandBaseQty, 0);
        const effOnHand = phase2OnHand === 0 && legacyOnHand !== 0 ? legacyOnHand : phase2OnHand;
        const res = Math.max(0, toDecimalNumber(b.reservedBaseQty, 0));
        const stg = Math.max(0, toDecimalNumber(b.outboundStagedBaseQty, 0));

        totalOnHand = dAdd(totalOnHand, effOnHand, 4);
        totalReserved = dAdd(totalReserved, res, 4);
        totalStaged = dAdd(totalStaged, stg, 4);

        if (targetWhId && b.warehouseId === targetWhId) {
          foundTargetWhBalance = true;
          whOnHand = dAdd(whOnHand, effOnHand, 4);
          whReserved = dAdd(whReserved, res, 4);
          whStaged = dAdd(whStaged, stg, 4);
        }
      }

      const totalAvailable = round4Decimal(
        dSub(totalOnHand, dAdd(totalReserved, totalStaged, 4), 4)
      );
      const warehouseAvailable = requestedWarehouseId
        ? round4Decimal(dSub(whOnHand, dAdd(whReserved, whStaged, 4), 4))
        : foundTargetWhBalance
          ? round4Decimal(dSub(whOnHand, dAdd(whReserved, whStaged, 4), 4))
          : totalAvailable;

      const wholesalePrice = round2Decimal(toDecimalNumber(item.wholesalePrice, 0));
      const retailPrice = round2Decimal(toDecimalNumber(item.retailPrice, 0));
      const minSellPrice = round2Decimal(toDecimalNumber(item.minSellPrice, 0));
      const baseCode = String(item.baseUnit?.code || "PIECE").toUpperCase();
      const baseLabel = item.baseUnit?.nameAr || "حبة";
      const basePartialPrice = retailPrice > 0 ? retailPrice : wholesalePrice;

      const conversions = item.conversions.map((c) => {
        const factor = Math.max(
          0.0001,
          toDecimalNumber(c.multiplierToBase, 0) > 0 && toDecimalNumber(c.multiplierToBase, 1) !== 1
            ? toDecimalNumber(c.multiplierToBase, 1)
            : toDecimalNumber(c.factorToBase, 1)
        );
        const uCode = String(c.unitCode || c.unit?.code || "CARTON").toUpperCase();
        const uLabel = c.unitName || c.customUnitLabel || c.unit?.nameAr || (factor > 1 ? "كرتون" : baseLabel);
        const rawBulk = toDecimalNumber(c.bulkUnitPrice ?? c.sellPrice, 0);
        const bulkP =
          rawBulk > 0
            ? round2Decimal(rawBulk)
            : factor > 1 && wholesalePrice > 0
              ? wholesalePrice
              : round2Decimal(basePartialPrice * factor);
        const rawPartial = toDecimalNumber(c.partialUnitPrice, 0);
        const partialP =
          rawPartial > 0
            ? round2Decimal(rawPartial)
            : basePartialPrice > 0
              ? basePartialPrice
              : factor > 0
                ? round2Decimal(bulkP / factor)
                : 0;
        return {
          id: c.id,
          unitId: c.unitId,
          unitCode: uCode,
          unitName: uLabel,
          factorToBase: factor,
          multiplierToBase: factor,
          barcode: c.barcode ?? null,
          sellPrice: bulkP,
          bulkUnitPrice: bulkP,
          partialUnitPrice: partialP,
          allowPartial: item.allowPartial !== false && c.allowPartial !== false,
          stepQty: Math.max(0.0001, toDecimalNumber(c.stepQty, 1)),
          minOrderQty: Math.max(0.0001, toDecimalNumber(c.minOrderQty, 1)),
          isDefaultSalesUnit: Boolean(c.isDefaultSalesUnit),
          unit: {
            id: c.unit?.id || c.unitId,
            code: c.unit?.code || uCode,
            nameAr: c.unit?.nameAr || uLabel,
          },
        };
      });

      const itemAllowPartial = item.allowPartial !== false;
      const itemStepQty = Math.max(0.0001, toDecimalNumber(item.stepQty, 1));
      const itemMinOrderQty = Math.max(0.0001, toDecimalNumber(item.minOrderQty, 1));

      const unitTiers: CatalogTypeaheadUnitTier[] = [];
      for (const c of conversions) {
        unitTiers.push({
          conversionId: c.id,
          unitId: c.unitId,
          unitCode: c.unitCode,
          unitLabel: c.unitName,
          multiplierToBase: c.multiplierToBase,
          factorToBase: c.factorToBase,
          barcode: c.barcode,
          bulkUnitPrice: c.bulkUnitPrice,
          partialUnitPrice: c.partialUnitPrice,
          unitPrice: c.multiplierToBase > 1 ? c.bulkUnitPrice : c.partialUnitPrice,
          isDefaultSalesUnit: c.isDefaultSalesUnit,
          allowPartial: c.allowPartial,
          stepQty: c.stepQty,
          minOrderQty: c.minOrderQty,
        });
      }
      if (!unitTiers.some((t) => t.unitId === item.baseUnitId || t.unitCode === baseCode)) {
        unitTiers.push({
          conversionId: null,
          unitId: item.baseUnitId,
          unitCode: baseCode,
          unitLabel: baseLabel,
          multiplierToBase: 1,
          factorToBase: 1,
          barcode: item.barcode ?? null,
          bulkUnitPrice: wholesalePrice || basePartialPrice,
          partialUnitPrice: basePartialPrice,
          unitPrice: basePartialPrice,
          isDefaultSalesUnit: unitTiers.length === 0,
          allowPartial: itemAllowPartial,
          stepQty: itemStepQty,
          minOrderQty: itemMinOrderQty,
        });
      }
      unitTiers.sort((a, b) => {
        if (a.isDefaultSalesUnit !== b.isDefaultSalesUnit) return a.isDefaultSalesUnit ? -1 : 1;
        return b.multiplierToBase - a.multiplierToBase;
      });

      const meta = rankMetaById.get(item.id);
      return {
        id: item.id,
        sku: item.sku,
        barcode: item.barcode ?? null,
        nameAr: item.nameAr,
        nameEn: item.nameEn,
        brand: item.brand ?? null,
        tags: parseTagsJson(item.tagsJson),
        status: item.status,
        sectorType: item.sectorType,
        wholesalePrice,
        retailPrice,
        minSellPrice,
        allowPartial: itemAllowPartial,
        stepQty: itemStepQty,
        minOrderQty: itemMinOrderQty,
        baseUnitId: item.baseUnitId,
        baseUnit: {
          id: item.baseUnit?.id || item.baseUnitId,
          code: baseCode,
          nameAr: baseLabel,
        },
        defaultWarehouseId: item.defaultWarehouseId ?? null,
        warehouseId: targetWhId,
        onHandBaseQty: round4Decimal(requestedWarehouseId ? whOnHand : totalOnHand),
        reservedBaseQty: round4Decimal(requestedWarehouseId ? whReserved : totalReserved),
        outboundStagedBaseQty: round4Decimal(requestedWarehouseId ? whStaged : totalStaged),
        availableBaseQty: warehouseAvailable,
        warehouseAvailableBaseQty: warehouseAvailable,
        totalAvailableBaseQty: totalAvailable,
        conversions,
        unitTiers,
        barcodeAliases: item.barcodeAliases.map((a) => ({
          id: a.id,
          barcode: a.barcode,
          aliasType: a.aliasType,
          conversionId: a.conversionId ?? null,
        })),
        matchedBy: meta?.matchedBy,
      };
    })
    .filter((it) => (params.includeOutOfStock === false ? it.availableBaseQty > 0 : true));

  enriched.sort(
    (a, b) => (rankMetaById.get(a.id)?.idx ?? 9999) - (rankMetaById.get(b.id)?.idx ?? 9999)
  );

  return {
    items: enriched,
    totalCatalogCount,
    totalMatches,
    returnedCount: enriched.length,
    truncated: totalMatches > enriched.length,
    normalizedQuery: normQuery,
  };
}
