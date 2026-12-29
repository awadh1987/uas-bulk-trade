import crypto from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { DEFAULT_CONTROL_ACCOUNTS, parseAccountingSettings } from "@/lib/accountingSettings";
import { dAdd, dDiv, dMul, dSub, round4Decimal, toDecimalNumber, type DecimalLike } from "@/lib/decimalMath";
import { getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import { ensureStandardCoaAccountTx } from "@/lib/accounting/coaEnsureHelper";
import {
  postJournalEntry,
  syncTreasuryBalancesFromGlTx,
  type JournalLineInput,
} from "@/lib/accounting/ledgerService";
import { consumeStockLayersOutTx, recordStockLayerInTx } from "@/lib/inventoryGlBridge";
import { convertToBaseQty } from "@/lib/multiUnitInventoryEngine";
import { isSqliteRuntime } from "@/lib/sqliteBootstrap";

export async function resolvePosUnitFactorTx(
  tx: Prisma.TransactionClient,
  params: { itemId: string; unitId?: string | null }
): Promise<{ factorToBase: number; enteredUnitId: string }> {
  const item = await tx.inventoryItem.findUnique({
    where: { id: params.itemId },
    include: { conversions: { where: { isActive: true } } },
  });
  if (!item) throw new Error("POS_ITEM_NOT_FOUND");
  if (!params.unitId || params.unitId === item.baseUnitId) {
    return { factorToBase: 1, enteredUnitId: item.baseUnitId };
  }
  const conv = item.conversions.find(
    (c) => c.unitId === params.unitId || c.id === params.unitId || c.unitCode === params.unitId
  );
  const factor = Number(conv?.multiplierToBase || conv?.factorToBase || 0);
  if (!conv || !Number.isFinite(factor) || factor <= 0) {
    throw new Error(`INVALID_POS_UNIT_CONVERSION:${params.unitId}`);
  }
  return { factorToBase: factor, enteredUnitId: conv.unitId };
}

function toNum(v: unknown, fallback = 0): number {
  if (v === null || v === undefined) return fallback;
  return toDecimalNumber(
    typeof v === "number" || typeof v === "string" || (typeof v === "object" && "toString" in v)
      ? (v as DecimalLike)
      : String(v),
    fallback
  );
}

function round4(n: number): number {
  return round4Decimal(n);
}

export async function assertPosShiftsEnabled(): Promise<void> {
  const row = await prisma.systemSettings.findUnique({ where: { id: "default" } });
  const settings = parseAccountingSettings(row);
  if (!settings.enablePosShifts) {
    throw new Error("FEATURE_EXTENSION_DISABLED:enablePosShifts");
  }
}

export async function openPosShift(input: {
  registerCode?: string;
  warehouseId: string;
  treasuryId: string;
  projectId: string;
  costCenterId?: string | null;
  cashierUserId: string;
  cashierName: string;
  openingFloatBase?: number;
  notes?: string | null;
  tenantSlug?: string | null;
}) {
  await assertPosShiftsEnabled();
  const tenantSlug = input.tenantSlug || getActiveTenantSlug();
  const registerCode = (input.registerCode || "POS-01").trim().toUpperCase();
  const openingFloatBase = Math.max(0, round4(toNum(input.openingFloatBase)));

  return prisma.$transaction(async (tx) => {
    const existingOpen = await tx.posShift.findFirst({
      where: { tenantSlug, registerCode, status: "OPEN" },
    });
    if (existingOpen) {
      throw new Error(`POS_SHIFT_ALREADY_OPEN:${registerCode}`);
    }

    await tx.warehouse.findUniqueOrThrow({ where: { id: input.warehouseId } });
    await tx.treasuryAccount.findUniqueOrThrow({ where: { id: input.treasuryId } });
    await tx.project.findUniqueOrThrow({ where: { id: input.projectId } });

    const count = await tx.posShift.count();
    const shiftNumber = `POS-${new Date().getUTCFullYear()}-${String(count + 1).padStart(4, "0")}-${crypto
      .randomBytes(2)
      .toString("hex")
      .toUpperCase()}`;

    return tx.posShift.create({
      data: {
        tenantSlug,
        shiftNumber,
        registerCode,
        warehouseId: input.warehouseId,
        treasuryId: input.treasuryId,
        projectId: input.projectId,
        costCenterId: input.costCenterId || null,
        cashierUserId: input.cashierUserId,
        cashierName: input.cashierName,
        status: "OPEN",
        openingFloatBase,
        expectedCashBase: openingFloatBase,
        notes: input.notes?.trim() || null,
      },
    });
  });
}

export async function recordPosShiftTransaction(input: {
  shiftId: string;
  txType: "SALE" | "RETURN" | "CASH_IN" | "CASH_OUT";
  paymentMethod?: "CASH" | "CARD" | "WALLET";
  itemId?: string | null;
  unitId?: string | null;
  quantity?: number;
  unitPriceBase: number;
  taxRatePct?: number;
  description?: string | null;
}) {
  await assertPosShiftsEnabled();
  const qty = Math.max(0.0001, toNum(input.quantity, 1));
  const unitPrice = round4(toNum(input.unitPriceBase));
  const taxRate = Math.max(0, toNum(input.taxRatePct, 0));
  const paymentMethod = (input.paymentMethod || "CASH").toUpperCase();

  return prisma.$transaction(async (tx) => {
    if (!isSqliteRuntime() && typeof tx.$queryRawUnsafe === "function") {
      await tx.$queryRawUnsafe(
        `SELECT "id" FROM "PosShift" WHERE "id" = $1 FOR UPDATE`,
        input.shiftId
      );
    }
    const shift = await tx.posShift.findUnique({ where: { id: input.shiftId } });
    if (!shift) throw new Error("POS_SHIFT_NOT_FOUND");
    if (shift.status !== "OPEN") throw new Error("POS_SHIFT_ALREADY_CLOSED");

    const subTotalBase =
      input.txType === "CASH_IN" || input.txType === "CASH_OUT"
        ? round4(unitPrice)
        : round4(dMul(qty, unitPrice, 4));
    const taxBase =
      input.txType === "CASH_IN" || input.txType === "CASH_OUT"
        ? 0
        : round4(dMul(subTotalBase, dDiv(taxRate, 100, 6), 4));
    const totalBase = round4(dAdd(subTotalBase, taxBase, 4));

    let cogsBase = 0;
    let resolvedEnteredUnitId: string | null = input.unitId || null;
    if (input.txType === "SALE" && input.itemId) {
      const { factorToBase, enteredUnitId } = await resolvePosUnitFactorTx(tx, {
        itemId: input.itemId,
        unitId: input.unitId,
      });
      resolvedEnteredUnitId = enteredUnitId;
      const qtyBase = convertToBaseQty(qty, factorToBase);
      const consumed = await consumeStockLayersOutTx(tx, {
        itemId: input.itemId,
        warehouseId: shift.warehouseId,
        enteredQty: qty,
        enteredUnitId,
        factorToBase,
        qtyBase,
        movementType: "SALE_OUT",
        referenceType: "POS_SHIFT",
        referenceId: shift.shiftNumber,
        projectId: shift.projectId,
        costCenterId: shift.costCenterId,
        postGl: false,
      });
      cogsBase = round4(consumed.totalCost);
    } else if (input.txType === "RETURN" && input.itemId) {
      const { factorToBase, enteredUnitId } = await resolvePosUnitFactorTx(tx, {
        itemId: input.itemId,
        unitId: input.unitId,
      });
      resolvedEnteredUnitId = enteredUnitId;
      const qtyBase = convertToBaseQty(qty, factorToBase);
      const sb = await tx.stockBalance.findUnique({
        where: { itemId_warehouseId: { itemId: input.itemId, warehouseId: shift.warehouseId } },
      });
      const fallbackPerBase = dDiv(unitPrice, factorToBase, 4);
      const restoreUnitCost = toNum(sb?.avgUnitCostBase, fallbackPerBase);
      const restored = await recordStockLayerInTx(tx, {
        itemId: input.itemId,
        warehouseId: shift.warehouseId,
        enteredQty: qty,
        enteredUnitId,
        factorToBase,
        qtyBase,
        unitCostBase: restoreUnitCost,
        movementType: "RETURN_IN",
        referenceType: "POS_SHIFT",
        referenceId: shift.shiftNumber,
        projectId: shift.projectId,
        costCenterId: shift.costCenterId,
        postGl: false,
      });
      cogsBase = -round4(restored.totalCost);
    }

    const txCount = await tx.posShiftTransaction.count({ where: { shiftId: shift.id } });
    const txNumber = `${shift.shiftNumber}-T${String(txCount + 1).padStart(4, "0")}`;

    const posTx = await tx.posShiftTransaction.create({
      data: {
        tenantSlug: shift.tenantSlug,
        shiftId: shift.id,
        txNumber,
        txType: input.txType,
        paymentMethod,
        itemId: input.itemId || null,
        unitId: resolvedEnteredUnitId,
        quantity: qty,
        subTotalBase,
        taxBase,
        totalBase,
        cogsBase: Math.abs(cogsBase),
        description: input.description?.trim() || null,
      },
    });

    let cashSalesBase = toNum(shift.cashSalesBase);
    let cardSalesBase = toNum(shift.cardSalesBase);
    let cashReturnsBase = toNum(shift.cashReturnsBase);
    let cashInBase = toNum(shift.cashInBase);
    let cashOutBase = toNum(shift.cashOutBase);
    let taxTotalBase = toNum(shift.taxTotalBase);
    let cogsTotalBase = toNum(shift.cogsTotalBase);

    if (input.txType === "SALE") {
      if (paymentMethod === "CASH") cashSalesBase = dAdd(cashSalesBase, totalBase, 4);
      else cardSalesBase = dAdd(cardSalesBase, totalBase, 4);
      taxTotalBase = dAdd(taxTotalBase, taxBase, 4);
      cogsTotalBase = dAdd(cogsTotalBase, Math.max(0, cogsBase), 4);
    } else if (input.txType === "RETURN") {
      if (paymentMethod === "CASH") {
        cashReturnsBase = dAdd(cashReturnsBase, totalBase, 4);
      } else {
        cardSalesBase = dSub(cardSalesBase, totalBase, 4);
      }
      taxTotalBase = dSub(taxTotalBase, taxBase, 4);
      cogsTotalBase = dSub(cogsTotalBase, Math.abs(cogsBase), 4);
    } else if (input.txType === "CASH_IN") {
      cashInBase = dAdd(cashInBase, totalBase, 4);
    } else if (input.txType === "CASH_OUT") {
      cashOutBase = dAdd(cashOutBase, totalBase, 4);
    }

    const expectedCashBase = round4(
      dSub(
        dAdd(dAdd(toNum(shift.openingFloatBase), cashSalesBase, 4), cashInBase, 4),
        dAdd(cashReturnsBase, cashOutBase, 4),
        4
      )
    );

    const updatedShift = await tx.posShift.update({
      where: { id: shift.id },
      data: {
        cashSalesBase: round4(cashSalesBase),
        cardSalesBase: round4(cardSalesBase),
        cashReturnsBase: round4(cashReturnsBase),
        cashInBase: round4(cashInBase),
        cashOutBase: round4(cashOutBase),
        taxTotalBase: round4(taxTotalBase),
        cogsTotalBase: round4(cogsTotalBase),
        expectedCashBase,
      },
    });

    return { transaction: posTx, shift: updatedShift };
  });
}

export async function closePosShiftAndPostZReport(input: {
  shiftId: string;
  countedCashBase: number;
  cardClearingAccountCode?: string;
  notes?: string | null;
  closedByUserId?: string | null;
}) {
  await assertPosShiftsEnabled();
  const countedCash = round4(toNum(input.countedCashBase));
  if (countedCash < 0) throw new Error("COUNTED_CASH_NEGATIVE");

  return prisma.$transaction(async (tx) => {
    if (!isSqliteRuntime() && typeof tx.$queryRawUnsafe === "function") {
      await tx.$queryRawUnsafe(
        `SELECT "id" FROM "PosShift" WHERE "id" = $1 FOR UPDATE`,
        input.shiftId
      );
    }
    const shift = await tx.posShift.findUnique({
      where: { id: input.shiftId },
      include: { transactions: true },
    });
    if (!shift) throw new Error("POS_SHIFT_NOT_FOUND");
    if (shift.status === "CLOSED") throw new Error("POS_SHIFT_ALREADY_CLOSED");

    const settingsRow = await tx.systemSettings.findUnique({ where: { id: "default" } });
    const ctrl = parseAccountingSettings(settingsRow).controlAccounts;
    const treasury = await tx.treasuryAccount.findUniqueOrThrow({ where: { id: shift.treasuryId } });

    const openingFloat = toNum(shift.openingFloatBase);
    const expectedCash = toNum(shift.expectedCashBase);
    const overShortBase = round4(dSub(countedCash, expectedCash, 4));
    const netDrawerCashDelta = round4(dSub(countedCash, openingFloat, 4));

    const closedAt = new Date();
    const claimed = await tx.posShift.updateMany({
      where: { id: shift.id, status: "OPEN" },
      data: {
        status: "CLOSED",
        countedCashBase: countedCash,
        overShortBase,
        closedAt,
        notes: input.notes?.trim() || shift.notes,
      },
    });
    if (claimed.count === 0) {
      throw new Error("POS_SHIFT_ALREADY_CLOSED");
    }

    let grossSalesExTax = 0;
    let grossReturnsExTax = 0;
    let totalNetTax = 0;
    for (const t of shift.transactions) {
      if (t.txType === "SALE") {
        grossSalesExTax = dAdd(grossSalesExTax, toNum(t.subTotalBase), 4);
        totalNetTax = dAdd(totalNetTax, toNum(t.taxBase), 4);
      } else if (t.txType === "RETURN") {
        grossReturnsExTax = dAdd(grossReturnsExTax, toNum(t.subTotalBase), 4);
        totalNetTax = dSub(totalNetTax, toNum(t.taxBase), 4);
      }
    }

    const cardSales = round4(toNum(shift.cardSalesBase));
    const cashIn = round4(toNum(shift.cashInBase));
    const cashOut = round4(toNum(shift.cashOutBase));
    const netCogs = round4(toNum(shift.cogsTotalBase));

    const lines: JournalLineInput[] = [];
    // Cash change in drawer
    if (netDrawerCashDelta > 0.0001) {
      lines.push({
        accountId: treasury.accountId,
        debit: netDrawerCashDelta,
        projectId: shift.projectId,
        costCenterId: shift.costCenterId,
        memo: `صافي متحصلات صندوق POS (${shift.shiftNumber})`,
      });
    } else if (netDrawerCashDelta < -0.0001) {
      lines.push({
        accountId: treasury.accountId,
        credit: Math.abs(netDrawerCashDelta),
        projectId: shift.projectId,
        costCenterId: shift.costCenterId,
        memo: `صافي مسحوبات/مرتجعات صندوق POS (${shift.shiftNumber})`,
      });
    }

    // Card / Wallet clearing (credit bank clearing if net card/wallet returns exceed sales)
    if (cardSales > 0.0001) {
      const bankAcc = await ensureStandardCoaAccountTx(
        tx,
        input.cardClearingAccountCode || "111201"
      );
      lines.push({
        accountId: bankAcc.id,
        debit: cardSales,
        projectId: shift.projectId,
        costCenterId: shift.costCenterId,
        memo: `مبيعات البطاقة والمحافظ الإلكترونية (${shift.shiftNumber})`,
      });
    } else if (cardSales < -0.0001) {
      const bankAcc = await ensureStandardCoaAccountTx(
        tx,
        input.cardClearingAccountCode || "111201"
      );
      lines.push({
        accountId: bankAcc.id,
        credit: Math.abs(cardSales),
        projectId: shift.projectId,
        costCenterId: shift.costCenterId,
        memo: `مرتجعات البطاقة والمحافظ الإلكترونية (${shift.shiftNumber})`,
      });
    }

    // Returns
    if (grossReturnsExTax > 0.0001) {
      const retAcc = await ensureStandardCoaAccountTx(
        tx,
        ctrl.salesReturnsAccount || DEFAULT_CONTROL_ACCOUNTS.salesReturnsAccount
      );
      lines.push({
        accountId: retAcc.id,
        debit: round4(grossReturnsExTax),
        projectId: shift.projectId,
        costCenterId: shift.costCenterId,
        memo: `مردودات مبيعات نقطة البيع (${shift.shiftNumber})`,
      });
    }

    // Cash In / Out contra (main cash clearing 111101)
    if (cashIn > 0.0001) {
      const floatAcc = await ensureStandardCoaAccountTx(tx, ctrl.cashAccount || "111101");
      lines.push({
        accountId: floatAcc.id,
        credit: cashIn,
        projectId: shift.projectId,
        costCenterId: shift.costCenterId,
        memo: `تغذية نقدية لدرج الكاشير (${shift.shiftNumber})`,
      });
    }
    if (cashOut > 0.0001) {
      const floatAcc = await ensureStandardCoaAccountTx(tx, ctrl.cashAccount || "111101");
      lines.push({
        accountId: floatAcc.id,
        debit: cashOut,
        projectId: shift.projectId,
        costCenterId: shift.costCenterId,
        memo: `سحوبات نقدية من درج الكاشير (${shift.shiftNumber})`,
      });
    }

    // Over / Short
    if (overShortBase < -0.0001) {
      const shortAcc = await ensureStandardCoaAccountTx(tx, ctrl.cashShortAccount || "531301");
      lines.push({
        accountId: shortAcc.id,
        debit: Math.abs(overShortBase),
        projectId: shift.projectId,
        costCenterId: shift.costCenterId,
        memo: `عجز صندوق نقطة البيع Z-Report (${shift.shiftNumber})`,
      });
    } else if (overShortBase > 0.0001) {
      const overAcc = await ensureStandardCoaAccountTx(tx, ctrl.cashOverAccount || "423102");
      lines.push({
        accountId: overAcc.id,
        credit: overShortBase,
        projectId: shift.projectId,
        costCenterId: shift.costCenterId,
        memo: `فائض صندوق نقطة البيع Z-Report (${shift.shiftNumber})`,
      });
    }

    // Gross sales ex-tax
    if (grossSalesExTax > 0.0001) {
      const salesAcc = await ensureStandardCoaAccountTx(tx, ctrl.salesAccount || "411101");
      lines.push({
        accountId: salesAcc.id,
        credit: round4(grossSalesExTax),
        projectId: shift.projectId,
        costCenterId: shift.costCenterId,
        memo: `إيراد مبيعات نقطة البيع (${shift.shiftNumber})`,
      });
    }

    // VAT Output
    if (totalNetTax > 0.0001) {
      const vatAcc = await ensureStandardCoaAccountTx(tx, ctrl.taxPayableAccount || "214101");
      lines.push({
        accountId: vatAcc.id,
        credit: round4(totalNetTax),
        projectId: shift.projectId,
        costCenterId: shift.costCenterId,
        memo: `ضريبة مبيعات Z-Report (${shift.shiftNumber})`,
      });
    } else if (totalNetTax < -0.0001) {
      const vatAcc = await ensureStandardCoaAccountTx(tx, ctrl.taxPayableAccount || "214101");
      lines.push({
        accountId: vatAcc.id,
        debit: round4(Math.abs(totalNetTax)),
        projectId: shift.projectId,
        costCenterId: shift.costCenterId,
        memo: `ضريبة مرتجعات Z-Report (${shift.shiftNumber})`,
      });
    }

    // COGS & Inventory (reverses cleanly when shift returns exceed sales)
    if (netCogs > 0.0001) {
      const cogsAcc = await ensureStandardCoaAccountTx(tx, ctrl.cogsInventoryAccount || "512201");
      const invAcc = await ensureStandardCoaAccountTx(tx, ctrl.inventoryAssetAccount || "113101");
      lines.push(
        {
          accountId: cogsAcc.id,
          debit: netCogs,
          projectId: shift.projectId,
          costCenterId: shift.costCenterId,
          memo: `تكلفة البضاعة المباعة Z-Report (${shift.shiftNumber})`,
        },
        {
          accountId: invAcc.id,
          credit: netCogs,
          projectId: shift.projectId,
          costCenterId: shift.costCenterId,
          memo: `تخفيض المخزون Z-Report (${shift.shiftNumber})`,
        }
      );
    } else if (netCogs < -0.0001) {
      const cogsAcc = await ensureStandardCoaAccountTx(tx, ctrl.cogsInventoryAccount || "512201");
      const invAcc = await ensureStandardCoaAccountTx(tx, ctrl.inventoryAssetAccount || "113101");
      const absCogs = Math.abs(netCogs);
      lines.push(
        {
          accountId: invAcc.id,
          debit: absCogs,
          projectId: shift.projectId,
          costCenterId: shift.costCenterId,
          memo: `استرداد مخزون مرتجعات Z-Report (${shift.shiftNumber})`,
        },
        {
          accountId: cogsAcc.id,
          credit: absCogs,
          projectId: shift.projectId,
          costCenterId: shift.costCenterId,
          memo: `عكس تكلفة البضاعة المباعة Z-Report (${shift.shiftNumber})`,
        }
      );
    }

    let journalEntry: { id: string; entryNumber: string } | null = null;
    if (lines.length >= 2) {
      journalEntry = await postJournalEntry({
        tx,
        date: closedAt,
        reference: shift.shiftNumber,
        narrationAr: `تقرير إقفال وردية نقطة البيع Z-Report (${shift.shiftNumber} / ${shift.registerCode})`,
        narrationEn: `POS Shift Z-Report (${shift.shiftNumber} / ${shift.registerCode})`,
        sourceType: "POS_SHIFT",
        sourceId: shift.id,
        projectId: shift.projectId,
        costCenterId: shift.costCenterId,
        createdById: input.closedByUserId || shift.cashierUserId,
        status: "POSTED",
        lines,
      });
      await syncTreasuryBalancesFromGlTx(tx);
    }

    const closedShift = await tx.posShift.update({
      where: { id: shift.id },
      data: {
        zReportJournalEntryId: journalEntry?.id || null,
      },
      include: { transactions: true },
    });

    return { shift: closedShift, journalEntry };
  });
}

export async function listPosShifts() {
  await assertPosShiftsEnabled();
  return prisma.posShift.findMany({
    include: { transactions: { orderBy: { createdAt: "desc" } } },
    orderBy: { openedAt: "desc" },
    take: 40,
  });
}
