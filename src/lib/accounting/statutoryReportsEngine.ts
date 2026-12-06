import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { generateFinancialReports, getExchangeRateToYER, resolveLatestRolloverAnchorDate } from "@/lib/accounting/ledgerService";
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

  const anchorAtEnd = await resolveLatestRolloverAnchorDate(client, endDt);
  const effectiveFromDt = fromDt ?? anchorAtEnd ?? null;
  const openingToDate = effectiveFromDt ? new Date(effectiveFromDt.getTime() - 1) : null;
  const effectiveFromInput = filters.fromDate ?? (anchorAtEnd ?? undefined);

  const [periodReports, openingReports, periodLines] = await Promise.all([
    generateFinancialReports(
      {
        fromDate: effectiveFromInput,
        toDate: endDt,
        projectId: filters.projectId,
        costCenterId: filters.costCenterId,
        client,
      },
      client
    ),
    openingToDate
      ? generateFinancialReports(
        {
          toDate: openingToDate,
          projectId: filters.projectId,
          costCenterId: filters.costCenterId,
          client,
        },
        client
      )
      : Promise.resolve(null),
    client.journalEntryLine.findMany({
      where: {
        ...(filters.projectId && filters.projectId !== "ALL" ? { projectId: filters.projectId } : {}),
        ...(filters.costCenterId && filters.costCenterId !== "ALL" ? { costCenterId: filters.costCenterId } : {}),
        journalEntry: {
          status: "POSTED",
          documentStatus: "POSTED",
          entryType: { notIn: ["YEAR_END_CLOSING", "OPENING"] },
          ...(effectiveFromInput || filters.toDate ? { date: buildDateFilter(effectiveFromInput, endDt) } : {}),
        },
      },
      include: {
        account: { select: { code: true, type: true } },
        journalEntry: { select: { id: true, sourceType: true } },
      },
    }),
  ]);

  const sumCode = (lines: Array<{ code: string; balance: number }>, prefix: string) =>
    lines.filter((l) => l.code.startsWith(prefix)).reduce((s, l) => dAdd(s, l.balance, 4), 0);
  const sumAssets = (lines: Array<{ code: string; balance: number }>, pred: (code: string) => boolean) =>
    lines.filter((l) => pred(l.code)).reduce((s, l) => dAdd(s, l.balance, 4), 0);
  const sumLiabs = (lines: Array<{ code: string; balance: number }>, pred: (code: string) => boolean) =>
    lines.filter((l) => pred(l.code)).reduce((s, l) => dAdd(s, l.balance, 4), 0);

  const openBs = openingReports?.balanceSheet;
  const closeBs = periodReports.balanceSheet;

  const openingCash = openBs ? round4Decimal(sumCode(openBs.assetLines, "111")) : 0;
  const closingCash = round4Decimal(sumCode(closeBs.assetLines, "111"));

  const openAr = openBs ? sumAssets(openBs.assetLines, (c) => c.startsWith("112") || c.startsWith("114")) : 0;
  const closeAr = sumAssets(closeBs.assetLines, (c) => c.startsWith("112") || c.startsWith("114"));
  const changeInReceivables = round4Decimal(dSub(openAr, closeAr, 4)); // Increase in AR is cash outflow

  const openInv = openBs ? sumCode(openBs.assetLines, "113") : 0;
  const closeInv = sumCode(closeBs.assetLines, "113");
  const changeInInventory = round4Decimal(dSub(openInv, closeInv, 4));

  const isOtherWcAsset = (c: string) => c.startsWith("115") || c.startsWith("13");
  const openOtherWc = openBs ? sumAssets(openBs.assetLines, isOtherWcAsset) : 0;
  const closeOtherWc = sumAssets(closeBs.assetLines, isOtherWcAsset);
  const changeInOtherWorkingCapital = round4Decimal(dSub(openOtherWc, closeOtherWc, 4));

  const openAp = openBs ? sumCode(openBs.liabilityLines, "21") : 0;
  const closeAp = sumCode(closeBs.liabilityLines, "21");
  const changeInPayables = round4Decimal(dSub(closeAp, openAp, 4)); // Increase in AP/21* is cash inflow

  let depreciationAndAmortization = 0;
  let assetDisposalGain = 0;
  let assetDisposalLoss = 0;
  for (const line of periodLines) {
    const code = line.account.code;
    if (code.startsWith("533") || code.startsWith("523")) {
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

  const isNonWcNonCashAsset = (c: string) =>
    !c.startsWith("111") &&
    !c.startsWith("112") &&
    !c.startsWith("113") &&
    !c.startsWith("114") &&
    !c.startsWith("115") &&
    !c.startsWith("13");
  const openFixedAndOtherAssets = openBs ? sumAssets(openBs.assetLines, isNonWcNonCashAsset) : 0;
  const closeFixedAndOtherAssets = sumAssets(closeBs.assetLines, isNonWcNonCashAsset);
  const investingCashFlow = round4Decimal(
    dSub(
      dSub(openFixedAndOtherAssets, closeFixedAndOtherAssets, 4),
      dAdd(depreciationAndAmortization, disposalGainLossAdjustment, 4),
      4
    )
  );

  const openTotalEquity = openBs ? openBs.totalEquity : 0;
  const closeTotalEquity = closeBs.totalEquity;
  const netProfit = periodReports.incomeStatement.netProfit;
  const equityFinancingMovement = round4Decimal(dSub(dSub(closeTotalEquity, openTotalEquity, 4), netProfit, 4));
  const openNonCurrentLiab = openBs ? sumLiabs(openBs.liabilityLines, (c) => !c.startsWith("21")) : 0;
  const closeNonCurrentLiab = sumLiabs(closeBs.liabilityLines, (c) => !c.startsWith("21"));
  const financingCashFlow = round4Decimal(
    dAdd(equityFinancingMovement, dSub(closeNonCurrentLiab, openNonCurrentLiab, 4), 4)
  );

  const indirectOperatingCashFlow = round4Decimal(
    dAdd(
      dAdd(netProfit, dAdd(depreciationAndAmortization, disposalGainLossAdjustment, 4), 4),
      dAdd(
        dAdd(changeInReceivables, changeInInventory, 4),
        dAdd(changeInOtherWorkingCapital, changeInPayables, 4),
        4
      ),
      4
    )
  );
  const netCashFlow = round4Decimal(
    dAdd(indirectOperatingCashFlow, dAdd(investingCashFlow, financingCashFlow, 4), 4)
  );

  // Direct Method from cash-account postings in the period (group TREASURY_TRANSFER so bank fees net cleanly)
  let directReceiptsFromCustomers = 0;
  let directPaidToSuppliersAndExpenses = 0;
  let directPaidToEmployees = 0;
  let directFinancingOrCapital = 0;
  let directInvesting = 0;
  const transferCashByJe = new Map<string, number>();

  for (const line of periodLines) {
    if (!line.account.code.startsWith("111")) continue;
    const netDelta = dSub(Number(line.baseDebit), Number(line.baseCredit), 4);
    const st = (line.journalEntry.sourceType || "").toUpperCase();
    if (st === "TREASURY_TRANSFER") {
      transferCashByJe.set(line.journalEntry.id, dAdd(transferCashByJe.get(line.journalEntry.id) ?? 0, netDelta, 4));
      continue;
    }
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
  for (const transferFeeCashDelta of transferCashByJe.values()) {
    if (Math.abs(transferFeeCashDelta) > 0.0001) {
      directPaidToSuppliersAndExpenses = dAdd(directPaidToSuppliersAndExpenses, transferFeeCashDelta, 4);
    }
  }

  const directOperatingCashFlow = round4Decimal(
    dAdd(directReceiptsFromCustomers, dAdd(directPaidToSuppliersAndExpenses, directPaidToEmployees, 4), 4)
  );
  const directNetCashChange = round4Decimal(
    dAdd(directOperatingCashFlow, dAdd(directInvesting, directFinancingOrCapital, 4), 4)
  );

  return {
    filters: periodReports.filters,
    indirectMethod: {
      netProfit,
      adjustments: {
        changeInReceivables,
        changeInInventory,
        changeInOtherWorkingCapital,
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
      netChangeInCash: directNetCashChange,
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
  const anchorAtEnd = await resolveLatestRolloverAnchorDate(client, endDt);
  const effectiveFromDt = fromDt ?? anchorAtEnd ?? null;
  const openingToDate = effectiveFromDt ? new Date(effectiveFromDt.getTime() - 1) : null;
  const effectiveFromInput = filters.fromDate ?? (anchorAtEnd ?? undefined);

  const [periodReports, openingReports, periodEquityLines, year1OpeningLines] = await Promise.all([
    generateFinancialReports(
      {
        fromDate: effectiveFromInput,
        toDate: endDt,
        projectId: filters.projectId,
        costCenterId: filters.costCenterId,
        client,
      },
      client
    ),
    openingToDate
      ? generateFinancialReports(
        {
          toDate: openingToDate,
          projectId: filters.projectId,
          costCenterId: filters.costCenterId,
          client,
        },
        client
      )
      : Promise.resolve(null),
    client.journalEntryLine.findMany({
      where: {
        ...(filters.projectId && filters.projectId !== "ALL" ? { projectId: filters.projectId } : {}),
        ...(filters.costCenterId && filters.costCenterId !== "ALL" ? { costCenterId: filters.costCenterId } : {}),
        account: { type: "EQUITY" },
        journalEntry: {
          status: "POSTED",
          documentStatus: "POSTED",
          entryType: { notIn: ["YEAR_END_CLOSING", "OPENING"] },
          ...(effectiveFromInput || filters.toDate ? { date: buildDateFilter(effectiveFromInput, endDt) } : {}),
        },
      },
      include: { account: { select: { code: true } } },
    }),
    !openingToDate
      ? client.journalEntryLine.findMany({
        where: {
          ...(filters.projectId && filters.projectId !== "ALL" ? { projectId: filters.projectId } : {}),
          ...(filters.costCenterId && filters.costCenterId !== "ALL" ? { costCenterId: filters.costCenterId } : {}),
          account: { type: "EQUITY" },
          journalEntry: {
            status: "POSTED",
            documentStatus: "POSTED",
            entryType: "OPENING",
            ...(filters.toDate ? { date: buildDateFilter(undefined, endDt) } : {}),
          },
        },
        include: { account: { select: { code: true } } },
      })
      : Promise.resolve([]),
  ]);

  const sumCode = (lines: Array<{ code: string; balance: number }>, prefix: string) =>
    lines.filter((l) => l.code.startsWith(prefix)).reduce((s, l) => dAdd(s, l.balance, 4), 0);

  let openingEquity = 0;
  let openingCapital = 0;
  let openingRetainedEarnings = 0;
  if (openingReports) {
    openingEquity = openingReports.balanceSheet.totalEquity;
    openingCapital = round4Decimal(
      dAdd(
        sumCode(openingReports.balanceSheet.equityLines, "311"),
        sumCode(openingReports.balanceSheet.equityLines, "312"),
        4
      )
    );
    openingRetainedEarnings = round4Decimal(dSub(openingEquity, openingCapital, 4));
  } else if (year1OpeningLines.length > 0) {
    for (const ol of year1OpeningLines) {
      const netCr = dSub(Number(ol.baseCredit), Number(ol.baseDebit), 4);
      openingEquity = dAdd(openingEquity, netCr, 4);
      if (ol.account.code.startsWith("311") || ol.account.code.startsWith("312")) {
        openingCapital = dAdd(openingCapital, netCr, 4);
      }
    }
    openingEquity = round4Decimal(openingEquity);
    openingCapital = round4Decimal(openingCapital);
    openingRetainedEarnings = round4Decimal(dSub(openingEquity, openingCapital, 4));
  }

  let capitalAdditions = 0;
  let ownerDrawings = 0;
  let directRetainedAdjustments = 0;
  for (const el of periodEquityLines) {
    const c = el.account.code;
    const dr = Number(el.baseDebit);
    const cr = Number(el.baseCredit);
    if (c.startsWith("311") || c.startsWith("312")) {
      capitalAdditions = dAdd(capitalAdditions, cr, 4);
      ownerDrawings = dAdd(ownerDrawings, dr, 4);
    } else if (c.startsWith("32")) {
      ownerDrawings = dAdd(ownerDrawings, dSub(dr, cr, 4), 4);
    } else {
      directRetainedAdjustments = dAdd(directRetainedAdjustments, dSub(cr, dr, 4), 4);
    }
  }
  capitalAdditions = round4Decimal(capitalAdditions);
  ownerDrawings = round4Decimal(Math.max(0, ownerDrawings));
  const capitalChanges = round4Decimal(
    dAdd(dSub(capitalAdditions, ownerDrawings, 4), directRetainedAdjustments, 4)
  );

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

const SUBLEDGER_EXCLUDED_STATUSES = [
  "VOIDED",
  "DRAFT",
  "PENDING_APPROVAL",
  "REJECTED",
  "RETURNED_FOR_EDIT",
  "CANCELLED",
];

function safeParseAllocs<T extends Record<string, unknown>>(raw: string | null | undefined): T[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

export interface ReconstructedOpenDocument {
  id: string;
  partyId: string;
  partyCode: string;
  partyName: string;
  date: Date;
  dueDate: Date;
  currency: string;
  bookedRate: number;
  openForeign: number;
  openBase: number;
}

export interface ReconstructedUnappliedCredit {
  id: string;
  partyId: string;
  partyCode: string;
  partyName: string;
  date: Date;
  currency: string;
  rate: number;
  unappliedForeign: number;
  unappliedBase: number;
  accountCode?: string | null;
}

export interface SubledgerOpenPositionsSnapshot {
  asOf: Date;
  openDocuments: ReconstructedOpenDocument[];
  unappliedCredits: ReconstructedUnappliedCredit[];
  openDocumentsBaseTotal: number;
  unappliedCreditsBaseTotal: number;
  separatedAdvancesBaseTotal: number;
  glControlOpenBaseTotal: number;
  netOpenBaseTotal: number;
}

/**
 * Reconstructs point-in-time historical AR or AP open balances as of `asOfDate`.
 * Excludes DRAFT/PENDING_APPROVAL/REJECTED/VOIDED/RETURNED_FOR_EDIT/CANCELLED documents
 * and any linked JournalEntry that is not POSTED or is reversed or dated after `asOfEnd`.
 */
export async function reconstructSubledgerOpenPositionsAsOf(
  client: Db,
  params: {
    asOfDate?: string | Date;
    type: "AR" | "AP";
    projectId?: string;
    costCenterId?: string;
  }
): Promise<SubledgerOpenPositionsSnapshot> {
  const asOfEnd = params.asOfDate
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

  const resolveFxRate = async (currency: string, docRate: Parameters<typeof toDecimalNumber>[0], dt: Date): Promise<number> => {
    const cur = (currency || "YER").toUpperCase();
    if (cur === "YER") return 1;
    const explicit = toDecimalNumber(docRate, 0);
    if (explicit > 0) return explicit;
    return getExchangeRateToYER(client, cur, dt);
  };

  const openDocuments: ReconstructedOpenDocument[] = [];
  const unappliedCredits: ReconstructedUnappliedCredit[] = [];

  const filterValidByJe = async <T extends { journalEntryId: string | null }>(rows: T[]): Promise<T[]> => {
    const jeIds = Array.from(new Set(rows.map((r) => r.journalEntryId).filter((id): id is string => Boolean(id))));
    if (jeIds.length === 0) return rows;
    const jes = await client.journalEntry.findMany({
      where: { id: { in: jeIds } },
      select: { id: true, status: true, documentStatus: true, isReversed: true, date: true },
    });
    const jeMap = new Map(jes.map((j) => [j.id, j]));
    return rows.filter((r) => {
      if (!r.journalEntryId) return true;
      const je = jeMap.get(r.journalEntryId);
      if (!je) return false;
      if (je.status !== "POSTED" || je.documentStatus !== "POSTED" || je.isReversed) return false;
      return je.date.getTime() <= asOfEnd.getTime();
    });
  };

  if (params.type === "AR") {
    const [rawDocs, rawReceipts, rawInstallments, rawPdcs, rawWriteOffs] = await Promise.all([
      client.salesInvoice.findMany({
        where: {
          date: { lte: asOfEnd },
          status: { notIn: SUBLEDGER_EXCLUDED_STATUSES },
          documentStatus: { notIn: SUBLEDGER_EXCLUDED_STATUSES },
          ...(params.projectId && params.projectId !== "ALL" ? { projectId: params.projectId } : {}),
          ...(params.costCenterId && params.costCenterId !== "ALL" ? { costCenterId: params.costCenterId } : {}),
        },
        include: { customer: { select: { id: true, code: true, nameAr: true } } },
      }),
      client.receiptVoucher.findMany({
        where: {
          date: { lte: asOfEnd },
          documentStatus: { notIn: SUBLEDGER_EXCLUDED_STATUSES },
          ...(params.costCenterId && params.costCenterId !== "ALL" ? { costCenterId: params.costCenterId } : {}),
        },
        include: { customer: { select: { id: true, code: true, nameAr: true } } },
      }),
      client.installmentVoucher.findMany({
        where: {
          type: "CUSTOMER_RECEIPT",
        },
        include: {
          saleTransaction: {
            select: {
              sequenceNumber: true,
              journalEntryId: true,
            },
          },
        },
      }),
      client.postDatedCheque.findMany({
        where: {
          direction: "RECEIVABLE",
          issueDate: { lte: asOfEnd },
          status: { not: "CANCELLED" },
        },
      }),
      client.badDebtWriteOff.findMany({
        where: {
          actionType: "WRITE_OFF",
          date: { lte: asOfEnd },
        },
      }),
    ]);

    const asOfYmd = asOfEnd.toISOString().slice(0, 10);
    const datedInstallments = rawInstallments.filter((inst) => {
      const pDate = String(inst.paymentDate || "").slice(0, 10);
      if (!pDate) return false;
      return pDate <= asOfYmd;
    });

    const activePdcs = rawPdcs.filter(
      (p) => !(p.status === "BOUNCED" && p.bouncedAt && p.bouncedAt.getTime() <= asOfEnd.getTime())
    );

    const [validDocs, validReceipts, validInstallments, validPdcs, validWriteOffs] = await Promise.all([
      filterValidByJe(rawDocs),
      filterValidByJe(rawReceipts),
      filterValidByJe(datedInstallments),
      filterValidByJe(activePdcs.map((p) => ({ ...p, journalEntryId: p.issueJournalEntryId }))),
      filterValidByJe(rawWriteOffs),
    ]);

    const invoices = validDocs.filter((d) => d.invoiceType !== "CREDIT_NOTE");
    const creditNotes = validDocs.filter((d) => d.invoiceType === "CREDIT_NOTE");
    const invMap = new Map(invoices.map((i) => [i.id, i]));
    const custMap = new Map(validDocs.map((d) => [d.customerId, d.customer]));
    const invBySeq = new Map<string, (typeof invoices)[number]>();
    const invByJe = new Map<string, (typeof invoices)[number]>();
    for (const inv of invoices) {
      if (inv.sequenceNumber) invBySeq.set(inv.sequenceNumber, inv);
      if (inv.journalEntryId) invByJe.set(inv.journalEntryId, inv);
    }
    const settledInDocCurByInvId = new Map<string, number>();

    for (const inst of validInstallments) {
      const st = inst.saleTransaction;
      const inv =
        (st?.sequenceNumber ? invBySeq.get(st.sequenceNumber) : undefined) ||
        (st?.journalEntryId ? invByJe.get(st.journalEntryId) : undefined);
      if (!inv) continue;
      const amtYer = round4Decimal(toDecimalNumber(inst.amountYER, 0));
      if (amtYer <= 0) continue;
      const iCur = (inv.currency || "YER").toUpperCase();
      const instDate = new Date(`${String(inst.paymentDate).slice(0, 10)}T12:00:00Z`);
      const iSpot = iCur === "YER" ? 1 : await resolveFxRate(iCur, undefined, instDate);
      const amtInv = iCur === "YER" ? amtYer : dDiv(amtYer, iSpot, 4);
      settledInDocCurByInvId.set(inv.id, dAdd(settledInDocCurByInvId.get(inv.id) ?? 0, amtInv, 4));
    }

    for (const r of validReceipts) {
      const rCur = (r.currency || "YER").toUpperCase();
      const rRate = await resolveFxRate(rCur, r.exchangeRate, r.date);
      const parsed = safeParseAllocs<{ invoiceId?: string; amount?: number; appliedAt?: string; settledViaAdvance?: boolean }>(
        r.allocationsJson
      ).filter((a) => {
        if (!a.invoiceId || !(Number(a.amount) > 0)) return false;
        if (a.appliedAt) {
          const apTs = new Date(a.appliedAt).getTime();
          if (!Number.isNaN(apTs) && apTs > asOfEnd.getTime()) return false;
        }
        return true;
      });
      const allocs =
        parsed.length > 0
          ? parsed
          : r.invoiceId && invMap.has(r.invoiceId) && !r.unappliedAccountCode
            ? [{ invoiceId: r.invoiceId, amount: toDecimalNumber(r.amount, 0), appliedAt: undefined, settledViaAdvance: false }]
            : [];

      let allocatedInRcpCur = 0;
      for (const a of allocs) {
        const inv = invMap.get(a.invoiceId!);
        if (!inv) continue;
        const amtRcp = round4Decimal(Number(a.amount) || 0);
        if (amtRcp <= 0) continue;
        const iCur = (inv.currency || "YER").toUpperCase();
        const effDate = a.appliedAt ? new Date(a.appliedAt) : r.date;
        const effRRate = a.settledViaAdvance ? await resolveFxRate(rCur, undefined, effDate) : rRate;
        const iSpot = iCur === rCur ? effRRate : await resolveFxRate(iCur, undefined, effDate);
        const amtInv = iCur === rCur ? amtRcp : dDiv(dMul(amtRcp, effRRate, 4), iSpot, 4);
        settledInDocCurByInvId.set(inv.id, dAdd(settledInDocCurByInvId.get(inv.id) ?? 0, amtInv, 4));
        allocatedInRcpCur = dAdd(allocatedInRcpCur, amtRcp, 4);
      }

      const unappliedRcp = Math.max(0, round4Decimal(dSub(toDecimalNumber(r.amount, 0), allocatedInRcpCur, 4)));
      if (unappliedRcp > 0.005 && r.customer) {
        unappliedCredits.push({
          id: r.id,
          partyId: r.customerId,
          partyCode: r.customer.code,
          partyName: r.customer.nameAr,
          date: r.date,
          currency: rCur,
          rate: rRate,
          unappliedForeign: unappliedRcp,
          unappliedBase: round4Decimal(dMul(unappliedRcp, rRate, 4)),
          accountCode: r.unappliedAccountCode || null,
        });
      }
    }

    for (const pdc of validPdcs) {
      const pCur = (pdc.currencyCode || "YER").toUpperCase();
      const pRate = await resolveFxRate(pCur, pdc.exchangeRate, pdc.issueDate);
      const parsed = safeParseAllocs<{ invoiceId?: string; amount?: number; settledDocAmt?: number }>(pdc.allocationsJson).filter(
        (a) => a.invoiceId && Number(a.amount) > 0
      );
      let allocTotal = 0;
      for (const a of parsed) {
        const inv = invMap.get(a.invoiceId!);
        if (!inv) continue;
        const amtDoc = round4Decimal(Number(a.settledDocAmt ?? a.amount) || 0);
        if (amtDoc > 0) {
          settledInDocCurByInvId.set(inv.id, dAdd(settledInDocCurByInvId.get(inv.id) ?? 0, amtDoc, 4));
        }
        allocTotal = dAdd(allocTotal, Number(a.amount) || 0, 4);
      }
      const unappPdc = Math.max(0, round4Decimal(dSub(toDecimalNumber(pdc.amount, 0), allocTotal, 4)));
      if (unappPdc > 0.005 && pdc.customerId) {
        const cInfo = custMap.get(pdc.customerId);
        unappliedCredits.push({
          id: pdc.id,
          partyId: pdc.customerId,
          partyCode: cInfo?.code || "",
          partyName: cInfo?.nameAr || pdc.pdcNumber,
          date: pdc.issueDate,
          currency: pCur,
          rate: pRate,
          unappliedForeign: unappPdc,
          unappliedBase: round4Decimal(dMul(unappPdc, pRate, 4)),
          accountCode: "213101",
        });
      }
    }

    for (const wo of validWriteOffs) {
      const inv = invMap.get(wo.invoiceId);
      if (!inv) continue;
      const iCur = (inv.currency || "YER").toUpperCase();
      const iRate = toDecimalNumber(inv.exchangeRate, 1) || 1;
      const woBase = round4Decimal(toDecimalNumber(wo.amountBase, 0));
      const amtInv = iCur === "YER" ? woBase : dDiv(woBase, iRate, 4);
      if (amtInv > 0) {
        settledInDocCurByInvId.set(inv.id, dAdd(settledInDocCurByInvId.get(inv.id) ?? 0, amtInv, 4));
      }
    }

    for (const cn of creditNotes) {
      const cnCur = (cn.currency || "YER").toUpperCase();
      const cnRate = await resolveFxRate(cnCur, cn.exchangeRate, cn.date);
      const parsed = safeParseAllocs<{ invoiceId?: string; amount?: number }>(cn.allocationsJson).filter(
        (a) => a.invoiceId && Number(a.amount) > 0
      );
      const allocs =
        parsed.length > 0
          ? parsed
          : cn.originalInvoiceId && invMap.has(cn.originalInvoiceId)
            ? [{ invoiceId: cn.originalInvoiceId, amount: toDecimalNumber(cn.totalAmount, 0) }]
            : [];

      let allocatedInCnCur = 0;
      for (const a of allocs) {
        const inv = invMap.get(a.invoiceId!);
        if (!inv) continue;
        const amtCn = round4Decimal(Number(a.amount) || 0);
        if (amtCn <= 0) continue;
        const iCur = (inv.currency || "YER").toUpperCase();
        const iSpot = iCur === cnCur ? cnRate : await resolveFxRate(iCur, undefined, cn.date);
        const amtInv = iCur === cnCur ? amtCn : dDiv(dMul(amtCn, cnRate, 4), iSpot, 4);
        settledInDocCurByInvId.set(inv.id, dAdd(settledInDocCurByInvId.get(inv.id) ?? 0, amtInv, 4));
        allocatedInCnCur = dAdd(allocatedInCnCur, amtCn, 4);
      }

      const unappliedCn = Math.max(0, round4Decimal(dSub(toDecimalNumber(cn.totalAmount, 0), allocatedInCnCur, 4)));
      if (unappliedCn > 0.005) {
        unappliedCredits.push({
          id: cn.id,
          partyId: cn.customerId,
          partyCode: cn.customer.code,
          partyName: cn.customer.nameAr,
          date: cn.date,
          currency: cnCur,
          rate: cnRate,
          unappliedForeign: unappliedCn,
          unappliedBase: round4Decimal(dMul(unappliedCn, cnRate, 4)),
        });
      }
    }

    for (const inv of invoices) {
      const total = toDecimalNumber(inv.totalAmount, 0);
      const settled = settledInDocCurByInvId.get(inv.id) ?? 0;
      const openForeign = round4Decimal(Math.max(0, dSub(total, settled, 4)));
      if (openForeign <= 0.005) continue;
      const iCur = (inv.currency || "YER").toUpperCase();
      const bookedRate = await resolveFxRate(iCur, inv.exchangeRate, inv.date);
      openDocuments.push({
        id: inv.id,
        partyId: inv.customerId,
        partyCode: inv.customer.code,
        partyName: inv.customer.nameAr,
        date: inv.date,
        dueDate: inv.dueDate || inv.date,
        currency: iCur,
        bookedRate,
        openForeign,
        openBase: round4Decimal(dMul(openForeign, bookedRate, 4)),
      });
    }
  } else {
    const [rawBills, rawPayments, rawBillDispatches, rawPayablePdcs] = await Promise.all([
      client.vendorBill.findMany({
        where: {
          date: { lte: asOfEnd },
          status: { notIn: SUBLEDGER_EXCLUDED_STATUSES },
          documentStatus: { notIn: SUBLEDGER_EXCLUDED_STATUSES },
          ...(params.projectId && params.projectId !== "ALL" ? { projectId: params.projectId } : {}),
          ...(params.costCenterId && params.costCenterId !== "ALL" ? { costCenterId: params.costCenterId } : {}),
        },
        include: { vendor: { select: { id: true, code: true, nameAr: true } } },
      }),
      client.paymentVoucher.findMany({
        where: {
          date: { lte: asOfEnd },
          documentStatus: { notIn: SUBLEDGER_EXCLUDED_STATUSES },
          ...(params.costCenterId && params.costCenterId !== "ALL" ? { costCenterId: params.costCenterId } : {}),
        },
        include: { vendor: { select: { id: true, code: true, nameAr: true } } },
      }),
      client.bankPaymentDispatch.findMany({
        where: {
          sourceVoucherType: "VENDOR_BILL",
          status: { in: ["EXECUTED", "RECONCILED"] },
          createdAt: { lte: asOfEnd },
          ...(params.costCenterId && params.costCenterId !== "ALL" ? { costCenterId: params.costCenterId } : {}),
        },
      }),
      client.postDatedCheque.findMany({
        where: {
          direction: "PAYABLE",
          issueDate: { lte: asOfEnd },
          status: { not: "CANCELLED" },
        },
      }),
    ]);

    const activePayablePdcs = rawPayablePdcs.filter(
      (p) => !(p.status === "BOUNCED" && p.bouncedAt && p.bouncedAt.getTime() <= asOfEnd.getTime())
    );

    const [validBills, validPayments, validPayPdcs] = await Promise.all([
      filterValidByJe(rawBills),
      filterValidByJe(rawPayments),
      filterValidByJe(activePayablePdcs.map((p) => ({ ...p, journalEntryId: p.issueJournalEntryId }))),
    ]);

    const bills = validBills.filter((b) => b.billType !== "CREDIT_NOTE");
    const creditNotes = validBills.filter((b) => b.billType === "CREDIT_NOTE");
    const billMap = new Map(bills.map((b) => [b.id, b]));
    const vendMap = new Map(validBills.map((b) => [b.vendorId, b.vendor]));
    const settledInDocCurByBillId = new Map<string, number>();

    for (const p of validPayments) {
      const pCur = (p.currency || "YER").toUpperCase();
      const pRate = await resolveFxRate(pCur, p.exchangeRate, p.date);
      const parsed = safeParseAllocs<{ billId?: string; amount?: number; appliedAt?: string; settledViaAdvance?: boolean }>(
        p.allocationsJson
      ).filter((a) => {
        if (!a.billId || !(Number(a.amount) > 0)) return false;
        if (a.appliedAt) {
          const apTs = new Date(a.appliedAt).getTime();
          if (!Number.isNaN(apTs) && apTs > asOfEnd.getTime()) return false;
        }
        return true;
      });
      const allocs =
        parsed.length > 0
          ? parsed
          : p.billId && billMap.has(p.billId) && !p.unappliedAccountCode
            ? [{ billId: p.billId, amount: toDecimalNumber(p.amount, 0), appliedAt: undefined, settledViaAdvance: false }]
            : [];

      let allocatedInPayCur = 0;
      for (const a of allocs) {
        const bill = billMap.get(a.billId!);
        if (!bill) continue;
        const amtPay = round4Decimal(Number(a.amount) || 0);
        if (amtPay <= 0) continue;
        const bCur = (bill.currency || "YER").toUpperCase();
        const effDate = a.appliedAt ? new Date(a.appliedAt) : p.date;
        const effPRate = a.settledViaAdvance ? await resolveFxRate(pCur, undefined, effDate) : pRate;
        const bSpot = bCur === pCur ? effPRate : await resolveFxRate(bCur, undefined, effDate);
        const amtBill = bCur === pCur ? amtPay : dDiv(dMul(amtPay, effPRate, 4), bSpot, 4);
        settledInDocCurByBillId.set(bill.id, dAdd(settledInDocCurByBillId.get(bill.id) ?? 0, amtBill, 4));
        allocatedInPayCur = dAdd(allocatedInPayCur, amtPay, 4);
      }

      const unappliedPay = Math.max(0, round4Decimal(dSub(toDecimalNumber(p.amount, 0), allocatedInPayCur, 4)));
      if (unappliedPay > 0.005 && p.vendor) {
        unappliedCredits.push({
          id: p.id,
          partyId: p.vendorId,
          partyCode: p.vendor.code,
          partyName: p.vendor.nameAr,
          date: p.date,
          currency: pCur,
          rate: pRate,
          unappliedForeign: unappliedPay,
          unappliedBase: round4Decimal(dMul(unappliedPay, pRate, 4)),
          accountCode: p.unappliedAccountCode || null,
        });
      }
    }

    for (const pdc of validPayPdcs) {
      const pCur = (pdc.currencyCode || "YER").toUpperCase();
      const pRate = await resolveFxRate(pCur, pdc.exchangeRate, pdc.issueDate);
      const parsed = safeParseAllocs<{ billId?: string; amount?: number; settledDocAmt?: number }>(pdc.allocationsJson).filter(
        (a) => a.billId && Number(a.amount) > 0
      );
      let allocTotal = 0;
      for (const a of parsed) {
        const bill = billMap.get(a.billId!);
        if (!bill) continue;
        const amtDoc = round4Decimal(Number(a.settledDocAmt ?? a.amount) || 0);
        if (amtDoc > 0) {
          settledInDocCurByBillId.set(bill.id, dAdd(settledInDocCurByBillId.get(bill.id) ?? 0, amtDoc, 4));
        }
        allocTotal = dAdd(allocTotal, Number(a.amount) || 0, 4);
      }
      const unappPdc = Math.max(0, round4Decimal(dSub(toDecimalNumber(pdc.amount, 0), allocTotal, 4)));
      if (unappPdc > 0.005 && pdc.vendorId) {
        const vInfo = vendMap.get(pdc.vendorId);
        unappliedCredits.push({
          id: pdc.id,
          partyId: pdc.vendorId,
          partyCode: vInfo?.code || "",
          partyName: vInfo?.nameAr || pdc.pdcNumber,
          date: pdc.issueDate,
          currency: pCur,
          rate: pRate,
          unappliedForeign: unappPdc,
          unappliedBase: round4Decimal(dMul(unappPdc, pRate, 4)),
          accountCode: "114101",
        });
      }
    }

    for (const dsp of rawBillDispatches) {
      const effDate = dsp.executedAt || dsp.createdAt;
      if (effDate.getTime() > asOfEnd.getTime()) continue;
      const targetBill =
        billMap.get(dsp.sourceVoucherId) ||
        bills.find((b) => b.billNumber === dsp.sourceVoucherId);
      if (!targetBill) continue;
      const bCur = (targetBill.currency || "YER").toUpperCase();
      const bRate = await resolveFxRate(bCur, targetBill.exchangeRate, effDate);
      const amtBill = dDiv(toDecimalNumber(dsp.baseAmount, 0), bRate, 4);
      settledInDocCurByBillId.set(targetBill.id, dAdd(settledInDocCurByBillId.get(targetBill.id) ?? 0, amtBill, 4));
    }

    for (const cn of creditNotes) {
      const cnCur = (cn.currency || "YER").toUpperCase();
      const cnRate = await resolveFxRate(cnCur, cn.exchangeRate, cn.date);
      const parsed = safeParseAllocs<{ billId?: string; amount?: number }>(cn.allocationsJson).filter(
        (a) => a.billId && Number(a.amount) > 0
      );
      const allocs =
        parsed.length > 0
          ? parsed
          : cn.originalBillId && billMap.has(cn.originalBillId)
            ? [{ billId: cn.originalBillId, amount: toDecimalNumber(cn.totalAmount, 0) }]
            : [];

      let allocatedInCnCur = 0;
      for (const a of allocs) {
        const bill = billMap.get(a.billId!);
        if (!bill) continue;
        const amtCn = round4Decimal(Number(a.amount) || 0);
        if (amtCn <= 0) continue;
        const bCur = (bill.currency || "YER").toUpperCase();
        const bSpot = bCur === cnCur ? cnRate : await resolveFxRate(bCur, undefined, cn.date);
        const amtBill = bCur === cnCur ? amtCn : dDiv(dMul(amtCn, cnRate, 4), bSpot, 4);
        settledInDocCurByBillId.set(bill.id, dAdd(settledInDocCurByBillId.get(bill.id) ?? 0, amtBill, 4));
        allocatedInCnCur = dAdd(allocatedInCnCur, amtCn, 4);
      }

      const unappliedCn = Math.max(0, round4Decimal(dSub(toDecimalNumber(cn.totalAmount, 0), allocatedInCnCur, 4)));
      if (unappliedCn > 0.005) {
        unappliedCredits.push({
          id: cn.id,
          partyId: cn.vendorId,
          partyCode: cn.vendor.code,
          partyName: cn.vendor.nameAr,
          date: cn.date,
          currency: cnCur,
          rate: cnRate,
          unappliedForeign: unappliedCn,
          unappliedBase: round4Decimal(dMul(unappliedCn, cnRate, 4)),
        });
      }
    }

    for (const bill of bills) {
      const total = toDecimalNumber(bill.totalAmount, 0);
      const settled = settledInDocCurByBillId.get(bill.id) ?? 0;
      const openForeign = round4Decimal(Math.max(0, dSub(total, settled, 4)));
      if (openForeign <= 0.005) continue;
      const bCur = (bill.currency || "YER").toUpperCase();
      const bookedRate = await resolveFxRate(bCur, bill.exchangeRate, bill.date);
      openDocuments.push({
        id: bill.id,
        partyId: bill.vendorId,
        partyCode: bill.vendor.code,
        partyName: bill.vendor.nameAr,
        date: bill.date,
        dueDate: bill.dueDate || bill.date,
        currency: bCur,
        bookedRate,
        openForeign,
        openBase: round4Decimal(dMul(openForeign, bookedRate, 4)),
      });
    }
  }

  const openDocumentsBaseTotal = round4Decimal(
    openDocuments.reduce((s, d) => dAdd(s, d.openBase, 4), 0)
  );
  const unappliedCreditsBaseTotal = round4Decimal(
    unappliedCredits.reduce((s, c) => dAdd(s, c.unappliedBase, 4), 0)
  );
  const isSeparatedAccountCode = (code?: string | null) =>
    Boolean(code && (code.startsWith("2131") || code.startsWith("1141")));
  const separatedAdvancesBaseTotal = round4Decimal(
    unappliedCredits
      .filter((c) => isSeparatedAccountCode(c.accountCode))
      .reduce((s, c) => dAdd(s, c.unappliedBase, 4), 0)
  );
  const controlUnappliedBaseTotal = round4Decimal(
    unappliedCredits
      .filter((c) => !isSeparatedAccountCode(c.accountCode))
      .reduce((s, c) => dAdd(s, c.unappliedBase, 4), 0)
  );
  const glControlOpenBaseTotal = round4Decimal(dSub(openDocumentsBaseTotal, controlUnappliedBaseTotal, 4));
  const netOpenBaseTotal = round4Decimal(dSub(openDocumentsBaseTotal, unappliedCreditsBaseTotal, 4));

  return {
    asOf: asOfEnd,
    openDocuments,
    unappliedCredits,
    openDocumentsBaseTotal,
    unappliedCreditsBaseTotal,
    separatedAdvancesBaseTotal,
    glControlOpenBaseTotal,
    netOpenBaseTotal,
  };
}

/**
 * Step 3.1: Point-in-Time AR & AP Aging Report (uses dueDate ?? date, preserves negative unapplied advances)
 */
export async function generateAgingReport(
  params: { type: "AR" | "AP"; asOfDate?: string | Date; projectId?: string; costCenterId?: string; tenantSlug?: string },
  client: Db = prisma
) {
  const snapshot = await reconstructSubledgerOpenPositionsAsOf(client, {
    type: params.type,
    asOfDate: params.asOfDate,
    projectId: params.projectId,
    costCenterId: params.costCenterId,
  });
  const asOf = snapshot.asOf;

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

  for (const doc of snapshot.openDocuments) {
    const bucket = bucketFor(doc.dueDate);
    const row = ensureRow(doc.partyId, doc.partyCode, doc.partyName);
    row[bucket] = round4Decimal(dAdd(row[bucket], doc.openBase, 4));
    row.grossTotalOpen = round4Decimal(dAdd(row.grossTotalOpen, doc.openBase, 4));
    row.totalOpen = row.grossTotalOpen;
    row.documentsCount += 1;
  }

  for (const credit of snapshot.unappliedCredits) {
    const row = ensureRow(credit.partyId, credit.partyCode, credit.partyName);
    row.unappliedCredits = round4Decimal(dAdd(row.unappliedCredits, credit.unappliedBase, 4));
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
      // Preserve negative net balance on `current` and `totalOpen` for excess unapplied credits/advances
      if (remCredit > 0.0001) {
        row.current = round4Decimal(dSub(row.current, remCredit, 4));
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
export async function generateFinancialRatios(
  filters: {
    fromDate?: string | Date;
    toDate?: string | Date;
    projectId?: string;
    costCenterId?: string;
    subProjectId?: string;
  } = {},
  client: Db = prisma
) {
  const reports = await generateFinancialReports({ ...filters, client }, client);
  const bs = reports.balanceSheet;
  const pl = reports.incomeStatement;

  const endDt = filters.toDate
    ? (() => {
      const d = new Date(filters.toDate);
      if (typeof filters.toDate === "string" && filters.toDate.length <= 10) {
        d.setUTCHours(23, 59, 59, 999);
      }
      return d;
    })()
    : new Date();
  const anchorAtEnd = filters.fromDate ? undefined : await resolveLatestRolloverAnchorDate(client, endDt);
  const effectiveStart = filters.fromDate ? new Date(filters.fromDate) : anchorAtEnd;
  let periodDays = 365;
  if (effectiveStart) {
    const startMid = Date.UTC(effectiveStart.getUTCFullYear(), effectiveStart.getUTCMonth(), effectiveStart.getUTCDate());
    const endMid = Date.UTC(endDt.getUTCFullYear(), endDt.getUTCMonth(), endDt.getUTCDate());
    periodDays = Math.max(1, Math.floor((endMid - startMid) / 86_400_000) + 1);
  }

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
  const arDaysDso = pl.totalRevenue > 0 ? round2Decimal(dMul(dDiv(arAssets, pl.totalRevenue, 6), periodDays, 4)) : 0;
  const apDaysDpo = pl.totalCogs > 0 ? round2Decimal(dMul(dDiv(apLiabilities, pl.totalCogs, 6), periodDays, 4)) : 0;

  return {
    periodDays,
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
  const endDt = filters.toDate
    ? (() => {
      const d = new Date(filters.toDate);
      if (typeof filters.toDate === "string" && filters.toDate.length <= 10) {
        d.setUTCHours(23, 59, 59, 999);
      }
      return d;
    })()
    : null;

  const [reports, arAging, apAging, fixedAssets, histDeprRuns, treasuries, cashFlow, taxRows, enterpriseProfile, sysSettings] = await Promise.all([
    generateFinancialReports(
      {
        fromDate: filters.fromDate,
        toDate: filters.toDate,
        projectId: filters.projectId,
        costCenterId: filters.costCenterId,
        client,
      },
      client
    ),
    generateAgingReport({ type: "AR", asOfDate: filters.toDate, projectId: filters.projectId, costCenterId: filters.costCenterId, tenantSlug }, client),
    generateAgingReport({ type: "AP", asOfDate: filters.toDate, projectId: filters.projectId, costCenterId: filters.costCenterId, tenantSlug }, client),
    client.fixedAsset.findMany({
      where: {
        tenantSlug,
        ...(endDt ? { acquisitionDate: { lte: endDt } } : {}),
      },
      select: {
        id: true,
        status: true,
        depreciationMethod: true,
        acquisitionDate: true,
        disposedAt: true,
        acquisitionCost: true,
        accumulatedDepreciation: true,
        netBookValue: true,
      },
    }),
    client.fixedAssetDepreciation.findMany({
      where: {
        tenantSlug,
        status: "POSTED",
        ...(endDt ? { depreciationDate: { lte: endDt } } : {}),
      },
      select: { assetId: true, amount: true },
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
    client.enterpriseProfile.findFirst({ where: { tenantSlug }, select: { currencyCode: true } }),
    client.systemSettings.findUnique({ where: { id: "default" }, select: { defaultCurrency: true, costingMethod: true } }),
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

  const activeAssetsAsOf = fixedAssets.filter((a) => {
    if (a.status !== "DISPOSED") return true;
    if (endDt && a.disposedAt && a.disposedAt.getTime() > endDt.getTime()) return true;
    return false;
  });
  const accumByAsset = new Map<string, number>();
  for (const r of histDeprRuns) {
    accumByAsset.set(r.assetId, dAdd(accumByAsset.get(r.assetId) ?? 0, toDecimalNumber(r.amount), 4));
  }
  const fixedCostTotal = round4Decimal(
    activeAssetsAsOf.reduce((s, a) => dAdd(s, toDecimalNumber(a.acquisitionCost), 4), 0)
  );
  const fixedAccumTotal = round4Decimal(
    activeAssetsAsOf.reduce(
      (s, a) => dAdd(s, endDt ? (accumByAsset.get(a.id) ?? 0) : toDecimalNumber(a.accumulatedDepreciation), 4),
      0
    )
  );
  const fixedNbvTotal = round4Decimal(Math.max(0, dSub(fixedCostTotal, fixedAccumTotal, 4)));

  const baseCurrency = (enterpriseProfile?.currencyCode || sysSettings?.defaultCurrency || "YER").toUpperCase();
  const costingMethodLabel =
    sysSettings?.costingMethod === "FIFO"
      ? "FIFO (First-In First-Out)"
      : "Weighted Average Cost (Base Unit)";
  const deprMethodCounts = new Map<string, number>();
  for (const a of activeAssetsAsOf) {
    const m = a.depreciationMethod || "STRAIGHT_LINE";
    deprMethodCounts.set(m, (deprMethodCounts.get(m) ?? 0) + 1);
  }
  const predominantDepr =
    Array.from(deprMethodCounts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] || "STRAIGHT_LINE";
  const deprMethodLabel =
    predominantDepr === "DECLINING_BALANCE" ? "Declining Balance Monthly" : "Straight-Line Monthly";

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
        baseCurrency,
        trialBalanceBalanced: reports.trialBalance.isBalanced,
        inventoryValuationMethod: costingMethodLabel,
        depreciationMethod: deprMethodLabel,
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
        totalAssetsCount: activeAssetsAsOf.length,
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
