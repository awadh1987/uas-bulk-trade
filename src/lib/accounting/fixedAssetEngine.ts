import crypto from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ensure6GenerationCoaHierarchy } from "@/lib/accountingCoreEngine";
import { assertCommercialPostingDateOpenTx } from "@/lib/accounting/periodEngine";
import {
  ensureCustomerWithAccountTx,
  getExchangeRateToYER,
  postJournalEntry,
  syncTreasuryBalancesFromGlTx,
} from "@/lib/accounting/ledgerService";
import { parseAccountingSettings } from "@/lib/accountingSettings";
import { getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import { dAdd, dDiv, dMul, dSub, round2Decimal, round4Decimal, toDecimalNumber } from "@/lib/decimalMath";

export class FixedAssetError extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function defaultAccountByCategory(cat: string): string {
  switch (cat) {
    case "WAREHOUSE_BUILDING":
    case "LAND":
      return "121101";
    case "FLEET_VEHICLE":
      return "121301";
    default:
      return "121201";
  }
}

export async function listFixedAssets(params: { tenantSlug?: string; status?: string | null } = {}) {
  const tenantSlug = (params.tenantSlug || getActiveTenantSlug() || "default").trim().toLowerCase() || "default";
  const assets = await prisma.fixedAsset.findMany({
    where: {
      tenantSlug,
      ...(params.status && params.status !== "ALL" ? { status: params.status } : {}),
    },
    include: {
      depreciationRuns: {
        where: { status: "POSTED" },
        orderBy: { periodCode: "desc" },
      },
    },
    orderBy: [{ acquisitionDate: "desc" }, { assetCode: "desc" }],
  });

  const totals = assets.reduce(
    (acc, a) => {
      if (a.status === "DISPOSED") {
        return acc;
      }
      const cost = toDecimalNumber(a.acquisitionCost);
      const accum = toDecimalNumber(a.accumulatedDepreciation);
      const nbv = toDecimalNumber(a.netBookValue);
      return {
        totalCost: round4Decimal(dAdd(acc.totalCost, cost, 4)),
        totalAccumulated: round4Decimal(dAdd(acc.totalAccumulated, accum, 4)),
        totalNetBookValue: round4Decimal(dAdd(acc.totalNetBookValue, nbv, 4)),
        activeCount: acc.activeCount + (a.status === "ACTIVE" ? 1 : 0),
      };
    },
    { totalCost: 0, totalAccumulated: 0, totalNetBookValue: 0, activeCount: 0 }
  );

  return {
    assets: assets.map((a) => ({
      ...a,
      acquisitionCost: toDecimalNumber(a.acquisitionCost),
      salvageValue: toDecimalNumber(a.salvageValue),
      accumulatedDepreciation: toDecimalNumber(a.accumulatedDepreciation),
      netBookValue: toDecimalNumber(a.netBookValue),
      disposalProceeds: a.disposalProceeds !== null ? toDecimalNumber(a.disposalProceeds) : null,
      acquisitionDate: a.acquisitionDate.toISOString(),
      inServiceDate: a.inServiceDate.toISOString(),
      disposedAt: a.disposedAt ? a.disposedAt.toISOString() : null,
      createdAt: a.createdAt.toISOString(),
      updatedAt: a.updatedAt.toISOString(),
      depreciationRuns: a.depreciationRuns.map((r) => ({
        ...r,
        amount: toDecimalNumber(r.amount),
        accumulatedAfter: toDecimalNumber(r.accumulatedAfter),
        netBookValueAfter: toDecimalNumber(r.netBookValueAfter),
        depreciationDate: r.depreciationDate.toISOString(),
        createdAt: r.createdAt.toISOString(),
      })),
    })),
    totals,
  };
}

export interface RegisterFixedAssetInput {
  assetCode?: string;
  nameAr: string;
  nameEn?: string;
  category?: string;
  acquisitionDate: string | Date;
  inServiceDate?: string | Date;
  acquisitionCost: number;
  salvageValue?: number;
  usefulLifeMonths?: number;
  depreciationMethod?: "STRAIGHT_LINE" | "DECLINING_BALANCE" | "NONE";
  assetAccountCode?: string;
  accumDeprAccountCode?: string;
  deprExpenseAccountCode?: string;
  fundingSource?: "TREASURY" | "VENDOR_AP" | "OPENING_CAPITAL" | "NONE";
  treasuryId?: string | null;
  vendorId?: string | null;
  projectId?: string | null;
  costCenterId?: string | null;
  notes?: string;
  createdById?: string;
  tenantSlug?: string;
}

export async function registerFixedAsset(input: RegisterFixedAssetInput) {
  const tenantSlug = (input.tenantSlug || getActiveTenantSlug() || "default").trim().toLowerCase() || "default";
  const nameAr = String(input.nameAr || "").trim();
  if (!nameAr) throw new FixedAssetError("MISSING_ASSET_NAME", "اسم الأصل الثابت مطلوب", 400);

  const acquisitionCost = round2Decimal(Number(input.acquisitionCost) || 0);
  const salvageValue = Math.max(0, round2Decimal(Number(input.salvageValue) || 0));
  if (!(acquisitionCost > 0)) {
    throw new FixedAssetError("INVALID_COST", "تكلفة الاستحواذ يجب أن تكون أكبر من الصفر", 400);
  }
  if (salvageValue > acquisitionCost) {
    throw new FixedAssetError("INVALID_SALVAGE", "قيمة الخردة لا يمكن أن تتجاوز تكلفة الاستحواذ", 400);
  }

  const category = String(input.category || "EQUIPMENT").trim().toUpperCase();
  const depreciationMethod =
    category === "LAND"
      ? "NONE"
      : String(input.depreciationMethod || "STRAIGHT_LINE").trim().toUpperCase();
  const usefulLifeMonths =
    depreciationMethod === "NONE" ? 0 : Math.max(1, Math.floor(Number(input.usefulLifeMonths) || 60));

  const acqDate = new Date(input.acquisitionDate);
  if (Number.isNaN(acqDate.getTime())) {
    throw new FixedAssetError("INVALID_DATE", "تاريخ الاستحواذ غير صالح", 400);
  }
  const serviceDate = input.inServiceDate ? new Date(input.inServiceDate) : acqDate;

  return prisma.$transaction(async (tx) => {
    await ensure6GenerationCoaHierarchy(tx);
    await assertCommercialPostingDateOpenTx(tx, acqDate);

    const settingsRow = await tx.systemSettings.findUnique({ where: { id: "default" } });
    const ctrl = parseAccountingSettings(settingsRow).controlAccounts;
    const assetAccountCode = (input.assetAccountCode || defaultAccountByCategory(category)).trim();
    const accumDeprAccountCode = (input.accumDeprAccountCode || ctrl.accumulatedDepreciationAccount || "122101").trim();
    const deprExpenseAccountCode = (input.deprExpenseAccountCode || ctrl.depreciationExpenseAccount || "533101").trim();

    const assetCode =
      String(input.assetCode || "").trim().toUpperCase() ||
      `FA-${acqDate.toISOString().slice(0, 4)}-${crypto.randomUUID().slice(0, 4).toUpperCase()}`;
    const existingCode = await tx.fixedAsset.findUnique({ where: { assetCode } });
    if (existingCode) {
      throw new FixedAssetError("DUPLICATE_ASSET_CODE", `رمز الأصل (${assetCode}) مسجل مسبقاً`, 409);
    }

    let projectId = input.projectId ?? null;
    if (!projectId) {
      const defProj = await tx.project.findFirst({ orderBy: { createdAt: "asc" }, select: { id: true } });
      projectId = defProj?.id ?? null;
    }

    const fundingSource = (input.fundingSource || "OPENING_CAPITAL").toUpperCase();
    let acquisitionJournalEntryId: string | null = null;
    let treasuryId: string | null = input.treasuryId ?? null;
    const vendorId: string | null = input.vendorId ?? null;

    if (fundingSource !== "NONE") {
      type JeLineInput = Parameters<typeof postJournalEntry>[0]["lines"][number];
      let creditLine: JeLineInput;
      let usedVendor: { id: string; accountId: string; nameAr: string } | null = null;
      let treasuryFxCur = "YER";
      let treasuryFxRate = 1;
      let treasuryForeignAmt = acquisitionCost;

      if (fundingSource === "TREASURY") {
        const treasury = treasuryId
          ? await tx.treasuryAccount.findUnique({ where: { id: treasuryId } })
          : await tx.treasuryAccount.findFirst({ where: { isActive: true }, orderBy: { isDefaultPayments: "desc" } });
        if (!treasury) {
          throw new FixedAssetError("TREASURY_NOT_FOUND", "حساب الخزينة/البنك المطلوب لتمويل الأصل غير موجود", 404);
        }
        treasuryId = treasury.id;
        treasuryFxCur = (treasury.currency || "YER").toUpperCase();
        if (treasuryFxCur !== "YER") {
          treasuryFxRate = (await getExchangeRateToYER(tx, treasuryFxCur, acqDate)) || 1;
          treasuryForeignAmt = round2Decimal(dDiv(acquisitionCost, treasuryFxRate, 4));
        }
        creditLine = {
          accountId: treasury.accountId,
          credit: treasuryForeignAmt,
          currency: treasuryFxCur,
          exchangeRate: treasuryFxRate,
          foreignCredit: treasuryForeignAmt,
          baseCredit: acquisitionCost,
          memo: `سداد تكلفة الأصل ${nameAr} من ${treasury.nameAr}`,
          projectId,
          costCenterId: input.costCenterId ?? null,
        };
      } else if (fundingSource === "VENDOR_AP") {
        if (!vendorId) {
          throw new FixedAssetError("VENDOR_REQUIRED", "يرجى تحديد المورد عند الاستحواذ على الحساب", 400);
        }
        const vendor = await tx.vendor.findUnique({ where: { id: vendorId } });
        if (!vendor) throw new FixedAssetError("VENDOR_NOT_FOUND", "المورد غير موجود", 404);
        if (!projectId) {
          throw new FixedAssetError("PROJECT_REQUIRED", "يرجى ربط الأصل بمشروع لإنشاء فاتورة المورد المستحقة", 400);
        }
        usedVendor = vendor;
        creditLine = {
          accountId: vendor.accountId,
          credit: acquisitionCost,
          memo: `مستحقات شراء أصل ثابت ${nameAr} للمورد ${vendor.nameAr}`,
          projectId,
          costCenterId: input.costCenterId ?? null,
        };
      } else {
        creditLine = {
          accountCode: ctrl.capitalAccount || "311101",
          credit: acquisitionCost,
          memo: `إثبات رأس المال المقابل للأصل الثابت ${nameAr}`,
          projectId,
          costCenterId: input.costCenterId ?? null,
        };
      }

      const je = await postJournalEntry({
        tx,
        date: acqDate,
        reference: assetCode,
        narrationAr: `تسجيل واستحواذ أصل ثابت: ${nameAr} (${assetCode})`,
        narrationEn: `Fixed Asset Acquisition: ${input.nameEn?.trim() || nameAr} (${assetCode})`,
        sourceType: "FIXED_ASSET_ACQUISITION",
        projectId,
        costCenterId: input.costCenterId ?? null,
        createdById: input.createdById,
        status: "POSTED",
        skipApprovalCheck: true,
        lines: [
          {
            accountCode: assetAccountCode,
            debit: acquisitionCost,
            memo: `إثبات الأصل الثابت ${nameAr}`,
            projectId,
            costCenterId: input.costCenterId ?? null,
          },
          creditLine,
        ],
      });
      acquisitionJournalEntryId = je.id;

      if (fundingSource === "VENDOR_AP" && usedVendor && projectId) {
        const assetGl = await tx.account.findUnique({ where: { code: assetAccountCode }, select: { id: true } });
        await tx.vendorBill.create({
          data: {
            tenantSlug,
            billNumber: `BILL-${assetCode}`,
            billType: "BILL",
            vendorId: usedVendor.id,
            projectId,
            costCenterId: input.costCenterId ?? null,
            date: acqDate,
            dueDate: acqDate,
            status: "POSTED",
            documentStatus: "POSTED",
            subTotal: acquisitionCost,
            taxAmount: 0,
            whtAmount: 0,
            totalAmount: acquisitionCost,
            paidAmount: 0,
            balanceDue: acquisitionCost,
            currency: "YER",
            currencyCode: "YER",
            exchangeRate: 1,
            foreignAmount: acquisitionCost,
            baseAmount: acquisitionCost,
            isInventory: false,
            debitAccountId: assetGl?.id ?? null,
            journalEntryId: je.id,
            notes: `فاتورة استحواذ أصل ثابت: ${nameAr} (${assetCode})`,
          },
        });
      }

      if (fundingSource === "TREASURY" && treasuryId) {
        await tx.treasuryTransaction.create({
          data: {
            treasuryId,
            direction: "OUT",
            currencyCode: treasuryFxCur,
            exchangeRate: treasuryFxRate,
            foreignAmount: treasuryForeignAmt,
            baseAmount: acquisitionCost,
            referenceType: "FIXED_ASSET",
            referenceId: assetCode,
            notes: `شراء أصل ثابت: ${nameAr}`,
            date: acqDate,
          },
        });
        await syncTreasuryBalancesFromGlTx(tx);
      }
    }

    const created = await tx.fixedAsset.create({
      data: {
        tenantSlug,
        assetCode,
        nameAr,
        nameEn: input.nameEn?.trim() || nameAr,
        category,
        acquisitionDate: acqDate,
        inServiceDate: serviceDate,
        acquisitionCost,
        salvageValue,
        usefulLifeMonths,
        depreciationMethod,
        accumulatedDepreciation: 0,
        netBookValue: acquisitionCost,
        status: "ACTIVE",
        assetAccountCode,
        accumDeprAccountCode,
        deprExpenseAccountCode,
        costCenterId: input.costCenterId ?? null,
        projectId,
        vendorId,
        treasuryId,
        acquisitionJournalEntryId,
        notes: input.notes?.trim() || null,
        createdById: input.createdById ?? null,
      },
    });

    return {
      asset: {
        ...created,
        acquisitionCost: toDecimalNumber(created.acquisitionCost),
        salvageValue: toDecimalNumber(created.salvageValue),
        accumulatedDepreciation: toDecimalNumber(created.accumulatedDepreciation),
        netBookValue: toDecimalNumber(created.netBookValue),
        acquisitionDate: created.acquisitionDate.toISOString(),
        inServiceDate: created.inServiceDate.toISOString(),
      },
      journalEntryId: acquisitionJournalEntryId,
    };
  });
}

function periodEndDateUtc(periodCode: string): Date {
  const m = /^(\d{4})-(\d{2})$/.exec(periodCode.trim());
  if (!m) {
    throw new FixedAssetError("INVALID_PERIOD_CODE", "تنسيق الفترة يجب أن يكون YYYY-MM (مثل 2026-06)", 400);
  }
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (month < 1 || month > 12) {
    throw new FixedAssetError("INVALID_PERIOD_CODE", "الشهر يجب أن يكون بين 01 و 12", 400);
  }
  return new Date(Date.UTC(year, month, 0, 12, 0, 0, 0));
}

function formatUtcPeriodCode(dt: Date): string {
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}`;
}

function addMonthsPeriodCode(periodCode: string, offset: number): string {
  const m = /^(\d{4})-(\d{2})$/.exec(periodCode);
  if (!m) return periodCode;
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1 + offset, 15, 12, 0, 0));
  return formatUtcPeriodCode(dt);
}

function computeMonthlyDeprAmount(params: {
  method: string;
  cost: number;
  salvage: number;
  usefulLifeMonths: number;
  currentNbv: number;
  inServiceDate: Date;
  periodCode: string;
  overrideActiveDays?: number;
}): number {
  const depreciableRemaining = dSub(params.currentNbv, params.salvage, 4);
  if (depreciableRemaining <= 0.005 || params.usefulLifeMonths <= 0 || params.method === "NONE") {
    return 0;
  }
  const fullMonthly =
    params.method === "DECLINING_BALANCE"
      ? round2Decimal(dMul(params.currentNbv, dDiv(2, params.usefulLifeMonths, 8), 4))
      : round2Decimal(dDiv(dSub(params.cost, params.salvage, 4), params.usefulLifeMonths, 4));

  const m = /^(\d{4})-(\d{2})$/.exec(params.periodCode.trim());
  let proRataFactor = 1;
  if (m) {
    const daysInMonth = new Date(Date.UTC(Number(m[1]), Number(m[2]), 0)).getUTCDate();
    if (params.overrideActiveDays !== undefined) {
      proRataFactor = Math.max(0, Math.min(1, params.overrideActiveDays / daysInMonth));
    } else if (formatUtcPeriodCode(params.inServiceDate) === params.periodCode) {
      const startDay = params.inServiceDate.getUTCDate();
      if (startDay > 1) {
        const activeDays = Math.max(1, daysInMonth - startDay + 1);
        proRataFactor = activeDays / daysInMonth;
      }
    }
  }
  const rawMonthly = round2Decimal(dMul(fullMonthly, proRataFactor, 6));
  return round2Decimal(Math.min(Math.max(0, rawMonthly), depreciableRemaining));
}

export async function previewAssetDepreciationSchedule(
  params: { assetId: string; tenantSlug?: string },
  client: Prisma.TransactionClient | typeof prisma = prisma
) {
  const tenantSlug = (params.tenantSlug || getActiveTenantSlug() || "default").trim().toLowerCase() || "default";
  const asset = await client.fixedAsset.findFirst({
    where: { id: params.assetId, tenantSlug },
    include: {
      depreciationRuns: {
        where: { status: "POSTED" },
        orderBy: { periodCode: "asc" },
      },
    },
  });
  if (!asset) {
    throw new FixedAssetError("NOT_FOUND", "الأصل الثابت غير موجود ضمن نطاق المنشأة", 404);
  }

  const cost = toDecimalNumber(asset.acquisitionCost);
  const salvage = toDecimalNumber(asset.salvageValue);
  const postedByPeriod = new Map(asset.depreciationRuns.map((r) => [r.periodCode, r]));
  const schedule: Array<{
    periodCode: string;
    amount: number;
    accumulatedAfter: number;
    netBookValueAfter: number;
    isPosted: boolean;
  }> = [];

  if (asset.depreciationMethod === "NONE" || asset.category === "LAND" || asset.usefulLifeMonths <= 0) {
    return {
      assetId: asset.id,
      assetCode: asset.assetCode,
      acquisitionCost: cost,
      salvageValue: salvage,
      usefulLifeMonths: asset.usefulLifeMonths,
      schedule,
    };
  }

  const startPeriod = formatUtcPeriodCode(asset.inServiceDate);
  let simAccum = 0;
  let simNbv = cost;
  const maxSteps = asset.usefulLifeMonths + 12;

  for (let i = 0; i < maxSteps && simNbv > salvage + 0.005; i++) {
    const pCode = addMonthsPeriodCode(startPeriod, i);
    const posted = postedByPeriod.get(pCode);
    if (posted) {
      const amt = toDecimalNumber(posted.amount);
      simAccum = toDecimalNumber(posted.accumulatedAfter);
      simNbv = toDecimalNumber(posted.netBookValueAfter);
      schedule.push({
        periodCode: pCode,
        amount: amt,
        accumulatedAfter: simAccum,
        netBookValueAfter: simNbv,
        isPosted: true,
      });
      continue;
    }

    const amt = computeMonthlyDeprAmount({
      method: asset.depreciationMethod,
      cost,
      salvage,
      usefulLifeMonths: asset.usefulLifeMonths,
      currentNbv: simNbv,
      inServiceDate: asset.inServiceDate,
      periodCode: pCode,
    });
    if (amt <= 0.005) break;
    simAccum = round2Decimal(dAdd(simAccum, amt, 4));
    simNbv = round2Decimal(dSub(cost, simAccum, 4));
    schedule.push({
      periodCode: pCode,
      amount: amt,
      accumulatedAfter: simAccum,
      netBookValueAfter: simNbv,
      isPosted: false,
    });
  }

  return {
    assetId: asset.id,
    assetCode: asset.assetCode,
    acquisitionCost: cost,
    salvageValue: salvage,
    usefulLifeMonths: asset.usefulLifeMonths,
    schedule,
  };
}

export async function runMonthlyDepreciation(input: {
  periodCode: string;
  postingDate?: string | Date;
  assetIds?: string[];
  createdById?: string;
  tenantSlug?: string;
}) {
  const tenantSlug = (input.tenantSlug || getActiveTenantSlug() || "default").trim().toLowerCase() || "default";
  const periodCode = input.periodCode.trim();
  const deprDate = input.postingDate ? new Date(input.postingDate) : periodEndDateUtc(periodCode);
  if (Number.isNaN(deprDate.getTime())) {
    throw new FixedAssetError("INVALID_DATE", "تاريخ احتساب الإهلاك غير صالح", 400);
  }

  return prisma.$transaction(async (tx) => {
    await ensure6GenerationCoaHierarchy(tx);
    await assertCommercialPostingDateOpenTx(tx, deprDate);

    const assets = await tx.fixedAsset.findMany({
      where: {
        tenantSlug,
        status: "ACTIVE",
        depreciationMethod: { not: "NONE" },
        inServiceDate: { lte: deprDate },
        ...(input.assetIds && input.assetIds.length > 0 ? { id: { in: input.assetIds } } : {}),
      },
      include: {
        depreciationRuns: {
          where: { periodCode, status: "POSTED" },
          select: { id: true },
        },
      },
    });

    const runs: Array<{
      assetId: string;
      assetCode: string;
      periodCode: string;
      amount: number;
      accumulatedAfter: number;
      netBookValueAfter: number;
      journalEntryId: string;
    }> = [];
    let skippedCount = 0;
    let totalDepreciation = 0;

    for (const asset of assets) {
      if (asset.depreciationRuns.length > 0 || asset.category === "LAND" || asset.usefulLifeMonths <= 0) {
        skippedCount += 1;
        continue;
      }
      const cost = toDecimalNumber(asset.acquisitionCost);
      const salvage = toDecimalNumber(asset.salvageValue);
      const prevAccum = toDecimalNumber(asset.accumulatedDepreciation);
      const currentNbv = toDecimalNumber(asset.netBookValue);
      const deprAmount = computeMonthlyDeprAmount({
        method: asset.depreciationMethod,
        cost,
        salvage,
        usefulLifeMonths: asset.usefulLifeMonths,
        currentNbv,
        inServiceDate: asset.inServiceDate,
        periodCode,
      });
      if (deprAmount <= 0.005) {
        skippedCount += 1;
        continue;
      }

      const accumAfter = round2Decimal(dAdd(prevAccum, deprAmount, 4));
      const nbvAfter = round2Decimal(dSub(cost, accumAfter, 4));
      const nextStatus = nbvAfter <= salvage + 0.005 ? "FULLY_DEPRECIATED" : "ACTIVE";

      const je = await postJournalEntry({
        tx,
        date: deprDate,
        reference: `DEP-${periodCode}-${asset.assetCode}`,
        narrationAr: `إهلاك شهري (${periodCode}) للأصل ${asset.nameAr} (${asset.assetCode})`,
        narrationEn: `Monthly Depreciation (${periodCode}) - ${asset.nameEn || asset.nameAr}`,
        sourceType: "FIXED_ASSET_DEPRECIATION",
        sourceId: asset.id,
        projectId: asset.projectId ?? null,
        costCenterId: asset.costCenterId ?? null,
        createdById: input.createdById,
        status: "POSTED",
        skipApprovalCheck: true,
        lines: [
          {
            accountCode: asset.deprExpenseAccountCode || "533101",
            debit: deprAmount,
            memo: `مصروف إهلاك ${asset.nameAr} - ${periodCode}`,
            projectId: asset.projectId ?? null,
            costCenterId: asset.costCenterId ?? null,
          },
          {
            accountCode: asset.accumDeprAccountCode || "122101",
            credit: deprAmount,
            memo: `مجمع إهلاك ${asset.nameAr} - ${periodCode}`,
            projectId: asset.projectId ?? null,
            costCenterId: asset.costCenterId ?? null,
          },
        ],
      });

      await tx.fixedAssetDepreciation.create({
        data: {
          tenantSlug,
          assetId: asset.id,
          periodCode,
          depreciationDate: deprDate,
          amount: deprAmount,
          accumulatedAfter: accumAfter,
          netBookValueAfter: nbvAfter,
          journalEntryId: je.id,
          status: "POSTED",
          createdById: input.createdById ?? null,
        },
      });

      await tx.fixedAsset.update({
        where: { id: asset.id },
        data: {
          accumulatedDepreciation: accumAfter,
          netBookValue: nbvAfter,
          status: nextStatus,
        },
      });

      totalDepreciation = round2Decimal(dAdd(totalDepreciation, deprAmount, 4));
      runs.push({
        assetId: asset.id,
        assetCode: asset.assetCode,
        periodCode,
        amount: deprAmount,
        accumulatedAfter: accumAfter,
        netBookValueAfter: nbvAfter,
        journalEntryId: je.id,
      });
    }

    return {
      periodCode,
      processedCount: runs.length,
      skippedCount,
      totalDepreciation,
      runs,
    };
  });
}

export async function disposeFixedAsset(input: {
  assetId: string;
  disposalDate?: string | Date;
  proceeds?: number;
  treasuryId?: string | null;
  customerId?: string | null;
  notes?: string;
  createdById?: string;
  tenantSlug?: string;
}) {
  const tenantSlug = (input.tenantSlug || getActiveTenantSlug() || "default").trim().toLowerCase() || "default";
  const dispDate = input.disposalDate ? new Date(input.disposalDate) : new Date();
  const proceeds = Math.max(0, round2Decimal(Number(input.proceeds) || 0));

  return prisma.$transaction(async (tx) => {
    await ensure6GenerationCoaHierarchy(tx);
    await assertCommercialPostingDateOpenTx(tx, dispDate);

    const asset = await tx.fixedAsset.findFirst({
      where: { id: input.assetId, tenantSlug },
    });
    if (!asset) throw new FixedAssetError("NOT_FOUND", "الأصل الثابت غير موجود ضمن نطاق المنشأة", 404);
    if (asset.status === "DISPOSED") {
      throw new FixedAssetError("ALREADY_DISPOSED", `تم استبعاد الأصل (${asset.assetCode}) مسبقاً`, 409);
    }

    const settingsRow = await tx.systemSettings.findUnique({ where: { id: "default" } });
    const ctrl = parseAccountingSettings(settingsRow).controlAccounts;

    const cost = toDecimalNumber(asset.acquisitionCost);
    const salvage = toDecimalNumber(asset.salvageValue);
    let accum = toDecimalNumber(asset.accumulatedDepreciation);
    let currentNbv = dSub(cost, accum, 4);

    // Pro-rata disposal-month depreciation if no POSTED run exists yet for disposal month
    const dispPeriodCode = formatUtcPeriodCode(dispDate);
    const dispDay = dispDate.getUTCDate();
    if (
      asset.depreciationMethod !== "NONE" &&
      asset.category !== "LAND" &&
      asset.usefulLifeMonths > 0 &&
      dispDate.getTime() > asset.inServiceDate.getTime() &&
      dispDay > 1 &&
      dSub(currentNbv, salvage, 4) > 0.005
    ) {
      const existingDispRun = await tx.fixedAssetDepreciation.findFirst({
        where: { assetId: asset.id, periodCode: dispPeriodCode, status: "POSTED" },
        select: { id: true },
      });
      if (!existingDispRun) {
        const activeDays =
          formatUtcPeriodCode(asset.inServiceDate) === dispPeriodCode
            ? Math.max(0, dispDay - asset.inServiceDate.getUTCDate() + 1)
            : dispDay;
        const proRataDispDepr = computeMonthlyDeprAmount({
          method: asset.depreciationMethod,
          cost,
          salvage,
          usefulLifeMonths: asset.usefulLifeMonths,
          currentNbv,
          inServiceDate: asset.inServiceDate,
          periodCode: dispPeriodCode,
          overrideActiveDays: activeDays,
        });
        if (proRataDispDepr > 0.005) {
          accum = round2Decimal(dAdd(accum, proRataDispDepr, 4));
          currentNbv = round2Decimal(dSub(cost, accum, 4));
          const deprJe = await postJournalEntry({
            tx,
            date: dispDate,
            reference: `DEP-${dispPeriodCode}-${asset.assetCode}`,
            narrationAr: `إهلاك نسبي حتى تاريخ الاستبعاد (${dispPeriodCode}) للأصل ${asset.nameAr}`,
            narrationEn: `Disposal Pro-Rata Depreciation (${dispPeriodCode}) - ${asset.nameEn || asset.nameAr}`,
            sourceType: "FIXED_ASSET_DEPRECIATION",
            sourceId: asset.id,
            projectId: asset.projectId ?? null,
            costCenterId: asset.costCenterId ?? null,
            createdById: input.createdById,
            status: "POSTED",
            skipApprovalCheck: true,
            lines: [
              {
                accountCode: asset.deprExpenseAccountCode || "533101",
                debit: proRataDispDepr,
                memo: `مصروف إهلاك استبعاد ${asset.nameAr}`,
                projectId: asset.projectId ?? null,
                costCenterId: asset.costCenterId ?? null,
              },
              {
                accountCode: asset.accumDeprAccountCode || "122101",
                credit: proRataDispDepr,
                memo: `مجمع إهلاك استبعاد ${asset.nameAr}`,
                projectId: asset.projectId ?? null,
                costCenterId: asset.costCenterId ?? null,
              },
            ],
          });
          await tx.fixedAssetDepreciation.create({
            data: {
              tenantSlug,
              assetId: asset.id,
              periodCode: dispPeriodCode,
              depreciationDate: dispDate,
              amount: proRataDispDepr,
              accumulatedAfter: accum,
              netBookValueAfter: currentNbv,
              journalEntryId: deprJe.id,
              status: "POSTED",
              createdById: input.createdById ?? null,
            },
          });
        }
      }
    }

    const nbv = dSub(cost, accum, 4);
    const gainOrLoss = round2Decimal(dSub(proceeds, nbv, 4)); // >0 gain, <0 loss

    type JeLineInput = Parameters<typeof postJournalEntry>[0]["lines"][number];
    const lines: JeLineInput[] = [];

    let usedTreasuryId: string | null = null;
    let trFxCur = "YER";
    let trFxRate = 1;
    let trForeignProceeds = proceeds;
    let creditCustomer: { id: string; accountId: string; nameAr: string } | null = null;

    if (proceeds > 0.005) {
      if (input.treasuryId) {
        const treasury = await tx.treasuryAccount.findUnique({ where: { id: input.treasuryId } });
        if (!treasury) throw new FixedAssetError("TREASURY_NOT_FOUND", "الخزينة المحددة غير موجودة", 404);
        usedTreasuryId = treasury.id;
        trFxCur = (treasury.currency || "YER").toUpperCase();
        if (trFxCur !== "YER") {
          trFxRate = (await getExchangeRateToYER(tx, trFxCur, dispDate)) || 1;
          trForeignProceeds = round2Decimal(dDiv(proceeds, trFxRate, 4));
        }
        lines.push({
          accountId: treasury.accountId,
          debit: trForeignProceeds,
          currency: trFxCur,
          exchangeRate: trFxRate,
          foreignDebit: trForeignProceeds,
          baseDebit: proceeds,
          memo: `متحصلات بيع واستبعاد الأصل ${asset.nameAr}`,
          projectId: asset.projectId ?? null,
          costCenterId: asset.costCenterId ?? null,
        });
      } else {
        const customer = input.customerId
          ? await tx.customer.findUnique({ where: { id: input.customerId } })
          : await ensureCustomerWithAccountTx(tx, {
            name: "مدينو بيع أصول ثابتة",
            nameEn: "Fixed Asset Disposal Receivables",
            costCenterId: asset.costCenterId ?? null,
            tenantSlug,
          });
        if (!customer) {
          throw new FixedAssetError("CUSTOMER_NOT_FOUND", "العميل المحدد لبيع الأصل غير موجود", 404);
        }
        creditCustomer = customer;
        lines.push({
          accountId: customer.accountId,
          debit: proceeds,
          memo: `ذمم بيع أصل ثابت ${asset.nameAr} (${customer.nameAr})`,
          projectId: asset.projectId ?? null,
          costCenterId: asset.costCenterId ?? null,
        });
      }
    }

    if (accum > 0.005) {
      lines.push({
        accountCode: asset.accumDeprAccountCode || "122101",
        debit: accum,
        memo: `إقفال مجمع إهلاك ${asset.nameAr}`,
        projectId: asset.projectId ?? null,
        costCenterId: asset.costCenterId ?? null,
      });
    }

    if (gainOrLoss > 0.005) {
      lines.push({
        accountCode: ctrl.assetDisposalGainAccount || "422101",
        credit: gainOrLoss,
        memo: `أرباح استبعاد الأصل ${asset.nameAr}`,
        projectId: asset.projectId ?? null,
        costCenterId: asset.costCenterId ?? null,
      });
    } else if (gainOrLoss < -0.005) {
      lines.push({
        accountCode: ctrl.assetDisposalLossAccount || "534101",
        debit: Math.abs(gainOrLoss),
        memo: `خسائر استبعاد الأصل ${asset.nameAr}`,
        projectId: asset.projectId ?? null,
        costCenterId: asset.costCenterId ?? null,
      });
    }

    lines.push({
      accountCode: asset.assetAccountCode || "121201",
      credit: cost,
      memo: `إقفال التكلفة التاريخية للأصل ${asset.nameAr}`,
      projectId: asset.projectId ?? null,
      costCenterId: asset.costCenterId ?? null,
    });

    const je = await postJournalEntry({
      tx,
      date: dispDate,
      reference: `DISP-${asset.assetCode}`,
      narrationAr: `استبعاد أصل ثابت: ${asset.nameAr} (${asset.assetCode})`,
      narrationEn: `Fixed Asset Disposal: ${asset.nameEn || asset.nameAr}`,
      sourceType: "FIXED_ASSET_DISPOSAL",
      sourceId: asset.id,
      projectId: asset.projectId ?? null,
      costCenterId: asset.costCenterId ?? null,
      createdById: input.createdById,
      status: "POSTED",
      skipApprovalCheck: true,
      lines,
    });

    if (creditCustomer && proceeds > 0.005) {
      const invProjectId =
        asset.projectId ||
        (await tx.project.findFirst({ orderBy: { createdAt: "asc" }, select: { id: true } }))?.id ||
        null;
      if (invProjectId) {
        await tx.salesInvoice.create({
          data: {
            tenantSlug,
            invoiceNumber: `INV-DISP-${asset.assetCode}`,
            invoiceType: "ASSET_DISPOSAL",
            customerId: creditCustomer.id,
            projectId: invProjectId,
            costCenterId: asset.costCenterId ?? null,
            date: dispDate,
            dueDate: dispDate,
            subTotal: proceeds,
            taxAmount: 0,
            whtAmount: 0,
            totalAmount: proceeds,
            paidAmount: 0,
            balanceDue: proceeds,
            status: "POSTED",
            documentStatus: "POSTED",
            currency: "YER",
            currencyCode: "YER",
            exchangeRate: 1,
            foreignAmount: proceeds,
            baseAmount: proceeds,
            journalEntryId: je.id,
            notes: `ذمم بيع واستبعاد أصل ثابت: ${asset.nameAr} (${asset.assetCode})`,
          },
        });
      }
    }

    if (usedTreasuryId && proceeds > 0.005) {
      await tx.treasuryTransaction.create({
        data: {
          treasuryId: usedTreasuryId,
          direction: "IN",
          currencyCode: trFxCur,
          exchangeRate: trFxRate,
          foreignAmount: trForeignProceeds,
          baseAmount: proceeds,
          referenceType: "FIXED_ASSET_DISPOSAL",
          referenceId: asset.assetCode,
          notes: `متحصلات بيع الأصل ${asset.nameAr}`,
          date: dispDate,
        },
      });
      await syncTreasuryBalancesFromGlTx(tx);
    }

    const updated = await tx.fixedAsset.update({
      where: { id: asset.id },
      data: {
        status: "DISPOSED",
        accumulatedDepreciation: accum,
        netBookValue: 0,
        disposedAt: dispDate,
        disposalProceeds: proceeds,
        disposalJournalEntryId: je.id,
        notes: input.notes ? `${asset.notes ? `${asset.notes}\n` : ""}${input.notes}` : asset.notes,
      },
    });

    return {
      asset: {
        ...updated,
        acquisitionCost: toDecimalNumber(updated.acquisitionCost),
        salvageValue: toDecimalNumber(updated.salvageValue),
        accumulatedDepreciation: toDecimalNumber(updated.accumulatedDepreciation),
        netBookValue: 0,
        disposalProceeds: proceeds,
      },
      gainOrLoss,
      journalEntryId: je.id,
    };
  });
}
