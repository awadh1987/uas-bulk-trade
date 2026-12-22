import crypto from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { normalizeArabicDigits, slugifyLookupCode } from "@/lib/multiUnitInventoryEngine";
import {
  ensureDefaultCategoriesSeeded,
  ensureDefaultUomsSeeded,
  ensureDefaultWarehousesSeeded,
} from "@/lib/inventory/defaultSeedHelpers";
import {
  resolveDefaultUnitForSector,
} from "@/lib/sectorTerminology";
import { countLinkedRecordsTx } from "@/lib/masterLifecycle";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import { assertCommercialPostingDateOpenTx } from "@/lib/accounting/periodEngine";
import { recordAuditDiffTx, reverseJournalEntry } from "@/lib/accounting/ledgerService";
import { round2Decimal, round4Decimal, toDecimalNumber } from "@/lib/decimalMath";

type Db = Prisma.TransactionClient | typeof prisma;

export class CatalogConflictError extends Error {
  code: "DUPLICATE_SKU_DB" | "DUPLICATE_BARCODE_DB";
  status: number;

  constructor(code: "DUPLICATE_SKU_DB" | "DUPLICATE_BARCODE_DB", message: string) {
    super(message);
    this.name = "CatalogConflictError";
    this.code = code;
    this.status = 409;
  }
}

export function isCatalogConflictError(err: unknown): err is CatalogConflictError {
  return (
    err instanceof CatalogConflictError ||
    (Boolean(err) &&
      typeof err === "object" &&
      "name" in (err as Record<string, unknown>) &&
      (err as Record<string, unknown>).name === "CatalogConflictError")
  );
}

export function normalizeCatalogSku(raw: unknown): string {
  const cleaned = normalizeArabicDigits(String(raw ?? ""))
    .trim()
    .replace(/\s+/g, "-")
    .toUpperCase();
  return cleaned;
}

export function normalizeCatalogBarcode(raw: unknown): string | null {
  const cleaned = normalizeArabicDigits(String(raw ?? ""))
    .trim()
    .toUpperCase();
  return cleaned || null;
}

export async function validateSkuAndBarcodeConflictTx(
  tx: Db,
  params: {
    id?: string | null;
    sku: string;
    barcode?: string | null;
    unitBarcodes?: Array<string | null | undefined>;
    duplicatePolicy?: "REJECT" | "UPDATE" | "SKIP";
  }
): Promise<{
  normalizedSku: string;
  normalizedBarcode: string | null;
  matchedExistingItemId: string | null;
}> {
  const normalizedSku = normalizeCatalogSku(params.sku);
  const normalizedBarcode = normalizeCatalogBarcode(params.barcode);
  const policy = params.duplicatePolicy ?? (params.id ? "UPDATE" : "REJECT");

  let targetId: string | null = params.id ? String(params.id).trim() || null : null;

  if (normalizedSku) {
    const existingSku = await tx.inventoryItem.findUnique({
      where: { sku: normalizedSku },
      select: { id: true, sku: true, nameAr: true },
    });
    if (existingSku && existingSku.id !== targetId) {
      if (targetId || policy === "REJECT") {
        throw new CatalogConflictError(
          "DUPLICATE_SKU_DB",
          `رمز الصنف (SKU: ${normalizedSku}) مستخدم مسبقاً للصنف "${existingSku.nameAr}". يرجى استخدام رمز مختلف.`
        );
      }
      if (policy === "UPDATE") {
        targetId = existingSku.id;
      }
    }
  }

  const allBarcodes = Array.from(
    new Set(
      [normalizedBarcode, ...(params.unitBarcodes || []).map((b) => normalizeCatalogBarcode(b))]
        .filter((b): b is string => Boolean(b))
    )
  );

  if (allBarcodes.length > 0) {
    const itemConflict = await tx.inventoryItem.findFirst({
      where: {
        barcode: { in: allBarcodes },
        ...(targetId ? { id: { not: targetId } } : {}),
      },
      select: { id: true, sku: true, nameAr: true, barcode: true },
    });
    if (itemConflict) {
      throw new CatalogConflictError(
        "DUPLICATE_BARCODE_DB",
        `الباركود (${itemConflict.barcode}) مسجل مسبقاً للصنف "${itemConflict.nameAr}" (${itemConflict.sku}).`
      );
    }

    const convConflict = await tx.itemUnitConversion.findFirst({
      where: {
        barcode: { in: allBarcodes },
        ...(targetId ? { itemId: { not: targetId } } : {}),
      },
      include: {
        item: { select: { id: true, sku: true, nameAr: true } },
      },
    });
    if (convConflict) {
      throw new CatalogConflictError(
        "DUPLICATE_BARCODE_DB",
        `الباركود (${convConflict.barcode}) مسجل مسبقاً لوحدة تعبئة في الصنف "${convConflict.item.nameAr}" (${convConflict.item.sku}).`
      );
    }
  }

  return {
    normalizedSku,
    normalizedBarcode,
    matchedExistingItemId: targetId,
  };
}

export async function ensureItemDefaultStockBucketTx(
  tx: Db,
  params: {
    tenantSlug?: string;
    itemId: string;
    defaultWarehouseId?: string | null;
    purchasePrice?: number;
  }
): Promise<string | null> {
  const tenantSlug = params.tenantSlug || "default";
  let whId = params.defaultWarehouseId ? String(params.defaultWarehouseId).trim() : "";
  if (!whId) {
    const defaultWh = await tx.warehouse.findFirst({
      where: { isActive: true },
      orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
      select: { id: true },
    });
    whId = defaultWh?.id || "";
  }
  if (!whId) return null;

  await tx.stockBalance.upsert({
    where: { itemId_warehouseId: { itemId: params.itemId, warehouseId: whId } },
    update: {},
    create: {
      tenantSlug,
      itemId: params.itemId,
      warehouseId: whId,
      qtyOnHandBase: 0,
      onHandBaseQty: 0,
      reservedBaseQty: 0,
      outboundStagedBaseQty: 0,
      availableBaseQty: 0,
      avgUnitCostBase: round4Decimal(Math.max(0, Number(params.purchasePrice || 0))),
    },
  });

  return whId;
}

function computeBalanceAvailable(balances: Array<{
  qtyOnHandBase?: Prisma.Decimal | number | null;
  onHandBaseQty?: Prisma.Decimal | number | null;
  reservedBaseQty?: Prisma.Decimal | number | null;
  outboundStagedBaseQty?: Prisma.Decimal | number | null;
  availableBaseQty?: Prisma.Decimal | number | null;
}>): number {
  let total = 0;
  for (const b of balances) {
    const legacy = toDecimalNumber(b.qtyOnHandBase, 0);
    const phase2OnHand = toDecimalNumber(b.onHandBaseQty, 0);
    const reserved = Math.max(0, toDecimalNumber(b.reservedBaseQty, 0));
    const staged = Math.max(0, toDecimalNumber(b.outboundStagedBaseQty, 0));
    const effOnHand = phase2OnHand === 0 && legacy !== 0 ? legacy : phase2OnHand;
    const avail = Math.max(0, effOnHand - reserved - staged);
    total += avail;
  }
  return round4Decimal(total);
}

export async function syncInventoryItemToPortalBoardTx(
  tx: Db,
  params: {
    itemId: string;
    publishToPortal?: boolean;
    freshnessLabel?: string;
    actor?: { userId?: string | null; userDisplay?: string };
  }
): Promise<{ boardItemIds: string[] }> {
  const item = await tx.inventoryItem.findUnique({
    where: { id: params.itemId },
    include: {
      baseUnit: true,
      category: true,
      defaultWarehouse: true,
      conversions: { orderBy: { sortOrder: "asc" }, include: { unit: true } },
      balances: true,
    },
  });
  if (!item) return { boardItemIds: [] };

  const now = new Date();
  const todayIso = now.toISOString().slice(0, 10);
  const totalAvailable = computeBalanceAvailable(item.balances);
  const sectorType =
    String(item.sectorType || "COMMERCIAL").toUpperCase() === "HARVEST"
      ? "HARVEST"
      : "COMMERCIAL";
  const defUnit = resolveDefaultUnitForSector(sectorType);

  const activeConvs = (item.conversions || []).filter((c) => c.isActive !== false);
  const bulkConv =
    activeConvs.find((c) => c.isDefaultSalesUnit && toDecimalNumber(c.multiplierToBase ?? c.factorToBase, 1) > 1) ||
    activeConvs
      .slice()
      .sort(
        (a, b) =>
          toDecimalNumber(b.multiplierToBase ?? b.factorToBase, 1) -
          toDecimalNumber(a.multiplierToBase ?? a.factorToBase, 1)
      )[0];

  const mult = bulkConv
    ? Math.max(0.0001, toDecimalNumber(bulkConv.multiplierToBase ?? bulkConv.factorToBase, 1))
    : 1;
  const unitCode = (
    bulkConv?.unitCode ||
    bulkConv?.unit?.code ||
    item.baseUnit?.code ||
    defUnit.code
  )
    .trim()
    .toUpperCase();
  const unitLabel =
    bulkConv?.unitName ||
    bulkConv?.customUnitLabel ||
    bulkConv?.unit?.nameAr ||
    item.baseUnit?.nameAr ||
    defUnit.labelAr;

  const wholesaleBase = Math.max(0, toDecimalNumber(item.wholesalePrice, 0));
  const retailBase = Math.max(0, toDecimalNumber(item.retailPrice, wholesaleBase));
  const bulkPrice = bulkConv
    ? Math.max(0, toDecimalNumber(bulkConv.bulkUnitPrice ?? bulkConv.sellPrice, wholesaleBase * mult))
    : Math.max(0, wholesaleBase || retailBase);
  const partialPrice = bulkConv
    ? Math.max(0, toDecimalNumber(bulkConv.partialUnitPrice, retailBase || bulkPrice))
    : retailBase;

  const saleMode =
    item.allowBulk && item.allowPartial
      ? "BOTH"
      : item.allowPartial
        ? "PARTIAL"
        : "BULK";

  const isInactiveItem = !item.isActive || item.status === "ARCHIVED" || item.status === "PAUSED";
  const threshold = Math.max(0, toDecimalNumber(item.minStockAlert, 5));
  const availabilityStatus =
    isInactiveItem || item.status === "OUT_OF_STOCK"
      ? "UNAVAILABLE"
      : totalAvailable <= 0
        ? "LIMITED"
        : totalAvailable <= threshold
          ? "LIMITED"
          : "AVAILABLE";

  let linkedCards = await tx.portalCatalogBoardItem.findMany({
    where: { inventoryItemId: item.id },
  });

  if (linkedCards.length === 0) {
    const unlinkedMatch = await tx.portalCatalogBoardItem.findFirst({
      where: {
        inventoryItemId: null,
        harvestBatchId: null,
        sku: item.sku,
      },
    });
    if (unlinkedMatch) {
      await tx.portalCatalogBoardItem.update({
        where: { id: unlinkedMatch.id },
        data: { inventoryItemId: item.id },
      });
      linkedCards = [{ ...unlinkedMatch, inventoryItemId: item.id }];
    }
  }

  if (linkedCards.length === 0) {
    if (isInactiveItem) return { boardItemIds: [] };
    const shouldPublish = Boolean(params.publishToPortal);
    const created = await tx.portalCatalogBoardItem.create({
      data: {
        inventoryItemId: item.id,
        sku: item.sku,
        titleAr: item.nameAr,
        titleEn: item.nameEn || item.nameAr,
        gradeLabel: item.grade || (sectorType === "COMMERCIAL" ? "قياسي / تجاري" : "درجة أولى"),
        categoryLabel: item.category?.nameAr || "أصناف تجارية عامة",
        sectorType,
        categoryGroup: sectorType === "COMMERCIAL" ? "GENERAL_COMMERCIAL" : "HARVEST",
        saleMode,
        producerCompany: item.producerCompany ?? item.brand ?? null,
        countryOfOrigin: item.countryOfOrigin ?? item.origin ?? null,
        productionDate: item.productionDate ?? null,
        expiryDate: item.expiryDate ?? null,
        imageUrl: item.imageUrl ?? null,
        taxRate: Math.max(0, toDecimalNumber(item.taxRate, 0)),
        unitCode,
        unitLabel,
        unitPrice: round2Decimal(bulkPrice),
        bulkUnitLabel: bulkConv ? unitLabel : null,
        partialUnitLabel: item.baseUnit?.nameAr || "حبة",
        partialUnitPrice: round2Decimal(partialPrice),
        multiplierToBase: mult,
        publishedQty: totalAvailable,
        remainingQty: totalAvailable,
        lowStockThreshold: threshold || 5,
        currency: "YER",
        availabilityStatus,
        pickupLocation: item.defaultWarehouse?.nameAr ?? null,
        freshnessLabel: params.freshnessLabel?.trim() || "قائمة أسعار اليوم",
        effectiveDate: todayIso,
        isPublished: shouldPublish,
        publishedAt: shouldPublish ? now : null,
        publishedById: shouldPublish ? (params.actor?.userId ?? null) : null,
        publishedByName: shouldPublish ? (params.actor?.userDisplay ?? null) : null,
        createdById: params.actor?.userId ?? null,
        createdByName: params.actor?.userDisplay ?? null,
      },
    });
    return { boardItemIds: [created.id] };
  }

  const singleCard = linkedCards.length === 1;
  const ids: string[] = [];
  for (const card of linkedCards) {
    const nextPublish = isInactiveItem
      ? false
      : params.publishToPortal !== undefined
        ? Boolean(params.publishToPortal)
        : card.isPublished;

    await tx.portalCatalogBoardItem.update({
      where: { id: card.id },
      data: {
        sku: item.sku,
        sectorType,
        producerCompany: item.producerCompany ?? item.brand ?? card.producerCompany,
        countryOfOrigin: item.countryOfOrigin ?? item.origin ?? card.countryOfOrigin,
        productionDate: item.productionDate ?? card.productionDate,
        expiryDate: item.expiryDate ?? card.expiryDate,
        imageUrl: item.imageUrl ?? null,
        taxRate: Math.max(0, toDecimalNumber(item.taxRate, 0)),
        remainingQty: totalAvailable,
        availabilityStatus: isInactiveItem ? "UNAVAILABLE" : card.availabilityStatus === "UNAVAILABLE" && totalAvailable > 0 ? availabilityStatus : card.availabilityStatus,
        ...(singleCard
          ? {
              titleAr: item.nameAr,
              titleEn: item.nameEn || item.nameAr,
              categoryLabel: item.category?.nameAr || card.categoryLabel,
              saleMode,
              unitCode,
              unitLabel,
              unitPrice: round2Decimal(bulkPrice),
              partialUnitLabel: item.baseUnit?.nameAr || card.partialUnitLabel,
              partialUnitPrice: round2Decimal(partialPrice),
              multiplierToBase: mult,
            }
          : {}),
        ...(isInactiveItem
          ? { isPublished: false, publishedAt: null }
          : params.publishToPortal !== undefined
            ? {
                isPublished: nextPublish,
                publishedAt: nextPublish ? card.publishedAt || now : null,
                ...(nextPublish && params.actor?.userDisplay
                  ? {
                      publishedById: params.actor.userId ?? card.publishedById,
                      publishedByName: params.actor.userDisplay,
                    }
                  : {}),
              }
            : {}),
      },
    });
    ids.push(card.id);
  }

  return { boardItemIds: ids };
}

export async function ensureBackingInventoryItemForBoardTx(
  tx: Db,
  params: {
    boardId?: string | null;
    inventoryItemId?: string | null;
    tenantSlug?: string;
    sku?: string | null;
    titleAr: string;
    titleEn?: string | null;
    gradeLabel?: string;
    categoryLabel?: string;
    sectorType: string;
    saleMode: string;
    unitCode: string;
    unitLabel: string;
    unitPrice: number;
    partialUnitPrice?: number;
    multiplierToBase?: number;
    producerCompany?: string | null;
    countryOfOrigin?: string | null;
    productionDate?: string | null;
    expiryDate?: string | null;
    imageUrl?: string | null;
    mediaGalleryJson?: string | null;
    shortVideoUrl?: string | null;
    videoPosterUrl?: string | null;
    videoDurationSec?: number | null;
    taxRate?: number;
    lowStockThreshold?: number;
    remainingQty?: number | null;
    isPublished?: boolean;
  }
): Promise<{
  inventoryItemId: string | null;
  matchedBoardId: string | null;
  sku: string | null;
}> {
  const tenantSlug = params.tenantSlug || "default";
  await ensureDefaultUomsSeeded(tx);
  await ensureDefaultCategoriesSeeded(tx);
  await ensureDefaultWarehousesSeeded(tx);

  // If caller provided inventoryItemId explicitly, validate it & avoid duplicating its draft board card
  if (params.inventoryItemId) {
    const existingItem = await tx.inventoryItem.findUnique({
      where: { id: params.inventoryItemId },
      select: { id: true, sku: true, defaultWarehouseId: true, purchasePrice: true },
    });
    if (existingItem) {
      await ensureItemDefaultStockBucketTx(tx, {
        tenantSlug,
        itemId: existingItem.id,
        defaultWarehouseId: existingItem.defaultWarehouseId,
        purchasePrice: toDecimalNumber(existingItem.purchasePrice, 0),
      });
      let matchedBoardId: string | null = params.boardId ?? null;
      if (!matchedBoardId) {
        const linkedCards = await tx.portalCatalogBoardItem.findMany({
          where: { inventoryItemId: existingItem.id },
          select: { id: true, gradeLabel: true, isPublished: true },
        });
        if (linkedCards.length === 1) {
          matchedBoardId = linkedCards[0].id;
        } else if (linkedCards.length > 1 && params.gradeLabel) {
          const sameGrade = linkedCards.find(
            (c) => c.gradeLabel.trim() === params.gradeLabel!.trim()
          );
          if (sameGrade) matchedBoardId = sameGrade.id;
        }
      }
      return {
        inventoryItemId: existingItem.id,
        matchedBoardId,
        sku: existingItem.sku,
      };
    }
  }

  // If editing an existing board card that already has inventoryItemId, keep it linked & sync
  if (params.boardId) {
    const existingBoard = await tx.portalCatalogBoardItem.findUnique({
      where: { id: params.boardId },
      select: { id: true, inventoryItemId: true, sku: true },
    });
    if (existingBoard?.inventoryItemId) {
      const inv = await tx.inventoryItem.findUnique({
        where: { id: existingBoard.inventoryItemId },
        select: { id: true, sku: true, defaultWarehouseId: true, purchasePrice: true },
      });
      if (inv) {
        const nextSku = params.sku ? normalizeCatalogSku(params.sku) : inv.sku;
        if (nextSku !== inv.sku) {
          await validateSkuAndBarcodeConflictTx(tx, {
            id: inv.id,
            sku: nextSku,
            duplicatePolicy: "REJECT",
          });
        }
        const mult = Math.max(0.0001, Number(params.multiplierToBase || 1));
        const wholesaleBase = mult > 1 ? round2Decimal(params.unitPrice / mult) : round2Decimal(params.unitPrice);
        await tx.inventoryItem.update({
          where: { id: inv.id },
          data: {
            sku: nextSku,
            nameAr: params.titleAr,
            nameEn: params.titleEn || params.titleAr,
            producerCompany: params.producerCompany ?? undefined,
            countryOfOrigin: params.countryOfOrigin ?? undefined,
            productionDate: params.productionDate ?? undefined,
            expiryDate: params.expiryDate ?? undefined,
            taxRate: params.taxRate !== undefined ? Math.max(0, Number(params.taxRate)) : undefined,
            wholesalePrice: wholesaleBase,
            retailPrice:
              params.partialUnitPrice !== undefined && params.partialUnitPrice > 0
                ? round2Decimal(params.partialUnitPrice)
                : wholesaleBase,
            allowBulk: params.saleMode !== "PARTIAL",
            allowPartial: params.saleMode !== "BULK",
            ...(params.imageUrl !== undefined ? { imageUrl: params.imageUrl } : {}),
            ...(params.mediaGalleryJson !== undefined && params.mediaGalleryJson !== null
              ? { mediaGalleryJson: params.mediaGalleryJson }
              : {}),
            ...(params.shortVideoUrl !== undefined ? { shortVideoUrl: params.shortVideoUrl } : {}),
            ...(params.videoPosterUrl !== undefined ? { videoPosterUrl: params.videoPosterUrl } : {}),
            ...(params.videoDurationSec !== undefined
              ? { videoDurationSec: params.videoDurationSec }
              : {}),
          },
        });
        await ensureItemDefaultStockBucketTx(tx, {
          tenantSlug,
          itemId: inv.id,
          defaultWarehouseId: inv.defaultWarehouseId,
          purchasePrice: toDecimalNumber(inv.purchasePrice, 0),
        });
        return {
          inventoryItemId: inv.id,
          matchedBoardId: existingBoard.id,
          sku: nextSku,
        };
      }
    }
  }

  // Creating or linking a commercial board item without inventoryItemId: create/resolve authoritative InventoryItem
  const requestedSku = params.sku ? normalizeCatalogSku(params.sku) : "";
  const resolvedSku =
    requestedSku ||
    `CAT-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;

  if (requestedSku) {
    const existingBySku = await tx.inventoryItem.findUnique({
      where: { sku: requestedSku },
      select: { id: true, sku: true, defaultWarehouseId: true, purchasePrice: true },
    });
    if (existingBySku) {
      await ensureItemDefaultStockBucketTx(tx, {
        tenantSlug,
        itemId: existingBySku.id,
        defaultWarehouseId: existingBySku.defaultWarehouseId,
        purchasePrice: toDecimalNumber(existingBySku.purchasePrice, 0),
      });
      return {
        inventoryItemId: existingBySku.id,
        matchedBoardId: params.boardId ?? null,
        sku: existingBySku.sku,
      };
    }
  }

  const baseUom =
    (await tx.unitOfMeasure.findFirst({ where: { code: "PIECE" } })) ||
    (await tx.unitOfMeasure.findFirst({ orderBy: { isBaseDefault: "desc" } }));
  if (!baseUom) {
    return { inventoryItemId: null, matchedBoardId: params.boardId ?? null, sku: resolvedSku };
  }

  const defaultWh = await tx.warehouse.findFirst({
    where: { isActive: true },
    orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
    select: { id: true },
  });

  let categoryId: string | null = null;
  if (params.categoryLabel?.trim()) {
    const matchedCat = await tx.itemCategory.findFirst({
      where: {
        OR: [{ nameAr: params.categoryLabel.trim() }, { nameEn: params.categoryLabel.trim() }],
      },
      select: { id: true },
    });
    if (matchedCat) {
      categoryId = matchedCat.id;
    } else {
      const catCode = slugifyLookupCode(params.categoryLabel.trim(), "CAT");
      const upsertedCat = await tx.itemCategory.upsert({
        where: { code: catCode },
        update: {},
        create: {
          code: catCode,
          nameAr: params.categoryLabel.trim(),
          nameEn: params.categoryLabel.trim(),
          isCustom: true,
        },
        select: { id: true },
      });
      categoryId = upsertedCat.id;
    }
  }

  const mult = Math.max(0.0001, Number(params.multiplierToBase || 1));
  const wholesaleBase = mult > 1 ? round2Decimal(params.unitPrice / mult) : round2Decimal(params.unitPrice);
  const retailBase =
    params.partialUnitPrice && params.partialUnitPrice > 0
      ? round2Decimal(params.partialUnitPrice)
      : wholesaleBase;

  const createdInv = await tx.inventoryItem.create({
    data: {
      tenantSlug,
      sku: resolvedSku,
      nameAr: params.titleAr,
      nameEn: params.titleEn || params.titleAr,
      categoryId,
      itemType: "STOCKABLE",
      sectorType: params.sectorType === "HARVEST" ? "HARVEST" : "COMMERCIAL",
      grade: params.gradeLabel || null,
      producerCompany: params.producerCompany || null,
      countryOfOrigin: params.countryOfOrigin || null,
      origin: params.countryOfOrigin || null,
      productionDate: params.productionDate || null,
      expiryDate: params.expiryDate || null,
      imageUrl: params.imageUrl || null,
      mediaGalleryJson: params.mediaGalleryJson || "[]",
      shortVideoUrl: params.shortVideoUrl || null,
      videoPosterUrl: params.videoPosterUrl || null,
      videoDurationSec: params.videoDurationSec ?? null,
      taxRate: Math.max(0, Number(params.taxRate || 0)),
      baseUnitId: baseUom.id,
      defaultWarehouseId: defaultWh?.id ?? null,
      wholesalePrice: wholesaleBase,
      retailPrice: retailBase,
      minSellPrice: Math.min(wholesaleBase, retailBase),
      allowBulk: params.saleMode !== "PARTIAL",
      allowPartial: params.saleMode !== "BULK",
      minStockAlert: Math.max(0, Number(params.lowStockThreshold || 5)),
      status: "ACTIVE",
      isActive: true,
    },
  });

  if (params.unitCode && (mult > 1 || params.unitCode !== baseUom.code)) {
    const packUom = await tx.unitOfMeasure.findUnique({ where: { code: params.unitCode } });
    if (packUom && packUom.id !== baseUom.id) {
      await tx.itemUnitConversion.upsert({
        where: { itemId_unitId: { itemId: createdInv.id, unitId: packUom.id } },
        update: {
          unitCode: packUom.code,
          unitName: params.unitLabel || packUom.nameAr,
          factorToBase: mult,
          multiplierToBase: mult,
          bulkUnitPrice: round2Decimal(params.unitPrice),
          partialUnitPrice: retailBase,
          sellPrice: round2Decimal(params.unitPrice),
          isDefaultSalesUnit: true,
        },
        create: {
          itemId: createdInv.id,
          unitId: packUom.id,
          unitCode: packUom.code,
          unitName: params.unitLabel || packUom.nameAr,
          factorToBase: mult,
          multiplierToBase: mult,
          bulkUnitPrice: round2Decimal(params.unitPrice),
          partialUnitPrice: retailBase,
          sellPrice: round2Decimal(params.unitPrice),
          isDefaultSalesUnit: true,
        },
      });
    }
  }

  await ensureItemDefaultStockBucketTx(tx, {
    tenantSlug,
    itemId: createdInv.id,
    defaultWarehouseId: defaultWh?.id ?? null,
    purchasePrice: 0,
  });

  return {
    inventoryItemId: createdInv.id,
    matchedBoardId: params.boardId ?? null,
    sku: createdInv.sku,
  };
}

export async function reconcileTenantUnifiedCatalog(
  client: Db = prisma,
  tenantSlug = "default"
): Promise<{
  linkedBoardCards: number;
  createdBoardCards: number;
  createdStockBuckets: number;
}> {
  await ensureDefaultUomsSeeded(client);
  await ensureDefaultCategoriesSeeded(client);
  await ensureDefaultWarehousesSeeded(client);

  const defaultWh = await client.warehouse.findFirst({
    where: { isActive: true },
    orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
    select: { id: true, nameAr: true },
  });

  const [invItems, boardCards] = await Promise.all([
    client.inventoryItem.findMany({
      where: { tenantSlug },
      include: {
        baseUnit: true,
        category: true,
        defaultWarehouse: true,
        balances: { select: { id: true, warehouseId: true, qtyOnHandBase: true, onHandBaseQty: true, reservedBaseQty: true, outboundStagedBaseQty: true } },
        conversions: { orderBy: { sortOrder: "asc" }, include: { unit: true } },
      },
    }),
    client.portalCatalogBoardItem.findMany(),
  ]);

  let linkedBoardCards = 0;
  let createdBoardCards = 0;
  let createdStockBuckets = 0;

  const invBySku = new Map(invItems.map((i) => [normalizeCatalogSku(i.sku), i]));
  const invByTitle = new Map(invItems.map((i) => [i.nameAr.trim(), i]));
  const linkedInvIds = new Set(
    boardCards.map((b) => b.inventoryItemId).filter((id): id is string => Boolean(id))
  );

  // 1. Link any unlinked commercial PortalCatalogBoardItems back to matching InventoryItem (or create one)
  for (const card of boardCards) {
    if (card.inventoryItemId || card.harvestBatchId) continue;
    const cardSku = card.sku ? normalizeCatalogSku(card.sku) : "";
    const matched = (cardSku ? invBySku.get(cardSku) : undefined) || invByTitle.get(card.titleAr.trim());
    if (matched) {
      await client.portalCatalogBoardItem.update({
        where: { id: card.id },
        data: { inventoryItemId: matched.id, sku: matched.sku },
      });
      linkedInvIds.add(matched.id);
      linkedBoardCards += 1;
    } else if ((card.sectorType || "COMMERCIAL").toUpperCase() === "COMMERCIAL") {
      const backed = await ensureBackingInventoryItemForBoardTx(client, {
        boardId: card.id,
        tenantSlug,
        sku: card.sku,
        titleAr: card.titleAr,
        titleEn: card.titleEn,
        gradeLabel: card.gradeLabel,
        categoryLabel: card.categoryLabel,
        sectorType: card.sectorType,
        saleMode: card.saleMode,
        unitCode: card.unitCode,
        unitLabel: card.unitLabel,
        unitPrice: toDecimalNumber(card.unitPrice, 0),
        partialUnitPrice: toDecimalNumber(card.partialUnitPrice, 0),
        multiplierToBase: toDecimalNumber(card.multiplierToBase, 1),
        producerCompany: card.producerCompany,
        countryOfOrigin: card.countryOfOrigin,
        productionDate: card.productionDate,
        expiryDate: card.expiryDate,
        imageUrl: card.imageUrl,
        taxRate: toDecimalNumber(card.taxRate, 0),
        lowStockThreshold: toDecimalNumber(card.lowStockThreshold, 5),
        remainingQty: card.remainingQty !== null ? toDecimalNumber(card.remainingQty, 0) : null,
        isPublished: card.isPublished,
      });
      if (backed.inventoryItemId) {
        await client.portalCatalogBoardItem.update({
          where: { id: card.id },
          data: { inventoryItemId: backed.inventoryItemId, sku: backed.sku },
        });
        linkedInvIds.add(backed.inventoryItemId);
        linkedBoardCards += 1;
      }
    }
  }

  // 2. Ensure every InventoryItem has at least one baseline StockBalance bucket
  if (defaultWh) {
    const missingBalances: Array<{
      tenantSlug: string;
      itemId: string;
      warehouseId: string;
      qtyOnHandBase: number;
      onHandBaseQty: number;
      reservedBaseQty: number;
      outboundStagedBaseQty: number;
      availableBaseQty: number;
      avgUnitCostBase: number;
    }> = [];
    for (const item of invItems) {
      if ((item.balances || []).length === 0) {
        const targetWhId = item.defaultWarehouseId || defaultWh.id;
        missingBalances.push({
          tenantSlug: item.tenantSlug || tenantSlug,
          itemId: item.id,
          warehouseId: targetWhId,
          qtyOnHandBase: 0,
          onHandBaseQty: 0,
          reservedBaseQty: 0,
          outboundStagedBaseQty: 0,
          availableBaseQty: 0,
          avgUnitCostBase: round4Decimal(Math.max(0, toDecimalNumber(item.purchasePrice, 0))),
        });
      }
    }
    if (missingBalances.length > 0) {
      const res = await client.stockBalance.createMany({
        data: missingBalances,
        skipDuplicates: true,
      });
      createdStockBuckets = res.count;
    }
  }

  // 3. Ensure every active InventoryItem has a linked PortalCatalogBoardItem (no 80-row cap)
  const todayIso = new Date().toISOString().slice(0, 10);
  let nextOrder = boardCards.length + 1;
  for (const item of invItems) {
    if (!item.isActive || item.status === "ARCHIVED" || linkedInvIds.has(item.id)) continue;
    const avail = computeBalanceAvailable(item.balances || []);
    const sector =
      String(item.sectorType || "COMMERCIAL").toUpperCase() === "HARVEST" ? "HARVEST" : "COMMERCIAL";
    const defUnit = resolveDefaultUnitForSector(sector);
    const bulkConv = (item.conversions || []).find((c) => c.isActive !== false);
    const mult = bulkConv
      ? Math.max(0.0001, toDecimalNumber(bulkConv.multiplierToBase ?? bulkConv.factorToBase, 1))
      : 1;
    const wholesaleBase = Math.max(0, toDecimalNumber(item.wholesalePrice, 0));
    const retailBase = Math.max(0, toDecimalNumber(item.retailPrice, wholesaleBase));
    const bulkPrice = bulkConv
      ? Math.max(0, toDecimalNumber(bulkConv.bulkUnitPrice ?? bulkConv.sellPrice, wholesaleBase * mult))
      : Math.max(0, wholesaleBase || retailBase);

    await client.portalCatalogBoardItem.create({
      data: {
        inventoryItemId: item.id,
        sku: item.sku,
        titleAr: item.nameAr,
        titleEn: item.nameEn || item.nameAr,
        gradeLabel: item.grade || (sector === "COMMERCIAL" ? "قياسي / تجاري" : "درجة أولى"),
        categoryLabel: item.category?.nameAr || "أصناف تجارية عامة",
        sectorType: sector,
        categoryGroup: sector === "COMMERCIAL" ? "GENERAL_COMMERCIAL" : "HARVEST",
        saleMode: item.allowBulk && item.allowPartial ? "BOTH" : item.allowPartial ? "PARTIAL" : "BULK",
        producerCompany: item.producerCompany ?? item.brand ?? null,
        countryOfOrigin: item.countryOfOrigin ?? item.origin ?? null,
        productionDate: item.productionDate ?? null,
        expiryDate: item.expiryDate ?? null,
        imageUrl: item.imageUrl ?? null,
        taxRate: Math.max(0, toDecimalNumber(item.taxRate, 0)),
        unitCode: (bulkConv?.unitCode || bulkConv?.unit?.code || item.baseUnit?.code || defUnit.code).toUpperCase(),
        unitLabel: bulkConv?.unitName || bulkConv?.customUnitLabel || bulkConv?.unit?.nameAr || item.baseUnit?.nameAr || defUnit.labelAr,
        unitPrice: round2Decimal(bulkPrice),
        partialUnitLabel: item.baseUnit?.nameAr || "حبة",
        partialUnitPrice: round2Decimal(retailBase),
        multiplierToBase: mult,
        publishedQty: avail,
        remainingQty: avail,
        lowStockThreshold: Math.max(0, toDecimalNumber(item.minStockAlert, 5)) || 5,
        currency: "YER",
        availabilityStatus: avail <= 0 ? "LIMITED" : "AVAILABLE",
        pickupLocation: item.defaultWarehouse?.nameAr ?? defaultWh?.nameAr ?? null,
        freshnessLabel: "قائمة أسعار اليوم",
        effectiveDate: todayIso,
        displayOrder: nextOrder++,
        isPublished: false,
      },
    });
    createdBoardCards += 1;
  }

  return { linkedBoardCards, createdBoardCards, createdStockBuckets };
}

export interface BulkDeleteUnifiedCatalogResult {
  success: true;
  deletedCount: number;
  permanentlyDeletedCount: number;
  restoredCount: number;
  archivedCount: number;
  skippedCount: number;
  totalProcessed: number;
  batchStatus?: string;
  referencedItems: Array<{
    id: string;
    sku: string | null;
    nameAr: string;
    linkedCount: number;
    details: Record<string, number>;
    resolution: "ARCHIVED" | "SKIPPED" | "RESTORED";
  }>;
  message: string;
}

interface BatchUpdatedSnapshot {
  nameAr?: string;
  nameEn?: string;
  brand?: string | null;
  barcode?: string | null;
  wholesalePrice?: number;
  retailPrice?: number;
  purchasePrice?: number;
  minOrderQty?: number;
  minStockAlert?: number;
  status?: string;
  isActive?: boolean;
  archivedAt?: string | null;
  imageUrl?: string | null;
  mediaGalleryJson?: string;
  shortVideoUrl?: string | null;
}

async function permanentlyDeleteInventoryItemTx(
  tx: Prisma.TransactionClient,
  itemId: string,
  tenantSlug: string
): Promise<void> {
  await tx.portalCatalogBoardItem.deleteMany({ where: { inventoryItemId: itemId } });
  await tx.barcodeAlias.deleteMany({ where: { itemId, tenantSlug } });
  await tx.itemSpecialOffer.deleteMany({ where: { itemId, tenantSlug } });
  await tx.variantStockBalance.deleteMany({ where: { itemId, tenantSlug } });
  await tx.itemVariant.deleteMany({ where: { itemId, tenantSlug } });
  await tx.itemOptionGroup.deleteMany({ where: { itemId, tenantSlug } });
  await tx.itemUnitConversion.deleteMany({ where: { itemId } });
  await tx.stockBalance.deleteMany({ where: { itemId, tenantSlug } });
  await tx.inventoryItem.deleteMany({ where: { id: itemId, tenantSlug } });
}

async function rollbackUntouchedCatalogImportItemTx(
  tx: Prisma.TransactionClient,
  item: { id: string; sku: string },
  details: Record<string, number>,
  tenantSlug: string,
  actorUserId?: string | null
): Promise<boolean> {
  if (
    (details.salesInvoiceLines || 0) > 0 ||
    (details.vendorBillLines || 0) > 0 ||
    (details.purchaseOrderLines || 0) > 0 ||
    (details.portalRequestLines || 0) > 0
  ) {
    return false;
  }

  const [nonImportMoves, reservedOrStaged, lots, openingMvs] = await Promise.all([
    tx.stockMovement.count({
      where: {
        itemId: item.id,
        NOT: { movementType: "OPENING", referenceType: "CATALOG_IMPORT" },
      },
    }),
    tx.stockBalance.count({
      where: {
        itemId: item.id,
        tenantSlug,
        OR: [{ reservedBaseQty: { not: 0 } }, { outboundStagedBaseQty: { not: 0 } }],
      },
    }),
    tx.inventoryLot.findMany({
      where: { itemId: item.id },
      select: { lotNumber: true, initialQuantity: true, currentQuantity: true },
    }),
    tx.stockMovement.findMany({
      where: { itemId: item.id, movementType: "OPENING", referenceType: "CATALOG_IMPORT" },
      select: { id: true },
    }),
  ]);

  if (nonImportMoves > 0 || reservedOrStaged > 0) return false;
  if (
    lots.some(
      (l) =>
        !l.lotNumber.startsWith("LOT-IMP-") ||
        toDecimalNumber(l.currentQuantity, 0) !== toDecimalNumber(l.initialQuantity, 0)
    )
  ) {
    return false;
  }

  const openingJes = await tx.journalEntry.findMany({
    where: {
      sourceType: "INVENTORY_MOVEMENT",
      OR: [
        ...(openingMvs.length > 0 ? [{ sourceId: { in: openingMvs.map((m) => m.id) } }] : []),
        { reference: `IMP-OPEN-${item.sku}` },
      ],
    },
    select: { id: true, date: true, status: true, isReversed: true },
  });

  if (openingJes.length > 0) {
    const jeIds = openingJes.map((j) => j.id);
    const reversalCount = await tx.journalEntry.count({
      where: { sourceType: "REVERSAL", sourceId: { in: jeIds } },
    });
    if (reversalCount > 0) return false;

    for (const je of openingJes) {
      try {
        await assertCommercialPostingDateOpenTx(tx, je.date);
      } catch {
        return false;
      }
    }

    // Wave 4 GL Immutability: never hard-delete posted IMP-OPEN-* journal entries;
    // post balanced reversing entries instead to preserve full audit trail.
    for (const je of openingJes) {
      if (je.status === "POSTED" && !je.isReversed) {
        await reverseJournalEntry({
          tx,
          journalEntryId: je.id,
          createdById: actorUserId ?? undefined,
          reason: `عكس قيد رصيد افتتاحي عند التراجع عن دفعة استيراد الكتالوج (${item.sku}) / Catalog import rollback reversal`,
          date: new Date(),
          allowSubledgerReversal: true,
        });
      }
    }
  }

  await tx.inventoryLot.deleteMany({ where: { itemId: item.id } });
  await tx.stockMovement.deleteMany({ where: { itemId: item.id } });
  await permanentlyDeleteInventoryItemTx(tx, item.id, tenantSlug);
  return true;
}

export async function bulkDeleteUnifiedCatalogItems(params: {
  itemIds?: string[];
  boardItemIds?: string[];
  importBatchId?: string | null;
  referencedPolicy?: "ARCHIVE" | "SKIP";
  tenantSlug?: string;
  actor: { userId?: string | null; userDisplay: string; userRole: string };
}): Promise<BulkDeleteUnifiedCatalogResult> {
  const tenantSlug = params.tenantSlug || "default";
  const referencedPolicy = params.referencedPolicy === "SKIP" ? "SKIP" : "ARCHIVE";
  const now = new Date();

  const targetItemIds = new Set(
    (params.itemIds || []).map((x) => String(x || "").trim()).filter(Boolean)
  );
  const inputBoardIds = Array.from(
    new Set((params.boardItemIds || []).map((x) => String(x || "").trim()).filter(Boolean))
  );

  // Chunk very large non-batch selections (e.g. 3,000–50,000 items) into safe 250-item transactions
  // so PostgreSQL bind-parameter limits and transaction timeouts are never hit.
  const BULK_DELETE_CHUNK_SIZE = 250;
  if (
    !params.importBatchId &&
    (targetItemIds.size > BULK_DELETE_CHUNK_SIZE || inputBoardIds.length > BULK_DELETE_CHUNK_SIZE)
  ) {
    const itemArr = Array.from(targetItemIds);
    let deletedCount = 0;
    let restoredCount = 0;
    let archivedCount = 0;
    let skippedCount = 0;
    const referencedItems: BulkDeleteUnifiedCatalogResult["referencedItems"] = [];

    for (let i = 0; i < itemArr.length; i += BULK_DELETE_CHUNK_SIZE) {
      const part = await bulkDeleteUnifiedCatalogItems({
        itemIds: itemArr.slice(i, i + BULK_DELETE_CHUNK_SIZE),
        referencedPolicy,
        tenantSlug,
        actor: params.actor,
      });
      deletedCount += part.deletedCount;
      restoredCount += part.restoredCount;
      archivedCount += part.archivedCount;
      skippedCount += part.skippedCount;
      referencedItems.push(...part.referencedItems);
    }
    for (let i = 0; i < inputBoardIds.length; i += BULK_DELETE_CHUNK_SIZE) {
      const part = await bulkDeleteUnifiedCatalogItems({
        boardItemIds: inputBoardIds.slice(i, i + BULK_DELETE_CHUNK_SIZE),
        referencedPolicy,
        tenantSlug,
        actor: params.actor,
      });
      deletedCount += part.deletedCount;
      restoredCount += part.restoredCount;
      archivedCount += part.archivedCount;
      skippedCount += part.skippedCount;
      referencedItems.push(...part.referencedItems);
    }

    const totalProcessed = deletedCount + restoredCount + archivedCount + skippedCount;
    const parts: string[] = [];
    if (deletedCount > 0) parts.push(`تم حذف ${deletedCount} صنفاً نهائياً`);
    if (restoredCount > 0) parts.push(`تمت استعادة ${restoredCount} صنفاً محدثاً لحالته السابقة`);
    if (archivedCount > 0) parts.push(`تم أرشفة وإخفاء ${archivedCount} صنفاً لوجود حركات/فواتير مرتبطة`);
    if (skippedCount > 0) parts.push(`تم تخطي ${skippedCount} صنفاً مرتبطاً`);
    return {
      success: true,
      deletedCount,
      permanentlyDeletedCount: deletedCount,
      restoredCount,
      archivedCount,
      skippedCount,
      totalProcessed,
      referencedItems,
      message: parts.length > 0 ? `✅ ${parts.join(" • ")}` : "لم يتم تعديل أو حذف أي أصناف",
    };
  }

  return prisma.$transaction(async (tx) => {
    // 1. Resolve importBatchId into created vs updated InventoryItem IDs with strict tenant isolation
    let importBatchRecord: {
      id: string;
      tenantSlug: string;
      batchNumber: string;
      mode: string;
      status: string;
      summaryJson: string;
    } | null = null;
    const restoreUpdatedIds = new Set<string>();
    let updatedSnapshots: Record<string, BatchUpdatedSnapshot> = {};

    if (params.importBatchId) {
      const batch = await tx.catalogImportBatch.findUnique({
        where: { id: params.importBatchId },
        select: {
          id: true,
          tenantSlug: true,
          batchNumber: true,
          mode: true,
          status: true,
          summaryJson: true,
        },
      });
      if (!batch) {
        throw new Error("BATCH_NOT_FOUND: دفعة الاستيراد غير موجودة.");
      }
      if (batch.tenantSlug !== tenantSlug) {
        throw new Error("TENANT_SCOPE_MISMATCH: لا يمكن حذف أو استرجاع دفعة استيراد تابعة لمنشأة أخرى.");
      }
      let parsedSummary: {
        committedItemIds?: string[];
        committedSkus?: string[];
        createdItemIds?: string[];
        createdSkus?: string[];
        updatedItemIds?: string[];
        updatedBeforeSnapshots?: Record<string, BatchUpdatedSnapshot>;
        cleanedUpAt?: string;
        cleanupSkippedCount?: number;
      } = {};
      try {
        parsedSummary = JSON.parse(batch.summaryJson || "{}") as typeof parsedSummary;
      } catch {
        parsedSummary = {};
      }
      if (
        (batch.status === "CLEANED_UP" || batch.status === "ROLLED_BACK") &&
        Number(parsedSummary.cleanupSkippedCount ?? 0) === 0
      ) {
        throw new Error("BATCH_ALREADY_CLEANED_UP: تم تنظيف أو التراجع عن هذه الدفعة مسبقاً.");
      }

      importBatchRecord = batch;
      updatedSnapshots = parsedSummary.updatedBeforeSnapshots || {};

      const hasSplitMetadata =
        Array.isArray(parsedSummary.createdItemIds) || Array.isArray(parsedSummary.updatedItemIds);

      if (hasSplitMetadata) {
        for (const id of parsedSummary.createdItemIds || []) {
          if (id) targetItemIds.add(String(id));
        }
        if ((parsedSummary.createdSkus || []).length > 0) {
          const byCreatedSku = await tx.inventoryItem.findMany({
            where: {
              tenantSlug,
              sku: { in: (parsedSummary.createdSkus || []).map((s) => String(s)) },
            },
            select: { id: true },
          });
          for (const row of byCreatedSku) targetItemIds.add(row.id);
        }
        for (const id of parsedSummary.updatedItemIds || []) {
          const cleanId = String(id || "").trim();
          if (cleanId && !targetItemIds.has(cleanId)) {
            restoreUpdatedIds.add(cleanId);
          }
        }
      } else {
        // Legacy batches without created/updated split
        for (const id of parsedSummary.committedItemIds || []) {
          if (id) targetItemIds.add(String(id));
        }
        if ((parsedSummary.committedSkus || []).length > 0) {
          const bySku = await tx.inventoryItem.findMany({
            where: {
              tenantSlug,
              sku: { in: (parsedSummary.committedSkus || []).map((s) => String(s)) },
            },
            select: { id: true },
          });
          for (const row of bySku) targetItemIds.add(row.id);
        }
      }
    }

    // 2. Map boardItemIds -> linked InventoryItemIds + unlinked standalone board cards
    const standaloneBoardIds: string[] = [];
    if (inputBoardIds.length > 0) {
      const boardRows = await tx.portalCatalogBoardItem.findMany({
        where: { id: { in: inputBoardIds } },
        select: { id: true, inventoryItemId: true, titleAr: true, sku: true },
      });
      for (const b of boardRows) {
        if (b.inventoryItemId) {
          targetItemIds.add(b.inventoryItemId);
        } else {
          standaloneBoardIds.push(b.id);
        }
      }
    }

    let deletedCount = 0;
    let restoredCount = 0;
    let archivedCount = 0;
    let skippedCount = 0;
    const referencedItems: BulkDeleteUnifiedCatalogResult["referencedItems"] = [];

    // 3a. Safely restore pre-existing items that were UPDATED by this import batch
    if (importBatchRecord && restoreUpdatedIds.size > 0) {
      const updatedItems = await tx.inventoryItem.findMany({
        where: { id: { in: Array.from(restoreUpdatedIds) }, tenantSlug },
        select: {
          id: true,
          sku: true,
          nameAr: true,
          nameEn: true,
          wholesalePrice: true,
          retailPrice: true,
          purchasePrice: true,
          status: true,
          isActive: true,
        },
      });
      for (const it of updatedItems) {
        const snap = updatedSnapshots[it.id];
        if (!snap) {
          skippedCount += 1;
          referencedItems.push({
            id: it.id,
            sku: it.sku,
            nameAr: it.nameAr,
            linkedCount: 0,
            details: {},
            resolution: "SKIPPED",
          });
          continue;
        }
        const beforeState = {
          nameAr: it.nameAr,
          wholesalePrice: toDecimalNumber(it.wholesalePrice, 0),
          retailPrice: toDecimalNumber(it.retailPrice, 0),
          purchasePrice: toDecimalNumber(it.purchasePrice, 0),
          status: it.status,
          isActive: it.isActive,
        };
        const restoreData = {
          ...(snap.nameAr !== undefined ? { nameAr: snap.nameAr } : {}),
          ...(snap.nameEn !== undefined ? { nameEn: snap.nameEn } : {}),
          ...(snap.brand !== undefined ? { brand: snap.brand, producerCompany: snap.brand } : {}),
          ...(snap.barcode !== undefined ? { barcode: snap.barcode } : {}),
          ...(snap.wholesalePrice !== undefined ? { wholesalePrice: snap.wholesalePrice } : {}),
          ...(snap.retailPrice !== undefined ? { retailPrice: snap.retailPrice } : {}),
          ...(snap.purchasePrice !== undefined ? { purchasePrice: snap.purchasePrice } : {}),
          ...(snap.minOrderQty !== undefined ? { minOrderQty: snap.minOrderQty } : {}),
          ...(snap.minStockAlert !== undefined ? { minStockAlert: snap.minStockAlert } : {}),
          ...(snap.status !== undefined ? { status: snap.status } : {}),
          ...(snap.isActive !== undefined ? { isActive: snap.isActive } : {}),
          ...(snap.archivedAt !== undefined
            ? { archivedAt: snap.archivedAt ? new Date(snap.archivedAt) : null }
            : {}),
          ...(snap.imageUrl !== undefined ? { imageUrl: snap.imageUrl } : {}),
          ...(snap.mediaGalleryJson !== undefined ? { mediaGalleryJson: snap.mediaGalleryJson } : {}),
          ...(snap.shortVideoUrl !== undefined ? { shortVideoUrl: snap.shortVideoUrl } : {}),
        };

        await tx.inventoryItem.updateMany({
          where: { id: it.id, tenantSlug },
          data: restoreData,
        });
        await syncInventoryItemToPortalBoardTx(tx, { itemId: it.id, actor: params.actor });
        await recordAuditDiffTx(tx, {
          userId: params.actor.userId,
          action: "UPDATE",
          entity: "InventoryItemBatchRollback",
          entityId: it.id,
          before: beforeState,
          after: restoreData,
          note: `استعادة حالة الصنف ${it.sku} قبل دفعة الاستيراد ${importBatchRecord.batchNumber}`,
        });
        restoredCount += 1;
        referencedItems.push({
          id: it.id,
          sku: it.sku,
          nameAr: it.nameAr,
          linkedCount: 0,
          details: {},
          resolution: "RESTORED",
        });
      }
    }

    // 3b. Process unified InventoryItem targets (created items or direct bulk-delete selection)
    const itemIdList = Array.from(targetItemIds);
    if (itemIdList.length > 0) {
      const items = await tx.inventoryItem.findMany({
        where: { id: { in: itemIdList }, tenantSlug },
        select: { id: true, sku: true, nameAr: true },
      });

      for (const it of items) {
        const { count: linkedCount, details } = await countLinkedRecordsTx(tx, "InventoryItem", it.id);
        if (linkedCount === 0) {
          await permanentlyDeleteInventoryItemTx(tx, it.id, tenantSlug);
          deletedCount += 1;
        } else if (
          importBatchRecord &&
          (await rollbackUntouchedCatalogImportItemTx(tx, it, details, tenantSlug, params.actor.userId))
        ) {
          deletedCount += 1;
        } else {
          if (referencedPolicy === "SKIP") {
            skippedCount += 1;
            referencedItems.push({
              id: it.id,
              sku: it.sku,
              nameAr: it.nameAr,
              linkedCount,
              details,
              resolution: "SKIPPED",
            });
          } else {
            await tx.inventoryItem.updateMany({
              where: { id: it.id, tenantSlug },
              data: { isActive: false, status: "ARCHIVED", archivedAt: now },
            });
            await tx.portalCatalogBoardItem.updateMany({
              where: { inventoryItemId: it.id },
              data: { isPublished: false, publishedAt: null, availabilityStatus: "UNAVAILABLE" },
            });
            archivedCount += 1;
            referencedItems.push({
              id: it.id,
              sku: it.sku,
              nameAr: it.nameAr,
              linkedCount,
              details,
              resolution: "ARCHIVED",
            });
          }
        }
      }
    }

    // 4. Process any unlinked standalone board cards (e.g., harvest board items)
    if (standaloneBoardIds.length > 0) {
      const standaloneCards = await tx.portalCatalogBoardItem.findMany({
        where: { id: { in: standaloneBoardIds } },
        select: { id: true, titleAr: true, sku: true },
      });
      for (const card of standaloneCards) {
        const refLines = await tx.clientGoodsRequestLine.count({
          where: { catalogBoardItemId: card.id },
        });
        if (refLines === 0) {
          await tx.portalCatalogBoardItem.delete({ where: { id: card.id } });
          deletedCount += 1;
        } else if (referencedPolicy === "SKIP") {
          skippedCount += 1;
          referencedItems.push({
            id: card.id,
            sku: card.sku,
            nameAr: card.titleAr,
            linkedCount: refLines,
            details: { portalRequestLines: refLines },
            resolution: "SKIPPED",
          });
        } else {
          await tx.portalCatalogBoardItem.update({
            where: { id: card.id },
            data: { isPublished: false, publishedAt: null, availabilityStatus: "UNAVAILABLE" },
          });
          archivedCount += 1;
          referencedItems.push({
            id: card.id,
            sku: card.sku,
            nameAr: card.titleAr,
            linkedCount: refLines,
            details: { portalRequestLines: refLines },
            resolution: "ARCHIVED",
          });
        }
      }
    }

    // 5. Annotate import batch with tenant-scoped rollback/cleanup audit metadata
    let nextBatchStatus: string | undefined = importBatchRecord?.status;
    if (importBatchRecord) {
      let currentSummary: Record<string, unknown> = {};
      try {
        currentSummary = JSON.parse(importBatchRecord.summaryJson || "{}") as Record<string, unknown>;
      } catch {
        currentSummary = {};
      }
      nextBatchStatus =
        skippedCount === 0
          ? restoredCount > 0 && deletedCount === 0 && archivedCount === 0
            ? "ROLLED_BACK"
            : "CLEANED_UP"
          : importBatchRecord.status;

      await tx.catalogImportBatch.updateMany({
        where: { id: importBatchRecord.id, tenantSlug },
        data: {
          ...(skippedCount === 0 ? { status: nextBatchStatus } : {}),
          summaryJson: JSON.stringify({
            ...currentSummary,
            cleanedUpAt: now.toISOString(),
            cleanedUpById: params.actor.userId ?? null,
            cleanedUpByName: params.actor.userDisplay,
            cleanupPolicy: referencedPolicy,
            cleanupDeletedCount: deletedCount,
            cleanupRestoredCount: restoredCount,
            cleanupArchivedCount: archivedCount,
            cleanupSkippedCount: skippedCount,
          }),
        },
      });
    }

    const totalProcessed = deletedCount + restoredCount + archivedCount + skippedCount;
    await appendAuditLogTx(tx, {
      userId: params.actor.userId ?? null,
      userDisplay: params.actor.userDisplay,
      userRole: params.actor.userRole,
      actionType: importBatchRecord ? "UNIFIED_CATALOG_IMPORT_BATCH_CLEANUP" : "UNIFIED_CATALOG_BULK_DELETE",
      entityReference: importBatchRecord
        ? `ImportBatch:${importBatchRecord.batchNumber}`
        : `Items:${totalProcessed}`,
      details: `[tenant:${tenantSlug}] حذف نهائي: ${deletedCount}، استعادة محدث: ${restoredCount}، أرشفة/إلغاء نشر للمرتبط: ${archivedCount}، تخطي: ${skippedCount}`,
    });

    const parts: string[] = [];
    if (deletedCount > 0) parts.push(`تم حذف ${deletedCount} صنفاً نهائياً`);
    if (restoredCount > 0) parts.push(`تمت استعادة ${restoredCount} صنفاً محدثاً لحالته السابقة`);
    if (archivedCount > 0) parts.push(`تم أرشفة وإخفاء ${archivedCount} صنفاً لوجود حركات/فواتير مرتبطة`);
    if (skippedCount > 0) parts.push(`تم تخطي ${skippedCount} صنفاً مرتبطاً`);
    const message = parts.length > 0 ? `✅ ${parts.join(" • ")}` : "لم يتم تعديل أو حذف أي أصناف";

    return {
      success: true,
      deletedCount,
      permanentlyDeletedCount: deletedCount,
      restoredCount,
      archivedCount,
      skippedCount,
      totalProcessed,
      ...(nextBatchStatus ? { batchStatus: nextBatchStatus } : {}),
      referencedItems,
      message,
    };
  }, { maxWait: 10000, timeout: 60000 });
}
