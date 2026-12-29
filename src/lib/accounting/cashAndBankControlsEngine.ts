import crypto from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { isSqliteRuntime } from "@/lib/sqliteBootstrap";
import { provisionEntityGen6AccountAndCostCenter } from "@/lib/accountingCoreEngine";
import { DEFAULT_CONTROL_ACCOUNTS, parseAccountingSettings } from "@/lib/accountingSettings";
import { dAdd, dDiv, dMul, dSub, round4Decimal, toDecimalNumber, type DecimalLike } from "@/lib/decimalMath";
import { getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import { ensureStandardCoaAccountTx } from "./coaEnsureHelper";
import { checkBudgetAvailabilityTx } from "./budgetEngine";
import {
  getExchangeRateToYER,
  postJournalEntry,
  syncTreasuryBalancesFromGlTx,
  type JournalLineInput,
} from "./ledgerService";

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

function parseYmdEnd(dateInput: Date | string): Date {
  if (dateInput instanceof Date) {
    return new Date(dateInput.getTime());
  }
  const str = String(dateInput || "").trim();
  const d = str.length <= 10 ? new Date(`${str}T12:00:00.000Z`) : new Date(str);
  if (Number.isNaN(d.getTime())) {
    throw new Error(`INVALID_DATE: ${str}`);
  }
  return d;
}

async function runAtomic<T>(
  tx: Prisma.TransactionClient | undefined,
  fn: (client: Prisma.TransactionClient) => Promise<T>
): Promise<T> {
  if (tx) return fn(tx);
  return prisma.$transaction(fn);
}

async function resolveActorIdTx(tx: Prisma.TransactionClient, requestedUserId?: string | null): Promise<string> {
  if (requestedUserId) {
    const found = await tx.user.findUnique({ where: { id: requestedUserId }, select: { id: true } });
    if (found) return found.id;
  }
  const fallback = await tx.user.findFirst({ orderBy: { createdAt: "asc" }, select: { id: true } });
  if (!fallback) throw new Error("NO_SYSTEM_USER_FOUND");
  return fallback.id;
}

async function resolveGlBookBalanceForAccountAsOfTx(
  tx: Prisma.TransactionClient,
  accountId: string,
  asOfDate: Date
): Promise<number> {
  const endOfDay = new Date(asOfDate.getTime());
  endOfDay.setUTCHours(23, 59, 59, 999);

  // Anchor at latest non-reversed OPENING entry <= asOfDate if present (matching ledgerService rollover anchor)
  const latestOpening = await tx.journalEntry.findFirst({
    where: {
      entryType: "OPENING",
      status: "POSTED",
      documentStatus: "POSTED",
      isReversed: false,
      date: { lte: endOfDay },
    },
    orderBy: [{ date: "desc" }, { createdAt: "desc" }],
    select: { date: true },
  });

  const lines = await tx.journalEntryLine.findMany({
    where: {
      accountId,
      journalEntry: {
        status: "POSTED",
        documentStatus: "POSTED",
        entryType: { not: "YEAR_END_CLOSING" },
        date: {
          ...(latestOpening ? { gte: latestOpening.date } : {}),
          lte: endOfDay,
        },
      },
    },
    select: {
      baseDebit: true,
      baseCredit: true,
      debitBase: true,
      creditBase: true,
      debit: true,
      credit: true,
    },
  });

  return round4(
    lines.reduce((sum, l) => {
      const dr = toNum(l.baseDebit) || toNum(l.debitBase) || toNum(l.debit);
      const cr = toNum(l.baseCredit) || toNum(l.creditBase) || toNum(l.credit);
      return dAdd(sum, dSub(dr, cr, 4), 4);
    }, 0)
  );
}

// =============================================================================
// 1. PERSISTENT BANK RECONCILIATION STATEMENTS
// =============================================================================

export interface BankReconciliationLineInput {
  lineType?: "STATEMENT_ROW" | "DEPOSIT_IN_TRANSIT" | "OUTSTANDING_CHEQUE" | "BANK_FEE" | "BANK_INTEREST";
  lineDate: Date | string;
  reference?: string | null;
  description: string;
  debit?: number;
  credit?: number;
  matchedJournalLineId?: string | null;
  matchedJournalEntryId?: string | null;
  matchedDispatchId?: string | null;
}

export async function createOrUpdateBankReconciliationStatement(input: {
  statementId?: string;
  treasuryId: string;
  statementDate: Date | string;
  openingBalance: number;
  closingBalance: number;
  notes?: string | null;
  lines?: BankReconciliationLineInput[];
  createdById?: string | null;
  tenantSlug?: string | null;
  tx?: Prisma.TransactionClient;
}) {
  return runAtomic(input.tx, async (tx) => {
    const treasury = await tx.treasuryAccount.findUnique({ where: { id: input.treasuryId } });
    if (!treasury) throw new Error("TREASURY_NOT_FOUND");
    const tenantSlug = input.tenantSlug || getActiveTenantSlug();
    const stmtDate = parseYmdEnd(input.statementDate);
    const glBookBalance = await resolveGlBookBalanceForAccountAsOfTx(tx, treasury.accountId, stmtDate);

    const openingBalance = round4(toNum(input.openingBalance));
    const closingBalance = round4(toNum(input.closingBalance));

    let statementId = input.statementId;
    if (statementId) {
      const existing = await tx.bankReconciliationStatement.findUnique({ where: { id: statementId } });
      if (!existing) throw new Error("BANK_RECONCILIATION_NOT_FOUND");
      if (existing.status === "FINALIZED") {
        throw new Error("BANK_RECONCILIATION_FINALIZED: Cannot modify a finalized bank reconciliation statement.");
      }
      if (input.lines) {
        await tx.bankReconciliationLine.deleteMany({ where: { statementId } });
      }
    } else {
      const count = await tx.bankReconciliationStatement.count();
      const stmtNumber = `BRS-${stmtDate.getUTCFullYear()}-${String(count + 1).padStart(4, "0")}-${crypto
        .randomBytes(2)
        .toString("hex")
        .toUpperCase()}`;
      const created = await tx.bankReconciliationStatement.create({
        data: {
          tenantSlug,
          statementNumber: stmtNumber,
          treasuryId: treasury.id,
          statementDate: stmtDate,
          openingBalance,
          closingBalance,
          glBookBalance,
          notes: input.notes?.trim() || null,
          createdById: input.createdById || null,
        },
      });
      statementId = created.id;
    }

    if (input.lines && input.lines.length > 0) {
      for (const l of input.lines) {
        const lineType = l.lineType || "STATEMENT_ROW";
        const dr = Math.max(0, round4(toNum(l.debit)));
        const cr = Math.max(0, round4(toNum(l.credit)));
        // Bank statement convention: credit increases bank balance (+), debit decreases bank balance (-)
        const signed = round4(dSub(cr, dr, 4));
        const matchStatus = l.matchedJournalLineId || l.matchedJournalEntryId
          ? "MATCHED"
          : lineType === "DEPOSIT_IN_TRANSIT"
            ? "DEPOSIT_IN_TRANSIT"
            : lineType === "OUTSTANDING_CHEQUE"
              ? "OUTSTANDING_CHEQUE"
              : "UNMATCHED_BANK";

        await tx.bankReconciliationLine.create({
          data: {
            tenantSlug,
            statementId,
            lineType,
            lineDate: parseYmdEnd(l.lineDate),
            reference: l.reference?.trim() || null,
            description: l.description.trim() || "Bank Statement Item",
            debit: dr,
            credit: cr,
            signedAmount: signed,
            matchStatus,
            matchedJournalLineId: l.matchedJournalLineId || null,
            matchedJournalEntryId: l.matchedJournalEntryId || null,
            matchedDispatchId: l.matchedDispatchId || null,
          },
        });
      }
    }

    return recalculateBankReconciliationTotalsTx(tx, statementId, {
      statementDate: stmtDate,
      openingBalance,
      closingBalance,
      notes: input.notes,
    });
  });
}

async function recalculateBankReconciliationTotalsTx(
  tx: Prisma.TransactionClient,
  statementId: string,
  overrides?: {
    statementDate?: Date;
    openingBalance?: number;
    closingBalance?: number;
    notes?: string | null;
  }
) {
  const stmt = await tx.bankReconciliationStatement.findUnique({
    where: { id: statementId },
    include: { lines: { orderBy: { lineDate: "asc" } } },
  });
  if (!stmt) throw new Error("BANK_RECONCILIATION_NOT_FOUND");
  const treasury = await tx.treasuryAccount.findUnique({ where: { id: stmt.treasuryId } });
  if (!treasury) throw new Error("TREASURY_NOT_FOUND");

  const stmtDate = overrides?.statementDate ?? stmt.statementDate;
  const openingBalance = overrides?.openingBalance ?? toNum(stmt.openingBalance);
  const closingBalance = overrides?.closingBalance ?? toNum(stmt.closingBalance);
  const glBookBalance = await resolveGlBookBalanceForAccountAsOfTx(tx, treasury.accountId, stmtDate);

  let depositsInTransitTotal = 0;
  let outstandingChequesTotal = 0;
  for (const line of stmt.lines) {
    if (line.lineType === "DEPOSIT_IN_TRANSIT" || line.matchStatus === "DEPOSIT_IN_TRANSIT") {
      depositsInTransitTotal = dAdd(depositsInTransitTotal, Math.abs(toNum(line.credit) || toNum(line.signedAmount)), 4);
    } else if (line.lineType === "OUTSTANDING_CHEQUE" || line.matchStatus === "OUTSTANDING_CHEQUE") {
      outstandingChequesTotal = dAdd(outstandingChequesTotal, Math.abs(toNum(line.debit) || toNum(line.signedAmount)), 4);
    }
  }

  const adjustedBankBalance = round4(
    dSub(dAdd(closingBalance, depositsInTransitTotal, 4), outstandingChequesTotal, 4)
  );
  const unreconciledDifference = round4(dSub(adjustedBankBalance, glBookBalance, 4));

  return tx.bankReconciliationStatement.update({
    where: { id: stmt.id },
    data: {
      statementDate: stmtDate,
      openingBalance,
      closingBalance,
      glBookBalance,
      depositsInTransitTotal: round4(depositsInTransitTotal),
      outstandingChequesTotal: round4(outstandingChequesTotal),
      adjustedBankBalance,
      unreconciledDifference,
      ...(overrides?.notes !== undefined ? { notes: overrides.notes } : {}),
    },
    include: { lines: { orderBy: { lineDate: "asc" } } },
  });
}

export async function autoMatchBankReconciliationStatement(input: {
  statementId: string;
  dateToleranceDays?: number;
  tx?: Prisma.TransactionClient;
}) {
  return runAtomic(input.tx, async (tx) => {
    const stmt = await tx.bankReconciliationStatement.findUnique({
      where: { id: input.statementId },
      include: { lines: { orderBy: { lineDate: "asc" } } },
    });
    if (!stmt) throw new Error("BANK_RECONCILIATION_NOT_FOUND");
    if (stmt.status === "FINALIZED") {
      throw new Error("BANK_RECONCILIATION_FINALIZED");
    }

    const treasury = await tx.treasuryAccount.findUnique({ where: { id: stmt.treasuryId } });
    if (!treasury) throw new Error("TREASURY_NOT_FOUND");

    // Collect already reconciled line IDs from any FINALIZED statements (prevents double matching)
    const priorFinalizedLines = await tx.bankReconciliationLine.findMany({
      where: {
        matchedJournalLineId: { not: null },
        statement: { status: "FINALIZED", id: { not: stmt.id } },
      },
      select: { matchedJournalLineId: true },
    });
    const usedLineIds = new Set<string>(
      priorFinalizedLines.map((l) => l.matchedJournalLineId!).filter(Boolean)
    );
    for (const l of stmt.lines) {
      if (l.matchedJournalLineId && l.matchStatus === "MATCHED") {
        usedLineIds.add(l.matchedJournalLineId);
      }
    }

    const endOfStmt = new Date(stmt.statementDate.getTime());
    endOfStmt.setUTCHours(23, 59, 59, 999);

    const [bookLines, dispatches] = await Promise.all([
      tx.journalEntryLine.findMany({
        where: {
          accountId: treasury.accountId,
          journalEntry: {
            status: "POSTED",
            documentStatus: "POSTED",
            isReversed: false,
            entryType: { not: "YEAR_END_CLOSING" },
            date: { lte: endOfStmt },
          },
        },
        include: {
          journalEntry: {
            select: { id: true, entryNumber: true, reference: true, date: true },
          },
        },
      }),
      tx.bankPaymentDispatch.findMany({
        where: { treasuryAccountId: treasury.id },
        select: { id: true, dispatchNumber: true, externalReferenceId: true, journalEntryId: true },
      }),
    ]);

    const dispatchByJeId = new Map<string, (typeof dispatches)[number]>();
    for (const d of dispatches) {
      if (d.journalEntryId) dispatchByJeId.set(d.journalEntryId, d);
    }

    const tolDays = Math.max(0, Number(input.dateToleranceDays) || 5);
    const tolMs = tolDays * 86_400_000;
    let matchedCount = 0;

    for (const row of stmt.lines) {
      if (row.lineType !== "STATEMENT_ROW" || row.matchStatus === "MATCHED" || row.matchStatus === "ADJUSTMENT_POSTED") {
        continue;
      }

      const stmtBankCredit = toNum(row.credit);
      const stmtBankDebit = toNum(row.debit);
      // In bank statement: bank credit matches book debit (inflow); bank debit matches book credit (outflow)
      const expectBookInflow = stmtBankCredit > 0 && stmtBankDebit === 0;
      const expectBookOutflow = stmtBankDebit > 0 && stmtBankCredit === 0;
      const targetAmt = expectBookInflow ? stmtBankCredit : expectBookOutflow ? stmtBankDebit : Math.abs(toNum(row.signedAmount));
      if (targetAmt <= 0) continue;

      const refLower = (row.reference || "").trim().toLowerCase();

      const candidates = bookLines.filter((bl) => {
        if (usedLineIds.has(bl.id)) return false;
        const dr = toNum(bl.baseDebit) || toNum(bl.debitBase) || toNum(bl.debit);
        const cr = toNum(bl.baseCredit) || toNum(bl.creditBase) || toNum(bl.credit);
        const signedOk = expectBookInflow
          ? Math.abs(dr - targetAmt) <= 0.01 && cr === 0
          : expectBookOutflow
            ? Math.abs(cr - targetAmt) <= 0.01 && dr === 0
            : Math.abs(Math.abs(dr - cr) - targetAmt) <= 0.01;
        return signedOk;
      });

      let chosen = refLower
        ? candidates.find((bl) => {
          const d = dispatchByJeId.get(bl.journalEntry.id);
          return (
            bl.journalEntry.entryNumber.toLowerCase() === refLower ||
            (bl.journalEntry.reference && bl.journalEntry.reference.toLowerCase() === refLower) ||
            (d?.externalReferenceId && d.externalReferenceId.toLowerCase() === refLower) ||
            (d?.dispatchNumber && d.dispatchNumber.toLowerCase() === refLower)
          );
        })
        : undefined;

      if (!chosen) {
        chosen = candidates.find(
          (bl) => Math.abs(bl.journalEntry.date.getTime() - row.lineDate.getTime()) <= tolMs
        );
      }

      if (chosen) {
        usedLineIds.add(chosen.id);
        const linkedDispatch = dispatchByJeId.get(chosen.journalEntry.id);
        await tx.bankReconciliationLine.update({
          where: { id: row.id },
          data: {
            matchStatus: "MATCHED",
            matchedJournalLineId: chosen.id,
            matchedJournalEntryId: chosen.journalEntry.id,
            matchedDispatchId: linkedDispatch?.id || null,
          },
        });
        if (linkedDispatch) {
          await tx.bankPaymentDispatch.updateMany({
            where: { id: linkedDispatch.id, status: { in: ["EXECUTED", "PENDING_OTP"] } },
            data: { status: "RECONCILED" },
          });
        }
        matchedCount++;
      }
    }

    const updated = await recalculateBankReconciliationTotalsTx(tx, stmt.id);
    return { statement: updated, matchedCount };
  });
}

export async function postBankReconciliationAdjustment(input: {
  statementId: string;
  adjustmentType: "BANK_FEE" | "BANK_INTEREST";
  amount: number;
  date?: Date | string;
  description?: string;
  costCenterId?: string | null;
  createdById?: string | null;
  tx?: Prisma.TransactionClient;
}) {
  return runAtomic(input.tx, async (tx) => {
    const stmt = await tx.bankReconciliationStatement.findUnique({ where: { id: input.statementId } });
    if (!stmt) throw new Error("BANK_RECONCILIATION_NOT_FOUND");
    if (stmt.status === "FINALIZED") throw new Error("BANK_RECONCILIATION_FINALIZED");

    const treasury = await tx.treasuryAccount.findUnique({ where: { id: stmt.treasuryId } });
    if (!treasury) throw new Error("TREASURY_NOT_FOUND");

    const amt = round4(toNum(input.amount));
    if (amt <= 0) throw new Error("INVALID_ADJUSTMENT_AMOUNT");

    const settingsRow = await tx.systemSettings.findUnique({ where: { id: "default" } });
    const controlAccounts = parseAccountingSettings(settingsRow).controlAccounts;
    const feeAcc = await ensureStandardCoaAccountTx(tx, controlAccounts.bankFeeAccount || DEFAULT_CONTROL_ACCOUNTS.bankFeeAccount || "531201");
    const intAcc = await ensureStandardCoaAccountTx(tx, controlAccounts.bankInterestAccount || "423101");

    const postDate = input.date ? parseYmdEnd(input.date) : stmt.statementDate;
    const isFee = input.adjustmentType === "BANK_FEE";
    const desc =
      input.description?.trim() ||
      (isFee ? `عمولة/رسوم بنكية من تسوية كشف ${stmt.statementNumber}` : `عائد/فائدة بنكية من تسوية كشف ${stmt.statementNumber}`);

    const lines: JournalLineInput[] = isFee
      ? [
        { accountId: feeAcc.id, debit: amt, memo: desc, costCenterId: input.costCenterId ?? null },
        { accountId: treasury.accountId, credit: amt, memo: desc },
      ]
      : [
        { accountId: treasury.accountId, debit: amt, memo: desc },
        { accountId: intAcc.id, credit: amt, memo: desc, costCenterId: input.costCenterId ?? null },
      ];

    const je = await postJournalEntry({
      tx,
      date: postDate,
      reference: stmt.statementNumber,
      narrationAr: desc,
      narrationEn: `Bank reconciliation adjustment (${input.adjustmentType}) for ${stmt.statementNumber}`,
      sourceType: "BANK_RECONCILIATION",
      sourceId: stmt.id,
      createdById: input.createdById || undefined,
      skipApprovalCheck: true,
      lines,
    });

    await syncTreasuryBalancesFromGlTx(tx);

    const bankLine = je.lines.find((l) => l.accountId === treasury.accountId);
    const createdRow = await tx.bankReconciliationLine.create({
      data: {
        tenantSlug: stmt.tenantSlug,
        statementId: stmt.id,
        lineType: input.adjustmentType,
        lineDate: postDate,
        reference: je.entryNumber,
        description: desc,
        debit: isFee ? amt : 0,
        credit: isFee ? 0 : amt,
        signedAmount: isFee ? -amt : amt,
        matchStatus: "ADJUSTMENT_POSTED",
        matchedJournalLineId: bankLine?.id || null,
        matchedJournalEntryId: je.id,
        adjustmentJournalEntryId: je.id,
      },
    });

    const statement = await recalculateBankReconciliationTotalsTx(tx, stmt.id);
    return { statement, journalEntry: je, line: createdRow };
  });
}

export async function finalizeBankReconciliationStatement(input: {
  statementId: string;
  finalizedById?: string | null;
  allowTolerance?: number;
  tx?: Prisma.TransactionClient;
}) {
  return runAtomic(input.tx, async (tx) => {
    const recalculated = await recalculateBankReconciliationTotalsTx(tx, input.statementId);
    if (recalculated.status === "FINALIZED") {
      throw new Error("BANK_RECONCILIATION_ALREADY_FINALIZED");
    }
    const tol = Math.max(0.01, toNum(input.allowTolerance, 0.01));
    if (Math.abs(toNum(recalculated.unreconciledDifference)) > tol) {
      throw new Error(
        `BANK_RECONCILIATION_UNBALANCED: Cannot finalize statement ${recalculated.statementNumber} while unreconciled difference (${recalculated.unreconciledDifference}) exceeds ${tol}.`
      );
    }

    const actorId = await resolveActorIdTx(tx, input.finalizedById);
    const finalized = await tx.bankReconciliationStatement.update({
      where: { id: recalculated.id },
      data: {
        status: "FINALIZED",
        finalizedById: actorId,
        finalizedAt: new Date(),
      },
      include: { lines: { orderBy: { lineDate: "asc" } } },
    });

    await tx.auditLog.create({
      data: {
        userId: actorId,
        action: "RECONCILE",
        entity: "TreasuryAccount",
        entityId: finalized.treasuryId,
        details: {
          statementId: finalized.id,
          statementNumber: finalized.statementNumber,
          statementDate: finalized.statementDate.toISOString(),
          closingBalance: toNum(finalized.closingBalance),
          glBookBalance: toNum(finalized.glBookBalance),
          adjustedBankBalance: toNum(finalized.adjustedBankBalance),
          unreconciledDifference: toNum(finalized.unreconciledDifference),
          reconciledEntryIds: finalized.lines
            .map((l) => l.matchedJournalEntryId)
            .filter((id): id is string => Boolean(id)),
        },
      },
    });

    return finalized;
  });
}

export async function listBankReconciliationStatements(treasuryId?: string) {
  return prisma.bankReconciliationStatement.findMany({
    where: treasuryId ? { treasuryId } : undefined,
    include: { lines: { orderBy: { lineDate: "asc" } } },
    orderBy: [{ statementDate: "desc" }, { createdAt: "desc" }],
  });
}

// =============================================================================
// 2. CHEQUES & POST-DATED CHEQUES (PDC) REGISTER
// =============================================================================

export interface PdcAllocationItem {
  invoiceId?: string;
  billId?: string;
  amount: number;
}

export async function registerPostDatedCheque(input: {
  direction: "RECEIVABLE" | "PAYABLE";
  chequeNumber: string;
  bankName: string;
  issueDate: Date | string;
  maturityDate: Date | string;
  customerId?: string | null;
  vendorId?: string | null;
  treasuryId?: string | null;
  amount: number;
  currencyCode?: string;
  allocations?: PdcAllocationItem[];
  notes?: string | null;
  createdById?: string | null;
  tenantSlug?: string | null;
  tx?: Prisma.TransactionClient;
}) {
  return runAtomic(input.tx, async (tx) => {
    const dir = input.direction;
    if (dir !== "RECEIVABLE" && dir !== "PAYABLE") throw new Error("INVALID_PDC_DIRECTION");
    const amt = round4(toNum(input.amount));
    if (amt <= 0) throw new Error("INVALID_PDC_AMOUNT");
    if (!input.chequeNumber?.trim() || !input.bankName?.trim()) {
      throw new Error("PDC_CHEQUE_NUMBER_AND_BANK_REQUIRED");
    }

    const issueDate = parseYmdEnd(input.issueDate);
    const maturityDate = parseYmdEnd(input.maturityDate);
    const cur = (input.currencyCode || "YER").trim().toUpperCase();
    const rate = cur === "YER" ? 1 : await getExchangeRateToYER(tx, cur, issueDate);
    const baseAmount = round4(dMul(amt, rate, 4));
    const tenantSlug = input.tenantSlug || getActiveTenantSlug();
    const actorId = await resolveActorIdTx(tx, input.createdById);

    const settingsRow = await tx.systemSettings.findUnique({ where: { id: "default" } });
    const ctrl = parseAccountingSettings(settingsRow).controlAccounts;
    const count = await tx.postDatedCheque.count();
    const pdcNumber = `PDC-${issueDate.getUTCFullYear()}-${String(count + 1).padStart(4, "0")}-${crypto
      .randomBytes(2)
      .toString("hex")
      .toUpperCase()}`;

    const allocs = (input.allocations || []).filter((a) => round4(toNum(a.amount)) > 0);
    const allocatedTotal = round4(allocs.reduce((s, a) => dAdd(s, toNum(a.amount), 4), 0));
    if (allocatedTotal - amt > 0.005) {
      throw new Error("PDC_ALLOCATION_EXCEEDS_AMOUNT");
    }
    const unappliedAmount = Math.max(0, round4(dSub(amt, allocatedTotal, 4)));

    const lines: JournalLineInput[] = [];
    const persistedAllocs: Array<{ invoiceId?: string; billId?: string; amount: number; settledDocAmt: number }> = [];

    if (dir === "RECEIVABLE") {
      if (!input.customerId) throw new Error("CUSTOMER_ID_REQUIRED_FOR_RECEIVABLE_PDC");
      const customer = await tx.customer.findUnique({
        where: { id: input.customerId },
        include: { account: true },
      });
      if (!customer) throw new Error("CUSTOMER_NOT_FOUND");
      const pdcRecAcc = await ensureStandardCoaAccountTx(tx, ctrl.pdcReceivableAccount || "112301");
      const depositAcc = await ensureStandardCoaAccountTx(tx, ctrl.customerDepositsAccount || "213101");

      lines.push({
        accountId: pdcRecAcc.id,
        debit: amt,
        currency: cur,
        exchangeRate: rate,
        memo: `استلام شيك آجل #${input.chequeNumber.trim()} (${input.bankName.trim()})`,
      });

      for (const alloc of allocs) {
        if (!alloc.invoiceId) throw new Error("PDC_INVOICE_ID_REQUIRED");
        const inv = await tx.salesInvoice.findUnique({ where: { id: alloc.invoiceId } });
        if (!inv || inv.customerId !== customer.id || inv.status === "VOIDED") {
          throw new Error(`INVALID_ALLOCATION_INVOICE:${alloc.invoiceId}`);
        }
        const allocAmt = round4(toNum(alloc.amount));
        const invCur = (inv.currency || "YER").toUpperCase();
        const invOrigRate = toNum(inv.exchangeRate, 1) || 1;
        const spotForInv = invCur === cur ? rate : await getExchangeRateToYER(tx, invCur, issueDate);
        const allocBase = round4(dMul(allocAmt, rate, 4));
        const settledInvAmt = invCur === cur ? allocAmt : round4(dDiv(allocBase, spotForInv, 4));
        const openBal = toNum(inv.balanceDue);
        if (settledInvAmt - openBal > 0.01) {
          throw new Error(`PDC_EXCEEDS_INVOICE_BALANCE:${inv.invoiceNumber}`);
        }

        const invCarryingBaseWiped = round4(dMul(settledInvAmt, invOrigRate, 4));
        const nextPaid = round4(dAdd(toNum(inv.paidAmount), settledInvAmt, 4));
        const nextDue = Math.max(0, round4(dSub(openBal, settledInvAmt, 4)));
        await tx.salesInvoice.update({
          where: { id: inv.id },
          data: {
            paidAmount: nextPaid,
            balanceDue: nextDue,
            status: nextDue <= 0.005 ? "PAID" : "PARTIALLY_PAID",
          },
        });

        lines.push({
          accountId: customer.accountId,
          credit: settledInvAmt,
          currency: invCur,
          exchangeRate: invOrigRate,
          baseCredit: invCarryingBaseWiped,
          memo: `تحصيل شيك آجل #${input.chequeNumber.trim()} مقابل فاتورة ${inv.invoiceNumber}`,
        });

        const fxDiff = round4(dSub(allocBase, invCarryingBaseWiped, 4));
        if (Math.abs(fxDiff) > 0.005) {
          if (fxDiff > 0) {
            const gainAcc = await ensureStandardCoaAccountTx(tx, ctrl.realizedFxGainAccount || "421101");
            lines.push({ accountId: gainAcc.id, credit: fxDiff, currency: "YER", exchangeRate: 1, memo: `أرباح عملة محققة شيك ${pdcNumber}` });
          } else {
            const lossAcc = await ensureStandardCoaAccountTx(tx, ctrl.realizedFxLossAccount || "532101");
            lines.push({ accountId: lossAcc.id, debit: Math.abs(fxDiff), currency: "YER", exchangeRate: 1, memo: `خسائر عملة محققة شيك ${pdcNumber}` });
          }
        }
        persistedAllocs.push({ invoiceId: inv.id, amount: allocAmt, settledDocAmt: settledInvAmt });
      }

      if (unappliedAmount > 0.005) {
        lines.push({
          accountId: depositAcc.id,
          credit: unappliedAmount,
          currency: cur,
          exchangeRate: rate,
          memo: `دفعة مقدمة شيك آجل غير مخصصة (${pdcNumber})`,
        });
      }

      const je = await postJournalEntry({
        tx,
        date: issueDate,
        reference: pdcNumber,
        narrationAr: `إثبات استلام شيك آجل رقم ${input.chequeNumber.trim()} من العميل ${customer.nameAr}`,
        narrationEn: `Post-Dated Cheque Received #${input.chequeNumber.trim()}`,
        sourceType: "PDC_RECEIPT",
        sourceId: pdcNumber,
        createdById: actorId,
        skipApprovalCheck: true,
        lines,
      });

      return tx.postDatedCheque.create({
        data: {
          tenantSlug,
          pdcNumber,
          direction: dir,
          chequeNumber: input.chequeNumber.trim(),
          bankName: input.bankName.trim(),
          issueDate,
          maturityDate,
          customerId: customer.id,
          treasuryId: input.treasuryId || null,
          amount: amt,
          currencyCode: cur,
          exchangeRate: rate,
          baseAmount,
          allocationsJson: JSON.stringify(persistedAllocs),
          unappliedAmount,
          status: "RECEIVED",
          issueJournalEntryId: je.id,
          notes: input.notes?.trim() || null,
          createdById: actorId,
        },
      });
    }

    // PAYABLE PDC
    if (!input.vendorId) throw new Error("VENDOR_ID_REQUIRED_FOR_PAYABLE_PDC");
    const vendor = await tx.vendor.findUnique({ where: { id: input.vendorId } });
    if (!vendor) throw new Error("VENDOR_NOT_FOUND");
    const pdcPayAcc = await ensureStandardCoaAccountTx(tx, ctrl.pdcPayableAccount || "211201");
    const advAcc = await ensureStandardCoaAccountTx(tx, ctrl.vendorAdvancesAccount || "114101");

    for (const alloc of allocs) {
      if (!alloc.billId) throw new Error("PDC_BILL_ID_REQUIRED");
      const bill = await tx.vendorBill.findUnique({ where: { id: alloc.billId } });
      if (!bill || bill.vendorId !== vendor.id || bill.status === "VOIDED") {
        throw new Error(`INVALID_ALLOCATION_BILL:${alloc.billId}`);
      }
      const allocAmt = round4(toNum(alloc.amount));
      const billCur = (bill.currency || "YER").toUpperCase();
      const billOrigRate = toNum(bill.exchangeRate, 1) || 1;
      const spotForBill = billCur === cur ? rate : await getExchangeRateToYER(tx, billCur, issueDate);
      const allocBase = round4(dMul(allocAmt, rate, 4));
      const settledBillAmt = billCur === cur ? allocAmt : round4(dDiv(allocBase, spotForBill, 4));
      const openBal = toNum(bill.balanceDue);
      if (settledBillAmt - openBal > 0.01) {
        throw new Error(`PDC_EXCEEDS_BILL_BALANCE:${bill.billNumber}`);
      }

      const billCarryingBaseWiped = round4(dMul(settledBillAmt, billOrigRate, 4));
      const nextPaid = round4(dAdd(toNum(bill.paidAmount), settledBillAmt, 4));
      const nextDue = Math.max(0, round4(dSub(openBal, settledBillAmt, 4)));
      await tx.vendorBill.update({
        where: { id: bill.id },
        data: {
          paidAmount: nextPaid,
          balanceDue: nextDue,
          status: nextDue <= 0.005 ? "PAID" : "PARTIALLY_PAID",
        },
      });

      lines.push({
        accountId: vendor.accountId,
        debit: settledBillAmt,
        currency: billCur,
        exchangeRate: billOrigRate,
        baseDebit: billCarryingBaseWiped,
        memo: `إصدار شيك آجل #${input.chequeNumber.trim()} لسداد فاتورة ${bill.billNumber}`,
      });

      const fxDiff = round4(dSub(billCarryingBaseWiped, allocBase, 4));
      if (Math.abs(fxDiff) > 0.005) {
        if (fxDiff > 0) {
          const gainAcc = await ensureStandardCoaAccountTx(tx, ctrl.realizedFxGainAccount || "421101");
          lines.push({ accountId: gainAcc.id, credit: fxDiff, currency: "YER", exchangeRate: 1, memo: `أرباح عملة محققة شيك ${pdcNumber}` });
        } else {
          const lossAcc = await ensureStandardCoaAccountTx(tx, ctrl.realizedFxLossAccount || "532101");
          lines.push({ accountId: lossAcc.id, debit: Math.abs(fxDiff), currency: "YER", exchangeRate: 1, memo: `خسائر عملة محققة شيك ${pdcNumber}` });
        }
      }
      persistedAllocs.push({ billId: bill.id, amount: allocAmt, settledDocAmt: settledBillAmt });
    }

    if (unappliedAmount > 0.005) {
      lines.push({
        accountId: advAcc.id,
        debit: unappliedAmount,
        currency: cur,
        exchangeRate: rate,
        memo: `دفعة مقدمة لمورد بشيك آجل غير مخصصة (${pdcNumber})`,
      });
    }

    lines.push({
      accountId: pdcPayAcc.id,
      credit: amt,
      currency: cur,
      exchangeRate: rate,
      memo: `إصدار شيك آجل #${input.chequeNumber.trim()} (${input.bankName.trim()})`,
    });

    const je = await postJournalEntry({
      tx,
      date: issueDate,
      reference: pdcNumber,
      narrationAr: `إصدار شيك آجل رقم ${input.chequeNumber.trim()} للمورد ${vendor.nameAr}`,
      narrationEn: `Post-Dated Cheque Issued #${input.chequeNumber.trim()}`,
      sourceType: "PDC_ISSUE",
      sourceId: pdcNumber,
      createdById: actorId,
      skipApprovalCheck: true,
      lines,
    });

    return tx.postDatedCheque.create({
      data: {
        tenantSlug,
        pdcNumber,
        direction: dir,
        chequeNumber: input.chequeNumber.trim(),
        bankName: input.bankName.trim(),
        issueDate,
        maturityDate,
        vendorId: vendor.id,
        treasuryId: input.treasuryId || null,
        amount: amt,
        currencyCode: cur,
        exchangeRate: rate,
        baseAmount,
        allocationsJson: JSON.stringify(persistedAllocs),
        unappliedAmount,
        status: "ISSUED",
        issueJournalEntryId: je.id,
        notes: input.notes?.trim() || null,
        createdById: actorId,
      },
    });
  });
}

export async function depositPostDatedCheque(input: {
  pdcId: string;
  treasuryId?: string | null;
  tx?: Prisma.TransactionClient;
}) {
  return runAtomic(input.tx, async (tx) => {
    const pdc = await tx.postDatedCheque.findUnique({ where: { id: input.pdcId } });
    if (!pdc) throw new Error("PDC_NOT_FOUND");
    if (pdc.direction !== "RECEIVABLE") throw new Error("ONLY_RECEIVABLE_PDC_CAN_BE_DEPOSITED");
    if (pdc.status !== "RECEIVED") throw new Error(`INVALID_PDC_STATUS:${pdc.status}`);

    return tx.postDatedCheque.update({
      where: { id: pdc.id },
      data: {
        status: "DEPOSITED",
        ...(input.treasuryId ? { treasuryId: input.treasuryId } : {}),
      },
    });
  });
}

export async function clearPostDatedCheque(input: {
  pdcId: string;
  treasuryId: string;
  clearanceDate?: Date | string;
  createdById?: string | null;
  tx?: Prisma.TransactionClient;
}) {
  return runAtomic(input.tx, async (tx) => {
    if (!isSqliteRuntime()) {
      await tx.$queryRawUnsafe(`SELECT id FROM "PostDatedCheque" WHERE id = $1 FOR UPDATE`, input.pdcId);
      await tx.$queryRawUnsafe(`SELECT id FROM "TreasuryAccount" WHERE id = $1 FOR UPDATE`, input.treasuryId);
    }
    const pdc = await tx.postDatedCheque.findUnique({ where: { id: input.pdcId } });
    if (!pdc) throw new Error("PDC_NOT_FOUND");
    if (pdc.status === "CLEARED" || pdc.status === "BOUNCED" || pdc.status === "CANCELLED") {
      throw new Error(`PDC_CANNOT_BE_CLEARED:${pdc.status}`);
    }

    const treasury = await tx.treasuryAccount.findUnique({ where: { id: input.treasuryId } });
    if (!treasury) throw new Error("TREASURY_NOT_FOUND");
    const clearDate = input.clearanceDate ? parseYmdEnd(input.clearanceDate) : new Date();
    const actorId = await resolveActorIdTx(tx, input.createdById);
    const settingsRow = await tx.systemSettings.findUnique({ where: { id: "default" } });
    const ctrl = parseAccountingSettings(settingsRow).controlAccounts;

    const amt = toNum(pdc.amount);
    const cur = (pdc.currencyCode || "YER").toUpperCase();
    const issueRate = toNum(pdc.exchangeRate, 1) || 1;
    const baseAmt = toNum(pdc.baseAmount);
    const clearRate = cur === "YER" ? 1 : await getExchangeRateToYER(tx, cur, clearDate);
    const clearBaseAmt = round4(dMul(amt, clearRate, 4));

    const lines: JournalLineInput[] = [];
    if (pdc.direction === "RECEIVABLE") {
      const pdcRecAcc = await ensureStandardCoaAccountTx(tx, ctrl.pdcReceivableAccount || "112301");
      lines.push({
        accountId: treasury.accountId,
        debit: amt,
        currency: cur,
        exchangeRate: clearRate,
        baseDebit: clearBaseAmt,
        memo: `تحصيل شيك آجل #${pdc.chequeNumber} في ${treasury.nameAr}`,
      });
      lines.push({
        accountId: pdcRecAcc.id,
        credit: amt,
        currency: cur,
        exchangeRate: issueRate,
        baseCredit: baseAmt,
        memo: `إقفال أوراق قبض شيك #${pdc.chequeNumber}`,
      });
      const fxDiff = round4(dSub(clearBaseAmt, baseAmt, 4));
      if (Math.abs(fxDiff) > 0.005) {
        if (fxDiff > 0) {
          const gainAcc = await ensureStandardCoaAccountTx(tx, ctrl.realizedFxGainAccount || "421101");
          lines.push({ accountId: gainAcc.id, credit: fxDiff, currency: "YER", exchangeRate: 1, memo: `فرق عملة تحصيل شيك ${pdc.pdcNumber}` });
        } else {
          const lossAcc = await ensureStandardCoaAccountTx(tx, ctrl.realizedFxLossAccount || "532101");
          lines.push({ accountId: lossAcc.id, debit: Math.abs(fxDiff), currency: "YER", exchangeRate: 1, memo: `فرق عملة تحصيل شيك ${pdc.pdcNumber}` });
        }
      }
    } else {
      const pdcPayAcc = await ensureStandardCoaAccountTx(tx, ctrl.pdcPayableAccount || "211201");
      lines.push({
        accountId: pdcPayAcc.id,
        debit: amt,
        currency: cur,
        exchangeRate: issueRate,
        baseDebit: baseAmt,
        memo: `صرف شيك آجل #${pdc.chequeNumber}`,
      });
      lines.push({
        accountId: treasury.accountId,
        credit: amt,
        currency: cur,
        exchangeRate: clearRate,
        baseCredit: clearBaseAmt,
        memo: `خصم شيك #${pdc.chequeNumber} من ${treasury.nameAr}`,
      });
      const fxDiff = round4(dSub(baseAmt, clearBaseAmt, 4));
      if (Math.abs(fxDiff) > 0.005) {
        if (fxDiff > 0) {
          const gainAcc = await ensureStandardCoaAccountTx(tx, ctrl.realizedFxGainAccount || "421101");
          lines.push({ accountId: gainAcc.id, credit: fxDiff, currency: "YER", exchangeRate: 1, memo: `فرق عملة صرف شيك ${pdc.pdcNumber}` });
        } else {
          const lossAcc = await ensureStandardCoaAccountTx(tx, ctrl.realizedFxLossAccount || "532101");
          lines.push({ accountId: lossAcc.id, debit: Math.abs(fxDiff), currency: "YER", exchangeRate: 1, memo: `فرق عملة صرف شيك ${pdc.pdcNumber}` });
        }
      }
    }

    const je = await postJournalEntry({
      tx,
      date: clearDate,
      reference: pdc.pdcNumber,
      narrationAr: `تحصيل/صرف شيك آجل رقم ${pdc.chequeNumber}`,
      narrationEn: `Clearance of PDC #${pdc.chequeNumber}`,
      sourceType: "PDC_CLEARANCE",
      sourceId: pdc.id,
      createdById: actorId,
      skipApprovalCheck: true,
      lines,
    });

    await syncTreasuryBalancesFromGlTx(tx);

    const transition = await tx.postDatedCheque.updateMany({
      where: { id: pdc.id, status: { notIn: ["CLEARED", "BOUNCED", "CANCELLED"] } },
      data: {
        status: "CLEARED",
        treasuryId: treasury.id,
        clearJournalEntryId: je.id,
        clearedAt: clearDate,
      },
    });
    if (transition.count === 0) {
      throw new Error("PDC_ALREADY_TRANSITIONED:concurrent_clear_rejected");
    }
    const updated = await tx.postDatedCheque.findUniqueOrThrow({ where: { id: pdc.id } });
    return { pdc: updated, journalEntry: je };
  });
}

export async function bouncePostDatedCheque(input: {
  pdcId: string;
  bounceDate?: Date | string;
  bounceReason: string;
  bankFeeAmount?: number;
  feeTreasuryId?: string | null;
  createdById?: string | null;
  tx?: Prisma.TransactionClient;
}) {
  return runAtomic(input.tx, async (tx) => {
    if (!isSqliteRuntime()) {
      await tx.$queryRawUnsafe(`SELECT id FROM "PostDatedCheque" WHERE id = $1 FOR UPDATE`, input.pdcId);
    }
    const pdc = await tx.postDatedCheque.findUnique({ where: { id: input.pdcId } });
    if (!pdc) throw new Error("PDC_NOT_FOUND");
    if (pdc.status === "BOUNCED" || pdc.status === "CANCELLED") {
      throw new Error(`PDC_ALREADY_BOUNCED_OR_CANCELLED:${pdc.status}`);
    }
    const bounceDate = input.bounceDate ? parseYmdEnd(input.bounceDate) : new Date();
    const actorId = await resolveActorIdTx(tx, input.createdById);
    const settingsRow = await tx.systemSettings.findUnique({ where: { id: "default" } });
    const ctrl = parseAccountingSettings(settingsRow).controlAccounts;

    // 1. Restore allocated SalesInvoices / VendorBills
    let parsedAllocs: Array<{ invoiceId?: string; billId?: string; amount?: number; settledDocAmt?: number }> = [];
    try {
      const raw = JSON.parse(pdc.allocationsJson || "[]");
      if (Array.isArray(raw)) parsedAllocs = raw;
    } catch {
      parsedAllocs = [];
    }

    for (const alloc of parsedAllocs) {
      const restoreAmt = round4(toNum(alloc.settledDocAmt ?? alloc.amount));
      if (restoreAmt <= 0) continue;
      if (pdc.direction === "RECEIVABLE" && alloc.invoiceId) {
        if (!isSqliteRuntime()) {
          await tx.$queryRawUnsafe(`SELECT id FROM "SalesInvoice" WHERE id = $1 FOR UPDATE`, alloc.invoiceId);
        }
        const inv = await tx.salesInvoice.findUnique({ where: { id: alloc.invoiceId } });
        if (inv) {
          const nextPaid = Math.max(0, round4(dSub(toNum(inv.paidAmount), restoreAmt, 4)));
          const nextDue = round4(dAdd(toNum(inv.balanceDue), restoreAmt, 4));
          await tx.salesInvoice.update({
            where: { id: inv.id },
            data: {
              paidAmount: nextPaid,
              balanceDue: nextDue,
              status: nextPaid <= 0.005 ? "POSTED" : "PARTIALLY_PAID",
            },
          });
        }
      } else if (pdc.direction === "PAYABLE" && alloc.billId) {
        if (!isSqliteRuntime()) {
          await tx.$queryRawUnsafe(`SELECT id FROM "VendorBill" WHERE id = $1 FOR UPDATE`, alloc.billId);
        }
        const bill = await tx.vendorBill.findUnique({ where: { id: alloc.billId } });
        if (bill) {
          const nextPaid = Math.max(0, round4(dSub(toNum(bill.paidAmount), restoreAmt, 4)));
          const nextDue = round4(dAdd(toNum(bill.balanceDue), restoreAmt, 4));
          await tx.vendorBill.update({
            where: { id: bill.id },
            data: {
              paidAmount: nextPaid,
              balanceDue: nextDue,
              status: nextPaid <= 0.005 ? "POSTED" : "PARTIALLY_PAID",
            },
          });
        }
      }
    }

    // 2. Construct exact symmetric reversal lines:
    // - Reverse all subledger/FX lines from issueJournalEntryId
    // - Credit 112301/211201 (if not yet cleared) OR Treasury (if bounced after clearance, plus reverse PDC->Treasury net effect cleanly)
    const wasCleared = pdc.status === "CLEARED" && Boolean(pdc.clearJournalEntryId);
    if (!pdc.issueJournalEntryId) {
      throw new Error("PDC_MISSING_ISSUE_JOURNAL");
    }
    const issueJe = await tx.journalEntry.findUnique({
      where: { id: pdc.issueJournalEntryId },
      include: { lines: true },
    });
    if (!issueJe) throw new Error("PDC_ISSUE_JOURNAL_NOT_FOUND");

    const lines: JournalLineInput[] = [];
    const pdcControlCode = pdc.direction === "RECEIVABLE" ? ctrl.pdcReceivableAccount || "112301" : ctrl.pdcPayableAccount || "211201";
    const pdcControlAcc = await ensureStandardCoaAccountTx(tx, pdcControlCode);

    if (wasCleared && pdc.clearJournalEntryId) {
      const clearJe = await tx.journalEntry.findUnique({
        where: { id: pdc.clearJournalEntryId },
        include: { lines: true },
      });
      // Reverse both issueJe and clearJe lines except the net 112301/211201 leg cancels out
      for (const l of issueJe.lines) {
        if (l.accountId === pdcControlAcc.id) continue;
        lines.push({
          accountId: l.accountId,
          debit: toNum(l.credit),
          credit: toNum(l.debit),
          currency: l.currencyCode || l.currency,
          exchangeRate: toNum(l.exchangeRate, 1),
          baseDebit: toNum(l.baseCredit) || toNum(l.creditBase),
          baseCredit: toNum(l.baseDebit) || toNum(l.debitBase),
          memo: `ارتداد شيك محصل #${pdc.chequeNumber}: ${input.bounceReason}`,
        });
      }
      if (clearJe) {
        for (const l of clearJe.lines) {
          if (l.accountId === pdcControlAcc.id) continue;
          lines.push({
            accountId: l.accountId,
            debit: toNum(l.credit),
            credit: toNum(l.debit),
            currency: l.currencyCode || l.currency,
            exchangeRate: toNum(l.exchangeRate, 1),
            baseDebit: toNum(l.baseCredit) || toNum(l.creditBase),
            baseCredit: toNum(l.baseDebit) || toNum(l.debitBase),
            memo: `إلغاء إيداع شيك مرتد #${pdc.chequeNumber}: ${input.bounceReason}`,
          });
        }
      }
    } else {
      for (const l of issueJe.lines) {
        lines.push({
          accountId: l.accountId,
          debit: toNum(l.credit),
          credit: toNum(l.debit),
          currency: l.currencyCode || l.currency,
          exchangeRate: toNum(l.exchangeRate, 1),
          baseDebit: toNum(l.baseCredit) || toNum(l.creditBase),
          baseCredit: toNum(l.baseDebit) || toNum(l.debitBase),
          memo: `ارتداد/إلغاء شيك آجل #${pdc.chequeNumber}: ${input.bounceReason}`,
        });
      }
    }

    const bankFee = round4(toNum(input.bankFeeAmount));
    if (bankFee > 0 && input.feeTreasuryId) {
      const feeTr = await tx.treasuryAccount.findUnique({ where: { id: input.feeTreasuryId } });
      if (!feeTr) throw new Error("FEE_TREASURY_NOT_FOUND");
      const feeAcc = await ensureStandardCoaAccountTx(tx, ctrl.bankFeeAccount || "531201");
      lines.push({ accountId: feeAcc.id, debit: bankFee, currency: "YER", exchangeRate: 1, memo: `عمولة ارتداد شيك #${pdc.chequeNumber}` });
      lines.push({ accountId: feeTr.accountId, credit: bankFee, currency: "YER", exchangeRate: 1, memo: `خصم عمولة ارتداد شيك #${pdc.chequeNumber}` });
    }

    const bounceReasonText = (input.bounceReason || "ارتداد شيك").trim();
    const je = await postJournalEntry({
      tx,
      date: bounceDate,
      reference: `BNC-${pdc.pdcNumber}`,
      narrationAr: `إثبات ارتداد الشيك الآجل رقم ${pdc.chequeNumber}: ${bounceReasonText}`,
      narrationEn: `Bounced PDC #${pdc.chequeNumber}: ${bounceReasonText}`,
      sourceType: "PDC_BOUNCE",
      sourceId: pdc.id,
      createdById: actorId,
      skipApprovalCheck: true,
      lines,
    });

    await syncTreasuryBalancesFromGlTx(tx);

    const updated = await tx.postDatedCheque.update({
      where: { id: pdc.id },
      data: {
        status: "BOUNCED",
        bounceJournalEntryId: je.id,
        bouncedAt: bounceDate,
        bounceReason: bounceReasonText,
      },
    });
    return { pdc: updated, journalEntry: je };
  });
}

export async function listPostDatedCheques(filter?: {
  direction?: "RECEIVABLE" | "PAYABLE";
  status?: string;
  maturityDaysAhead?: number;
}) {
  const days = filter?.maturityDaysAhead ?? 7;
  const horizon = new Date(Date.now() + days * 86_400_000);
  const items = await prisma.postDatedCheque.findMany({
    where: {
      ...(filter?.direction ? { direction: filter.direction } : {}),
      ...(filter?.status ? { status: filter.status } : {}),
    },
    orderBy: [{ maturityDate: "asc" }, { createdAt: "desc" }],
  });
  const maturityAlerts = items.filter(
    (c) =>
      (c.status === "RECEIVED" || c.status === "ISSUED" || c.status === "DEPOSITED") &&
      c.maturityDate.getTime() <= horizon.getTime()
  );
  return { items, maturityAlerts };
}

// =============================================================================
// 3. PETTY CASH IMPREST MANAGEMENT
// =============================================================================

export async function createPettyCashFund(input: {
  nameAr: string;
  nameEn?: string;
  custodianUserId?: string | null;
  custodianName: string;
  imprestLimit: number;
  singleExpenseLimit?: number;
  initialFloat?: number;
  sourceTreasuryId?: string | null;
  currencyCode?: string;
  costCenterId?: string | null;
  notes?: string | null;
  createdById?: string | null;
  tenantSlug?: string | null;
  tx?: Prisma.TransactionClient;
}) {
  return runAtomic(input.tx, async (tx) => {
    const nameAr = input.nameAr.trim();
    const custodianName = input.custodianName.trim();
    if (!nameAr || !custodianName) throw new Error("PETTY_CASH_NAME_AND_CUSTODIAN_REQUIRED");
    const imprestLimit = round4(toNum(input.imprestLimit));
    if (imprestLimit <= 0) throw new Error("INVALID_IMPREST_LIMIT");
    const singleExpenseLimit = Math.max(0, round4(toNum(input.singleExpenseLimit)));
    const cur = (input.currencyCode || "YER").trim().toUpperCase();
    const tenantSlug = input.tenantSlug || getActiveTenantSlug();

    // Ensure parent 111300 (Petty Cash Imprest Funds) exists, then provision Gen-6 leaf under 111300 -> starts with "111" so Treasury & Cash Flow stay 100% tied!
    await ensureStandardCoaAccountTx(tx, "111300");
    const fundId = crypto.randomUUID();
    const codeSuffix = `${Date.now().toString().slice(-4)}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`;
    await ensureStandardCoaAccountTx(tx, "111390");
    const prov = await provisionEntityGen6AccountAndCostCenter(
      {
        entityType: "TREASURY",
        entityId: fundId,
        nameAr: `عهدة ${nameAr}`,
        nameEn: input.nameEn?.trim() || `Petty Cash: ${nameAr}`,
        parentControlCode: "111390",
      },
      tx
    );

    const trCode = `PCF-${codeSuffix}`;
    const treasury = await tx.treasuryAccount.create({
      data: {
        code: trCode,
        accountNumber: trCode,
        name: nameAr,
        nameAr: `عهدة: ${nameAr}`,
        nameEn: input.nameEn?.trim() || `Petty Cash: ${nameAr}`,
        type: "VAULT",
        currency: cur,
        currencyCode: cur,
        accountId: prov.account.id,
        balance: 0,
        balanceYER: 0,
        isActive: true,
        notes: input.notes?.trim() || "",
      },
    });

    const fund = await tx.pettyCashFund.create({
      data: {
        id: fundId,
        tenantSlug,
        code: trCode,
        nameAr,
        nameEn: input.nameEn?.trim() || nameAr,
        custodianUserId: input.custodianUserId || null,
        custodianName,
        treasuryAccountId: treasury.id,
        accountId: prov.account.id,
        imprestLimit,
        singleExpenseLimit,
        currentBalance: 0,
        currencyCode: cur,
        isActive: true,
        costCenterId: input.costCenterId || prov.costCenterId,
        notes: input.notes?.trim() || null,
      },
    });

    const initialFloat = round4(toNum(input.initialFloat));
    if (initialFloat > 0) {
      if (!input.sourceTreasuryId) throw new Error("SOURCE_TREASURY_REQUIRED_FOR_INITIAL_FLOAT");
      const funded = await fundOrReplenishPettyCash({
        fundId: fund.id,
        amount: initialFloat,
        sourceTreasuryId: input.sourceTreasuryId,
        description: `تمويل تأسيسي لصندوق العهدة ${nameAr}`,
        createdById: input.createdById,
        tx,
      });
      return { fund: funded.fund, treasury, initialVoucher: funded.voucher };
    }

    return { fund, treasury, initialVoucher: null };
  });
}

export async function fundOrReplenishPettyCash(input: {
  fundId: string;
  amount: number;
  sourceTreasuryId: string;
  date?: Date | string;
  description?: string;
  createdById?: string | null;
  tx?: Prisma.TransactionClient;
}) {
  return runAtomic(input.tx, async (tx) => {
    const fund = await tx.pettyCashFund.findUnique({ where: { id: input.fundId } });
    if (!fund) throw new Error("PETTY_CASH_FUND_NOT_FOUND");
    if (!fund.isActive) throw new Error("PETTY_CASH_FUND_INACTIVE");

    const sourceTr = await tx.treasuryAccount.findUnique({ where: { id: input.sourceTreasuryId } });
    if (!sourceTr) throw new Error("SOURCE_TREASURY_NOT_FOUND");
    if (sourceTr.id === fund.treasuryAccountId) throw new Error("SAME_TREASURY_NOT_ALLOWED");

    const amt = round4(toNum(input.amount));
    if (amt <= 0) throw new Error("INVALID_REPLENISHMENT_AMOUNT");
    const nextBalance = round4(dAdd(toNum(fund.currentBalance), amt, 4));
    if (nextBalance - toNum(fund.imprestLimit) > 0.005) {
      throw new Error(
        `IMPREST_LIMIT_EXCEEDED: Replenishment would raise balance (${nextBalance}) above imprest limit (${toNum(fund.imprestLimit)}).`
      );
    }

    const postDate = input.date ? parseYmdEnd(input.date) : new Date();
    const actorId = await resolveActorIdTx(tx, input.createdById);
    const cur = (fund.currencyCode || "YER").toUpperCase();
    const rate = cur === "YER" ? 1 : await getExchangeRateToYER(tx, cur, postDate);
    const vCount = await tx.pettyCashVoucher.count();
    const voucherNumber = `PCV-${postDate.getUTCFullYear()}-${String(vCount + 1).padStart(4, "0")}-${crypto
      .randomBytes(2)
      .toString("hex")
      .toUpperCase()}`;
    const desc = input.description?.trim() || `تغذية/استعاضة صندوق العهدة ${fund.nameAr}`;

    const je = await postJournalEntry({
      tx,
      date: postDate,
      reference: voucherNumber,
      narrationAr: desc,
      narrationEn: `Petty Cash Replenishment (${voucherNumber})`,
      sourceType: "PETTY_CASH",
      sourceId: fund.id,
      createdById: actorId,
      skipApprovalCheck: true,
      lines: [
        { accountId: fund.accountId, debit: amt, currency: cur, exchangeRate: rate, memo: desc, costCenterId: fund.costCenterId },
        { accountId: sourceTr.accountId, credit: amt, currency: cur, exchangeRate: rate, memo: desc },
      ],
    });

    await syncTreasuryBalancesFromGlTx(tx);

    const voucher = await tx.pettyCashVoucher.create({
      data: {
        tenantSlug: fund.tenantSlug,
        voucherNumber,
        fundId: fund.id,
        voucherType: "REPLENISHMENT",
        date: postDate,
        amount: amt,
        sourceTreasuryId: sourceTr.id,
        costCenterId: fund.costCenterId,
        description: desc,
        status: "POSTED",
        journalEntryId: je.id,
        createdById: actorId,
      },
    });

    const updatedFund = await tx.pettyCashFund.update({
      where: { id: fund.id },
      data: { currentBalance: nextBalance },
    });

    return { fund: updatedFund, voucher, journalEntry: je };
  });
}

export async function postPettyCashExpenseVoucher(input: {
  fundId: string;
  amount: number;
  expenseAccountCode?: string;
  expenseAccountId?: string;
  date?: Date | string;
  description: string;
  receiptRef?: string | null;
  costCenterId?: string | null;
  projectId?: string | null;
  overrideBudget?: boolean;
  createdById?: string | null;
  tx?: Prisma.TransactionClient;
}) {
  return runAtomic(input.tx, async (tx) => {
    const fund = await tx.pettyCashFund.findUnique({ where: { id: input.fundId } });
    if (!fund) throw new Error("PETTY_CASH_FUND_NOT_FOUND");
    if (!fund.isActive) throw new Error("PETTY_CASH_FUND_INACTIVE");

    const amt = round4(toNum(input.amount));
    if (amt <= 0) throw new Error("INVALID_PETTY_CASH_EXPENSE_AMOUNT");
    if (toNum(fund.singleExpenseLimit) > 0 && amt - toNum(fund.singleExpenseLimit) > 0.005) {
      throw new Error(
        `SINGLE_VOUCHER_LIMIT_EXCEEDED: Expense (${amt}) exceeds custodian single-voucher limit (${toNum(fund.singleExpenseLimit)}).`
      );
    }
    const curBal = toNum(fund.currentBalance);
    if (amt - curBal > 0.005) {
      throw new Error(
        `INSUFFICIENT_PETTY_CASH: Fund balance (${curBal}) is lower than requested voucher (${amt}).`
      );
    }

    const postDate = input.date ? parseYmdEnd(input.date) : new Date();
    const actorId = await resolveActorIdTx(tx, input.createdById);
    const cur = (fund.currencyCode || "YER").toUpperCase();
    const rate = cur === "YER" ? 1 : await getExchangeRateToYER(tx, cur, postDate);

    const expAccount = input.expenseAccountId
      ? await tx.account.findUniqueOrThrow({ where: { id: input.expenseAccountId } })
      : await ensureStandardCoaAccountTx(tx, input.expenseAccountCode || "531101");

    await checkBudgetAvailabilityTx(tx, {
      accountId: expAccount.id,
      date: postDate,
      proposedBaseAmount: round4(dMul(amt, rate, 4)),
      costCenterId: input.costCenterId || fund.costCenterId || null,
      projectId: input.projectId || null,
      overrideBudget: input.overrideBudget,
      actorUserId: actorId,
    });

    const vCount = await tx.pettyCashVoucher.count();
    const voucherNumber = `PCE-${postDate.getUTCFullYear()}-${String(vCount + 1).padStart(4, "0")}-${crypto
      .randomBytes(2)
      .toString("hex")
      .toUpperCase()}`;
    const desc = input.description.trim() || `سند صرف نثري (${voucherNumber})`;

    const je = await postJournalEntry({
      tx,
      date: postDate,
      reference: voucherNumber,
      narrationAr: desc,
      narrationEn: `Petty Cash Expense (${voucherNumber})`,
      sourceType: "PETTY_CASH",
      sourceId: fund.id,
      projectId: input.projectId || null,
      costCenterId: input.costCenterId || fund.costCenterId || null,
      createdById: actorId,
      skipApprovalCheck: true,
      lines: [
        {
          accountId: expAccount.id,
          debit: amt,
          currency: cur,
          exchangeRate: rate,
          memo: desc,
          costCenterId: input.costCenterId || fund.costCenterId || null,
          projectId: input.projectId || null,
        },
        {
          accountId: fund.accountId,
          credit: amt,
          currency: cur,
          exchangeRate: rate,
          memo: desc,
        },
      ],
    });

    await syncTreasuryBalancesFromGlTx(tx);

    const voucher = await tx.pettyCashVoucher.create({
      data: {
        tenantSlug: fund.tenantSlug,
        voucherNumber,
        fundId: fund.id,
        voucherType: "EXPENSE",
        date: postDate,
        amount: amt,
        expenseAccountId: expAccount.id,
        costCenterId: input.costCenterId || fund.costCenterId || null,
        projectId: input.projectId || null,
        description: desc,
        receiptRef: input.receiptRef?.trim() || null,
        status: "POSTED",
        journalEntryId: je.id,
        createdById: actorId,
      },
    });

    const updatedFund = await tx.pettyCashFund.update({
      where: { id: fund.id },
      data: { currentBalance: Math.max(0, round4(dSub(curBal, amt, 4))) },
    });

    return { fund: updatedFund, voucher, journalEntry: je };
  });
}

export async function reconcilePettyCashCount(input: {
  fundId: string;
  countedAmount: number;
  date?: Date | string;
  description?: string;
  createdById?: string | null;
  tx?: Prisma.TransactionClient;
}) {
  return runAtomic(input.tx, async (tx) => {
    const fund = await tx.pettyCashFund.findUnique({ where: { id: input.fundId } });
    if (!fund) throw new Error("PETTY_CASH_FUND_NOT_FOUND");
    const counted = Math.max(0, round4(toNum(input.countedAmount)));
    const bookBal = toNum(fund.currentBalance);
    const variance = round4(dSub(counted, bookBal, 4));
    const postDate = input.date ? parseYmdEnd(input.date) : new Date();
    const actorId = await resolveActorIdTx(tx, input.createdById);
    const settingsRow = await tx.systemSettings.findUnique({ where: { id: "default" } });
    const ctrl = parseAccountingSettings(settingsRow).controlAccounts;
    const cur = (fund.currencyCode || "YER").toUpperCase();
    const rate = cur === "YER" ? 1 : await getExchangeRateToYER(tx, cur, postDate);

    let jeId: string | null = null;
    if (Math.abs(variance) > 0.005) {
      const desc =
        input.description?.trim() ||
        (variance < 0 ? `عجز جرد عهدة نثرية ${fund.nameAr}` : `فائض جرد عهدة نثرية ${fund.nameAr}`);
      const lines: JournalLineInput[] =
        variance < 0
          ? [
            {
              accountId: (await ensureStandardCoaAccountTx(tx, ctrl.cashShortAccount || "531301")).id,
              debit: Math.abs(variance),
              currency: cur,
              exchangeRate: rate,
              memo: desc,
              costCenterId: fund.costCenterId,
            },
            { accountId: fund.accountId, credit: Math.abs(variance), currency: cur, exchangeRate: rate, memo: desc },
          ]
          : [
            { accountId: fund.accountId, debit: variance, currency: cur, exchangeRate: rate, memo: desc },
            {
              accountId: (await ensureStandardCoaAccountTx(tx, ctrl.cashOverAccount || "423102")).id,
              credit: variance,
              currency: cur,
              exchangeRate: rate,
              memo: desc,
              costCenterId: fund.costCenterId,
            },
          ];

      const je = await postJournalEntry({
        tx,
        date: postDate,
        reference: fund.code,
        narrationAr: desc,
        narrationEn: `Petty Cash Count Variance (${fund.code})`,
        sourceType: "PETTY_CASH",
        sourceId: fund.id,
        createdById: actorId,
        skipApprovalCheck: true,
        lines,
      });
      jeId = je.id;
      await syncTreasuryBalancesFromGlTx(tx);
    }

    const vCount = await tx.pettyCashVoucher.count();
    const voucherNumber = `PCC-${postDate.getUTCFullYear()}-${String(vCount + 1).padStart(4, "0")}-${crypto
      .randomBytes(2)
      .toString("hex")
      .toUpperCase()}`;

    const voucher = await tx.pettyCashVoucher.create({
      data: {
        tenantSlug: fund.tenantSlug,
        voucherNumber,
        fundId: fund.id,
        voucherType: "COUNT_VARIANCE",
        date: postDate,
        amount: Math.abs(variance),
        countedAmount: counted,
        varianceAmount: variance,
        costCenterId: fund.costCenterId,
        description: input.description?.trim() || `محضر جرد عهدة ${fund.nameAr} (الفعلي ${counted} / الدفتري ${bookBal})`,
        status: "POSTED",
        journalEntryId: jeId,
        createdById: actorId,
      },
    });

    const updatedFund = await tx.pettyCashFund.update({
      where: { id: fund.id },
      data: { currentBalance: counted },
    });

    return { fund: updatedFund, voucher, variance };
  });
}

export async function listPettyCashFunds() {
  return prisma.pettyCashFund.findMany({
    include: {
      vouchers: { orderBy: [{ date: "desc" }, { createdAt: "desc" }], take: 30 },
    },
    orderBy: [{ isActive: "desc" }, { createdAt: "desc" }],
  });
}
