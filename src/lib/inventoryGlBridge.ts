import crypto from "node:crypto";
import { Prisma } from "@prisma/client";
import { parseAccountingSettings } from "@/lib/accountingSettings";
import {
  checkNegativeStockPolicy,
  computeWeightedAverageCost,
  parseFlexibleDateToYmd,
  sortLotsForFefoPick,
} from "@/lib/multiUnitInventoryEngine";
import { dAdd, dDiv, dMul, dSub, round4Decimal } from "@/lib/decimalMath";
import { isSqliteRuntime } from "@/lib/sqliteBootstrap";

export function sortStockLockPairs(
  pairs: Array<{ itemId: string; warehouseId: string }>
): Array<{ itemId: string; warehouseId: string }> {
  const seen = new Set<string>();
  const unique: Array<{ itemId: string; warehouseId: string }> = [];
  for (const p of pairs) {
    const key = `${p.warehouseId}\0${p.itemId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push({ itemId: p.itemId, warehouseId: p.warehouseId });
  }
  return unique.sort(
    (a, b) => a.warehouseId.localeCompare(b.warehouseId) || a.itemId.localeCompare(b.itemId)
  );
}

/**
 * Conflict-safely seeds a missing `StockBalance` row and acquires PostgreSQL
 * `FOR UPDATE` row locks on `StockBalance` (and optionally open `InventoryLot`
 * rows in deterministic FEFO/FIFO order). No-op on SQLite (single-writer lock).
 */
export async function lockStockBalanceAndLotsTx(
  tx: Prisma.TransactionClient,
  params: {
    tenantSlug: string;
    itemId: string;
    warehouseId: string;
    seedIfMissing?: boolean;
    lockLots?: boolean;
  }
): Promise<void> {
  if (isSqliteRuntime() || typeof tx.$queryRawUnsafe !== "function") return;
  if (params.seedIfMissing !== false && typeof tx.$executeRawUnsafe === "function") {
    await tx.$executeRawUnsafe(
      `INSERT INTO "StockBalance" ("id", "tenantSlug", "itemId", "warehouseId", "qtyOnHandBase", "onHandBaseQty", "reservedBaseQty", "outboundStagedBaseQty", "availableBaseQty", "avgUnitCostBase", "updatedAt")
       VALUES ($1, $2, $3, $4, 0, 0, 0, 0, 0, 0, NOW())
       ON CONFLICT ("itemId", "warehouseId") DO NOTHING`,
      crypto.randomUUID(),
      params.tenantSlug || "default",
      params.itemId,
      params.warehouseId
    );
  }
  await tx.$queryRawUnsafe(
    `SELECT "id" FROM "StockBalance" WHERE "itemId" = $1 AND "warehouseId" = $2 FOR UPDATE`,
    params.itemId,
    params.warehouseId
  );
  if (params.lockLots) {
    await tx.$queryRawUnsafe(
      `SELECT "id" FROM "InventoryLot"
       WHERE "itemId" = $1 AND "warehouseId" = $2 AND "currentQuantity" > 0
       ORDER BY "expiresAt" ASC NULLS LAST, "receivedDate" ASC, "createdAt" ASC, "id" ASC
       FOR UPDATE`,
      params.itemId,
      params.warehouseId
    );
  }
}

export interface StockPostJournalFn {
  (input: {
    tx: Prisma.TransactionClient;
    date?: Date | string;
    reference?: string;
    narrationAr: string;
    narrationEn?: string;
    sourceType?: string;
    sourceId?: string;
    projectId?: string | null;
    subProjectId?: string | null;
    costCenterId?: string | null;
    createdById?: string;
    status?: "DRAFT" | "PENDING_APPROVAL" | "APPROVED" | "POSTED" | "VOIDED";
    lines: Array<{
      accountId?: string;
      accountCode?: string;
      debit?: number;
      credit?: number;
      memo?: string;
      projectId?: string | null;
      subProjectId?: string | null;
      harvestCycleId?: string | null;
      costCenterId?: string | null;
    }>;
  }): Promise<{ id: string; entryNumber: string; status: string }>;
}

export function resolveInventoryGlAccountSpec(
  item: { inventoryAccountId?: string | null; itemType?: string | null },
  controlAccounts: ReturnType<typeof parseAccountingSettings>["controlAccounts"]
): { accountId?: string; accountCode?: string } {
  if (item.inventoryAccountId) return { accountId: item.inventoryAccountId };
  const code =
    item.itemType === "CONSUMABLE"
      ? controlAccounts.inventoryInputsAccount || "113201"
      : controlAccounts.inventoryAssetAccount || "113101";
  return { accountCode: code };
}

function resolveCogsGlAccountSpec(
  item: { cogsAccountId?: string | null },
  controlAccounts: ReturnType<typeof parseAccountingSettings>["controlAccounts"]
): { accountId?: string; accountCode?: string } {
  if (item.cogsAccountId) return { accountId: item.cogsAccountId };
  return {
    accountCode: controlAccounts.cogsInventoryAccount || controlAccounts.cogsAccount || "512201",
  };
}

/**
 * Records incoming inventory layer (WAC StockBalance update + FIFO InventoryLot + StockMovement)
 * and optionally posts balanced Inventory GL journal via postJournalEntry.
 */
export async function recordStockLayerInTx(
  tx: Prisma.TransactionClient,
  params: {
    itemId: string;
    warehouseId: string;
    enteredQty: number;
    enteredUnitId?: string;
    factorToBase?: number;
    qtyBase: number;
    unitCostBase: number;
    movementType: "PURCHASE_IN" | "ADJUSTMENT_IN" | "TRANSFER_IN" | "OPENING" | "RETURN_IN";
    referenceType?: string;
    referenceId?: string;
    projectId?: string | null;
    harvestCycleId?: string | null;
    costCenterId?: string | null;
    notes?: string | null;
    date?: Date;
    postGl?: boolean;
    contraAccountId?: string;
    contraAccountCode?: string;
    createdById?: string;
    postJeFn?: StockPostJournalFn;
    whZone?: string | null;
    zoneLocation?: string | null;
    zoneBin?: string | null;
    batchCode?: string | null;
    supplierBatchCode?: string | null;
    manufacturedAt?: string | null;
    expiresAt?: string | null;
    shipmentRef?: string | null;
    deliveryNoteRef?: string | null;
    orderedQty?: number | null;
    receivedQty?: number | null;
    qtyVariance?: number | null;
  }
) {
  const item = await tx.inventoryItem.findUniqueOrThrow({ where: { id: params.itemId } });
  await lockStockBalanceAndLotsTx(tx, {
    tenantSlug: item.tenantSlug || "default",
    itemId: item.id,
    warehouseId: params.warehouseId,
    seedIfMissing: true,
    lockLots: false,
  });
  const existingBalance = await tx.stockBalance.findUnique({
    where: { itemId_warehouseId: { itemId: item.id, warehouseId: params.warehouseId } },
  });

  const resolvedZone = params.whZone?.trim() || existingBalance?.whZone || item.whZone || null;
  const resolvedLocation = params.zoneLocation?.trim() || existingBalance?.zoneLocation || item.zoneLocation || null;
  const resolvedBin = params.zoneBin?.trim() || existingBalance?.zoneBin || item.zoneBin || null;
  const resolvedManufacturedAt =
    parseFlexibleDateToYmd(params.manufacturedAt) || item.productionDate || null;
  const resolvedExpiresAt =
    parseFlexibleDateToYmd(params.expiresAt, { endOfMonthForMonthOnly: true }) || item.expiryDate || null;
  const resolvedVariance =
    params.qtyVariance !== undefined && params.qtyVariance !== null
      ? round4Decimal(params.qtyVariance)
      : params.orderedQty !== undefined && params.orderedQty !== null && params.receivedQty !== undefined && params.receivedQty !== null
        ? round4Decimal(params.receivedQty - params.orderedQty)
        : null;

  const prevQty = Number(existingBalance?.onHandBaseQty ?? existingBalance?.qtyOnHandBase ?? 0);
  const prevReserved = Number(existingBalance?.reservedBaseQty ?? 0);
  const prevStaged = Number(existingBalance?.outboundStagedBaseQty ?? 0);
  const prevCost = Number(existingBalance?.avgUnitCostBase ?? item.purchasePrice ?? 0);
  const inCost =
    params.unitCostBase > 0 ? round4Decimal(params.unitCostBase) : prevCost;

  const wac = computeWeightedAverageCost({
    prevQtyBase: prevQty,
    prevAvgCostBase: prevCost,
    incomingQtyBase: params.qtyBase,
    incomingUnitCostBase: inCost,
  });

  const nextAvailable = dSub(wac.newQtyBase, dAdd(prevReserved, prevStaged, 4), 4);
  const balance = await tx.stockBalance.upsert({
    where: { itemId_warehouseId: { itemId: item.id, warehouseId: params.warehouseId } },
    update: {
      tenantSlug: item.tenantSlug || "default",
      qtyOnHandBase: wac.newQtyBase,
      onHandBaseQty: wac.newQtyBase,
      availableBaseQty: nextAvailable,
      avgUnitCostBase: wac.newAvgCostBase,
      ...(resolvedZone ? { whZone: resolvedZone } : {}),
      ...(resolvedLocation ? { zoneLocation: resolvedLocation } : {}),
      ...(resolvedBin ? { zoneBin: resolvedBin } : {}),
    },
    create: {
      tenantSlug: item.tenantSlug || "default",
      itemId: item.id,
      warehouseId: params.warehouseId,
      qtyOnHandBase: wac.newQtyBase,
      onHandBaseQty: wac.newQtyBase,
      reservedBaseQty: 0,
      outboundStagedBaseQty: 0,
      availableBaseQty: wac.newQtyBase,
      avgUnitCostBase: wac.newAvgCostBase,
      whZone: resolvedZone,
      zoneLocation: resolvedLocation,
      zoneBin: resolvedBin,
    },
  });

  const receivedDate = params.date ?? new Date();
  const lot = await tx.inventoryLot.create({
    data: {
      lotNumber: `LOT-${receivedDate.getUTCFullYear()}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
      projectId: params.projectId ?? null,
      harvestCycleId: params.harvestCycleId ?? null,
      itemId: item.id,
      warehouseId: params.warehouseId,
      grade: item.grade || item.nameAr,
      initialQuantity: params.qtyBase,
      currentQuantity: params.qtyBase,
      unitCost: inCost,
      batchCode: params.batchCode?.trim() || null,
      supplierBatchCode: params.supplierBatchCode?.trim() || null,
      manufacturedAt: resolvedManufacturedAt,
      expiresAt: resolvedExpiresAt,
      whZone: resolvedZone,
      zoneLocation: resolvedLocation,
      zoneBin: resolvedBin,
      shipmentRef: params.shipmentRef?.trim() || null,
      receivedDate,
    },
  });

  const movement = await tx.stockMovement.create({
    data: {
      itemId: item.id,
      warehouseId: params.warehouseId,
      movementType: params.movementType,
      enteredQty: params.enteredQty,
      enteredUnitId: params.enteredUnitId || item.baseUnitId,
      factorToBase: params.factorToBase || 1,
      baseQtyDelta: params.qtyBase,
      unitCostBase: inCost,
      referenceType: params.referenceType ?? "MANUAL",
      referenceId: params.referenceId ?? null,
      batchCode: params.batchCode?.trim() || null,
      expiresAt: resolvedExpiresAt,
      whZone: resolvedZone,
      zoneLocation: resolvedLocation,
      zoneBin: resolvedBin,
      shipmentRef: params.shipmentRef?.trim() || null,
      deliveryNoteRef: params.deliveryNoteRef?.trim() || null,
      orderedQty: params.orderedQty ?? null,
      receivedQty: params.receivedQty ?? null,
      qtyVariance: resolvedVariance,
      costCenterId: params.costCenterId ?? null,
      notes: params.notes ?? null,
    },
  });

  let journalEntry: { id: string; entryNumber: string; status: string } | null = null;
  const totalCost = round4Decimal(dMul(params.qtyBase, inCost, 4));

  if (params.postGl && params.postJeFn && totalCost > 0.005) {
    const settingsRow = await tx.systemSettings.findUnique({ where: { id: "default" } });
    const settings = parseAccountingSettings(settingsRow);
    const invSpec = resolveInventoryGlAccountSpec(item, settings.controlAccounts);
    const contraSpec = params.contraAccountId
      ? { accountId: params.contraAccountId }
      : {
        accountCode:
          params.contraAccountCode ||
          (params.movementType === "OPENING"
            ? settings.controlAccounts.capitalAccount || "311101"
            : params.movementType === "PURCHASE_IN"
              ? settings.controlAccounts.grnClearingAccount || "215101"
              : settings.controlAccounts.inventoryShrinkageAccount || "512301"),
      };

    journalEntry = await params.postJeFn({
      tx,
      date: receivedDate,
      reference: `${params.movementType}-${movement.id.slice(-6).toUpperCase()}`,
      narrationAr: `إضافة مخزنية (${params.movementType}): ${item.nameAr} × ${params.qtyBase}`,
      narrationEn: `Inventory Receipt (${params.movementType}): ${item.nameEn || item.nameAr}`,
      sourceType: "INVENTORY_MOVEMENT",
      sourceId: movement.id,
      projectId: params.projectId ?? null,
      costCenterId: params.costCenterId ?? null,
      createdById: params.createdById,
      status: "POSTED",
      lines: [
        {
          ...invSpec,
          debit: totalCost,
          projectId: params.projectId ?? null,
          costCenterId: params.costCenterId ?? null,
          memo: `وارد مخزون: ${item.nameAr}`,
        },
        {
          ...contraSpec,
          credit: totalCost,
          projectId: params.projectId ?? null,
          costCenterId: params.costCenterId ?? null,
          memo: params.notes || `مقابل حركة مخزنية (${params.movementType})`,
        },
      ],
    });
  }

  return { movement, balance, lot, totalCost, journalEntry };
}

/**
 * Consumes outgoing inventory using FIFO lots (when costingMethod === "FIFO") or WAC,
 * records StockMovement, decrements StockBalance, and optionally posts GL DR COGS/Shrinkage CR Inventory.
 */
export async function consumeStockLayersOutTx(
  tx: Prisma.TransactionClient,
  params: {
    itemId: string;
    warehouseId: string;
    enteredQty: number;
    enteredUnitId?: string;
    factorToBase?: number;
    qtyBase: number;
    movementType: "SALE_OUT" | "ADJUSTMENT_OUT" | "TRANSFER_OUT";
    referenceType?: string;
    referenceId?: string;
    projectId?: string | null;
    costCenterId?: string | null;
    notes?: string | null;
    date?: Date;
    postGl?: boolean;
    contraAccountId?: string;
    contraAccountCode?: string;
    createdById?: string;
    postJeFn?: StockPostJournalFn;
  }
) {
  const settingsRow = await tx.systemSettings.findUnique({ where: { id: "default" } });
  const settings = parseAccountingSettings(settingsRow);

  const item = await tx.inventoryItem.findUniqueOrThrow({ where: { id: params.itemId } });
  await lockStockBalanceAndLotsTx(tx, {
    tenantSlug: item.tenantSlug || "default",
    itemId: item.id,
    warehouseId: params.warehouseId,
    seedIfMissing: true,
    lockLots: true,
  });
  const existingBalance = await tx.stockBalance.findUnique({
    where: { itemId_warehouseId: { itemId: item.id, warehouseId: params.warehouseId } },
  });

  const prevQty = Number(existingBalance?.onHandBaseQty ?? existingBalance?.qtyOnHandBase ?? 0);
  const prevReserved = Number(existingBalance?.reservedBaseQty ?? 0);
  const prevStaged = Number(existingBalance?.outboundStagedBaseQty ?? 0);
  const availableQty = dSub(prevQty, dAdd(prevReserved, prevStaged, 4), 4);
  const prevAvgCost = Number(existingBalance?.avgUnitCostBase ?? item.purchasePrice ?? 0);

  const policy = checkNegativeStockPolicy({
    currentQtyBase: availableQty,
    outgoingQtyBase: params.qtyBase,
    policy: settings.negativeStockPolicy,
  });
  if (!policy.ok) {
    throw new Error(`NEGATIVE_STOCK_BLOCKED: ${policy.error}`);
  }
  const resultingOnHand = dSub(prevQty, params.qtyBase, 4);
  const resultingAvailable = dSub(resultingOnHand, dAdd(prevReserved, prevStaged, 4), 4);

  let totalCost = 0;
  let remainingToConsume = params.qtyBase;

  // Deplete open lots via FEFO (earliest expiresAt first) then FIFO (receivedDate ascending)
  const rawOpenLots = await tx.inventoryLot.findMany({
    where: {
      itemId: item.id,
      warehouseId: params.warehouseId,
      currentQuantity: { gt: 0 },
    },
    orderBy: [{ receivedDate: "asc" }, { createdAt: "asc" }],
  });
  const openLots = sortLotsForFefoPick(rawOpenLots);
  const firstPickedLot = openLots[0] ?? null;

  if (settings.costingMethod === "FIFO" && openLots.length > 0) {
    for (const lot of openLots) {
      if (remainingToConsume <= 0.0001) break;
      const lotAvail = Number(lot.currentQuantity);
      const take = Math.min(remainingToConsume, lotAvail);
      totalCost = dAdd(totalCost, dMul(take, Number(lot.unitCost), 4), 4);
      remainingToConsume = dSub(remainingToConsume, take, 4);
      await tx.inventoryLot.update({
        where: { id: lot.id },
        data: { currentQuantity: round4Decimal(dSub(lotAvail, take, 4)) },
      });
    }
    if (remainingToConsume > 0.0001) {
      // Any residual un-lotted legacy stock priced at avg cost
      totalCost = dAdd(totalCost, dMul(remainingToConsume, prevAvgCost, 4), 4);
    }
  } else {
    // Weighted Average Cost (still keep InventoryLot quantities synced FIFO)
    totalCost = round4Decimal(dMul(params.qtyBase, prevAvgCost, 4));
    let lotRem = params.qtyBase;
    for (const lot of openLots) {
      if (lotRem <= 0.0001) break;
      const lotAvail = Number(lot.currentQuantity);
      const take = Math.min(lotRem, lotAvail);
      lotRem = dSub(lotRem, take, 4);
      await tx.inventoryLot.update({
        where: { id: lot.id },
        data: { currentQuantity: round4Decimal(dSub(lotAvail, take, 4)) },
      });
    }
  }

  totalCost = round4Decimal(totalCost);
  const unitCostOutBase = params.qtyBase > 0 ? round4Decimal(dDiv(totalCost, params.qtyBase, 4)) : prevAvgCost;

  const balance = await tx.stockBalance.upsert({
    where: { itemId_warehouseId: { itemId: item.id, warehouseId: params.warehouseId } },
    update: {
      tenantSlug: item.tenantSlug || "default",
      qtyOnHandBase: resultingOnHand,
      onHandBaseQty: resultingOnHand,
      availableBaseQty: resultingAvailable,
    },
    create: {
      tenantSlug: item.tenantSlug || "default",
      itemId: item.id,
      warehouseId: params.warehouseId,
      qtyOnHandBase: resultingOnHand,
      onHandBaseQty: resultingOnHand,
      reservedBaseQty: 0,
      outboundStagedBaseQty: 0,
      availableBaseQty: resultingAvailable,
      avgUnitCostBase: prevAvgCost,
    },
  });

  const txDate = params.date ?? new Date();
  const movement = await tx.stockMovement.create({
    data: {
      itemId: item.id,
      warehouseId: params.warehouseId,
      movementType: params.movementType,
      enteredQty: params.enteredQty,
      enteredUnitId: params.enteredUnitId || item.baseUnitId,
      factorToBase: params.factorToBase || 1,
      baseQtyDelta: -Math.abs(params.qtyBase),
      unitCostBase: unitCostOutBase,
      referenceType: params.referenceType ?? "MANUAL",
      referenceId: params.referenceId ?? null,
      batchCode: firstPickedLot?.batchCode || firstPickedLot?.lotNumber || null,
      expiresAt: firstPickedLot?.expiresAt || null,
      whZone: firstPickedLot?.whZone || existingBalance?.whZone || item.whZone || null,
      zoneLocation: firstPickedLot?.zoneLocation || existingBalance?.zoneLocation || item.zoneLocation || null,
      zoneBin: firstPickedLot?.zoneBin || existingBalance?.zoneBin || item.zoneBin || null,
      costCenterId: params.costCenterId ?? null,
      notes: params.notes ?? null,
    },
  });

  let journalEntry: { id: string; entryNumber: string; status: string } | null = null;
  if (params.postGl && params.postJeFn && totalCost > 0.005) {
    const invSpec = resolveInventoryGlAccountSpec(item, settings.controlAccounts);
    const contraSpec = params.contraAccountId
      ? { accountId: params.contraAccountId }
      : params.contraAccountCode
        ? { accountCode: params.contraAccountCode }
        : params.movementType === "SALE_OUT"
          ? resolveCogsGlAccountSpec(item, settings.controlAccounts)
          : {
            accountCode: settings.controlAccounts.inventoryShrinkageAccount || "512301",
          };

    journalEntry = await params.postJeFn({
      tx,
      date: txDate,
      reference: `${params.movementType}-${movement.id.slice(-6).toUpperCase()}`,
      narrationAr: `صرف مخزني (${params.movementType}): ${item.nameAr} × ${params.qtyBase}`,
      narrationEn: `Inventory Issue (${params.movementType}): ${item.nameEn || item.nameAr}`,
      sourceType: "INVENTORY_MOVEMENT",
      sourceId: movement.id,
      projectId: params.projectId ?? null,
      costCenterId: params.costCenterId ?? null,
      createdById: params.createdById,
      status: "POSTED",
      lines: [
        {
          ...contraSpec,
          debit: totalCost,
          projectId: params.projectId ?? null,
          costCenterId: params.costCenterId ?? null,
          memo:
            params.movementType === "SALE_OUT"
              ? `تكلفة مبيعات: ${item.nameAr}`
              : params.notes || `صرف مخزون (${params.movementType})`,
        },
        {
          ...invSpec,
          credit: totalCost,
          projectId: params.projectId ?? null,
          costCenterId: params.costCenterId ?? null,
          memo: `تخفيض مخزون: ${item.nameAr}`,
        },
      ],
    });
  }

  return {
    movement,
    balance,
    totalCost,
    unitCostOutBase,
    warning: policy.warning,
    journalEntry,
  };
}

/**
 * Symmetrically restores stock layers (`InventoryLot` + `StockBalance` + `RETURN_IN` movement)
 * for `SALE_OUT` movements created under `referenceType: "INVOICE"` when an invoice/sale is voided or amended.
 */
export async function reverseSalesInvoiceStockTx(
  tx: Prisma.TransactionClient,
  params: {
    invoiceNumber: string;
    createdById?: string;
    reason?: string;
  }
) {
  const movements = await tx.stockMovement.findMany({
    where: {
      referenceType: "INVOICE",
      referenceId: params.invoiceNumber,
      movementType: "SALE_OUT",
    },
  });
  if (movements.length === 0) return { restoredCount: 0 };

  const existingVoidMovements = await tx.stockMovement.count({
    where: {
      referenceType: "INVOICE_VOID",
      referenceId: params.invoiceNumber,
    },
  });
  if (existingVoidMovements > 0) {
    return { restoredCount: 0 };
  }

  const orderedMovements = [...movements].sort(
    (a, b) => a.warehouseId.localeCompare(b.warehouseId) || a.itemId.localeCompare(b.itemId)
  );
  let restoredCount = 0;
  for (const mv of orderedMovements) {
    const qtyBase = Math.abs(Number(mv.baseQtyDelta) || 0);
    if (qtyBase <= 0.0001) continue;
    await recordStockLayerInTx(tx, {
      itemId: mv.itemId,
      warehouseId: mv.warehouseId,
      enteredQty: qtyBase,
      enteredUnitId: mv.enteredUnitId,
      factorToBase: 1,
      qtyBase,
      unitCostBase: Number(mv.unitCostBase) || 0,
      movementType: "RETURN_IN",
      referenceType: "INVOICE_VOID",
      referenceId: params.invoiceNumber,
      notes: params.reason || `عكس صرف مبيعات عند إلغاء/تعديل الفاتورة ${params.invoiceNumber}`,
      createdById: params.createdById,
      postGl: false,
    });
    restoredCount += 1;
  }
  return { restoredCount };
}

/**
 * Symmetrically reverses `PURCHASE_IN` stock layers (`referenceType: "BILL"`, `referenceId: billId`)
 * when an inventory VendorBill is voided, checking that stock has not already been consumed.
 */
export async function reverseVendorBillStockTx(
  tx: Prisma.TransactionClient,
  params: {
    billId: string;
    createdById?: string;
    reason?: string;
  }
) {
  const movements = await tx.stockMovement.findMany({
    where: {
      referenceType: "BILL",
      referenceId: params.billId,
      movementType: "PURCHASE_IN",
    },
  });
  if (movements.length === 0) return { reversedCount: 0 };

  const existingVoidMovements = await tx.stockMovement.count({
    where: {
      referenceType: "BILL_VOID",
      referenceId: params.billId,
    },
  });
  if (existingVoidMovements > 0) {
    return { reversedCount: 0 };
  }

  const orderedMovements = [...movements].sort(
    (a, b) => a.warehouseId.localeCompare(b.warehouseId) || a.itemId.localeCompare(b.itemId)
  );
  let reversedCount = 0;
  for (const mv of orderedMovements) {
    const qtyBase = Math.abs(Number(mv.baseQtyDelta) || 0);
    if (qtyBase <= 0.0001) continue;
    await consumeStockLayersOutTx(tx, {
      itemId: mv.itemId,
      warehouseId: mv.warehouseId,
      enteredQty: qtyBase,
      enteredUnitId: mv.enteredUnitId,
      factorToBase: 1,
      qtyBase,
      movementType: "ADJUSTMENT_OUT",
      referenceType: "BILL_VOID",
      referenceId: params.billId,
      notes: params.reason || `عكس توريد مخزون عند إلغاء فاتورة المشتريات ${params.billId}`,
      createdById: params.createdById,
      postGl: false,
    });
    reversedCount += 1;
  }
  return { reversedCount };
}
