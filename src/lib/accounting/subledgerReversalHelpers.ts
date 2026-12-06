import { Prisma } from "@prisma/client";
import { dAdd, dDiv, dMul, dSub, round4Decimal, toDecimalNumber } from "@/lib/decimalMath";
import {
  ensureControlAccountTx,
  getControlAccountsTx,
  getExchangeRateToYER,
  reverseJournalEntry,
  type JournalLineInput,
} from "@/lib/accounting/ledgerService";
import { ensureStandardCoaAccountTx } from "@/lib/accounting/coaEnsureHelper";
import { computeRealizedFxGainLoss } from "@/lib/multiCurrencyEngine";

export interface InvoiceAllocationEntry {
  invoiceId: string;
  amount: number;
}

export interface BillAllocationEntry {
  billId: string;
  amount: number;
}

export function parseAllocationsJson<T>(raw: string | null | undefined): T[] {
  if (!raw || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

export async function voidOrReverseSubledgerJeTx(
  tx: Prisma.TransactionClient,
  params: {
    journalEntryId: string | null | undefined;
    targetType?: string;
    targetId?: string;
    createdById?: string | null;
    reason: string;
  }
): Promise<{ wasPosted: boolean; wasPending: boolean }> {
  if (!params.journalEntryId) return { wasPosted: false, wasPending: false };
  const je = await tx.journalEntry.findUnique({
    where: { id: params.journalEntryId },
    select: { id: true, status: true, isReversed: true },
  });
  if (!je || je.status === "VOIDED" || je.isReversed) {
    return { wasPosted: false, wasPending: false };
  }
  if (je.status === "PENDING_APPROVAL") {
    await tx.journalEntry.update({
      where: { id: je.id },
      data: { status: "VOIDED", documentStatus: "VOIDED" },
    });
    if (params.targetType && params.targetId) {
      await tx.approvalRequest.updateMany({
        where: { targetType: params.targetType, targetId: params.targetId, status: "PENDING" },
        data: { status: "REJECTED", reviewNotes: params.reason },
      });
    }
    return { wasPosted: false, wasPending: true };
  }
  if (je.status === "POSTED") {
    await reverseJournalEntry({
      tx,
      journalEntryId: je.id,
      createdById: params.createdById ?? undefined,
      reason: params.reason,
      allowSubledgerReversal: true,
    });
    return { wasPosted: true, wasPending: false };
  }
  return { wasPosted: false, wasPending: false };
}

export async function revertReceiptAllocationsTx(
  tx: Prisma.TransactionClient,
  receipt: {
    invoiceId: string | null;
    allocationsJson: string | null;
    amount: Prisma.Decimal | number | string | null;
    currency: string;
    exchangeRate: Prisma.Decimal | number | string | null;
    date: Date;
  }
): Promise<void> {
  const parsed = parseAllocationsJson<InvoiceAllocationEntry>(receipt.allocationsJson).filter(
    (a) => a && a.invoiceId && Number(a.amount) > 0
  );
  const allocs: InvoiceAllocationEntry[] =
    parsed.length > 0
      ? parsed
      : receipt.invoiceId
        ? [{ invoiceId: receipt.invoiceId, amount: toDecimalNumber(receipt.amount, 0) }]
        : [];

  if (allocs.length === 0) return;

  const rcpCurr = (receipt.currency || "YER").toUpperCase();
  const rcpRate =
    toDecimalNumber(receipt.exchangeRate, 0) > 0
      ? toDecimalNumber(receipt.exchangeRate)
      : await getExchangeRateToYER(tx, rcpCurr, receipt.date);

  for (const alloc of allocs) {
    const inv = await tx.salesInvoice.findUnique({ where: { id: alloc.invoiceId } });
    if (!inv) continue;
    const invCurr = (inv.currency || "YER").toUpperCase();
    const invSpotRate =
      invCurr === rcpCurr ? rcpRate : await getExchangeRateToYER(tx, invCurr, receipt.date);
    const revertInInv =
      invCurr === rcpCurr
        ? round4Decimal(alloc.amount)
        : dDiv(dMul(round4Decimal(alloc.amount), rcpRate, 4), invSpotRate, 4);

    const nextPaid = Math.max(0, round4Decimal(dSub(toDecimalNumber(inv.paidAmount, 0), revertInInv, 4)));
    const nextDue = Math.max(0, round4Decimal(dSub(toDecimalNumber(inv.totalAmount, 0), nextPaid, 4)));
    const nextStatus =
      inv.status === "VOIDED"
        ? "VOIDED"
        : nextDue <= 0.005
          ? "PAID"
          : nextPaid > 0.005
            ? "PARTIALLY_PAID"
            : "POSTED";
    await tx.salesInvoice.update({
      where: { id: inv.id },
      data: { paidAmount: nextPaid, balanceDue: nextDue, status: nextStatus },
    });
  }
}

export async function revertPaymentAllocationsTx(
  tx: Prisma.TransactionClient,
  payment: {
    billId: string | null;
    allocationsJson: string | null;
    amount: Prisma.Decimal | number | string | null;
    currency: string;
    exchangeRate: Prisma.Decimal | number | string | null;
    date: Date;
  }
): Promise<void> {
  const parsed = parseAllocationsJson<BillAllocationEntry>(payment.allocationsJson).filter(
    (a) => a && a.billId && Number(a.amount) > 0
  );
  const allocs: BillAllocationEntry[] =
    parsed.length > 0
      ? parsed
      : payment.billId
        ? [{ billId: payment.billId, amount: toDecimalNumber(payment.amount, 0) }]
        : [];

  if (allocs.length === 0) return;

  const payCurr = (payment.currency || "YER").toUpperCase();
  const payRate =
    toDecimalNumber(payment.exchangeRate, 0) > 0
      ? toDecimalNumber(payment.exchangeRate)
      : await getExchangeRateToYER(tx, payCurr, payment.date);

  for (const alloc of allocs) {
    const bill = await tx.vendorBill.findUnique({ where: { id: alloc.billId } });
    if (!bill) continue;
    const billCurr = (bill.currency || "YER").toUpperCase();
    const billSpotRate =
      billCurr === payCurr ? payRate : await getExchangeRateToYER(tx, billCurr, payment.date);
    const revertInBill =
      billCurr === payCurr
        ? round4Decimal(alloc.amount)
        : dDiv(dMul(round4Decimal(alloc.amount), payRate, 4), billSpotRate, 4);

    const nextPaid = Math.max(0, round4Decimal(dSub(toDecimalNumber(bill.paidAmount, 0), revertInBill, 4)));
    const nextDue = Math.max(0, round4Decimal(dSub(toDecimalNumber(bill.totalAmount, 0), nextPaid, 4)));
    const nextStatus =
      bill.status === "VOIDED"
        ? "VOIDED"
        : nextDue <= 0.005
          ? "PAID"
          : nextPaid > 0.005
            ? "PARTIALLY_PAID"
            : "POSTED";
    await tx.vendorBill.update({
      where: { id: bill.id },
      data: { paidAmount: nextPaid, balanceDue: nextDue, status: nextStatus },
    });
  }
}

export async function revertSalesCreditNoteAllocationsTx(
  tx: Prisma.TransactionClient,
  creditNote: {
    id: string;
    allocationsJson: string | null;
    originalInvoiceId: string | null;
    totalAmount: Prisma.Decimal | number | string | null;
  }
): Promise<void> {
  const parsed = parseAllocationsJson<InvoiceAllocationEntry>(creditNote.allocationsJson).filter(
    (a) => a && a.invoiceId && Number(a.amount) > 0
  );
  const allocs: InvoiceAllocationEntry[] =
    parsed.length > 0
      ? parsed
      : creditNote.originalInvoiceId
        ? [{ invoiceId: creditNote.originalInvoiceId, amount: toDecimalNumber(creditNote.totalAmount, 0) }]
        : [];

  for (const alloc of allocs) {
    const origInv = await tx.salesInvoice.findUnique({ where: { id: alloc.invoiceId } });
    if (!origInv || origInv.status === "VOIDED") continue;
    const nextPaid = Math.max(0, round4Decimal(dSub(toDecimalNumber(origInv.paidAmount, 0), Number(alloc.amount), 4)));
    const nextDue = Math.max(0, round4Decimal(dSub(toDecimalNumber(origInv.totalAmount, 0), nextPaid, 4)));
    await tx.salesInvoice.update({
      where: { id: origInv.id },
      data: {
        paidAmount: nextPaid,
        balanceDue: nextDue,
        status: nextDue <= 0.005 ? "PAID" : nextPaid > 0.005 ? "PARTIALLY_PAID" : "POSTED",
      },
    });
  }
}

export async function revertVendorCreditNoteAllocationsTx(
  tx: Prisma.TransactionClient,
  creditNote: {
    id: string;
    allocationsJson: string | null;
    originalBillId: string | null;
    totalAmount: Prisma.Decimal | number | string | null;
  }
): Promise<void> {
  const parsed = parseAllocationsJson<BillAllocationEntry>(creditNote.allocationsJson).filter(
    (a) => a && a.billId && Number(a.amount) > 0
  );
  const allocs: BillAllocationEntry[] =
    parsed.length > 0
      ? parsed
      : creditNote.originalBillId
        ? [{ billId: creditNote.originalBillId, amount: toDecimalNumber(creditNote.totalAmount, 0) }]
        : [];

  for (const alloc of allocs) {
    const origBill = await tx.vendorBill.findUnique({ where: { id: alloc.billId } });
    if (!origBill || origBill.status === "VOIDED") continue;
    const nextPaid = Math.max(0, round4Decimal(dSub(toDecimalNumber(origBill.paidAmount, 0), Number(alloc.amount), 4)));
    const nextDue = Math.max(0, round4Decimal(dSub(toDecimalNumber(origBill.totalAmount, 0), nextPaid, 4)));
    await tx.vendorBill.update({
      where: { id: origBill.id },
      data: {
        paidAmount: nextPaid,
        balanceDue: nextDue,
        status: nextDue <= 0.005 ? "PAID" : nextPaid > 0.005 ? "PARTIALLY_PAID" : "POSTED",
      },
    });
  }
}

/**
 * Re-applies customer receipt allocations and builds AR settlement + realized FX journal lines.
 * Expects old allocations (if amending) to have already been reverted.
 */
export async function applyReceiptAllocationsAndBuildLinesTx(
  tx: Prisma.TransactionClient,
  params: {
    customerId: string;
    customerNameAr: string;
    customerAccountId: string;
    receiptAmount: number;
    currency: string;
    rate: number;
    date: Date;
    voucherNumber: string;
    notes: string | null;
    allocations: InvoiceAllocationEntry[];
    defaultProjectId: string | null;
    defaultSubProjectId: string | null;
    defaultHarvestCycleId: string | null;
    unappliedAccountCode?: string | null;
  }
): Promise<{
  allocList: InvoiceAllocationEntry[];
  unappliedAmount: number;
  arLines: JournalLineInput[];
  fxLine: JournalLineInput | null;
}> {
  const controlAccounts = await getControlAccountsTx(tx);
  const allocMap = new Map<string, number>();
  for (const a of params.allocations) {
    if (!a.invoiceId || Number(a.amount) <= 0) continue;
    allocMap.set(a.invoiceId, dAdd(allocMap.get(a.invoiceId) ?? 0, Number(a.amount), 4));
  }
  const allocList = Array.from(allocMap.entries()).map(([invoiceId, amt]) => ({
    invoiceId,
    amount: round4Decimal(amt),
  }));

  const totalAllocated = allocList.reduce((s, a) => dAdd(s, a.amount, 4), 0);
  if (totalAllocated > params.receiptAmount + 0.01) {
    throw new Error(
      `OVER_ALLOCATION: إجمالي التوزيع على الفواتير (${totalAllocated}) يتجاوز مبلغ سند القبض (${params.receiptAmount}).`
    );
  }
  const unappliedAmount = Math.max(0, round4Decimal(dSub(params.receiptAmount, totalAllocated, 4)));

  const arLines: JournalLineInput[] = [];
  let netFxGain = 0;
  let netFxLoss = 0;

  for (const alloc of allocList) {
    const inv = await tx.salesInvoice.findUnique({ where: { id: alloc.invoiceId } });
    if (!inv) throw new Error(`INVOICE_NOT_FOUND:${alloc.invoiceId}`);
    if (inv.customerId !== params.customerId) throw new Error(`INVOICE_CUSTOMER_MISMATCH:${inv.invoiceNumber}`);
    if (inv.status === "VOIDED" || inv.documentStatus === "VOIDED" || inv.invoiceType === "CREDIT_NOTE") {
      throw new Error(`INVALID_ALLOCATION_TARGET:${inv.invoiceNumber}`);
    }
    const iCurr = (inv.currency || "YER").toUpperCase();
    const invSpotRate =
      iCurr === params.currency ? params.rate : await getExchangeRateToYER(tx, iCurr, params.date);
    const allocBase = dMul(alloc.amount, params.rate, 4);
    const amountInInvCurr = iCurr === params.currency ? alloc.amount : dDiv(allocBase, invSpotRate, 4);
    if (amountInInvCurr > toDecimalNumber(inv.balanceDue, 0) + 0.01) {
      throw new Error(
        `ALLOCATION_EXCEEDS_BALANCE_DUE: المبلغ الموزع (${amountInInvCurr}) يتجاوز الرصيد المستحق على الفاتورة ${inv.invoiceNumber}.`
      );
    }

    let bookedInvRate =
      toDecimalNumber(inv.exchangeRate, 0) > 0 && iCurr !== "YER"
        ? toDecimalNumber(inv.exchangeRate)
        : invSpotRate;
    if (inv.journalEntryId) {
      const invArLine = await tx.journalEntryLine.findFirst({
        where: { journalEntryId: inv.journalEntryId, accountId: params.customerAccountId },
        select: { exchangeRate: true },
      });
      if (invArLine && toDecimalNumber(invArLine.exchangeRate, 0) > 0) {
        bookedInvRate = toDecimalNumber(invArLine.exchangeRate);
      }
    }

    if (iCurr !== "YER" && amountInInvCurr > 0) {
      const effRate = dDiv(allocBase, amountInInvCurr, 6);
      if (Math.abs(effRate - bookedInvRate) > 0.0001) {
        const fx = computeRealizedFxGainLoss({
          foreignAmount: amountInInvCurr,
          bookedRate: bookedInvRate,
          settlementRate: effRate,
          side: "RECEIVABLE",
        });
        netFxGain = dAdd(netFxGain, fx.gainAmount, 4);
        netFxLoss = dAdd(netFxLoss, fx.lossAmount, 4);
        arLines.push({
          accountId: params.customerAccountId,
          credit: amountInInvCurr,
          baseCredit: fx.bookedBase,
          currency: iCurr,
          exchangeRate: bookedInvRate,
          memo: `${params.notes || `تحصيل من العميل ${params.customerNameAr}`} (${inv.invoiceNumber})`,
          projectId: inv.projectId ?? params.defaultProjectId,
          subProjectId: inv.subProjectId ?? params.defaultSubProjectId,
          harvestCycleId: inv.harvestCycleId ?? params.defaultHarvestCycleId,
        });
      } else {
        arLines.push({
          accountId: params.customerAccountId,
          credit: amountInInvCurr,
          baseCredit: allocBase,
          currency: iCurr,
          exchangeRate: effRate,
          memo: `${params.notes || `تحصيل من العميل ${params.customerNameAr}`} (${inv.invoiceNumber})`,
          projectId: inv.projectId ?? params.defaultProjectId,
          subProjectId: inv.subProjectId ?? params.defaultSubProjectId,
          harvestCycleId: inv.harvestCycleId ?? params.defaultHarvestCycleId,
        });
      }
    } else {
      arLines.push({
        accountId: params.customerAccountId,
        credit: allocBase,
        baseCredit: allocBase,
        currency: "YER",
        exchangeRate: 1,
        memo: `${params.notes || `تحصيل من العميل ${params.customerNameAr}`} (${inv.invoiceNumber})`,
        projectId: inv.projectId ?? params.defaultProjectId,
        subProjectId: inv.subProjectId ?? params.defaultSubProjectId,
        harvestCycleId: inv.harvestCycleId ?? params.defaultHarvestCycleId,
      });
    }

    const nextPaid = dAdd(toDecimalNumber(inv.paidAmount, 0), amountInInvCurr, 4);
    const nextDue = Math.max(0, round4Decimal(dSub(toDecimalNumber(inv.totalAmount, 0), nextPaid, 4)));
    await tx.salesInvoice.update({
      where: { id: inv.id },
      data: {
        paidAmount: nextPaid,
        balanceDue: nextDue,
        status: nextDue <= 0.005 ? "PAID" : "PARTIALLY_PAID",
      },
    });
  }

  if (unappliedAmount > 0.005 || arLines.length === 0) {
    const unappCode = params.unappliedAccountCode || controlAccounts.customerDepositsAccount || "213101";
    const unappAccId = unappCode.startsWith("1121")
      ? params.customerAccountId
      : (await ensureStandardCoaAccountTx(tx, unappCode)).id;
    arLines.push({
      accountId: unappAccId,
      credit: arLines.length === 0 ? params.receiptAmount : unappliedAmount,
      currency: params.currency,
      exchangeRate: params.rate,
      memo: params.notes || `تحصيل معدل من العميل ${params.customerNameAr}`,
      projectId: params.defaultProjectId,
      subProjectId: params.defaultSubProjectId,
      harvestCycleId: params.defaultHarvestCycleId,
    });
  }

  let fxLine: JournalLineInput | null = null;
  const netFxDelta = round4Decimal(dSub(netFxGain, netFxLoss, 4));
  if (netFxDelta > 0.005) {
    const fxGainAcc = await ensureControlAccountTx(tx, controlAccounts.realizedFxGainAccount || "421101", {
      nameAr: "أرباح فروق عملة محققة",
      nameEn: "Realized FX Gain",
      type: "REVENUE",
      parentCode: "421100",
    });
    fxLine = {
      accountId: fxGainAcc.id,
      credit: netFxDelta,
      currency: "YER",
      exchangeRate: 1,
      memo: `أرباح فروق عملة محققة لسند القبض ${params.voucherNumber}`,
      projectId: params.defaultProjectId,
      subProjectId: params.defaultSubProjectId,
      harvestCycleId: params.defaultHarvestCycleId,
    };
  } else if (netFxDelta < -0.005) {
    const fxLossAcc = await ensureControlAccountTx(tx, controlAccounts.realizedFxLossAccount || "532101", {
      nameAr: "خسائر فروق عملة محققة",
      nameEn: "Realized FX Loss",
      type: "EXPENSE",
      parentCode: "532100",
    });
    fxLine = {
      accountId: fxLossAcc.id,
      debit: Math.abs(netFxDelta),
      currency: "YER",
      exchangeRate: 1,
      memo: `خسائر فروق عملة محققة لسند القبض ${params.voucherNumber}`,
      projectId: params.defaultProjectId,
      subProjectId: params.defaultSubProjectId,
      harvestCycleId: params.defaultHarvestCycleId,
    };
  }

  return { allocList, unappliedAmount, arLines, fxLine };
}

/**
 * Re-applies vendor payment allocations and builds AP settlement + realized FX journal lines.
 * Expects old allocations (if amending) to have already been reverted.
 */
export async function applyPaymentAllocationsAndBuildLinesTx(
  tx: Prisma.TransactionClient,
  params: {
    vendorId: string;
    vendorNameAr: string;
    vendorAccountId: string;
    paymentAmount: number;
    currency: string;
    rate: number;
    date: Date;
    voucherNumber: string;
    notes: string | null;
    allocations: BillAllocationEntry[];
    defaultProjectId: string | null;
    defaultSubProjectId: string | null;
    unappliedAccountCode?: string | null;
  }
): Promise<{
  allocList: BillAllocationEntry[];
  unappliedAmount: number;
  apLines: JournalLineInput[];
  fxLine: JournalLineInput | null;
}> {
  const controlAccounts = await getControlAccountsTx(tx);
  const allocMap = new Map<string, number>();
  for (const a of params.allocations) {
    if (!a.billId || Number(a.amount) <= 0) continue;
    allocMap.set(a.billId, dAdd(allocMap.get(a.billId) ?? 0, Number(a.amount), 4));
  }
  const allocList = Array.from(allocMap.entries()).map(([billId, amt]) => ({
    billId,
    amount: round4Decimal(amt),
  }));

  const totalAllocated = allocList.reduce((s, a) => dAdd(s, a.amount, 4), 0);
  if (totalAllocated > params.paymentAmount + 0.01) {
    throw new Error(
      `OVER_ALLOCATION: إجمالي التوزيع على الفواتير (${totalAllocated}) يتجاوز مبلغ سند الصرف (${params.paymentAmount}).`
    );
  }
  const unappliedAmount = Math.max(0, round4Decimal(dSub(params.paymentAmount, totalAllocated, 4)));

  const apLines: JournalLineInput[] = [];
  let netFxGain = 0;
  let netFxLoss = 0;

  for (const alloc of allocList) {
    const bill = await tx.vendorBill.findUnique({ where: { id: alloc.billId } });
    if (!bill) throw new Error(`BILL_NOT_FOUND:${alloc.billId}`);
    if (bill.vendorId !== params.vendorId) throw new Error(`BILL_VENDOR_MISMATCH:${bill.billNumber}`);
    if (bill.status === "VOIDED" || bill.documentStatus === "VOIDED" || bill.billType === "CREDIT_NOTE") {
      throw new Error(`INVALID_ALLOCATION_TARGET:${bill.billNumber}`);
    }
    const bCurr = (bill.currency || "YER").toUpperCase();
    const billSpotRate =
      bCurr === params.currency ? params.rate : await getExchangeRateToYER(tx, bCurr, params.date);
    const allocBase = dMul(alloc.amount, params.rate, 4);
    const amountInBillCurr = bCurr === params.currency ? alloc.amount : dDiv(allocBase, billSpotRate, 4);
    if (amountInBillCurr > toDecimalNumber(bill.balanceDue, 0) + 0.01) {
      throw new Error(
        `ALLOCATION_EXCEEDS_BALANCE_DUE: المبلغ الموزع (${amountInBillCurr}) يتجاوز الرصيد المستحق على الفاتورة ${bill.billNumber}.`
      );
    }

    let bookedBillRate =
      toDecimalNumber(bill.exchangeRate, 0) > 0 && bCurr !== "YER"
        ? toDecimalNumber(bill.exchangeRate)
        : billSpotRate;
    if (bill.journalEntryId) {
      const billApLine = await tx.journalEntryLine.findFirst({
        where: { journalEntryId: bill.journalEntryId, accountId: params.vendorAccountId },
        select: { exchangeRate: true },
      });
      if (billApLine && toDecimalNumber(billApLine.exchangeRate, 0) > 0) {
        bookedBillRate = toDecimalNumber(billApLine.exchangeRate);
      }
    }

    if (bCurr !== "YER" && amountInBillCurr > 0) {
      const effRate = dDiv(allocBase, amountInBillCurr, 6);
      if (Math.abs(effRate - bookedBillRate) > 0.0001) {
        const fx = computeRealizedFxGainLoss({
          foreignAmount: amountInBillCurr,
          bookedRate: bookedBillRate,
          settlementRate: effRate,
          side: "PAYABLE",
        });
        netFxGain = dAdd(netFxGain, fx.gainAmount, 4);
        netFxLoss = dAdd(netFxLoss, fx.lossAmount, 4);
        apLines.push({
          accountId: params.vendorAccountId,
          debit: amountInBillCurr,
          baseDebit: fx.bookedBase,
          currency: bCurr,
          exchangeRate: bookedBillRate,
          memo: `${params.notes || `سداد للمورد ${params.vendorNameAr}`} (${bill.billNumber})`,
          projectId: bill.projectId ?? params.defaultProjectId,
          subProjectId: bill.subProjectId ?? params.defaultSubProjectId,
        });
      } else {
        apLines.push({
          accountId: params.vendorAccountId,
          debit: amountInBillCurr,
          baseDebit: allocBase,
          currency: bCurr,
          exchangeRate: effRate,
          memo: `${params.notes || `سداد للمورد ${params.vendorNameAr}`} (${bill.billNumber})`,
          projectId: bill.projectId ?? params.defaultProjectId,
          subProjectId: bill.subProjectId ?? params.defaultSubProjectId,
        });
      }
    } else {
      apLines.push({
        accountId: params.vendorAccountId,
        debit: allocBase,
        baseDebit: allocBase,
        currency: "YER",
        exchangeRate: 1,
        memo: `${params.notes || `سداد للمورد ${params.vendorNameAr}`} (${bill.billNumber})`,
        projectId: bill.projectId ?? params.defaultProjectId,
        subProjectId: bill.subProjectId ?? params.defaultSubProjectId,
      });
    }

    const nextPaid = dAdd(toDecimalNumber(bill.paidAmount, 0), amountInBillCurr, 4);
    const nextDue = Math.max(0, round4Decimal(dSub(toDecimalNumber(bill.totalAmount, 0), nextPaid, 4)));
    await tx.vendorBill.update({
      where: { id: bill.id },
      data: {
        paidAmount: nextPaid,
        balanceDue: nextDue,
        status: nextDue <= 0.005 ? "PAID" : "PARTIALLY_PAID",
      },
    });
  }

  if (unappliedAmount > 0.005 || apLines.length === 0) {
    const unappCode = params.unappliedAccountCode || controlAccounts.vendorAdvancesAccount || "114101";
    const unappAccId = unappCode.startsWith("2111")
      ? params.vendorAccountId
      : (await ensureStandardCoaAccountTx(tx, unappCode)).id;
    apLines.push({
      accountId: unappAccId,
      debit: apLines.length === 0 ? params.paymentAmount : unappliedAmount,
      currency: params.currency,
      exchangeRate: params.rate,
      memo: params.notes || `سداد معدل للمورد ${params.vendorNameAr}`,
      projectId: params.defaultProjectId,
      subProjectId: params.defaultSubProjectId,
    });
  }

  let fxLine: JournalLineInput | null = null;
  const netFxDelta = round4Decimal(dSub(netFxGain, netFxLoss, 4));
  if (netFxDelta > 0.005) {
    const fxGainAcc = await ensureControlAccountTx(tx, controlAccounts.realizedFxGainAccount || "421101", {
      nameAr: "أرباح فروق عملة محققة",
      nameEn: "Realized FX Gain",
      type: "REVENUE",
      parentCode: "421100",
    });
    fxLine = {
      accountId: fxGainAcc.id,
      credit: netFxDelta,
      currency: "YER",
      exchangeRate: 1,
      memo: `أرباح فروق عملة محققة لسند الصرف ${params.voucherNumber}`,
      projectId: params.defaultProjectId,
      subProjectId: params.defaultSubProjectId,
    };
  } else if (netFxDelta < -0.005) {
    const fxLossAcc = await ensureControlAccountTx(tx, controlAccounts.realizedFxLossAccount || "532101", {
      nameAr: "خسائر فروق عملة محققة",
      nameEn: "Realized FX Loss",
      type: "EXPENSE",
      parentCode: "532100",
    });
    fxLine = {
      accountId: fxLossAcc.id,
      debit: Math.abs(netFxDelta),
      currency: "YER",
      exchangeRate: 1,
      memo: `خسائر فروق عملة محققة لسند الصرف ${params.voucherNumber}`,
      projectId: params.defaultProjectId,
      subProjectId: params.defaultSubProjectId,
    };
  }

  return { allocList, unappliedAmount, apLines, fxLine };
}
