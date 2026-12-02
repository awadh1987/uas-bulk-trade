import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { generateFinancialReports } from "@/lib/accounting/ledgerService";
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
  inventory: ReconciliationSideSummary & { grnClearingGlBalance: number };
  treasury: ReconciliationSideSummary;
  isAllReconciled: boolean;
}

/**
 * Computes tie-out across AR, AP, Inventory (+ GRN/IR Clearing), and Treasury
 * comparing operational sub-ledger documents vs. POSTED General Ledger balances.
 */
export async function runSubLedgerReconciliation(
  params: { asOfDate?: string | Date; tenantSlug?: string } = {},
  client: Db = prisma
): Promise<SubLedgerReconciliationResult> {
  const tenantSlug = (params.tenantSlug || getActiveTenantSlug() || "default").trim().toLowerCase() || "default";
  const asOf = params.asOfDate
    ? (() => {
        const d = new Date(params.asOfDate);
        if (typeof params.asOfDate === "string" && params.asOfDate.length <= 10) {
          d.setUTCHours(23, 59, 59, 999);
        }
        return d;
      })()
    : new Date();

  const [
    reports,
    openInvoices,
    unappliedSalesCredits,
    unappliedReceipts,
    openBills,
    unappliedVendorCredits,
    unappliedPayments,
    stockBalances,
    treasuryAccounts,
    grnClearingLines,
  ] = await Promise.all([
    generateFinancialReports({ toDate: asOf }),
    client.salesInvoice.findMany({
      where: {
        date: { lte: asOf },
        invoiceType: { not: "CREDIT_NOTE" },
        status: { notIn: ["VOIDED", "PENDING_APPROVAL", "REJECTED"] },
        documentStatus: { notIn: ["VOIDED", "PENDING_APPROVAL", "REJECTED"] },
        balanceDue: { gt: 0.0001 },
      },
      select: { balanceDue: true, exchangeRate: true },
    }),
    client.salesInvoice.findMany({
      where: {
        date: { lte: asOf },
        invoiceType: "CREDIT_NOTE",
        status: { notIn: ["VOIDED", "PENDING_APPROVAL", "REJECTED"] },
        documentStatus: { notIn: ["VOIDED", "PENDING_APPROVAL", "REJECTED"] },
        unappliedAmount: { gt: 0.0001 },
      },
      select: { unappliedAmount: true, exchangeRate: true },
    }),
    client.receiptVoucher.findMany({
      where: {
        date: { lte: asOf },
        documentStatus: "POSTED",
        unappliedAmount: { gt: 0.0001 },
      },
      select: { unappliedAmount: true, exchangeRate: true },
    }),
    client.vendorBill.findMany({
      where: {
        date: { lte: asOf },
        billType: { not: "CREDIT_NOTE" },
        status: { notIn: ["VOIDED", "PENDING_APPROVAL", "REJECTED"] },
        documentStatus: { notIn: ["VOIDED", "PENDING_APPROVAL", "REJECTED"] },
        balanceDue: { gt: 0.0001 },
      },
      select: { balanceDue: true, exchangeRate: true },
    }),
    client.vendorBill.findMany({
      where: {
        date: { lte: asOf },
        billType: "CREDIT_NOTE",
        status: { notIn: ["VOIDED", "PENDING_APPROVAL", "REJECTED"] },
        documentStatus: { notIn: ["VOIDED", "PENDING_APPROVAL", "REJECTED"] },
        unappliedAmount: { gt: 0.0001 },
      },
      select: { unappliedAmount: true, exchangeRate: true },
    }),
    client.paymentVoucher.findMany({
      where: {
        date: { lte: asOf },
        documentStatus: "POSTED",
        unappliedAmount: { gt: 0.0001 },
      },
      select: { unappliedAmount: true, exchangeRate: true },
    }),
    client.stockBalance.findMany({
      select: { qtyOnHandBase: true, onHandBaseQty: true, avgUnitCostBase: true },
    }),
    client.treasuryAccount.findMany({
      where: { isActive: true },
      select: { balanceYER: true },
    }),
    client.journalEntryLine.findMany({
      where: {
        account: { code: { startsWith: "2151" } },
        journalEntry: {
          status: "POSTED",
          documentStatus: "POSTED",
          entryType: { not: "YEAR_END_CLOSING" },
          date: { lte: asOf },
        },
      },
      select: { baseDebit: true, baseCredit: true },
    }),
  ]);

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

  // AR sub-ledger net = open invoices - unapplied credit notes - unapplied receipts
  const openInvoicesBase = round4Decimal(
    openInvoices.reduce((s, inv) => dAdd(s, dMul(toDecimalNumber(inv.balanceDue), toDecimalNumber(inv.exchangeRate, 1), 4), 4), 0)
  );
  const unappliedInvCreditsBase = round4Decimal(
    unappliedSalesCredits.reduce((s, cn) => dAdd(s, dMul(toDecimalNumber(cn.unappliedAmount), toDecimalNumber(cn.exchangeRate, 1), 4), 4), 0)
  );
  const unappliedReceiptsBase = round4Decimal(
    unappliedReceipts.reduce((s, r) => dAdd(s, dMul(toDecimalNumber(r.unappliedAmount), toDecimalNumber(r.exchangeRate, 1), 4), 4), 0)
  );
  const arSubLedger = round4Decimal(dSub(dSub(openInvoicesBase, unappliedInvCreditsBase, 4), unappliedReceiptsBase, 4));
  const arGl = sumAssetCode("1121");
  const arVariance = round4Decimal(dSub(arSubLedger, arGl, 4));

  // AP sub-ledger net = open bills - unapplied vendor credit notes - unapplied payments
  const openBillsBase = round4Decimal(
    openBills.reduce((s, b) => dAdd(s, dMul(toDecimalNumber(b.balanceDue), toDecimalNumber(b.exchangeRate, 1), 4), 4), 0)
  );
  const unappliedBillCreditsBase = round4Decimal(
    unappliedVendorCredits.reduce((s, cn) => dAdd(s, dMul(toDecimalNumber(cn.unappliedAmount), toDecimalNumber(cn.exchangeRate, 1), 4), 4), 0)
  );
  const unappliedPaymentsBase = round4Decimal(
    unappliedPayments.reduce((s, p) => dAdd(s, dMul(toDecimalNumber(p.unappliedAmount), toDecimalNumber(p.exchangeRate, 1), 4), 4), 0)
  );
  const apSubLedger = round4Decimal(dSub(dSub(openBillsBase, unappliedBillCreditsBase, 4), unappliedPaymentsBase, 4));
  const apGl = sumLiabCode("2111");
  const apVariance = round4Decimal(dSub(apSubLedger, apGl, 4));

  // Inventory sub-ledger = sum(onHand * avgUnitCostBase) vs GL 113xxx
  const invSubLedger = round4Decimal(
    stockBalances.reduce((s, sb) => {
      const qty = Math.max(toDecimalNumber(sb.onHandBaseQty), toDecimalNumber(sb.qtyOnHandBase));
      return dAdd(s, dMul(qty, toDecimalNumber(sb.avgUnitCostBase), 4), 4);
    }, 0)
  );
  const invGl = sumAssetCode("113");
  const invVariance = round4Decimal(dSub(invSubLedger, invGl, 4));
  const grnClearingGlBalance = round4Decimal(
    grnClearingLines.reduce((s, l) => dAdd(s, dSub(toDecimalNumber(l.baseCredit), toDecimalNumber(l.baseDebit), 4), 4), 0)
  );

  // Treasury sub-ledger vs GL 111xxx
  const treasurySubLedger = round4Decimal(
    treasuryAccounts.reduce((s, t) => dAdd(s, toDecimalNumber(t.balanceYER), 4), 0)
  );
  const treasuryGl = sumAssetCode("111");
  const treasuryVariance = round4Decimal(dSub(treasurySubLedger, treasuryGl, 4));

  const tolerance = 1;
  const arTied = Math.abs(arVariance) <= tolerance;
  const apTied = Math.abs(apVariance) <= tolerance;
  const invTied = Math.abs(invVariance) <= tolerance;
  const trTied = Math.abs(treasuryVariance) <= tolerance;

  return {
    asOfDate: asOf.toISOString(),
    tenantSlug,
    ar: {
      subLedgerBalance: arSubLedger,
      glBalance: arGl,
      variance: arVariance,
      isTied: arTied,
      details: {
        openInvoicesBase,
        unappliedCreditNotesBase: unappliedInvCreditsBase,
        unappliedReceiptsBase,
      },
    },
    ap: {
      subLedgerBalance: apSubLedger,
      glBalance: apGl,
      variance: apVariance,
      isTied: apTied,
      details: {
        openBillsBase,
        unappliedCreditNotesBase: unappliedBillCreditsBase,
        unappliedPaymentsBase,
      },
    },
    inventory: {
      subLedgerBalance: invSubLedger,
      glBalance: invGl,
      variance: invVariance,
      isTied: invTied,
      grnClearingGlBalance,
      details: {
        stockValuationBase: invSubLedger,
        glInventory113Base: invGl,
        grnClearingGlBalance,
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
