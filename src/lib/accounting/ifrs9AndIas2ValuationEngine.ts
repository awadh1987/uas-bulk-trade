import crypto from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { DEFAULT_CONTROL_ACCOUNTS, parseAccountingSettings } from "@/lib/accountingSettings";
import { dAdd, dDiv, dMul, dSub, round4Decimal, toDecimalNumber, type DecimalLike } from "@/lib/decimalMath";
import { getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import { ensureStandardCoaAccountTx } from "./coaEnsureHelper";
import {
  postJournalEntry,
  postVendorBill,
  syncTreasuryBalancesFromGlTx,
  type JournalLineInput,
} from "./ledgerService";
import { generateAgingReport } from "./statutoryReportsEngine";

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

function parseDateSafe(input?: Date | string): Date {
  if (!input) return new Date();
  if (input instanceof Date) return new Date(input.getTime());
  const str = String(input).trim();
  const d = str.length <= 10 ? new Date(`${str}T12:00:00.000Z`) : new Date(str);
  if (Number.isNaN(d.getTime())) throw new Error(`INVALID_DATE:${str}`);
  return d;
}

async function runAtomic<T>(
  tx: Prisma.TransactionClient | undefined,
  fn: (client: Prisma.TransactionClient) => Promise<T>
): Promise<T> {
  if (tx) return fn(tx);
  return prisma.$transaction(fn);
}

async function resolveCreditBalanceAsOfTx(
  tx: Prisma.TransactionClient,
  accountCode: string,
  asOfDate: Date
): Promise<number> {
  const end = new Date(asOfDate.getTime());
  end.setUTCHours(23, 59, 59, 999);
  const acc = await tx.account.findUnique({ where: { code: accountCode } });
  if (!acc) return 0;

  const latestOpening = await tx.journalEntry.findFirst({
    where: {
      entryType: "OPENING",
      status: "POSTED",
      documentStatus: "POSTED",
      isReversed: false,
      date: { lte: end },
    },
    orderBy: [{ date: "desc" }, { createdAt: "desc" }],
    select: { date: true },
  });

  const lines = await tx.journalEntryLine.findMany({
    where: {
      accountId: acc.id,
      journalEntry: {
        status: "POSTED",
        documentStatus: "POSTED",
        entryType: { not: "YEAR_END_CLOSING" },
        date: {
          ...(latestOpening ? { gte: latestOpening.date } : {}),
          lte: end,
        },
      },
    },
    select: { baseDebit: true, baseCredit: true, debitBase: true, creditBase: true },
  });

  return round4(
    lines.reduce((sum, l) => {
      const dr = toNum(l.baseDebit) || toNum(l.debitBase);
      const cr = toNum(l.baseCredit) || toNum(l.creditBase);
      return dAdd(sum, dSub(cr, dr, 4), 4);
    }, 0)
  );
}

// =============================================================================
// 1. IFRS 9 EXPECTED CREDIT LOSS (ECL) & BAD DEBT WRITE-OFF / RECOVERY
// =============================================================================

export interface EclBucketRates {
  currentPct?: number;
  days1to30Pct?: number;
  days31to60Pct?: number;
  days61to90Pct?: number;
  daysOver90Pct?: number;
}

const DEFAULT_ECL_RATES: Required<EclBucketRates> = {
  currentPct: 1,
  days1to30Pct: 5,
  days31to60Pct: 15,
  days61to90Pct: 35,
  daysOver90Pct: 75,
};

export async function calculateExpectedCreditLoss(input: {
  asOfDate?: Date | string;
  bucketRates?: EclBucketRates;
}) {
  const asOf = parseDateSafe(input.asOfDate);
  const rates: Required<EclBucketRates> = {
    currentPct: Math.max(0, Math.min(100, Number(input.bucketRates?.currentPct ?? DEFAULT_ECL_RATES.currentPct))),
    days1to30Pct: Math.max(0, Math.min(100, Number(input.bucketRates?.days1to30Pct ?? DEFAULT_ECL_RATES.days1to30Pct))),
    days31to60Pct: Math.max(0, Math.min(100, Number(input.bucketRates?.days31to60Pct ?? DEFAULT_ECL_RATES.days31to60Pct))),
    days61to90Pct: Math.max(0, Math.min(100, Number(input.bucketRates?.days61to90Pct ?? DEFAULT_ECL_RATES.days61to90Pct))),
    daysOver90Pct: Math.max(0, Math.min(100, Number(input.bucketRates?.daysOver90Pct ?? DEFAULT_ECL_RATES.daysOver90Pct))),
  };

  const aging = await generateAgingReport({ type: "AR", asOfDate: asOf });
  let totalArExposedBase = 0;
  let requiredAllowance = 0;

  const customerBreakdown = aging.rows
    .filter((r) => r.grossTotalOpen > 0)
    .map((r) => {
      // Positive invoice exposure only (credit advances do not offset another party's credit risk)
      const c0 = Math.max(0, round4(r.current + r.unappliedCredits));
      const c1 = Math.max(0, round4(r.days1_30));
      const c2 = Math.max(0, round4(r.days31_60));
      const c3 = Math.max(0, round4(r.days61_90));
      const c4 = Math.max(0, round4(r.days90Plus));
      const ecl = round4(
        (c0 * rates.currentPct +
          c1 * rates.days1to30Pct +
          c2 * rates.days31to60Pct +
          c3 * rates.days61to90Pct +
          c4 * rates.daysOver90Pct) /
          100
      );
      totalArExposedBase = dAdd(totalArExposedBase, r.grossTotalOpen, 4);
      requiredAllowance = dAdd(requiredAllowance, ecl, 4);
      return {
        customerId: r.partyId,
        customerName: r.partyName,
        grossExposure: r.grossTotalOpen,
        eclAmount: ecl,
      };
    });

  const currentAllowance = await prisma.$transaction((tx) =>
    resolveCreditBalanceAsOfTx(tx, DEFAULT_CONTROL_ACCOUNTS.eclAllowanceAccount || "112201", asOf)
  );

  return {
    asOfDate: asOf.toISOString(),
    bucketRates: rates,
    totalArExposedBase: round4(totalArExposedBase),
    requiredAllowance: round4(requiredAllowance),
    currentAllowance: round4(currentAllowance),
    adjustmentDeltaBase: round4(dSub(requiredAllowance, currentAllowance, 4)),
    customerBreakdown,
  };
}

export async function postBadDebtProvisionRun(input: {
  asOfDate?: Date | string;
  bucketRates?: EclBucketRates;
  notes?: string | null;
  createdById?: string | null;
  tenantSlug?: string | null;
  tx?: Prisma.TransactionClient;
}) {
  const preview = await calculateExpectedCreditLoss({
    asOfDate: input.asOfDate,
    bucketRates: input.bucketRates,
  });

  return runAtomic(input.tx, async (tx) => {
    const asOf = parseDateSafe(input.asOfDate);
    const tenantSlug = input.tenantSlug || getActiveTenantSlug();
    const settingsRow = await tx.systemSettings.findUnique({ where: { id: "default" } });
    const ctrl = parseAccountingSettings(settingsRow).controlAccounts;
    const eclAcc = await ensureStandardCoaAccountTx(tx, ctrl.eclAllowanceAccount || "112201");
    const badDebtExpAcc = await ensureStandardCoaAccountTx(tx, ctrl.badDebtExpenseAccount || "534201");

    const previousAllowance = await resolveCreditBalanceAsOfTx(tx, eclAcc.code, asOf);
    const delta = round4(dSub(preview.requiredAllowance, previousAllowance, 4));
    const count = await tx.badDebtProvisionRun.count();
    const runNumber = `ECL-${asOf.getUTCFullYear()}-${String(count + 1).padStart(4, "0")}-${crypto
      .randomBytes(2)
      .toString("hex")
      .toUpperCase()}`;

    let jeId: string | null = null;
    if (Math.abs(delta) > 0.005) {
      const desc =
        input.notes?.trim() ||
        `مخصص الخسائر الائتمانية المتوقعة (IFRS 9 ECL) كما في ${asOf.toISOString().slice(0, 10)}`;
      const lines: JournalLineInput[] =
        delta > 0
          ? [
              { accountId: badDebtExpAcc.id, debit: delta, memo: desc },
              { accountId: eclAcc.id, credit: delta, memo: desc },
            ]
          : [
              { accountId: eclAcc.id, debit: Math.abs(delta), memo: `عكس فائض مخصص ECL (${runNumber})` },
              { accountId: badDebtExpAcc.id, credit: Math.abs(delta), memo: `عكس فائض مخصص ECL (${runNumber})` },
            ];

      const je = await postJournalEntry({
        tx,
        date: asOf,
        reference: runNumber,
        narrationAr: desc,
        narrationEn: `IFRS 9 ECL Provision Adjustment (${runNumber})`,
        sourceType: "AR_ECL_PROVISION",
        sourceId: runNumber,
        createdById: input.createdById || undefined,
        skipApprovalCheck: true,
        lines,
      });
      jeId = je.id;
    }

    const run = await tx.badDebtProvisionRun.create({
      data: {
        tenantSlug,
        runNumber,
        asOfDate: asOf,
        bucketRatesJson: JSON.stringify(preview.bucketRates),
        totalArExposedBase: preview.totalArExposedBase,
        requiredAllowance: preview.requiredAllowance,
        previousAllowance,
        adjustmentDeltaBase: delta,
        journalEntryId: jeId,
        notes: input.notes?.trim() || null,
        createdById: input.createdById || null,
      },
    });

    return { run, preview };
  });
}

export async function writeOffBadDebtInvoice(input: {
  invoiceId: string;
  amountDoc?: number;
  date?: Date | string;
  reason: string;
  createdById?: string | null;
  tx?: Prisma.TransactionClient;
}) {
  return runAtomic(input.tx, async (tx) => {
    const inv = await tx.salesInvoice.findUnique({
      where: { id: input.invoiceId },
      include: { customer: true },
    });
    if (!inv) throw new Error("INVOICE_NOT_FOUND");
    if (inv.status === "VOIDED" || inv.invoiceType === "CREDIT_NOTE") {
      throw new Error("INVOICE_NOT_ELIGIBLE_FOR_WRITEOFF");
    }
    const openDoc = round4(toNum(inv.balanceDue));
    if (openDoc <= 0.005) throw new Error("INVOICE_ALREADY_SETTLED");

    const amtDoc = input.amountDoc !== undefined ? round4(toNum(input.amountDoc)) : openDoc;
    if (amtDoc <= 0 || amtDoc - openDoc > 0.01) {
      throw new Error(`INVALID_WRITEOFF_AMOUNT: requested=${amtDoc}, open=${openDoc}`);
    }

    const writeDate = parseDateSafe(input.date);
    const invCur = (inv.currency || "YER").toUpperCase();
    const invBookedRate = toNum(inv.exchangeRate, 1) || 1;
    const writeOffBase = invCur === "YER" ? amtDoc : round4(dMul(amtDoc, invBookedRate, 4));

    const settingsRow = await tx.systemSettings.findUnique({ where: { id: "default" } });
    const ctrl = parseAccountingSettings(settingsRow).controlAccounts;
    const eclAcc = await ensureStandardCoaAccountTx(tx, ctrl.eclAllowanceAccount || "112201");
    const badDebtExpAcc = await ensureStandardCoaAccountTx(tx, ctrl.badDebtExpenseAccount || "534201");

    const availAllowance = Math.max(0, await resolveCreditBalanceAsOfTx(tx, eclAcc.code, writeDate));
    const allowanceUsed = Math.min(availAllowance, writeOffBase);
    const directExpense = Math.max(0, round4(dSub(writeOffBase, allowanceUsed, 4)));

    const lines: JournalLineInput[] = [];
    if (allowanceUsed > 0.005) {
      lines.push({
        accountId: eclAcc.id,
        debit: allowanceUsed,
        currency: "YER",
        exchangeRate: 1,
        memo: `شطب دين معدوم من المخصص لفاتورة ${inv.invoiceNumber}: ${input.reason}`,
        costCenterId: inv.costCenterId,
      });
    }
    if (directExpense > 0.005) {
      lines.push({
        accountId: badDebtExpAcc.id,
        debit: directExpense,
        currency: "YER",
        exchangeRate: 1,
        memo: `مصروف شطب دين معدوم مباشر لفاتورة ${inv.invoiceNumber}: ${input.reason}`,
        costCenterId: inv.costCenterId,
      });
    }
    lines.push({
      accountId: inv.customer.accountId,
      credit: amtDoc,
      baseCredit: writeOffBase,
      currency: invCur,
      exchangeRate: invBookedRate,
      memo: `إقفال رصيد عميل لشطب دين معدوم ${inv.invoiceNumber}`,
      projectId: inv.projectId,
      subProjectId: inv.subProjectId,
      costCenterId: inv.costCenterId,
    });

    const count = await tx.badDebtWriteOff.count();
    const woNumber = `BDW-${writeDate.getUTCFullYear()}-${String(count + 1).padStart(4, "0")}-${crypto
      .randomBytes(2)
      .toString("hex")
      .toUpperCase()}`;

    const je = await postJournalEntry({
      tx,
      date: writeDate,
      reference: woNumber,
      narrationAr: `شطب دين معدوم للفاتورة ${inv.invoiceNumber} (${inv.customer.nameAr}): ${input.reason}`,
      narrationEn: `Bad Debt Write-Off for ${inv.invoiceNumber}: ${input.reason}`,
      sourceType: "AR_BAD_DEBT_WRITEOFF",
      sourceId: woNumber,
      projectId: inv.projectId,
      subProjectId: inv.subProjectId,
      costCenterId: inv.costCenterId,
      createdById: input.createdById || undefined,
      skipApprovalCheck: true,
      lines,
    });

    const nextDue = Math.max(0, round4(dSub(openDoc, amtDoc, 4)));
    const updatedInvoice = await tx.salesInvoice.update({
      where: { id: inv.id },
      data: {
        writtenOffAmount: round4(dAdd(toNum(inv.writtenOffAmount), amtDoc, 4)),
        balanceDue: nextDue,
        status: nextDue <= 0.005 ? "WRITTEN_OFF" : inv.status,
      },
    });

    const record = await tx.badDebtWriteOff.create({
      data: {
        tenantSlug: inv.tenantSlug || getActiveTenantSlug(),
        writeOffNumber: woNumber,
        actionType: "WRITE_OFF",
        customerId: inv.customerId,
        invoiceId: inv.id,
        date: writeDate,
        amountBase: writeOffBase,
        allowanceUsed,
        directExpense,
        reason: input.reason.trim(),
        journalEntryId: je.id,
        createdById: input.createdById || null,
      },
    });

    return { record, invoice: updatedInvoice, journalEntry: je };
  });
}

export async function recoverWrittenOffBadDebt(input: {
  invoiceId: string;
  treasuryId: string;
  amount: number;
  date?: Date | string;
  reason?: string;
  createdById?: string | null;
  tx?: Prisma.TransactionClient;
}) {
  return runAtomic(input.tx, async (tx) => {
    const inv = await tx.salesInvoice.findUnique({
      where: { id: input.invoiceId },
      include: { customer: true },
    });
    if (!inv) throw new Error("INVOICE_NOT_FOUND");
    const writtenOffDoc = toNum(inv.writtenOffAmount);
    if (writtenOffDoc <= 0) throw new Error("INVOICE_HAS_NO_WRITTEN_OFF_BALANCE");

    const treasury = await tx.treasuryAccount.findUnique({ where: { id: input.treasuryId } });
    if (!treasury) throw new Error("TREASURY_NOT_FOUND");
    const amt = round4(toNum(input.amount));
    if (amt <= 0) throw new Error("INVALID_RECOVERY_AMOUNT");

    const recDate = parseDateSafe(input.date);
    const settingsRow = await tx.systemSettings.findUnique({ where: { id: "default" } });
    const ctrl = parseAccountingSettings(settingsRow).controlAccounts;
    const recoveryAcc = await ensureStandardCoaAccountTx(tx, ctrl.badDebtRecoveryAccount || "424101");

    const count = await tx.badDebtWriteOff.count();
    const recNumber = `BDR-${recDate.getUTCFullYear()}-${String(count + 1).padStart(4, "0")}-${crypto
      .randomBytes(2)
      .toString("hex")
      .toUpperCase()}`;
    const desc = input.reason?.trim() || `تحصيل دين معدوم مسترد للفاتورة ${inv.invoiceNumber}`;

    const je = await postJournalEntry({
      tx,
      date: recDate,
      reference: recNumber,
      narrationAr: desc,
      narrationEn: `Bad Debt Recovery (${inv.invoiceNumber})`,
      sourceType: "AR_BAD_DEBT_RECOVERY",
      sourceId: recNumber,
      projectId: inv.projectId,
      costCenterId: inv.costCenterId,
      createdById: input.createdById || undefined,
      skipApprovalCheck: true,
      lines: [
        { accountId: treasury.accountId, debit: amt, currency: "YER", exchangeRate: 1, memo: desc },
        { accountId: recoveryAcc.id, credit: amt, currency: "YER", exchangeRate: 1, memo: desc, costCenterId: inv.costCenterId },
      ],
    });

    await syncTreasuryBalancesFromGlTx(tx);

    const record = await tx.badDebtWriteOff.create({
      data: {
        tenantSlug: inv.tenantSlug || getActiveTenantSlug(),
        writeOffNumber: recNumber,
        actionType: "RECOVERY",
        customerId: inv.customerId,
        invoiceId: inv.id,
        date: recDate,
        amountBase: amt,
        treasuryId: treasury.id,
        reason: desc,
        journalEntryId: je.id,
        createdById: input.createdById || null,
      },
    });

    return { record, journalEntry: je };
  });
}

// =============================================================================
// 2. IAS 2 LANDED COST ALLOCATION
// =============================================================================

export interface LandedCostLotTarget {
  lotId: string;
  weightKg?: number;
  volumeCbm?: number;
}

export async function allocateLandedCost(input: {
  date?: Date | string;
  allocationMethod?: "VALUE" | "QUANTITY" | "WEIGHT" | "VOLUME";
  fundingSource?: "CLEARING" | "VENDOR_AP" | "TREASURY";
  vendorId?: string | null;
  projectId?: string | null;
  treasuryId?: string | null;
  freightBase?: number;
  customsBase?: number;
  clearanceBase?: number;
  handlingBase?: number;
  targets: LandedCostLotTarget[];
  notes?: string | null;
  createdById?: string | null;
  tenantSlug?: string | null;
  tx?: Prisma.TransactionClient;
}) {
  return runAtomic(input.tx, async (tx) => {
    const freightBase = Math.max(0, round4(toNum(input.freightBase)));
    const customsBase = Math.max(0, round4(toNum(input.customsBase)));
    const clearanceBase = Math.max(0, round4(toNum(input.clearanceBase)));
    const handlingBase = Math.max(0, round4(toNum(input.handlingBase)));
    const totalCost = round4(freightBase + customsBase + clearanceBase + handlingBase);
    if (totalCost <= 0) throw new Error("LANDED_COST_TOTAL_MUST_BE_POSITIVE");
    if (!input.targets || input.targets.length === 0) throw new Error("LANDED_COST_TARGETS_REQUIRED");

    const method = input.allocationMethod || "VALUE";
    const fundingSource = input.fundingSource || "CLEARING";
    const allocDate = parseDateSafe(input.date);
    const tenantSlug = input.tenantSlug || getActiveTenantSlug();
    const settingsRow = await tx.systemSettings.findUnique({ where: { id: "default" } });
    const ctrl = parseAccountingSettings(settingsRow).controlAccounts;

    const lots = await tx.inventoryLot.findMany({
      where: { id: { in: input.targets.map((t) => t.lotId) } },
    });
    if (lots.length === 0) throw new Error("TARGET_INVENTORY_LOTS_NOT_FOUND");
    const lotItemIds = Array.from(
      new Set(lots.map((l) => l.itemId).filter((id): id is string => Boolean(id)))
    );
    const itemsList =
      lotItemIds.length > 0
        ? await tx.inventoryItem.findMany({
            where: { id: { in: lotItemIds } },
            select: { id: true, inventoryAccountId: true },
          })
        : [];
    const itemById = new Map(itemsList.map((it) => [it.id, it]));
    const targetMap = new Map(input.targets.map((t) => [t.lotId, t]));

    const weights = lots.map((lot) => {
      const targetMeta = targetMap.get(lot.id);
      const qtyInit = Math.max(0, toNum(lot.initialQuantity));
      const unitCost = Math.max(0, toNum(lot.unitCost));
      let basis = 0;
      if (method === "QUANTITY") basis = qtyInit;
      else if (method === "WEIGHT") basis = Math.max(0, toNum(targetMeta?.weightKg, qtyInit));
      else if (method === "VOLUME") basis = Math.max(0, toNum(targetMeta?.volumeCbm, qtyInit));
      else basis = round4(dMul(qtyInit, unitCost, 4));
      return { lot, basis };
    });

    const totalBasis = weights.reduce((s, w) => dAdd(s, w.basis, 4), 0);
    if (totalBasis <= 0) throw new Error("LANDED_COST_BASIS_ZERO");

    const count = await tx.landedCostAllocation.count();
    const allocNumber = `LCA-${allocDate.getUTCFullYear()}-${String(count + 1).padStart(4, "0")}-${crypto
      .randomBytes(2)
      .toString("hex")
      .toUpperCase()}`;

    const invDebitsByAccount = new Map<string, number>();
    let totalCapitalized = 0;
    let totalCogsExpensed = 0;
    let assignedSoFar = 0;

    const lineRecords: Array<{
      lotId: string;
      itemId: string;
      warehouseId: string;
      basisWeight: number;
      allocatedCostBase: number;
      capitalizedBase: number;
      cogsExpensedBase: number;
      qtyOnHandAtAlloc: number;
      qtyInitial: number;
      unitCostBefore: number;
      unitCostAfter: number;
    }> = [];

    for (let idx = 0; idx < weights.length; idx++) {
      const { lot, basis } = weights[idx];
      const isLast = idx === weights.length - 1;
      const allocatedShare = isLast
        ? round4(dSub(totalCost, assignedSoFar, 4))
        : round4(dMul(totalCost, dDiv(basis, totalBasis, 8), 4));
      assignedSoFar = dAdd(assignedSoFar, allocatedShare, 4);

      const qtyInit = Math.max(0, toNum(lot.initialQuantity));
      const qtyOnHand = Math.max(0, Math.min(qtyInit, toNum(lot.currentQuantity)));
      const unitBefore = toNum(lot.unitCost);

      const capitalizedBase =
        qtyOnHand <= 0 || qtyInit <= 0
          ? 0
          : qtyOnHand >= qtyInit - 0.0001
            ? allocatedShare
            : round4(dMul(allocatedShare, dDiv(qtyOnHand, qtyInit, 8), 4));
      const cogsExpensedBase = Math.max(0, round4(dSub(allocatedShare, capitalizedBase, 4)));

      totalCapitalized = dAdd(totalCapitalized, capitalizedBase, 4);
      totalCogsExpensed = dAdd(totalCogsExpensed, cogsExpensedBase, 4);

      if (!lot.itemId || !lot.warehouseId) {
        throw new Error(`LANDED_COST_LOT_MISSING_ITEM_OR_WAREHOUSE:${lot.lotNumber}`);
      }
      const lotItemId = lot.itemId;
      const lotWarehouseId = lot.warehouseId;
      const lotItem = itemById.get(lotItemId);

      let unitAfter = unitBefore;
      if (capitalizedBase > 0 && qtyOnHand > 0) {
        const upliftPerUnit = dDiv(capitalizedBase, qtyOnHand, 6);
        unitAfter = round4(dAdd(unitBefore, upliftPerUnit, 4));
        await tx.inventoryLot.update({
          where: { id: lot.id },
          data: { unitCost: unitAfter },
        });

        const sb = await tx.stockBalance.findUnique({
          where: { itemId_warehouseId: { itemId: lotItemId, warehouseId: lotWarehouseId } },
        });
        if (sb) {
          const sbQty = toNum(sb.onHandBaseQty) || toNum(sb.qtyOnHandBase);
          if (sbQty > 0) {
            const newTotalVal = dAdd(dMul(sbQty, toNum(sb.avgUnitCostBase), 4), capitalizedBase, 4);
            const newAvg = round4(dDiv(newTotalVal, sbQty, 4));
            await tx.stockBalance.update({
              where: { id: sb.id },
              data: { avgUnitCostBase: newAvg },
            });
          }
        }

        const invAccCode = ctrl.inventoryAssetAccount || "113101";
        const invAcc = lotItem?.inventoryAccountId
          ? await tx.account.findUniqueOrThrow({ where: { id: lotItem.inventoryAccountId } })
          : await ensureStandardCoaAccountTx(tx, invAccCode);
        invDebitsByAccount.set(invAcc.id, dAdd(invDebitsByAccount.get(invAcc.id) ?? 0, capitalizedBase, 4));
      }

      lineRecords.push({
        lotId: lot.id,
        itemId: lotItemId,
        warehouseId: lotWarehouseId,
        basisWeight: basis,
        allocatedCostBase: allocatedShare,
        capitalizedBase,
        cogsExpensedBase,
        qtyOnHandAtAlloc: qtyOnHand,
        qtyInitial: qtyInit,
        unitCostBefore: unitBefore,
        unitCostAfter: unitAfter,
      });
    }

    const clearingAcc = await ensureStandardCoaAccountTx(tx, ctrl.landedCostClearingAccount || "215201");
    let linkedVendorBillId: string | null = null;
    let creditAccountId = clearingAcc.id;

    if (fundingSource === "TREASURY") {
      if (!input.treasuryId) throw new Error("TREASURY_ID_REQUIRED_FOR_LANDED_COST");
      const tr = await tx.treasuryAccount.findUnique({ where: { id: input.treasuryId } });
      if (!tr) throw new Error("TREASURY_NOT_FOUND");
      creditAccountId = tr.accountId;
    } else if (fundingSource === "VENDOR_AP") {
      if (!input.vendorId) throw new Error("VENDOR_ID_REQUIRED_FOR_LANDED_COST_AP");
      const projId =
        input.projectId || (await tx.project.findFirst({ orderBy: { createdAt: "asc" } }))?.id;
      if (!projId) throw new Error("PROJECT_REQUIRED_FOR_LANDED_COST_BILL");
      const billRes = await postVendorBill({
        vendorId: input.vendorId,
        projectId: projId,
        totalAmount: totalCost,
        currency: "YER",
        date: allocDate,
        debitAccountId: clearingAcc.id,
        notes: input.notes || `فاتورة تكاليف استيراد وشحن (${allocNumber})`,
        createdById: input.createdById || undefined,
        skipApprovalCheck: true,
        tenantSlug,
        tx,
      });
      linkedVendorBillId = billRes.bill.id;
      creditAccountId = clearingAcc.id;
    }

    const lines: JournalLineInput[] = [];
    for (const [accId, amt] of invDebitsByAccount.entries()) {
      if (amt > 0) {
        lines.push({
          accountId: accId,
          debit: round4(amt),
          memo: `رسملة تكاليف شحن وجمارك (${allocNumber})`,
        });
      }
    }
    if (totalCogsExpensed > 0.005) {
      const cogsAcc = await ensureStandardCoaAccountTx(tx, ctrl.cogsInventoryAccount || "512201");
      lines.push({
        accountId: cogsAcc.id,
        debit: round4(totalCogsExpensed),
        memo: `نصيب الوحدات المباعة من تكاليف الشحن والجمارك (${allocNumber})`,
      });
    }
    lines.push({
      accountId: creditAccountId,
      credit: totalCost,
      memo: `مقابل توزيع تكاليف الاستيراد والشحن (${allocNumber})`,
    });

    const je = await postJournalEntry({
      tx,
      date: allocDate,
      reference: allocNumber,
      narrationAr: input.notes || `توزيع تكاليف شحن وجمارك ومناولة (${allocNumber})`,
      narrationEn: `Landed Cost Allocation (${allocNumber})`,
      sourceType: "LANDED_COST_ALLOCATION",
      sourceId: allocNumber,
      createdById: input.createdById || undefined,
      skipApprovalCheck: true,
      lines,
    });

    if (fundingSource === "TREASURY") {
      await syncTreasuryBalancesFromGlTx(tx);
    }

    const allocation = await tx.landedCostAllocation.create({
      data: {
        tenantSlug,
        allocationNumber: allocNumber,
        date: allocDate,
        allocationMethod: method,
        fundingSource,
        vendorId: input.vendorId || null,
        vendorBillId: linkedVendorBillId,
        treasuryId: input.treasuryId || null,
        freightBase,
        customsBase,
        clearanceBase,
        handlingBase,
        totalLandedCostBase: totalCost,
        capitalizedInventoryBase: round4(totalCapitalized),
        cogsExpensedBase: round4(totalCogsExpensed),
        status: "POSTED",
        journalEntryId: je.id,
        notes: input.notes?.trim() || null,
        createdById: input.createdById || null,
        lines: {
          create: lineRecords.map((lr) => ({ ...lr, tenantSlug })),
        },
      },
      include: { lines: true },
    });

    return { allocation, journalEntry: je, vendorBillId: linkedVendorBillId };
  });
}

// =============================================================================
// 3. IAS 2 LOWER OF COST OR NET REALIZABLE VALUE (NRV) VALUATION & REVERSAL
// =============================================================================

export async function evaluateAndPostInventoryNrv(input: {
  itemId: string;
  warehouseId: string;
  nrvPerUnitBase: number;
  asOfDate?: Date | string;
  notes?: string | null;
  createdById?: string | null;
  tenantSlug?: string | null;
  tx?: Prisma.TransactionClient;
}) {
  return runAtomic(input.tx, async (tx) => {
    const asOf = parseDateSafe(input.asOfDate);
    const nrvPerUnit = Math.max(0, round4(toNum(input.nrvPerUnitBase)));
    const sb = await tx.stockBalance.findUnique({
      where: { itemId_warehouseId: { itemId: input.itemId, warehouseId: input.warehouseId } },
      include: { item: true, warehouse: true },
    });
    if (!sb) throw new Error("STOCK_BALANCE_NOT_FOUND");

    const qty = Math.max(0, toNum(sb.onHandBaseQty) || toNum(sb.qtyOnHandBase));
    const costPerUnit = Math.max(0, toNum(sb.avgUnitCostBase));
    const requiredWriteDown =
      nrvPerUnit < costPerUnit && qty > 0
        ? round4(dMul(dSub(costPerUnit, nrvPerUnit, 4), qty, 4))
        : 0;

    // Historical active NRV allowance for this (itemId, warehouseId) capped >= 0 (IAS 2.33 never reverses above historical cost)
    const priorRuns = await tx.inventoryNrvValuation.findMany({
      where: { itemId: input.itemId, warehouseId: input.warehouseId, status: "POSTED", asOfDate: { lte: asOf } },
      select: { adjustmentDeltaBase: true },
    });
    const previousWriteDown = Math.max(
      0,
      round4(priorRuns.reduce((s, r) => dAdd(s, toNum(r.adjustmentDeltaBase), 4), 0))
    );
    const delta = round4(dSub(requiredWriteDown, previousWriteDown, 4));

    const settingsRow = await tx.systemSettings.findUnique({ where: { id: "default" } });
    const ctrl = parseAccountingSettings(settingsRow).controlAccounts;
    const nrvAllowAcc = await ensureStandardCoaAccountTx(tx, ctrl.nrvAllowanceAccount || "113901");
    const nrvExpAcc = await ensureStandardCoaAccountTx(tx, ctrl.nrvExpenseAccount || "512401");

    const count = await tx.inventoryNrvValuation.count();
    const valNumber = `NRV-${asOf.getUTCFullYear()}-${String(count + 1).padStart(4, "0")}-${crypto
      .randomBytes(2)
      .toString("hex")
      .toUpperCase()}`;
    const tenantSlug = input.tenantSlug || getActiveTenantSlug();

    let jeId: string | null = null;
    if (Math.abs(delta) > 0.005) {
      const whRow = await tx.warehouse.findUnique({
        where: { id: input.warehouseId },
        select: { costCenterId: true },
      });
      const nrvCcId = whRow?.costCenterId ?? null;
      const desc =
        input.notes?.trim() ||
        (delta > 0
          ? `هبوط تقييم مخزون ${sb.item.nameAr} لصافي القيمة القابلة للتحقق (${valNumber})`
          : `عكس هبوط تقييم مخزون ${sb.item.nameAr} ضمن حدود التكلفة (${valNumber})`);

      const lines: JournalLineInput[] =
        delta > 0
          ? [
              { accountId: nrvExpAcc.id, debit: delta, costCenterId: nrvCcId, memo: desc },
              { accountId: nrvAllowAcc.id, credit: delta, costCenterId: nrvCcId, memo: desc },
            ]
          : [
              { accountId: nrvAllowAcc.id, debit: Math.abs(delta), costCenterId: nrvCcId, memo: desc },
              { accountId: nrvExpAcc.id, credit: Math.abs(delta), costCenterId: nrvCcId, memo: desc },
            ];

      const je = await postJournalEntry({
        tx,
        date: asOf,
        reference: valNumber,
        narrationAr: desc,
        narrationEn: `IAS 2 NRV Valuation (${sb.item.sku})`,
        sourceType: "INVENTORY_NRV_ADJUSTMENT",
        sourceId: valNumber,
        costCenterId: nrvCcId,
        createdById: input.createdById || undefined,
        skipApprovalCheck: true,
        lines,
      });
      jeId = je.id;
    }

    const valuation = await tx.inventoryNrvValuation.create({
      data: {
        tenantSlug,
        valuationNumber: valNumber,
        asOfDate: asOf,
        itemId: input.itemId,
        warehouseId: input.warehouseId,
        qtyOnHandBase: qty,
        costPerUnitBase: costPerUnit,
        nrvPerUnitBase: nrvPerUnit,
        requiredWriteDown,
        previousWriteDown,
        adjustmentDeltaBase: delta,
        status: "POSTED",
        journalEntryId: jeId,
        notes: input.notes?.trim() || null,
        createdById: input.createdById || null,
      },
    });

    return valuation;
  });
}

export async function listIfrs9AndIas2Summaries() {
  const [eclRuns, writeOffs, landedCosts, nrvValuations] = await Promise.all([
    prisma.badDebtProvisionRun.findMany({ orderBy: { asOfDate: "desc" }, take: 30 }),
    prisma.badDebtWriteOff.findMany({ orderBy: { date: "desc" }, take: 50 }),
    prisma.landedCostAllocation.findMany({ include: { lines: true }, orderBy: { date: "desc" }, take: 30 }),
    prisma.inventoryNrvValuation.findMany({ orderBy: { asOfDate: "desc" }, take: 50 }),
  ]);
  return { eclRuns, writeOffs, landedCosts, nrvValuations };
}
