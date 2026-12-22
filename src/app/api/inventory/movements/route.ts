import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { ensureSqliteDatabaseReady } from "@/lib/sqliteBootstrap";
import {
  convertToBaseQty,
  evaluateExpiryStatus,
  formatCompoundStockBreakdown,
  formatStorageLocationPath,
  parseBatchCodesList,
  parseFlexibleDateToYmd,
  slugifyLookupCode,
} from "@/lib/multiUnitInventoryEngine";
import { parseAccountingSettings } from "@/lib/accountingSettings";
import { authorizeApiAction, isCommercialPeriodLockError, jsonError, periodLockedError } from "@/lib/apiHelpers";
import { assertCommercialPostingDateOpenTx } from "@/lib/accounting/periodEngine";
import { postJournalEntry } from "@/lib/accounting/ledgerService";
import { consumeStockLayersOutTx, recordStockLayerInTx } from "@/lib/inventoryGlBridge";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import { emitNotification } from "@/lib/notifications/notificationService";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { syncPublishedCatalogStockTx } from "@/lib/clientPortal/catalogStockSync";
import { formatIsoToDmyTime } from "@/lib/uiFormatters";
import { getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import { emitWorkspaceWebhookEventBackground } from "@/lib/workspaceWebhooks";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    await ensureSqliteDatabaseReady();
    const auth = await authorizeApiAction({}, req, { moduleId: "inventory" });
    if (!auth.ok) return auth.response;

    const itemId = req.nextUrl.searchParams.get("itemId")?.trim() || undefined;
    const warehouseId = req.nextUrl.searchParams.get("warehouseId")?.trim() || undefined;
    const rawSector = (req.nextUrl.searchParams.get("sectorType") || "").trim().toUpperCase();
    const sectorType =
      rawSector === "COMMERCIAL" || rawSector === "HARVEST" ? rawSector : undefined;

    const movements = await prisma.stockMovement.findMany({
      where: {
        ...(itemId ? { itemId } : {}),
        ...(warehouseId ? { warehouseId } : {}),
        ...(sectorType ? { item: { sectorType } } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: 150,
      include: {
        item: { include: { baseUnit: true, conversions: { include: { unit: true } } } },
        warehouse: true,
        enteredUnit: true,
      },
    });

    const formatted = movements.map((m) => {
      const exp = evaluateExpiryStatus(m.expiresAt);
      return {
        ...m,
        enteredQty: Number(m.enteredQty),
        factorToBase: Number(m.factorToBase),
        baseQtyDelta: Number(m.baseQtyDelta),
        unitCostBase: Number(m.unitCostBase),
        orderedQty: m.orderedQty !== null ? Number(m.orderedQty) : null,
        receivedQty: m.receivedQty !== null ? Number(m.receivedQty) : null,
        qtyVariance: m.qtyVariance !== null ? Number(m.qtyVariance) : null,
        locationPath: formatStorageLocationPath({
          warehouseName: m.warehouse?.nameAr,
          whZone: m.whZone,
          zoneLocation: m.zoneLocation,
          zoneBin: m.zoneBin,
        }),
        expiryStatus: exp.status,
        daysRemaining: exp.daysRemaining,
        direction: Number(m.baseQtyDelta) >= 0 ? "INBOUND" : "OUTBOUND",
        directionLabelAr: Number(m.baseQtyDelta) >= 0 ? "وارد (+)" : "صادر (-)",
        createdAtDisplay: formatIsoToDmyTime(m.createdAt),
      };
    });

    return NextResponse.json({ movements: formatted });
  } catch (error) {
    console.error("GET /api/inventory/movements error:", error);
    return jsonError("تعذر تحميل حركات المخزون / Failed to load stock movements", 500);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return withIdempotency(req, async (r) => {
    try {
      await ensureSqliteDatabaseReady();
      const body = (await r.json()) as Record<string, unknown>;
      const auth = await authorizeApiAction(body, r, {
        moduleId: "inventory",
        action: "create",
      });
      if (!auth.ok) return auth.response;
      const actor = auth.actor;

      const itemId = String(body.itemId || "").trim();
      const movementType = String(body.movementType || "ADJUSTMENT_IN").trim().toUpperCase();
      const enteredQty = Number(body.enteredQty ?? body.quantity ?? 0);
      const enteredUnitCost = Number(body.unitCost ?? body.unitCostBase ?? 0);

      if (!itemId || !Number.isFinite(enteredQty) || enteredQty <= 0) {
        return jsonError("يرجى تحديد الصنف وكمية موجبة / Valid itemId and positive enteredQty required.", 400);
      }

      const isOutgoing = ["SALE_OUT", "ADJUSTMENT_OUT", "TRANSFER_OUT"].includes(movementType);
      const settingsRow = await prisma.systemSettings.findUnique({ where: { id: "default" } });
      const settings = parseAccountingSettings(settingsRow);

      const result = await prisma.$transaction(async (tx) => {
        const item = await tx.inventoryItem.findUnique({
          where: { id: itemId },
          include: { baseUnit: true, conversions: { include: { unit: true } } },
        });
        if (!item) {
          return { error: "الصنف غير موجود / Item not found", status: 404 as const };
        }

        // Resolve warehouse (or default warehouse, or inline custom warehouse)
        let warehouseId = String(body.warehouseId || item.defaultWarehouseId || "").trim();
        if (!warehouseId || warehouseId === "OTHER") {
          const customWh = String(body.customWarehouseName || "").trim();
          if (customWh) {
            const code = slugifyLookupCode(customWh, "WH");
            const wh = await tx.warehouse.upsert({
              where: { code },
              update: { nameAr: customWh },
              create: { code, nameAr: customWh, nameEn: customWh, isCustom: true, isActive: true },
            });
            warehouseId = wh.id;
          } else {
            const defaultWh = await tx.warehouse.findFirst({ orderBy: { isDefault: "desc" } });
            if (!defaultWh) return { error: "لا يوجد مستودع افتراضي / No warehouse available", status: 400 as const };
            warehouseId = defaultWh.id;
          }
        }

        // Resolve unit & factorToBase (supports "OTHER" custom unit with custom factorToBase!)
        let enteredUnitId = String(body.enteredUnitId || item.baseUnitId).trim();
        let factorToBase = Number(body.factorToBase || 0);

        if (enteredUnitId === "OTHER" && body.customUnitLabel) {
          const customLabel = String(body.customUnitLabel).trim();
          const code = slugifyLookupCode(customLabel, "UOM");
          const createdUom = await tx.unitOfMeasure.upsert({
            where: { code },
            update: { nameAr: customLabel },
            create: { code, nameAr: customLabel, nameEn: customLabel, isCustom: true },
          });
          enteredUnitId = createdUom.id;
          if (!Number.isFinite(factorToBase) || factorToBase <= 0) factorToBase = 1;
          await tx.itemUnitConversion.upsert({
            where: { itemId_unitId: { itemId: item.id, unitId: enteredUnitId } },
            update: { factorToBase, multiplierToBase: factorToBase, customUnitLabel: customLabel },
            create: {
              itemId: item.id,
              unitId: enteredUnitId,
              factorToBase,
              multiplierToBase: factorToBase,
              customUnitLabel: customLabel,
            },
          });
        } else if (!Number.isFinite(factorToBase) || factorToBase <= 0) {
          if (enteredUnitId === item.baseUnitId) {
            factorToBase = 1;
          } else {
            const conv = item.conversions.find((c) => c.unitId === enteredUnitId);
            factorToBase = conv ? Number(conv.factorToBase) : 1;
          }
        }

        const absBaseQty = convertToBaseQty(enteredQty, factorToBase);
        const baseQtyDelta = isOutgoing ? -absBaseQty : absBaseQty;
        const whForCc = await tx.warehouse.findUnique({ where: { id: warehouseId }, select: { costCenterId: true } });
        const resolvedCostCenterId = body.costCenterId ? String(body.costCenterId) : whForCc?.costCenterId ?? null;
        const projectId = body.projectId ? String(body.projectId).trim() : null;
        const moveDate = body.date ? new Date(String(body.date)) : new Date();
        await assertCommercialPostingDateOpenTx(tx, moveDate);
        const postGl = movementType !== "TRANSFER_IN" && movementType !== "TRANSFER_OUT";
        const contraAccountCode = body.contraAccountCode ? String(body.contraAccountCode).trim() : undefined;
        const contraAccountId = body.contraAccountId ? String(body.contraAccountId).trim() : undefined;

        let movement;
        let balance;
        let warning: string | undefined;
        let journalEntry: { id: string; entryNumber: string; status: string } | null = null;

        if (isOutgoing) {
          try {
            const outRes = await consumeStockLayersOutTx(tx, {
              itemId: item.id,
              warehouseId,
              enteredQty,
              enteredUnitId,
              factorToBase,
              qtyBase: absBaseQty,
              movementType: movementType as "SALE_OUT" | "ADJUSTMENT_OUT" | "TRANSFER_OUT",
              referenceType: body.referenceType ? String(body.referenceType) : "MANUAL",
              referenceId: body.referenceId ? String(body.referenceId) : undefined,
              projectId,
              costCenterId: resolvedCostCenterId,
              notes: body.notes ? String(body.notes) : null,
              date: moveDate,
              postGl,
              contraAccountCode,
              contraAccountId,
              createdById: actor.userId ?? undefined,
              postJeFn: postJournalEntry,
            });
            movement = outRes.movement;
            balance = outRes.balance;
            warning = outRes.warning;
            journalEntry = outRes.journalEntry;
          } catch (err) {
            const msg = err instanceof Error ? err.message : "NEGATIVE_STOCK_BLOCKED";
            return { error: msg.replace(/^NEGATIVE_STOCK_BLOCKED:\s*/, ""), status: 400 as const };
          }
        } else {
          const existingBalance = await tx.stockBalance.findUnique({
            where: { itemId_warehouseId: { itemId: item.id, warehouseId } },
          });
          const fallbackUnitCostBase = Number(existingBalance?.avgUnitCostBase ?? item.purchasePrice ?? 0);
          const incomingUnitCostBase =
            enteredUnitCost > 0 ? enteredUnitCost / factorToBase : fallbackUnitCostBase;

          const batchList = parseBatchCodesList(body.batchCode ? String(body.batchCode) : null);
          const resolvedExp = parseFlexibleDateToYmd(body.expiresAt, { endOfMonthForMonthOnly: true });
          const resolvedMfg = parseFlexibleDateToYmd(body.manufacturedAt);
          const orderedQtyVal =
            body.orderedQty !== undefined && body.orderedQty !== "" && Number.isFinite(Number(body.orderedQty))
              ? Number(body.orderedQty)
              : null;
          const receivedQtyVal =
            body.receivedQty !== undefined && body.receivedQty !== "" && Number.isFinite(Number(body.receivedQty))
              ? Number(body.receivedQty)
              : orderedQtyVal !== null
                ? enteredQty
                : null;

          const inRes = await recordStockLayerInTx(tx, {
            itemId: item.id,
            warehouseId,
            enteredQty,
            enteredUnitId,
            factorToBase,
            qtyBase: absBaseQty,
            unitCostBase: incomingUnitCostBase,
            movementType: movementType as "PURCHASE_IN" | "ADJUSTMENT_IN" | "TRANSFER_IN" | "OPENING",
            referenceType: body.referenceType ? String(body.referenceType) : "MANUAL",
            referenceId: body.referenceId ? String(body.referenceId) : undefined,
            projectId,
            costCenterId: resolvedCostCenterId,
            notes: body.notes ? String(body.notes) : null,
            date: moveDate,
            postGl,
            contraAccountCode,
            contraAccountId,
            createdById: actor.userId ?? undefined,
            postJeFn: postJournalEntry,
            whZone: body.whZone ? String(body.whZone) : null,
            zoneLocation: body.zoneLocation ? String(body.zoneLocation) : null,
            zoneBin: body.zoneBin ? String(body.zoneBin) : null,
            batchCode: batchList[0] || (body.batchCode ? String(body.batchCode).trim() : null),
            supplierBatchCode: body.supplierBatchCode ? String(body.supplierBatchCode) : null,
            manufacturedAt: resolvedMfg,
            expiresAt: resolvedExp,
            shipmentRef: body.shipmentRef ? String(body.shipmentRef) : null,
            deliveryNoteRef: body.deliveryNoteRef ? String(body.deliveryNoteRef) : null,
            orderedQty: orderedQtyVal,
            receivedQty: receivedQtyVal,
          });
          if (typeof body.imageUrl === "string" && body.imageUrl.trim()) {
            const imgUrl = body.imageUrl.trim();
            await tx.inventoryItem.update({
              where: { id: item.id },
              data: { imageUrl: imgUrl },
            });
            await tx.portalCatalogBoardItem.updateMany({
              where: { inventoryItemId: item.id },
              data: { imageUrl: imgUrl },
            });
          }
          movement = inRes.movement;
          balance = inRes.balance;
          journalEntry = inRes.journalEntry;
        }

        void settings;

        await appendAuditLogTx(tx, {
          ...actor,
          actionType: `حركة مخزنية (${movementType})`,
          entityReference: `StockMovement:${movement.id}`,
          details: `${item.nameAr} | ${enteredQty} × ${factorToBase} = ${baseQtyDelta} base`,
        });

        await syncPublishedCatalogStockTx(tx).catch(() => null);

        if (Number(item.minStockAlert) > 0 && Number(balance.qtyOnHandBase) <= Number(item.minStockAlert)) {
          await emitNotification(
            {
              eventType: "LOW_STOCK",
              channel: "general",
              severity: "WARNING",
              titleAr: `تنبيه انخفاض المخزون (${item.nameAr})`,
              titleEn: `Low Stock Alert (${item.nameEn || item.nameAr})`,
              messageAr: `الرصيد المتبقي (${balance.qtyOnHandBase}) وصل أو أقل من حد التنبيه (${item.minStockAlert}).`,
              messageEn: `Remaining balance (${balance.qtyOnHandBase}) is at or below alert threshold (${item.minStockAlert}).`,
              targetTab: "inventory",
              targetEntityType: "InventoryItem",
              targetEntityId: item.id,
              actorUserId: actor.userId,
              metadata: { itemId: item.id, sku: item.sku, qtyOnHandBase: Number(balance.qtyOnHandBase), minStockAlert: Number(item.minStockAlert) },
            },
            tx
          );
        }

        const breakdown = formatCompoundStockBreakdown(
          Number(balance.qtyOnHandBase),
          item.baseUnit.nameAr,
          item.conversions.map((c) => ({
            label: c.customUnitLabel || c.unit.nameAr,
            factorToBase: Number(c.factorToBase),
          }))
        );

        return {
          movement,
          balance,
          journalEntry,
          warning,
          compoundBreakdown: breakdown.formatted,
        };
      });

      if ("error" in result) {
        return jsonError(result.error || "خطأ في الحركة المخزنية", result.status);
      }

      emitWorkspaceWebhookEventBackground({
        workspaceSlug: getActiveTenantSlug(),
        eventType: "stock.adjusted",
        data: {
          movementId: result.movement.id,
          itemId: result.movement.itemId,
          warehouseId: result.movement.warehouseId,
          movementType: result.movement.movementType,
          baseQtyDelta: Number(result.movement.baseQtyDelta),
          qtyOnHandBase: Number(result.balance.qtyOnHandBase),
        },
      });

      return NextResponse.json({ success: true, ...result }, { status: 201 });
    } catch (error) {
      const msg = error instanceof Error ? error.message : "";
      if (isCommercialPeriodLockError(msg)) return periodLockedError(msg);
      console.error("POST /api/inventory/movements error:", error);
      return jsonError("تعذر تسجيل الحركة المخزنية / Failed to record stock movement", 500);
    }
  });
});
