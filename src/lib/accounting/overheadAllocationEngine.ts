import crypto from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { parseTenantAdminConfigJson } from "@/lib/accountingSettings";
import { postJournalEntry } from "@/lib/accounting/ledgerService";
import { dAdd, dDiv, dMul, dSub, round2Decimal, round4Decimal, toDecimalNumber } from "@/lib/decimalMath";

type Db = Prisma.TransactionClient | typeof prisma;

export type OverheadAllocationDriver = "PERCENTAGE" | "REVENUE_SHARE" | "DIRECT_COST_SHARE";

export interface OverheadAllocationTarget {
  costCenterId: string;
  weightPercent?: number;
}

export interface OverheadAllocationRule {
  id: string;
  nameAr: string;
  nameEn?: string;
  sourceCostCenterId: string;
  allocationAccountCode: string;
  driver: OverheadAllocationDriver;
  targets: OverheadAllocationTarget[];
  isActive: boolean;
  updatedAt?: string;
}

export interface OverheadAllocationExecutionResult {
  ruleId: string;
  ruleNameAr: string;
  sourceCostCenterId: string;
  driver: OverheadAllocationDriver;
  poolAmountBase: number;
  skipped: boolean;
  reason?: string;
  journalEntryId: string | null;
  entryNumber: string | null;
  allocations: Array<{
    costCenterId: string;
    costCenterCode: string;
    costCenterNameAr: string;
    shareRatio: number;
    amountBase: number;
  }>;
}

const VALID_DRIVERS = new Set<OverheadAllocationDriver>([
  "PERCENTAGE",
  "REVENUE_SHARE",
  "DIRECT_COST_SHARE",
]);

function normalizeRule(raw: unknown): OverheadAllocationRule {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const id = String(obj.id || "").trim() || `OHR-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
  const nameAr = String(obj.nameAr || "").trim();
  if (!nameAr) {
    throw new Error("OVERHEAD_RULE_NAME_REQUIRED");
  }
  const sourceCostCenterId = String(obj.sourceCostCenterId || "").trim();
  if (!sourceCostCenterId) {
    throw new Error("OVERHEAD_SOURCE_COST_CENTER_REQUIRED");
  }
  const driverRaw = String(obj.driver || "PERCENTAGE").trim().toUpperCase() as OverheadAllocationDriver;
  if (!VALID_DRIVERS.has(driverRaw)) {
    throw new Error(`INVALID_OVERHEAD_DRIVER:${driverRaw}`);
  }
  const allocationAccountCode = String(obj.allocationAccountCode || "531101").trim() || "531101";
  const rawTargets = Array.isArray(obj.targets) ? obj.targets : [];
  const targets: OverheadAllocationTarget[] = [];
  const seenTargets = new Set<string>();
  for (const t of rawTargets) {
    const rec = t && typeof t === "object" ? (t as Record<string, unknown>) : {};
    const costCenterId = String(rec.costCenterId || "").trim();
    if (!costCenterId || seenTargets.has(costCenterId)) continue;
    if (costCenterId === sourceCostCenterId) {
      throw new Error("OVERHEAD_SOURCE_CANNOT_BE_TARGET");
    }
    seenTargets.add(costCenterId);
    targets.push({
      costCenterId,
      ...(rec.weightPercent !== undefined ? { weightPercent: Number(rec.weightPercent) || 0 } : {}),
    });
  }
  if (targets.length === 0) {
    throw new Error("OVERHEAD_TARGETS_REQUIRED");
  }
  if (driverRaw === "PERCENTAGE") {
    const sum = targets.reduce((s, t) => dAdd(s, Number(t.weightPercent) || 0, 4), 0);
    if (Math.abs(dSub(sum, 100, 4)) > 0.05) {
      throw new Error(`OVERHEAD_PERCENTAGES_MUST_SUM_100:${sum}`);
    }
  }
  return {
    id,
    nameAr,
    nameEn: obj.nameEn ? String(obj.nameEn).trim() : undefined,
    sourceCostCenterId,
    allocationAccountCode,
    driver: driverRaw,
    targets,
    isActive: obj.isActive !== undefined ? Boolean(obj.isActive) : true,
    updatedAt: new Date().toISOString(),
  };
}

export async function listOverheadAllocationRules(client: Db = prisma): Promise<OverheadAllocationRule[]> {
  const row = await client.systemSettings.findUnique({
    where: { id: "default" },
    select: { tenantAdminConfigJson: true },
  });
  const cfg = parseTenantAdminConfigJson(row?.tenantAdminConfigJson);
  const raw = Array.isArray(cfg.overheadAllocationRules) ? cfg.overheadAllocationRules : [];
  const out: OverheadAllocationRule[] = [];
  for (const item of raw) {
    try {
      out.push(normalizeRule(item));
    } catch {
      // ignore malformed historical entries
    }
  }
  return out;
}

export async function saveOverheadAllocationRules(
  rawRules: unknown[],
  client: Db = prisma
): Promise<OverheadAllocationRule[]> {
  const normalized = (Array.isArray(rawRules) ? rawRules : []).map(normalizeRule);

  // Validate all referenced CostCenters are active and unarchived, and allocation accounts are posting EXPENSE accounts
  const ccIds = new Set<string>();
  const accCodes = new Set<string>();
  for (const r of normalized) {
    ccIds.add(r.sourceCostCenterId);
    for (const t of r.targets) ccIds.add(t.costCenterId);
    accCodes.add(r.allocationAccountCode);
  }

  if (ccIds.size > 0) {
    const ccRows = await client.costCenter.findMany({
      where: { id: { in: Array.from(ccIds) } },
      select: { id: true, isActive: true, archivedAt: true },
    });
    const byId = new Map(ccRows.map((c) => [c.id, c]));
    for (const id of ccIds) {
      const c = byId.get(id);
      if (!c || !c.isActive || c.archivedAt !== null) {
        throw new Error(`COST_CENTER_INACTIVE_OR_NOT_FOUND:${id}`);
      }
    }
  }

  if (accCodes.size > 0) {
    const accRows = await client.account.findMany({
      where: { code: { in: Array.from(accCodes) } },
      select: { code: true, type: true, isPosting: true, isActive: true, archivedAt: true },
    });
    const byCode = new Map(accRows.map((a) => [a.code, a]));
    for (const code of accCodes) {
      const a = byCode.get(code);
      if (!a || !a.isActive || a.archivedAt !== null || !a.isPosting || a.type !== "EXPENSE") {
        throw new Error(`INVALID_OVERHEAD_ALLOCATION_ACCOUNT:${code}`);
      }
    }
  }

  const existingRow = await client.systemSettings.findUnique({
    where: { id: "default" },
    select: { tenantAdminConfigJson: true },
  });
  const cfg = parseTenantAdminConfigJson(existingRow?.tenantAdminConfigJson);
  const nextJson = JSON.stringify({
    ...cfg,
    overheadAllocationRules: normalized,
  });

  await client.systemSettings.upsert({
    where: { id: "default" },
    update: { tenantAdminConfigJson: nextJson },
    create: { id: "default", tenantAdminConfigJson: nextJson },
  });

  return normalized;
}

/**
 * Executes an overhead/indirect cost allocation rule for the requested period.
 * - Strictly excludes `YEAR_END_CLOSING` journal entries when computing both the source overhead pool
 *   and revenue / direct-cost driver weights.
 * - Posts a balanced `OVERHEAD_ALLOCATION` adjustment journal entry crediting the source cost center
 *   and debiting each target cost center on the configured allocation expense account so company-wide
 *   net income stays invariant while Cost Center P&L accurately reflects allocated overhead.
 */
export async function runOverheadAllocation(
  params: {
    ruleId?: string;
    rule?: Omit<OverheadAllocationRule, "id"> & { id?: string };
    fromDate?: string | Date;
    toDate?: string | Date;
    postingDate?: string | Date;
    explicitPoolAmountBase?: number;
    dryRun?: boolean;
    createdById?: string;
    tx?: Prisma.TransactionClient;
  }
): Promise<OverheadAllocationExecutionResult> {
  const exec = async (tx: Prisma.TransactionClient): Promise<OverheadAllocationExecutionResult> => {
    let rule: OverheadAllocationRule | undefined;
    if (params.rule) {
      rule = normalizeRule(params.rule);
    } else if (params.ruleId) {
      const saved = await listOverheadAllocationRules(tx);
      rule = saved.find((r) => r.id === params.ruleId);
    }
    if (!rule) {
      throw new Error("OVERHEAD_RULE_NOT_FOUND");
    }
    if (!rule.isActive) {
      throw new Error("OVERHEAD_RULE_INACTIVE");
    }

    const allCcIds = [rule.sourceCostCenterId, ...rule.targets.map((t) => t.costCenterId)];
    const ccRows = await tx.costCenter.findMany({
      where: { id: { in: allCcIds } },
      select: { id: true, code: true, nameAr: true, isActive: true, archivedAt: true },
    });
    const ccById = new Map(ccRows.map((c) => [c.id, c]));
    for (const id of allCcIds) {
      const c = ccById.get(id);
      if (!c || !c.isActive || c.archivedAt !== null) {
        throw new Error(`COST_CENTER_INACTIVE_OR_NOT_FOUND:${id}`);
      }
    }

    const allocAccount = await tx.account.findUnique({
      where: { code: rule.allocationAccountCode },
      select: { id: true, code: true, type: true, isPosting: true, isActive: true, archivedAt: true },
    });
    if (
      !allocAccount ||
      !allocAccount.isActive ||
      allocAccount.archivedAt !== null ||
      !allocAccount.isPosting ||
      allocAccount.type !== "EXPENSE"
    ) {
      throw new Error(`INVALID_OVERHEAD_ALLOCATION_ACCOUNT:${rule.allocationAccountCode}`);
    }

    const dateFilter: Prisma.DateTimeFilter = {};
    if (params.fromDate) dateFilter.gte = new Date(params.fromDate);
    if (params.toDate) {
      const end = new Date(params.toDate);
      if (typeof params.toDate === "string" && params.toDate.length <= 10) {
        end.setUTCHours(23, 59, 59, 999);
      }
      dateFilter.lte = end;
    }

    const postedNonClosingFilter: Prisma.JournalEntryWhereInput = {
      status: "POSTED",
      documentStatus: "POSTED",
      entryType: { not: "YEAR_END_CLOSING" },
      ...(params.fromDate || params.toDate ? { date: dateFilter } : {}),
    };

    // 1. Compute source overhead pool (or use explicit override)
    let poolAmountBase =
      params.explicitPoolAmountBase !== undefined
        ? round2Decimal(Number(params.explicitPoolAmountBase) || 0)
        : 0;

    if (params.explicitPoolAmountBase === undefined) {
      const poolLines = await tx.journalEntryLine.findMany({
        where: {
          costCenterId: rule.sourceCostCenterId,
          journalEntry: postedNonClosingFilter,
          account: { type: "EXPENSE" },
        },
        select: {
          debit: true,
          credit: true,
          exchangeRate: true,
          baseDebit: true,
          baseCredit: true,
          debitBase: true,
          creditBase: true,
        },
      });
      let netExp = 0;
      for (const l of poolLines) {
        const rate = toDecimalNumber(l.exchangeRate, 1) || 1;
        const dr = toDecimalNumber(l.baseDebit) || toDecimalNumber(l.debitBase) || dMul(l.debit, rate, 4);
        const cr = toDecimalNumber(l.baseCredit) || toDecimalNumber(l.creditBase) || dMul(l.credit, rate, 4);
        netExp = dAdd(netExp, dSub(dr, cr, 4), 4);
      }
      poolAmountBase = round2Decimal(netExp);
    }

    if (poolAmountBase <= 0.005) {
      return {
        ruleId: rule.id,
        ruleNameAr: rule.nameAr,
        sourceCostCenterId: rule.sourceCostCenterId,
        driver: rule.driver,
        poolAmountBase: 0,
        skipped: true,
        reason: "ZERO_OVERHEAD_POOL",
        journalEntryId: null,
        entryNumber: null,
        allocations: [],
      };
    }

    // 2. Compute driver weights across targets (strictly excluding YEAR_END_CLOSING)
    const targetIds = rule.targets.map((t) => t.costCenterId);
    const weightByTarget = new Map<string, number>();

    if (rule.driver === "PERCENTAGE") {
      for (const t of rule.targets) {
        weightByTarget.set(t.costCenterId, Math.max(0, Number(t.weightPercent) || 0));
      }
    } else {
      const targetAccountType = rule.driver === "REVENUE_SHARE" ? "REVENUE" : "EXPENSE";
      const driverLines = await tx.journalEntryLine.findMany({
        where: {
          costCenterId: { in: targetIds },
          journalEntry: postedNonClosingFilter,
          account: { type: targetAccountType },
        },
        select: {
          costCenterId: true,
          debit: true,
          credit: true,
          exchangeRate: true,
          baseDebit: true,
          baseCredit: true,
          debitBase: true,
          creditBase: true,
        },
      });
      for (const id of targetIds) weightByTarget.set(id, 0);
      for (const l of driverLines) {
        if (!l.costCenterId) continue;
        const rate = toDecimalNumber(l.exchangeRate, 1) || 1;
        const dr = toDecimalNumber(l.baseDebit) || toDecimalNumber(l.debitBase) || dMul(l.debit, rate, 4);
        const cr = toDecimalNumber(l.baseCredit) || toDecimalNumber(l.creditBase) || dMul(l.credit, rate, 4);
        const net = targetAccountType === "REVENUE" ? dSub(cr, dr, 4) : dSub(dr, cr, 4);
        weightByTarget.set(l.costCenterId, dAdd(weightByTarget.get(l.costCenterId) ?? 0, net, 4));
      }
      for (const [id, val] of weightByTarget.entries()) {
        if (val < 0) weightByTarget.set(id, 0);
      }
    }

    const totalWeight = Array.from(weightByTarget.values()).reduce((s, v) => dAdd(s, v, 4), 0);
    if (totalWeight <= 0.0001) {
      throw new Error(`OVERHEAD_ZERO_DRIVER_BASE:${rule.driver}`);
    }

    // 3. Allocate with exact penny reconciliation on the last non-zero target
    const allocations: OverheadAllocationExecutionResult["allocations"] = [];
    const activeTargets = rule.targets.filter((t) => (weightByTarget.get(t.costCenterId) ?? 0) > 0);
    let allocatedSoFar = 0;

    for (let i = 0; i < activeTargets.length; i++) {
      const t = activeTargets[i];
      const w = weightByTarget.get(t.costCenterId) ?? 0;
      const ratio = round4Decimal(dDiv(w, totalWeight, 6));
      const isLast = i === activeTargets.length - 1;
      const amountBase = isLast
        ? round2Decimal(dSub(poolAmountBase, allocatedSoFar, 4))
        : round2Decimal(dMul(poolAmountBase, dDiv(w, totalWeight, 8), 4));
      allocatedSoFar = round2Decimal(dAdd(allocatedSoFar, amountBase, 4));
      const cc = ccById.get(t.costCenterId)!;
      if (amountBase > 0.005) {
        allocations.push({
          costCenterId: cc.id,
          costCenterCode: cc.code,
          costCenterNameAr: cc.nameAr,
          shareRatio: ratio,
          amountBase,
        });
      }
    }

    const sourceCc = ccById.get(rule.sourceCostCenterId)!;
    if (params.dryRun) {
      return {
        ruleId: rule.id,
        ruleNameAr: rule.nameAr,
        sourceCostCenterId: sourceCc.id,
        driver: rule.driver,
        poolAmountBase,
        skipped: false,
        reason: "DRY_RUN_PREVIEW",
        journalEntryId: null,
        entryNumber: null,
        allocations,
      };
    }

    const postingDate = params.postingDate
      ? new Date(params.postingDate)
      : params.toDate
        ? new Date(params.toDate)
        : new Date();

    const je = await postJournalEntry({
      tx,
      date: postingDate,
      reference: `OH-ALLOC-${rule.id}`,
      narrationAr: `توزيع مصاريف غير مباشرة (${rule.nameAr}) من مركز ${sourceCc.nameAr}`,
      narrationEn: `Indirect Overhead Allocation (${rule.nameEn || rule.nameAr}) from ${sourceCc.code}`,
      sourceType: "OVERHEAD_ALLOCATION",
      sourceId: rule.id,
      entryType: "ADJUSTMENT",
      createdById: params.createdById,
      status: "POSTED",
      skipApprovalCheck: true,
      lines: [
        ...allocations.map((a) => ({
          accountId: allocAccount.id,
          debit: a.amountBase,
          costCenterId: a.costCenterId,
          memo: `حصة ${a.costCenterNameAr} من توزيع المصاريف غير المباشرة (${Math.round(a.shareRatio * 10000) / 100}%)`,
        })),
        {
          accountId: allocAccount.id,
          credit: poolAmountBase,
          costCenterId: sourceCc.id,
          memo: `توزيع وإقفال مجمع المصاريف غير المباشرة من مركز ${sourceCc.nameAr}`,
        },
      ],
    });

    return {
      ruleId: rule.id,
      ruleNameAr: rule.nameAr,
      sourceCostCenterId: sourceCc.id,
      driver: rule.driver,
      poolAmountBase,
      skipped: false,
      journalEntryId: je.id,
      entryNumber: je.entryNumber,
      allocations,
    };
  };

  if (params.tx) return exec(params.tx);
  return prisma.$transaction((tx) => exec(tx));
}
