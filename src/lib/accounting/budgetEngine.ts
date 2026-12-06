import crypto from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { parseAccountingSettings } from "@/lib/accountingSettings";
import { dAdd, dDiv, dMul, dSub, round4Decimal, toDecimalNumber, type DecimalLike } from "@/lib/decimalMath";
import { getActiveTenantSlug } from "@/lib/tenant/tenantContext";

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

export interface BudgetLineInput {
  accountId: string;
  costCenterId?: string | null;
  projectId?: string | null;
  month: number; // 1..12
  budgetedAmount: number;
  notes?: string | null;
}

export async function upsertBudget(input: {
  budgetId?: string;
  budgetCode?: string;
  nameAr: string;
  nameEn?: string;
  fiscalYearCode: string;
  controlPolicy?: "OFF" | "WARN" | "BLOCK";
  notes?: string | null;
  lines: BudgetLineInput[];
  createdById?: string | null;
  tenantSlug?: string | null;
}) {
  return prisma.$transaction(async (tx) => {
    const fy = await tx.fiscalYear.findFirst({ where: { code: input.fiscalYearCode } });
    const yearNum = fy ? fy.startDate.getUTCFullYear() : Number(input.fiscalYearCode.replace(/\D+/g, "")) || new Date().getUTCFullYear();
    const tenantSlug = input.tenantSlug || getActiveTenantSlug();
    const policy =
      input.controlPolicy === "BLOCK" || input.controlPolicy === "OFF" ? input.controlPolicy : "WARN";

    if (!input.lines || input.lines.length === 0) {
      throw new Error("BUDGET_LINES_REQUIRED");
    }

    const totalBudgetBase = round4(
      input.lines.reduce((s, l) => dAdd(s, Math.max(0, toNum(l.budgetedAmount)), 4), 0)
    );

    let budgetId = input.budgetId;
    if (budgetId) {
      const existing = await tx.budgetHeader.findUnique({ where: { id: budgetId } });
      if (!existing) throw new Error("BUDGET_NOT_FOUND");
      if (existing.status === "APPROVED" || existing.status === "CLOSED") {
        throw new Error(`BUDGET_LOCKED:${existing.status}: Use reviseBudget action to revise an approved budget.`);
      }
      await tx.budgetLine.deleteMany({ where: { budgetId } });
      await tx.budgetHeader.update({
        where: { id: budgetId },
        data: {
          nameAr: input.nameAr.trim(),
          nameEn: input.nameEn?.trim() || input.nameAr.trim(),
          fiscalYearCode: input.fiscalYearCode,
          controlPolicy: policy,
          totalBudgetBase,
          notes: input.notes?.trim() || null,
        },
      });
    } else {
      const count = await tx.budgetHeader.count();
      const budgetCode =
        input.budgetCode?.trim() ||
        `BDG-${yearNum}-${String(count + 1).padStart(3, "0")}-${crypto
          .randomBytes(2)
          .toString("hex")
          .toUpperCase()}`;
      const header = await tx.budgetHeader.create({
        data: {
          tenantSlug,
          budgetCode,
          nameAr: input.nameAr.trim(),
          nameEn: input.nameEn?.trim() || input.nameAr.trim(),
          fiscalYearCode: input.fiscalYearCode,
          status: "DRAFT",
          controlPolicy: policy,
          totalBudgetBase,
          notes: input.notes?.trim() || null,
          createdById: input.createdById || null,
        },
      });
      budgetId = header.id;
    }

    for (const l of input.lines) {
      const month = Math.floor(Number(l.month));
      if (!Number.isFinite(month) || month < 1 || month > 12) {
        throw new Error(`INVALID_BUDGET_MONTH:${l.month}`);
      }
      const periodCode = `${yearNum}-${String(month).padStart(2, "0")}`;
      await tx.budgetLine.create({
        data: {
          tenantSlug,
          budgetId,
          accountId: l.accountId,
          costCenterId: l.costCenterId || null,
          projectId: l.projectId || null,
          month,
          periodCode,
          budgetedAmount: Math.max(0, round4(toNum(l.budgetedAmount))),
          notes: l.notes?.trim() || null,
        },
      });
    }

    return tx.budgetHeader.findUniqueOrThrow({
      where: { id: budgetId },
      include: { lines: { orderBy: [{ periodCode: "asc" }, { accountId: "asc" }] } },
    });
  });
}

export async function approveBudget(input: { budgetId: string; approvedById?: string | null }) {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.budgetHeader.findUnique({ where: { id: input.budgetId } });
    if (!existing) throw new Error("BUDGET_NOT_FOUND");
    if (existing.status === "CLOSED") throw new Error("BUDGET_CLOSED");

    return tx.budgetHeader.update({
      where: { id: existing.id },
      data: {
        status: existing.revisionNumber > 1 ? "REVISED" : "APPROVED",
        approvedById: input.approvedById || null,
        approvedAt: new Date(),
      },
      include: { lines: true },
    });
  });
}

export async function reviseBudget(input: {
  budgetId: string;
  controlPolicy?: "OFF" | "WARN" | "BLOCK";
  notes?: string | null;
  lines: BudgetLineInput[];
  revisedById?: string | null;
}) {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.budgetHeader.findUnique({ where: { id: input.budgetId } });
    if (!existing) throw new Error("BUDGET_NOT_FOUND");
    if (existing.status === "CLOSED") throw new Error("BUDGET_CLOSED");
    if (!input.lines || input.lines.length === 0) throw new Error("BUDGET_LINES_REQUIRED");

    const yearNum = Number(existing.fiscalYearCode.replace(/\D+/g, "")) || new Date().getUTCFullYear();
    const totalBudgetBase = round4(
      input.lines.reduce((s, l) => dAdd(s, Math.max(0, toNum(l.budgetedAmount)), 4), 0)
    );

    await tx.budgetLine.deleteMany({ where: { budgetId: existing.id } });
    for (const l of input.lines) {
      const month = Math.floor(Number(l.month));
      if (month < 1 || month > 12) throw new Error(`INVALID_BUDGET_MONTH:${l.month}`);
      const periodCode = `${yearNum}-${String(month).padStart(2, "0")}`;
      await tx.budgetLine.create({
        data: {
          tenantSlug: existing.tenantSlug,
          budgetId: existing.id,
          accountId: l.accountId,
          costCenterId: l.costCenterId || null,
          projectId: l.projectId || null,
          month,
          periodCode,
          budgetedAmount: Math.max(0, round4(toNum(l.budgetedAmount))),
          notes: l.notes?.trim() || null,
        },
      });
    }

    return tx.budgetHeader.update({
      where: { id: existing.id },
      data: {
        status: "REVISED",
        revisionNumber: existing.revisionNumber + 1,
        controlPolicy: input.controlPolicy || existing.controlPolicy,
        totalBudgetBase,
        approvedById: input.revisedById || existing.approvedById,
        approvedAt: new Date(),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
      },
      include: { lines: { orderBy: [{ periodCode: "asc" }, { accountId: "asc" }] } },
    });
  });
}

export async function checkBudgetAvailabilityTx(
  tx: Prisma.TransactionClient,
  input: {
    accountId: string;
    date: Date;
    proposedBaseAmount: number;
    costCenterId?: string | null;
    projectId?: string | null;
    overrideBudget?: boolean;
    actorUserId?: string | null;
  }
): Promise<{
  status: "OK" | "WARN" | "OVERRIDDEN";
  budgetedAmount: number;
  actualSpentBase: number;
  proposedBaseAmount: number;
  overBy: number;
  message?: string;
}> {
  const proposed = Math.max(0, round4(toNum(input.proposedBaseAmount)));
  if (proposed <= 0) {
    return { status: "OK", budgetedAmount: 0, actualSpentBase: 0, proposedBaseAmount: 0, overBy: 0 };
  }

  const acc = await tx.account.findUnique({ where: { id: input.accountId }, select: { type: true, code: true, nameAr: true } });
  if (!acc || acc.type !== "EXPENSE") {
    return { status: "OK", budgetedAmount: 0, actualSpentBase: 0, proposedBaseAmount: proposed, overBy: 0 };
  }

  const y = input.date.getUTCFullYear();
  const m = input.date.getUTCMonth() + 1;
  const periodCode = `${y}-${String(m).padStart(2, "0")}`;

  const budgetLines = await tx.budgetLine.findMany({
    where: {
      accountId: input.accountId,
      periodCode,
      budget: { status: { in: ["APPROVED", "REVISED"] } },
      ...(input.costCenterId ? { OR: [{ costCenterId: input.costCenterId }, { costCenterId: null }] } : {}),
      ...(input.projectId ? { OR: [{ projectId: input.projectId }, { projectId: null }] } : {}),
    },
    include: { budget: { select: { controlPolicy: true, budgetCode: true } } },
  });

  if (budgetLines.length === 0) {
    return { status: "OK", budgetedAmount: 0, actualSpentBase: 0, proposedBaseAmount: proposed, overBy: 0 };
  }

  const settingsRow = await tx.systemSettings.findUnique({ where: { id: "default" } });
  const globalPolicy = parseAccountingSettings(settingsRow).budgetControlPolicy;

  let effectivePolicy: "OFF" | "WARN" | "BLOCK" = globalPolicy;
  for (const bl of budgetLines) {
    if (bl.budget.controlPolicy === "BLOCK") {
      effectivePolicy = "BLOCK";
      break;
    }
    if (bl.budget.controlPolicy === "WARN" && effectivePolicy === "OFF") {
      effectivePolicy = "WARN";
    }
  }
  if (budgetLines.every((bl) => bl.budget.controlPolicy === "OFF") && globalPolicy === "OFF") {
    return { status: "OK", budgetedAmount: 0, actualSpentBase: 0, proposedBaseAmount: proposed, overBy: 0 };
  }

  const budgetedAmount = round4(budgetLines.reduce((s, l) => dAdd(s, toNum(l.budgetedAmount), 4), 0));
  const startOfMonth = new Date(Date.UTC(y, m - 1, 1, 0, 0, 0, 0));
  const endOfMonth = new Date(Date.UTC(y, m, 0, 23, 59, 59, 999));

  const actualLines = await tx.journalEntryLine.findMany({
    where: {
      accountId: input.accountId,
      ...(input.costCenterId ? { costCenterId: input.costCenterId } : {}),
      ...(input.projectId ? { projectId: input.projectId } : {}),
      journalEntry: {
        status: "POSTED",
        documentStatus: "POSTED",
        entryType: { not: "YEAR_END_CLOSING" },
        date: { gte: startOfMonth, lte: endOfMonth },
      },
    },
    select: { baseDebit: true, baseCredit: true, debitBase: true, creditBase: true },
  });

  const actualSpentBase = round4(
    actualLines.reduce((s, l) => {
      const dr = toNum(l.baseDebit) || toNum(l.debitBase);
      const cr = toNum(l.baseCredit) || toNum(l.creditBase);
      return dAdd(s, dSub(dr, cr, 4), 4);
    }, 0)
  );

  const projected = round4(dAdd(actualSpentBase, proposed, 4));
  const overBy = round4(dSub(projected, budgetedAmount, 4));
  if (overBy <= 0.005) {
    return { status: "OK", budgetedAmount, actualSpentBase, proposedBaseAmount: proposed, overBy: 0 };
  }

  const msg = `تجاوز الموازنة التقديرية لحساب ${acc.code} (${acc.nameAr}) في الفترة ${periodCode}: المعتمد=${budgetedAmount}, المنصرف=${actualSpentBase}, المطلوب=${proposed}, التجاوز=${overBy}`;

  if (effectivePolicy === "BLOCK" && !input.overrideBudget) {
    throw new Error(`BUDGET_EXCEEDED_BLOCKED: ${msg}`);
  }

  if (input.overrideBudget && input.actorUserId) {
    await tx.auditLog.create({
      data: {
        userId: input.actorUserId,
        action: "POST",
        entity: "BudgetHeader",
        entityId: budgetLines[0].budgetId,
        details: { event: "BUDGET_EXCEEDED_OVERRIDE", periodCode, accountCode: acc.code, overBy },
      },
    });
    return {
      status: "OVERRIDDEN",
      budgetedAmount,
      actualSpentBase,
      proposedBaseAmount: proposed,
      overBy,
      message: msg,
    };
  }

  return {
    status: "WARN",
    budgetedAmount,
    actualSpentBase,
    proposedBaseAmount: proposed,
    overBy,
    message: msg,
  };
}

export async function getBudgetVsActualReport(filter?: {
  fiscalYearCode?: string;
  costCenterId?: string;
  projectId?: string;
}) {
  const headers = await prisma.budgetHeader.findMany({
    where: {
      ...(filter?.fiscalYearCode ? { fiscalYearCode: filter.fiscalYearCode } : {}),
    },
    include: {
      lines: {
        where: {
          ...(filter?.costCenterId ? { costCenterId: filter.costCenterId } : {}),
          ...(filter?.projectId ? { projectId: filter.projectId } : {}),
        },
        orderBy: [{ periodCode: "asc" }],
      },
    },
    orderBy: [{ fiscalYearCode: "desc" }, { createdAt: "desc" }],
  });

  const allLines = headers.flatMap((h) => h.lines);
  if (allLines.length === 0) {
    return { budgets: headers, rows: [], totals: { budgetedTotal: 0, actualTotal: 0, varianceTotal: 0 } };
  }

  const accountIds = Array.from(new Set(allLines.map((l) => l.accountId)));
  const costCenterIds = Array.from(new Set(allLines.map((l) => l.costCenterId).filter((id): id is string => Boolean(id))));
  const periodCodes = Array.from(new Set(allLines.map((l) => l.periodCode))).sort();
  const minPeriod = periodCodes[0];
  const maxPeriod = periodCodes[periodCodes.length - 1];
  const [minY, minM] = minPeriod.split("-").map(Number);
  const [maxY, maxM] = maxPeriod.split("-").map(Number);

  const [accounts, costCenters, postedLines] = await Promise.all([
    prisma.account.findMany({ where: { id: { in: accountIds } }, select: { id: true, code: true, nameAr: true, type: true } }),
    costCenterIds.length > 0
      ? prisma.costCenter.findMany({ where: { id: { in: costCenterIds } }, select: { id: true, code: true, nameAr: true } })
      : Promise.resolve([]),
    prisma.journalEntryLine.findMany({
      where: {
        accountId: { in: accountIds },
        journalEntry: {
          status: "POSTED",
          documentStatus: "POSTED",
          entryType: { not: "YEAR_END_CLOSING" },
          date: {
            gte: new Date(Date.UTC(minY, minM - 1, 1, 0, 0, 0)),
            lte: new Date(Date.UTC(maxY, maxM, 0, 23, 59, 59, 999)),
          },
        },
      },
      include: { journalEntry: { select: { date: true } } },
    }),
  ]);

  const accMap = new Map(accounts.map((a) => [a.id, a]));
  const ccMap = new Map(costCenters.map((c) => [c.id, c]));

  const rows = allLines.map((bl) => {
    const acc = accMap.get(bl.accountId);
    const cc = bl.costCenterId ? ccMap.get(bl.costCenterId) : undefined;
    const actual = round4(
      postedLines
        .filter((jl) => {
          if (jl.accountId !== bl.accountId) return false;
          if (bl.costCenterId && jl.costCenterId !== bl.costCenterId) return false;
          if (bl.projectId && jl.projectId !== bl.projectId) return false;
          const pc = jl.journalEntry.date.toISOString().slice(0, 7);
          return pc === bl.periodCode;
        })
        .reduce((s, jl) => {
          const dr = toNum(jl.baseDebit) || toNum(jl.debitBase);
          const cr = toNum(jl.baseCredit) || toNum(jl.creditBase);
          const signed = acc?.type === "REVENUE" ? dSub(cr, dr, 4) : dSub(dr, cr, 4);
          return dAdd(s, signed, 4);
        }, 0)
    );
    const budgeted = round4(toNum(bl.budgetedAmount));
    const variance = round4(dSub(budgeted, actual, 4));
    const utilizationPct = budgeted > 0 ? round4(dMul(dDiv(actual, budgeted, 6), 100, 2)) : 0;

    return {
      lineId: bl.id,
      budgetId: bl.budgetId,
      periodCode: bl.periodCode,
      month: bl.month,
      accountId: bl.accountId,
      accountCode: acc?.code || "",
      accountNameAr: acc?.nameAr || "",
      accountType: acc?.type || "EXPENSE",
      costCenterId: bl.costCenterId,
      costCenterCode: cc?.code || null,
      costCenterNameAr: cc?.nameAr || null,
      projectId: bl.projectId,
      budgetedAmount: budgeted,
      actualAmount: actual,
      variance,
      utilizationPct,
      isOverBudget: acc?.type === "REVENUE" ? actual < budgeted : actual > budgeted,
    };
  });

  const budgetedTotal = round4(rows.reduce((s, r) => dAdd(s, r.budgetedAmount, 4), 0));
  const actualTotal = round4(rows.reduce((s, r) => dAdd(s, r.actualAmount, 4), 0));
  const varianceTotal = round4(dSub(budgetedTotal, actualTotal, 4));

  return {
    budgets: headers,
    rows,
    totals: { budgetedTotal, actualTotal, varianceTotal },
  };
}
