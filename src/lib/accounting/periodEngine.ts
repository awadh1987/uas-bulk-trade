import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { generateFinancialReports } from "@/lib/accounting/ledgerService";
import { parseAccountingSettings, assertNotInLockedPeriod } from "@/lib/accountingSettings";
import { dAdd, dMul, dSub, round4Decimal } from "@/lib/decimalMath";

type Db = Prisma.TransactionClient | typeof prisma;

const ARABIC_MONTHS = [
  "يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو",
  "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر",
];
const ENGLISH_MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

export type AccountingPeriodStatus = "OPEN" | "SOFT_CLOSED" | "HARD_CLOSED";

export async function ensurePeriodsForYear(
  year: number,
  fiscalYearId?: string | null,
  client: Db = prisma
) {
  const safeYear = Math.max(2000, Math.min(2100, Math.floor(year)));
  let resolvedFyId = fiscalYearId ?? null;
  if (!resolvedFyId) {
    const fy = await client.fiscalYear.findFirst({
      where: {
        startDate: { lte: new Date(Date.UTC(safeYear, 6, 1)) },
        endDate: { gte: new Date(Date.UTC(safeYear, 6, 1)) },
      },
      select: { id: true },
    });
    resolvedFyId = fy?.id ?? null;
  }

  const createdOrExisting = [];
  for (let month = 1; month <= 12; month++) {
    const code = `${safeYear}-${String(month).padStart(2, "0")}`;
    const existing = await client.accountingPeriod.findUnique({ where: { code } });
    if (existing) {
      createdOrExisting.push(existing);
      continue;
    }
    const startDate = new Date(Date.UTC(safeYear, month - 1, 1, 0, 0, 0, 0));
    const endDate = new Date(Date.UTC(safeYear, month, 0, 23, 59, 59, 999));
    const row = await client.accountingPeriod.create({
      data: {
        fiscalYearId: resolvedFyId,
        year: safeYear,
        month,
        code,
        nameAr: `${ARABIC_MONTHS[month - 1]} ${safeYear}`,
        nameEn: `${ENGLISH_MONTHS[month - 1]} ${safeYear}`,
        startDate,
        endDate,
        status: "OPEN",
      },
    });
    createdOrExisting.push(row);
  }
  return createdOrExisting;
}

export async function listAccountingPeriods(
  filters: { year?: number; fiscalYearId?: string } = {},
  client: Db = prisma
) {
  if (filters.year) {
    await ensurePeriodsForYear(filters.year, filters.fiscalYearId ?? null, client);
  }
  return client.accountingPeriod.findMany({
    where: {
      ...(filters.year ? { year: filters.year } : {}),
      ...(filters.fiscalYearId ? { fiscalYearId: filters.fiscalYearId } : {}),
    },
    orderBy: [{ year: "desc" }, { month: "asc" }],
  });
}

/**
 * Enforces monthly AccountingPeriod locks inside postJournalEntry():
 * - HARD_CLOSED blocks ALL postings unconditionally (except YEAR_END_CLOSING/OPENING if bypassed before calling).
 * - SOFT_CLOSED blocks normal operational postings unless `allowLockedAdjustment` is true.
 */
export async function assertDateInOpenAccountingPeriod(
  tx: Db,
  entryDate: Date,
  options: { allowSoftCloseOverride?: boolean } = {}
) {
  const year = entryDate.getUTCFullYear();
  const month = entryDate.getUTCMonth() + 1;
  const code = `${year}-${String(month).padStart(2, "0")}`;

  const period = await tx.accountingPeriod.findFirst({
    where: {
      OR: [
        { code },
        { startDate: { lte: entryDate }, endDate: { gte: entryDate } },
      ],
    },
  });

  if (!period) return;

  if (period.status === "HARD_CLOSED") {
    throw new Error(
      `PERIOD_HARD_CLOSED: الفترة المحاسبية الشهرية (${period.code} - ${period.nameAr}) مقفلة إقفالاً نهائياً ولا تقبل أي قيود.`
    );
  }

  if (period.status === "SOFT_CLOSED" && !options.allowSoftCloseOverride) {
    throw new Error(
      `PERIOD_SOFT_CLOSED: الفترة المحاسبية (${period.code} - ${period.nameAr}) مقفلة إقفالاً مؤقتاً (Soft Close). يتطلب صلاحية قيود التسوية لترحيلها.`
    );
  }
}

/**
 * Enforces commercial period & fiscal-year locks:
 * 1. Closed FiscalYear blocks ALL postings/edits/voids (never overridable).
 * 2. Monthly AccountingPeriod (HARD_CLOSED always blocked; SOFT_CLOSED requires allowSoftCloseOverride).
 * 3. SystemSettings.periodLockDate (requires allowPeriodLockOverride to post on or before lock date).
 */
export async function assertCommercialPostingDateOpenTx(
  tx: Db,
  targetDate: Date | string,
  options: { allowSoftCloseOverride?: boolean; allowPeriodLockOverride?: boolean } = {}
): Promise<void> {
  const d = targetDate instanceof Date ? targetDate : new Date(targetDate);
  if (Number.isNaN(d.getTime())) return;

  const closedFy = await tx.fiscalYear.findFirst({
    where: {
      startDate: { lte: d },
      endDate: { gte: d },
      status: { in: ["CLOSED", "CLOSING_IN_PROGRESS"] },
    },
    select: { code: true, nameAr: true, status: true },
  });
  if (closedFy) {
    throw new Error(
      `FISCAL_YEAR_CLOSED: السنة المالية (${closedFy.code} - ${closedFy.nameAr}) مقفلة نهائياً ولا تقبل أي ترحيل أو تعديل أو إلغاء.`
    );
  }

  await assertDateInOpenAccountingPeriod(tx, d, {
    allowSoftCloseOverride: Boolean(options.allowSoftCloseOverride),
  });

  if (!options.allowPeriodLockOverride) {
    const settingsRow = await tx.systemSettings.findUnique({ where: { id: "default" } });
    const parsedSettings = parseAccountingSettings(settingsRow);
    const lockCheck = assertNotInLockedPeriod(d, parsedSettings.periodLockDate);
    if (!lockCheck.ok) {
      throw new Error(`PERIOD_LOCKED: ${lockCheck.error || "Period is locked"}`);
    }
  }
}

export async function runPeriodCloseChecklist(
  periodId: string,
  client: Db = prisma
) {
  const period = await client.accountingPeriod.findUnique({ where: { id: periodId } });
  if (!period) throw new Error("ACCOUNTING_PERIOD_NOT_FOUND");

  const [pendingApprovals, pendingPeriodJournals, activeDrafts, stockBalances, reports, unpostedDepreciations, reconModule] = await Promise.all([
    client.approvalRequest.count({
      where: {
        status: "PENDING",
        createdAt: { gte: period.startDate, lte: period.endDate },
      },
    }),
    client.journalEntry.count({
      where: {
        status: "PENDING_APPROVAL",
        date: { gte: period.startDate, lte: period.endDate },
      },
    }),
    client.workspaceDraft.count({
      where: {
        status: "ACTIVE_DRAFT",
        createdAt: { gte: period.startDate, lte: period.endDate },
      },
    }),
    client.stockBalance.findMany({
      select: { qtyOnHandBase: true, onHandBaseQty: true, avgUnitCostBase: true },
    }),
    generateFinancialReports({
      toDate: period.endDate,
    }),
    client.fixedAsset.count({
      where: {
        status: "ACTIVE",
        depreciationMethod: { not: "NONE" },
        category: { not: "LAND" },
        inServiceDate: { lte: period.endDate },
        depreciationRuns: {
          none: { periodCode: period.code, status: "POSTED" },
        },
      },
    }),
    import("@/lib/accounting/reconciliationEngine").then((m) =>
      m.runSubLedgerReconciliation({ asOfDate: period.endDate }, client)
    ),
  ]);

  const inventorySubLedgerValue = round4Decimal(
    stockBalances.reduce(
      (sum, sb) =>
        dAdd(sum, dMul(Math.max(Number(sb.onHandBaseQty), Number(sb.qtyOnHandBase)), Number(sb.avgUnitCostBase), 4), 4),
      0
    )
  );
  const glInventoryValue = round4Decimal(
    reports.balanceSheet.assetLines
      .filter((a) => a.code.startsWith("113"))
      .reduce((sum, a) => dAdd(sum, Number(a.balance), 4), 0)
  );
  const inventoryGlVariance = round4Decimal(dSub(inventorySubLedgerValue, glInventoryValue, 4));

  const recentFxReval = await client.journalEntry.count({
    where: {
      sourceType: "FX_REVALUATION",
      status: "POSTED",
      date: { gte: period.startDate, lte: period.endDate },
    },
  });

  const effectivePendingApprovals = Math.max(pendingApprovals, pendingPeriodJournals);
  const canHardClose = effectivePendingApprovals === 0 && reports.trialBalance.isBalanced;

  return {
    period,
    canHardClose,
    checks: {
      pendingApprovals: effectivePendingApprovals,
      activeDrafts,
      inventorySubLedgerValue,
      glInventoryValue,
      inventoryGlVariance,
      isInventoryTiedToGl: reconModule.inventory.isTied,
      isArTiedToGl: reconModule.ar.isTied,
      isApTiedToGl: reconModule.ap.isTied,
      isTreasuryTiedToGl: reconModule.treasury.isTied,
      grnClearingGlBalance: reconModule.inventory.grnClearingGlBalance,
      unpostedFixedAssetDepreciations: unpostedDepreciations,
      hasFxRevaluationRun: recentFxReval > 0,
      trialBalanceBalanced: reports.trialBalance.isBalanced,
      canHardClose,
    },
    reconciliation: reconModule,
  };
}

export async function updateAccountingPeriodStatus(input: {
  periodId: string;
  status: AccountingPeriodStatus;
  actorUserId?: string | null;
  actorRole?: string | null;
  notes?: string | null;
}) {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.accountingPeriod.findUnique({
      where: { id: input.periodId },
      include: { fiscalYear: { select: { code: true, status: true } } },
    });
    if (!existing) throw new Error("ACCOUNTING_PERIOD_NOT_FOUND");
    const coveringClosedFy =
      existing.fiscalYear?.status === "CLOSED"
        ? existing.fiscalYear
        : await tx.fiscalYear.findFirst({
          where: {
            status: "CLOSED",
            startDate: { lte: existing.endDate },
            endDate: { gte: existing.startDate },
          },
          select: { code: true, status: true },
        });
    if (coveringClosedFy) {
      throw new Error(
        `CLOSED_FISCAL_YEAR_REOPEN_FORBIDDEN: لا يمكن تعديل أو فتح الفترة (${existing.code}) لانتمائها إلى سنة مالية مقفلة نهائياً (${coveringClosedFy.code}).`
      );
    }
    if (existing.status === "HARD_CLOSED" && input.status !== "HARD_CLOSED") {
      // Fail closed: require explicit SUPER_ADMIN role AND a documented reason
      if (!input.actorRole || input.actorRole.trim().toUpperCase() !== "SUPER_ADMIN") {
        throw new Error(
          "HARD_CLOSE_REOPEN_FORBIDDEN: إعادة فتح فترة مقفلة إقفالاً نهائياً تقتصر على مدير النظام الأعلى فقط."
        );
      }
      if (!input.notes || !input.notes.trim()) {
        throw new Error(
          "REOPEN_REASON_REQUIRED: يرجى ذكر سبب موثق لإعادة فتح الفترة المقفلة نهائياً."
        );
      }
    }

    const updated = await tx.accountingPeriod.update({
      where: { id: existing.id },
      data: {
        status: input.status,
        closedById: input.status === "OPEN" ? null : input.actorUserId ?? null,
        closedAt: input.status === "OPEN" ? null : new Date(),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
      },
    });

    if (input.actorUserId) {
      await tx.auditLog.create({
        data: {
          userId: input.actorUserId,
          action: "PERIOD_STATUS_UPDATE",
          entity: "AccountingPeriod",
          entityId: updated.id,
          details: { code: updated.code, from: existing.status, to: updated.status },
        },
      });
    }

    return updated;
  });
}
