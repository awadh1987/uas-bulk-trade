import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { STANDARD_COA_NODES } from "@/lib/accounting/coaCatalog";
import { parseAccountingSettings } from "@/lib/accountingSettings";
import { dSub, round4Decimal, toDecimalNumber } from "@/lib/decimalMath";

type Db = Prisma.TransactionClient | typeof prisma;

/**
 * Matches legacy agricultural/harvest COA labels that must not remain in commercial workspaces.
 */
export const LEGACY_AGRI_AR_PATTERN =
  /(علاق|القات|حصاد|قطف|مرش|مقطوف|مزرع|محاصيل|محصول|مزارع|نبات|بزغ|زراعي|مزارعين)/;
export const LEGACY_AGRI_EN_PATTERN = /(qat|harvest|farm|alaq|crop|agri)/i;

export function hasLegacyAgriLabel(nameAr?: string | null, nameEn?: string | null): boolean {
  return (
    LEGACY_AGRI_AR_PATTERN.test(String(nameAr || "")) ||
    LEGACY_AGRI_EN_PATTERN.test(String(nameEn || ""))
  );
}

export interface CoaLabelRenameRecord {
  code: string;
  beforeNameAr: string;
  beforeNameEn: string;
  afterNameAr: string;
  afterNameEn: string;
}

/**
 * Non-destructively updates standard COA accounts whose Arabic/English names still hold
 * legacy agricultural labels to the canonical commercial names from `STANDARD_COA_NODES`.
 * Preserves account IDs, codes, types, parent links, and all posted JournalEntryLine FKs.
 */
export async function normalizeCommercialCoaLabelsTx(
  client: Db = prisma
): Promise<{ renamedCount: number; renamed: CoaLabelRenameRecord[] }> {
  const stdByCode = new Map(STANDARD_COA_NODES.map((n) => [n.code, n]));
  const accounts = await client.account.findMany({
    where: { code: { in: Array.from(stdByCode.keys()) } },
    select: { id: true, code: true, nameAr: true, nameEn: true },
  });

  const renamed: CoaLabelRenameRecord[] = [];
  for (const acc of accounts) {
    const target = stdByCode.get(acc.code);
    if (!target) continue;
    if (!hasLegacyAgriLabel(acc.nameAr, acc.nameEn)) continue;
    if (acc.nameAr === target.nameAr && acc.nameEn === target.nameEn) continue;

    await client.account.update({
      where: { id: acc.id },
      data: {
        nameAr: target.nameAr,
        nameEn: target.nameEn,
      },
    });
    renamed.push({
      code: acc.code,
      beforeNameAr: acc.nameAr,
      beforeNameEn: acc.nameEn,
      afterNameAr: target.nameAr,
      afterNameEn: target.nameEn,
    });
  }

  return { renamedCount: renamed.length, renamed };
}

export interface CommercialHygieneReport {
  ok: boolean;
  legacyAgriAccounts: Array<{ code: string; nameAr: string; nameEn: string }>;
  invalidControlAccounts: Array<{ key: string; code: string; reason: string }>;
  invalidTaxAccounts: Array<{ taxCode: string; field: string; code: string; reason: string }>;
  unlinkedActiveWarehouses: Array<{ code: string; nameAr: string; hasGl: boolean; hasCc: boolean }>;
  glBalanceDiff: number;
  glBalanced: boolean;
  activeWarehouseCount: number;
  activeCostCenterCount: number;
}

/**
 * Repeatable commercial COA/DB hygiene verification check (read-only).
 */
export async function runCommercialHygieneCheck(
  client: Db = prisma
): Promise<CommercialHygieneReport> {
  const [accounts, settingsRow, taxCodes, warehouses, activeCostCenterCount, postedLines] =
    await Promise.all([
      client.account.findMany({
        select: { code: true, nameAr: true, nameEn: true, isPosting: true, isActive: true, archivedAt: true },
      }),
      client.systemSettings.findUnique({ where: { id: "default" } }),
      client.taxCode.findMany({
        where: { isActive: true },
        select: {
          code: true,
          salesTaxAccountCode: true,
          purchaseTaxAccountCode: true,
          whtAccountCode: true,
        },
      }),
      client.warehouse.findMany({
        where: { isActive: true },
        select: { code: true, nameAr: true, glAccountId: true, costCenterId: true },
      }),
      client.costCenter.count({ where: { isActive: true, archivedAt: null } }),
      client.journalEntryLine.findMany({
        where: { journalEntry: { status: "POSTED", documentStatus: "POSTED" } },
        select: { baseDebit: true, baseCredit: true, debitBase: true, creditBase: true },
      }),
    ]);

  const byCode = new Map(accounts.map((a) => [a.code, a]));

  const legacyAgriAccounts = accounts
    .filter((a) => a.isActive && a.archivedAt === null && hasLegacyAgriLabel(a.nameAr, a.nameEn))
    .map((a) => ({ code: a.code, nameAr: a.nameAr, nameEn: a.nameEn }));

  const ctrl = parseAccountingSettings(settingsRow).controlAccounts;
  const invalidControlAccounts: CommercialHygieneReport["invalidControlAccounts"] = [];
  for (const [key, code] of Object.entries(ctrl)) {
    const clean = String(code || "").trim();
    if (!clean) continue;
    const acc = byCode.get(clean);
    if (!acc) {
      invalidControlAccounts.push({ key, code: clean, reason: "MISSING" });
    } else if (!acc.isActive || acc.archivedAt !== null) {
      invalidControlAccounts.push({ key, code: clean, reason: "INACTIVE_OR_ARCHIVED" });
    } else if (!acc.isPosting) {
      invalidControlAccounts.push({ key, code: clean, reason: "NON_POSTING" });
    }
  }

  const invalidTaxAccounts: CommercialHygieneReport["invalidTaxAccounts"] = [];
  for (const tc of taxCodes) {
    const checks: Array<[string, string | null]> = [
      ["salesTaxAccountCode", tc.salesTaxAccountCode],
      ["purchaseTaxAccountCode", tc.purchaseTaxAccountCode],
      ["whtAccountCode", tc.whtAccountCode],
    ];
    for (const [field, code] of checks) {
      const clean = String(code || "").trim();
      if (!clean) continue;
      const acc = byCode.get(clean);
      if (!acc || !acc.isActive || !acc.isPosting) {
        invalidTaxAccounts.push({
          taxCode: tc.code,
          field,
          code: clean,
          reason: !acc ? "MISSING" : !acc.isPosting ? "NON_POSTING" : "INACTIVE",
        });
      }
    }
  }

  const unlinkedActiveWarehouses = warehouses
    .filter((w) => !w.glAccountId || !w.costCenterId)
    .map((w) => ({
      code: w.code,
      nameAr: w.nameAr,
      hasGl: Boolean(w.glAccountId),
      hasCc: Boolean(w.costCenterId),
    }));

  let totalDr = 0;
  let totalCr = 0;
  for (const l of postedLines) {
    totalDr += toDecimalNumber(l.baseDebit) || toDecimalNumber(l.debitBase);
    totalCr += toDecimalNumber(l.baseCredit) || toDecimalNumber(l.creditBase);
  }
  const glBalanceDiff = round4Decimal(dSub(totalDr, totalCr, 4));
  const glBalanced = Math.abs(glBalanceDiff) <= 0.01;

  const ok =
    legacyAgriAccounts.length === 0 &&
    invalidControlAccounts.length === 0 &&
    invalidTaxAccounts.length === 0 &&
    unlinkedActiveWarehouses.length === 0 &&
    glBalanced;

  return {
    ok,
    legacyAgriAccounts,
    invalidControlAccounts,
    invalidTaxAccounts,
    unlinkedActiveWarehouses,
    glBalanceDiff,
    glBalanced,
    activeWarehouseCount: warehouses.length,
    activeCostCenterCount,
  };
}
