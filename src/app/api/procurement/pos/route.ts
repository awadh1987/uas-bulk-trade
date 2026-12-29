import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { getExchangeRateToYER, postJournalEntry, recordAuditDiffTx } from "@/lib/accounting/ledgerService";
import { assertCommercialPostingDateOpenTx } from "@/lib/accounting/periodEngine";
import { parseAccountingSettings } from "@/lib/accountingSettings";
import { dDiv, dMul } from "@/lib/decimalMath";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { recordStockLayerInTx } from "@/lib/inventoryGlBridge";
import {
  computeGrnVarianceSummary,
  convertToBaseQty,
  formatStorageLocationPath,
  parseBatchCodesList,
  parseFlexibleDateToYmd,
} from "@/lib/multiUnitInventoryEngine";
import { authorizeApiAction, isCommercialPeriodLockError, jsonError, periodLockedError } from "@/lib/apiHelpers";
import { ensureDefaultCommercialProjectTx } from "@/lib/ops/core2OpsService";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, { moduleId: "procurement", action: "view" });
    if (!auth.ok) return auth.response;

    const { searchParams } = new URL(req.url);
    const projectId = searchParams.get("projectId");
    const status = searchParams.get("status");
    const rawTake = Number(searchParams.get("limit") || searchParams.get("take") || 200);
    const take = Number.isFinite(rawTake) && rawTake > 0 ? Math.min(500, Math.floor(rawTake)) : 200;
    const rawSkip = Number(searchParams.get("offset") || searchParams.get("skip") || 0);
    const skip = Number.isFinite(rawSkip) && rawSkip >= 0 ? Math.floor(rawSkip) : 0;
    const cursor = (searchParams.get("cursor") || "").trim() || null;

    const pos = await prisma.purchaseOrder.findMany({
      where: {
        ...(projectId && projectId !== "ALL" ? { projectId } : {}),
        ...(status && status !== "ALL" ? { status } : {}),
      },
      include: {
        vendor: { select: { id: true, code: true, nameAr: true, nameEn: true, phone: true } },
        project: { select: { id: true, code: true, nameAr: true, nameEn: true } },
        subProject: { select: { id: true, code: true, nameAr: true } },
        items: true,
        goodsReceipts: { orderBy: { receivedDate: "desc" } },
        bills: { select: { id: true, billNumber: true, totalAmount: true, status: true } },
      },
      orderBy: [{ date: "desc" }, { id: "desc" }],
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : { skip }),
      take: take + 1,
    });
    const hasMore = pos.length > take;
    const pageRows = hasMore ? pos.slice(0, take) : pos;
    const nextCursor = hasMore && pageRows.length > 0 ? pageRows[pageRows.length - 1].id : null;

    const mapped = pageRows.map((po) => {
      const grandTotal = Number(po.grandTotal);
      const receivedTotal = po.goodsReceipts.reduce((s, g) => s + Number(g.receivedTotal), 0);
      const billedTotal = po.bills.reduce((s, b) => s + Number(b.totalAmount), 0);
      const orderedTotalQty = po.items.reduce((s, it) => s + Number(it.quantity), 0);
      const receivedTotalQty = po.goodsReceipts.reduce(
        (s, g) => s + Number(g.receivedTotalQty ?? g.receivedTotal ?? 0),
        0
      );
      const invoicedTotalQty = po.goodsReceipts.reduce(
        (s, g) => s + Number(g.invoicedTotalQty ?? 0),
        0
      );
      const hasGrn = po.goodsReceipts.length > 0;
      const qtySummary = computeGrnVarianceSummary({
        orderedTotalQty,
        receivedTotalQty: hasGrn ? receivedTotalQty : 0,
        invoicedTotalQty,
      });
      const threeWayMatch = hasGrn && Math.abs(grandTotal - receivedTotal) <= 0.01 && (billedTotal === 0 || Math.abs(billedTotal - receivedTotal) <= 0.01);

      return {
        id: po.id,
        poNumber: po.poNumber,
        vendorId: po.vendorId,
        vendor: po.vendor,
        projectId: po.projectId,
        project: po.project,
        subProjectId: po.subProjectId,
        subProject: po.subProject,
        date: po.date.toISOString(),
        status: po.status,
        subTotal: Number(po.subTotal),
        taxTotal: Number(po.taxTotal),
        grandTotal,
        currency: po.currency,
        notes: po.notes,
        items: po.items.map((it) => ({
          id: it.id,
          itemId: it.itemId,
          description: it.description,
          unit: it.unit,
          quantity: Number(it.quantity),
          unitPrice: Number(it.unitPrice),
          totalPrice: Number(it.totalPrice),
        })),
        goodsReceipts: po.goodsReceipts.map((g) => ({
          id: g.id,
          grnNumber: g.grnNumber,
          receivedDate: g.receivedDate.toISOString(),
          receivedTotal: Number(g.receivedTotal),
          orderedTotalQty: g.orderedTotalQty !== null ? Number(g.orderedTotalQty) : null,
          receivedTotalQty: g.receivedTotalQty !== null ? Number(g.receivedTotalQty) : null,
          invoicedTotalQty: g.invoicedTotalQty !== null ? Number(g.invoicedTotalQty) : null,
          qtyVariance: g.qtyVariance !== null ? Number(g.qtyVariance) : null,
          hasVariance: g.hasVariance,
          deliveryNoteRef: g.deliveryNoteRef,
          shipmentRef: g.shipmentRef,
          grossWeightKg: g.grossWeightKg !== null ? Number(g.grossWeightKg) : null,
          volumeCbm: g.volumeCbm !== null ? Number(g.volumeCbm) : null,
          palletCount: g.palletCount,
          cartonCount: g.cartonCount,
          whZone: g.whZone,
          zoneLocation: g.zoneLocation,
          zoneBin: g.zoneBin,
          locationPath: formatStorageLocationPath({
            whZone: g.whZone,
            zoneLocation: g.zoneLocation,
            zoneBin: g.zoneBin,
          }),
          warehouseNotes: g.warehouseNotes,
        })),
        bills: po.bills.map((b) => ({
          id: b.id,
          billNumber: b.billNumber,
          totalAmount: Number(b.totalAmount),
          status: b.status,
        })),
        threeWayMatch: {
          hasGrn,
          receivedTotal,
          billedTotal,
          matched: threeWayMatch && !qtySummary.hasVariance,
          varianceAmount: grandTotal - receivedTotal,
          orderedTotalQty: qtySummary.orderedTotalQty,
          receivedTotalQty: qtySummary.receivedTotalQty,
          invoicedTotalQty: qtySummary.invoicedTotalQty,
          qtyVariance: qtySummary.qtyVariance,
          varianceStatus: qtySummary.varianceStatus,
        },
      };
    });

    return NextResponse.json({
      purchaseOrders: mapped,
      pagination: { take, skip: cursor ? 0 : skip, hasMore, nextCursor },
    });
  } catch (error) {
    console.error("GET /api/procurement/pos error:", error);
    return jsonError("تعذر تحميل أوامر الشراء", 500);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return withIdempotency(req, async (guardedReq) => {
    try {
      const body = (await guardedReq.json()) as Record<string, unknown>;
      const auth = await authorizeApiAction(body, guardedReq, {
        moduleId: "procurement",
        action: "create",
        dateChanged: Boolean(body.date),
      });
      if (!auth.ok) return auth.response;

      // Action: Create Goods Receipt Note (GRN) for Three-Way Matching
      if (body.action === "CREATE_GRN") {
        const purchaseOrderId = String(body.purchaseOrderId || "").trim();
        const warehouseNotes = String(body.warehouseNotes || "").trim();
        if (!purchaseOrderId) return jsonError("معرف أمر الشراء مطلوب", 400);

        const po = await prisma.purchaseOrder.findUnique({
          where: { id: purchaseOrderId },
          include: { items: true, goodsReceipts: true },
        });
        if (!po) return jsonError("أمر الشراء غير موجود", 404);

        const grnItemsInput = Array.isArray(body.items) ? (body.items as Array<Record<string, unknown>>) : [];
        const orderedTotalQty = po.items.reduce((s, it) => s + Number(it.quantity), 0);
        const priorReceivedQty = po.goodsReceipts
          .filter((g) => g.status !== "cancelled")
          .reduce((s, g) => s + Number(g.receivedTotalQty || 0), 0);
        const receivedTotalQty =
          grnItemsInput.length > 0
            ? grnItemsInput.reduce((s, it) => s + Math.max(0, Number(it.quantity) || 0), 0)
            : body.receivedTotalQty !== undefined
              ? Number(body.receivedTotalQty)
              : Math.max(0, orderedTotalQty - priorReceivedQty);
        if (
          !body.allowOverReceipt &&
          orderedTotalQty > 0 &&
          priorReceivedQty + receivedTotalQty > orderedTotalQty + 0.0001
        ) {
          return jsonError(
            `GRN_OVER_RECEIPT: الكمية المستلمة التراكمية (${priorReceivedQty + receivedTotalQty}) تتجاوز الكمية المطلوبة في أمر الشراء (${orderedTotalQty}).`,
            422
          );
        }
        const qtySummary = computeGrnVarianceSummary({
          orderedTotalQty,
          receivedTotalQty: priorReceivedQty + receivedTotalQty,
        });

        const receivedTotal = body.receivedTotal !== undefined ? Number(body.receivedTotal) : Number(po.grandTotal);
        const hasVariance = Math.abs(receivedTotal - Number(po.grandTotal)) > 0.01 || qtySummary.hasVariance;
        const count = await prisma.goodsReceipt.count();
        const grnNumber = `GRN-${new Date().getFullYear()}-${String(count + 1).padStart(4, "0")}-${Date.now().toString().slice(-3)}`;

        const deliveryNoteRef = body.deliveryNoteRef ? String(body.deliveryNoteRef).trim() : null;
        const shipmentRef = body.shipmentRef ? String(body.shipmentRef).trim() : null;
        const grossWeightKg = body.grossWeightKg !== undefined && body.grossWeightKg !== "" ? Number(body.grossWeightKg) : null;
        const volumeCbm = body.volumeCbm !== undefined && body.volumeCbm !== "" ? Number(body.volumeCbm) : null;
        const palletCount = body.palletCount !== undefined && body.palletCount !== "" ? Math.trunc(Number(body.palletCount)) : null;
        const cartonCount = body.cartonCount !== undefined && body.cartonCount !== "" ? Math.trunc(Number(body.cartonCount)) : null;
        const whZone = body.whZone ? String(body.whZone).trim() : null;
        const zoneLocation = body.zoneLocation ? String(body.zoneLocation).trim() : null;
        const zoneBin = body.zoneBin ? String(body.zoneBin).trim() : null;

        const grn = await prisma.$transaction(async (tx) => {
          const warehouseId = body.warehouseId ? String(body.warehouseId).trim() : null;
          const grnDate = body.date ? new Date(String(body.date)) : new Date();
          await assertCommercialPostingDateOpenTx(tx, grnDate);
          const poCurrency = (po.currency || "YER").toUpperCase();
          const poRate = poCurrency === "YER" ? 1 : await getExchangeRateToYER(tx, poCurrency, grnDate);
          const grnItems = grnItemsInput;
          let grnJournalEntryId: string | null = null;

          const created = await tx.goodsReceipt.create({
            data: {
              grnNumber,
              purchaseOrderId: po.id,
              warehouseId,
              receivedTotal,
              receivedDate: grnDate,
              orderedTotalQty: orderedTotalQty > 0 ? orderedTotalQty : null,
              receivedTotalQty,
              qtyVariance: orderedTotalQty > 0 ? qtySummary.qtyVariance : null,
              hasVariance,
              deliveryNoteRef,
              shipmentRef,
              grossWeightKg,
              volumeCbm,
              palletCount,
              cartonCount,
              whZone,
              zoneLocation,
              zoneBin,
              itemsJson: grnItems.length > 0 ? JSON.stringify(grnItems) : null,
              warehouseNotes: warehouseNotes || (hasVariance ? "يوجد فرق استلام مخزني" : "مطابق للكمية المطلوبة"),
            },
          });

          // Bridge Step 2.1: If GRN specifies inventory items, post StockMovement + FIFO InventoryLot + DR Inventory / CR GRN-IR Clearing (215101)
          const defaultWh = warehouseId
            ? await tx.warehouse.findUnique({ where: { id: warehouseId } })
            : await tx.warehouse.findFirst({ orderBy: { isDefault: "desc" } });
          if (grnItems.length > 0 && defaultWh) {
            const settingsRow = await tx.systemSettings.findUnique({ where: { id: "default" } });
            const controlAccounts = parseAccountingSettings(settingsRow).controlAccounts;
            for (const rawIt of grnItems) {
              const itemId = rawIt.itemId ? String(rawIt.itemId).trim() : "";
              const qty = Number(rawIt.quantity) || 0;
              const unitCost = Number(rawIt.unitCost ?? rawIt.unitPrice ?? 0);
              if (!itemId || qty <= 0) continue;
              const itemRec = await tx.inventoryItem.findUnique({
                where: { id: itemId },
                include: { conversions: true },
              });
              if (!itemRec) continue;
              const whId = rawIt.warehouseId ? String(rawIt.warehouseId).trim() : defaultWh.id;
              const unitId = rawIt.unitId ? String(rawIt.unitId).trim() : itemRec.baseUnitId;
              let factor = 1;
              if (unitId !== itemRec.baseUnitId) {
                const conv = itemRec.conversions.find((c) => c.unitId === unitId);
                if (conv && Number(conv.factorToBase) > 0) factor = Number(conv.factorToBase);
              }
              const qtyBase = convertToBaseQty(qty, factor);
              const unitCostInPoCurr = factor > 0 ? dDiv(unitCost, factor, 4) : unitCost;
              const unitCostBase = dMul(unitCostInPoCurr, poRate, 4);
              const lineBatchList = parseBatchCodesList(
                rawIt.batchCode ? String(rawIt.batchCode) : null
              );
              const lineImageUrl =
                typeof rawIt.imageUrl === "string" && rawIt.imageUrl.trim()
                  ? rawIt.imageUrl.trim()
                  : null;
              if (lineImageUrl) {
                await tx.inventoryItem.update({
                  where: { id: itemId },
                  data: { imageUrl: lineImageUrl },
                });
                await tx.portalCatalogBoardItem.updateMany({
                  where: { inventoryItemId: itemId },
                  data: { imageUrl: lineImageUrl },
                });
              }
              const resLayer = await recordStockLayerInTx(tx, {
                itemId,
                warehouseId: whId,
                enteredQty: qty,
                enteredUnitId: unitId,
                factorToBase: factor,
                qtyBase,
                unitCostBase,
                movementType: "PURCHASE_IN",
                referenceType: "GRN",
                referenceId: created.id,
                projectId: po.projectId,
                whZone: rawIt.whZone ? String(rawIt.whZone).trim() : whZone,
                zoneLocation: rawIt.zoneLocation ? String(rawIt.zoneLocation).trim() : zoneLocation,
                zoneBin: rawIt.zoneBin ? String(rawIt.zoneBin).trim() : zoneBin,
                batchCode: lineBatchList[0] || null,
                supplierBatchCode: rawIt.supplierBatchCode ? String(rawIt.supplierBatchCode).trim() : null,
                manufacturedAt: parseFlexibleDateToYmd(rawIt.manufacturedAt),
                expiresAt: parseFlexibleDateToYmd(rawIt.expiresAt, { endOfMonthForMonthOnly: true }),
                shipmentRef,
                deliveryNoteRef,
                orderedQty: orderedTotalQty > 0 ? orderedTotalQty : null,
                receivedQty: receivedTotalQty,
                qtyVariance: orderedTotalQty > 0 ? qtySummary.qtyVariance : null,
                notes: `استلام مخزني ${grnNumber} لأمر الشراء ${po.poNumber}`,
                postGl: true,
                contraAccountCode: controlAccounts.grnClearingAccount || "215101",
                createdById: auth.actor.userId ?? undefined,
                postJeFn: postJournalEntry,
              });
              if (resLayer.journalEntry) grnJournalEntryId = resLayer.journalEntry.id;
              const matchedPoItem = po.items.find((it) => it.itemId === itemId);
              if (matchedPoItem) {
                await tx.purchaseOrderItem.update({
                  where: { id: matchedPoItem.id },
                  data: {
                    receivedBaseQty: Number(matchedPoItem.receivedBaseQty || 0) + qtyBase,
                  },
                });
              }
            }
            if (grnJournalEntryId) {
              await tx.goodsReceipt.update({
                where: { id: created.id },
                data: { journalEntryId: grnJournalEntryId },
              });
            }
          }

          const cumulativeReceivedAfter = priorReceivedQty + receivedTotalQty;
          const isFullyReceived = orderedTotalQty <= 0 || cumulativeReceivedAfter >= orderedTotalQty - 0.0001;
          await tx.purchaseOrder.update({
            where: { id: po.id },
            data: {
              ...(po.status === "DRAFT" || po.status === "PENDING_APPROVAL" ? { status: "APPROVED" } : {}),
              workflowStatus: isFullyReceived ? "grn_posted" : "grn_receiving",
            },
          });
          return grnJournalEntryId ? { ...created, journalEntryId: grnJournalEntryId } : created;
        });

        return NextResponse.json({ goodsReceipt: grn }, { status: 201 });
      }

      const vendorId = String(body.vendorId || "").trim();
      const rawProjectId = String(body.projectId || "").trim();
      const subProjectId = body.subProjectId ? String(body.subProjectId).trim() : null;
      const currency = String(body.currency || "YER").toUpperCase();
      const taxTotal = Math.max(0, Number(body.taxTotal) || 0);
      const notes = body.notes ? String(body.notes).trim() : null;
      const rawItems = Array.isArray(body.items) ? body.items : [];

      if (!vendorId || rawItems.length === 0) {
        return jsonError("يرجى تحديد المورد وإضافة صنف واحد على الأقل", 400);
      }

      const projectId =
        rawProjectId || (await ensureDefaultCommercialProjectTx(prisma)).id;

      const parsedItems = rawItems.map((raw) => {
        const r = raw as Record<string, unknown>;
        const qty = Math.max(0.01, Number(r.quantity) || 1);
        const price = Math.max(0, Number(r.unitPrice) || 0);
        return {
          ...(r.itemId ? { itemId: String(r.itemId).trim() } : {}),
          description: String(r.description || "صنف مشتريات").trim(),
          unit: String(r.unit || "وحدة").trim(),
          quantity: qty,
          unitPrice: price,
          totalPrice: Math.round(qty * price * 10000) / 10000,
        };
      });

      const subTotal = parsedItems.reduce((s, it) => s + it.totalPrice, 0);
      const grandTotal = subTotal + taxTotal;
      const count = await prisma.purchaseOrder.count();
      const poNumber = `PO-${new Date().getFullYear()}-${String(count + 1).padStart(4, "0")}-${Date.now().toString().slice(-3)}`;

      const po = await prisma.purchaseOrder.create({
        data: {
          poNumber,
          vendorId,
          projectId,
          subProjectId,
          acquisitionCycleId: body.acquisitionCycleId ? String(body.acquisitionCycleId) : null,
          ...(body.date ? { date: new Date(String(body.date)) } : {}),
          status: String(body.status || "APPROVED"),
          subTotal,
          taxTotal,
          grandTotal,
          currency,
          notes,
          items: { create: parsedItems },
        },
        include: { vendor: true, project: true, subProject: true, items: true },
      });

      return NextResponse.json({ purchaseOrder: po }, { status: 201 });
    } catch (error) {
      const msg = error instanceof Error ? error.message : "";
      if (isCommercialPeriodLockError(msg)) return periodLockedError(msg);
      if (msg.includes("FX_RATE_NOT_FOUND")) return jsonError(msg, 400);
      console.error("POST /api/procurement/pos error:", error);
      return jsonError("تعذر إنشاء أمر الشراء", 500);
    }
  });
});

async function handlePoUpdate(req: NextRequest) {
  try {
    const body = (await req.json()) as Record<string, unknown>;
    const id = String(body.id || "").trim();
    if (!id) return jsonError("معرف أمر الشراء مطلوب للتعديل", 400);

    const existing = await prisma.purchaseOrder.findUnique({
      where: { id },
      include: { items: true },
    });
    if (!existing) return jsonError("أمر الشراء غير موجود", 404);

    const dateChanged =
      body.date !== undefined &&
      String(body.date).slice(0, 10) !== existing.date.toISOString().slice(0, 10);

    const auth = await authorizeApiAction(body, req, {
      moduleId: "procurement",
      action: "edit",
      dateChanged,
    });
    if (!auth.ok) return auth.response;

    const rawItems = Array.isArray(body.items) ? body.items : null;
    const taxTotal =
      body.taxTotal !== undefined ? Math.max(0, Number(body.taxTotal) || 0) : Number(existing.taxTotal);

    const updated = await prisma.$transaction(async (tx) => {
      let nextSubTotal = Number(existing.subTotal);
      if (rawItems && rawItems.length > 0) {
        const parsedItems = rawItems.map((raw) => {
          const r = raw as Record<string, unknown>;
          const qty = Math.max(0.01, Number(r.quantity) || 1);
          const price = Math.max(0, Number(r.unitPrice) || 0);
          return {
            purchaseOrderId: id,
            description: String(r.description || "صنف مشتريات").trim(),
            unit: String(r.unit || "وحدة").trim(),
            quantity: qty,
            unitPrice: price,
            totalPrice: Math.round(qty * price * 10000) / 10000,
          };
        });
        nextSubTotal = parsedItems.reduce((s, it) => s + it.totalPrice, 0);
        await tx.purchaseOrderItem.deleteMany({ where: { purchaseOrderId: id } });
        await tx.purchaseOrderItem.createMany({ data: parsedItems });
      }
      const nextGrandTotal = nextSubTotal + taxTotal;

      const po = await tx.purchaseOrder.update({
        where: { id },
        data: {
          ...(body.vendorId !== undefined ? { vendorId: String(body.vendorId).trim() } : {}),
          ...(body.projectId !== undefined ? { projectId: String(body.projectId).trim() } : {}),
          ...(body.subProjectId !== undefined
            ? { subProjectId: body.subProjectId ? String(body.subProjectId).trim() : null }
            : {}),
          ...(body.acquisitionCycleId !== undefined
            ? {
              acquisitionCycleId: body.acquisitionCycleId
                ? String(body.acquisitionCycleId).trim()
                : null,
            }
            : {}),
          ...(body.date !== undefined ? { date: new Date(String(body.date)) } : {}),
          ...(body.status !== undefined ? { status: String(body.status).trim() } : {}),
          ...(body.currency !== undefined ? { currency: String(body.currency).toUpperCase() } : {}),
          ...(body.notes !== undefined ? { notes: body.notes ? String(body.notes).trim() : null } : {}),
          subTotal: nextSubTotal,
          taxTotal,
          grandTotal: nextGrandTotal,
        },
        include: { vendor: true, project: true, subProject: true, items: true },
      });

      await recordAuditDiffTx(tx, {
        userId: auth.actor.userId,
        action: "UPDATE",
        entity: "PurchaseOrder",
        entityId: id,
        before: {
          date: existing.date.toISOString().slice(0, 10),
          status: existing.status,
          grandTotal: Number(existing.grandTotal),
        },
        after: {
          date: po.date.toISOString().slice(0, 10),
          status: po.status,
          grandTotal: Number(po.grandTotal),
        },
      });

      return po;
    });

    return NextResponse.json({ purchaseOrder: updated });
  } catch (error) {
    console.error("PATCH /api/procurement/pos error:", error);
    return jsonError("تعذر تحديث أمر الشراء", 500);
  }
}

export const PATCH = withTenantRoute(async function PATCH(req: NextRequest) {
  return handlePoUpdate(req);
});

export const PUT = withTenantRoute(async function PUT(req: NextRequest) {
  return handlePoUpdate(req);
});

