import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { ensureSqliteDatabaseReady } from "@/lib/sqliteBootstrap";
import {
  ensureDefaultCategoriesSeeded,
  ensureDefaultUomsSeeded,
  ensureDefaultWarehousesSeeded,
} from "@/lib/inventory/defaultSeedHelpers";
import {
  evaluateExpiryStatus,
  formatCompoundStockBreakdown,
  formatStorageLocationPath,
  parseBatchCodesList,
  parseFlexibleDateToYmd,
  slugifyLookupCode,
  sortLotsForFefoPick,
} from "@/lib/multiUnitInventoryEngine";
import { normalizeTagsInput, parseTagsJson } from "@/lib/catalog/intensiveCatalogEngine";
import { dAdd, dSub, round4Decimal, toDecimalNumber } from "@/lib/decimalMath";
import { getActiveTenantSlug } from "@/lib/tenant";
import { authorizeApiAction, isCommercialPeriodLockError, jsonError, periodLockedError } from "@/lib/apiHelpers";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import { assertCommercialPostingDateOpenTx } from "@/lib/accounting/periodEngine";
import { postJournalEntry } from "@/lib/accounting/ledgerService";
import { recordStockLayerInTx } from "@/lib/inventoryGlBridge";
import { withIdempotency } from "@/lib/idempotencyGuard";
import {
  archiveMasterRecord,
  restoreMasterRecord,
  safeDeleteOrArchiveMasterRecord,
} from "@/lib/masterLifecycle";
import {
  bulkDeleteUnifiedCatalogItems,
  ensureItemDefaultStockBucketTx,
  isCatalogConflictError,
  normalizeCatalogBarcode,
  normalizeCatalogSku,
  syncInventoryItemToPortalBoardTx,
  validateSkuAndBarcodeConflictTx,
} from "@/lib/catalog/unifiedCatalogService";

export const dynamic = "force-dynamic";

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
    const rawSector = (req.nextUrl.searchParams.get("sectorType") || "").trim().toUpperCase();
    const sectorFilter =
      rawSector === "COMMERCIAL" || rawSector === "HARVEST" ? rawSector : undefined;
    const rawStatus = (req.nextUrl.searchParams.get("status") || "").trim().toUpperCase();
    const whZoneFilter = (req.nextUrl.searchParams.get("whZone") || "").trim();
    const expiryStatusFilter = (req.nextUrl.searchParams.get("expiryStatus") || "").trim().toUpperCase();

    const items = await prisma.inventoryItem.findMany({
      where: {
        tenantSlug,
        ...(sectorFilter ? { sectorType: sectorFilter } : {}),
        ...(rawStatus ? { status: rawStatus } : {}),
        ...(whZoneFilter ? { whZone: whZoneFilter } : {}),
      },
      orderBy: { createdAt: "desc" },
      include: {
        category: true,
        baseUnit: true,
        defaultWarehouse: true,
        conversions: {
          orderBy: { sortOrder: "asc" },
          include: { unit: true },
        },
        balances: { include: { warehouse: true } },
        optionGroups: {
          orderBy: { sortOrder: "asc" },
          include: { values: { orderBy: { sortOrder: "asc" } } },
        },
        variants: {
          orderBy: { createdAt: "asc" },
          include: { stockBalances: { include: { warehouse: true } } },
        },
        specialOffers: {
          orderBy: { createdAt: "desc" },
        },
      },
    });

    const itemIds = items.map((i) => i.id);
    const [openLotsRows, publishedCards] = await Promise.all([
      itemIds.length > 0
        ? prisma.inventoryLot.findMany({
          where: { itemId: { in: itemIds }, currentQuantity: { gt: 0 } },
          orderBy: [{ receivedDate: "asc" }, { createdAt: "asc" }],
        })
        : Promise.resolve([]),
      itemIds.length > 0
        ? prisma.portalCatalogBoardItem.findMany({
          where: { inventoryItemId: { in: itemIds }, isPublished: true },
          select: { inventoryItemId: true },
        })
        : Promise.resolve([]),
    ]);
    const publishedSet = new Set(
      publishedCards.map((c) => c.inventoryItemId).filter((id): id is string => Boolean(id))
    );
    const lotsByItemId = new Map<string, typeof openLotsRows>();
    for (const lotRow of openLotsRows) {
      if (!lotRow.itemId) continue;
      const arr = lotsByItemId.get(lotRow.itemId) ?? [];
      arr.push(lotRow);
      lotsByItemId.set(lotRow.itemId, arr);
    }

    const enriched = items.map((item) => {
      let onHandBaseQty = 0;
      let reservedBaseQty = 0;
      let outboundStagedBaseQty = 0;
      for (const b of item.balances) {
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
        item.baseUnit.nameAr,
        item.conversions.map((c) => ({
          label: c.unitName || c.customUnitLabel || c.unit.nameAr,
          factorToBase: toDecimalNumber(c.multiplierToBase || c.factorToBase, 1),
        }))
      );
      const fefoLots = sortLotsForFefoPick(lotsByItemId.get(item.id) ?? []).map((lot) => {
        const expInfo = evaluateExpiryStatus(lot.expiresAt || item.expiryDate);
        return {
          id: lot.id,
          lotNumber: lot.lotNumber,
          batchCode: lot.batchCode,
          supplierBatchCode: lot.supplierBatchCode,
          warehouseId: lot.warehouseId,
          whZone: lot.whZone,
          zoneLocation: lot.zoneLocation,
          zoneBin: lot.zoneBin,
          locationPath: formatStorageLocationPath({
            whZone: lot.whZone,
            zoneLocation: lot.zoneLocation,
            zoneBin: lot.zoneBin,
          }),
          manufacturedAt: lot.manufacturedAt,
          expiresAt: expInfo.expiresAt,
          expiryStatus: expInfo.status,
          daysRemaining: expInfo.daysRemaining,
          currentQuantity: toDecimalNumber(lot.currentQuantity, 0),
          receivedDate: lot.receivedDate.toISOString(),
        };
      });
      const itemExp = evaluateExpiryStatus(fefoLots[0]?.expiresAt || item.expiryDate);
      const expiredLotsCount = fefoLots.filter((l) => l.expiryStatus === "EXPIRED").length;
      const nearExpiryLotsCount = fefoLots.filter((l) => l.expiryStatus === "NEAR_EXPIRY").length;
      const primaryBal = item.balances.find((b) => b.warehouseId === item.defaultWarehouseId) || item.balances[0];
      const locationPath = formatStorageLocationPath({
        warehouseName: item.defaultWarehouse?.nameAr || primaryBal?.warehouse?.nameAr,
        whZone: item.whZone || primaryBal?.whZone,
        zoneLocation: item.zoneLocation || primaryBal?.zoneLocation,
        zoneBin: item.zoneBin || primaryBal?.zoneBin,
      });
      return {
        ...item,
        isPublishedOnPortal: publishedSet.has(item.id),
        locationPath,
        openLots: fefoLots,
        expirySummary: {
          status:
            expiredLotsCount > 0
              ? ("EXPIRED" as const)
              : nearExpiryLotsCount > 0
                ? ("NEAR_EXPIRY" as const)
                : itemExp.status,
          daysRemaining: itemExp.daysRemaining,
          nearestExpiresAt: fefoLots.find((l) => l.expiresAt)?.expiresAt || itemExp.expiresAt,
          expiredCount: expiredLotsCount,
          nearExpiryCount: nearExpiryLotsCount,
        },
        tags: parseTagsJson(item.tagsJson),
        substituteItemIds: parseTagsJson(item.substituteItemIdsJson),
        totalBaseQty: round4Decimal(onHandBaseQty),
        onHandBaseQty: round4Decimal(onHandBaseQty),
        reservedBaseQty: round4Decimal(reservedBaseQty),
        outboundStagedBaseQty: round4Decimal(outboundStagedBaseQty),
        availableBaseQty: round4Decimal(availableBaseQty),
        compoundBreakdown: breakdown.formatted,
        breakdownParts: breakdown.parts,
      };
    });

    const filteredItems = expiryStatusFilter
      ? enriched.filter((it) => it.expirySummary.status === expiryStatusFilter)
      : enriched;

    return NextResponse.json({ items: filteredItems });
  } catch (error) {
    console.error("GET /api/inventory/items error:", error);
    return jsonError("تعذر تحميل بطاقات الأصناف / Failed to load inventory items", 500);
  }
});

async function upsertItem(req: NextRequest) {
  try {
    await ensureSqliteDatabaseReady();
    await Promise.all([
      ensureDefaultUomsSeeded(),
      ensureDefaultCategoriesSeeded(),
      ensureDefaultWarehousesSeeded(),
    ]);

    const body = (await req.json()) as Record<string, unknown>;
    const bodyAction = String(body.action || "").trim().toUpperCase();
    const auth = await authorizeApiAction(body, req, {
      moduleId: "inventory",
      action: bodyAction === "BULK_DELETE_ITEMS" ? "delete" : body.id ? "edit" : "create",
    });
    if (!auth.ok) return auth.response;
    const actor = auth.actor;

    if (bodyAction === "BULK_DELETE_ITEMS") {
      const ids = Array.isArray(body.ids)
        ? body.ids.map((x) => String(x || "").trim()).filter(Boolean)
        : [];
      if (ids.length === 0) return jsonError("يرجى تحديد صنف واحد على الأقل للحذف.", 400);
      const referencedPolicy =
        String(body.referencedPolicy || "ARCHIVE").trim().toUpperCase() === "SKIP"
          ? "SKIP"
          : "ARCHIVE";
      const delRes = await bulkDeleteUnifiedCatalogItems({
        itemIds: ids,
        referencedPolicy,
        tenantSlug: getActiveTenantSlug(),
        actor: {
          userId: actor.userId,
          userRole: actor.userRole,
          userDisplay: actor.userDisplay || "مستخدم النظام",
        },
      });
      return NextResponse.json(delRes);
    }

    if (bodyAction === "BULK_IMPORT_ITEMS") {
      const rawRows = Array.isArray(body.rows)
        ? (body.rows as Array<Record<string, unknown>>)
        : [];
      if (rawRows.length === 0) {
        return jsonError("يرجى توفير صفوف الأصناف للاستيراد / Bulk rows are required.", 400);
      }
      if (rawRows.length > 100) {
        return jsonError("الحد الأقصى للاستيراد الجماعي هو 100 صنف في الدفعة.", 400);
      }
      const defaultSector =
        String(body.sectorType || "COMMERCIAL").trim().toUpperCase() === "HARVEST"
          ? "HARVEST"
          : "COMMERCIAL";

      const imported = await prisma.$transaction(async (tx) => {
        const fallbackUnit = await tx.unitOfMeasure.findFirst({
          orderBy: { isBaseDefault: "desc" },
        });
        const fallbackWh = await tx.warehouse.findFirst({
          orderBy: { isDefault: "desc" },
        });
        if (!fallbackUnit) throw new Error("No default unit available");

        const results: Array<{ id: string; sku: string; nameAr: string }> = [];
        for (let idx = 0; idx < rawRows.length; idx++) {
          const row = rawRows[idx] || {};
          const rowName = String(row.nameAr || row.titleAr || "").trim();
          if (!rowName) continue;

          const rowSector =
            String(row.sectorType || defaultSector).trim().toUpperCase() === "HARVEST"
              ? "HARVEST"
              : "COMMERCIAL";
          const rowSkuRaw =
            normalizeCatalogSku(row.sku) ||
            `BULK-${Date.now().toString(36).toUpperCase()}-${idx + 1}`;
          const rowBarcodeRaw = normalizeCatalogBarcode(row.barcode);
          const skuCheck = await validateSkuAndBarcodeConflictTx(tx, {
            sku: rowSkuRaw,
            barcode: rowBarcodeRaw,
            duplicatePolicy: "UPDATE",
          });
          const rowSku = skuCheck.normalizedSku || rowSkuRaw;

          const unitText = String(row.unitLabel || row.baseUnitLabel || "").trim();
          let resolvedUnitId = fallbackUnit.id;
          if (unitText) {
            const matchedUom = await tx.unitOfMeasure.findFirst({
              where: {
                OR: [{ code: unitText.toUpperCase() }, { nameAr: unitText }, { nameEn: unitText }],
              },
            });
            if (matchedUom) {
              resolvedUnitId = matchedUom.id;
            } else {
              const uomCode = slugifyLookupCode(unitText, "UOM");
              const createdUom = await tx.unitOfMeasure.upsert({
                where: { code: uomCode },
                update: { nameAr: unitText },
                create: {
                  code: uomCode,
                  nameAr: unitText,
                  nameEn: unitText,
                  isBaseDefault: false,
                  isCustom: true,
                },
              });
              resolvedUnitId = createdUom.id;
            }
          }

          const catText = String(row.categoryLabel || row.category || "").trim();
          let resolvedCatId: string | null = null;
          if (catText) {
            const catCode = slugifyLookupCode(catText, "CAT");
            const cat = await tx.itemCategory.upsert({
              where: { code: catCode },
              update: { nameAr: catText },
              create: { code: catCode, nameAr: catText, nameEn: catText, isCustom: true },
            });
            resolvedCatId = cat.id;
          }

          const country = row.countryOfOrigin ? String(row.countryOfOrigin).trim() || null : null;
          const producer = row.producerCompany ? String(row.producerCompany).trim() || null : null;
          const prodDate = parseFlexibleDateToYmd(row.productionDate);
          const expDate = parseFlexibleDateToYmd(row.expiryDate, { endOfMonthForMonthOnly: true });
          const pPrice = Math.max(0, Number(row.purchasePrice || 0));
          const dCost = Math.max(0, Number(row.dispatchCost || 0));
          const tRate = Math.max(0, Number(row.taxRate || 0));
          const wPrice = Math.max(0, Number(row.wholesalePrice || row.salePrice || 0));
          const rPrice = Math.max(0, Number(row.retailPrice || wPrice));
          const rowWhZone = row.whZone ? String(row.whZone).trim() || null : null;
          const rowZoneLocation = row.zoneLocation ? String(row.zoneLocation).trim() || null : null;
          const rowZoneBin = row.zoneBin ? String(row.zoneBin).trim() || null : null;
          const rowImageUrl = typeof row.imageUrl === "string" && row.imageUrl.trim() ? row.imageUrl.trim() : null;

          const itemPayload = {
            tenantSlug: getActiveTenantSlug(),
            sku: rowSku,
            barcode: skuCheck.normalizedBarcode,
            nameAr: rowName,
            nameEn: String(row.nameEn || rowName).trim(),
            brand: row.brand ? String(row.brand).trim() || null : null,
            categoryId: resolvedCatId,
            subCategory: row.subCategory ? String(row.subCategory).trim() || null : null,
            tagsJson: JSON.stringify(normalizeTagsInput(row.tags)),
            itemType: String(row.itemType || "STOCKABLE").trim() || "STOCKABLE",
            sectorType: rowSector,
            grade: row.grade ? String(row.grade).trim() || null : null,
            origin: country,
            producerCompany: producer,
            countryOfOrigin: country,
            productionDate: prodDate,
            expiryDate: expDate,
            trackBatchOrLot: Boolean(row.trackBatchOrLot),
            trackExpiry: Boolean(row.trackExpiry || expDate),
            ...(rowImageUrl ? { imageUrl: rowImageUrl } : {}),
            whZone: rowWhZone,
            zoneLocation: rowZoneLocation,
            zoneBin: rowZoneBin,
            status: row.status ? String(row.status).trim().toUpperCase() : "ACTIVE",
            baseUnitId: resolvedUnitId,
            defaultWarehouseId: fallbackWh?.id || null,
            purchasePrice: pPrice,
            dispatchCost: dCost,
            taxRate: tRate,
            wholesalePrice: wPrice,
            retailPrice: rPrice,
            minOrderQty: Math.max(0.0001, Number(row.minOrderQty || 1)),
            stepQty: Math.max(0.0001, Number(row.stepQty || 1)),
            allowBulk: row.allowBulk !== undefined ? Boolean(row.allowBulk) : true,
            allowPartial: row.allowPartial !== undefined ? Boolean(row.allowPartial) : true,
            isActive: true,
          };

          const upserted = await tx.inventoryItem.upsert({
            where: { sku: rowSku },
            update: itemPayload,
            create: itemPayload,
          });
          await ensureItemDefaultStockBucketTx(tx, {
            tenantSlug: getActiveTenantSlug(),
            itemId: upserted.id,
            defaultWarehouseId: fallbackWh?.id || null,
            purchasePrice: pPrice,
          });
          await syncInventoryItemToPortalBoardTx(tx, {
            itemId: upserted.id,
            actor: { userId: actor.userId, userDisplay: actor.userDisplay },
          });

          const openQty = Number(row.openingQty ?? row.quantity ?? 0);
          if (fallbackWh?.id && Number.isFinite(openQty) && openQty > 0) {
            const existingBal = await tx.stockBalance.findUnique({
              where: { itemId_warehouseId: { itemId: upserted.id, warehouseId: fallbackWh.id } },
            });
            if (!existingBal) {
              await assertCommercialPostingDateOpenTx(tx, new Date());
              const unitCostBase = pPrice + dCost;
              await recordStockLayerInTx(tx, {
                itemId: upserted.id,
                warehouseId: fallbackWh.id,
                enteredQty: openQty,
                enteredUnitId: resolvedUnitId,
                factorToBase: 1,
                qtyBase: openQty,
                unitCostBase,
                movementType: "OPENING",
                referenceType: "BULK_IMPORT",
                referenceId: upserted.id,
                costCenterId: fallbackWh.costCenterId ?? null,
                batchCode: row.batchCode ? String(row.batchCode).trim() : null,
                manufacturedAt: prodDate,
                expiresAt: expDate,
                whZone: rowWhZone,
                zoneLocation: rowZoneLocation,
                zoneBin: rowZoneBin,
                notes: "استيراد جماعي — رصيد افتتاحي",
                date: new Date(),
                postGl: true,
                createdById: actor.userId ?? undefined,
                postJeFn: postJournalEntry,
              });
            }
          }
          results.push({ id: upserted.id, sku: upserted.sku, nameAr: upserted.nameAr });
        }

        await appendAuditLogTx(tx, {
          ...actor,
          actionType: "استيراد جماعي للأصناف",
          entityReference: `BulkImport:${results.length}`,
          details: `تم استيراد/تحديث ${results.length} صنفاً في ${defaultSector}`,
        });
        return results;
      });

      return NextResponse.json(
        {
          success: true,
          importedCount: imported.length,
          items: imported,
          message: `✅ تم استيراد ${imported.length} صنفاً بنجاح`,
        },
        { status: 201 }
      );
    }

    const nameAr = String(body.nameAr || "").trim();
    const nameEn = String(body.nameEn || nameAr).trim();
    const rawSku =
      normalizeCatalogSku(body.sku) ||
      `SKU-${Date.now().toString(36).toUpperCase()}`;

    if (!nameAr) {
      return jsonError("يرجى إدخال اسم الصنف / Item name is required.", 400);
    }

    const saved = await prisma.$transaction(async (tx) => {
      const unitTiersPre = Array.isArray(body.units)
        ? (body.units as Array<Record<string, unknown>>)
        : Array.isArray(body.conversions)
          ? (body.conversions as Array<Record<string, unknown>>)
          : [];
      const dupPolicy =
        String(body.duplicatePolicy || (body.id ? "UPDATE" : "REJECT")).trim().toUpperCase() === "UPDATE"
          ? "UPDATE"
          : "REJECT";
      const conflictCheck = await validateSkuAndBarcodeConflictTx(tx, {
        id: body.id ? String(body.id) : null,
        sku: rawSku,
        barcode: normalizeCatalogBarcode(body.barcode),
        unitBarcodes: unitTiersPre.map((u) => (u.barcode ? String(u.barcode) : null)),
        duplicatePolicy: dupPolicy,
      });
      const sku = conflictCheck.normalizedSku || rawSku;
      // 1. Resolve or auto-create Base Unit (supports "OTHER" inline custom unit creation)
      let baseUnitId = String(body.baseUnitId || "").trim();
      const customBaseUnitName = String(body.customBaseUnitName || "").trim();
      if (!baseUnitId || baseUnitId === "OTHER") {
        if (customBaseUnitName) {
          const code = slugifyLookupCode(customBaseUnitName, "UOM");
          const createdUom = await tx.unitOfMeasure.upsert({
            where: { code },
            update: { nameAr: customBaseUnitName },
            create: {
              code,
              nameAr: customBaseUnitName,
              nameEn: String(body.customBaseUnitNameEn || customBaseUnitName),
              isBaseDefault: false,
              isCustom: true,
            },
          });
          baseUnitId = createdUom.id;
        } else {
          const defaultUnit = await tx.unitOfMeasure.findFirst({
            orderBy: { isBaseDefault: "desc" },
          });
          if (!defaultUnit) throw new Error("No base unit available");
          baseUnitId = defaultUnit.id;
        }
      }

      // 2. Resolve or auto-create Category (supports "OTHER" inline custom category)
      let categoryId: string | null = body.categoryId ? String(body.categoryId).trim() : null;
      const customCategoryName = String(body.customCategoryName || "").trim();
      if (categoryId === "OTHER" || (!categoryId && customCategoryName)) {
        if (customCategoryName) {
          const code = slugifyLookupCode(customCategoryName, "CAT");
          const createdCat = await tx.itemCategory.upsert({
            where: { code },
            update: { nameAr: customCategoryName },
            create: {
              code,
              nameAr: customCategoryName,
              nameEn: String(body.customCategoryNameEn || customCategoryName),
              isCustom: true,
            },
          });
          categoryId = createdCat.id;
        } else {
          categoryId = null;
        }
      }

      // 3. Resolve or auto-create Default Warehouse (supports "OTHER" inline custom warehouse)
      let defaultWarehouseId: string | null = body.defaultWarehouseId
        ? String(body.defaultWarehouseId).trim()
        : null;
      const customWarehouseName = String(body.customWarehouseName || "").trim();
      if (defaultWarehouseId === "OTHER" || (!defaultWarehouseId && customWarehouseName)) {
        if (customWarehouseName) {
          const code = slugifyLookupCode(customWarehouseName, "WH");
          const createdWh = await tx.warehouse.upsert({
            where: { code },
            update: { nameAr: customWarehouseName },
            create: {
              code,
              nameAr: customWarehouseName,
              nameEn: String(body.customWarehouseNameEn || customWarehouseName),
              isDefault: false,
              isCustom: true,
              isActive: true,
            },
          });
          defaultWarehouseId = createdWh.id;
        } else {
          const defaultWh = await tx.warehouse.findFirst({ orderBy: { isDefault: "desc" } });
          defaultWarehouseId = defaultWh?.id ?? null;
        }
      }

      // 4. Open Item Type, Grade, and Origin (supporting "OTHER" custom strings)
      const rawType = String(body.itemType || "STOCKABLE").trim();
      const itemType =
        rawType === "OTHER" && body.customItemType
          ? String(body.customItemType).trim()
          : rawType || "STOCKABLE";
      const rawGrade = body.grade ? String(body.grade).trim() : "";
      const grade =
        rawGrade === "OTHER" && body.customGrade
          ? String(body.customGrade).trim()
          : rawGrade || null;
      const rawOrigin = body.origin ? String(body.origin).trim() : "";
      const origin =
        rawOrigin === "OTHER" && body.customOrigin
          ? String(body.customOrigin).trim()
          : rawOrigin || null;

      const rawSectorType = String(body.sectorType || "COMMERCIAL").trim().toUpperCase();
      const sectorType = rawSectorType === "HARVEST" ? "HARVEST" : "COMMERCIAL";
      const producerCompany = body.producerCompany ? String(body.producerCompany).trim() || null : null;
      const countryOfOrigin = body.countryOfOrigin ? String(body.countryOfOrigin).trim() || null : null;
      const productionDate = parseFlexibleDateToYmd(body.productionDate);
      const expiryDate = parseFlexibleDateToYmd(body.expiryDate, { endOfMonthForMonthOnly: true });
      const whZone = body.whZone ? String(body.whZone).trim() || null : null;
      const zoneLocation = body.zoneLocation ? String(body.zoneLocation).trim() || null : null;
      const zoneBin = body.zoneBin ? String(body.zoneBin).trim() || null : null;
      const imageUrlRaw =
        body.imageUrl !== undefined
          ? typeof body.imageUrl === "string" && body.imageUrl.trim()
            ? body.imageUrl.trim()
            : null
          : undefined;
      const tenantSlug = getActiveTenantSlug();
      const rawStatus = body.status ? String(body.status).trim().toUpperCase() : "ACTIVE";
      const isActive =
        body.isActive !== undefined
          ? Boolean(body.isActive)
          : rawStatus !== "PAUSED" && rawStatus !== "ARCHIVED";

      const itemData = {
        tenantSlug,
        sku,
        barcode: conflictCheck.normalizedBarcode,
        nameAr,
        nameEn,
        brand: body.brand ? String(body.brand).trim() || null : null,
        categoryId,
        subCategory: body.subCategory ? String(body.subCategory).trim() || null : null,
        tagsJson: JSON.stringify(normalizeTagsInput(body.tags)),
        substituteItemIdsJson: JSON.stringify(normalizeTagsInput(body.substituteItemIds)),
        itemType,
        sectorType,
        grade,
        origin: origin || countryOfOrigin,
        producerCompany,
        countryOfOrigin: countryOfOrigin || origin,
        productionDate,
        expiryDate,
        trackBatchOrLot: Boolean(body.trackBatchOrLot),
        trackExpiry: Boolean(body.trackExpiry || expiryDate),
        ...(imageUrlRaw !== undefined ? { imageUrl: imageUrlRaw } : {}),
        whZone,
        zoneLocation,
        zoneBin,
        status: rawStatus,
        baseUnitId,
        defaultWarehouseId,
        purchasePrice: Number(body.purchasePrice || 0),
        dispatchCost: Number(body.dispatchCost || 0),
        taxRate: Number(body.taxRate || 0),
        wholesalePrice: Number(body.wholesalePrice || 0),
        retailPrice: Number(body.retailPrice || 0),
        minSellPrice: Number(body.minSellPrice || 0),
        minOrderQty: Math.max(0.0001, Number(body.minOrderQty || 1)),
        stepQty: Math.max(0.0001, Number(body.stepQty || 1)),
        allowBulk: body.allowBulk !== undefined ? Boolean(body.allowBulk) : true,
        allowPartial: body.allowPartial !== undefined ? Boolean(body.allowPartial) : true,
        minStockAlert: Number(body.minStockAlert || 0),
        maxStockLevel: Number(body.maxStockLevel || 0),
        inventoryAccountId: body.inventoryAccountId ? String(body.inventoryAccountId) : null,
        cogsAccountId: body.cogsAccountId ? String(body.cogsAccountId) : null,
        revenueAccountId: body.revenueAccountId ? String(body.revenueAccountId) : null,
        isActive,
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

      if (imageUrlRaw !== undefined) {
        await tx.portalCatalogBoardItem.updateMany({
          where: { inventoryItemId: item.id },
          data: { imageUrl: imageUrlRaw },
        });
      }

      // 5. Save Multi-Unit Conversion Matrix (accepts both conversions[] and units[], supporting "OTHER")
      const unitTiersInput = Array.isArray(body.units)
        ? (body.units as Array<Record<string, unknown>>)
        : Array.isArray(body.conversions)
          ? (body.conversions as Array<Record<string, unknown>>)
          : null;
      if (unitTiersInput) {
        await tx.itemUnitConversion.deleteMany({ where: { itemId: item.id } });
        for (let idx = 0; idx < unitTiersInput.length; idx++) {
          const rawConv = unitTiersInput[idx];
          const multiplier = Number(rawConv.multiplierToBase ?? rawConv.factorToBase);
          if (!Number.isFinite(multiplier) || multiplier <= 0) continue;

          let unitId = String(rawConv.unitId || "").trim();
          const reqUnitCode = String(rawConv.unitCode || "").trim().toUpperCase();
          const customLabel = String(
            rawConv.unitName || rawConv.customUnitLabel || rawConv.customUnitName || ""
          ).trim();
          if (!unitId && reqUnitCode && reqUnitCode !== "OTHER") {
            const matchedByCode = await tx.unitOfMeasure.findUnique({ where: { code: reqUnitCode } });
            if (matchedByCode) unitId = matchedByCode.id;
          }
          if (!unitId || unitId === "OTHER") {
            if (!customLabel) continue;
            const code =
              reqUnitCode && reqUnitCode !== "OTHER" ? reqUnitCode : slugifyLookupCode(customLabel, "UOM");
            const createdUom = await tx.unitOfMeasure.upsert({
              where: { code },
              update: { nameAr: customLabel },
              create: {
                code,
                nameAr: customLabel,
                nameEn: customLabel,
                isBaseDefault: false,
                isCustom: true,
              },
            });
            unitId = createdUom.id;
          }

          const resolvedUomRow = await tx.unitOfMeasure.findUnique({ where: { id: unitId } });
          const effectiveUnitCode = reqUnitCode || resolvedUomRow?.code || null;
          const effectiveUnitName = customLabel || resolvedUomRow?.nameAr || null;
          const bulkPrice =
            rawConv.bulkUnitPrice !== undefined && rawConv.bulkUnitPrice !== null
              ? Number(rawConv.bulkUnitPrice)
              : rawConv.sellPrice !== undefined && rawConv.sellPrice !== null
                ? Number(rawConv.sellPrice)
                : null;
          const partialPrice =
            rawConv.partialUnitPrice !== undefined && rawConv.partialUnitPrice !== null
              ? Number(rawConv.partialUnitPrice)
              : null;

          await tx.itemUnitConversion.upsert({
            where: { itemId_unitId: { itemId: item.id, unitId } },
            update: {
              unitCode: effectiveUnitCode,
              unitName: effectiveUnitName,
              customUnitLabel: customLabel || null,
              factorToBase: multiplier,
              multiplierToBase: multiplier,
              barcode: rawConv.barcode ? String(rawConv.barcode) : null,
              purchasePrice: rawConv.purchasePrice !== undefined ? Number(rawConv.purchasePrice) : null,
              sellPrice: bulkPrice ?? partialPrice,
              allowBulk: rawConv.allowBulk !== undefined ? Boolean(rawConv.allowBulk) : true,
              allowPartial: rawConv.allowPartial !== undefined ? Boolean(rawConv.allowPartial) : false,
              bulkUnitPrice: bulkPrice,
              partialUnitPrice: partialPrice,
              minOrderQty: Math.max(0.0001, Number(rawConv.minOrderQty || 1)),
              stepQty: Math.max(0.0001, Number(rawConv.stepQty || 1)),
              sortOrder: rawConv.sortOrder !== undefined ? Number(rawConv.sortOrder) : idx,
              isActive: rawConv.isActive !== undefined ? Boolean(rawConv.isActive) : true,
              isDefaultSalesUnit: Boolean(rawConv.isDefaultSalesUnit),
              isDefaultPurchaseUnit: Boolean(rawConv.isDefaultPurchaseUnit),
            },
            create: {
              itemId: item.id,
              unitId,
              unitCode: effectiveUnitCode,
              unitName: effectiveUnitName,
              customUnitLabel: customLabel || null,
              factorToBase: multiplier,
              multiplierToBase: multiplier,
              barcode: rawConv.barcode ? String(rawConv.barcode) : null,
              purchasePrice: rawConv.purchasePrice !== undefined ? Number(rawConv.purchasePrice) : null,
              sellPrice: bulkPrice ?? partialPrice,
              allowBulk: rawConv.allowBulk !== undefined ? Boolean(rawConv.allowBulk) : true,
              allowPartial: rawConv.allowPartial !== undefined ? Boolean(rawConv.allowPartial) : false,
              bulkUnitPrice: bulkPrice,
              partialUnitPrice: partialPrice,
              minOrderQty: Math.max(0.0001, Number(rawConv.minOrderQty || 1)),
              stepQty: Math.max(0.0001, Number(rawConv.stepQty || 1)),
              sortOrder: rawConv.sortOrder !== undefined ? Number(rawConv.sortOrder) : idx,
              isActive: rawConv.isActive !== undefined ? Boolean(rawConv.isActive) : true,
              isDefaultSalesUnit: Boolean(rawConv.isDefaultSalesUnit),
              isDefaultPurchaseUnit: Boolean(rawConv.isDefaultPurchaseUnit),
            },
          });
        }
      }

      // 5b. Record opening stock balance, lot, movement & GL if openingQty > 0 on creation
      const openingQty = Number(body.openingQty || 0);
      if (!body.id && Number.isFinite(openingQty) && openingQty > 0) {
        const whRec = defaultWarehouseId
          ? await tx.warehouse.findUnique({ where: { id: defaultWarehouseId }, select: { id: true, costCenterId: true } })
          : await tx.warehouse.findFirst({ orderBy: { isDefault: "desc" }, select: { id: true, costCenterId: true } });
        const whId = whRec?.id || null;
        if (whId) {
          const unitCostBase =
            Math.max(0, Number(body.purchasePrice || 0)) + Math.max(0, Number(body.dispatchCost || 0));
          const existingBal = await tx.stockBalance.findUnique({
            where: { itemId_warehouseId: { itemId: item.id, warehouseId: whId } },
          });
          if (!existingBal) {
            await assertCommercialPostingDateOpenTx(tx, new Date());
            const openingBatchList = parseBatchCodesList(body.batchCode ? String(body.batchCode) : null);
            await recordStockLayerInTx(tx, {
              itemId: item.id,
              warehouseId: whId,
              enteredQty: openingQty,
              enteredUnitId: baseUnitId,
              factorToBase: 1,
              qtyBase: openingQty,
              unitCostBase,
              movementType: "OPENING",
              referenceType: "ITEM_OPENING",
              referenceId: item.id,
              costCenterId: whRec?.costCenterId ?? null,
              batchCode: openingBatchList[0] || null,
              manufacturedAt: productionDate,
              expiresAt: expiryDate,
              whZone,
              zoneLocation,
              zoneBin,
              notes: "رصيد افتتاحي عند إنشاء الصنف",
              date: new Date(),
              postGl: true,
              createdById: actor.userId ?? undefined,
              postJeFn: postJournalEntry,
            });
          }
        }
      }

      await ensureItemDefaultStockBucketTx(tx, {
        tenantSlug,
        itemId: item.id,
        defaultWarehouseId: defaultWarehouseId || null,
        purchasePrice: Number(body.purchasePrice || 0),
      });
      await syncInventoryItemToPortalBoardTx(tx, {
        itemId: item.id,
        publishToPortal:
          body.publishToPortal !== undefined ? Boolean(body.publishToPortal) : undefined,
        actor: { userId: actor.userId, userDisplay: actor.userDisplay },
      });

      await appendAuditLogTx(tx, {
        ...actor,
        actionType: body.id ? "تحديث بطاقة صنف" : "إنشاء بطاقة صنف متعددة الوحدات",
        entityReference: `Item:${item.sku}`,
        details: `${item.nameAr} (${item.sku}) [${sectorType}]`,
      });

      return tx.inventoryItem.findUnique({
        where: { id: item.id },
        include: {
          category: true,
          baseUnit: true,
          defaultWarehouse: true,
          conversions: { include: { unit: true } },
          balances: { include: { warehouse: true } },
        },
      });
    });

    return NextResponse.json({ success: true, item: saved }, { status: body.id ? 200 : 201 });
  } catch (error) {
    if (isCatalogConflictError(error)) {
      return jsonError(error.message, 409);
    }
    const msg = error instanceof Error ? error.message : "";
    if (isCommercialPeriodLockError(msg)) return periodLockedError(msg);
    console.error("POST/PUT /api/inventory/items error:", error);
    return jsonError("تعذر حفظ بطاقة الصنف / Failed to save inventory item", 500);
  }
}

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return withIdempotency(req, (r) => upsertItem(r));
});

export const PUT = withTenantRoute(async function PUT(req: NextRequest) {
  return upsertItem(req);
});

export const DELETE = withTenantRoute(async function DELETE(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    let body: Record<string, unknown> = {};
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      body = {};
    }
    const auth = await authorizeApiAction(body, req, {
      moduleId: "inventory",
      action: "delete",
    });
    if (!auth.ok) return auth.response;
    const actor = auth.actor;
    const validActor = {
      userId: actor.userId,
      userRole: actor.userRole,
      userDisplay: actor.userDisplay || "مستخدم النظام",
    };

    const batchIds = Array.isArray(body.ids)
      ? body.ids.map((x) => String(x || "").trim()).filter(Boolean)
      : [];
    if (batchIds.length > 0) {
      const referencedPolicy =
        String(body.referencedPolicy || "ARCHIVE").trim().toUpperCase() === "SKIP"
          ? "SKIP"
          : "ARCHIVE";
      const delRes = await bulkDeleteUnifiedCatalogItems({
        itemIds: batchIds,
        referencedPolicy,
        tenantSlug: getActiveTenantSlug(),
        actor: validActor,
      });
      return NextResponse.json(delRes);
    }

    const id = searchParams.get("id") || String(body.id || "");
    const action = String(body.action || searchParams.get("action") || "SAFE_DELETE").toUpperCase();
    if (!id) return jsonError("معرف الصنف مطلوب / Item id is required", 400);

    let result;
    if (action === "ARCHIVE") {
      result = await archiveMasterRecord("InventoryItem", id, validActor);
    } else if (action === "RESTORE") {
      result = await restoreMasterRecord("InventoryItem", id, validActor);
    } else {
      result = await safeDeleteOrArchiveMasterRecord("InventoryItem", id, validActor);
    }

    return NextResponse.json(result, { status: result.status });
  } catch (error) {
    console.error("DELETE /api/inventory/items error:", error);
    return jsonError("تعذر حذف أو أرشفة الصنف", 500);
  }
});
