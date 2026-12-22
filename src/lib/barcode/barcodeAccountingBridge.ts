/**
 * Accounting-, Stock-Bucket- & Core-2-Connected Barcode Bridge
 * ---------------------------------------------------------------------------
 * Extends existing engines (`stockBucketEngine`, `multiUnitInventoryEngine`,
 * `periodEngine`, `ledgerService`, `inventoryGlBridge`, `unifiedCatalogService`,
 * `ImmutableAuditLog`) without creating duplicate stock or GL systems.
 */
import type { Prisma } from "@prisma/client";
import { assertCommercialPostingDateOpenTx } from "@/lib/accounting/periodEngine";
import { parseAccountingSettings } from "@/lib/accountingSettings";
import { postJournalEntry, recordAuditDiffTx } from "@/lib/accounting/ledgerService";
import { resolveInventoryGlAccountSpec } from "@/lib/inventoryGlBridge";
import {
  adjustStockBucketTx,
  commitOutboundDispatchBucketTx,
  receiveStockBucketTx,
  stageOutboundBucketTx,
  type StockBucketActor,
  type StockBucketState,
} from "@/lib/inventory/stockBucketEngine";
import {
  convertToBaseQty,
  evaluateExpiryStatus,
  formatStorageLocationPath,
  sortLotsForFefoPick,
} from "@/lib/multiUnitInventoryEngine";
import { normalizeCatalogBarcode, syncInventoryItemToPortalBoardTx } from "@/lib/catalog/unifiedCatalogService";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import { dAdd, dMul, dSub, round2Decimal, round4Decimal, toDecimalNumber } from "@/lib/decimalMath";
import {
  detectBarcodeSymbology,
  generateBarcodeValue,
  normalizeAliasType,
  normalizeSymbology,
  parseGs1Barcode,
  resolveBarcodeCandidates,
  stripScanAffixes,
  validateBarcode,
  type BarcodeAliasType,
  type BarcodeResolutionCandidate,
  type BarcodeResolutionResult,
  type BarcodeSymbology,
} from "@/lib/barcode/barcodeEngine";

type Tx = Prisma.TransactionClient;

export interface BarcodeActor extends StockBucketActor {
  tenantSlug: string;
}

export type BarcodeLookupContext =
  | "INVENTORY"
  | "GRN"
  | "PICK_PACK"
  | "DISPATCH_POD"
  | "RETURN_QC"
  | "POS_SALE"
  | "CLIENT_PORTAL";

export type BarcodeScanOperationMode =
  | "LOOKUP_ONLY"
  | "GRN_RECEIVE"
  | "STOCK_ADJUST_IN"
  | "STOCK_ADJUST_OUT"
  | "PICK_PACK"
  | "DISPATCH_POD"
  | "RETURN_QC"
  | "POS_SALE_LOOKUP";

const COST_AUTHORIZED_ROLES = new Set([
  "SUPER_ADMIN",
  "CHIEF_ACCOUNTANT",
  "PROCUREMENT_OFFICER",
  "PROJECT_MANAGER",
  "EXTERNAL_AUDITOR",
]);

/**
 * RBAC + zero-leakage gate for internal purchase cost / WAC visibility.
 * Client portal contexts NEVER receive internal cost or margin fields.
 */
export function canViewBarcodeInternalCost(
  userRole?: string | null,
  context?: BarcodeLookupContext
): boolean {
  if (context === "CLIENT_PORTAL") return false;
  const role = String(userRole || "").trim().toUpperCase();
  return COST_AUTHORIZED_ROLES.has(role);
}

/**
 * Strips any internal cost / margin keys when returning barcode data to client portal
 * or non-cost-authorized users.
 */
export function sanitizeBarcodeCandidateForPortal(
  candidate: BarcodeResolutionCandidate
): BarcodeResolutionCandidate {
  const clone: BarcodeResolutionCandidate = { ...candidate };
  delete clone.purchasePrice;
  delete clone.avgUnitCostBase;
  return clone;
}

function summarizeBalances(
  balances: Array<{
    warehouseId: string;
    qtyOnHandBase?: Prisma.Decimal | number | null;
    onHandBaseQty?: Prisma.Decimal | number | null;
    reservedBaseQty?: Prisma.Decimal | number | null;
    outboundStagedBaseQty?: Prisma.Decimal | number | null;
    avgUnitCostBase?: Prisma.Decimal | number | null;
    whZone?: string | null;
    zoneLocation?: string | null;
    zoneBin?: string | null;
    warehouse?: { id: string; nameAr: string } | null;
  }>,
  warehouseId?: string | null
) {
  const scoped = warehouseId
    ? balances.filter((b) => b.warehouseId === warehouseId)
    : balances;
  let onHand = 0;
  let reserved = 0;
  let staged = 0;
  let weightedCostNum = 0;
  let primaryBal = scoped[0] || balances[0] || null;

  for (const b of scoped) {
    const legacy = toDecimalNumber(b.qtyOnHandBase, 0);
    const p2 = toDecimalNumber(b.onHandBaseQty, 0);
    const effOnHand = p2 === 0 && legacy !== 0 ? legacy : p2;
    const res = Math.max(0, toDecimalNumber(b.reservedBaseQty, 0));
    const stg = Math.max(0, toDecimalNumber(b.outboundStagedBaseQty, 0));
    const cost = Math.max(0, toDecimalNumber(b.avgUnitCostBase, 0));
    onHand = dAdd(onHand, effOnHand, 4);
    reserved = dAdd(reserved, res, 4);
    staged = dAdd(staged, stg, 4);
    if (effOnHand > 0) {
      weightedCostNum = dAdd(weightedCostNum, dMul(effOnHand, cost, 4), 4);
    }
    if (!primaryBal || (effOnHand > 0 && toDecimalNumber(primaryBal.onHandBaseQty, 0) <= 0)) {
      primaryBal = b;
    }
  }

  const available = dSub(onHand, dAdd(reserved, staged, 4), 4);
  const avgUnitCostBase =
    onHand > 0
      ? round4Decimal(weightedCostNum / onHand)
      : round4Decimal(toDecimalNumber(primaryBal?.avgUnitCostBase, 0));

  return {
    onHandBaseQty: round4Decimal(onHand),
    reservedBaseQty: round4Decimal(reserved),
    outboundStagedBaseQty: round4Decimal(staged),
    availableBaseQty: round4Decimal(available),
    avgUnitCostBase,
    warehouseName: primaryBal?.warehouse?.nameAr ?? null,
    whZone: primaryBal?.whZone ?? null,
    zoneLocation: primaryBal?.zoneLocation ?? null,
    zoneBin: primaryBal?.zoneBin ?? null,
  };
}

/**
 * Looks up a scanned barcode (including GS1-128 AIs) across primary item barcodes,
 * packaging-tier (`ItemUnitConversion`) barcodes, `ItemVariant` barcodes, `BarcodeAlias`
 * history, and SKU fallback within the active tenant scope.
 */
export async function lookupBarcodeInTenantTx(
  tx: Tx,
  params: {
    tenantSlug: string;
    rawCode: string;
    warehouseId?: string | null;
    context?: BarcodeLookupContext;
    includeCost?: boolean;
    userRole?: string | null;
  }
): Promise<BarcodeResolutionResult> {
  const { cleaned } = stripScanAffixes(params.rawCode);
  const gs1 = parseGs1Barcode(params.rawCode);
  const normalized = normalizeCatalogBarcode(cleaned) || cleaned;
  const includeCost =
    params.includeCost !== undefined
      ? params.includeCost && params.context !== "CLIENT_PORTAL"
      : canViewBarcodeInternalCost(params.userRole, params.context);

  if (!normalized) {
    return resolveBarcodeCandidates(params.rawCode, []);
  }

  const searchCodes = Array.from(
    new Set(
      [
        normalized,
        cleaned,
        gs1.gtin14,
        gs1.ean13,
      ]
        .map((c) => normalizeCatalogBarcode(c))
        .filter((c): c is string => Boolean(c))
    )
  );

  const itemInclude = {
    baseUnit: true,
    defaultWarehouse: true,
    conversions: { include: { unit: true }, orderBy: { sortOrder: "asc" as const } },
    balances: { include: { warehouse: true } },
    variants: true,
  };

  const [directItems, directConversions, directVariants, aliases, skuItems] = await Promise.all([
    tx.inventoryItem.findMany({
      where: {
        tenantSlug: params.tenantSlug,
        barcode: { in: searchCodes },
      },
      include: itemInclude,
      take: 25,
    }),
    tx.itemUnitConversion.findMany({
      where: {
        barcode: { in: searchCodes },
        item: { tenantSlug: params.tenantSlug },
      },
      include: {
        unit: true,
        item: { include: itemInclude },
      },
      take: 25,
    }),
    tx.itemVariant.findMany({
      where: {
        tenantSlug: params.tenantSlug,
        OR: [{ barcode: { in: searchCodes } }, { sku: { in: searchCodes } }],
      },
      include: {
        item: { include: itemInclude },
      },
      take: 25,
    }),
    tx.barcodeAlias.findMany({
      where: {
        tenantSlug: params.tenantSlug,
        isActive: true,
        barcode: { in: searchCodes },
      },
      include: {
        conversion: { include: { unit: true } },
        item: { include: itemInclude },
      },
      take: 30,
    }),
    tx.inventoryItem.findMany({
      where: {
        tenantSlug: params.tenantSlug,
        sku: { in: searchCodes },
      },
      include: itemInclude,
      take: 10,
    }),
  ]);

  const touchedItemIds = Array.from(
    new Set([
      ...directItems.map((i) => i.id),
      ...directConversions.map((c) => c.item.id),
      ...directVariants.map((v) => v.item.id),
      ...aliases.map((a) => a.item.id),
      ...skuItems.map((i) => i.id),
    ])
  );

  const openLots =
    touchedItemIds.length > 0
      ? await tx.inventoryLot.findMany({
          where: {
            itemId: { in: touchedItemIds },
            ...(params.warehouseId ? { warehouseId: params.warehouseId } : {}),
            currentQuantity: { gt: 0 },
          },
          orderBy: [{ receivedDate: "asc" }, { createdAt: "asc" }],
          take: 120,
        })
      : [];

  const warehouseIds = Array.from(
    new Set(openLots.map((l) => l.warehouseId).filter((w): w is string => Boolean(w)))
  );
  const warehouseRows =
    warehouseIds.length > 0
      ? await tx.warehouse.findMany({
          where: { id: { in: warehouseIds } },
          select: { id: true, nameAr: true },
        })
      : [];
  const whNameById = new Map(warehouseRows.map((w) => [w.id, w.nameAr]));

  const fefoByItemId = new Map<string, BarcodeResolutionCandidate["fefoLotHint"]>();
  for (const itemId of touchedItemIds) {
    const itemLots = openLots.filter((l) => l.itemId === itemId);
    const ordered = sortLotsForFefoPick(itemLots);
    const top = ordered[0] || itemLots[0] || null;
    if (top) {
      const exp = evaluateExpiryStatus(top.expiresAt);
      fefoByItemId.set(itemId, {
        lotId: top.id,
        lotNumber: top.lotNumber,
        batchCode: top.batchCode ?? null,
        expiresAt: top.expiresAt ?? null,
        expiryStatus: exp.status,
        daysRemaining: exp.daysRemaining,
        currentQuantity: round4Decimal(toDecimalNumber(top.currentQuantity, 0)),
        locationPath:
          formatStorageLocationPath({
            warehouseName: top.warehouseId ? whNameById.get(top.warehouseId) : null,
            whZone: top.whZone,
            zoneLocation: top.zoneLocation,
            zoneBin: top.zoneBin,
          }) || null,
      });
    }
  }

  const buildCandidate = (args: {
    matchSource: BarcodeResolutionCandidate["matchSource"];
    matchedBarcode: string;
    item: (typeof directItems)[number];
    conversion?: (typeof directConversions)[number] | (typeof aliases)[number]["conversion"] | null;
    variant?: (typeof directVariants)[number] | null;
    aliasId?: string | null;
    aliasType?: BarcodeAliasType | null;
  }): BarcodeResolutionCandidate => {
    const bal = summarizeBalances(args.item.balances, params.warehouseId);
    const fefo = fefoByItemId.get(args.item.id) ?? null;
    const whZone = bal.whZone || args.item.whZone || null;
    const zoneLocation = bal.zoneLocation || args.item.zoneLocation || null;
    const zoneBin = bal.zoneBin || args.item.zoneBin || null;
    const locationPath =
      fefo?.locationPath ||
      formatStorageLocationPath({
        warehouseName: bal.warehouseName || args.item.defaultWarehouse?.nameAr,
        whZone,
        zoneLocation,
        zoneBin,
      }) ||
      null;

    const conv = args.conversion ?? null;
    const mult = conv
      ? Math.max(0.0001, toDecimalNumber(conv.multiplierToBase ?? conv.factorToBase, 1))
      : args.variant
        ? Math.max(0.0001, toDecimalNumber(args.variant.multiplierToBase, 1))
        : 1;
    const unitId = conv?.unitId || args.item.baseUnitId;
    const unitCode = (
      conv?.unitCode ||
      conv?.unit?.code ||
      args.variant?.unitCode ||
      args.item.baseUnit?.code ||
      "PIECE"
    ).toUpperCase();
    const unitLabel =
      conv?.unitName ||
      conv?.customUnitLabel ||
      conv?.unit?.nameAr ||
      args.item.baseUnit?.nameAr ||
      "حبة";

    const wholesaleBase = round2Decimal(toDecimalNumber(args.item.wholesalePrice, 0));
    const retailBase = round2Decimal(toDecimalNumber(args.item.retailPrice, wholesaleBase));
    const bulkUnitPrice = conv
      ? round2Decimal(toDecimalNumber(conv.bulkUnitPrice ?? conv.sellPrice, wholesaleBase * mult))
      : args.variant?.bulkPriceOverride !== null && args.variant?.bulkPriceOverride !== undefined
        ? round2Decimal(toDecimalNumber(args.variant.bulkPriceOverride, wholesaleBase * mult))
        : round2Decimal(wholesaleBase * mult);
    const partialUnitPrice = conv
      ? round2Decimal(toDecimalNumber(conv.partialUnitPrice, retailBase))
      : args.variant?.partialPriceOverride !== null && args.variant?.partialPriceOverride !== undefined
        ? round2Decimal(toDecimalNumber(args.variant.partialPriceOverride, retailBase))
        : retailBase;

    const candidate: BarcodeResolutionCandidate = {
      matchSource: args.matchSource,
      matchedBarcode: args.matchedBarcode,
      aliasId: args.aliasId ?? null,
      aliasType: args.aliasType ?? null,
      itemId: args.item.id,
      sku: args.item.sku,
      nameAr: args.item.nameAr,
      nameEn: args.item.nameEn,
      conversionId: conv?.id ?? null,
      unitId,
      unitCode,
      unitLabel,
      multiplierToBase: round4Decimal(mult),
      variantId: args.variant?.id ?? null,
      variantSku: args.variant?.sku ?? null,
      variantTitleAr: args.variant?.titleAr ?? null,
      bulkUnitPrice,
      partialUnitPrice,
      wholesalePrice: wholesaleBase,
      retailPrice: retailBase,
      availableBaseQty: bal.availableBaseQty,
      onHandBaseQty: bal.onHandBaseQty,
      reservedBaseQty: bal.reservedBaseQty,
      outboundStagedBaseQty: bal.outboundStagedBaseQty,
      locationPath,
      whZone,
      zoneLocation,
      zoneBin,
      fefoLotHint: fefo,
    };

    if (includeCost) {
      candidate.purchasePrice = round2Decimal(toDecimalNumber(args.item.purchasePrice, 0));
      candidate.avgUnitCostBase = bal.avgUnitCostBase;
    }

    return includeCost ? candidate : sanitizeBarcodeCandidateForPortal(candidate);
  };

  const candidates: BarcodeResolutionCandidate[] = [];

  for (const conv of directConversions) {
    candidates.push(
      buildCandidate({
        matchSource: "UNIT_TIER",
        matchedBarcode: conv.barcode || normalized,
        item: conv.item,
        conversion: conv,
      })
    );
  }
  for (const variant of directVariants) {
    candidates.push(
      buildCandidate({
        matchSource: "VARIANT",
        matchedBarcode: variant.barcode || variant.sku,
        item: variant.item,
        variant,
      })
    );
  }
  for (const item of directItems) {
    candidates.push(
      buildCandidate({
        matchSource: "ITEM_PRIMARY",
        matchedBarcode: item.barcode || normalized,
        item,
      })
    );
    // If item has packaging tiers without dedicated barcodes and user scanned item primary code,
    // keep primary item match clean (conversionId = null -> base unit) unless tier itself matched.
  }
  for (const alias of aliases) {
    candidates.push(
      buildCandidate({
        matchSource: "ALIAS",
        matchedBarcode: alias.barcode,
        item: alias.item,
        conversion: alias.conversion ?? null,
        aliasId: alias.id,
        aliasType: normalizeAliasType(alias.aliasType),
      })
    );
  }
  if (candidates.length === 0) {
    for (const item of skuItems) {
      candidates.push(
        buildCandidate({
          matchSource: "SKU_FALLBACK",
          matchedBarcode: item.sku,
          item,
        })
      );
    }
  }

  return resolveBarcodeCandidates(params.rawCode, candidates);
}

/**
 * Finds a guaranteed unique, check-digit-valid barcode within the tenant scope
 * across `InventoryItem.barcode` and `ItemUnitConversion.barcode`.
 */
export async function generateUniqueTenantBarcodeTx(
  tx: Tx,
  params: {
    tenantSlug: string;
    symbology?: BarcodeSymbology;
    prefix?: string;
    sku?: string;
    tierCode?: string;
    packagingIndicator?: number;
    batchCode?: string;
    expiresAt?: string;
    excludeBarcodes?: Set<string>;
  }
): Promise<string> {
  const symbology = normalizeSymbology(params.symbology, "EAN13");
  for (let attempt = 0; attempt < 24; attempt++) {
    const candidate = generateBarcodeValue({
      symbology,
      prefix: params.prefix,
      tenantSlug: params.tenantSlug,
      sku: params.sku,
      tierCode: params.tierCode,
      packagingIndicator: params.packagingIndicator,
      batchCode: params.batchCode,
      expiresAt: params.expiresAt,
      seed: `${params.tenantSlug}|${params.sku || ""}|${params.tierCode || ""}|${attempt}|${Date.now()}|${Math.random().toString(36).slice(2, 8)}`,
    });
    const norm = normalizeCatalogBarcode(candidate) || candidate;
    if (params.excludeBarcodes?.has(norm)) continue;

    const [itemHit, convHit] = await Promise.all([
      tx.inventoryItem.findFirst({
        where: { tenantSlug: params.tenantSlug, barcode: norm },
        select: { id: true },
      }),
      tx.itemUnitConversion.findFirst({
        where: { barcode: norm, item: { tenantSlug: params.tenantSlug } },
        select: { id: true },
      }),
    ]);
    if (!itemHit && !convHit) return norm;
  }
  throw new Error("BARCODE_GENERATION_EXHAUSTED: تعذر توليد باركود فريد بعد عدة محاولات.");
}

/**
 * Issues a new primary barcode or recodes an existing item/packaging-tier barcode.
 * - Enforces `periodLockDate` / closed accounting periods via `assertCommercialPostingDateOpenTx`.
 * - Preserves `oldBarcode` as a `RECODED` `BarcodeAlias` (unless explicitly disabled).
 * - Writes an append-only `ImmutableAuditLog` (`oldBarcode -> newBarcode`, actor, reason, tenantSlug).
 * - NEVER mutates any posted `JournalEntry` rows.
 */
export async function issueOrRecodeBarcodeTx(
  tx: Tx,
  params: {
    tenantSlug: string;
    itemId: string;
    conversionId?: string | null;
    newBarcode?: string | null;
    symbology?: BarcodeSymbology;
    prefix?: string;
    generateIfMissing?: boolean;
    reason: string;
    preserveOldAsAlias?: boolean;
    postingDate?: Date | string;
    actor: BarcodeActor;
  }
): Promise<{
  itemId: string;
  sku: string;
  conversionId: string | null;
  oldBarcode: string | null;
  newBarcode: string;
  symbology: BarcodeSymbology;
  preservedAliasId: string | null;
  auditActionType: "BARCODE_ISSUE" | "BARCODE_RECODE";
}> {
  await assertCommercialPostingDateOpenTx(tx, params.postingDate || new Date());

  const reason = String(params.reason || "").trim();
  if (!reason) {
    throw new Error("RECODE_REASON_REQUIRED: يجب إدخال سبب موثق لإصدار أو إعادة ترميز الباركود.");
  }

  const item = await tx.inventoryItem.findFirst({
    where: { id: params.itemId, tenantSlug: params.tenantSlug },
    include: {
      baseUnit: true,
      conversions: { include: { unit: true } },
    },
  });
  if (!item) {
    throw new Error("ITEM_NOT_FOUND: الصنف غير موجود ضمن نطاق المنشأة الحالي.");
  }

  const conversion = params.conversionId
    ? item.conversions.find((c) => c.id === params.conversionId) || null
    : null;
  if (params.conversionId && !conversion) {
    throw new Error("CONVERSION_NOT_FOUND: وحدة التعبئة المحددة غير مرتبطة بهذا الصنف.");
  }

  const requestedSymbology = normalizeSymbology(
    params.symbology,
    conversion && toDecimalNumber(conversion.multiplierToBase ?? conversion.factorToBase, 1) > 1
      ? "ITF14"
      : "EAN13"
  );

  let targetBarcode = normalizeCatalogBarcode(params.newBarcode);
  let resolvedSymbology = requestedSymbology;

  if (!targetBarcode) {
    if (!params.generateIfMissing) {
      throw new Error("BARCODE_VALUE_REQUIRED: يجب إدخال قيمة الباركود الجديد أو تفعيل التوليد التلقائي.");
    }
    targetBarcode = await generateUniqueTenantBarcodeTx(tx, {
      tenantSlug: params.tenantSlug,
      symbology: requestedSymbology,
      prefix: params.prefix,
      sku: item.sku,
      tierCode: conversion?.unitCode || conversion?.unit?.code || item.baseUnit?.code,
      batchCode: undefined,
      expiresAt: item.expiryDate ?? undefined,
    });
  } else {
    const check = validateBarcode(targetBarcode, params.symbology ? requestedSymbology : undefined);
    if (!check.valid) {
      throw new Error(`INVALID_BARCODE: ${check.errorMessageAr || check.errorMessageEn || "باركود غير صالح"}`);
    }
    targetBarcode = normalizeCatalogBarcode(check.normalized) || check.normalized;
    resolvedSymbology = check.detectedSymbology;
  }

  const oldBarcode = conversion ? normalizeCatalogBarcode(conversion.barcode) : normalizeCatalogBarcode(item.barcode);
  if (oldBarcode === targetBarcode) {
    throw new Error("BARCODE_UNCHANGED: الباركود الجديد مطابق للباركود الحالي.");
  }

  // Ensure primary barcode uniqueness across tenant items & unit conversions
  const [itemCollision, convCollision] = await Promise.all([
    tx.inventoryItem.findFirst({
      where: {
        tenantSlug: params.tenantSlug,
        barcode: targetBarcode,
        ...(conversion ? {} : { id: { not: item.id } }),
      },
      select: { id: true, sku: true, nameAr: true },
    }),
    tx.itemUnitConversion.findFirst({
      where: {
        barcode: targetBarcode,
        item: { tenantSlug: params.tenantSlug },
        ...(conversion ? { id: { not: conversion.id } } : {}),
      },
      include: { item: { select: { sku: true, nameAr: true } } },
    }),
  ]);
  if (itemCollision) {
    throw new Error(
      `DUPLICATE_BARCODE_DB: الباركود (${targetBarcode}) مسجل مسبقاً كباركود رئيسي للصنف "${itemCollision.nameAr}" (${itemCollision.sku}).`
    );
  }
  if (convCollision) {
    throw new Error(
      `DUPLICATE_BARCODE_DB: الباركود (${targetBarcode}) مسجل مسبقاً لوحدة تعبئة في الصنف "${convCollision.item.nameAr}" (${convCollision.item.sku}).`
    );
  }

  if (conversion) {
    await tx.itemUnitConversion.update({
      where: { id: conversion.id },
      data: { barcode: targetBarcode },
    });
  } else {
    await tx.inventoryItem.update({
      where: { id: item.id },
      data: { barcode: targetBarcode },
    });
  }

  let preservedAliasId: string | null = null;
  if (oldBarcode && params.preserveOldAsAlias !== false) {
    const existingAlias = await tx.barcodeAlias.findFirst({
      where: {
        tenantSlug: params.tenantSlug,
        itemId: item.id,
        conversionId: conversion?.id ?? null,
        barcode: oldBarcode,
      },
      select: { id: true },
    });
    if (existingAlias) {
      await tx.barcodeAlias.update({
        where: { id: existingAlias.id },
        data: { isActive: true, aliasType: "RECODED", note: `سابق قبل إعادة الترميز: ${reason}` },
      });
      preservedAliasId = existingAlias.id;
    } else {
      const createdAlias = await tx.barcodeAlias.create({
        data: {
          tenantSlug: params.tenantSlug,
          itemId: item.id,
          conversionId: conversion?.id ?? null,
          barcode: oldBarcode,
          symbology: detectBarcodeSymbology(oldBarcode),
          aliasType: "RECODED",
          note: `باركود سابق قبل إعادة الترميز (${reason})`,
          isActive: true,
          createdById: params.actor.userId ?? null,
          createdByName: params.actor.userDisplay,
        },
      });
      preservedAliasId = createdAlias.id;
    }
  }

  const auditActionType: "BARCODE_ISSUE" | "BARCODE_RECODE" = oldBarcode ? "BARCODE_RECODE" : "BARCODE_ISSUE";
  const tierLabel = conversion
    ? ` [Tier:${conversion.unitName || conversion.unitCode || conversion.id} ×${toDecimalNumber(conversion.multiplierToBase ?? conversion.factorToBase, 1)}]`
    : "";

  await appendAuditLogTx(tx, {
    userId: params.actor.userId ?? null,
    userDisplay: params.actor.userDisplay,
    userRole: params.actor.userRole,
    actionType: auditActionType,
    entityReference: `Item:${item.sku}${conversion ? `:Tier:${conversion.unitCode || conversion.id}` : ""}`,
    details: `[tenant:${params.tenantSlug}] ${oldBarcode || "(NONE)"} -> ${targetBarcode} (${resolvedSymbology})${tierLabel} | actor:${params.actor.userDisplay} | reason:${reason}`,
  });

  await recordAuditDiffTx(tx, {
    userId: params.actor.userId,
    action: "UPDATE",
    entity: conversion ? "ItemUnitConversion" : "InventoryItem",
    entityId: conversion ? conversion.id : item.id,
    before: { barcode: oldBarcode },
    after: { barcode: targetBarcode, symbology: resolvedSymbology },
    note: `${auditActionType}: ${oldBarcode || "(NONE)"} -> ${targetBarcode} (${reason})`,
  });

  await syncInventoryItemToPortalBoardTx(tx, {
    itemId: item.id,
    actor: params.actor,
  });

  return {
    itemId: item.id,
    sku: item.sku,
    conversionId: conversion?.id ?? null,
    oldBarcode,
    newBarcode: targetBarcode,
    symbology: resolvedSymbology,
    preservedAliasId,
    auditActionType,
  };
}

/**
 * Bulk-issues unique check-digit-valid barcodes for tenant items currently missing a primary barcode.
 */
export async function bulkIssueMissingBarcodesTx(
  tx: Tx,
  params: {
    tenantSlug: string;
    itemIds?: string[];
    symbology?: BarcodeSymbology;
    prefix?: string;
    reason?: string;
    postingDate?: Date | string;
    actor: BarcodeActor;
  }
) {
  await assertCommercialPostingDateOpenTx(tx, params.postingDate || new Date());
  const symbology = normalizeSymbology(params.symbology, "EAN13");
  const reason = String(params.reason || "إصدار جماعي تلقائي للأصناف بدون باركود").trim();

  const missingItems = await tx.inventoryItem.findMany({
    where: {
      tenantSlug: params.tenantSlug,
      isActive: true,
      OR: [{ barcode: null }, { barcode: "" }],
      ...(params.itemIds && params.itemIds.length > 0 ? { id: { in: params.itemIds } } : {}),
    },
    select: { id: true, sku: true, nameAr: true },
    take: 250,
  });

  const issued: Array<{ itemId: string; sku: string; nameAr: string; barcode: string }> = [];
  for (const it of missingItems) {
    const res = await issueOrRecodeBarcodeTx(tx, {
      tenantSlug: params.tenantSlug,
      itemId: it.id,
      symbology,
      prefix: params.prefix,
      generateIfMissing: true,
      reason,
      postingDate: params.postingDate,
      actor: params.actor,
    });
    issued.push({ itemId: it.id, sku: it.sku, nameAr: it.nameAr, barcode: res.newBarcode });
  }

  return { count: issued.length, symbology, issued };
}

/**
 * Adds or deactivates a tenant-scoped `BarcodeAlias` (`SUPPLIER`, `LEGACY`, `PACK`, `RECODED`).
 */
export async function manageBarcodeAliasTx(
  tx: Tx,
  params: {
    tenantSlug: string;
    action: "ADD" | "DEACTIVATE";
    itemId?: string;
    conversionId?: string | null;
    variantId?: string | null;
    barcode?: string;
    aliasType?: BarcodeAliasType;
    symbology?: BarcodeSymbology;
    note?: string | null;
    aliasId?: string;
    postingDate?: Date | string;
    actor: BarcodeActor;
  }
) {
  await assertCommercialPostingDateOpenTx(tx, params.postingDate || new Date());

  if (params.action === "DEACTIVATE") {
    if (!params.aliasId) throw new Error("ALIAS_ID_REQUIRED: معرف الباركود البديل مطلوب.");
    const existing = await tx.barcodeAlias.findFirst({
      where: { id: params.aliasId, tenantSlug: params.tenantSlug },
      include: { item: { select: { sku: true } } },
    });
    if (!existing) throw new Error("ALIAS_NOT_FOUND: الباركود البديل غير موجود ضمن نطاق المنشأة.");

    const updated = await tx.barcodeAlias.update({
      where: { id: existing.id },
      data: { isActive: false },
    });

    await appendAuditLogTx(tx, {
      userId: params.actor.userId ?? null,
      userDisplay: params.actor.userDisplay,
      userRole: params.actor.userRole,
      actionType: "BARCODE_ALIAS_DEACTIVATE",
      entityReference: `Item:${existing.item.sku}`,
      details: `[tenant:${params.tenantSlug}] تعطيل باركود بديل ${existing.barcode} (${existing.aliasType})`,
    });
    return updated;
  }

  if (!params.itemId) throw new Error("ITEM_ID_REQUIRED: معرف الصنف مطلوب.");
  const item = await tx.inventoryItem.findFirst({
    where: { id: params.itemId, tenantSlug: params.tenantSlug },
    select: { id: true, sku: true },
  });
  if (!item) throw new Error("ITEM_NOT_FOUND: الصنف غير موجود ضمن نطاق المنشأة.");

  const normBarcode = normalizeCatalogBarcode(params.barcode);
  if (!normBarcode) throw new Error("BARCODE_VALUE_REQUIRED: قيمة الباركود البديل مطلوبة.");

  const aliasType = normalizeAliasType(params.aliasType, "SUPPLIER");
  const symbology = params.symbology
    ? normalizeSymbology(params.symbology)
    : detectBarcodeSymbology(normBarcode);

  const existing = await tx.barcodeAlias.findFirst({
    where: {
      tenantSlug: params.tenantSlug,
      itemId: item.id,
      conversionId: params.conversionId ?? null,
      barcode: normBarcode,
    },
  });

  const saved = existing
    ? await tx.barcodeAlias.update({
        where: { id: existing.id },
        data: {
          aliasType,
          symbology,
          note: params.note?.trim() || existing.note,
          isActive: true,
        },
      })
    : await tx.barcodeAlias.create({
        data: {
          tenantSlug: params.tenantSlug,
          itemId: item.id,
          conversionId: params.conversionId ?? null,
          variantId: params.variantId ?? null,
          barcode: normBarcode,
          symbology,
          aliasType,
          note: params.note?.trim() || null,
          isActive: true,
          createdById: params.actor.userId ?? null,
          createdByName: params.actor.userDisplay,
        },
      });

  await appendAuditLogTx(tx, {
    userId: params.actor.userId ?? null,
    userDisplay: params.actor.userDisplay,
    userRole: params.actor.userRole,
    actionType: "BARCODE_ALIAS_ADD",
    entityReference: `Item:${item.sku}`,
    details: `[tenant:${params.tenantSlug}] إضافة باركود بديل ${normBarcode} (${aliasType}/${symbology})${params.note ? ` — ${params.note}` : ""}`,
  });

  return saved;
}

/**
 * Executes a barcode-driven operational mutation across Stock Buckets, InventoryLot,
 * Core 2 GRN/Pick/Dispatch/Returns, POS lookup, and balanced double-entry GL postings.
 */
export async function executeScanOperationTx(
  tx: Tx,
  params: {
    tenantSlug: string;
    mode: BarcodeScanOperationMode;
    rawCode: string;
    selectedItemId?: string | null;
    selectedConversionId?: string | null;
    selectedVariantId?: string | null;
    warehouseId?: string | null;
    enteredQty?: number;
    unitCostBase?: number;
    referenceType?: string | null;
    referenceId?: string | null;
    batchCode?: string | null;
    expiresAt?: string | null;
    whZone?: string | null;
    zoneLocation?: string | null;
    zoneBin?: string | null;
    fromUnreserved?: boolean;
    postGl?: boolean;
    postingDate?: Date | string;
    notes?: string | null;
    actor: BarcodeActor;
  }
): Promise<{
  mode: BarcodeScanOperationMode;
  resolution: BarcodeResolutionResult;
  chosenMatch: BarcodeResolutionCandidate | null;
  requiresDisambiguation: boolean;
  enteredQty: number;
  multiplierToBase: number;
  baseQty: number;
  stockBucket?: StockBucketState | null;
  journalEntry?: { id: string; entryNumber: string; status: string } | null;
  auditActionLogged: boolean;
}> {
  const contextMap: Record<BarcodeScanOperationMode, BarcodeLookupContext> = {
    LOOKUP_ONLY: "INVENTORY",
    GRN_RECEIVE: "GRN",
    STOCK_ADJUST_IN: "INVENTORY",
    STOCK_ADJUST_OUT: "INVENTORY",
    PICK_PACK: "PICK_PACK",
    DISPATCH_POD: "DISPATCH_POD",
    RETURN_QC: "RETURN_QC",
    POS_SALE_LOOKUP: "POS_SALE",
  };

  const resolution = await lookupBarcodeInTenantTx(tx, {
    tenantSlug: params.tenantSlug,
    rawCode: params.rawCode,
    warehouseId: params.warehouseId,
    context: contextMap[params.mode],
    userRole: params.actor.userRole,
  });

  let chosen: BarcodeResolutionCandidate | null = null;
  if (params.selectedItemId) {
    chosen =
      resolution.matches.find(
        (m) =>
          m.itemId === params.selectedItemId &&
          (params.selectedConversionId ? m.conversionId === params.selectedConversionId : true) &&
          (params.selectedVariantId ? m.variantId === params.selectedVariantId : true)
      ) ||
      resolution.matches.find((m) => m.itemId === params.selectedItemId) ||
      null;
  } else if (resolution.matchKind === "EXACT_SINGLE") {
    chosen = resolution.primaryMatch;
  }

  if (resolution.matchKind === "NOT_FOUND" || (!chosen && resolution.needsDisambiguation)) {
    return {
      mode: params.mode,
      resolution,
      chosenMatch: chosen,
      requiresDisambiguation: resolution.needsDisambiguation,
      enteredQty: params.enteredQty ?? 1,
      multiplierToBase: chosen?.multiplierToBase ?? 1,
      baseQty: 0,
      stockBucket: null,
      journalEntry: null,
      auditActionLogged: false,
    };
  }

  const target = chosen!;
  const enteredQty = Math.max(0.0001, Number(params.enteredQty ?? resolution.gs1.quantity ?? 1) || 1);
  const baseQty = convertToBaseQty(enteredQty, target.multiplierToBase);

  if (params.mode === "LOOKUP_ONLY" || params.mode === "POS_SALE_LOOKUP") {
    return {
      mode: params.mode,
      resolution,
      chosenMatch: target,
      requiresDisambiguation: false,
      enteredQty,
      multiplierToBase: target.multiplierToBase,
      baseQty,
      stockBucket: null,
      journalEntry: null,
      auditActionLogged: false,
    };
  }

  await assertCommercialPostingDateOpenTx(tx, params.postingDate || new Date());

  // Resolve target warehouse
  let warehouseId = params.warehouseId?.trim() || "";
  if (!warehouseId) {
    const itemRow = await tx.inventoryItem.findUnique({
      where: { id: target.itemId },
      select: { defaultWarehouseId: true },
    });
    warehouseId = itemRow?.defaultWarehouseId || "";
  }
  if (!warehouseId) {
    const defWh = await tx.warehouse.findFirst({
      where: { isActive: true },
      orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
      select: { id: true },
    });
    warehouseId = defWh?.id || "";
  }
  if (!warehouseId) {
    throw new Error("WAREHOUSE_REQUIRED: يجب تحديد المستودع لتنفيذ حركة الباركود.");
  }

  const itemRow = await tx.inventoryItem.findUniqueOrThrow({ where: { id: target.itemId } });
  const whRow = await tx.warehouse.findUnique({ where: { id: warehouseId }, select: { id: true, nameAr: true, costCenterId: true } });
  const settingsRow = await tx.systemSettings.findUnique({ where: { id: "default" } });
  const controlAccounts = parseAccountingSettings(settingsRow).controlAccounts;
  const invSpec = resolveInventoryGlAccountSpec(itemRow, controlAccounts);

  const effectiveBatch = params.batchCode?.trim() || resolution.gs1.batchCode || null;
  const effectiveExpiry = params.expiresAt?.trim() || resolution.gs1.expiresAt || null;
  const postingDate = params.postingDate ? new Date(params.postingDate) : new Date();
  const refTag = params.referenceId?.trim() || `SCAN-${target.sku}`;

  let stockBucket: StockBucketState | null = null;
  let journalEntry: { id: string; entryNumber: string; status: string } | null = null;

  if (params.mode === "GRN_RECEIVE" || params.mode === "STOCK_ADJUST_IN" || params.mode === "RETURN_QC") {
    const unitCostBase =
      params.unitCostBase !== undefined && params.unitCostBase >= 0
        ? round4Decimal(params.unitCostBase)
        : round4Decimal(toDecimalNumber(itemRow.purchasePrice, 0));

    stockBucket = await receiveStockBucketTx(tx, {
      tenantSlug: params.tenantSlug,
      itemId: target.itemId,
      warehouseId,
      variantId: target.variantId,
      qtyBase: baseQty,
      unitCostBase,
      movementType: params.mode === "GRN_RECEIVE" ? "PURCHASE_IN" : "ADJUSTMENT_IN",
      referenceType:
        params.referenceType ||
        (params.mode === "GRN_RECEIVE" ? "BARCODE_GRN" : params.mode === "RETURN_QC" ? "BARCODE_RETURN" : "BARCODE_ADJUST"),
      referenceId: refTag,
      batchCode: effectiveBatch,
      expiresAt: effectiveExpiry,
      whZone: params.whZone ?? target.whZone,
      zoneLocation: params.zoneLocation ?? target.zoneLocation,
      zoneBin: params.zoneBin ?? target.zoneBin,
      postingDate,
      notes:
        params.notes?.trim() ||
        `مسح باركود (${params.mode}): ${target.sku} × ${enteredQty} ${target.unitLabel} (${baseQty} أساسي)`,
      actor: params.actor,
    });

    const totalVal = round2Decimal(dMul(baseQty, unitCostBase, 4));
    if (params.postGl !== false && totalVal > 0.005) {
      const creditCode =
        params.mode === "GRN_RECEIVE"
          ? controlAccounts.grnClearingAccount || "215101"
          : params.mode === "RETURN_QC"
            ? controlAccounts.cogsInventoryAccount || controlAccounts.cogsAccount || "512201"
            : controlAccounts.inventoryShrinkageAccount || "512301";

      const posted = await postJournalEntry({
        tx,
        date: postingDate,
        reference: `BC-${params.mode}-${refTag}`.slice(0, 60),
        narrationAr: `قيد استلام/توريد عبر الباركود (${params.mode}): ${target.nameAr} × ${enteredQty} ${target.unitLabel}`,
        narrationEn: `Barcode ${params.mode}: ${target.sku} x ${baseQty} base`,
        sourceType: "INVENTORY_MOVEMENT",
        sourceId: refTag,
        costCenterId: whRow?.costCenterId ?? null,
        createdById: params.actor.userId ?? undefined,
        status: "POSTED",
        skipApprovalCheck: true,
        lines: [
          {
            ...invSpec,
            debit: totalVal,
            costCenterId: whRow?.costCenterId ?? null,
            memo: `وارد مخزني بالباركود: ${target.sku} (${baseQty})`,
          },
          {
            accountCode: creditCode,
            credit: totalVal,
            costCenterId: whRow?.costCenterId ?? null,
            memo:
              params.mode === "GRN_RECEIVE"
                ? `وسيط بضاعة مستلمة لم تفوتر (${refTag})`
                : params.mode === "RETURN_QC"
                  ? `عكس تكلفة بضاعة مرتجعة (${refTag})`
                  : `فروق جرد/زيادة مخزنية بالباركود (${refTag})`,
          },
        ],
      });
      journalEntry = { id: posted.id, entryNumber: posted.entryNumber, status: posted.status };
    }
  } else if (params.mode === "STOCK_ADJUST_OUT") {
    stockBucket = await adjustStockBucketTx(tx, {
      tenantSlug: params.tenantSlug,
      itemId: target.itemId,
      warehouseId,
      variantId: target.variantId,
      deltaBaseQty: -baseQty,
      postingDate,
      notes:
        params.notes?.trim() ||
        `تخفيض/تسوية مخزون عبر الباركود: ${target.sku} -${enteredQty} ${target.unitLabel}`,
      actor: params.actor,
    });

    const totalVal = round2Decimal(dMul(baseQty, stockBucket.avgUnitCostBase, 4));
    if (params.postGl !== false && totalVal > 0.005) {
      const posted = await postJournalEntry({
        tx,
        date: postingDate,
        reference: `BC-ADJ-OUT-${refTag}`.slice(0, 60),
        narrationAr: `قيد تسوية/صرف مخزني بالباركود: ${target.nameAr} × ${enteredQty} ${target.unitLabel}`,
        narrationEn: `Barcode Stock Adjustment Out: ${target.sku} x ${baseQty}`,
        sourceType: "INVENTORY_MOVEMENT",
        sourceId: refTag,
        costCenterId: whRow?.costCenterId ?? null,
        createdById: params.actor.userId ?? undefined,
        status: "POSTED",
        skipApprovalCheck: true,
        lines: [
          {
            accountCode: controlAccounts.inventoryShrinkageAccount || "512301",
            debit: totalVal,
            costCenterId: whRow?.costCenterId ?? null,
            memo: `تسوية نقص/تالف بالباركود: ${target.sku}`,
          },
          {
            ...invSpec,
            credit: totalVal,
            costCenterId: whRow?.costCenterId ?? null,
            memo: `تخفيض مخزون بالباركود: ${target.sku} (-${baseQty})`,
          },
        ],
      });
      journalEntry = { id: posted.id, entryNumber: posted.entryNumber, status: posted.status };
    }
  } else if (params.mode === "PICK_PACK") {
    stockBucket = await stageOutboundBucketTx(tx, {
      tenantSlug: params.tenantSlug,
      itemId: target.itemId,
      warehouseId,
      variantId: target.variantId,
      qtyBase: baseQty,
      fromUnreserved: params.fromUnreserved !== false,
      postingDate,
      referenceId: refTag,
      actor: params.actor,
    });
  } else if (params.mode === "DISPATCH_POD") {
    stockBucket = await commitOutboundDispatchBucketTx(tx, {
      tenantSlug: params.tenantSlug,
      itemId: target.itemId,
      warehouseId,
      variantId: target.variantId,
      qtyBase: baseQty,
      postingDate,
      referenceType: params.referenceType || "BARCODE_DISPATCH",
      referenceId: refTag,
      notes:
        params.notes?.trim() ||
        `صرف وتسليم بالباركود (${refTag}): ${target.sku} × ${enteredQty} ${target.unitLabel}`,
      actor: params.actor,
    });

    const totalCost = round2Decimal(stockBucket.totalCost ?? dMul(baseQty, stockBucket.avgUnitCostBase, 4));
    if (params.postGl !== false && totalCost > 0.005) {
      const posted = await postJournalEntry({
        tx,
        date: postingDate,
        reference: `BC-DISP-${refTag}`.slice(0, 60),
        narrationAr: `قيد تكلفة مبيعات/صرف شحنة بالباركود (${refTag}): ${target.nameAr}`,
        narrationEn: `Barcode Dispatch COGS: ${target.sku} x ${baseQty}`,
        sourceType: "INVENTORY_MOVEMENT",
        sourceId: refTag,
        costCenterId: whRow?.costCenterId ?? null,
        createdById: params.actor.userId ?? undefined,
        status: "POSTED",
        skipApprovalCheck: true,
        lines: [
          {
            accountCode: controlAccounts.cogsInventoryAccount || controlAccounts.cogsAccount || "512201",
            debit: totalCost,
            costCenterId: whRow?.costCenterId ?? null,
            memo: `تكلفة صرف بالباركود (${refTag})`,
          },
          {
            ...invSpec,
            credit: totalCost,
            costCenterId: whRow?.costCenterId ?? null,
            memo: `منصرف مخزني بالباركود (${target.sku})`,
          },
        ],
      });
      journalEntry = { id: posted.id, entryNumber: posted.entryNumber, status: posted.status };
    }
  }

  await appendAuditLogTx(tx, {
    userId: params.actor.userId ?? null,
    userDisplay: params.actor.userDisplay,
    userRole: params.actor.userRole,
    actionType: "BARCODE_SCAN_ACTION",
    entityReference: `${params.mode}:${target.sku}:${refTag}`,
    details: `[tenant:${params.tenantSlug}] code=${target.matchedBarcode} | unit=${target.unitLabel} (×${target.multiplierToBase}) | qty=${enteredQty} (base=${baseQty}) | wh=${whRow?.nameAr || warehouseId}${effectiveBatch ? ` | lot=${effectiveBatch}` : ""}${journalEntry ? ` | JV=${journalEntry.entryNumber}` : ""}`,
  });

  return {
    mode: params.mode,
    resolution,
    chosenMatch: target,
    requiresDisambiguation: false,
    enteredQty,
    multiplierToBase: target.multiplierToBase,
    baseQty,
    stockBucket,
    journalEntry,
    auditActionLogged: true,
  };
}

export type BarcodeWorkbenchFilter =
  | "ALL"
  | "MISSING_BARCODE"
  | "COLLISION_OR_ALIAS"
  | "NEAR_EXPIRY"
  | "BATCH_TRACKED";

/**
 * Returns the Barcode Control Panel workbench dataset: filtered items, packaging-tier
 * barcodes, aliases, FEFO expiry status, warehouse options, and immutable recode audit trail.
 */
export async function getBarcodeControlOverviewTx(
  tx: Tx,
  params: {
    tenantSlug: string;
    filter?: BarcodeWorkbenchFilter;
    warehouseId?: string | null;
    search?: string | null;
    nearExpiryDays?: number;
    includeCost?: boolean;
    auditLimit?: number;
  }
) {
  const filter = params.filter || "ALL";
  const search = (params.search || "").trim().toLowerCase();
  const nearExpiryDays = Math.max(1, params.nearExpiryDays ?? 30);

  const [items, warehouses, allAliases, openLots, auditRows] = await Promise.all([
    tx.inventoryItem.findMany({
      where: {
        tenantSlug: params.tenantSlug,
        isActive: true,
      },
      include: {
        baseUnit: true,
        category: true,
        defaultWarehouse: true,
        conversions: { include: { unit: true }, orderBy: { sortOrder: "asc" } },
        balances: { include: { warehouse: true } },
        barcodeAliases: { orderBy: { createdAt: "desc" } },
      },
      orderBy: { updatedAt: "desc" },
      take: 300,
    }),
    tx.warehouse.findMany({
      where: { isActive: true },
      orderBy: [{ isDefault: "desc" }, { nameAr: "asc" }],
      select: { id: true, code: true, nameAr: true, nameEn: true },
    }),
    tx.barcodeAlias.findMany({
      where: { tenantSlug: params.tenantSlug, isActive: true },
      select: { barcode: true, itemId: true },
    }),
    tx.inventoryLot.findMany({
      where: {
        currentQuantity: { gt: 0 },
        ...(params.warehouseId ? { warehouseId: params.warehouseId } : {}),
      },
      orderBy: [{ expiresAt: "asc" }, { receivedDate: "asc" }],
      take: 500,
    }),
    tx.immutableAuditLog.findMany({
      where: {
        actionType: {
          in: [
            "BARCODE_ISSUE",
            "BARCODE_RECODE",
            "BARCODE_ALIAS_ADD",
            "BARCODE_ALIAS_DEACTIVATE",
            "BARCODE_AUTO_RECODE",
            "BARCODE_SCAN_ACTION",
          ],
        },
        details: { contains: `[tenant:${params.tenantSlug}]` },
      },
      orderBy: { createdAt: "desc" },
      take: Math.min(200, Math.max(10, params.auditLimit ?? 60)),
    }),
  ]);

  // Detect any shared/colliding barcodes across aliases or items
  const barcodeUsageCounts = new Map<string, number>();
  for (const it of items) {
    const b = normalizeCatalogBarcode(it.barcode);
    if (b) barcodeUsageCounts.set(b, (barcodeUsageCounts.get(b) || 0) + 1);
    for (const c of it.conversions) {
      const cb = normalizeCatalogBarcode(c.barcode);
      if (cb) barcodeUsageCounts.set(cb, (barcodeUsageCounts.get(cb) || 0) + 1);
    }
  }
  for (const al of allAliases) {
    const ab = normalizeCatalogBarcode(al.barcode);
    if (ab) barcodeUsageCounts.set(ab, (barcodeUsageCounts.get(ab) || 0) + 1);
  }

  const lotsByItem = new Map<string, typeof openLots>();
  for (const l of openLots) {
    if (!l.itemId) continue;
    const arr = lotsByItem.get(l.itemId) || [];
    arr.push(l);
    lotsByItem.set(l.itemId, arr);
  }

  const enriched = items.map((it) => {
    const bal = summarizeBalances(it.balances, params.warehouseId);
    const itemLots = sortLotsForFefoPick(lotsByItem.get(it.id) || [], { excludeExpired: false });
    const nearestLot = itemLots[0] || null;
    const expiryEval = evaluateExpiryStatus(nearestLot?.expiresAt || it.expiryDate, { nearExpiryDays });
    const activeAliases = it.barcodeAliases.filter((a) => a.isActive);
    const primaryCode = normalizeCatalogBarcode(it.barcode);
    const hasCollisionOrAlias =
      activeAliases.length > 0 ||
      Boolean(primaryCode && (barcodeUsageCounts.get(primaryCode) || 0) > 1) ||
      it.conversions.some((c) => {
        const cb = normalizeCatalogBarcode(c.barcode);
        return Boolean(cb && (barcodeUsageCounts.get(cb) || 0) > 1);
      });

    const locationPath =
      formatStorageLocationPath({
        warehouseName: bal.warehouseName || it.defaultWarehouse?.nameAr,
        whZone: bal.whZone || it.whZone,
        zoneLocation: bal.zoneLocation || it.zoneLocation,
        zoneBin: bal.zoneBin || it.zoneBin,
      }) || null;

    return {
      id: it.id,
      sku: it.sku,
      barcode: it.barcode || null,
      symbology: it.barcode ? detectBarcodeSymbology(it.barcode) : null,
      nameAr: it.nameAr,
      nameEn: it.nameEn,
      categoryName: it.category?.nameAr ?? null,
      baseUnitCode: it.baseUnit?.code || "PIECE",
      baseUnitLabel: it.baseUnit?.nameAr || "حبة",
      defaultWarehouseId: it.defaultWarehouseId,
      defaultWarehouseName: it.defaultWarehouse?.nameAr ?? null,
      locationPath,
      wholesalePrice: round2Decimal(toDecimalNumber(it.wholesalePrice, 0)),
      retailPrice: round2Decimal(toDecimalNumber(it.retailPrice, 0)),
      ...(params.includeCost
        ? {
            purchasePrice: round2Decimal(toDecimalNumber(it.purchasePrice, 0)),
            avgUnitCostBase: bal.avgUnitCostBase,
          }
        : {}),
      onHandBaseQty: bal.onHandBaseQty,
      reservedBaseQty: bal.reservedBaseQty,
      outboundStagedBaseQty: bal.outboundStagedBaseQty,
      availableBaseQty: bal.availableBaseQty,
      trackBatchOrLot: it.trackBatchOrLot,
      trackExpiry: it.trackExpiry,
      nearestBatchCode: nearestLot?.batchCode || nearestLot?.lotNumber || null,
      nearestExpiresAt: expiryEval.expiresAt,
      expiryStatus: expiryEval.status,
      daysRemaining: expiryEval.daysRemaining,
      hasMissingBarcode: !primaryCode,
      hasCollisionOrAlias,
      conversions: it.conversions.map((c) => ({
        id: c.id,
        unitId: c.unitId,
        unitCode: c.unitCode || c.unit?.code || "PACK",
        unitLabel: c.unitName || c.customUnitLabel || c.unit?.nameAr || "وحدة",
        multiplierToBase: round4Decimal(toDecimalNumber(c.multiplierToBase ?? c.factorToBase, 1)),
        barcode: c.barcode || null,
        symbology: c.barcode ? detectBarcodeSymbology(c.barcode) : null,
        bulkUnitPrice: c.bulkUnitPrice !== null ? round2Decimal(toDecimalNumber(c.bulkUnitPrice, 0)) : null,
        partialUnitPrice: c.partialUnitPrice !== null ? round2Decimal(toDecimalNumber(c.partialUnitPrice, 0)) : null,
      })),
      aliases: activeAliases.map((a) => ({
        id: a.id,
        barcode: a.barcode,
        aliasType: a.aliasType,
        symbology: a.symbology,
        conversionId: a.conversionId,
        note: a.note,
        createdAt: a.createdAt.toISOString(),
        createdByName: a.createdByName,
      })),
    };
  });

  const filtered = enriched.filter((row) => {
    if (params.warehouseId) {
      const inWh =
        row.defaultWarehouseId === params.warehouseId ||
        row.onHandBaseQty > 0 ||
        (lotsByItem.get(row.id) || []).some((l) => l.warehouseId === params.warehouseId);
      if (!inWh) return false;
    }
    if (filter === "MISSING_BARCODE" && !row.hasMissingBarcode) return false;
    if (filter === "COLLISION_OR_ALIAS" && !row.hasCollisionOrAlias) return false;
    if (filter === "NEAR_EXPIRY" && row.expiryStatus !== "NEAR_EXPIRY" && row.expiryStatus !== "EXPIRED") {
      return false;
    }
    if (filter === "BATCH_TRACKED" && !row.trackBatchOrLot && !row.nearestBatchCode) return false;
    if (search) {
      const hay = [
        row.sku,
        row.barcode || "",
        row.nameAr,
        row.nameEn,
        row.nearestBatchCode || "",
        ...row.conversions.map((c) => `${c.barcode || ""} ${c.unitLabel}`),
        ...row.aliases.map((a) => a.barcode),
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });

  return {
    stats: {
      totalItems: enriched.length,
      missingBarcodeCount: enriched.filter((r) => r.hasMissingBarcode).length,
      collisionOrAliasCount: enriched.filter((r) => r.hasCollisionOrAlias).length,
      nearExpiryCount: enriched.filter((r) => r.expiryStatus === "NEAR_EXPIRY" || r.expiryStatus === "EXPIRED").length,
      batchTrackedCount: enriched.filter((r) => r.trackBatchOrLot || Boolean(r.nearestBatchCode)).length,
      totalTierBarcodes: enriched.reduce((sum, r) => sum + r.conversions.filter((c) => Boolean(c.barcode)).length, 0),
      totalActiveAliases: enriched.reduce((sum, r) => sum + r.aliases.length, 0),
    },
    warehouses,
    items: filtered,
    auditLogs: auditRows.map((a) => ({
      id: a.id,
      timestamp: a.timestamp,
      actionType: a.actionType,
      entityReference: a.entityReference,
      userDisplay: a.userDisplay,
      userRole: a.userRole,
      details: a.details,
      sha256Hash: a.sha256Hash,
      createdAt: a.createdAt.toISOString(),
    })),
  };
}
