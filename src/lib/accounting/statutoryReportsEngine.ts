import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { generateFinancialReports } from "@/lib/accounting/ledgerService";
import { getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import { dAdd, dDiv, dMul, dSub, round2Decimal, round4Decimal, toDecimalNumber } from "@/lib/decimalMath";

type Db = Prisma.TransactionClient | typeof prisma;

function buildDateFilter(fromDate?: string | Date, toDate?: string | Date): Prisma.DateTimeFilter {
  const df: Prisma.DateTimeFilter = {};
  if (fromDate) df.gte = new Date(fromDate);
  if (toDate) {
    const end = new Date(toDate);
    if (typeof toDate === "string" && toDate.length <= 10) {
      end.setUTCHours(23, 59, 59, 999);
    }
    df.lte = end;
  }
  return df;
}

/**
 * Step 3.1: IAS 7 Cash Flow Statement (Indirect & Direct Methods)
 * Reconciles Net Profit + Working Capital Changes + Investing + Financing to Cash & Bank Balances.
 */
export async function generateCashFlowStatement(
  filters: { fromDate?: string | Date; toDate?: string | Date; projectId?: string; costCenterId?: string } = {},
  client: Db = prisma
) {
  const fromDt = filters.fromDate ? new Date(filters.fromDate) : null;
  const endDt = filters.toDate
    ? (() => {
      const d = new Date(filters.toDate);
      if (typeof filters.toDate === "string" && filters.toDate.length <= 10) {
        d.setUTCHours(23, 59, 59, 999);
      }
      return d;
    })()
    : new Date();

  const openingToDate = fromDt ? new Date(fromDt.getTime() - 1) : null;

  const [periodReports, openingReports, periodLines] = await Promise.all([
    generateFinancialReports({
      fromDate: filters.fromDate,
      toDate: endDt,
      projectId: filters.projectId,
      costCenterId: filters.costCenterId,
    }),
    openingToDate
      ? generateFinancialReports({
        toDate: openingToDate,
        projectId: filters.projectId,
        costCenterId: filters.costCenterId,
      })
      : Promise.resolve(null),
    client.journalEntryLine.findMany({
      where: {
        ...(filters.projectId && filters.projectId !== "ALL" ? { projectId: filters.projectId } : {}),
        ...(filters.costCenterId && filters.costCenterId !== "ALL" ? { costCenterId: filters.costCenterId } : {}),
        journalEntry: {
          status: "POSTED",
          documentStatus: "POSTED",
          entryType: { notIn: ["YEAR_END_CLOSING", "OPENING"] },
          ...(filters.fromDate || filters.toDate ? { date: buildDateFilter(filters.fromDate, endDt) } : {}),
        },
      },
      include: {
        account: { select: { code: true, type: true } },
        journalEntry: { select: { sourceType: true } },
      },
    }),
  ]);

  const sumCode = (lines: Array<{ code: string; balance: number }>, prefix: string) =>
    lines.filter((l) => l.code.startsWith(prefix)).reduce((s, l) => dAdd(s, l.balance, 4), 0);

  const openBs = openingReports?.balanceSheet;
  const closeBs = periodReports.balanceSheet;

  const openingCash = openBs ? round4Decimal(sumCode(openBs.assetLines, "111")) : 0;
  const closingCash = round4Decimal(sumCode(closeBs.assetLines, "111"));

  const openAr = openBs ? sumCode(openBs.assetLines, "112") + sumCode(openBs.assetLines, "114") : 0;
  const closeAr = sumCode(closeBs.assetLines, "112") + sumCode(closeBs.assetLines, "114");
  const changeInReceivables = round4Decimal(dSub(openAr, closeAr, 4)); // Increase in AR is cash outflow

  const openInv = openBs ? sumCode(openBs.assetLines, "113") : 0;
  const closeInv = sumCode(closeBs.assetLines, "113");
  const changeInInventory = round4Decimal(dSub(openInv, closeInv, 4));

  const openAp = openBs ? sumCode(openBs.liabilityLines, "21") : 0;
  const closeAp = sumCode(closeBs.liabilityLines, "21");
  const changeInPayables = round4Decimal(dSub(closeAp, openAp, 4)); // Increase in AP is cash inflow

  let depreciationAndAmortization = 0;
  let assetDisposalGain = 0;
  let assetDisposalLoss = 0;
  for (const line of periodLines) {
    const code = line.account.code;
    if (code.startsWith("533")) {
      depreciationAndAmortization = dAdd(
        depreciationAndAmortization,
        dSub(Number(line.baseDebit), Number(line.baseCredit), 4),
        4
      );
    } else if (code.startsWith("422")) {
      assetDisposalGain = dAdd(
        assetDisposalGain,
        dSub(Number(line.baseCredit), Number(line.baseDebit), 4),
        4
      );
    } else if (code.startsWith("534")) {
      assetDisposalLoss = dAdd(
        assetDisposalLoss,
        dSub(Number(line.baseDebit), Number(line.baseCredit), 4),
        4
      );
    }
  }
  depreciationAndAmortization = round4Decimal(depreciationAndAmortization);
  const disposalGainLossAdjustment = round4Decimal(dSub(assetDisposalLoss, assetDisposalGain, 4));

  const openFixed = openBs ? sumCode(openBs.assetLines, "12") : 0;
  const closeFixed = sumCode(closeBs.assetLines, "12");
  const investingCashFlow = round4Decimal(
    dSub(
      dSub(openFixed, closeFixed, 4),
      dAdd(depreciationAndAmortization, disposalGainLossAdjustment, 4),
      4
    )
  );

  const openEquity = openBs ? openBs.contributedEquity : 0;
  const closeEquity = closeBs.contributedEquity;
  const openNonCurrentLiab = openBs ? sumCode(openBs.liabilityLines, "22") : 0;
  const closeNonCurrentLiab = sumCode(closeBs.liabilityLines, "22");
  const financingCashFlow = round4Decimal(
    dAdd(dSub(closeEquity, openEquity, 4), dSub(closeNonCurrentLiab, openNonCurrentLiab, 4), 4)
  );

  // Exclude prior closing/retained shift if rolled over inside period; true period net profit comes from P&L
  const netProfit = periodReports.incomeStatement.netProfit;
  const indirectOperatingCashFlow = round4Decimal(
    dAdd(
      dAdd(netProfit, dAdd(depreciationAndAmortization, disposalGainLossAdjustment, 4), 4),
      dAdd(changeInReceivables, dAdd(changeInInventory, changeInPayables, 4), 4),
      4
    )
  );
  const netCashFlow = round4Decimal(
    dAdd(indirectOperatingCashFlow, dAdd(investingCashFlow, financingCashFlow, 4), 4)
  );

  // Direct Method from cash-account postings in the period
  let directReceiptsFromCustomers = 0;
  let directPaidToSuppliersAndExpenses = 0;
  let directPaidToEmployees = 0;
  let directFinancingOrCapital = 0;
  let directInvesting = 0;

  for (const line of periodLines) {
    if (!line.account.code.startsWith("111")) continue;
    const netDelta = dSub(Number(line.baseDebit), Number(line.baseCredit), 4);
    const st = (line.journalEntry.sourceType || "").toUpperCase();
    if (st === "TREASURY_TRANSFER") continue; // internal cash movement nets to zero
    if (st.includes("RECEIPT") || st === "BANK_GATEWAY_COLLECTION" || st === "INSTALLMENT") {
      directReceiptsFromCustomers = dAdd(directReceiptsFromCustomers, netDelta, 4);
    } else if (st.includes("WORKER")) {
      directPaidToEmployees = dAdd(directPaidToEmployees, netDelta, 4);
    } else if (st.includes("TREASURY_OPENING") || st.includes("CAPITAL")) {
      directFinancingOrCapital = dAdd(directFinancingOrCapital, netDelta, 4);
    } else if (st.includes("ASSET")) {
      directInvesting = dAdd(directInvesting, netDelta, 4);
    } else if (netDelta >= 0) {
      directReceiptsFromCustomers = dAdd(directReceiptsFromCustomers, netDelta, 4);
    } else {
      directPaidToSuppliersAndExpenses = dAdd(directPaidToSuppliersAndExpenses, netDelta, 4);
    }
  }

  const directOperatingCashFlow = round4Decimal(
    dAdd(directReceiptsFromCustomers, dAdd(directPaidToSuppliersAndExpenses, directPaidToEmployees, 4), 4)
  );

  return {
    filters: periodReports.filters,
    indirectMethod: {
      netProfit,
      adjustments: {
        changeInReceivables,
        changeInInventory,
        changeInPayables,
        depreciationAndAmortization,
        disposalGainLossAdjustment,
      },
      operatingCashFlow: indirectOperatingCashFlow,
      investingCashFlow,
      financingCashFlow,
      netChangeInCash: netCashFlow,
    },
    directMethod: {
      cashReceiptsFromCustomers: round4Decimal(directReceiptsFromCustomers),
      cashPaidToSuppliersAndExpenses: round4Decimal(directPaidToSuppliersAndExpenses),
      cashPaidToEmployees: round4Decimal(directPaidToEmployees),
      operatingCashFlow: directOperatingCashFlow,
      investingCashFlow: round4Decimal(directInvesting),
      financingCashFlow: round4Decimal(directFinancingOrCapital),
    },
    reconciliation: {
      openingCashBalance: openingCash,
      closingCashBalance: closingCash,
      actualCashChange: round4Decimal(dSub(closingCash, openingCash, 4)),
    },
  };
}

/**
 * Step 3.1: Statement of Changes in Equity
 */
export async function generateStatementOfChangesInEquity(
  filters: { fromDate?: string | Date; toDate?: string | Date; projectId?: string } = {}
) {
  const fromDt = filters.fromDate ? new Date(filters.fromDate) : null;
  const openingToDate = fromDt ? new Date(fromDt.getTime() - 1) : null;

  const [periodReports, openingReports] = await Promise.all([
    generateFinancialReports({
      fromDate: filters.fromDate,
      toDate: filters.toDate,
      projectId: filters.projectId,
    }),
    openingToDate
      ? generateFinancialReports({
        toDate: openingToDate,
        projectId: filters.projectId,
      })
      : Promise.resolve(null),
  ]);

  const sumCode = (lines: Array<{ code: string; balance: number }>, prefix: string) =>
    lines.filter((l) => l.code.startsWith(prefix)).reduce((s, l) => dAdd(s, l.balance, 4), 0);

  const openingEquity = openingReports ? openingReports.balanceSheet.totalEquity : 0;
  const openingCapital = openingReports
    ? round4Decimal(sumCode(openingReports.balanceSheet.equityLines, "31"))
    : 0;
  const openingRetainedEarnings = round4Decimal(dSub(openingEquity, openingCapital, 4));

  const closingContributedEquity = periodReports.balanceSheet.contributedEquity;
  const openingContributedEquity = openingReports ? openingReports.balanceSheet.contributedEquity : 0;
  const capitalChanges = round4Decimal(dSub(closingContributedEquity, openingContributedEquity, 4));
  const closingCapital = round4Decimal(sumCode(periodReports.balanceSheet.equityLines, "31"));
  const capDelta = round4Decimal(dSub(closingCapital, openingCapital, 4));
  const capitalAdditions = capDelta > 0 ? capDelta : 0;
  const ownerDrawings = capDelta < 0 ? round4Decimal(Math.abs(capDelta)) : 0;
  const netProfitForPeriod = periodReports.incomeStatement.netProfit;
  const closingEquity = periodReports.balanceSheet.totalEquity;
  const expectedClosing = round4Decimal(
    dAdd(dAdd(openingEquity, capitalChanges, 4), netProfitForPeriod, 4)
  );
  const isReconciled = Math.abs(dSub(expectedClosing, closingEquity, 4)) <= 0.05;

  return {
    openingEquity: round4Decimal(openingEquity),
    openingCapital,
    openingRetainedEarnings,
    capitalAdditions,
    ownerDrawings,
    capitalAndReserveMovements: capitalChanges,
    netProfitForPeriod: round4Decimal(netProfitForPeriod),
    closingEquity: round4Decimal(closingEquity),
    isReconciled,
    equityBreakdown: periodReports.balanceSheet.equityLines,
  };
}

/**
 * Step 3.1: AR & AP Aging Report (uses dueDate ?? date)
 */
export async function generateAgingReport(
  params: { type: "AR" | "AP"; asOfDate?: string | Date; projectId?: string },
  client: Db = prisma
) {
  const asOf = params.asOfDate
    ? (() => {
      const d = new Date(params.asOfDate);
      if (typeof params.asOfDate === "string" && params.asOfDate.length <= 10) {
        d.setUTCHours(23, 59, 59, 999);
      }
      return d;
    })()
    : new Date();

  const bucketFor = (dueDt: Date) => {
    const diffDays = Math.floor((asOf.getTime() - dueDt.getTime()) / (1000 * 60 * 60 * 24));
    if (diffDays <= 0) return "current" as const;
    if (diffDays <= 30) return "days1_30" as const;
    if (diffDays <= 60) return "days31_60" as const;
    if (diffDays <= 90) return "days61_90" as const;
    return "days90Plus" as const;
  };

  type AgingRow = {
    partyId: string;
    partyCode: string;
    partyName: string;
    current: number;
    days1_30: number;
    days31_60: number;
    days61_90: number;
    days90Plus: number;
    grossTotalOpen: number;
    unappliedCredits: number;
    totalOpen: number;
    documentsCount: number;
  };

  const map = new Map<string, AgingRow>();
  const ensureRow = (partyId: string, partyCode: string, partyName: string): AgingRow => {
    const existing = map.get(partyId);
    if (existing) return existing;
    const created: AgingRow = {
      partyId,
      partyCode,
      partyName,
      current: 0,
      days1_30: 0,
      days31_60: 0,
      days61_90: 0,
      days90Plus: 0,
      grossTotalOpen: 0,
      unappliedCredits: 0,
      totalOpen: 0,
      documentsCount: 0,
    };
    map.set(partyId, created);
    return created;
  };

  if (params.type === "AR") {
    const [invoices, creditNotes, receipts] = await Promise.all([
      client.salesInvoice.findMany({
        where: {
          balanceDue: { gt: 0.005 },
          status: { notIn: ["VOIDED", "PENDING_APPROVAL", "REJECTED"] },
          documentStatus: { notIn: ["VOIDED", "PENDING_APPROVAL", "REJECTED"] },
          invoiceType: { not: "CREDIT_NOTE" },
          date: { lte: asOf },
          ...(params.projectId && params.projectId !== "ALL" ? { projectId: params.projectId } : {}),
        },
        include: { customer: { select: { id: true, code: true, nameAr: true } } },
      }),
      client.salesInvoice.findMany({
        where: {
          invoiceType: "CREDIT_NOTE",
          unappliedAmount: { gt: 0.005 },
          status: { notIn: ["VOIDED", "PENDING_APPROVAL", "REJECTED"] },
          documentStatus: "POSTED",
          date: { lte: asOf },
          ...(params.projectId && params.projectId !== "ALL" ? { projectId: params.projectId } : {}),
        },
        include: { customer: { select: { id: true, code: true, nameAr: true } } },
      }),
      client.receiptVoucher.findMany({
        where: {
          unappliedAmount: { gt: 0.005 },
          documentStatus: "POSTED",
          date: { lte: asOf },
          ...(params.projectId && params.projectId !== "ALL" ? { projectId: params.projectId } : {}),
        },
        include: { customer: { select: { id: true, code: true, nameAr: true } } },
      }),
    ]);

    for (const inv of invoices) {
      const due = inv.dueDate || inv.date;
      const bucket = bucketFor(due);
      const amtBase = round4Decimal(dMul(Number(inv.balanceDue), Number(inv.exchangeRate) || 1, 4));
      const row = ensureRow(inv.customerId, inv.customer.code, inv.customer.nameAr);
      row[bucket] = round4Decimal(dAdd(row[bucket], amtBase, 4));
      row.grossTotalOpen = round4Decimal(dAdd(row.grossTotalOpen, amtBase, 4));
      row.totalOpen = row.grossTotalOpen;
      row.documentsCount += 1;
    }

    for (const cn of creditNotes) {
      const creditBase = round4Decimal(dMul(Number(cn.unappliedAmount), Number(cn.exchangeRate) || 1, 4));
      const row = ensureRow(cn.customerId, cn.customer.code, cn.customer.nameAr);
      row.unappliedCredits = round4Decimal(dAdd(row.unappliedCredits, creditBase, 4));
    }

    for (const rc of receipts) {
      if (!rc.customer) continue;
      const creditBase = round4Decimal(dMul(Number(rc.unappliedAmount), Number(rc.exchangeRate) || 1, 4));
      const row = ensureRow(rc.customerId, rc.customer.code, rc.customer.nameAr);
      row.unappliedCredits = round4Decimal(dAdd(row.unappliedCredits, creditBase, 4));
    }
  } else {
    const [bills, debitNotes, payments] = await Promise.all([
      client.vendorBill.findMany({
        where: {
          balanceDue: { gt: 0.005 },
          status: { notIn: ["VOIDED", "PENDING_APPROVAL", "REJECTED"] },
          documentStatus: { notIn: ["VOIDED", "PENDING_APPROVAL", "REJECTED"] },
          billType: { not: "CREDIT_NOTE" },
          date: { lte: asOf },
          ...(params.projectId && params.projectId !== "ALL" ? { projectId: params.projectId } : {}),
        },
        include: { vendor: { select: { id: true, code: true, nameAr: true } } },
      }),
      client.vendorBill.findMany({
        where: {
          billType: "CREDIT_NOTE",
          unappliedAmount: { gt: 0.005 },
          status: { notIn: ["VOIDED", "PENDING_APPROVAL", "REJECTED"] },
          documentStatus: "POSTED",
          date: { lte: asOf },
          ...(params.projectId && params.projectId !== "ALL" ? { projectId: params.projectId } : {}),
        },
        include: { vendor: { select: { id: true, code: true, nameAr: true } } },
      }),
      client.paymentVoucher.findMany({
        where: {
          unappliedAmount: { gt: 0.005 },
          documentStatus: "POSTED",
          date: { lte: asOf },
          ...(params.projectId && params.projectId !== "ALL" ? { projectId: params.projectId } : {}),
        },
        include: { vendor: { select: { id: true, code: true, nameAr: true } } },
      }),
    ]);

    for (const bill of bills) {
      const due = bill.dueDate || bill.date;
      const bucket = bucketFor(due);
      const amtBase = round4Decimal(dMul(Number(bill.balanceDue), Number(bill.exchangeRate) || 1, 4));
      const row = ensureRow(bill.vendorId, bill.vendor.code, bill.vendor.nameAr);
      row[bucket] = round4Decimal(dAdd(row[bucket], amtBase, 4));
      row.grossTotalOpen = round4Decimal(dAdd(row.grossTotalOpen, amtBase, 4));
      row.totalOpen = row.grossTotalOpen;
      row.documentsCount += 1;
    }

    for (const dn of debitNotes) {
      const creditBase = round4Decimal(dMul(Number(dn.unappliedAmount), Number(dn.exchangeRate) || 1, 4));
      const row = ensureRow(dn.vendorId, dn.vendor.code, dn.vendor.nameAr);
      row.unappliedCredits = round4Decimal(dAdd(row.unappliedCredits, creditBase, 4));
    }

    for (const pv of payments) {
      if (!pv.vendor) continue;
      const creditBase = round4Decimal(dMul(Number(pv.unappliedAmount), Number(pv.exchangeRate) || 1, 4));
      const row = ensureRow(pv.vendorId, pv.vendor.code, pv.vendor.nameAr);
      row.unappliedCredits = round4Decimal(dAdd(row.unappliedCredits, creditBase, 4));
    }
  }

  for (const row of map.values()) {
    if (row.unappliedCredits > 0.005) {
      let remCredit = row.unappliedCredits;
      const bucketKeys = ["days90Plus", "days61_90", "days31_60", "days1_30", "current"] as const;
      for (const bk of bucketKeys) {
        if (remCredit <= 0.0001) break;
        const avail = row[bk];
        if (avail <= 0) continue;
        const deduct = Math.min(avail, remCredit);
        row[bk] = round4Decimal(dSub(avail, deduct, 4));
        remCredit = round4Decimal(dSub(remCredit, deduct, 4));
      }
      row.totalOpen = round4Decimal(
        dAdd(
          row.current,
          dAdd(row.days1_30, dAdd(row.days31_60, dAdd(row.days61_90, row.days90Plus, 4), 4), 4),
          4
        )
      );
    }
  }

  const rows = Array.from(map.values()).sort((a, b) => b.totalOpen - a.totalOpen);
  const totals = rows.reduce(
    (acc, r) => ({
      current: round4Decimal(dAdd(acc.current, r.current, 4)),
      days1_30: round4Decimal(dAdd(acc.days1_30, r.days1_30, 4)),
      days31_60: round4Decimal(dAdd(acc.days31_60, r.days31_60, 4)),
      days61_90: round4Decimal(dAdd(acc.days61_90, r.days61_90, 4)),
      days90Plus: round4Decimal(dAdd(acc.days90Plus, r.days90Plus, 4)),
      grossTotalOpen: round4Decimal(dAdd(acc.grossTotalOpen, r.grossTotalOpen, 4)),
      unappliedCredits: round4Decimal(dAdd(acc.unappliedCredits, r.unappliedCredits, 4)),
      totalOpen: round4Decimal(dAdd(acc.totalOpen, r.totalOpen, 4)),
    }),
    {
      current: 0,
      days1_30: 0,
      days31_60: 0,
      days61_90: 0,
      days90Plus: 0,
      grossTotalOpen: 0,
      unappliedCredits: 0,
      totalOpen: 0,
    }
  );

  return { type: params.type, asOfDate: asOf.toISOString(), rows, totals };
}

/**
 * Step 3.1: GL-Derived Customer / Vendor / Account Running-Balance Statement
 */
export async function generateEntityOrAccountStatement(
  params: {
    entityType: "CUSTOMER" | "VENDOR" | "ACCOUNT";
    entityId: string;
    fromDate?: string | Date;
    toDate?: string | Date;
  },
  client: Db = prisma
) {
  let accountId = params.entityId;
  let titleAr = "";
  let code = "";
  let normalCredit = false;

  if (params.entityType === "CUSTOMER") {
    const cust = await client.customer.findUnique({
      where: { id: params.entityId },
      include: { account: { select: { id: true, code: true, nameAr: true } } },
    });
    if (!cust) throw new Error("CUSTOMER_NOT_FOUND");
    accountId = cust.accountId;
    titleAr = cust.nameAr;
    code = cust.code;
  } else if (params.entityType === "VENDOR") {
    const vendor = await client.vendor.findUnique({
      where: { id: params.entityId },
      include: { account: { select: { id: true, code: true, nameAr: true } } },
    });
    if (!vendor) throw new Error("VENDOR_NOT_FOUND");
    accountId = vendor.accountId;
    titleAr = vendor.nameAr;
    code = vendor.code;
    normalCredit = true;
  } else {
    const acc = await client.account.findFirst({
      where: { OR: [{ id: params.entityId }, { code: params.entityId }] },
    });
    if (!acc) throw new Error("ACCOUNT_NOT_FOUND");
    accountId = acc.id;
    titleAr = acc.nameAr;
    code = acc.code;
    normalCredit = acc.type === "LIABILITY" || acc.type === "EQUITY" || acc.type === "REVENUE";
  }

  const fromDt = params.fromDate ? new Date(params.fromDate) : null;
  const endDt = params.toDate
    ? (() => {
      const d = new Date(params.toDate);
      if (typeof params.toDate === "string" && params.toDate.length <= 10) {
        d.setUTCHours(23, 59, 59, 999);
      }
      return d;
    })()
    : null;

  let openingBalance = 0;
  if (fromDt) {
    const priorLines = await client.journalEntryLine.findMany({
      where: {
        accountId,
        journalEntry: {
          status: "POSTED",
          documentStatus: "POSTED",
          entryType: { not: "YEAR_END_CLOSING" },
          date: { lt: fromDt },
        },
      },
      select: { baseDebit: true, baseCredit: true },
    });
    for (const pl of priorLines) {
      const delta = normalCredit
        ? dSub(Number(pl.baseCredit), Number(pl.baseDebit), 4)
        : dSub(Number(pl.baseDebit), Number(pl.baseCredit), 4);
      openingBalance = dAdd(openingBalance, delta, 4);
    }
  }

  const lines = await client.journalEntryLine.findMany({
    where: {
      accountId,
      journalEntry: {
        status: "POSTED",
        documentStatus: "POSTED",
        entryType: { not: "YEAR_END_CLOSING" },
        ...(fromDt || endDt
          ? {
            date: {
              ...(fromDt ? { gte: fromDt } : {}),
              ...(endDt ? { lte: endDt } : {}),
            },
          }
          : {}),
      },
    },
    include: {
      journalEntry: {
        select: {
          id: true,
          entryNumber: true,
          date: true,
          reference: true,
          narrationAr: true,
          sourceType: true,
          sourceId: true,
        },
      },
    },
    orderBy: [{ journalEntry: { date: "asc" } }, { id: "asc" }],
  });

  let runningBalance = round4Decimal(openingBalance);
  const rows = lines.map((l) => {
    const debitBase = Number(l.baseDebit);
    const creditBase = Number(l.baseCredit);
    const delta = normalCredit
      ? dSub(creditBase, debitBase, 4)
      : dSub(debitBase, creditBase, 4);
    runningBalance = round4Decimal(dAdd(runningBalance, delta, 4));
    return {
      lineId: l.id,
      journalEntryId: l.journalEntryId,
      entryNumber: l.journalEntry.entryNumber,
      date: l.journalEntry.date.toISOString(),
      reference: l.journalEntry.reference,
      sourceType: l.journalEntry.sourceType,
      sourceId: l.journalEntry.sourceId,
      memo: l.memo || l.journalEntry.narrationAr,
      currencyCode: l.currencyCode,
      foreignDebit: Number(l.foreignDebit),
      foreignCredit: Number(l.foreignCredit),
      debitBase,
      creditBase,
      runningBalance,
    };
  });

  return {
    entityType: params.entityType,
    accountId,
    code,
    titleAr,
    normalSide: normalCredit ? "CREDIT" : "DEBIT",
    openingBalance: round4Decimal(openingBalance),
    closingBalance: runningBalance,
    rows,
  };
}

/**
 * Step 3.1: Financial Ratios & Liquidity / Profitability Metrics
 */
export async function generateFinancialRatios(filters: {
  fromDate?: string | Date;
  toDate?: string | Date;
  projectId?: string;
} = {}) {
  const reports = await generateFinancialReports(filters);
  const bs = reports.balanceSheet;
  const pl = reports.incomeStatement;

  const currentAssets = bs.assetLines
    .filter((a) => a.code.startsWith("11"))
    .reduce((s, a) => dAdd(s, a.balance, 4), 0);
  const inventoryAssets = bs.assetLines
    .filter((a) => a.code.startsWith("113"))
    .reduce((s, a) => dAdd(s, a.balance, 4), 0);
  const arAssets = bs.assetLines
    .filter((a) => a.code.startsWith("112"))
    .reduce((s, a) => dAdd(s, a.balance, 4), 0);
  const currentLiabilities = bs.liabilityLines
    .filter((l) => l.code.startsWith("21"))
    .reduce((s, l) => dAdd(s, l.balance, 4), 0);
  const apLiabilities = bs.liabilityLines
    .filter((l) => l.code.startsWith("211"))
    .reduce((s, l) => dAdd(s, l.balance, 4), 0);

  const currentRatio = currentLiabilities > 0 ? round2Decimal(dDiv(currentAssets, currentLiabilities, 4)) : 0;
  const quickRatio =
    currentLiabilities > 0
      ? round2Decimal(dDiv(dSub(currentAssets, inventoryAssets, 4), currentLiabilities, 4))
      : 0;
  const grossMarginPct = pl.totalRevenue > 0 ? round2Decimal(dMul(dDiv(pl.grossProfit, pl.totalRevenue, 6), 100, 4)) : 0;
  const netMarginPct = pl.totalRevenue > 0 ? round2Decimal(dMul(dDiv(pl.netProfit, pl.totalRevenue, 6), 100, 4)) : 0;
  const returnOnAssetsPct =
    bs.totalAssets > 0 ? round2Decimal(dMul(dDiv(pl.netProfit, bs.totalAssets, 6), 100, 4)) : 0;
  const debtToEquity = bs.totalEquity > 0 ? round2Decimal(dDiv(bs.totalLiabilities, bs.totalEquity, 4)) : 0;
  const arDaysDso = pl.totalRevenue > 0 ? round2Decimal(dMul(dDiv(arAssets, pl.totalRevenue, 6), 365, 4)) : 0;
  const apDaysDpo = pl.totalCogs > 0 ? round2Decimal(dMul(dDiv(apLiabilities, pl.totalCogs, 6), 365, 4)) : 0;

  return {
    liquidity: {
      currentAssets: round4Decimal(currentAssets),
      currentLiabilities: round4Decimal(currentLiabilities),
      currentRatio,
      quickRatio,
    },
    profitability: {
      grossMarginPct,
      netMarginPct,
      returnOnAssetsPct,
    },
    leverage: {
      debtToEquity,
    },
    efficiency: {
      arDaysDso,
      apDaysDpo,
    },
  };
}

/**
 * Step 3.1: Click-Through Account & Voucher Drill-Down Lines
 */
export async function getAccountDrilldownLines(
  params: {
    accountId?: string;
    accountCode?: string;
    fromDate?: string | Date;
    toDate?: string | Date;
    projectId?: string;
    subProjectId?: string;
    costCenterId?: string;
  },
  client: Db = prisma
) {
  let targetAccIds: string[] = [];
  if (params.accountId) {
    targetAccIds = [params.accountId];
  } else if (params.accountCode) {
    const acc = await client.account.findUnique({ where: { code: params.accountCode } });
    if (acc) {
      if (acc.isPosting) {
        targetAccIds = [acc.id];
      } else {
        // Summary node: include all descendant posting leaves whose code starts with non-zero prefix or parent subtree
        const allAccs = await client.account.findMany({ where: { isPosting: true } });
        const byParent = new Map<string, string[]>();
        const allWithParent = await client.account.findMany({ select: { id: true, parentId: true } });
        for (const a of allWithParent) {
          if (a.parentId) {
            const arr = byParent.get(a.parentId) || [];
            arr.push(a.id);
            byParent.set(a.parentId, arr);
          }
        }
        const descendantIds = new Set<string>([acc.id]);
        const stack = [acc.id];
        while (stack.length > 0) {
          const cur = stack.pop()!;
          for (const childId of byParent.get(cur) || []) {
            if (!descendantIds.has(childId)) {
              descendantIds.add(childId);
              stack.push(childId);
            }
          }
        }
        targetAccIds = allAccs.filter((a) => descendantIds.has(a.id)).map((a) => a.id);
      }
    }
  }

  if (targetAccIds.length === 0) return [];

  const lines = await client.journalEntryLine.findMany({
    where: {
      accountId: { in: targetAccIds },
      ...(params.projectId && params.projectId !== "ALL" ? { projectId: params.projectId } : {}),
      ...(params.subProjectId && params.subProjectId !== "ALL" ? { subProjectId: params.subProjectId } : {}),
      ...(params.costCenterId && params.costCenterId !== "ALL" ? { costCenterId: params.costCenterId } : {}),
      journalEntry: {
        status: "POSTED",
        documentStatus: "POSTED",
        entryType: { not: "YEAR_END_CLOSING" },
        ...(params.fromDate || params.toDate ? { date: buildDateFilter(params.fromDate, params.toDate) } : {}),
      },
    },
    include: {
      account: { select: { code: true, nameAr: true } },
      journalEntry: {
        select: {
          id: true,
          entryNumber: true,
          date: true,
          reference: true,
          narrationAr: true,
          sourceType: true,
          sourceId: true,
        },
      },
      costCenter: { select: { code: true, nameAr: true } },
    },
    orderBy: [{ journalEntry: { date: "desc" } }],
    take: 250,
  });

  return lines.map((l) => ({
    lineId: l.id,
    journalEntryId: l.journalEntryId,
    entryNumber: l.journalEntry.entryNumber,
    date: l.journalEntry.date.toISOString(),
    reference: l.journalEntry.reference,
    narrationAr: l.journalEntry.narrationAr,
    sourceType: l.journalEntry.sourceType,
    sourceId: l.journalEntry.sourceId,
    accountCode: l.account.code,
    accountNameAr: l.account.nameAr,
    costCenterCode: l.costCenter?.code || null,
    costCenterNameAr: l.costCenter?.nameAr || null,
    currencyCode: l.currencyCode,
    debitBase: Number(l.baseDebit),
    creditBase: Number(l.baseCredit),
    memo: l.memo,
  }));
}

export interface StatutoryDisclosureNote {
  number: number;
  titleAr: string;
  titleEn: string;
  summaryAr: string;
  metrics: Record<string, number | string | boolean>;
}

/**
 * Phase 5: Statutory Financial Statement Disclosure Notes (7 Commercial Trading Notes)
 */
export async function generateStatutoryDisclosureNotes(
  filters: {
    fromDate?: string | Date;
    toDate?: string | Date;
    projectId?: string;
    costCenterId?: string;
    tenantSlug?: string;
  } = {},
  client: Db = prisma
): Promise<StatutoryDisclosureNote[]> {
  const tenantSlug =
    (filters.tenantSlug || getActiveTenantSlug() || "default").trim().toLowerCase() || "default";

  const [reports, arAging, apAging, fixedAssets, treasuries, cashFlow, taxRows] = await Promise.all([
    generateFinancialReports({
      fromDate: filters.fromDate,
      toDate: filters.toDate,
      projectId: filters.projectId,
      costCenterId: filters.costCenterId,
    }),
    generateAgingReport({ type: "AR", asOfDate: filters.toDate, projectId: filters.projectId }, client),
    generateAgingReport({ type: "AP", asOfDate: filters.toDate, projectId: filters.projectId }, client),
    client.fixedAsset.findMany({
      where: { tenantSlug },
      select: {
        id: true,
        status: true,
        acquisitionCost: true,
        accumulatedDepreciation: true,
        netBookValue: true,
      },
    }),
    client.treasuryAccount.findMany({
      select: { id: true, nameAr: true, currencyCode: true, balanceYER: true },
    }),
    generateCashFlowStatement(filters, client),
    client.journalEntryLine.findMany({
      where: {
        ...(filters.projectId && filters.projectId !== "ALL" ? { projectId: filters.projectId } : {}),
        ...(filters.costCenterId && filters.costCenterId !== "ALL"
          ? { costCenterId: filters.costCenterId }
          : {}),
        journalEntry: {
          status: "POSTED",
          documentStatus: "POSTED",
          entryType: { notIn: ["YEAR_END_CLOSING", "OPENING"] },
          ...(filters.fromDate || filters.toDate
            ? { date: buildDateFilter(filters.fromDate, filters.toDate) }
            : {}),
        },
        account: { code: { in: ["214101", "114301", "214201"] } },
      },
      include: { account: { select: { code: true } } },
    }),
  ]);

  const bs = reports.balanceSheet;
  const pl = reports.incomeStatement;
  const sumPrefix = (lines: Array<{ code: string; balance: number }>, prefix: string) =>
    round4Decimal(lines.filter((l) => l.code.startsWith(prefix)).reduce((s, l) => dAdd(s, l.balance, 4), 0));

  const cashGl = sumPrefix(bs.assetLines, "111");
  const cashSub = round4Decimal(
    treasuries.reduce((s, t) => dAdd(s, toDecimalNumber(t.balanceYER), 4), 0)
  );
  const arGl = sumPrefix(bs.assetLines, "112");
  const invGl = sumPrefix(bs.assetLines, "113");
  const grnClearing = sumPrefix(bs.liabilityLines, "2151");
  const apGl = sumPrefix(bs.liabilityLines, "211");

  const fixedCostTotal = round4Decimal(
    fixedAssets
      .filter((a) => a.status !== "DISPOSED")
      .reduce((s, a) => dAdd(s, toDecimalNumber(a.acquisitionCost), 4), 0)
  );
  const fixedAccumTotal = round4Decimal(
    fixedAssets
      .filter((a) => a.status !== "DISPOSED")
      .reduce((s, a) => dAdd(s, toDecimalNumber(a.accumulatedDepreciation), 4), 0)
  );
  const fixedNbvTotal = round4Decimal(
    fixedAssets
      .filter((a) => a.status !== "DISPOSED")
      .reduce((s, a) => dAdd(s, toDecimalNumber(a.netBookValue), 4), 0)
  );

  let outputVat = 0;
  let inputVat = 0;
  let whtPayable = 0;
  for (const tl of taxRows) {
    const cr = Number(tl.baseCredit);
    const dr = Number(tl.baseDebit);
    if (tl.account.code === "214101") outputVat = dAdd(outputVat, dSub(cr, dr, 4), 4);
    else if (tl.account.code === "114301") inputVat = dAdd(inputVat, dSub(dr, cr, 4), 4);
    else if (tl.account.code === "214201") whtPayable = dAdd(whtPayable, dSub(cr, dr, 4), 4);
  }
  const netVatPayable = round4Decimal(dSub(outputVat, inputVat, 4));
  const grossMarginPct =
    pl.totalRevenue > 0 ? round2Decimal(dMul(dDiv(pl.grossProfit, pl.totalRevenue, 6), 100, 4)) : 0;

  return [
    {
      number: 1,
      titleAr: "السياسات المحاسبية وأسس إعداد القوائم المالية التجارية",
      titleEn: "Accounting Policies & Basis of Preparation",
      summaryAr:
        "تُعد القوائم المالية وفق نظام القيد المزدوج وأساس الاستحقاق المحاسبي بعملة الأساس (YER) ومعيار التدفقات النقدية IAS 7، مع تقييم المخزون التجاري متعدد الوحدات بطريقة المتوسط المرجح للتكلفة بالوحدة الأساسية وربط استلام المشتريات وإرسالية المبيعات بحسابات التسوية والمطابقة.",
      metrics: {
        baseCurrency: "YER",
        trialBalanceBalanced: reports.balanceSheet.isBalanced,
        inventoryValuationMethod: "Weighted Average Cost (Base Unit)",
        depreciationMethod: "Straight-Line Monthly",
      },
    },
    {
      number: 2,
      titleAr: "النقدية وما في حكمها والخزائن والبنوك والمحافظ",
      titleEn: "Cash, Cashboxes, Banks & Digital Wallets",
      summaryAr:
        "تمثل أرصدة الصناديق والحسابات البنكية والمحافظ الإلكترونية المعترف بها في حسابات 111xxx والمطابقة دورياً مع الأستاذ الفرعي للخزائن.",
      metrics: {
        cashGlBalance: cashGl,
        treasurySubLedgerBalance: cashSub,
        treasuryAccountsCount: treasuries.length,
        operatingCashFlowIas7: cashFlow.indirectMethod.operatingCashFlow,
      },
    },
    {
      number: 3,
      titleAr: "الذمم المدينة التجارية وإشعارات الدائن غير المخصصة",
      titleEn: "Trade Receivables & Unapplied Credits",
      summaryAr:
        "تُعرض ذمم العملاء التجارية (112xxx) بالصافي بعد تنزيل إشعارات الدائن والتحصيلات المقدمة غير المخصصة وفق أقدمية الاستحقاق.",
      metrics: {
        arGlBalance: arGl,
        arGrossOpen: arAging.totals.grossTotalOpen,
        arUnappliedCredits: arAging.totals.unappliedCredits,
        arNetOpen: arAging.totals.totalOpen,
      },
    },
    {
      number: 4,
      titleAr: "المخزون التجاري متعدد الوحدات ومقاصة استلام البضائع (GRN/IR)",
      titleEn: "Commercial Multi-Unit Inventory & GRN Clearing",
      summaryAr:
        "يتضمن المخزون التجاري (113xxx) كافة السلع المتاحة والمحجوزة والمجهزة للإرسال بالوحدة الأساسية، مقابل حساب وسيط استلام البضائع (215101) لحين المطابقة الثلاثية واعتماد فواتير الموردين.",
      metrics: {
        inventoryGlBalance: invGl,
        grnClearingBalance: grnClearing,
      },
    },
    {
      number: 5,
      titleAr: "الأصول الثابتة ومجمع الإهلاك المتراكم",
      titleEn: "Fixed Assets & Accumulated Depreciation",
      summaryAr:
        "تُثبت الأصول الثابتة التجارية (121xxx) بالتكلفة التاريخية وتُهلك شهرياً بطريقة القسط الثابت في مجمع الإهلاك (122101) ومصروف الإهلاك (533101)، مع إثبات أرباح أو خسائر الاستبعاد عند التخريد أو البيع.",
      metrics: {
        totalAssetsCount: fixedAssets.length,
        activeGrossCost: fixedCostTotal,
        accumulatedDepreciation: fixedAccumTotal,
        netBookValue: fixedNbvTotal,
        periodDepreciationExpense: cashFlow.indirectMethod.adjustments.depreciationAndAmortization,
      },
    },
    {
      number: 6,
      titleAr: "الذمم الدائنة التجارية والالتزامات الضريبية (VAT / WHT)",
      titleEn: "Trade Payables & Statutory Tax Obligations",
      summaryAr:
        "تشمل أرصدة الموردين (211xxx) صافي الفواتير المعتمدة بعد إشعارات المدين والدفعات غير المخصصة، إضافة إلى صافي ضريبة القيمة المضافة وضريبة الاستقطاع المستحقة.",
      metrics: {
        apGlBalance: apGl,
        apNetOpen: apAging.totals.totalOpen,
        outputVat: round4Decimal(outputVat),
        inputVat: round4Decimal(inputVat),
        netVatPayable,
        whtPayable: round4Decimal(whtPayable),
      },
    },
    {
      number: 7,
      titleAr: "الإيرادات التجارية وتكلفة البضاعة المباعة والنتائج التشغيلية",
      titleEn: "Commercial Revenue, COGS & Operating Results",
      summaryAr:
        "يعكس بيان الدخل صافي مبيعات الجملة والتجزئة التجارية (41xxxx) مطروحاً منها تكلفة البضاعة المباعة (512xxx) والمصروفات التشغيلية والإدارية ومصروفات الإهلاك.",
      metrics: {
        totalRevenue: pl.totalRevenue,
        totalCogs: pl.totalCogs,
        grossProfit: pl.grossProfit,
        grossMarginPct,
        netProfit: pl.netProfit,
      },
    },
  ];
}

/**
 * Phase 5: Voucher-Level Drill-Down Detail (Journal Entry + Linked Source Document)
 */
export async function getVoucherDrilldownDetail(journalEntryId: string, client: Db = prisma) {
  const entry = await client.journalEntry.findUnique({
    where: { id: journalEntryId },
    include: {
      createdBy: { select: { id: true, name: true, fullName: true } },
      lines: {
        include: {
          account: { select: { id: true, code: true, nameAr: true, nameEn: true } },
          costCenter: { select: { id: true, code: true, nameAr: true } },
        },
        orderBy: { id: "asc" },
      },
    },
  });

  if (!entry) return null;

  let sourceDocument: Record<string, unknown> | null = null;
  const st = (entry.sourceType || "").toUpperCase();
  const sid = entry.sourceId || "";

  if (st === "FIXED_ASSET_ACQUISITION" || st === "FIXED_ASSET_DISPOSAL") {
    const doc = await client.fixedAsset.findFirst({
      where: {
        OR: [
          { acquisitionJournalEntryId: entry.id },
          ...(sid ? [{ id: sid }] : []),
          ...(entry.reference ? [{ assetCode: entry.reference }] : []),
        ],
      },
    });
    if (doc) {
      sourceDocument = {
        kind: st === "FIXED_ASSET_DISPOSAL" ? "استبعاد أصل ثابت" : "إثبات أصل ثابت",
        documentNumber: doc.assetCode,
        date: doc.acquisitionDate.toISOString(),
        partyName: doc.nameAr,
        totalAmount: Number(doc.acquisitionCost),
        netBookValue: Number(doc.netBookValue),
        status: doc.status,
      };
    }
  } else if (st === "FIXED_ASSET_DEPRECIATION") {
    const doc = await client.fixedAssetDepreciation.findFirst({
      where: {
        OR: [{ journalEntryId: entry.id }, ...(sid ? [{ id: sid }] : [])],
      },
      include: { asset: { select: { assetCode: true, nameAr: true } } },
    });
    if (doc) {
      sourceDocument = {
        kind: "إهلاك شهري لأصل ثابت",
        documentNumber: `${doc.asset.assetCode} (${doc.periodCode})`,
        date: doc.depreciationDate.toISOString(),
        partyName: doc.asset.nameAr,
        totalAmount: Number(doc.amount),
        status: doc.status,
      };
    }
  } else if (sid) {
    if (st === "SALES_INVOICE" || st === "CREDIT_NOTE" || st === "SALES_DISPATCH") {
      const doc = await client.salesInvoice.findFirst({
        where: { id: sid },
        include: { customer: { select: { code: true, nameAr: true } } },
      });
      if (doc) {
        sourceDocument = {
          kind: doc.invoiceType === "CREDIT_NOTE" ? "إشعار دائن مبيعات" : "فاتورة مبيعات",
          documentNumber: doc.invoiceNumber,
          date: doc.date.toISOString(),
          partyName: `${doc.customer.code} — ${doc.customer.nameAr}`,
          totalAmount: Number(doc.totalAmount),
          balanceDue: Number(doc.balanceDue),
          currencyCode: doc.currencyCode,
          status: doc.documentStatus,
        };
      }
    } else if (st === "VENDOR_BILL" || st === "DEBIT_NOTE") {
      const doc = await client.vendorBill.findFirst({
        where: { id: sid },
        include: { vendor: { select: { code: true, nameAr: true } } },
      });
      if (doc) {
        sourceDocument = {
          kind: doc.billType === "CREDIT_NOTE" ? "إشعار مدين مشتريات" : "فاتورة مورد",
          documentNumber: doc.billNumber,
          date: doc.date.toISOString(),
          partyName: `${doc.vendor.code} — ${doc.vendor.nameAr}`,
          totalAmount: Number(doc.totalAmount),
          balanceDue: Number(doc.balanceDue),
          currencyCode: doc.currencyCode,
          status: doc.documentStatus,
        };
      }
    } else if (st === "RECEIPT_VOUCHER") {
      const doc = await client.receiptVoucher.findFirst({
        where: { id: sid },
        include: {
          customer: { select: { code: true, nameAr: true } },
          treasury: { select: { nameAr: true } },
        },
      });
      if (doc) {
        sourceDocument = {
          kind: "سند قبض عميل",
          documentNumber: doc.voucherNumber,
          date: doc.date.toISOString(),
          partyName: doc.customer ? `${doc.customer.code} — ${doc.customer.nameAr}` : "تحصيل",
          treasuryName: doc.treasury.nameAr,
          totalAmount: Number(doc.amount),
          currencyCode: doc.currencyCode,
          referenceNumber: doc.referenceNumber,
          status: doc.documentStatus,
        };
      }
    } else if (st === "PAYMENT_VOUCHER") {
      const doc = await client.paymentVoucher.findFirst({
        where: { id: sid },
        include: {
          vendor: { select: { code: true, nameAr: true } },
          treasury: { select: { nameAr: true } },
        },
      });
      if (doc) {
        sourceDocument = {
          kind: "سند صرف مورد",
          documentNumber: doc.voucherNumber,
          date: doc.date.toISOString(),
          partyName: doc.vendor ? `${doc.vendor.code} — ${doc.vendor.nameAr}` : "صرف",
          treasuryName: doc.treasury.nameAr,
          totalAmount: Number(doc.amount),
          currencyCode: doc.currencyCode,
          referenceNumber: doc.referenceNumber,
          status: doc.documentStatus,
        };
      }
    } else if (st === "GOODS_RECEIPT" || st === "GRN") {
      const doc = await client.goodsReceipt.findFirst({
        where: { id: sid },
        include: {
          purchaseOrder: {
            include: { vendor: { select: { code: true, nameAr: true } } },
          },
        },
      });
      if (doc) {
        const v = doc.purchaseOrder?.vendor;
        sourceDocument = {
          kind: "إذن استلام بضائع (GRN)",
          documentNumber: doc.grnNumber,
          date: doc.receivedDate.toISOString(),
          partyName: v ? `${v.code} — ${v.nameAr}` : "مورد",
          totalAmount: Number(doc.receivedTotal),
          status: doc.status,
        };
      }
    } else if (st === "RETURN_SETTLEMENT" || st === "CLIENT_RETURN") {
      const doc = await client.clientReturnRequest.findFirst({ where: { id: sid } });
      if (doc) {
        sourceDocument = {
          kind: "تسوية مرتجع / خصم عميل",
          documentNumber: doc.returnNumber,
          date: doc.createdAt.toISOString(),
          partyName: doc.requestKind,
          totalAmount: Number(doc.totalRequested),
          currencyCode: doc.currency,
          status: doc.status,
        };
      }
    }
  }

  const totalDebit = round4Decimal(
    entry.lines.reduce((s, l) => dAdd(s, Number(l.baseDebit), 4), 0)
  );
  const totalCredit = round4Decimal(
    entry.lines.reduce((s, l) => dAdd(s, Number(l.baseCredit), 4), 0)
  );

  return {
    entry: {
      id: entry.id,
      entryNumber: entry.entryNumber,
      date: entry.date.toISOString(),
      reference: entry.reference,
      narrationAr: entry.narrationAr,
      narrationEn: entry.narrationEn,
      sourceType: entry.sourceType,
      sourceId: entry.sourceId,
      entryType: entry.entryType,
      status: entry.status,
      documentStatus: entry.documentStatus,
      totalDebit,
      totalCredit,
      createdByName: entry.createdBy?.fullName || entry.createdBy?.name || null,
      lines: entry.lines.map((l) => ({
        lineId: l.id,
        journalEntryId: entry.id,
        entryNumber: entry.entryNumber,
        date: entry.date.toISOString(),
        reference: entry.reference,
        narrationAr: entry.narrationAr,
        sourceType: entry.sourceType,
        sourceId: entry.sourceId,
        accountCode: l.account.code,
        accountNameAr: l.account.nameAr,
        costCenterCode: l.costCenter?.code || null,
        costCenterNameAr: l.costCenter?.nameAr || null,
        currencyCode: l.currencyCode,
        debitBase: Number(l.baseDebit),
        creditBase: Number(l.baseCredit),
        memo: l.memo,
      })),
    },
    sourceDocument,
  };
}
