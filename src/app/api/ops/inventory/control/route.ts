import { invalidateMarketplaceCache } from "@/lib/marketplace/marketplaceService";
import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { ensureSqliteDatabaseReady, isSqliteRuntime } from "@/lib/sqliteBootstrap";
import {
  ensureDefaultCategoriesSeeded,
  ensureDefaultUomsSeeded,
  ensureDefaultWarehousesSeeded,
} from "@/lib/inventory/defaultSeedHelpers";
import {
  authorizeApiAction,
  isCommercialPeriodLockError,
  jsonError,
  periodLockedError,
} from "@/lib/apiHelpers";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { getActiveTenantSlug } from "@/lib/tenant";
import {
  CATALOG_ITEM_STATUSES,
  COMMERCIAL_SECTOR_PRESETS,
  normalizeTagsInput,
  parseTagsJson,
  resolveOrCreateCustomCategoryTx,
  resolveOrCreateCustomUomTx,
  resolveOrCreateCustomWarehouseTx,
} from "@/lib/catalog/intensiveCatalogEngine";
import {
  buildGoldenSectorLibraryWorkbookBuffer,
  getGoldenSectorLibrary,
  seedGoldenSectorLibraryTx,
} from "@/lib/catalog/goldenSectorLibraries";
import {
  isSafeItemMediaUrl,
  normalizeItemMedia,
  normalizeMediaGallery,
  serializeMediaGallery,
} from "@/lib/itemMediaTypes";
import {
  formatCompoundStockBreakdown,
  slugifyLookupCode,
} from "@/lib/multiUnitInventoryEngine";
import {
  adjustStockBucketTx,
  commitOutboundDispatchBucketTx,
  receiveStockBucketTx,
  releaseReservationBucketTx,
  reserveStockBucketTx,
  stageOutboundBucketTx,
  transferWarehouseStockBucketTx,
} from "@/lib/inventory/stockBucketEngine";
import { assertCommercialPostingDateOpenTx } from "@/lib/accounting/periodEngine";
import { postJournalEntry, recordAuditDiffTx } from "@/lib/accounting/ledgerService";
import { parseAccountingSettings } from "@/lib/accountingSettings";
import { resolveInventoryGlAccountSpec } from "@/lib/inventoryGlBridge";
import { evaluateAndRouteApprovalTx } from "@/lib/approvalEngine";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import { dAdd, dMul, dSub, round2Decimal, round4Decimal, toDecimalNumber, type DecimalLike } from "@/lib/decimalMath";
import {
  bulkDeleteUnifiedCatalogItems,
  ensureItemDefaultStockBucketTx,
  isCatalogConflictError,
  normalizeCatalogBarcode,
  normalizeCatalogSku,
  syncInventoryItemToPortalBoardTx,
  validateSkuAndBarcodeConflictTx,
} from "@/lib/catalog/unifiedCatalogService";
import {
  serializeImportBatch,
} from "@/lib/catalog/catalogImportEngine";
import { ensureCommercialTenantDefaults } from "@/lib/tenant/commercialBootstrapDefaults";
import {
  searchTenantCatalogTypeahead,
} from "@/lib/catalog/catalogSearchEngine";

export const dynamic = "force-dynamic";

function mapControlError(err: unknown, fallback: string): NextResponse {
  if (isCatalogConflictError(err)) {
    return jsonError(err.message, 409);
  }
  const msg = err instanceof Error ? err.message : fallback;
  if (isCommercialPeriodLockError(msg)) return periodLockedError(msg);
  if (
    msg.includes("INSUFFICIENT_AVAILABLE_STOCK") ||
    msg.includes("INSUFFICIENT_RESERVED_STOCK") ||
    msg.includes("INSUFFICIENT_STAGED_STOCK") ||
    msg.includes("INSUFFICIENT_ON_HAND_STOCK") ||
    msg.includes("CREDIT_LIMIT_EXCEEDED")
  ) {
    return jsonError(msg, 409);
  }
  if (msg.includes("TENANT_SCOPE_MISMATCH")) {
    return jsonError(msg, 403);
  }
  if (msg.includes("BATCH_NOT_FOUND")) {
    return jsonError(msg, 404);
  }
  if (msg.includes("BATCH_ALREADY_CLEANED_UP")) {
    return jsonError(msg, 409);
  }
  if (
    msg.includes("INVALID_") ||
    msg.includes("SAME_WAREHOUSE_TRANSFER") ||
    msg.includes("CUSTOMER_NOT_FOUND")
  ) {
    return jsonError(msg, 400);
  }
  return jsonError(msg || fallback, 500);
}

interface RawControlBalance {
  qtyOnHandBase?: DecimalLike;
  onHandBaseQty?: DecimalLike;
  reservedBaseQty?: DecimalLike;
  outboundStagedBaseQty?: DecimalLike;
}

interface RawControlConversion {
  unitName?: string | null;
  customUnitLabel?: string | null;
  multiplierToBase?: DecimalLike;
  factorToBase?: DecimalLike;
  unit?: { nameAr?: string } | null;
}

interface RawControlOffer {
  isActive?: boolean;
}

interface EnrichableControlItem {
  tagsJson?: string | null;
  substituteItemIdsJson?: string | null;
  baseUnit?: { nameAr?: string } | null;
  balances?: RawControlBalance[];
  conversions?: RawControlConversion[];
  specialOffers?: RawControlOffer[];
  [key: string]: unknown;
}

function enrichControlItem<T extends EnrichableControlItem>(item: T) {
  let onHandBaseQty = 0;
  let reservedBaseQty = 0;
  let outboundStagedBaseQty = 0;
  for (const b of item.balances || []) {
    const legacyOnHand = toDecimalNumber(b.qtyOnHandBase, 0);
    const phase2OnHand = toDecimalNumber(b.onHandBaseQty, 0);
    const effOnHand = phase2OnHand === 0 && legacyOnHand !== 0 ? legacyOnHand : phase2OnHand;
    onHandBaseQty = dAdd(onHandBaseQty, effOnHand, 4);
    reservedBaseQty = dAdd(reservedBaseQty, Math.max(0, toDecimalNumber(b.reservedBaseQty, 0)), 4);
    outboundStagedBaseQty = dAdd(
      outboundStagedBaseQty,
      Math.max(0, toDecimalNumber(b.outboundStagedBaseQty, 0)),
      4
    );
  }
  const availableBaseQty = dSub(
    onHandBaseQty,
    dAdd(reservedBaseQty, outboundStagedBaseQty, 4),
    4
  );

  const breakdown = formatCompoundStockBreakdown(
    onHandBaseQty,
    item.baseUnit?.nameAr || "حبة",
    (item.conversions || []).map((c) => ({
      label: c.unitName || c.customUnitLabel || c.unit?.nameAr || "وحدة",
      factorToBase: toDecimalNumber(c.multiplierToBase ?? c.factorToBase, 1),
    }))
  );

  const normMedia = normalizeItemMedia({
    imageUrl: typeof item.imageUrl === "string" ? item.imageUrl : null,
    mediaGalleryJson: typeof item.mediaGalleryJson === "string" ? item.mediaGalleryJson : "[]",
    shortVideoUrl: typeof item.shortVideoUrl === "string" ? item.shortVideoUrl : null,
    videoPosterUrl: typeof item.videoPosterUrl === "string" ? item.videoPosterUrl : null,
    videoDurationSec: typeof item.videoDurationSec === "number" ? item.videoDurationSec : null,
  });

  return {
    ...item,
    imageUrl: normMedia.imageUrl,
    mediaGallery: normMedia.mediaGallery,
    shortVideoUrl: normMedia.shortVideoUrl,
    videoPosterUrl: normMedia.videoPosterUrl,
    videoDurationSec: normMedia.videoDurationSec,
    tags: parseTagsJson(item.tagsJson),
    substituteItemIds: parseTagsJson(item.substituteItemIdsJson),
    onHandBaseQty: round4Decimal(onHandBaseQty),
    reservedBaseQty: round4Decimal(reservedBaseQty),
    outboundStagedBaseQty: round4Decimal(outboundStagedBaseQty),
    availableBaseQty: round4Decimal(availableBaseQty),
    compoundBreakdown: breakdown.formatted,
    breakdownParts: breakdown.parts,
    hasActiveOffer: (item.specialOffers || []).some((o) => Boolean(o.isActive)),
  };
}

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    await ensureSqliteDatabaseReady();
    const auth = await authorizeApiAction({}, req, { moduleId: "inventory", action: "view" });
    if (!auth.ok) return auth.response;

    await Promise.all([
      ensureDefaultUomsSeeded(),
      ensureDefaultCategoriesSeeded(),
      ensureDefaultWarehousesSeeded(),
    ]);

    const tenantSlug = getActiveTenantSlug();
    await ensureCommercialTenantDefaults(undefined, { tenantSlug, reconcileCatalog: true });
    const downloadGoldenPreset = (req.nextUrl.searchParams.get("downloadGoldenPreset") || "").trim();
    if (downloadGoldenPreset) {
      const { fileName, buffer } = buildGoldenSectorLibraryWorkbookBuffer(downloadGoldenPreset);
      return new NextResponse(new Uint8Array(buffer), {
        status: 200,
        headers: {
          "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "Content-Disposition": `attachment; filename="${fileName}"`,
          "Cache-Control": "no-store",
        },
      });
    }

    const previewGoldenPreset = (req.nextUrl.searchParams.get("previewGoldenPreset") || "").trim();
    if (previewGoldenPreset) {
      const items = getGoldenSectorLibrary(previewGoldenPreset);
      invalidateMarketplaceCache();
    return NextResponse.json({ success: true,
        presetCode: previewGoldenPreset.toUpperCase(),
        items,
      });
    }

    const itemId = (req.nextUrl.searchParams.get("itemId") || "").trim();

    if (itemId) {
      const item = await prisma.inventoryItem.findFirst({
        where: { id: itemId, tenantSlug },
        include: {
          category: true,
          baseUnit: true,
          defaultWarehouse: true,
          conversions: { orderBy: { sortOrder: "asc" }, include: { unit: true } },
          balances: { include: { warehouse: true } },
          optionGroups: {
            orderBy: { sortOrder: "asc" },
            include: { values: { orderBy: { sortOrder: "asc" } } },
          },
          variants: {
            orderBy: { createdAt: "asc" },
            include: { stockBalances: { include: { warehouse: true } } },
          },
          specialOffers: { orderBy: { createdAt: "desc" } },
          movements: {
            orderBy: { createdAt: "desc" },
            take: 50,
            include: { warehouse: true, enteredUnit: true },
          },
        },
      });
      if (!item) return jsonError("الصنف غير موجود ضمن نطاق المنشأة الحالي.", 404);
      invalidateMarketplaceCache();
    return NextResponse.json({ success: true,
        item: enrichControlItem(item),
      });
    }

    const search = (req.nextUrl.searchParams.get("search") || req.nextUrl.searchParams.get("q") || "").trim();
    const mode = (req.nextUrl.searchParams.get("mode") || "").trim().toLowerCase();
    const statusFilter = (req.nextUrl.searchParams.get("status") || "").trim().toUpperCase();
    const warehouseIdFilter = (req.nextUrl.searchParams.get("warehouseId") || "").trim() || null;

    if (mode === "typeahead" || req.nextUrl.searchParams.get("typeahead") === "1") {
      const limitParam = Number.parseInt(req.nextUrl.searchParams.get("limit") || "40", 10);
      const rawSector = (req.nextUrl.searchParams.get("sectorType") || "").trim().toUpperCase();
      const sectorFilter =
        rawSector === "COMMERCIAL" || rawSector === "HARVEST" ? rawSector : null;
      const res = await searchTenantCatalogTypeahead({
        tenantSlugWhere: tenantSlug,
        query: search,
        warehouseId: warehouseIdFilter,
        sectorType: sectorFilter,
        limit: Number.isFinite(limitParam) ? limitParam : 40,
        allowEmptyQuery: req.nextUrl.searchParams.get("allowEmpty") === "1",
        includeArchived: statusFilter === "ARCHIVED",
      });
      invalidateMarketplaceCache();
    return NextResponse.json({ success: true,
        tenantSlug,
        mode: "typeahead",
        ...res,
      });
    }

    const cursor = (req.nextUrl.searchParams.get("cursor") || "").trim() || null;
    const rawPageSize = req.nextUrl.searchParams.get("pageSize");
    const pageSize =
      rawPageSize && Number.isFinite(Number(rawPageSize)) && Number(rawPageSize) > 0
        ? Math.min(2000, Math.max(10, Math.floor(Number(rawPageSize))))
        : 200;
    const skipMeta = req.nextUrl.searchParams.get("skipMeta") === "true" || Boolean(cursor);

    const searchMode = !isSqliteRuntime() ? { mode: "insensitive" as const } : {};
    const searchOrClauses = search
      ? [
          { sku: { contains: search, ...searchMode } },
          { barcode: { contains: search, ...searchMode } },
          { nameAr: { contains: search, ...searchMode } },
          { nameEn: { contains: search, ...searchMode } },
          { brand: { contains: search, ...searchMode } },
          { tagsJson: { contains: search, ...searchMode } },
          {
            conversions: {
              some: { isActive: true, barcode: { contains: search, ...searchMode } },
            },
          },
          {
            barcodeAliases: {
              some: { isActive: true, barcode: { contains: search, ...searchMode } },
            },
          },
        ]
      : null;

    const itemsWhere = {
      tenantSlug,
      ...(statusFilter ? { status: statusFilter } : {}),
      ...(searchOrClauses ? { OR: searchOrClauses } : {}),
    };

    const [items, totalCount, archivedCount, units, categories, warehouses, publishedCards, importBatches] = await Promise.all([
      prisma.inventoryItem.findMany({
        where: itemsWhere,
        orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        take: pageSize + 1,
        include: {
          category: true,
          baseUnit: true,
          defaultWarehouse: true,
          conversions: { orderBy: { sortOrder: "asc" }, include: { unit: true } },
          balances: { include: { warehouse: true } },
          optionGroups: {
            orderBy: { sortOrder: "asc" },
            include: { values: { orderBy: { sortOrder: "asc" } } },
          },
          variants: {
            orderBy: { createdAt: "asc" },
            include: { stockBalances: { include: { warehouse: true } } },
          },
          specialOffers: { orderBy: { createdAt: "desc" } },
        },
      }),
      prisma.inventoryItem.count({ where: itemsWhere }),
      prisma.inventoryItem.count({ where: { ...itemsWhere, status: "ARCHIVED" } }),
      skipMeta
        ? Promise.resolve([])
        : prisma.unitOfMeasure.findMany({ orderBy: [{ isBaseDefault: "desc" }, { nameAr: "asc" }] }),
      skipMeta
        ? Promise.resolve([])
        : prisma.itemCategory.findMany({ orderBy: { nameAr: "asc" } }),
      skipMeta
        ? Promise.resolve([])
        : prisma.warehouse.findMany({ where: { isActive: true }, orderBy: { code: "asc" } }),
      prisma.portalCatalogBoardItem.findMany({
        where: { isPublished: true, inventoryItemId: { not: null } },
        select: { inventoryItemId: true },
        take: 5000,
      }),
      skipMeta
        ? Promise.resolve([])
        : prisma.catalogImportBatch.findMany({
            where: {
              tenantSlug,
              mode: "COMMIT",
              status: { in: ["COMMITTED", "PARTIAL_ERRORS", "PARTIAL_COMMITTED", "CLEANED_UP", "ROLLED_BACK"] },
            },
            orderBy: { createdAt: "desc" },
            take: 25,
          }),
    ]);

    const hasMore = Boolean(pageSize && items.length > pageSize);
    const pageItems = hasMore && pageSize ? items.slice(0, pageSize) : items;
    const nextCursor = hasMore && pageItems.length > 0 ? pageItems[pageItems.length - 1].id : null;

    const publishedItemIds = new Set(
      publishedCards.map((c) => c.inventoryItemId).filter((id): id is string => Boolean(id))
    );

    const serializedBatches = importBatches.map((b) => {
      const s = serializeImportBatch(b);
      return {
        id: s.id,
        batchNumber: s.batchNumber,
        fileName: s.fileName,
        fileFormat: s.fileFormat,
        mode: s.mode,
        status: s.status,
        totalRows: s.totalRows,
        validRows: s.validRows,
        invalidRows: s.invalidRows,
        committedItems: s.committedItems,
        createdByName: s.createdByName,
        createdAt: s.createdAt,
        diffSummary: s.diffSummary,
        chunkProgress: s.chunkProgress,
        audit: s.audit,
        hasErrors: s.hasErrors,
        canRollback: s.canRollback,
      };
    });

    const activeImportBatches = serializedBatches
      .filter((b) => b.canRollback)
      .slice(0, 12);

    invalidateMarketplaceCache();
    return NextResponse.json({ success: true,
      tenantSlug,
      totalCount,
      activeCount: Math.max(0, totalCount - archivedCount),
      archivedCount,
      nextCursor,
      hasMore,
      items: pageItems.map((it) => ({
        ...enrichControlItem(it),
        isPublishedOnPortal: publishedItemIds.has(it.id),
      })),
      presets: COMMERCIAL_SECTOR_PRESETS,
      units,
      categories,
      warehouses,
      importBatches: activeImportBatches,
      recentImportBatchHistory: serializedBatches.slice(0, 15),
    });
  } catch (err) {
    console.error("GET /api/ops/inventory/control error:", err);
    return jsonError("تعذر تحميل لوحة التحكم بالمخزون والأصناف", 500);
  }
});

async function handlePatch(req: NextRequest) {
  try {
    await ensureSqliteDatabaseReady();
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const auth = await authorizeApiAction(body, req, {
      moduleId: "inventory",
      action: "edit",
    });
    if (!auth.ok) return auth.response;

    const tenantSlug = getActiveTenantSlug();
    const itemId = String(body.itemId || body.id || "").trim();
    const field = String(body.field || "").trim();
    if (!itemId || !field) {
      return jsonError("معرف الصنف واسم الخلية مطلوبان للتعديل الفوري.", 400);
    }

    const actor = {
      userId: auth.actor.userId,
      userRole: auth.actor.userRole,
      userDisplay: auth.actor.userDisplay || "مسؤول المخزون",
    };

    const result = await prisma.$transaction(async (tx) => {
      await assertCommercialPostingDateOpenTx(tx, new Date());

      const item = await tx.inventoryItem.findFirst({
        where: { id: itemId, tenantSlug },
        include: { conversions: { orderBy: { sortOrder: "asc" } }, specialOffers: true },
      });
      if (!item) throw new Error("TENANT_SCOPE_MISMATCH: الصنف غير موجود ضمن نطاق المنشأة.");

      const before: Record<string, unknown> = {};
      const after: Record<string, unknown> = {};

      if (field === "bulkUnitPrice" || field === "wholesalePrice") {
        const val = round2Decimal(Number(body.value));
        if (!Number.isFinite(val) || val < 0) throw new Error("INVALID_PRICE: السعر يجب أن يكون >= 0.");
        const convId = body.conversionId ? String(body.conversionId).trim() : null;
        if (convId) {
          const conv = await tx.itemUnitConversion.findFirst({ where: { id: convId, itemId: item.id } });
          if (!conv) throw new Error("INVALID_CONVERSION_ID: وحدة التعبئة غير موجودة.");
          before.bulkUnitPrice = Number(conv.bulkUnitPrice ?? conv.sellPrice ?? 0);
          after.bulkUnitPrice = val;
          await tx.itemUnitConversion.update({
            where: { id: conv.id },
            data: { bulkUnitPrice: val, sellPrice: val },
          });
        } else {
          before.wholesalePrice = Number(item.wholesalePrice);
          after.wholesalePrice = val;
          await tx.inventoryItem.update({ where: { id: item.id }, data: { wholesalePrice: val } });
        }
      } else if (field === "partialUnitPrice" || field === "retailPrice") {
        const val = round2Decimal(Number(body.value));
        if (!Number.isFinite(val) || val < 0) throw new Error("INVALID_PRICE: السعر يجب أن يكون >= 0.");
        const convId = body.conversionId ? String(body.conversionId).trim() : null;
        if (convId) {
          const conv = await tx.itemUnitConversion.findFirst({ where: { id: convId, itemId: item.id } });
          if (!conv) throw new Error("INVALID_CONVERSION_ID: وحدة التعبئة غير موجودة.");
          before.partialUnitPrice = Number(conv.partialUnitPrice ?? 0);
          after.partialUnitPrice = val;
          await tx.itemUnitConversion.update({
            where: { id: conv.id },
            data: { partialUnitPrice: val },
          });
        } else {
          before.retailPrice = Number(item.retailPrice);
          after.retailPrice = val;
          await tx.inventoryItem.update({ where: { id: item.id }, data: { retailPrice: val } });
        }
      } else if (field === "minOrderQty") {
        const val = round4Decimal(Number(body.value));
        if (!Number.isFinite(val) || val <= 0) throw new Error("INVALID_MIN_ORDER_QTY: الحد الأدنى يجب أن يكون > 0.");
        before.minOrderQty = Number(item.minOrderQty);
        after.minOrderQty = val;
        await tx.inventoryItem.update({ where: { id: item.id }, data: { minOrderQty: val } });
      } else if (field === "stepQty") {
        const val = round4Decimal(Number(body.value));
        if (!Number.isFinite(val) || val <= 0) throw new Error("INVALID_STEP_QTY: خطوة الطلب يجب أن تكون > 0.");
        before.stepQty = Number(item.stepQty);
        after.stepQty = val;
        await tx.inventoryItem.update({ where: { id: item.id }, data: { stepQty: val } });
      } else if (field === "minStockAlert") {
        const val = round4Decimal(Number(body.value));
        if (!Number.isFinite(val) || val < 0) throw new Error("INVALID_ALERT_QTY: حد إعادة الطلب يجب أن يكون >= 0.");
        before.minStockAlert = Number(item.minStockAlert);
        after.minStockAlert = val;
        await tx.inventoryItem.update({ where: { id: item.id }, data: { minStockAlert: val } });
      } else if (field === "status") {
        const nextStatus = String(body.value || "").trim().toUpperCase();
        if (!(CATALOG_ITEM_STATUSES as readonly string[]).includes(nextStatus)) {
          throw new Error("INVALID_STATUS: حالة الصنف غير مدعومة.");
        }
        before.status = item.status;
        after.status = nextStatus;
        await tx.inventoryItem.update({
          where: { id: item.id },
          data: {
            status: nextStatus,
            isActive: nextStatus !== "PAUSED" && nextStatus !== "ARCHIVED",
            archivedAt: nextStatus === "ARCHIVED" ? new Date() : null,
          },
        });
      } else if (field === "offerToggle") {
        const active = Boolean(body.value);
        const offerId = body.offerId ? String(body.offerId).trim() : null;
        if (offerId) {
          const offer = await tx.itemSpecialOffer.findFirst({ where: { id: offerId, itemId: item.id } });
          if (!offer) throw new Error("INVALID_OFFER_ID: العرض الخاص غير موجود.");
          before.offerActive = offer.isActive;
          after.offerActive = active;
          await tx.itemSpecialOffer.update({ where: { id: offer.id }, data: { isActive: active } });
        } else {
          before.offersCount = item.specialOffers.length;
          after.offerActive = active;
          if (item.specialOffers.length > 0) {
            await tx.itemSpecialOffer.updateMany({
              where: { itemId: item.id, tenantSlug },
              data: { isActive: active },
            });
          } else if (active) {
            const pct = Math.min(100, Math.max(0, Number(body.discountPct || 5)));
            await tx.itemSpecialOffer.create({
              data: {
                tenantSlug,
                itemId: item.id,
                titleAr: `عرض سريع (${pct}%)`,
                offerType: "PERCENTAGE",
                saleModeTarget: "BOTH",
                discountPct: pct,
                badgeLabelAr: `خصم ${pct}%`,
                isActive: true,
                createdById: actor.userId ?? null,
              },
            });
          }
        }
      } else {
        throw new Error(`INVALID_CELL_FIELD: الحقل (${field}) غير مدعوم للتعديل المباشر.`);
      }

      await recordAuditDiffTx(tx, {
        userId: actor.userId,
        action: "UPDATE",
        entity: "InventoryItemCell",
        entityId: item.id,
        before,
        after,
        note: `تعديل خلية مباشر (${field}) للصنف ${item.sku}`,
      });

      await appendAuditLogTx(tx, {
        ...actor,
        actionType: "تعديل خلية صنف مباشر",
        entityReference: `Item:${item.sku}`,
        details: `${field}: ${JSON.stringify(before)} -> ${JSON.stringify(after)}`,
      });

      await syncInventoryItemToPortalBoardTx(tx, { itemId: item.id, actor });

      const refreshed = await tx.inventoryItem.findUniqueOrThrow({
        where: { id: item.id },
        include: {
          category: true,
          baseUnit: true,
          defaultWarehouse: true,
          conversions: { orderBy: { sortOrder: "asc" }, include: { unit: true } },
          balances: { include: { warehouse: true } },
          optionGroups: {
            orderBy: { sortOrder: "asc" },
            include: { values: { orderBy: { sortOrder: "asc" } } },
          },
          variants: {
            orderBy: { createdAt: "asc" },
            include: { stockBalances: { include: { warehouse: true } } },
          },
          specialOffers: { orderBy: { createdAt: "desc" } },
        },
      });
      return enrichControlItem(refreshed);
    });

    invalidateMarketplaceCache();
    return NextResponse.json({ success: true, item: result });
  } catch (err) {
    return mapControlError(err, "تعذر تحديث الخلية");
  }
}

async function handlePost(req: NextRequest) {
  try {
    await ensureSqliteDatabaseReady();
    await Promise.all([
      ensureDefaultUomsSeeded(),
      ensureDefaultCategoriesSeeded(),
      ensureDefaultWarehousesSeeded(),
    ]);

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(body.action || "").trim().toUpperCase();
    const auth = await authorizeApiAction(body, req, {
      moduleId: "inventory",
      action:
        action === "DELETE_SPECIAL_OFFER" || action === "CLEANUP_IMPORT_BATCH"
          ? "delete"
          : action === "UPSERT_ITEM_FULL" && !body.id
            ? "create"
            : "edit",
    });
    if (!auth.ok) return auth.response;

    const tenantSlug = getActiveTenantSlug();
    const actor = {
      userId: auth.actor.userId,
      userRole: auth.actor.userRole,
      userDisplay: auth.actor.userDisplay || "مسؤول المخزون",
    };

    if (action === "APPLY_SECTOR_PRESET") {
      const presetCode = String(body.presetCode || "FOOD_GROCERY").trim().toUpperCase();
      const preset =
        COMMERCIAL_SECTOR_PRESETS.find((p) => p.code === presetCode) ||
        COMMERCIAL_SECTOR_PRESETS[0];

      const seeded = await prisma.$transaction(async (tx) => {
        const cat = await resolveOrCreateCustomCategoryTx(tx, {
          categoryCode: preset.defaultCategoryCode,
          customCategoryName: preset.defaultCategoryAr,
        });
        const uoms = [];
        for (const pu of preset.recommendedPackUnits) {
          const u = await resolveOrCreateCustomUomTx(tx, {
            unitCode: pu.unitCode,
            customUnitLabel: pu.unitNameAr,
          });
          uoms.push(u);
        }
        await appendAuditLogTx(tx, {
          ...actor,
          actionType: "تفعيل قالب نشاط تجاري",
          entityReference: `Preset:${preset.code}`,
          details: `تجهيز تصنيف ${preset.defaultCategoryAr} مع ${uoms.length} وحدات تعبئة`,
        });
        return { preset, category: cat, units: uoms };
      });

      invalidateMarketplaceCache();
    return NextResponse.json({ success: true, ...seeded }, { status: 201 });
    }

    if (action === "SEED_GOLDEN_SECTOR_LIBRARY") {
      const presetCode = String(body.presetCode || "FOOD_GROCERY").trim().toUpperCase();
      const seeded = await prisma.$transaction((tx) =>
        seedGoldenSectorLibraryTx(tx, { presetCode, actor })
      );
      invalidateMarketplaceCache();
    return NextResponse.json({ success: true, ...seeded }, { status: 201 });
    }

    if (action === "BUCKET_ACTION") {
      const op = String(body.bucketAction || "").trim().toUpperCase();
      const itemId = String(body.itemId || "").trim();
      const variantId = body.variantId ? String(body.variantId).trim() : null;
      const whId = String(body.warehouseId || "").trim();
      if (!itemId || !whId) {
        return jsonError("معرف الصنف ومعرف المستودع مطلوبان لتنفيذ حركة الرصيد.", 400);
      }

      const bucketResult = await prisma.$transaction(async (tx) => {
        const postDate = body.postingDate ? new Date(String(body.postingDate)) : new Date();
        const whRow = await tx.warehouse.findUnique({ where: { id: whId }, select: { costCenterId: true } });
        const resolvedCcId = body.costCenterId ? String(body.costCenterId) : whRow?.costCenterId ?? null;

        if (op === "RECEIVE") {
          const qtyIn = Number(body.qtyBase ?? body.qty ?? 0);
          const recState = await receiveStockBucketTx(tx, {
            tenantSlug,
            itemId,
            warehouseId: whId,
            variantId,
            qtyBase: qtyIn,
            unitCostBase: body.unitCostBase !== undefined ? Number(body.unitCostBase) : undefined,
            notes: body.notes ? String(body.notes) : undefined,
            postingDate: body.postingDate ? String(body.postingDate) : undefined,
            actor,
          });
          const item = await tx.inventoryItem.findUnique({ where: { id: itemId } });
          if (item) {
            const unitCost =
              body.unitCostBase !== undefined
                ? Number(body.unitCostBase)
                : toDecimalNumber(recState.avgUnitCostBase, 0) || toDecimalNumber(item.purchasePrice, 0);
            const recVal = round2Decimal(dMul(qtyIn, unitCost, 4));
            if (recVal > 0.005) {
              const settingsRow = await tx.systemSettings.findUnique({ where: { id: "default" } });
              const controlAccounts = parseAccountingSettings(settingsRow).controlAccounts;
              const invSpec = resolveInventoryGlAccountSpec(item, controlAccounts);
              const defProj = await tx.project.findFirst({ orderBy: { createdAt: "asc" }, select: { id: true } });
              await postJournalEntry({
                tx,
                date: postDate,
                reference: `RCV-${item.sku}`,
                narrationAr: `توريد مخزون ${item.nameAr} (${item.sku}) × ${qtyIn}`,
                narrationEn: `Inventory Receipt (${item.sku})`,
                sourceType: "INVENTORY_MOVEMENT",
                sourceId: itemId,
                projectId: defProj?.id ?? null,
                costCenterId: resolvedCcId,
                createdById: actor.userId ?? undefined,
                status: "POSTED",
                skipApprovalCheck: true,
                lines: [
                  { ...invSpec, debit: recVal, costCenterId: resolvedCcId, memo: `وارد مخزون: ${item.nameAr}` },
                  {
                    accountCode: body.contraAccountCode
                      ? String(body.contraAccountCode).trim()
                      : controlAccounts.grnClearingAccount || "215101",
                    credit: recVal,
                    costCenterId: resolvedCcId,
                    memo: `وسيط استلام / توريد مخزني - ${item.sku}`,
                  },
                ],
              });
            }
          }
          return recState;
        }
        if (op === "RESERVE") {
          return reserveStockBucketTx(tx, {
            tenantSlug,
            itemId,
            warehouseId: whId,
            variantId,
            qtyBase: Number(body.qtyBase ?? body.qty ?? 0),
            customerId: body.customerId ? String(body.customerId) : null,
            additionalCreditAmount:
              body.additionalCreditAmount !== undefined ? Number(body.additionalCreditAmount) : undefined,
            referenceId: body.referenceId ? String(body.referenceId) : null,
            postingDate: body.postingDate ? String(body.postingDate) : undefined,
            actor,
          });
        }
        if (op === "RELEASE_RESERVATION") {
          return releaseReservationBucketTx(tx, {
            tenantSlug,
            itemId,
            warehouseId: whId,
            variantId,
            qtyBase: Number(body.qtyBase ?? body.qty ?? 0),
            referenceId: body.referenceId ? String(body.referenceId) : null,
            postingDate: body.postingDate ? String(body.postingDate) : undefined,
            actor,
          });
        }
        if (op === "STAGE_OUTBOUND") {
          return stageOutboundBucketTx(tx, {
            tenantSlug,
            itemId,
            warehouseId: whId,
            variantId,
            qtyBase: Number(body.qtyBase ?? body.qty ?? 0),
            fromUnreserved: Boolean(body.fromUnreserved),
            referenceId: body.referenceId ? String(body.referenceId) : null,
            postingDate: body.postingDate ? String(body.postingDate) : undefined,
            actor,
          });
        }
        if (op === "DISPATCH_COMMIT") {
          const qtyOut = Number(body.qtyBase ?? body.qty ?? 0);
          const dispState = await commitOutboundDispatchBucketTx(tx, {
            tenantSlug,
            itemId,
            warehouseId: whId,
            variantId,
            qtyBase: qtyOut,
            referenceId: body.referenceId ? String(body.referenceId) : null,
            notes: body.notes ? String(body.notes) : undefined,
            postingDate: body.postingDate ? String(body.postingDate) : undefined,
            actor,
          });
          const item = await tx.inventoryItem.findUnique({ where: { id: itemId } });
          if (item) {
            const dispVal = round2Decimal(
              dispState.totalCost ?? dMul(qtyOut, dispState.unitCostOutBase ?? dispState.avgUnitCostBase, 4)
            );
            if (dispVal > 0.005) {
              const settingsRow = await tx.systemSettings.findUnique({ where: { id: "default" } });
              const controlAccounts = parseAccountingSettings(settingsRow).controlAccounts;
              const invSpec = resolveInventoryGlAccountSpec(item, controlAccounts);
              const cogsSpec = item.cogsAccountId
                ? { accountId: item.cogsAccountId }
                : { accountCode: controlAccounts.cogsInventoryAccount || controlAccounts.cogsAccount || "512201" };
              const defProj = await tx.project.findFirst({ orderBy: { createdAt: "asc" }, select: { id: true } });
              await postJournalEntry({
                tx,
                date: postDate,
                reference: `DSP-${item.sku}`,
                narrationAr: `صرف مخزني وتكلفة مبيعات ${item.nameAr} (${item.sku}) × ${qtyOut}`,
                narrationEn: `Inventory Dispatch Commit (${item.sku})`,
                sourceType: "INVENTORY_MOVEMENT",
                sourceId: itemId,
                projectId: defProj?.id ?? null,
                costCenterId: resolvedCcId,
                createdById: actor.userId ?? undefined,
                status: "POSTED",
                skipApprovalCheck: true,
                lines: [
                  { ...cogsSpec, debit: dispVal, costCenterId: resolvedCcId, memo: `تكلفة منصرف مخزني - ${item.sku}` },
                  { ...invSpec, credit: dispVal, costCenterId: resolvedCcId, memo: `منصرف مخزون - ${item.sku}` },
                ],
              });
            }
          }
          return dispState;
        }
        if (op === "ADJUST") {
          const deltaBaseQty = Number(body.deltaBaseQty ?? body.qtyBase ?? 0);
          const item = await tx.inventoryItem.findFirst({
            where: { id: itemId, tenantSlug },
          });
          if (!item) throw new Error("TENANT_SCOPE_MISMATCH: الصنف غير موجود.");
          const existingSb = await tx.stockBalance.findUnique({
            where: { itemId_warehouseId: { itemId, warehouseId: whId } },
            select: { avgUnitCostBase: true },
          });
          const unitCost =
            body.unitCostBase !== undefined
              ? Number(body.unitCostBase)
              : toDecimalNumber(existingSb?.avgUnitCostBase, 0) || toDecimalNumber(item.purchasePrice, 0);

          if (deltaBaseQty < 0 && !Boolean(body.skipApprovalCheck && auth.actor.userRole === "SUPER_ADMIN")) {
            const writeOffVal = round2Decimal(Math.abs(deltaBaseQty) * unitCost);
            const approval = await evaluateAndRouteApprovalTx(tx, {
              module: "INVENTORY",
              actionType: "STOCK_WRITE_OFF",
              targetType: "InventoryWriteOff",
              targetId: itemId,
              documentNumber: item.sku,
              summaryAr: `اعتماد شطب / تخفيض مخزون ${item.nameAr} (${Math.abs(deltaBaseQty)} وحدة بقيمة ${writeOffVal})`,
              summaryEn: `Stock Write-Off Approval (${item.sku})`,
              amountBase: writeOffVal,
              currencyCode: "YER",
              afterSnapshot: {
                tenantSlug,
                itemId,
                warehouseId: whId,
                variantId,
                deltaBaseQty,
                unitCostBase: unitCost,
                notes: body.notes ? String(body.notes) : undefined,
                postingDate: body.postingDate ? String(body.postingDate) : undefined,
              },
              requestedById: actor.userId,
              requestedByName: actor.userDisplay,
              onlyIfRuleMatches: true,
            });
            if (approval.requiresApproval) {
              return { requiresApproval: true, approvalRequest: approval.request };
            }
          }

          const adjRes = await adjustStockBucketTx(tx, {
            tenantSlug,
            itemId,
            warehouseId: whId,
            variantId,
            deltaBaseQty,
            unitCostBase: body.unitCostBase !== undefined ? Number(body.unitCostBase) : undefined,
            notes: body.notes ? String(body.notes) : undefined,
            postingDate: body.postingDate ? String(body.postingDate) : undefined,
            actor,
          });
          const adjVal = round2Decimal(Math.abs(deltaBaseQty) * (unitCost || adjRes.avgUnitCostBase || 0));
          if (adjVal > 0.005 && Math.abs(deltaBaseQty) > 0.0001) {
            const settingsRow = await tx.systemSettings.findUnique({ where: { id: "default" } });
            const controlAccounts = parseAccountingSettings(settingsRow).controlAccounts;
            const invSpec = resolveInventoryGlAccountSpec(item, controlAccounts);
            const varianceCode = body.contraAccountCode
              ? String(body.contraAccountCode).trim()
              : controlAccounts.inventoryShrinkageAccount || "512301";
            const defProj = await tx.project.findFirst({ orderBy: { createdAt: "asc" }, select: { id: true } });
            await postJournalEntry({
              tx,
              date: postDate,
              reference: `ADJ-${item.sku}`,
              narrationAr:
                deltaBaseQty < 0
                  ? `تسوية عجز / تلف مخزون ${item.nameAr} (${item.sku})`
                  : `تسوية زيادة مخزون ${item.nameAr} (${item.sku})`,
              narrationEn: `Inventory Adjustment (${item.sku})`,
              sourceType: "INVENTORY_MOVEMENT",
              sourceId: itemId,
              projectId: defProj?.id ?? null,
              costCenterId: resolvedCcId,
              createdById: actor.userId ?? undefined,
              status: "POSTED",
              skipApprovalCheck: true,
              lines:
                deltaBaseQty < 0
                  ? [
                    { accountCode: varianceCode, debit: adjVal, costCenterId: resolvedCcId, memo: `فروق تسوية وتلف مخزني - ${item.sku}` },
                    { ...invSpec, credit: adjVal, costCenterId: resolvedCcId, memo: `تخفيض رصيد المخزون - ${item.sku}` },
                  ]
                  : [
                    { ...invSpec, debit: adjVal, costCenterId: resolvedCcId, memo: `زيادة جردية للمخزون - ${item.sku}` },
                    { accountCode: varianceCode, credit: adjVal, costCenterId: resolvedCcId, memo: `مقابل تسوية زيادة مخزنية - ${item.sku}` },
                  ],
            });
          }
          return adjRes;
        }
        if (op === "TRANSFER") {
          const toWhId = String(body.toWarehouseId || "").trim();
          if (!toWhId) throw new Error("INVALID_TARGET_WAREHOUSE: المستودع المستلم مطلوب للتحويل.");
          return transferWarehouseStockBucketTx(tx, {
            tenantSlug,
            itemId,
            fromWarehouseId: whId,
            toWarehouseId: toWhId,
            variantId,
            qtyBase: Number(body.qtyBase ?? body.qty ?? 0),
            notes: body.notes ? String(body.notes) : undefined,
            postingDate: body.postingDate ? String(body.postingDate) : undefined,
            actor,
          });
        }
        throw new Error(`INVALID_BUCKET_ACTION: عملية الرصيد غير معروفة (${op}).`);
      });

      if (bucketResult && typeof bucketResult === "object" && "requiresApproval" in bucketResult && bucketResult.requiresApproval) {
        invalidateMarketplaceCache();
    return NextResponse.json({ success: true,
          requiresApproval: true,
          approvalRequest: (bucketResult as { approvalRequest?: unknown }).approvalRequest ?? null,
        }, { status: 202 });
      }
      invalidateMarketplaceCache();
    return NextResponse.json({ success: true, bucket: bucketResult });
    }

    if (action === "UPSERT_OPTION_MATRIX") {
      const itemId = String(body.itemId || "").trim();
      if (!itemId) return jsonError("معرف الصنف مطلوب لحفظ الخيارات والمتغيرات.", 400);

      const updatedItem = await prisma.$transaction(async (tx) => {
        const item = await tx.inventoryItem.findFirst({ where: { id: itemId, tenantSlug } });
        if (!item) throw new Error("TENANT_SCOPE_MISMATCH: الصنف غير موجود.");

        const groups = Array.isArray(body.optionGroups)
          ? (body.optionGroups as Array<Record<string, unknown>>)
          : [];
        await tx.itemOptionGroup.deleteMany({ where: { itemId: item.id } });

        for (let gIdx = 0; gIdx < groups.length; gIdx++) {
          const g = groups[gIdx];
          const gNameAr = String(g.customName || g.nameAr || "").trim();
          if (!gNameAr) continue;
          const gCode = String(g.code || "").trim().toUpperCase();
          const createdGroup = await tx.itemOptionGroup.create({
            data: {
              tenantSlug,
              itemId: item.id,
              code: gCode && gCode !== "OTHER" ? gCode : slugifyLookupCode(gNameAr, "OPT"),
              nameAr: gNameAr,
              nameEn: g.nameEn ? String(g.nameEn).trim() : gNameAr,
              isCustom: Boolean(g.isCustom || g.code === "OTHER"),
              sortOrder: gIdx,
            },
          });

          const vals = Array.isArray(g.values) ? (g.values as Array<Record<string, unknown>>) : [];
          for (let vIdx = 0; vIdx < vals.length; vIdx++) {
            const v = vals[vIdx];
            const labelAr = String(v.customLabel || v.labelAr || v || "").trim();
            if (!labelAr) continue;
            const vCode = String(v.valueCode || "").trim().toUpperCase();
            await tx.itemOptionValue.create({
              data: {
                groupId: createdGroup.id,
                valueCode: vCode && vCode !== "OTHER" ? vCode : slugifyLookupCode(labelAr, "VAL"),
                labelAr,
                labelEn: v.labelEn ? String(v.labelEn).trim() : labelAr,
                isCustom: Boolean(v.isCustom || v.valueCode === "OTHER"),
                priceDelta: round2Decimal(Number(v.priceDelta || 0)),
                sortOrder: vIdx,
              },
            });
          }
        }

        if (Array.isArray(body.variants)) {
          const wh = await resolveOrCreateCustomWarehouseTx(tx, {
            warehouseId: item.defaultWarehouseId,
          });
          await tx.itemVariant.deleteMany({ where: { itemId: item.id } });
          for (const rawVar of body.variants as Array<Record<string, unknown>>) {
            const vSku =
              String(rawVar.sku || "").trim().toUpperCase() ||
              `${item.sku}-${crypto.randomUUID().slice(0, 4).toUpperCase()}`;
            const titleAr = String(rawVar.titleAr || item.nameAr).trim();
            const createdVar = await tx.itemVariant.create({
              data: {
                tenantSlug,
                itemId: item.id,
                sku: vSku,
                barcode: rawVar.barcode ? String(rawVar.barcode).trim() : null,
                titleAr,
                titleEn: rawVar.titleEn ? String(rawVar.titleEn).trim() : titleAr,
                optionValuesJson: JSON.stringify(rawVar.optionValues || {}),
                unitCode: rawVar.unitCode ? String(rawVar.unitCode).trim().toUpperCase() : null,
                multiplierToBase: Math.max(0.0001, Number(rawVar.multiplierToBase || 1)),
                allowBulk: rawVar.allowBulk !== undefined ? Boolean(rawVar.allowBulk) : true,
                allowPartial: rawVar.allowPartial !== undefined ? Boolean(rawVar.allowPartial) : true,
                bulkPriceOverride:
                  rawVar.bulkPriceOverride !== undefined && rawVar.bulkPriceOverride !== null
                    ? round2Decimal(Number(rawVar.bulkPriceOverride))
                    : null,
                partialPriceOverride:
                  rawVar.partialPriceOverride !== undefined && rawVar.partialPriceOverride !== null
                    ? round2Decimal(Number(rawVar.partialPriceOverride))
                    : null,
                purchaseCostOverride:
                  rawVar.purchaseCostOverride !== undefined && rawVar.purchaseCostOverride !== null
                    ? round2Decimal(Number(rawVar.purchaseCostOverride))
                    : null,
                minOrderQty: Math.max(0.0001, Number(rawVar.minOrderQty || 1)),
                stepQty: Math.max(0.0001, Number(rawVar.stepQty || 1)),
                isActive: rawVar.isActive !== undefined ? Boolean(rawVar.isActive) : true,
              },
            });
            const initQty = Math.max(0, round4Decimal(Number(rawVar.onHandBaseQty || 0)));
            if (wh?.id && initQty > 0) {
              await tx.variantStockBalance.create({
                data: {
                  tenantSlug,
                  itemId: item.id,
                  variantId: createdVar.id,
                  warehouseId: wh.id,
                  onHandBaseQty: initQty,
                  availableBaseQty: initQty,
                },
              });
            }
          }
        }

        await appendAuditLogTx(tx, {
          ...actor,
          actionType: "تحديث خيارات ومتغيرات الصنف",
          entityReference: `Item:${item.sku}`,
          details: `تحديث ${groups.length} مجموعات خيارات للمنتج ${item.nameAr}`,
        });

        return tx.inventoryItem.findUniqueOrThrow({
          where: { id: item.id },
          include: {
            category: true,
            baseUnit: true,
            defaultWarehouse: true,
            conversions: { orderBy: { sortOrder: "asc" }, include: { unit: true } },
            balances: { include: { warehouse: true } },
            optionGroups: {
              orderBy: { sortOrder: "asc" },
              include: { values: { orderBy: { sortOrder: "asc" } } },
            },
            variants: {
              orderBy: { createdAt: "asc" },
              include: { stockBalances: { include: { warehouse: true } } },
            },
            specialOffers: { orderBy: { createdAt: "desc" } },
          },
        });
      });

      invalidateMarketplaceCache();
    return NextResponse.json({ success: true, item: enrichControlItem(updatedItem) });
    }

    if (action === "UPSERT_SPECIAL_OFFER") {
      const itemId = String(body.itemId || "").trim();
      if (!itemId) return jsonError("معرف الصنف مطلوب لحفظ العرض الخاص.", 400);
      const offer = await prisma.$transaction(async (tx) => {
        const item = await tx.inventoryItem.findFirst({ where: { id: itemId, tenantSlug } });
        if (!item) throw new Error("TENANT_SCOPE_MISMATCH: الصنف غير موجود.");

        const data = {
          tenantSlug,
          itemId: item.id,
          variantId: body.variantId ? String(body.variantId).trim() : null,
          titleAr: String(body.titleAr || "عرض تجاري خاص").trim(),
          titleEn: body.titleEn ? String(body.titleEn).trim() : null,
          offerType: String(body.offerType || "PERCENTAGE").trim().toUpperCase(),
          saleModeTarget: String(body.saleModeTarget || "BOTH").trim().toUpperCase(),
          clientTier: body.clientTier ? String(body.clientTier).trim() : null,
          discountPct: Math.min(100, Math.max(0, round2Decimal(Number(body.discountPct || 0)))),
          discountAmount: Math.max(0, round2Decimal(Number(body.discountAmount || 0))),
          specialUnitPrice:
            body.specialUnitPrice !== undefined && body.specialUnitPrice !== null && body.specialUnitPrice !== ""
              ? Math.max(0, round2Decimal(Number(body.specialUnitPrice)))
              : null,
          minQty: Math.max(0.0001, Number(body.minQty || 1)),
          unitCode: body.unitCode ? String(body.unitCode).trim().toUpperCase() : null,
          buyQty: body.buyQty ? Number(body.buyQty) : null,
          bonusQty: body.bonusQty ? Number(body.bonusQty) : null,
          bonusUnitCode: body.bonusUnitCode ? String(body.bonusUnitCode).trim().toUpperCase() : null,
          slabRulesJson:
            typeof body.slabRulesJson === "string"
              ? body.slabRulesJson
              : JSON.stringify(Array.isArray(body.slabRules) ? body.slabRules : []),
          startsAt: body.startsAt ? new Date(String(body.startsAt)) : null,
          endsAt: body.endsAt ? new Date(String(body.endsAt)) : null,
          badgeLabelAr: body.badgeLabelAr ? String(body.badgeLabelAr).trim() : null,
          isActive: body.isActive !== undefined ? Boolean(body.isActive) : true,
          createdById: actor.userId ?? null,
        };

        const saved = body.offerId
          ? await tx.itemSpecialOffer.update({
            where: { id: String(body.offerId) },
            data,
          })
          : await tx.itemSpecialOffer.create({ data });

        let offerApproval: { requiresApproval: boolean; request: { id: string; requestNumber: string } | null } = {
          requiresApproval: false,
          request: null,
        };
        if (!Boolean(body.skipApprovalCheck && auth.actor.userRole === "SUPER_ADMIN") && data.isActive) {
          const impactBase = Math.max(data.discountAmount || 0, data.discountPct || 0, 1);
          offerApproval = await evaluateAndRouteApprovalTx(tx, {
            module: "SALES",
            actionType: "PRICE_OFFER_OVERRIDE",
            targetType: "ItemSpecialOffer",
            targetId: saved.id,
            documentNumber: item.sku,
            summaryAr: `اعتماد عرض خاص على ${item.nameAr}: ${saved.titleAr}`,
            summaryEn: `Special Offer Approval (${item.sku}): ${saved.titleAr}`,
            amountBase: impactBase,
            currencyCode: "YER",
            afterSnapshot: { offerId: saved.id, titleAr: saved.titleAr, offerType: saved.offerType, discountPct: data.discountPct, discountAmount: data.discountAmount },
            requestedById: actor.userId,
            requestedByName: actor.userDisplay,
            onlyIfRuleMatches: true,
          });
          if (offerApproval.requiresApproval) {
            await tx.itemSpecialOffer.update({
              where: { id: saved.id },
              data: { isActive: false },
            });
          }
        }

        await appendAuditLogTx(tx, {
          ...actor,
          actionType: "إدارة عرض خاص للصنف",
          entityReference: `Item:${item.sku}`,
          details: `${saved.titleAr} (${saved.offerType})${offerApproval.requiresApproval ? " [معلق للاعتماد]" : ""}`,
        });

        return {
          offer: offerApproval.requiresApproval ? { ...saved, isActive: false } : saved,
          requiresApproval: offerApproval.requiresApproval,
          approvalRequest: offerApproval.request,
        };
      });
      invalidateMarketplaceCache();
    return NextResponse.json({ success: true,
        offer: offer.offer,
        requiresApproval: offer.requiresApproval,
        approvalRequest: offer.approvalRequest,
      }, { status: body.offerId ? 200 : 201 });
    }

    if (action === "DELETE_SPECIAL_OFFER") {
      const offerId = String(body.offerId || "").trim();
      if (!offerId) return jsonError("معرف العرض مطلوب للحذف.", 400);
      await prisma.itemSpecialOffer.deleteMany({ where: { id: offerId, tenantSlug } });
      return NextResponse.json({ success: true });
    }

    if (action === "UPSERT_ITEM_FULL") {
      const nameAr = String(body.nameAr || "").trim();
      if (!nameAr) return jsonError("اسم الصنف بالعربية مطلوب.", 400);

      const saved = await prisma.$transaction(async (tx) => {
        const baseUom = await resolveOrCreateCustomUomTx(tx, {
          unitId: body.baseUnitId ? String(body.baseUnitId) : null,
          unitCode: body.baseUnitCode ? String(body.baseUnitCode) : null,
          customUnitLabel: body.customBaseUnitName ? String(body.customBaseUnitName) : null,
        });
        const cat = await resolveOrCreateCustomCategoryTx(tx, {
          categoryId: body.categoryId ? String(body.categoryId) : null,
          categoryCode: body.categoryCode ? String(body.categoryCode) : null,
          customCategoryName: body.customCategoryName ? String(body.customCategoryName) : null,
        });
        const wh = await resolveOrCreateCustomWarehouseTx(tx, {
          warehouseId: body.defaultWarehouseId ? String(body.defaultWarehouseId) : null,
          warehouseCode: body.defaultWarehouseCode ? String(body.defaultWarehouseCode) : null,
          customWarehouseName: body.customWarehouseName ? String(body.customWarehouseName) : null,
        });

        const rawSkuInput =
          normalizeCatalogSku(body.sku) ||
          `COM-${Date.now().toString(36).toUpperCase()}`;
        const rawBarcodeInput = normalizeCatalogBarcode(body.barcode);
        const unitTiersPre = Array.isArray(body.units)
          ? (body.units as Array<Record<string, unknown>>)
          : [];
        const dupPolicy =
          String(body.duplicatePolicy || (body.id ? "UPDATE" : "REJECT")).trim().toUpperCase() === "UPDATE"
            ? "UPDATE"
            : "REJECT";

        const conflictCheck = await validateSkuAndBarcodeConflictTx(tx, {
          id: body.id ? String(body.id) : null,
          sku: rawSkuInput,
          barcode: rawBarcodeInput,
          unitBarcodes: unitTiersPre.map((u) => (u.barcode ? String(u.barcode) : null)),
          duplicatePolicy: dupPolicy,
        });
        const sku = conflictCheck.normalizedSku || rawSkuInput;

        const rawStatus = String(body.status || "ACTIVE").trim().toUpperCase();
        const itemData = {
          tenantSlug,
          sku,
          barcode: conflictCheck.normalizedBarcode,
          nameAr,
          nameEn: String(body.nameEn || nameAr).trim(),
          brand: body.brand ? String(body.brand).trim() || null : null,
          categoryId: cat?.id ?? null,
          subCategory: body.subCategory ? String(body.subCategory).trim() || null : null,
          tagsJson: JSON.stringify(normalizeTagsInput(body.tags)),
          substituteItemIdsJson: JSON.stringify(normalizeTagsInput(body.substituteItemIds)),
          itemType: String(body.itemType || "STOCKABLE").trim() || "STOCKABLE",
          sectorType: String(body.sectorType || "COMMERCIAL").trim().toUpperCase(),
          grade: body.grade ? String(body.grade).trim() || null : null,
          origin: body.countryOfOrigin ? String(body.countryOfOrigin).trim() || null : null,
          producerCompany: body.brand ? String(body.brand).trim() || null : null,
          countryOfOrigin: body.countryOfOrigin ? String(body.countryOfOrigin).trim() || null : null,
          productionDate: body.productionDate ? String(body.productionDate).trim().slice(0, 10) : null,
          expiryDate: body.expiryDate ? String(body.expiryDate).trim().slice(0, 10) : null,
          ...(body.imageUrl !== undefined
            ? { imageUrl: body.imageUrl ? String(body.imageUrl).trim() : null }
            : {}),
          ...(body.mediaGallery !== undefined || body.mediaGalleryJson !== undefined
            ? {
                mediaGalleryJson: serializeMediaGallery(
                  normalizeMediaGallery(
                    body.mediaGallery !== undefined ? body.mediaGallery : body.mediaGalleryJson
                  )
                ),
              }
            : {}),
          ...(body.shortVideoUrl !== undefined
            ? { shortVideoUrl: isSafeItemMediaUrl(body.shortVideoUrl) }
            : {}),
          ...(body.videoPosterUrl !== undefined
            ? { videoPosterUrl: isSafeItemMediaUrl(body.videoPosterUrl) }
            : {}),
          ...(body.videoDurationSec !== undefined
            ? {
                videoDurationSec:
                  body.videoDurationSec === null || body.videoDurationSec === ""
                    ? null
                    : Math.min(15, Math.max(0, Number(body.videoDurationSec) || 0)),
              }
            : {}),
          trackBatchOrLot: Boolean(body.trackBatchOrLot),
          trackExpiry: Boolean(body.trackExpiry || body.expiryDate),
          status: rawStatus,
          baseUnitId: baseUom.id,
          defaultWarehouseId: wh?.id ?? null,
          purchasePrice: Math.max(0, round2Decimal(Number(body.purchasePrice || 0))),
          dispatchCost: Math.max(0, round2Decimal(Number(body.dispatchCost || 0))),
          taxRate: Math.max(0, round2Decimal(Number(body.taxRate || 0))),
          wholesalePrice: Math.max(0, round2Decimal(Number(body.wholesalePrice || 0))),
          retailPrice: Math.max(0, round2Decimal(Number(body.retailPrice || 0))),
          minSellPrice: Math.max(0, round2Decimal(Number(body.minSellPrice || 0))),
          minOrderQty: Math.max(0.0001, Number(body.minOrderQty || 1)),
          stepQty: Math.max(0.0001, Number(body.stepQty || 1)),
          allowBulk: body.allowBulk !== undefined ? Boolean(body.allowBulk) : true,
          allowPartial: body.allowPartial !== undefined ? Boolean(body.allowPartial) : true,
          minStockAlert: Math.max(0, round4Decimal(Number(body.minStockAlert || 0))),
          maxStockLevel: Math.max(0, round4Decimal(Number(body.maxStockLevel || 0))),
          isActive: rawStatus !== "PAUSED" && rawStatus !== "ARCHIVED",
          archivedAt: rawStatus === "ARCHIVED" ? new Date() : null,
        };

        const item = body.id
          ? await tx.inventoryItem.update({
            where: { id: String(body.id) },
            data: itemData,
          })
          : await tx.inventoryItem.upsert({
            where: { sku },
            update: itemData,
            create: itemData,
          });

        const unitTiers = Array.isArray(body.units)
          ? (body.units as Array<Record<string, unknown>>)
          : [];
        if (unitTiers.length > 0) {
          await tx.itemUnitConversion.deleteMany({ where: { itemId: item.id } });
          for (let idx = 0; idx < unitTiers.length; idx++) {
            const u = unitTiers[idx];
            const mult = Number(u.multiplierToBase ?? u.factorToBase);
            if (!Number.isFinite(mult) || mult <= 0) continue;
            const resolved = await resolveOrCreateCustomUomTx(tx, {
              unitId: u.unitId ? String(u.unitId) : null,
              unitCode: u.unitCode ? String(u.unitCode) : null,
              customUnitLabel: u.unitName || u.customUnitLabel ? String(u.unitName || u.customUnitLabel) : null,
            });
            const bulkP = u.bulkUnitPrice !== undefined && u.bulkUnitPrice !== null ? Number(u.bulkUnitPrice) : null;
            const partialP = u.partialUnitPrice !== undefined && u.partialUnitPrice !== null ? Number(u.partialUnitPrice) : null;
            await tx.itemUnitConversion.upsert({
              where: { itemId_unitId: { itemId: item.id, unitId: resolved.id } },
              update: {
                unitCode: resolved.code,
                unitName: String(u.unitName || resolved.nameAr),
                customUnitLabel: u.customUnitLabel ? String(u.customUnitLabel) : null,
                factorToBase: mult,
                multiplierToBase: mult,
                barcode: u.barcode ? String(u.barcode) : null,
                allowBulk: u.allowBulk !== undefined ? Boolean(u.allowBulk) : true,
                allowPartial: u.allowPartial !== undefined ? Boolean(u.allowPartial) : false,
                bulkUnitPrice: bulkP,
                partialUnitPrice: partialP,
                sellPrice: bulkP ?? partialP,
                minOrderQty: Math.max(0.0001, Number(u.minOrderQty || 1)),
                stepQty: Math.max(0.0001, Number(u.stepQty || 1)),
                sortOrder: idx,
                isActive: true,
              },
              create: {
                itemId: item.id,
                unitId: resolved.id,
                unitCode: resolved.code,
                unitName: String(u.unitName || resolved.nameAr),
                customUnitLabel: u.customUnitLabel ? String(u.customUnitLabel) : null,
                factorToBase: mult,
                multiplierToBase: mult,
                barcode: u.barcode ? String(u.barcode) : null,
                allowBulk: u.allowBulk !== undefined ? Boolean(u.allowBulk) : true,
                allowPartial: u.allowPartial !== undefined ? Boolean(u.allowPartial) : false,
                bulkUnitPrice: bulkP,
                partialUnitPrice: partialP,
                sellPrice: bulkP ?? partialP,
                minOrderQty: Math.max(0.0001, Number(u.minOrderQty || 1)),
                stepQty: Math.max(0.0001, Number(u.stepQty || 1)),
                sortOrder: idx,
                isActive: true,
              },
            });
          }
        }

        const openingBase = Number(body.openingQtyBase || 0);
        if (!body.id && Number.isFinite(openingBase) && openingBase > 0 && wh?.id) {
          await receiveStockBucketTx(tx, {
            tenantSlug,
            itemId: item.id,
            warehouseId: wh.id,
            qtyBase: openingBase,
            unitCostBase: itemData.purchasePrice,
            movementType: "OPENING",
            referenceType: "CONTROL_PANEL",
            referenceId: item.id,
            notes: "رصيد افتتاحي عند تسجيل الصنف",
            actor,
          });
          const openVal = round2Decimal(dMul(openingBase, itemData.purchasePrice, 4));
          if (openVal > 0.005) {
            const whCcRow = await tx.warehouse.findUnique({ where: { id: wh.id }, select: { costCenterId: true } });
            const whCcId = whCcRow?.costCenterId ?? null;
            const settingsRow = await tx.systemSettings.findUnique({ where: { id: "default" } });
            const controlAccounts = parseAccountingSettings(settingsRow).controlAccounts;
            const invSpec = resolveInventoryGlAccountSpec(item, controlAccounts);
            await postJournalEntry({
              tx,
              date: new Date(),
              reference: `OPEN-${item.sku}`,
              narrationAr: `قيد رصيد مخزون افتتاحي (${item.nameAr})`,
              narrationEn: `Opening Stock Entry (${item.sku})`,
              sourceType: "INVENTORY_MOVEMENT",
              sourceId: item.id,
              costCenterId: whCcId,
              createdById: actor.userId ?? undefined,
              status: "POSTED",
              skipApprovalCheck: true,
              lines: [
                { ...invSpec, debit: openVal, costCenterId: whCcId, memo: `رصيد افتتاحي: ${item.nameAr}` },
                {
                  accountCode: controlAccounts.capitalAccount || "311101",
                  credit: openVal,
                  costCenterId: whCcId,
                  memo: `مقابل أرصدة مخزون افتتاحية (${item.sku})`,
                },
              ],
            });
          }
        }

        await ensureItemDefaultStockBucketTx(tx, {
          tenantSlug,
          itemId: item.id,
          defaultWarehouseId: wh?.id ?? null,
          purchasePrice: itemData.purchasePrice,
        });
        await syncInventoryItemToPortalBoardTx(tx, {
          itemId: item.id,
          publishToPortal:
            body.publishToPortal !== undefined ? Boolean(body.publishToPortal) : undefined,
          actor,
        });

        const full = await tx.inventoryItem.findUniqueOrThrow({
          where: { id: item.id },
          include: {
            category: true,
            baseUnit: true,
            defaultWarehouse: true,
            conversions: { orderBy: { sortOrder: "asc" }, include: { unit: true } },
            balances: { include: { warehouse: true } },
            optionGroups: {
              orderBy: { sortOrder: "asc" },
              include: { values: { orderBy: { sortOrder: "asc" } } },
            },
            variants: {
              orderBy: { createdAt: "asc" },
              include: { stockBalances: { include: { warehouse: true } } },
            },
            specialOffers: { orderBy: { createdAt: "desc" } },
          },
        });
        return enrichControlItem(full);
      });

      invalidateMarketplaceCache();
    return NextResponse.json({ success: true, item: saved }, { status: body.id ? 200 : 201 });
    }

    if (action === "BULK_CONTROL_ACTION") {
      const bulkOp = String(body.bulkOp || "").trim().toUpperCase();
      const itemIds = Array.isArray(body.itemIds)
        ? Array.from(new Set(body.itemIds.map((x) => String(x || "").trim()).filter(Boolean)))
        : [];
      if (itemIds.length === 0) {
        return jsonError("يرجى تحديد صنف واحد على الأقل", 400);
      }

      const ID_CHUNK = 500;
      const validIds: string[] = [];
      for (let i = 0; i < itemIds.length; i += ID_CHUNK) {
        const slice = itemIds.slice(i, i + ID_CHUNK);
        const found = await prisma.inventoryItem.findMany({
          where: { id: { in: slice }, tenantSlug },
          select: { id: true },
        });
        for (const f of found) validIds.push(f.id);
      }
      if (validIds.length === 0) {
        return jsonError("لم يتم العثور على أصناف مطابقة ضمن نطاق المنشأة", 404);
      }

      if (bulkOp === "SET_STATUS") {
        const nextStatus = String(body.status || "").trim().toUpperCase();
        if (!(CATALOG_ITEM_STATUSES as readonly string[]).includes(nextStatus)) {
          return jsonError("حالة الصنف غير مدعومة", 400);
        }
        let totalUpdated = 0;
        const archivedAtVal = nextStatus === "ARCHIVED" ? new Date() : null;
        for (let i = 0; i < validIds.length; i += ID_CHUNK) {
          const slice = validIds.slice(i, i + ID_CHUNK);
          const updated = await prisma.inventoryItem.updateMany({
            where: { id: { in: slice }, tenantSlug },
            data: {
              status: nextStatus,
              isActive: nextStatus !== "PAUSED" && nextStatus !== "ARCHIVED",
              archivedAt: archivedAtVal,
            },
          });
          totalUpdated += updated.count;
        }
        await prisma.$transaction(async (tx) => {
          await appendAuditLogTx(tx, {
            ...actor,
            actionType: "تحديث حالة أصناف جماعي",
            entityReference: `Items:${validIds.length}`,
            details: `تعيين حالة ${totalUpdated} صنفاً إلى ${nextStatus}`,
          });
        });
        invalidateMarketplaceCache();
    return NextResponse.json({ success: true,
          updatedCount: totalUpdated,
          message: `✅ تم تحديث حالة ${totalUpdated} صنفاً إلى (${nextStatus})`,
        });
      }

      if (bulkOp === "TOGGLE_OFFER") {
        const offerActive = Boolean(body.offerActive ?? true);
        let totalUpdated = 0;
        for (let i = 0; i < validIds.length; i += ID_CHUNK) {
          const slice = validIds.slice(i, i + ID_CHUNK);
          const updated = await prisma.itemSpecialOffer.updateMany({
            where: { itemId: { in: slice }, tenantSlug },
            data: { isActive: offerActive },
          });
          totalUpdated += updated.count;
        }
        await prisma.$transaction(async (tx) => {
          await appendAuditLogTx(tx, {
            ...actor,
            actionType: "تحديث عروض الأصناف جماعياً",
            entityReference: `Items:${validIds.length}`,
            details: `${offerActive ? "تفعيل" : "إيقاف"} العروض لعدد ${totalUpdated} عرض`,
          });
        });
        invalidateMarketplaceCache();
    return NextResponse.json({ success: true,
          updatedCount: totalUpdated,
          message: offerActive
            ? `✅ تم تفعيل العروض الخاصة (${totalUpdated})`
            : `✅ تم إيقاف العروض الخاصة (${totalUpdated})`,
        });
      }

      if (bulkOp === "PUBLISH_PORTAL" || bulkOp === "UNPUBLISH_PORTAL") {
        const publish = bulkOp === "PUBLISH_PORTAL";
        const { ensurePortalSchemaReady } = await import("@/lib/clientPortal/ensurePortalSchema");
        await ensurePortalSchemaReady(tenantSlug);
        const now = new Date();
        const todayIso = now.toISOString().slice(0, 10);

        let totalTouched = 0;
        if (!publish) {
          for (let i = 0; i < validIds.length; i += ID_CHUNK) {
            const slice = validIds.slice(i, i + ID_CHUNK);
            const unpub = await prisma.portalCatalogBoardItem.updateMany({
              where: { inventoryItemId: { in: slice } },
              data: { isPublished: false, publishedAt: null },
            });
            totalTouched += unpub.count;
          }
          await prisma.$transaction(async (tx) => {
            await appendAuditLogTx(tx, {
              ...actor,
              actionType: "PORTAL_CATALOG_BATCH_UNPUBLISH",
              entityReference: `Items:${validIds.length}`,
              details: `[tenant:${tenantSlug}] إيقاف نشر ${totalTouched} صنف من بوابة العملاء`,
            });
          });
        } else {
          for (let i = 0; i < validIds.length; i += ID_CHUNK) {
            const slice = validIds.slice(i, i + ID_CHUNK);
            const chunkItems = await prisma.inventoryItem.findMany({
              where: { id: { in: slice }, tenantSlug },
              include: {
                baseUnit: true,
                balances: { select: { availableBaseQty: true, onHandBaseQty: true, qtyOnHandBase: true } },
              },
            });
            const chunkTouched = await prisma.$transaction(async (tx) => {
              const existingCards = await tx.portalCatalogBoardItem.findMany({
                where: { inventoryItemId: { in: slice } },
                select: { id: true, inventoryItemId: true },
              });
              const existingByInv = new Map(existingCards.map((c) => [c.inventoryItemId, c.id]));
              const existingCardIds = existingCards.map((c) => c.id);
              if (existingCardIds.length > 0) {
                await tx.portalCatalogBoardItem.updateMany({
                  where: { id: { in: existingCardIds } },
                  data: {
                    isPublished: true,
                    publishedAt: now,
                    publishedById: actor.userId ?? null,
                    publishedByName: actor.userDisplay,
                  },
                });
              }
              const toCreate = chunkItems
                .filter((it) => !existingByInv.has(it.id))
                .map((it) => {
                  const availQty = (it.balances || []).reduce(
                    (s, b) =>
                      s + Math.max(0, toDecimalNumber(b.availableBaseQty ?? b.onHandBaseQty ?? b.qtyOnHandBase, 0)),
                    0
                  );
                  return {
                    inventoryItemId: it.id,
                    sku: it.sku,
                    titleAr: it.nameAr,
                    titleEn: it.nameEn,
                    gradeLabel: it.grade || "درجة أولى",
                    imageUrl: it.imageUrl ?? null,
                    mediaGalleryJson: it.mediaGalleryJson ?? "[]",
                    shortVideoUrl: it.shortVideoUrl ?? null,
                    videoPosterUrl: it.videoPosterUrl ?? null,
                    videoDurationSec: it.videoDurationSec ?? null,
                    categoryLabel: "القطاع التجاري",
                    sectorType: it.sectorType || "COMMERCIAL",
                    categoryGroup: "GENERAL_COMMERCIAL",
                    saleMode: it.allowBulk && it.allowPartial ? "BOTH" : it.allowPartial ? "PARTIAL" : "BULK",
                    unitCode: (it.baseUnit?.code || "CARTON").toUpperCase(),
                    unitLabel: it.baseUnit?.nameAr || "كرتون",
                    unitPrice: Math.max(0, Number(it.wholesalePrice || it.retailPrice || 0)),
                    partialUnitPrice: Math.max(0, Number(it.retailPrice || it.wholesalePrice || 0)),
                    publishedQty: availQty,
                    remainingQty: availQty,
                    currency: "YER",
                    availabilityStatus: availQty > 0 ? "AVAILABLE" : "LIMITED",
                    freshnessLabel: "قائمة أسعار اليوم",
                    effectiveDate: todayIso,
                    isPublished: true,
                    publishedAt: now,
                    publishedById: actor.userId ?? null,
                    publishedByName: actor.userDisplay,
                    createdById: actor.userId ?? null,
                    createdByName: actor.userDisplay,
                  };
                });
              if (toCreate.length > 0) {
                await tx.portalCatalogBoardItem.createMany({ data: toCreate });
              }
              return chunkItems.length;
            }, { maxWait: 10000, timeout: 60000 });
            totalTouched += chunkTouched;
          }
          await prisma.$transaction(async (tx) => {
            await appendAuditLogTx(tx, {
              ...actor,
              actionType: "PORTAL_CATALOG_BATCH_PUBLISH",
              entityReference: `Items:${validIds.length}`,
              details: `[tenant:${tenantSlug}] نشر ${totalTouched} صنف في بوابة العملاء من لوحة التحكم`,
            });
          });
        }

        invalidateMarketplaceCache();
    return NextResponse.json({ success: true,
          updatedCount: totalTouched,
          message: publish
            ? `✅ تم نشر ${totalTouched} صنفاً للعملاء في بوابة العملاء`
            : `✅ تم إيقاف نشر ${totalTouched} صنفاً من بوابة العملاء`,
        });
      }

      if (bulkOp === "BULK_DELETE") {
        const referencedPolicy =
          String(body.referencedPolicy || "ARCHIVE").trim().toUpperCase() === "SKIP"
            ? "SKIP"
            : "ARCHIVE";
        const delRes = await bulkDeleteUnifiedCatalogItems({
          itemIds: validIds,
          referencedPolicy,
          tenantSlug,
          actor,
        });
        return NextResponse.json(delRes);
      }

      return jsonError(`العملية الجماعية غير مدعومة (${bulkOp})`, 400);
    }

    if (action === "CLEANUP_IMPORT_BATCH") {
      const batchId = String(body.batchId || "").trim();
      if (!batchId) return jsonError("معرف دفعة الاستيراد مطلوب للتنظيف.", 400);
      const referencedPolicy =
        String(body.referencedPolicy || "ARCHIVE").trim().toUpperCase() === "SKIP"
          ? "SKIP"
          : "ARCHIVE";
      const cleanRes = await bulkDeleteUnifiedCatalogItems({
        importBatchId: batchId,
        referencedPolicy,
        tenantSlug,
        actor,
      });
      return NextResponse.json(cleanRes);
    }

    return jsonError(`عملية لوحة التحكم غير مدعومة (${action}).`, 400);
  } catch (err) {
    return mapControlError(err, "تعذر تنفيذ عملية التحكم بالصنف");
  }
}

export const PATCH = withTenantRoute(async function PATCH(req: NextRequest) {
  return withIdempotency(req, (r) => handlePatch(r));
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return withIdempotency(req, (r) => handlePost(r));
});
