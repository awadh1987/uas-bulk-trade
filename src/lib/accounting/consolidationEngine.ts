import crypto from "node:crypto";
import { prisma } from "@/lib/prisma";
import { parseAccountingSettings } from "@/lib/accountingSettings";
import { dAdd, dDiv, dMul, dSub, round4Decimal, toDecimalNumber, type DecimalLike } from "@/lib/decimalMath";
import { getActiveTenantSlug, runWithTenant } from "@/lib/tenant/tenantContext";
import { getCoaTreeWithBalances, getExchangeRateToYER } from "./ledgerService";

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

function parseDateEnd(input?: Date | string): Date {
  const d = input ? new Date(input) : new Date();
  if (Number.isNaN(d.getTime())) throw new Error("INVALID_CONSOLIDATION_DATE");
  if (typeof input === "string" && input.trim().length <= 10) {
    d.setUTCHours(23, 59, 59, 999);
  }
  return d;
}

export async function assertConsolidationEnabled(): Promise<void> {
  const row = await prisma.systemSettings.findUnique({ where: { id: "default" } });
  const settings = parseAccountingSettings(row);
  if (!settings.enableMultiCompanyConsolidation) {
    throw new Error("FEATURE_EXTENSION_DISABLED:enableMultiCompanyConsolidation");
  }
}

export interface ConsolidationEntityInput {
  entityCode: string;
  entityNameAr: string;
  entityNameEn?: string;
  memberTenantSlug?: string | null;
  functionalCurrency?: string;
  ownershipPct?: number;
  consolidationMethod?: "FULL" | "PROPORTIONAL" | "EQUITY";
  isParent?: boolean;
  closingRateOverride?: number | null;
  averageRateOverride?: number | null;
  externalTrialBalance?: Array<{
    code: string;
    nameAr: string;
    type: "ASSET" | "LIABILITY" | "EQUITY" | "REVENUE" | "EXPENSE";
    debit: number;
    credit: number;
  }>;
}

export interface IntercompanyEliminationInput {
  ruleType: "IC_RECEIVABLE_PAYABLE" | "IC_REVENUE_EXPENSE" | "UNREALIZED_INVENTORY_PROFIT";
  sourceEntityCode: string;
  targetEntityCode: string;
  debitAccountCode: string;
  creditAccountCode: string;
  eliminationAmountBase: number;
  description: string;
}

export async function upsertConsolidationGroup(input: {
  groupId?: string;
  groupCode?: string;
  nameAr: string;
  nameEn?: string;
  parentTenantSlug?: string;
  reportingCurrency?: string;
  entities: ConsolidationEntityInput[];
  eliminations?: IntercompanyEliminationInput[];
  createdById?: string | null;
  tenantSlug?: string | null;
}) {
  await assertConsolidationEnabled();
  const tenantSlug = input.tenantSlug || getActiveTenantSlug();
  const reportingCurrency = (input.reportingCurrency || "YER").trim().toUpperCase();
  const groupCode = (
    input.groupCode?.trim() || `GRP-${crypto.randomBytes(3).toString("hex").toUpperCase()}`
  ).toUpperCase();
  if (!input.nameAr?.trim()) throw new Error("GROUP_NAME_REQUIRED");
  if (!input.entities || input.entities.length === 0) {
    throw new Error("CONSOLIDATION_ENTITIES_REQUIRED");
  }

  return prisma.$transaction(async (tx) => {
    let groupId = input.groupId;
    if (groupId) {
      await tx.consolidationGroup.update({
        where: { id: groupId },
        data: {
          nameAr: input.nameAr.trim(),
          nameEn: input.nameEn?.trim() || input.nameAr.trim(),
          parentTenantSlug: input.parentTenantSlug || tenantSlug,
          reportingCurrency,
        },
      });
      await tx.consolidationEntity.deleteMany({ where: { groupId } });
      await tx.intercompanyEliminationRule.deleteMany({ where: { groupId } });
    } else {
      const grp = await tx.consolidationGroup.create({
        data: {
          tenantSlug,
          groupCode,
          nameAr: input.nameAr.trim(),
          nameEn: input.nameEn?.trim() || input.nameAr.trim(),
          parentTenantSlug: input.parentTenantSlug || tenantSlug,
          reportingCurrency,
          isActive: true,
          createdById: input.createdById || null,
        },
      });
      groupId = grp.id;
    }

    for (const ent of input.entities) {
      await tx.consolidationEntity.create({
        data: {
          tenantSlug,
          groupId,
          entityCode: ent.entityCode.trim().toUpperCase(),
          entityNameAr: ent.entityNameAr.trim(),
          entityNameEn: ent.entityNameEn?.trim() || ent.entityNameAr.trim(),
          memberTenantSlug: ent.memberTenantSlug?.trim() || null,
          functionalCurrency: (ent.functionalCurrency || reportingCurrency).trim().toUpperCase(),
          ownershipPct: Math.max(0, Math.min(100, round4(toNum(ent.ownershipPct, 100)))),
          consolidationMethod: ent.consolidationMethod || "FULL",
          isParent: Boolean(ent.isParent),
          closingRateOverride:
            ent.closingRateOverride !== undefined && ent.closingRateOverride !== null
              ? round4(toNum(ent.closingRateOverride))
              : null,
          averageRateOverride:
            ent.averageRateOverride !== undefined && ent.averageRateOverride !== null
              ? round4(toNum(ent.averageRateOverride))
              : null,
          externalTrialBalanceJson: ent.externalTrialBalance
            ? JSON.stringify(ent.externalTrialBalance)
            : null,
          isActive: true,
        },
      });
    }

    for (const rule of input.eliminations || []) {
      await tx.intercompanyEliminationRule.create({
        data: {
          tenantSlug,
          groupId,
          ruleType: rule.ruleType,
          sourceEntityCode: rule.sourceEntityCode.trim().toUpperCase(),
          targetEntityCode: rule.targetEntityCode.trim().toUpperCase(),
          debitAccountCode: rule.debitAccountCode.trim(),
          creditAccountCode: rule.creditAccountCode.trim(),
          eliminationAmountBase: Math.max(0, round4(toNum(rule.eliminationAmountBase))),
          description: rule.description.trim(),
          isActive: true,
        },
      });
    }

    return tx.consolidationGroup.findUniqueOrThrow({
      where: { id: groupId },
      include: { entities: true, eliminations: true },
    });
  });
}

async function resolvePairRate(
  fromCurr: string,
  toCurr: string,
  asOfDate: Date
): Promise<number> {
  const fromC = fromCurr.trim().toUpperCase();
  const toC = toCurr.trim().toUpperCase();
  if (fromC === toC) return 1;
  const fromYer = fromC === "YER" ? 1 : await getExchangeRateToYER(prisma, fromC, asOfDate);
  const toYer = toC === "YER" ? 1 : await getExchangeRateToYER(prisma, toC, asOfDate);
  if (toYer <= 0) throw new Error(`INVALID_REPORTING_CURRENCY_RATE:${toC}`);
  return round4(dDiv(fromYer, toYer, 6));
}

export async function executeConsolidationRun(input: {
  groupId: string;
  asOfDate?: Date | string;
  createdById?: string | null;
}) {
  await assertConsolidationEnabled();
  const asOf = parseDateEnd(input.asOfDate);

  const group = await prisma.consolidationGroup.findUnique({
    where: { id: input.groupId },
    include: {
      entities: { where: { isActive: true } },
      eliminations: { where: { isActive: true } },
    },
  });
  if (!group) throw new Error("CONSOLIDATION_GROUP_NOT_FOUND");
  if (group.entities.length === 0) throw new Error("CONSOLIDATION_NO_ACTIVE_ENTITIES");

  const accountMap = new Map<
    string,
    { code: string; nameAr: string; type: string; netDebitBase: number }
  >();
  const addLine = (code: string, nameAr: string, type: string, netDebitDelta: number) => {
    const cur = accountMap.get(code) ?? { code, nameAr, type, netDebitBase: 0 };
    cur.netDebitBase = round4(dAdd(cur.netDebitBase, netDebitDelta, 4));
    accountMap.set(code, cur);
  };

  let totalCtaBase = 0;
  let totalNciEquityBase = 0;
  const entitySummaries: Array<{
    entityCode: string;
    entityNameAr: string;
    functionalCurrency: string;
    closingRate: number;
    averageRate: number;
    ownershipPct: number;
    method: string;
    ctaBase: number;
    nciEquityBase: number;
    assetsBase: number;
    liabilitiesBase: number;
    equityBase: number;
    revenueBase: number;
    expenseBase: number;
    netIncomeBase: number;
  }> = [];

  for (const ent of group.entities) {
    const funcCurr = (ent.functionalCurrency || group.reportingCurrency).toUpperCase();
    const closingRate =
      toNum(ent.closingRateOverride) > 0
        ? toNum(ent.closingRateOverride)
        : await resolvePairRate(funcCurr, group.reportingCurrency, asOf);
    const averageRate =
      toNum(ent.averageRateOverride) > 0 ? toNum(ent.averageRateOverride) : closingRate;

    const ownershipPct = Math.max(0, Math.min(100, toNum(ent.ownershipPct, 100)));
    const ownershipRatio = dDiv(ownershipPct, 100, 6);
    const method = (ent.consolidationMethod || "FULL").toUpperCase();

    let rawLines: Array<{ code: string; nameAr: string; type: string; netDebitFunc: number }> = [];

    if (ent.externalTrialBalanceJson) {
      const parsed = JSON.parse(ent.externalTrialBalanceJson) as Array<{
        code: string;
        nameAr: string;
        type: string;
        debit?: number;
        credit?: number;
      }>;
      rawLines = parsed.map((r) => ({
        code: String(r.code),
        nameAr: String(r.nameAr || r.code),
        type: String(r.type || "ASSET").toUpperCase(),
        netDebitFunc: round4(dSub(toNum(r.debit), toNum(r.credit), 4)),
      }));
    } else if (ent.memberTenantSlug) {
      const tb = await runWithTenant(ent.memberTenantSlug, () =>
        getCoaTreeWithBalances({ toDate: asOf, includeYearEndClosing: false })
      );
      rawLines = tb.flat
        .filter((n) => n.isPosting && (Math.abs(n.directDebit) > 0.0001 || Math.abs(n.directCredit) > 0.0001))
        .map((n) => ({
          code: n.code,
          nameAr: n.nameAr,
          type: n.type,
          netDebitFunc: round4(dSub(n.directDebit, n.directCredit, 4)),
        }));
    }

    let entAssets = 0;
    let entLiabilities = 0;
    let entEquityBooked = 0;
    let entRevenue = 0;
    let entExpense = 0;

    const proportion = method === "PROPORTIONAL" ? ownershipRatio : method === "FULL" ? 1 : 0;

    for (const ln of rawLines) {
      const scaledFunc = dMul(ln.netDebitFunc, proportion, 4);
      if (ln.type === "ASSET") {
        const rep = round4(dMul(scaledFunc, closingRate, 4));
        entAssets = dAdd(entAssets, rep, 4);
        addLine(ln.code, ln.nameAr, "ASSET", rep);
      } else if (ln.type === "LIABILITY") {
        const rep = round4(dMul(scaledFunc, closingRate, 4));
        entLiabilities = dAdd(entLiabilities, -rep, 4);
        addLine(ln.code, ln.nameAr, "LIABILITY", rep);
      } else if (ln.type === "EQUITY") {
        // Historical/parent capital share (1.0 when parent or same currency, otherwise average or historical 1.0)
        const histRate = funcCurr === group.reportingCurrency ? 1 : averageRate;
        const rep = round4(dMul(scaledFunc, histRate, 4));
        entEquityBooked = dAdd(entEquityBooked, -rep, 4);
        addLine(ln.code, ln.nameAr, "EQUITY", rep);
      } else if (ln.type === "REVENUE") {
        const rep = round4(dMul(scaledFunc, averageRate, 4));
        entRevenue = dAdd(entRevenue, -rep, 4);
        addLine(ln.code, ln.nameAr, "REVENUE", rep);
      } else if (ln.type === "EXPENSE") {
        const rep = round4(dMul(scaledFunc, averageRate, 4));
        entExpense = dAdd(entExpense, rep, 4);
        addLine(ln.code, ln.nameAr, "EXPENSE", rep);
      }
    }

    const entNetIncome = round4(dSub(entRevenue, entExpense, 4));
    let entNci = 0;
    if (method === "FULL" && !ent.isParent && ownershipPct < 100) {
      const nciShare = dSub(1, ownershipRatio, 6);
      // NCI absorbs (1 - ownership%) of subsidiary net assets (Equity + Net Income)
      entNci = round4(dMul(dAdd(entEquityBooked, entNetIncome, 4), nciShare, 4));
      totalNciEquityBase = dAdd(totalNciEquityBase, entNci, 4);
    }

    // IAS 21 Cumulative Translation Adjustment (CTA) plug keeps consolidated BS balanced:
    // Assets - Liabilities - (EquityBooked + NetIncome) = CTA (normal credit balance -> negative netDebit)
    const entCta = round4(
      dSub(entAssets, dAdd(entLiabilities, dAdd(entEquityBooked, entNetIncome, 4), 4), 4)
    );
    totalCtaBase = dAdd(totalCtaBase, entCta, 4);

    if (method === "EQUITY") {
      // Single-line investment equity pick-up (Assets 129101 CR Share of Profit)
      const totalNet = rawLines.reduce(
        (s, r) => (r.type === "REVENUE" ? dAdd(s, -r.netDebitFunc, 4) : r.type === "EXPENSE" ? dSub(s, r.netDebitFunc, 4) : s),
        0
      );
      const pickUp = round4(dMul(dMul(totalNet, averageRate, 4), ownershipRatio, 4));
      if (Math.abs(pickUp) > 0.001) {
        addLine("129101", "استثمارات في شركات شقيقة (طريقة حقوق الملكية)", "ASSET", pickUp);
        addLine("425101", "حصة المجموعة من أرباح شركات شقيقة", "REVENUE", -pickUp);
      }
    }

    entitySummaries.push({
      entityCode: ent.entityCode,
      entityNameAr: ent.entityNameAr,
      functionalCurrency: funcCurr,
      closingRate,
      averageRate,
      ownershipPct,
      method,
      ctaBase: round4(entCta),
      nciEquityBase: round4(entNci),
      assetsBase: round4(entAssets),
      liabilitiesBase: round4(entLiabilities),
      equityBase: round4(entEquityBooked),
      revenueBase: round4(entRevenue),
      expenseBase: round4(entExpense),
      netIncomeBase: entNetIncome,
    });
  }

  // Record CTA on 314101 (normal credit = negative netDebitBase)
  if (Math.abs(totalCtaBase) > 0.001) {
    addLine("314101", "احتياطي فروق ترجمة العملات الأجنبية (CTA)", "EQUITY", -round4(totalCtaBase));
  }

  // Reclassify Non-Controlling Interest from Parent Share Capital/Equity to 315101
  if (Math.abs(totalNciEquityBase) > 0.001) {
    addLine("312101", "حصة الأرباح المبقاة المنسوبة للمساهمين غير المسيطرين (تعديل)", "EQUITY", round4(totalNciEquityBase));
    addLine("315101", "حقوق الملكية غير المسيطرة (NCI)", "EQUITY", -round4(totalNciEquityBase));
  }

  // Apply active Intercompany Eliminations (symmetric DR debitAccountCode / CR creditAccountCode)
  let eliminationsTotal = 0;
  for (const rule of group.eliminations) {
    const amt = round4(toNum(rule.eliminationAmountBase));
    if (amt <= 0) continue;
    eliminationsTotal = dAdd(eliminationsTotal, amt, 4);
    const drType = rule.debitAccountCode.startsWith("1")
      ? "ASSET"
      : rule.debitAccountCode.startsWith("2")
        ? "LIABILITY"
        : rule.debitAccountCode.startsWith("3")
          ? "EQUITY"
          : rule.debitAccountCode.startsWith("4")
            ? "REVENUE"
            : "EXPENSE";
    const crType = rule.creditAccountCode.startsWith("1")
      ? "ASSET"
      : rule.creditAccountCode.startsWith("2")
        ? "LIABILITY"
        : rule.creditAccountCode.startsWith("3")
          ? "EQUITY"
          : rule.creditAccountCode.startsWith("4")
            ? "REVENUE"
            : "EXPENSE";
    addLine(rule.debitAccountCode, `استبعاد بين الشركات (${rule.ruleType})`, drType, amt);
    addLine(rule.creditAccountCode, `استبعاد بين الشركات (${rule.ruleType})`, crType, -amt);
  }

  const lines = Array.from(accountMap.values()).sort((a, b) => a.code.localeCompare(b.code));
  const netTrialSum = round4(lines.reduce((s, l) => dAdd(s, l.netDebitBase, 4), 0));
  const isBalanced = Math.abs(netTrialSum) <= 0.05;

  const totalAssets = round4(lines.filter((l) => l.code.startsWith("1")).reduce((s, l) => dAdd(s, l.netDebitBase, 4), 0));
  const totalLiabilities = round4(lines.filter((l) => l.code.startsWith("2")).reduce((s, l) => dAdd(s, -l.netDebitBase, 4), 0));
  const totalEquityAccounts = round4(lines.filter((l) => l.code.startsWith("3")).reduce((s, l) => dAdd(s, -l.netDebitBase, 4), 0));
  const totalRevenue = round4(lines.filter((l) => l.code.startsWith("4")).reduce((s, l) => dAdd(s, -l.netDebitBase, 4), 0));
  const totalExpense = round4(lines.filter((l) => l.code.startsWith("5")).reduce((s, l) => dAdd(s, l.netDebitBase, 4), 0));
  const consolidatedNetIncome = round4(dSub(totalRevenue, totalExpense, 4));

  const summary = {
    groupCode: group.groupCode,
    reportingCurrency: group.reportingCurrency,
    asOfDate: asOf.toISOString(),
    entities: entitySummaries,
    totals: {
      totalAssets,
      totalLiabilities,
      totalEquityAccounts,
      totalRevenue,
      totalExpense,
      consolidatedNetIncome,
      totalEquityIncludingIncome: round4(dAdd(totalEquityAccounts, consolidatedNetIncome, 4)),
      ctaAmountBase: round4(totalCtaBase),
      nciEquityBase: round4(totalNciEquityBase),
      eliminationsTotal: round4(eliminationsTotal),
      netTrialSum,
    },
    accounts: lines,
  };

  const count = await prisma.consolidationRun.count();
  const runNumber = `CONS-${asOf.getUTCFullYear()}-${String(count + 1).padStart(4, "0")}-${crypto
    .randomBytes(2)
    .toString("hex")
    .toUpperCase()}`;

  const run = await prisma.consolidationRun.create({
    data: {
      tenantSlug: group.tenantSlug,
      groupId: group.id,
      runNumber,
      asOfDate: asOf,
      summaryJson: JSON.stringify(summary),
      isBalanced,
      ctaAmountBase: round4(totalCtaBase),
      nciEquityBase: round4(totalNciEquityBase),
      eliminationsTotal: round4(eliminationsTotal),
      createdById: input.createdById || null,
    },
  });

  return { run, summary };
}

export async function listConsolidationGroupsAndRuns() {
  await assertConsolidationEnabled();
  const [groups, runs] = await Promise.all([
    prisma.consolidationGroup.findMany({
      include: { entities: true, eliminations: true },
      orderBy: { createdAt: "desc" },
    }),
    prisma.consolidationRun.findMany({
      orderBy: { createdAt: "desc" },
      take: 25,
    }),
  ]);
  return { groups, runs };
}
