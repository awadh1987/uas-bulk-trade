import crypto from "node:crypto";
import type { Prisma } from "@prisma/client";
import { parseAccountingSettings } from "@/lib/accountingSettings";
import { assertCommercialPostingDateOpenTx } from "@/lib/accounting/periodEngine";
import {
  checkNegativeStockPolicy,
  computeWeightedAverageCost,
  parseFlexibleDateToYmd,
  sortLotsForFefoPick,
} from "@/lib/multiUnitInventoryEngine";
import { dAdd, dDiv, dMul, dSub, round2Decimal, round4Decimal, toDecimalNumber } from "@/lib/decimalMath";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import { postJournalEntry, recordAuditDiffTx } from "@/lib/accounting/ledgerService";
import { isPostgresRuntime } from "@/lib/tenant/tenantDbManager";
import { isSqliteRuntime } from "@/lib/sqliteBootstrap";

export interface StockBucketActor {
  userId?: string | null;
  userRole: string;
  userDisplay: string;
}

export interface StockBucketState {
  tenantSlug: string;
  itemId: string;
  warehouseId: string;
  variantId?: string | null;
  onHandBaseQty: number;
  reservedBaseQty: number;
  outboundStagedBaseQty: number;
  availableBaseQty: number;
  avgUnitCostBase: number;
  totalCost?: number;
  unitCostOutBase?: number;
}

export function computeAvailableBaseQty(
  onHandBaseQty: number,
  reservedBaseQty: number,
  outboundStagedBaseQty: number
): number {
  const locked = dAdd(Math.max(0, reservedBaseQty), Math.max(0, outboundStagedBaseQty), 4);
  return dSub(round4Decimal(onHandBaseQty), locked, 4);
}

/**
 * Acquires a PostgreSQL row-level `FOR UPDATE` lock on the `(itemId, warehouseId)` StockBalance row
 * to prevent concurrent lost updates / overselling under READ COMMITTED isolation.
 */
async function lockStockBalanceRowTx(
  tx: Prisma.TransactionClient,
  itemId: string,
  warehouseId: string,
  tenantSlug?: string
): Promise<void> {
  if (isSqliteRuntime() || !isPostgresRuntime()) return;
  try {
    if (typeof tx.$executeRawUnsafe === "function") {
      await tx.$executeRawUnsafe(
        `INSERT INTO "StockBalance" ("id", "tenantSlug", "itemId", "warehouseId", "qtyOnHandBase", "onHandBaseQty", "reservedBaseQty", "outboundStagedBaseQty", "availableBaseQty", "avgUnitCostBase", "updatedAt")
         VALUES ($1, $2, $3, $4, 0, 0, 0, 0, 0, 0, NOW())
         ON CONFLICT ("itemId", "warehouseId") DO NOTHING`,
        crypto.randomUUID(),
        tenantSlug || "default",
        itemId,
        warehouseId
      );
    }
    if (typeof tx.$queryRawUnsafe === "function") {
      await tx.$queryRawUnsafe(
        `SELECT "id" FROM "StockBalance" WHERE "itemId" = $1 AND "warehouseId" = $2 FOR UPDATE`,
        itemId,
        warehouseId
      );
    } else {
      await tx.$queryRaw`
        SELECT id FROM "StockBalance"
        WHERE "itemId" = ${itemId} AND "warehouseId" = ${warehouseId}
        FOR UPDATE
      `;
    }
  } catch {
    // Non-PostgreSQL or mock transaction clients may not support raw FOR UPDATE
  }
}

export async function lockVariantStockBalanceTx(
  tx: Prisma.TransactionClient,
  params: { tenantSlug: string; itemId: string; variantId: string; warehouseId: string }
): Promise<void> {
  if (isSqliteRuntime() || !isPostgresRuntime()) return;
  try {
    if (typeof tx.$executeRawUnsafe === "function") {
      await tx.$executeRawUnsafe(
        `INSERT INTO "VariantStockBalance" ("id", "tenantSlug", "itemId", "variantId", "warehouseId", "onHandBaseQty", "reservedBaseQty", "outboundStagedBaseQty", "availableBaseQty", "avgUnitCostBase", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, 0, 0, 0, 0, 0, NOW())
         ON CONFLICT ("variantId", "warehouseId") DO NOTHING`,
        crypto.randomUUID(),
        params.tenantSlug || "default",
        params.itemId,
        params.variantId,
        params.warehouseId
      );
    }
    if (typeof tx.$queryRawUnsafe === "function") {
      await tx.$queryRawUnsafe(
        `SELECT "id" FROM "VariantStockBalance" WHERE "variantId" = $1 AND "warehouseId" = $2 FOR UPDATE`,
        params.variantId,
        params.warehouseId
      );
    }
  } catch {
    // Non-PostgreSQL or mock transaction clients may not support raw FOR UPDATE
  }
}

/**
 * Ensures an item's StockBalance row exists, is row-locked (FOR UPDATE on PostgreSQL),
 * and has consistent `onHandBaseQty`, `qtyOnHandBase`, and `availableBaseQty`.
 */
async function ensureStockBalanceTx(
  tx: Prisma.TransactionClient,
  tenantSlug: string,
  itemId: string,
  warehouseId: string
) {
  await lockStockBalanceRowTx(tx, itemId, warehouseId, tenantSlug);
  let existing = await tx.stockBalance.findUnique({
    where: { itemId_warehouseId: { itemId, warehouseId } },
  });
  if (!existing) {
    try {
      existing = await tx.stockBalance.create({
        data: {
          tenantSlug,
          itemId,
          warehouseId,
          qtyOnHandBase: 0,
          onHandBaseQty: 0,
          reservedBaseQty: 0,
          outboundStagedBaseQty: 0,
          availableBaseQty: 0,
          avgUnitCostBase: 0,
        },
      });
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      if (code !== "P2002") throw err;
    }
    await lockStockBalanceRowTx(tx, itemId, warehouseId, tenantSlug);
    existing = await tx.stockBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId } },
    });
  }

  const legacyOnHand = toDecimalNumber(existing.qtyOnHandBase, 0);
  const phase2OnHand = toDecimalNumber(existing.onHandBaseQty, 0);
  const syncedOnHand = phase2OnHand === 0 && legacyOnHand !== 0 ? legacyOnHand : phase2OnHand;
  const reserved = Math.max(0, toDecimalNumber(existing.reservedBaseQty, 0));
  const staged = Math.max(0, toDecimalNumber(existing.outboundStagedBaseQty, 0));
  const available = computeAvailableBaseQty(syncedOnHand, reserved, staged);
  return {
    row: existing,
    onHand: round4Decimal(syncedOnHand),
    reserved: round4Decimal(reserved),
    staged: round4Decimal(staged),
    available,
    avgCost: Math.max(0, toDecimalNumber(existing.avgUnitCostBase, 0)),
  };
}

/**
 * Computes active Accounts Receivable + confirmed pending order exposure for credit-limit enforcement.
 */
export async function computeCustomerCreditExposureTx(
  tx: Prisma.TransactionClient,
  params: { tenantSlug: string; customerId: string }
): Promise<{ creditLimit: number; openInvoicesDue: number; pendingOrdersExposure: number; totalExposure: number; remainingCredit: number | null }> {
  if (!isSqliteRuntime() && isPostgresRuntime() && typeof tx.$queryRawUnsafe === "function") {
    try {
      await tx.$queryRawUnsafe(
        `SELECT "id" FROM "Customer" WHERE "id" = $1 FOR UPDATE`,
        params.customerId
      );
    } catch {
      // Non-PostgreSQL or mock transaction clients may not support raw FOR UPDATE
    }
  }
  const customer = await tx.customer.findFirst({
    where: { id: params.customerId, tenantSlug: params.tenantSlug },
  });
  if (!customer) {
    throw new Error(`CUSTOMER_NOT_FOUND: العميل غير موجود ضمن نطاق المنشأة (${params.customerId}).`);
  }

  const creditLimit = Math.max(0, toDecimalNumber(customer.creditLimit, 0));
  const invoices = await tx.salesInvoice.findMany({
    where: {
      tenantSlug: params.tenantSlug,
      customerId: customer.id,
      status: { in: ["POSTED", "PARTIALLY_PAID"] },
    },
    select: { invoiceType: true, balanceDue: true },
  });

  let openInvoicesDue = 0;
  for (const inv of invoices) {
    const due = toDecimalNumber(inv.balanceDue, 0);
    if (String(inv.invoiceType || "INVOICE").toUpperCase() === "CREDIT_NOTE") {
      openInvoicesDue = dSub(openInvoicesDue, Math.abs(due), 2);
    } else {
      openInvoicesDue = dAdd(openInvoicesDue, Math.max(0, due), 2);
    }
  }
  openInvoicesDue = Math.max(0, openInvoicesDue);

  const openRequests = await tx.clientGoodsRequest.findMany({
    where: {
      tenantSlug: params.tenantSlug,
      customerId: customer.id,
      linkedInvoiceId: null,
      status: { in: ["CONFIRMED", "READY_FOR_PICKUP", "OUTBOUND_PICKING", "PACKED_STAGED"] },
    },
    select: { totalConfirmed: true, creditPaidPlanned: true },
  });

  let pendingOrdersExposure = 0;
  for (const r of openRequests) {
    const netPending = Math.max(
      0,
      dSub(toDecimalNumber(r.totalConfirmed, 0), toDecimalNumber(r.creditPaidPlanned, 0), 2)
    );
    pendingOrdersExposure = dAdd(pendingOrdersExposure, netPending, 2);
  }

  const totalExposure = dAdd(openInvoicesDue, pendingOrdersExposure, 2);
  const remainingCredit = creditLimit > 0 ? dSub(creditLimit, totalExposure, 2) : null;

  return {
    creditLimit,
    openInvoicesDue,
    pendingOrdersExposure,
    totalExposure,
    remainingCredit,
  };
}

/**
 * Enforces commercial period lock, ATP stock availability, and optional customer credit limit atomically.
 */
export async function assertCommercialStockAndCreditGuardsTx(
  tx: Prisma.TransactionClient,
  params: {
    tenantSlug: string;
    itemId: string;
    warehouseId: string;
    variantId?: string | null;
    requiredBaseQty: number;
    postingDate?: Date | string;
    customerId?: string | null;
    additionalCreditAmount?: number;
    allowNegativeStockOverride?: boolean;
    skipPeriodLockCheck?: boolean;
  }
): Promise<void> {
  if (!params.skipPeriodLockCheck) {
    await assertCommercialPostingDateOpenTx(tx, params.postingDate || new Date());
  }

  const required = Math.max(0, round4Decimal(params.requiredBaseQty));
  if (required > 0) {
    const settingsRow = await tx.systemSettings.findUnique({ where: { id: "default" } });
    const settings = parseAccountingSettings(settingsRow);
    const bal = await ensureStockBalanceTx(tx, params.tenantSlug, params.itemId, params.warehouseId);

    let effectiveAvail = bal.available;
    if (params.variantId) {
      await lockVariantStockBalanceTx(tx, {
        tenantSlug: params.tenantSlug,
        itemId: params.itemId,
        variantId: params.variantId,
        warehouseId: params.warehouseId,
      });
      const varBal = await tx.variantStockBalance.findUnique({
        where: { variantId_warehouseId: { variantId: params.variantId, warehouseId: params.warehouseId } },
      });
      effectiveAvail = varBal ? round4Decimal(varBal.availableBaseQty) : 0;
    }

    if (!params.allowNegativeStockOverride && settings.negativeStockPolicy === "BLOCK") {
      if (dSub(effectiveAvail, required, 4) < -1e-6) {
        throw new Error(
          `INSUFFICIENT_AVAILABLE_STOCK: المتاح للحجز/الصرف (${effectiveAvail}) أقل من المطلوب (${required}).`
        );
      }
    }
  }

  if (params.customerId) {
    const addCredit = Math.max(0, toDecimalNumber(params.additionalCreditAmount, 0));
    const exposure = await computeCustomerCreditExposureTx(tx, {
      tenantSlug: params.tenantSlug,
      customerId: params.customerId,
    });
    if (exposure.creditLimit > 0 && addCredit > 0) {
      const projected = dAdd(exposure.totalExposure, addCredit, 2);
      if (dSub(projected, exposure.creditLimit, 2) > 0.005) {
        throw new Error(
          `CREDIT_LIMIT_EXCEEDED: إجمالي الانكشاف الائتماني (${projected}) يتجاوز سقف العميل (${exposure.creditLimit}).`
        );
      }
    }
  }
}

async function applyVariantDeltaTx(
  tx: Prisma.TransactionClient,
  params: {
    tenantSlug: string;
    itemId: string;
    variantId?: string | null;
    warehouseId: string;
    onHandDelta?: number;
    reservedDelta?: number;
    stagedDelta?: number;
    newAvgCostBase?: number;
  }
) {
  if (!params.variantId) return;
  await lockVariantStockBalanceTx(tx, {
    tenantSlug: params.tenantSlug,
    itemId: params.itemId,
    variantId: params.variantId,
    warehouseId: params.warehouseId,
  });
  const existing = await tx.variantStockBalance.findUnique({
    where: { variantId_warehouseId: { variantId: params.variantId, warehouseId: params.warehouseId } },
  });
  const curOnHand = existing ? toDecimalNumber(existing.onHandBaseQty, 0) : 0;
  const curRes = existing ? toDecimalNumber(existing.reservedBaseQty, 0) : 0;
  const curStaged = existing ? toDecimalNumber(existing.outboundStagedBaseQty, 0) : 0;

  const nextOnHand = round4Decimal(dAdd(curOnHand, params.onHandDelta || 0, 4));
  const nextRes = Math.max(0, round4Decimal(dAdd(curRes, params.reservedDelta || 0, 4)));
  const nextStaged = Math.max(0, round4Decimal(dAdd(curStaged, params.stagedDelta || 0, 4)));
  const nextAvail = computeAvailableBaseQty(nextOnHand, nextRes, nextStaged);

  await tx.variantStockBalance.upsert({
    where: { variantId_warehouseId: { variantId: params.variantId, warehouseId: params.warehouseId } },
    update: {
      tenantSlug: params.tenantSlug,
      onHandBaseQty: nextOnHand,
      reservedBaseQty: nextRes,
      outboundStagedBaseQty: nextStaged,
      availableBaseQty: nextAvail,
      ...(params.newAvgCostBase !== undefined ? { avgUnitCostBase: params.newAvgCostBase } : {}),
    },
    create: {
      tenantSlug: params.tenantSlug,
      itemId: params.itemId,
      variantId: params.variantId,
      warehouseId: params.warehouseId,
      onHandBaseQty: nextOnHand,
      reservedBaseQty: nextRes,
      outboundStagedBaseQty: nextStaged,
      availableBaseQty: nextAvail,
      avgUnitCostBase: params.newAvgCostBase ?? 0,
    },
  });
}

/**
 * Receives physical stock into `onHandBaseQty` + recalculates WAC + increases `availableBaseQty`.
 */
export async function receiveStockBucketTx(
  tx: Prisma.TransactionClient,
  params: {
    tenantSlug: string;
    itemId: string;
    warehouseId: string;
    variantId?: string | null;
    qtyBase: number;
    unitCostBase?: number;
    movementType?: "PURCHASE_IN" | "ADJUSTMENT_IN" | "OPENING";
    referenceType?: string;
    referenceId?: string;
    notes?: string;
    postingDate?: Date | string;
    whZone?: string | null;
    zoneLocation?: string | null;
    zoneBin?: string | null;
    batchCode?: string | null;
    expiresAt?: string | null;
    shipmentRef?: string | null;
    deliveryNoteRef?: string | null;
    orderedQty?: number | null;
    receivedQty?: number | null;
    qtyVariance?: number | null;
    skipLotCreation?: boolean;
    actor: StockBucketActor;
  }
): Promise<StockBucketState> {
  await assertCommercialPostingDateOpenTx(tx, params.postingDate || new Date());
  const qtyBase = round4Decimal(params.qtyBase);
  if (qtyBase <= 0) {
    throw new Error("INVALID_QTY_BASE: الكمية المستلمة يجب أن تكون أكبر من الصفر.");
  }

  const item = await tx.inventoryItem.findUniqueOrThrow({ where: { id: params.itemId } });
  if (item.tenantSlug && item.tenantSlug !== params.tenantSlug) {
    throw new Error("TENANT_SCOPE_MISMATCH: الصنف لا ينتمي إلى نطاق المنشأة الحالي.");
  }

  const bal = await ensureStockBalanceTx(tx, params.tenantSlug, item.id, params.warehouseId);
  const inCost =
    params.unitCostBase !== undefined && params.unitCostBase >= 0
      ? round4Decimal(params.unitCostBase)
      : bal.avgCost || round4Decimal(item.purchasePrice);

  const wac = computeWeightedAverageCost({
    prevQtyBase: bal.onHand,
    prevAvgCostBase: bal.avgCost,
    incomingQtyBase: qtyBase,
    incomingUnitCostBase: inCost,
  });

  const resolvedZone = params.whZone?.trim() || bal.row.whZone || item.whZone || null;
  const resolvedLocation = params.zoneLocation?.trim() || bal.row.zoneLocation || item.zoneLocation || null;
  const resolvedBin = params.zoneBin?.trim() || bal.row.zoneBin || item.zoneBin || null;
  const resolvedExpiresAt =
    parseFlexibleDateToYmd(params.expiresAt, { endOfMonthForMonthOnly: true }) || item.expiryDate || null;
  const resolvedVariance =
    params.qtyVariance !== undefined && params.qtyVariance !== null
      ? round4Decimal(params.qtyVariance)
      : params.orderedQty !== undefined && params.orderedQty !== null && params.receivedQty !== undefined && params.receivedQty !== null
        ? round4Decimal(params.receivedQty - params.orderedQty)
        : null;

  const nextAvailable = computeAvailableBaseQty(wac.newQtyBase, bal.reserved, bal.staged);
  const updated = await tx.stockBalance.update({
    where: { id: bal.row.id },
    data: {
      tenantSlug: params.tenantSlug,
      qtyOnHandBase: wac.newQtyBase,
      onHandBaseQty: wac.newQtyBase,
      availableBaseQty: nextAvailable,
      avgUnitCostBase: wac.newAvgCostBase,
      ...(resolvedZone ? { whZone: resolvedZone } : {}),
      ...(resolvedLocation ? { zoneLocation: resolvedLocation } : {}),
      ...(resolvedBin ? { zoneBin: resolvedBin } : {}),
    },
  });

  await applyVariantDeltaTx(tx, {
    tenantSlug: params.tenantSlug,
    itemId: item.id,
    variantId: params.variantId,
    warehouseId: params.warehouseId,
    onHandDelta: qtyBase,
    newAvgCostBase: wac.newAvgCostBase,
  });

  if (!params.skipLotCreation) {
    await tx.inventoryLot.create({
      data: {
        lotNumber: `LOT-${crypto.randomBytes(4).toString("hex").toUpperCase()}`,
        itemId: item.id,
        warehouseId: params.warehouseId,
        grade: item.grade || item.nameAr,
        initialQuantity: qtyBase,
        currentQuantity: qtyBase,
        unitCost: inCost,
        receivedDate: params.postingDate ? new Date(params.postingDate) : new Date(),
        batchCode: params.batchCode?.trim() || null,
        expiresAt: resolvedExpiresAt,
        whZone: resolvedZone,
        zoneLocation: resolvedLocation,
        zoneBin: resolvedBin,
        shipmentRef: params.shipmentRef?.trim() || null,
      },
    });
  }

  await tx.stockMovement.create({
    data: {
      itemId: item.id,
      warehouseId: params.warehouseId,
      movementType: params.movementType || "ADJUSTMENT_IN",
      enteredQty: qtyBase,
      enteredUnitId: item.baseUnitId,
      factorToBase: 1,
      baseQtyDelta: qtyBase,
      unitCostBase: inCost,
      referenceType: params.referenceType || "CONTROL_PANEL",
      referenceId: params.referenceId || null,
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
      notes: params.notes || `استلام / توريد مخزني (+${qtyBase})`,
    },
  });

  await appendAuditLogTx(tx, {
    ...params.actor,
    actionType: "توريد / زيادة رصيد مخزني",
    entityReference: `Item:${item.sku}`,
    details: `+${qtyBase} وحدة أساسية إلى مستودع ${params.warehouseId} -> المتاح ${nextAvailable}`,
  });

  return {
    tenantSlug: params.tenantSlug,
    itemId: item.id,
    warehouseId: params.warehouseId,
    variantId: params.variantId ?? null,
    onHandBaseQty: toDecimalNumber(updated.onHandBaseQty),
    reservedBaseQty: toDecimalNumber(updated.reservedBaseQty),
    outboundStagedBaseQty: toDecimalNumber(updated.outboundStagedBaseQty),
    availableBaseQty: toDecimalNumber(updated.availableBaseQty),
    avgUnitCostBase: toDecimalNumber(updated.avgUnitCostBase),
  };
}

/**
 * Reserves `qtyBase` inside `reservedBaseQty` (decreases `availableBaseQty`, keeps `onHandBaseQty` unchanged).
 */
export async function reserveStockBucketTx(
  tx: Prisma.TransactionClient,
  params: {
    tenantSlug: string;
    itemId: string;
    warehouseId: string;
    variantId?: string | null;
    qtyBase: number;
    customerId?: string | null;
    additionalCreditAmount?: number;
    postingDate?: Date | string;
    referenceId?: string | null;
    skipPeriodLockCheck?: boolean;
    actor: StockBucketActor;
  }
): Promise<StockBucketState> {
  const qtyBase = round4Decimal(params.qtyBase);
  if (qtyBase <= 0) {
    throw new Error("INVALID_QTY_BASE: كمية الحجز يجب أن تكون أكبر من الصفر.");
  }

  await assertCommercialStockAndCreditGuardsTx(tx, {
    tenantSlug: params.tenantSlug,
    itemId: params.itemId,
    warehouseId: params.warehouseId,
    variantId: params.variantId,
    requiredBaseQty: qtyBase,
    customerId: params.customerId,
    additionalCreditAmount: params.additionalCreditAmount,
    postingDate: params.postingDate,
    skipPeriodLockCheck: params.skipPeriodLockCheck,
  });

  const item = await tx.inventoryItem.findUniqueOrThrow({ where: { id: params.itemId } });
  const bal = await ensureStockBalanceTx(tx, params.tenantSlug, item.id, params.warehouseId);
  const nextReserved = dAdd(bal.reserved, qtyBase, 4);
  const nextAvailable = computeAvailableBaseQty(bal.onHand, nextReserved, bal.staged);

  const reserveGuard = await tx.stockBalance.updateMany({
    where: {
      id: bal.row.id,
      onHandBaseQty: bal.row.onHandBaseQty,
      reservedBaseQty: bal.row.reservedBaseQty,
      outboundStagedBaseQty: bal.row.outboundStagedBaseQty,
    },
    data: {
      reservedBaseQty: nextReserved,
      availableBaseQty: nextAvailable,
    },
  });
  if (reserveGuard.count !== 1) {
    throw new Error("STOCK_CONCURRENCY_CONFLICT: تغيّر رصيد المخزون بالتزامن أثناء الحجز — يرجى إعادة المحاولة.");
  }
  const updated = await tx.stockBalance.findUniqueOrThrow({ where: { id: bal.row.id } });

  await applyVariantDeltaTx(tx, {
    tenantSlug: params.tenantSlug,
    itemId: item.id,
    variantId: params.variantId,
    warehouseId: params.warehouseId,
    reservedDelta: qtyBase,
  });

  await recordAuditDiffTx(tx, {
    userId: params.actor.userId,
    action: "UPDATE",
    entity: "StockBalance",
    entityId: bal.row.id,
    before: { reservedBaseQty: bal.reserved, availableBaseQty: bal.available },
    after: { reservedBaseQty: nextReserved, availableBaseQty: nextAvailable },
    note: `حجز كمية ${qtyBase} (${params.referenceId || item.sku})`,
  });

  return {
    tenantSlug: params.tenantSlug,
    itemId: item.id,
    warehouseId: params.warehouseId,
    variantId: params.variantId ?? null,
    onHandBaseQty: toDecimalNumber(updated.onHandBaseQty),
    reservedBaseQty: toDecimalNumber(updated.reservedBaseQty),
    outboundStagedBaseQty: toDecimalNumber(updated.outboundStagedBaseQty),
    availableBaseQty: toDecimalNumber(updated.availableBaseQty),
    avgUnitCostBase: toDecimalNumber(updated.avgUnitCostBase),
  };
}

/**
 * Releases previously reserved `qtyBase` back into `availableBaseQty`.
 */
export async function releaseReservationBucketTx(
  tx: Prisma.TransactionClient,
  params: {
    tenantSlug: string;
    itemId: string;
    warehouseId: string;
    variantId?: string | null;
    qtyBase: number;
    postingDate?: Date | string;
    referenceId?: string | null;
    skipPeriodLockCheck?: boolean;
    actor: StockBucketActor;
  }
): Promise<StockBucketState> {
  if (!params.skipPeriodLockCheck) {
    await assertCommercialPostingDateOpenTx(tx, params.postingDate || new Date());
  }
  const qtyBase = round4Decimal(params.qtyBase);
  if (qtyBase <= 0) {
    throw new Error("INVALID_QTY_BASE: كمية فك الحجز يجب أن تكون أكبر من الصفر.");
  }

  const item = await tx.inventoryItem.findUniqueOrThrow({ where: { id: params.itemId } });
  const bal = await ensureStockBalanceTx(tx, params.tenantSlug, item.id, params.warehouseId);
  const releaseQty = Math.min(bal.reserved, qtyBase);
  const nextReserved = dSub(bal.reserved, releaseQty, 4);
  const nextAvailable = computeAvailableBaseQty(bal.onHand, nextReserved, bal.staged);

  const updated = await tx.stockBalance.update({
    where: { id: bal.row.id },
    data: {
      reservedBaseQty: nextReserved,
      availableBaseQty: nextAvailable,
    },
  });

  await applyVariantDeltaTx(tx, {
    tenantSlug: params.tenantSlug,
    itemId: item.id,
    variantId: params.variantId,
    warehouseId: params.warehouseId,
    reservedDelta: -releaseQty,
  });

  await appendAuditLogTx(tx, {
    ...params.actor,
    actionType: "فك حجز رصيد مخزني",
    entityReference: `Item:${item.sku}`,
    details: `فك حجز ${releaseQty} وحدة (${params.referenceId || item.sku}) -> المتاح ${nextAvailable}`,
  });

  return {
    tenantSlug: params.tenantSlug,
    itemId: item.id,
    warehouseId: params.warehouseId,
    variantId: params.variantId ?? null,
    onHandBaseQty: toDecimalNumber(updated.onHandBaseQty),
    reservedBaseQty: toDecimalNumber(updated.reservedBaseQty),
    outboundStagedBaseQty: toDecimalNumber(updated.outboundStagedBaseQty),
    availableBaseQty: toDecimalNumber(updated.availableBaseQty),
    avgUnitCostBase: toDecimalNumber(updated.avgUnitCostBase),
  };
}

/**
 * Transitions picked/packed stock from `reservedBaseQty` (or `availableBaseQty` when unreserved) to `outboundStagedBaseQty`.
 */
export async function stageOutboundBucketTx(
  tx: Prisma.TransactionClient,
  params: {
    tenantSlug: string;
    itemId: string;
    warehouseId: string;
    variantId?: string | null;
    qtyBase: number;
    fromUnreserved?: boolean;
    postingDate?: Date | string;
    referenceId?: string | null;
    skipPeriodLockCheck?: boolean;
    actor: StockBucketActor;
  }
): Promise<StockBucketState> {
  if (!params.skipPeriodLockCheck) {
    await assertCommercialPostingDateOpenTx(tx, params.postingDate || new Date());
  }
  const qtyBase = round4Decimal(params.qtyBase);
  if (qtyBase <= 0) {
    throw new Error("INVALID_QTY_BASE: الكمية المرحلة للصرف يجب أن تكون أكبر من الصفر.");
  }

  const bal = await ensureStockBalanceTx(tx, params.tenantSlug, params.itemId, params.warehouseId);
  let nextReserved = bal.reserved;
  let reservedDelta = 0;

  if (params.fromUnreserved) {
    await assertCommercialStockAndCreditGuardsTx(tx, {
      tenantSlug: params.tenantSlug,
      itemId: params.itemId,
      warehouseId: params.warehouseId,
      variantId: params.variantId,
      requiredBaseQty: qtyBase,
      postingDate: params.postingDate,
    });
  } else {
    if (dSub(bal.reserved, qtyBase, 4) < -1e-6) {
      throw new Error(
        `INSUFFICIENT_RESERVED_STOCK: الكمية المحجوزة (${bal.reserved}) أقل من كمية التحضير للصرف (${qtyBase}).`
      );
    }
    nextReserved = dSub(bal.reserved, qtyBase, 4);
    reservedDelta = -qtyBase;
  }

  const nextStaged = dAdd(bal.staged, qtyBase, 4);
  const nextAvailable = computeAvailableBaseQty(bal.onHand, nextReserved, nextStaged);

  const stageGuard = await tx.stockBalance.updateMany({
    where: {
      id: bal.row.id,
      onHandBaseQty: bal.row.onHandBaseQty,
      reservedBaseQty: bal.row.reservedBaseQty,
      outboundStagedBaseQty: bal.row.outboundStagedBaseQty,
    },
    data: {
      reservedBaseQty: nextReserved,
      outboundStagedBaseQty: nextStaged,
      availableBaseQty: nextAvailable,
    },
  });
  if (stageGuard.count !== 1) {
    throw new Error("STOCK_CONCURRENCY_CONFLICT: تغيّر رصيد المخزون بالتزامن أثناء التجهيز — يرجى إعادة المحاولة.");
  }
  const updated = await tx.stockBalance.findUniqueOrThrow({ where: { id: bal.row.id } });

  await applyVariantDeltaTx(tx, {
    tenantSlug: params.tenantSlug,
    itemId: params.itemId,
    variantId: params.variantId,
    warehouseId: params.warehouseId,
    reservedDelta,
    stagedDelta: qtyBase,
  });

  await appendAuditLogTx(tx, {
    ...params.actor,
    actionType: "تجهيز وتجميع بضاعة للصرف",
    entityReference: `Stock:${params.itemId}`,
    details: `ترحيل ${qtyBase} وحدة إلى التجهيز (outboundStaged=${nextStaged}, available=${nextAvailable})`,
  });

  return {
    tenantSlug: params.tenantSlug,
    itemId: params.itemId,
    warehouseId: params.warehouseId,
    variantId: params.variantId ?? null,
    onHandBaseQty: toDecimalNumber(updated.onHandBaseQty),
    reservedBaseQty: toDecimalNumber(updated.reservedBaseQty),
    outboundStagedBaseQty: toDecimalNumber(updated.outboundStagedBaseQty),
    availableBaseQty: toDecimalNumber(updated.availableBaseQty),
    avgUnitCostBase: toDecimalNumber(updated.avgUnitCostBase),
  };
}

/**
 * Commits physical outbound dispatch handoff: deducts from both `outboundStagedBaseQty` and `onHandBaseQty`.
 */
export async function commitOutboundDispatchBucketTx(
  tx: Prisma.TransactionClient,
  params: {
    tenantSlug: string;
    itemId: string;
    warehouseId: string;
    variantId?: string | null;
    qtyBase: number;
    postingDate?: Date | string;
    referenceType?: string;
    referenceId?: string | null;
    notes?: string;
    actor: StockBucketActor;
  }
): Promise<StockBucketState> {
  await assertCommercialPostingDateOpenTx(tx, params.postingDate || new Date());
  const qtyBase = round4Decimal(params.qtyBase);
  if (qtyBase <= 0) {
    throw new Error("INVALID_QTY_BASE: الكمية المنصرفة يجب أن تكون أكبر من الصفر.");
  }

  const item = await tx.inventoryItem.findUniqueOrThrow({ where: { id: params.itemId } });
  const bal = await ensureStockBalanceTx(tx, params.tenantSlug, item.id, params.warehouseId);

  if (dSub(bal.staged, qtyBase, 4) < -1e-6) {
    throw new Error(
      `INSUFFICIENT_STAGED_STOCK: الكمية المجهزة للصرف (${bal.staged}) أقل من كمية التسليم (${qtyBase}).`
    );
  }
  if (dSub(bal.onHand, qtyBase, 4) < -1e-6) {
    throw new Error(
      `INSUFFICIENT_ON_HAND_STOCK: الرصيد الفعلي (${bal.onHand}) أقل من كمية التسليم (${qtyBase}).`
    );
  }

  const nextStaged = dSub(bal.staged, qtyBase, 4);
  const nextOnHand = dSub(bal.onHand, qtyBase, 4);
  const nextAvailable = computeAvailableBaseQty(nextOnHand, bal.reserved, nextStaged);

  const commitGuard = await tx.stockBalance.updateMany({
    where: {
      id: bal.row.id,
      onHandBaseQty: bal.row.onHandBaseQty,
      reservedBaseQty: bal.row.reservedBaseQty,
      outboundStagedBaseQty: bal.row.outboundStagedBaseQty,
    },
    data: {
      qtyOnHandBase: nextOnHand,
      onHandBaseQty: nextOnHand,
      outboundStagedBaseQty: nextStaged,
      availableBaseQty: nextAvailable,
    },
  });
  if (commitGuard.count !== 1) {
    throw new Error("STOCK_CONCURRENCY_CONFLICT: تغيّر رصيد المخزون بالتزامن أثناء الصرف — يرجى إعادة المحاولة.");
  }
  const updated = await tx.stockBalance.findUniqueOrThrow({ where: { id: bal.row.id } });

  await applyVariantDeltaTx(tx, {
    tenantSlug: params.tenantSlug,
    itemId: item.id,
    variantId: params.variantId,
    warehouseId: params.warehouseId,
    onHandDelta: -qtyBase,
    stagedDelta: -qtyBase,
  });

  const settingsRow = await tx.systemSettings.findUnique({ where: { id: "default" } });
  const settings = parseAccountingSettings(settingsRow);

  // Deplete open inventory lots via FEFO (earliest expiresAt first) then FIFO & track exact FIFO cost
  const rawLots = await tx.inventoryLot.findMany({
    where: {
      itemId: item.id,
      warehouseId: params.warehouseId,
      currentQuantity: { gt: 0 },
    },
    orderBy: [{ receivedDate: "asc" }, { createdAt: "asc" }],
  });
  const fefoLots = sortLotsForFefoPick(rawLots);
  const firstPickedLot = fefoLots[0] ?? null;
  let lotRem = qtyBase;
  let fifoTotalCost = 0;
  for (const lot of fefoLots) {
    if (lotRem <= 0.0001) break;
    const lotAvail = toDecimalNumber(lot.currentQuantity, 0);
    const take = Math.min(lotRem, lotAvail);
    lotRem = dSub(lotRem, take, 4);
    const lotCost = toDecimalNumber(lot.unitCost, bal.avgCost);
    fifoTotalCost = dAdd(fifoTotalCost, dMul(take, lotCost, 4), 4);
    await tx.inventoryLot.update({
      where: { id: lot.id },
      data: { currentQuantity: round4Decimal(dSub(lotAvail, take, 4)) },
    });
  }
  if (lotRem > 0.0001) {
    fifoTotalCost = dAdd(fifoTotalCost, dMul(lotRem, bal.avgCost, 4), 4);
  }

  const totalCost =
    settings.costingMethod === "FIFO" && fefoLots.length > 0
      ? round4Decimal(fifoTotalCost)
      : round4Decimal(dMul(qtyBase, bal.avgCost, 4));
  const unitCostOutBase = qtyBase > 0 ? round4Decimal(dDiv(totalCost, qtyBase, 4)) : bal.avgCost;

  await tx.stockMovement.create({
    data: {
      itemId: item.id,
      warehouseId: params.warehouseId,
      movementType: "SALE_OUT",
      enteredQty: qtyBase,
      enteredUnitId: item.baseUnitId,
      factorToBase: 1,
      baseQtyDelta: -qtyBase,
      unitCostBase: unitCostOutBase,
      referenceType: params.referenceType || "DISPATCH",
      referenceId: params.referenceId || null,
      batchCode: firstPickedLot?.batchCode || firstPickedLot?.lotNumber || null,
      expiresAt: firstPickedLot?.expiresAt || null,
      whZone: firstPickedLot?.whZone || bal.row.whZone || item.whZone || null,
      zoneLocation: firstPickedLot?.zoneLocation || bal.row.zoneLocation || item.zoneLocation || null,
      zoneBin: firstPickedLot?.zoneBin || bal.row.zoneBin || item.zoneBin || null,
      notes: params.notes || `صرف شحنة ومغادرة المستودع (-${qtyBase})`,
    },
  });

  await appendAuditLogTx(tx, {
    ...params.actor,
    actionType: "تأكيد صرف وتسليم مخزون",
    entityReference: `Item:${item.sku}`,
    details: `-${qtyBase} وحدة أساسية -> الفعلي ${nextOnHand}، المتاح ${nextAvailable}`,
  });

  return {
    tenantSlug: params.tenantSlug,
    itemId: item.id,
    warehouseId: params.warehouseId,
    variantId: params.variantId ?? null,
    onHandBaseQty: toDecimalNumber(updated.onHandBaseQty),
    reservedBaseQty: toDecimalNumber(updated.reservedBaseQty),
    outboundStagedBaseQty: toDecimalNumber(updated.outboundStagedBaseQty),
    availableBaseQty: toDecimalNumber(updated.availableBaseQty),
    avgUnitCostBase: toDecimalNumber(updated.avgUnitCostBase),
    totalCost,
    unitCostOutBase,
  };
}

/**
 * Adjusts physical `onHandBaseQty` by delta (`+` or `-`) while protecting locked `reserved + staged` buckets.
 */
export async function adjustStockBucketTx(
  tx: Prisma.TransactionClient,
  params: {
    tenantSlug: string;
    itemId: string;
    warehouseId: string;
    variantId?: string | null;
    deltaBaseQty: number;
    unitCostBase?: number;
    notes?: string;
    postingDate?: Date | string;
    whZone?: string | null;
    zoneLocation?: string | null;
    zoneBin?: string | null;
    batchCode?: string | null;
    expiresAt?: string | null;
    shipmentRef?: string | null;
    deliveryNoteRef?: string | null;
    orderedQty?: number | null;
    receivedQty?: number | null;
    qtyVariance?: number | null;
    actor: StockBucketActor;
  }
): Promise<StockBucketState> {
  await assertCommercialPostingDateOpenTx(tx, params.postingDate || new Date());
  const delta = round4Decimal(params.deltaBaseQty);
  if (delta === 0) {
    throw new Error("INVALID_ADJUSTMENT_DELTA: مقدار التسوية يجب أن يختلف عن الصفر.");
  }

  const item = await tx.inventoryItem.findUniqueOrThrow({ where: { id: params.itemId } });
  if (item.tenantSlug && item.tenantSlug !== params.tenantSlug) {
    throw new Error("TENANT_SCOPE_MISMATCH: الصنف لا ينتمي إلى نطاق المنشأة الحالي.");
  }

  if (delta > 0) {
    return receiveStockBucketTx(tx, {
      tenantSlug: params.tenantSlug,
      itemId: item.id,
      warehouseId: params.warehouseId,
      variantId: params.variantId,
      qtyBase: delta,
      unitCostBase: params.unitCostBase,
      movementType: "ADJUSTMENT_IN",
      referenceType: "ADJUSTMENT",
      notes: params.notes,
      postingDate: params.postingDate,
      actor: params.actor,
    });
  }

  const outQty = Math.abs(delta);
  const settingsRow = await tx.systemSettings.findUnique({ where: { id: "default" } });
  const settings = parseAccountingSettings(settingsRow);
  const bal = await ensureStockBalanceTx(tx, params.tenantSlug, item.id, params.warehouseId);

  const policyCheck = checkNegativeStockPolicy({
    currentQtyBase: bal.available,
    outgoingQtyBase: outQty,
    policy: settings.negativeStockPolicy,
  });
  if (!policyCheck.ok) {
    throw new Error(`INSUFFICIENT_AVAILABLE_STOCK: ${policyCheck.error}`);
  }

  const nextOnHand = dSub(bal.onHand, outQty, 4);
  const nextAvailable = computeAvailableBaseQty(nextOnHand, bal.reserved, bal.staged);

  const updated = await tx.stockBalance.update({
    where: { id: bal.row.id },
    data: {
      qtyOnHandBase: nextOnHand,
      onHandBaseQty: nextOnHand,
      availableBaseQty: nextAvailable,
    },
  });

  await applyVariantDeltaTx(tx, {
    tenantSlug: params.tenantSlug,
    itemId: item.id,
    variantId: params.variantId,
    warehouseId: params.warehouseId,
    onHandDelta: -outQty,
  });

  const adjRawLots = await tx.inventoryLot.findMany({
    where: {
      itemId: item.id,
      warehouseId: params.warehouseId,
      currentQuantity: { gt: 0 },
    },
    orderBy: [{ receivedDate: "asc" }, { createdAt: "asc" }],
  });
  let adjRem = outQty;
  for (const lot of sortLotsForFefoPick(adjRawLots)) {
    if (adjRem <= 0.0001) break;
    const avail = toDecimalNumber(lot.currentQuantity, 0);
    const take = Math.min(adjRem, avail);
    adjRem = dSub(adjRem, take, 4);
    await tx.inventoryLot.update({
      where: { id: lot.id },
      data: { currentQuantity: round4Decimal(dSub(avail, take, 4)) },
    });
  }

  await tx.stockMovement.create({
    data: {
      itemId: item.id,
      warehouseId: params.warehouseId,
      movementType: "ADJUSTMENT_OUT",
      enteredQty: outQty,
      enteredUnitId: item.baseUnitId,
      factorToBase: 1,
      baseQtyDelta: -outQty,
      unitCostBase: bal.avgCost,
      referenceType: "ADJUSTMENT",
      notes: params.notes || `تسوية عجز / تخفيض مخزون (-${outQty})`,
    },
  });

  await recordAuditDiffTx(tx, {
    userId: params.actor.userId,
    action: "UPDATE",
    entity: "StockBalance",
    entityId: bal.row.id,
    before: { onHandBaseQty: bal.onHand, availableBaseQty: bal.available },
    after: { onHandBaseQty: nextOnHand, availableBaseQty: nextAvailable },
    note: params.notes || `تسوية مخزون (-${outQty})`,
  });

  return {
    tenantSlug: params.tenantSlug,
    itemId: item.id,
    warehouseId: params.warehouseId,
    variantId: params.variantId ?? null,
    onHandBaseQty: toDecimalNumber(updated.onHandBaseQty),
    reservedBaseQty: toDecimalNumber(updated.reservedBaseQty),
    outboundStagedBaseQty: toDecimalNumber(updated.outboundStagedBaseQty),
    availableBaseQty: toDecimalNumber(updated.availableBaseQty),
    avgUnitCostBase: toDecimalNumber(updated.avgUnitCostBase),
  };
}

/**
 * Atomically transfers stock between warehouses while guarding `availableBaseQty` & period locks.
 */
export async function transferWarehouseStockBucketTx(
  tx: Prisma.TransactionClient,
  params: {
    tenantSlug: string;
    itemId: string;
    fromWarehouseId: string;
    toWarehouseId: string;
    variantId?: string | null;
    qtyBase: number;
    notes?: string;
    postingDate?: Date | string;
    actor: StockBucketActor;
  }
): Promise<{
  reclassificationJournalEntryId: string | null;
  source: StockBucketState;
  target: StockBucketState;
}> {
  if (params.fromWarehouseId === params.toWarehouseId) {
    throw new Error("SAME_WAREHOUSE_TRANSFER: لا يمكن التحويل إلى نفس المستودع.");
  }
  const qtyBase = round4Decimal(params.qtyBase);
  if (qtyBase <= 0) {
    throw new Error("INVALID_QTY_BASE: كمية التحويل يجب أن تكون أكبر من الصفر.");
  }

  await assertCommercialStockAndCreditGuardsTx(tx, {
    tenantSlug: params.tenantSlug,
    itemId: params.itemId,
    warehouseId: params.fromWarehouseId,
    variantId: params.variantId,
    requiredBaseQty: qtyBase,
    postingDate: params.postingDate,
  });

  const item = await tx.inventoryItem.findUniqueOrThrow({ where: { id: params.itemId } });
  const srcBal = await ensureStockBalanceTx(tx, params.tenantSlug, item.id, params.fromWarehouseId);
  const dstBal = await ensureStockBalanceTx(tx, params.tenantSlug, item.id, params.toWarehouseId);

  const srcNextOnHand = dSub(srcBal.onHand, qtyBase, 4);
  const srcNextAvail = computeAvailableBaseQty(srcNextOnHand, srcBal.reserved, srcBal.staged);
  const updatedSrc = await tx.stockBalance.update({
    where: { id: srcBal.row.id },
    data: {
      qtyOnHandBase: srcNextOnHand,
      onHandBaseQty: srcNextOnHand,
      availableBaseQty: srcNextAvail,
    },
  });

  const dstWac = computeWeightedAverageCost({
    prevQtyBase: dstBal.onHand,
    prevAvgCostBase: dstBal.avgCost,
    incomingQtyBase: qtyBase,
    incomingUnitCostBase: srcBal.avgCost,
  });
  const dstNextAvail = computeAvailableBaseQty(dstWac.newQtyBase, dstBal.reserved, dstBal.staged);
  const updatedDst = await tx.stockBalance.update({
    where: { id: dstBal.row.id },
    data: {
      qtyOnHandBase: dstWac.newQtyBase,
      onHandBaseQty: dstWac.newQtyBase,
      availableBaseQty: dstNextAvail,
      avgUnitCostBase: dstWac.newAvgCostBase,
    },
  });

  await applyVariantDeltaTx(tx, {
    tenantSlug: params.tenantSlug,
    itemId: item.id,
    variantId: params.variantId,
    warehouseId: params.fromWarehouseId,
    onHandDelta: -qtyBase,
  });
  await applyVariantDeltaTx(tx, {
    tenantSlug: params.tenantSlug,
    itemId: item.id,
    variantId: params.variantId,
    warehouseId: params.toWarehouseId,
    onHandDelta: qtyBase,
    newAvgCostBase: dstWac.newAvgCostBase,
  });

  // Deplete source warehouse lots and create corresponding destination lot(s)
  const srcLots = await tx.inventoryLot.findMany({
    where: {
      itemId: item.id,
      warehouseId: params.fromWarehouseId,
      currentQuantity: { gt: 0 },
    },
    orderBy: [{ receivedDate: "asc" }, { createdAt: "asc" }],
  });
  let trRem = qtyBase;
  for (const lot of sortLotsForFefoPick(srcLots)) {
    if (trRem <= 0.0001) break;
    const avail = toDecimalNumber(lot.currentQuantity, 0);
    const take = Math.min(trRem, avail);
    trRem = dSub(trRem, take, 4);
    await tx.inventoryLot.update({
      where: { id: lot.id },
      data: { currentQuantity: round4Decimal(dSub(avail, take, 4)) },
    });
    await tx.inventoryLot.create({
      data: {
        lotNumber: `TRF-${crypto.randomBytes(4).toString("hex").toUpperCase()}`,
        itemId: item.id,
        warehouseId: params.toWarehouseId,
        grade: item.grade || item.nameAr,
        initialQuantity: take,
        currentQuantity: take,
        unitCost: lot.unitCost,
        batchCode: lot.batchCode,
        expiresAt: lot.expiresAt,
        whZone: lot.whZone,
        zoneLocation: lot.zoneLocation,
        zoneBin: lot.zoneBin,
      },
    });
  }
  if (trRem > 0.0001) {
    await tx.inventoryLot.create({
      data: {
        lotNumber: `TRF-${crypto.randomBytes(4).toString("hex").toUpperCase()}`,
        itemId: item.id,
        warehouseId: params.toWarehouseId,
        grade: item.grade || item.nameAr,
        initialQuantity: trRem,
        currentQuantity: trRem,
        unitCost: srcBal.avgCost,
      },
    });
  }

  const transferOutMv = await tx.stockMovement.create({
    data: {
      itemId: item.id,
      warehouseId: params.fromWarehouseId,
      movementType: "TRANSFER_OUT",
      enteredQty: qtyBase,
      enteredUnitId: item.baseUnitId,
      factorToBase: 1,
      baseQtyDelta: -qtyBase,
      unitCostBase: srcBal.avgCost,
      referenceType: "TRANSFER",
      referenceId: params.toWarehouseId,
      notes: params.notes || `تحويل صادر إلى مستودع ${params.toWarehouseId}`,
    },
  });

  await tx.stockMovement.create({
    data: {
      itemId: item.id,
      warehouseId: params.toWarehouseId,
      movementType: "TRANSFER_IN",
      enteredQty: qtyBase,
      enteredUnitId: item.baseUnitId,
      factorToBase: 1,
      baseQtyDelta: qtyBase,
      unitCostBase: srcBal.avgCost,
      referenceType: "TRANSFER",
      referenceId: params.fromWarehouseId,
      notes: params.notes || `تحويل وارد من مستودع ${params.fromWarehouseId}`,
    },
  });

  // Wave 4 Inter-Warehouse GL Reclassification: when source and destination warehouses
  // map to distinct inventory GL accounts or distinct cost centers, post a balanced
  // reclassification journal entry so Warehouse subledger & Cost Center reporting stay in sync.
  let reclassificationJournalEntryId: string | null = null;
  const transferValue = round2Decimal(dMul(qtyBase, srcBal.avgCost, 4));
  if (transferValue > 0.005) {
    const [fromWh, toWh] = await Promise.all([
      tx.warehouse.findUnique({
        where: { id: params.fromWarehouseId },
        select: {
          id: true,
          code: true,
          nameAr: true,
          glAccountId: true,
          costCenterId: true,
          costCenter: { select: { id: true, isActive: true, archivedAt: true } },
        },
      }),
      tx.warehouse.findUnique({
        where: { id: params.toWarehouseId },
        select: {
          id: true,
          code: true,
          nameAr: true,
          glAccountId: true,
          costCenterId: true,
          costCenter: { select: { id: true, isActive: true, archivedAt: true } },
        },
      }),
    ]);

    const srcGlId = fromWh?.glAccountId ?? item.inventoryAccountId ?? null;
    const dstGlId = toWh?.glAccountId ?? item.inventoryAccountId ?? null;
    const srcCcId =
      fromWh?.costCenter && fromWh.costCenter.isActive && fromWh.costCenter.archivedAt === null
        ? fromWh.costCenter.id
        : null;
    const dstCcId =
      toWh?.costCenter && toWh.costCenter.isActive && toWh.costCenter.archivedAt === null
        ? toWh.costCenter.id
        : null;

    const glDiffers = srcGlId !== dstGlId;
    const ccDiffers = srcCcId !== dstCcId;

    if (glDiffers || ccDiffers) {
      const settingsRow = await tx.systemSettings.findUnique({ where: { id: "default" } });
      const fallbackInvCode = parseAccountingSettings(settingsRow).controlAccounts.inventoryAssetAccount || "113101";
      const srcLineSpec = srcGlId ? { accountId: srcGlId } : { accountCode: fallbackInvCode };
      const dstLineSpec = dstGlId ? { accountId: dstGlId } : { accountCode: fallbackInvCode };
      const je = await postJournalEntry({
        tx,
        date: params.postingDate ? new Date(params.postingDate) : new Date(),
        reference: `WH-TRF-${item.sku}`,
        narrationAr: `إعادة تصنيف مخزني بين المستودعات: ${item.nameAr} (${fromWh?.nameAr || params.fromWarehouseId} → ${toWh?.nameAr || params.toWarehouseId})`,
        narrationEn: `Inter-warehouse inventory reclassification (${item.sku}: ${fromWh?.code || params.fromWarehouseId} -> ${toWh?.code || params.toWarehouseId})`,
        sourceType: "INVENTORY_MOVEMENT",
        sourceId: transferOutMv.id,
        createdById: params.actor.userId ?? undefined,
        status: "POSTED",
        skipApprovalCheck: true,
        lines: [
          {
            ...dstLineSpec,
            debit: transferValue,
            costCenterId: dstCcId,
            memo: `تحويل مخزون وارد إلى ${toWh?.nameAr || params.toWarehouseId} (${item.sku} × ${qtyBase})`,
          },
          {
            ...srcLineSpec,
            credit: transferValue,
            costCenterId: srcCcId,
            memo: `تحويل مخزون صادر من ${fromWh?.nameAr || params.fromWarehouseId} (${item.sku} × ${qtyBase})`,
          },
        ],
      });
      reclassificationJournalEntryId = je.id;
    }
  }

  await appendAuditLogTx(tx, {
    ...params.actor,
    actionType: "تحويل مخزني بين المستودعات",
    entityReference: `Item:${item.sku}`,
    details: `تحويل ${qtyBase} من ${params.fromWarehouseId} إلى ${params.toWarehouseId}${reclassificationJournalEntryId ? ` | قيد إعادة التصنيف: ${reclassificationJournalEntryId}` : ""}`,
  });

  return {
    reclassificationJournalEntryId,
    source: {
      tenantSlug: params.tenantSlug,
      itemId: item.id,
      warehouseId: params.fromWarehouseId,
      variantId: params.variantId ?? null,
      onHandBaseQty: toDecimalNumber(updatedSrc.onHandBaseQty),
      reservedBaseQty: toDecimalNumber(updatedSrc.reservedBaseQty),
      outboundStagedBaseQty: toDecimalNumber(updatedSrc.outboundStagedBaseQty),
      availableBaseQty: toDecimalNumber(updatedSrc.availableBaseQty),
      avgUnitCostBase: toDecimalNumber(updatedSrc.avgUnitCostBase),
    },
    target: {
      tenantSlug: params.tenantSlug,
      itemId: item.id,
      warehouseId: params.toWarehouseId,
      variantId: params.variantId ?? null,
      onHandBaseQty: toDecimalNumber(updatedDst.onHandBaseQty),
      reservedBaseQty: toDecimalNumber(updatedDst.reservedBaseQty),
      outboundStagedBaseQty: toDecimalNumber(updatedDst.outboundStagedBaseQty),
      availableBaseQty: toDecimalNumber(updatedDst.availableBaseQty),
      avgUnitCostBase: toDecimalNumber(updatedDst.avgUnitCostBase),
    },
  };
}

/**
 * Returns undelivered staged stock from `outboundStagedBaseQty` back into `availableBaseQty`
 * without altering `onHandBaseQty` (e.g., partial doorstep delivery returning unsold goods to warehouse).
 */
export async function unstageUndeliveredBucketTx(
  tx: Prisma.TransactionClient,
  params: {
    tenantSlug: string;
    itemId: string;
    warehouseId: string;
    variantId?: string | null;
    qtyBase: number;
    postingDate?: Date | string;
    referenceId?: string | null;
    notes?: string;
    actor: StockBucketActor;
  }
): Promise<StockBucketState> {
  await assertCommercialPostingDateOpenTx(tx, params.postingDate || new Date());
  const qtyBase = round4Decimal(params.qtyBase);
  if (qtyBase <= 0) {
    throw new Error("INVALID_QTY_BASE: الكمية المعادة من التجهيز يجب أن تكون أكبر من الصفر.");
  }

  const item = await tx.inventoryItem.findUniqueOrThrow({ where: { id: params.itemId } });
  const bal = await ensureStockBalanceTx(tx, params.tenantSlug, item.id, params.warehouseId);

  if (dSub(bal.staged, qtyBase, 4) < -1e-6) {
    throw new Error(
      `INSUFFICIENT_STAGED_STOCK: الكمية المجهزة (${bal.staged}) أقل من كمية الإرجاع للمتاح (${qtyBase}).`
    );
  }

  const nextStaged = dSub(bal.staged, qtyBase, 4);
  const nextAvailable = computeAvailableBaseQty(bal.onHand, bal.reserved, nextStaged);

  const updated = await tx.stockBalance.update({
    where: { id: bal.row.id },
    data: {
      outboundStagedBaseQty: nextStaged,
      availableBaseQty: nextAvailable,
    },
  });

  await applyVariantDeltaTx(tx, {
    tenantSlug: params.tenantSlug,
    itemId: item.id,
    variantId: params.variantId,
    warehouseId: params.warehouseId,
    stagedDelta: -qtyBase,
  });

  await recordAuditDiffTx(tx, {
    userId: params.actor.userId,
    action: "UPDATE",
    entity: "StockBalance",
    entityId: bal.row.id,
    before: { outboundStagedBaseQty: bal.staged, availableBaseQty: bal.available },
    after: { outboundStagedBaseQty: nextStaged, availableBaseQty: nextAvailable },
    note: params.notes || `إرجاع من التجهيز إلى المتاح (${qtyBase}) - ${params.referenceId || item.sku}`,
  });

  await appendAuditLogTx(tx, {
    ...params.actor,
    actionType: "فك تجهيز بضاعة غير مسلمة",
    entityReference: `Item:${item.sku}`,
    details: `إعادة ${qtyBase} من outboundStaged إلى المتاح (${nextAvailable})`,
  });

  return {
    tenantSlug: params.tenantSlug,
    itemId: item.id,
    warehouseId: params.warehouseId,
    variantId: params.variantId ?? null,
    onHandBaseQty: toDecimalNumber(updated.onHandBaseQty),
    reservedBaseQty: toDecimalNumber(updated.reservedBaseQty),
    outboundStagedBaseQty: toDecimalNumber(updated.outboundStagedBaseQty),
    availableBaseQty: toDecimalNumber(updated.availableBaseQty),
    avgUnitCostBase: toDecimalNumber(updated.avgUnitCostBase),
  };
}
