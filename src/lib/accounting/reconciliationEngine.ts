import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { generateFinancialReports } from "@/lib/accounting/ledgerService";
import { reconstructSubledgerOpenPositionsAsOf } from "@/lib/accounting/statutoryReportsEngine";
import { getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import { dAdd, dMul, dSub, round4Decimal, toDecimalNumber } from "@/lib/decimalMath";

type Db = Prisma.TransactionClient | typeof prisma;

export interface ReconciliationSideSummary {
  subLedgerBalance: number;
  glBalance: number;
  variance: number;
  isTied: boolean;
  details: Record<string, number>;
}

export interface SubLedgerReconciliationResult {
  asOfDate: string;
  tenantSlug: string;
  ar: ReconciliationSideSummary;
  ap: ReconciliationSideSummary;
  customerDeposits: ReconciliationSideSummary;
  vendorAdvances: ReconciliationSideSummary;
  inventory: ReconciliationSideSummary & { grnClearingGlBalance: number };
  treasury: ReconciliationSideSummary;
  isAllReconciled: boolean;
}

/**
 * Computes point-in-time tie-out across AR, AP, Inventory (+ GRN/IR Clearing), and Treasury
 * comparing operational sub-ledger documents vs. POSTED General Ledger balances as of `asOfDate`.
 */
export async function runSubLedgerReconciliation(
  params: { asOfDate?: string | Date; tenantSlug?: string } = {},
  client: Db = prisma
): Promise<SubLedgerReconciliationResult> {
  const tenantSlug = (params.tenantSlug || getActiveTenantSlug() || "default").trim().toLowerCase() || "default";
  const asOf = params.asOfDate
    ? (() => {
        const d = new Date(params.asOfDate);
        if (Number.isNaN(d.getTime())) {
          throw new Error("INVALID_AS_OF_DATE");
        }
        if (typeof params.asOfDate === "string" && params.asOfDate.length <= 10) {
          d.setUTCHours(23, 59, 59, 999);
        }
        return d;
      })()
    : new Date();

  const [
    reports,
    arSnapshot,
    apSnapshot,
    stockBalances,
    stockMovements,
    treasuryAccounts,
    postAsOfTreasuryLines,
    grnsUpToAsOf,
    billsUpToAsOf,
    postAsOfLandedCosts,
    nrvValuationsUpToAsOf,
    fxRevalEntriesUpToAsOf,
  ] = await Promise.all([
    generateFinancialReports({ toDate: asOf, includeYearEndClosing: true, client }, client),
    reconstructSubledgerOpenPositionsAsOf(client, { type: "AR", asOfDate: asOf }),
    reconstructSubledgerOpenPositionsAsOf(client, { type: "AP", asOfDate: asOf }),
    client.stockBalance.findMany({
      select: { qtyOnHandBase: true, onHandBaseQty: true, avgUnitCostBase: true },
    }),
    client.stockMovement.findMany({
      where: {
        documentStatus: { notIn: ["VOIDED", "DRAFT", "PENDING_APPROVAL", "REJECTED", "RETURNED_FOR_EDIT", "CANCELLED"] },
      },
      select: {
        id: true,
        baseQtyDelta: true,
        unitCostBase: true,
        referenceType: true,
        referenceId: true,
        createdAt: true,
      },
    }),
    // Include inactive treasuries so any historical/inactive treasury holding a GL balance is never hidden
    client.treasuryAccount.findMany({
      select: { id: true, accountId: true, balanceYER: true },
    }),
    client.journalEntryLine.findMany({
      where: {
        account: { code: { startsWith: "111" } },
        journalEntry: {
          status: "POSTED",
          documentStatus: "POSTED",
          entryType: { not: "YEAR_END_CLOSING" },
          date: { gt: asOf },
        },
      },
      select: { accountId: true, baseDebit: true, baseCredit: true },
    }),
    client.goodsReceipt.findMany({
      where: {
        status: "grn_posted",
        receivedDate: { lte: asOf },
      },
      select: { id: true, purchaseOrderId: true, receivedTotal: true, journalEntryId: true, receivedDate: true },
    }),
    client.vendorBill.findMany({
      where: {
        date: { lte: asOf },
        purchaseOrderId: { not: null },
        status: { notIn: ["VOIDED", "DRAFT", "PENDING_APPROVAL", "REJECTED", "RETURNED_FOR_EDIT", "CANCELLED"] },
        documentStatus: { notIn: ["VOIDED", "DRAFT", "PENDING_APPROVAL", "REJECTED", "RETURNED_FOR_EDIT", "CANCELLED"] },
      },
      select: { purchaseOrderId: true, totalAmount: true },
    }),
    client.landedCostAllocation
      .findMany({
        where: { status: "POSTED", date: { gt: asOf } },
        select: { capitalizedInventoryBase: true },
      })
      .catch(() => [] as Array<{ capitalizedInventoryBase: number | string | { toString(): string } | null }>),
    client.inventoryNrvValuation
      .findMany({
        where: { status: "POSTED", asOfDate: { lte: asOf } },
        select: { itemId: true, warehouseId: true, adjustmentDeltaBase: true },
      })
      .catch(() => [] as Array<{ itemId: string; warehouseId: string; adjustmentDeltaBase: number | string | { toString(): string } | null }>),
    client.journalEntry
      .findMany({
        where: {
          status: "POSTED",
          documentStatus: "POSTED",
          entryType: { not: "YEAR_END_CLOSING" },
          date: { lte: asOf },
          sourceType: { in: ["FX_REVALUATION", "FX_REVALUATION_REVERSAL"] },
        },
        select: { id: true, reversedByEntryId: true, autoReversedByEntryId: true },
      })
      .catch(() => [] as Array<{ id: string; reversedByEntryId: string | null; autoReversedByEntryId: string | null }>),
  ]);

  const fxRevalJeIds = new Set<string>();
  const fxSourceIds = new Set<string>();
  for (const j of fxRevalEntriesUpToAsOf) {
    fxRevalJeIds.add(j.id);
    fxSourceIds.add(j.id);
    if (j.reversedByEntryId) fxRevalJeIds.add(j.reversedByEntryId);
    if (j.autoReversedByEntryId) fxRevalJeIds.add(j.autoReversedByEntryId);
  }
  const fxRevalArApLines =
    fxRevalJeIds.size > 0
      ? await client.journalEntryLine.findMany({
          where: {
            OR: [
              { account: { code: { startsWith: "1121" } } },
              { account: { code: { startsWith: "2111" } } },
            ],
            journalEntry: {
              status: "POSTED",
              documentStatus: "POSTED",
              entryType: { not: "YEAR_END_CLOSING" },
              date: { lte: asOf },
              OR: [
                { id: { in: Array.from(fxRevalJeIds) } },
                { sourceType: "REVERSAL", sourceId: { in: Array.from(fxSourceIds) } },
              ],
            },
          },
          select: {
            account: { select: { code: true } },
            baseDebit: true,
            baseCredit: true,
          },
        })
      : [];

  let arUnrealizedFxRevalBase = 0;
  let apUnrealizedFxRevalBase = 0;
  for (const l of fxRevalArApLines) {
    const dr = toDecimalNumber(l.baseDebit, 0);
    const cr = toDecimalNumber(l.baseCredit, 0);
    if (l.account.code.startsWith("1121")) {
      arUnrealizedFxRevalBase = dAdd(arUnrealizedFxRevalBase, dSub(dr, cr, 4), 4);
    } else if (l.account.code.startsWith("2111")) {
      apUnrealizedFxRevalBase = dAdd(apUnrealizedFxRevalBase, dSub(cr, dr, 4), 4);
    }
  }
  arUnrealizedFxRevalBase = round4Decimal(arUnrealizedFxRevalBase);
  apUnrealizedFxRevalBase = round4Decimal(apUnrealizedFxRevalBase);

  const sumAssetCode = (prefix: string) =>
    round4Decimal(
      reports.balanceSheet.assetLines
        .filter((a) => a.code.startsWith(prefix))
        .reduce((s, a) => dAdd(s, Number(a.balance), 4), 0)
    );
  const sumLiabCode = (prefix: string) =>
    round4Decimal(
      reports.balanceSheet.liabilityLines
        .filter((l) => l.code.startsWith(prefix))
        .reduce((s, l) => dAdd(s, Number(l.balance), 4), 0)
    );

  // AR sub-ledger control 1121xx (open invoices - credit notes - write-offs - legacy unapplied + IAS 21 FX reval) vs GL 1121xx
  const arSubLedger = round4Decimal(dAdd(arSnapshot.glControlOpenBaseTotal, arUnrealizedFxRevalBase, 4));
  const arGl = sumAssetCode("1121");
  const arVariance = round4Decimal(dSub(arSubLedger, arGl, 4));
  const custDepSub = arSnapshot.separatedAdvancesBaseTotal;
  const custDepGl = sumLiabCode("2131");
  const custDepVar = round4Decimal(dSub(custDepSub, custDepGl, 4));

  // AP sub-ledger control 2111xx (+ IAS 21 FX reval) vs GL 2111xx
  const apSubLedger = round4Decimal(dAdd(apSnapshot.glControlOpenBaseTotal, apUnrealizedFxRevalBase, 4));
  const apGl = sumLiabCode("2111");
  const apVariance = round4Decimal(dSub(apSubLedger, apGl, 4));
  const vendAdvSub = apSnapshot.separatedAdvancesBaseTotal;
  const vendAdvGl = sumAssetCode("1141");
  const vendAdvVar = round4Decimal(dSub(vendAdvSub, vendAdvGl, 4));

  // Inventory sub-ledger = live canonical StockBalance minus post-asOf StockMovement cost deltas
  const refIds = Array.from(
    new Set(stockMovements.flatMap((m) => [m.id, m.referenceId]).filter((r): r is string => Boolean(r)))
  );
  const [refInvoices, refBills, refGrns, refJes] =
    refIds.length > 0
      ? await Promise.all([
          client.salesInvoice.findMany({
            where: { OR: [{ invoiceNumber: { in: refIds } }, { id: { in: refIds } }] },
            select: { id: true, invoiceNumber: true, date: true },
          }),
          client.vendorBill.findMany({
            where: { OR: [{ billNumber: { in: refIds } }, { id: { in: refIds } }] },
            select: { id: true, billNumber: true, date: true },
          }),
          client.goodsReceipt.findMany({
            where: { OR: [{ grnNumber: { in: refIds } }, { id: { in: refIds } }] },
            select: { id: true, grnNumber: true, receivedDate: true },
          }),
          client.journalEntry.findMany({
            where: { OR: [{ id: { in: refIds } }, { sourceId: { in: refIds } }, { reference: { in: refIds } }] },
            select: { id: true, sourceId: true, reference: true, date: true },
          }),
        ])
      : [[], [], [], []];

  const refDateMap = new Map<string, Date>();
  for (const inv of refInvoices) {
    refDateMap.set(inv.invoiceNumber, inv.date);
    refDateMap.set(inv.id, inv.date);
  }
  for (const bill of refBills) {
    refDateMap.set(bill.billNumber, bill.date);
    refDateMap.set(bill.id, bill.date);
  }
  for (const grn of refGrns) {
    refDateMap.set(grn.grnNumber, grn.receivedDate);
    refDateMap.set(grn.id, grn.receivedDate);
  }
  for (const je of refJes) {
    if (!refDateMap.has(je.id)) refDateMap.set(je.id, je.date);
    if (je.sourceId && !refDateMap.has(je.sourceId)) refDateMap.set(je.sourceId, je.date);
    if (je.reference && !refDateMap.has(je.reference)) refDateMap.set(je.reference, je.date);
  }

  let postAsOfInvCostDelta = 0;
  for (const m of stockMovements) {
    const effDate =
      (m.referenceId ? refDateMap.get(m.referenceId) : undefined) ??
      refDateMap.get(m.id) ??
      m.createdAt;
    if (effDate.getTime() > asOf.getTime()) {
      postAsOfInvCostDelta = dAdd(
        postAsOfInvCostDelta,
        dMul(toDecimalNumber(m.baseQtyDelta, 0), toDecimalNumber(m.unitCostBase, 0), 4),
        4
      );
    }
  }

  const liveInvSubLedger = round4Decimal(
    stockBalances.reduce((s, sb) => {
      const qty =
        toDecimalNumber(sb.onHandBaseQty, 0) !== 0
          ? toDecimalNumber(sb.onHandBaseQty, 0)
          : toDecimalNumber(sb.qtyOnHandBase, 0);
      return dAdd(s, dMul(qty, toDecimalNumber(sb.avgUnitCostBase, 0), 4), 4);
    }, 0)
  );
  const postAsOfLandedCostCap = round4Decimal(
    postAsOfLandedCosts.reduce((s, lc) => dAdd(s, toDecimalNumber(lc.capitalizedInventoryBase, 0), 4), 0)
  );
  const nrvByPair = new Map<string, number>();
  for (const nv of nrvValuationsUpToAsOf) {
    const k = `${nv.itemId}::${nv.warehouseId}`;
    nrvByPair.set(k, dAdd(nrvByPair.get(k) ?? 0, toDecimalNumber(nv.adjustmentDeltaBase, 0), 4));
  }
  const activeNrvAllowance = round4Decimal(
    Array.from(nrvByPair.values()).reduce((s, val) => dAdd(s, Math.max(0, val), 4), 0)
  );
  const grossInvSubLedger = round4Decimal(
    dSub(dSub(liveInvSubLedger, postAsOfInvCostDelta, 4), postAsOfLandedCostCap, 4)
  );
  const invSubLedger = round4Decimal(dSub(grossInvSubLedger, activeNrvAllowance, 4));
  const invGl = sumAssetCode("113");
  const invVariance = round4Decimal(dSub(invSubLedger, invGl, 4));

  // GRN Clearing (215101) ending balance from rollover-anchored BS / TB (including opening balances)
  const grnClearingGlBalance = sumLiabCode("2151");
  const billedPoIds = new Set(billsUpToAsOf.map((b) => b.purchaseOrderId).filter((id): id is string => Boolean(id)));
  const unbilledGrnsBase = round4Decimal(
    grnsUpToAsOf
      .filter((g) => !billedPoIds.has(g.purchaseOrderId))
      .reduce((s, g) => dAdd(s, toDecimalNumber(g.receivedTotal, 0), 4), 0)
  );

  // Treasury sub-ledger vs GL 111xxx (roll back post-asOf GL deltas per treasury GL account)
  const postAsOfTrDeltaByAcc = new Map<string, number>();
  for (const l of postAsOfTreasuryLines) {
    const delta = dSub(toDecimalNumber(l.baseDebit, 0), toDecimalNumber(l.baseCredit, 0), 4);
    postAsOfTrDeltaByAcc.set(l.accountId, dAdd(postAsOfTrDeltaByAcc.get(l.accountId) ?? 0, delta, 4));
  }
  const treasuryLiveSum = round4Decimal(
    treasuryAccounts.reduce((s, t) => dAdd(s, toDecimalNumber(t.balanceYER, 0), 4), 0)
  );
  const postAsOfTotalTrDelta = round4Decimal(
    treasuryAccounts.reduce((s, t) => dAdd(s, postAsOfTrDeltaByAcc.get(t.accountId) ?? 0, 4), 0)
  );
  const treasurySubLedger = round4Decimal(dSub(treasuryLiveSum, postAsOfTotalTrDelta, 4));
  const treasuryGl = sumAssetCode("111");
  const treasuryVariance = round4Decimal(dSub(treasurySubLedger, treasuryGl, 4));

  const tolerance = 0.01;
  const arTied = Math.abs(arVariance) <= tolerance;
  const apTied = Math.abs(apVariance) <= tolerance;
  const invTied = Math.abs(invVariance) <= tolerance;
  const trTied = Math.abs(treasuryVariance) <= tolerance;

  const custDepTied = Math.abs(custDepVar) <= tolerance;
  const vendAdvTied = Math.abs(vendAdvVar) <= tolerance;

  return {
    asOfDate: asOf.toISOString(),
    tenantSlug,
    ar: {
      subLedgerBalance: arSubLedger,
      glBalance: arGl,
      variance: arVariance,
      isTied: arTied,
      details: {
        openInvoicesBase: arSnapshot.openDocumentsBaseTotal,
        unappliedCreditsBase: arSnapshot.unappliedCreditsBaseTotal,
        separatedCustomerDepositsBase: custDepSub,
        unrealizedFxRevalBase: arUnrealizedFxRevalBase,
      },
    },
    ap: {
      subLedgerBalance: apSubLedger,
      glBalance: apGl,
      variance: apVariance,
      isTied: apTied,
      details: {
        openBillsBase: apSnapshot.openDocumentsBaseTotal,
        unappliedCreditsBase: apSnapshot.unappliedCreditsBaseTotal,
        separatedVendorAdvancesBase: vendAdvSub,
        unrealizedFxRevalBase: apUnrealizedFxRevalBase,
      },
    },
    customerDeposits: {
      subLedgerBalance: custDepSub,
      glBalance: custDepGl,
      variance: custDepVar,
      isTied: custDepTied,
      details: {
        separatedDeposits2131Base: custDepSub,
        glLiability2131Base: custDepGl,
      },
    },
    vendorAdvances: {
      subLedgerBalance: vendAdvSub,
      glBalance: vendAdvGl,
      variance: vendAdvVar,
      isTied: vendAdvTied,
      details: {
        separatedAdvances1141Base: vendAdvSub,
        glAsset1141Base: vendAdvGl,
      },
    },
    inventory: {
      subLedgerBalance: invSubLedger,
      glBalance: invGl,
      variance: invVariance,
      isTied: invTied,
      grnClearingGlBalance,
      details: {
        grossStockValuationBase: grossInvSubLedger,
        nrvAllowanceBase: activeNrvAllowance,
        stockValuationBase: invSubLedger,
        glInventory113Base: invGl,
        grnClearingGlBalance,
        unbilledGrnsBase,
      },
    },
    treasury: {
      subLedgerBalance: treasurySubLedger,
      glBalance: treasuryGl,
      variance: treasuryVariance,
      isTied: trTied,
      details: {
        treasuryAccountsBase: treasurySubLedger,
        glCashBank111Base: treasuryGl,
      },
    },
    isAllReconciled: arTied && apTied && invTied && trTied,
  };
}
