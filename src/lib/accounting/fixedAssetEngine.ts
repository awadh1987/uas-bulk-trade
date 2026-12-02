import crypto from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ensure6GenerationCoaHierarchy } from "@/lib/accountingCoreEngine";
import { assertCommercialPostingDateOpenTx } from "@/lib/accounting/periodEngine";
import { postJournalEntry, syncTreasuryBalancesFromGlTx } from "@/lib/accounting/ledgerService";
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
      let creditLine: { accountId?: string; accountCode?: string; memo: string };
      if (fundingSource === "TREASURY") {
        const treasury = treasuryId
          ? await tx.treasuryAccount.findUnique({ where: { id: treasuryId } })
          : await tx.treasuryAccount.findFirst({ where: { isActive: true }, orderBy: { isDefaultPayments: "desc" } });
        if (!treasury) {
          throw new FixedAssetError("TREASURY_NOT_FOUND", "حساب الخزينة/البنك المطلوب لتمويل الأصل غير موجود", 404);
        }
        treasuryId = treasury.id;
        creditLine = { accountId: treasury.accountId, memo: `سداد تكلفة الأصل ${nameAr} من ${treasury.nameAr}` };
      } else if (fundingSource === "VENDOR_AP") {
        if (!vendorId) {
          throw new FixedAssetError("VENDOR_REQUIRED", "يرجى تحديد المورد عند الاستحواذ على الحساب", 400);
        }
        const vendor = await tx.vendor.findUnique({ where: { id: vendorId } });
        if (!vendor) throw new FixedAssetError("VENDOR_NOT_FOUND", "المورد غير موجود", 404);
        creditLine = { accountId: vendor.accountId, memo: `مستحقات شراء أصل ثابت ${nameAr} للمورد ${vendor.nameAr}` };
      } else {
        creditLine = {
          accountCode: ctrl.capitalAccount || "311101",
          memo: `إثبات رأس المال المقابل للأصل الثابت ${nameAr}`,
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
          {
            ...creditLine,
            credit: acquisitionCost,
            projectId,
            costCenterId: input.costCenterId ?? null,
          } as unknown as Parameters<typeof postJournalEntry>[0]["lines"][number],
        ],
      });
      acquisitionJournalEntryId = je.id;

      if (fundingSource === "TREASURY" && treasuryId) {
        await tx.treasuryTransaction.create({
          data: {
            treasuryId,
            direction: "OUT",
            currencyCode: "YER",
            exchangeRate: 1,
            foreignAmount: acquisitionCost,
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
      const depreciableRemaining = dSub(currentNbv, salvage, 4);
      if (depreciableRemaining <= 0.005) {
        skippedCount += 1;
        continue;
      }

      let rawMonthly = 0;
      if (asset.depreciationMethod === "DECLINING_BALANCE") {
        rawMonthly = round2Decimal(dMul(currentNbv, dDiv(2, asset.usefulLifeMonths, 8), 4));
      } else {
        rawMonthly = round2Decimal(dDiv(dSub(cost, salvage, 4), asset.usefulLifeMonths, 4));
      }
      const deprAmount = round2Decimal(Math.min(Math.max(0, rawMonthly), depreciableRemaining));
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
    const accum = toDecimalNumber(asset.accumulatedDepreciation);
    const nbv = dSub(cost, accum, 4);
    const gainOrLoss = round2Decimal(dSub(proceeds, nbv, 4)); // >0 gain, <0 loss

    const lines: Prisma.TransactionClient extends never
      ? never
      : Array<{
          accountId?: string;
          accountCode?: string;
          debit?: number;
          credit?: number;
          memo: string;
          projectId?: string | null;
          costCenterId?: string | null;
        }> = [];

    let usedTreasuryId: string | null = null;
    if (proceeds > 0.005) {
      if (input.treasuryId) {
        const treasury = await tx.treasuryAccount.findUnique({ where: { id: input.treasuryId } });
        if (!treasury) throw new FixedAssetError("TREASURY_NOT_FOUND", "الخزينة المحددة غير موجودة", 404);
        usedTreasuryId = treasury.id;
        lines.push({
          accountId: treasury.accountId,
          debit: proceeds,
          memo: `متحصلات بيع واستبعاد الأصل ${asset.nameAr}`,
          projectId: asset.projectId ?? null,
          costCenterId: asset.costCenterId ?? null,
        });
      } else {
        lines.push({
          accountCode: ctrl.arAccount || "112101",
          debit: proceeds,
          memo: `ذمم بيع أصل ثابت ${asset.nameAr}`,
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

    if (usedTreasuryId && proceeds > 0.005) {
      await tx.treasuryTransaction.create({
        data: {
          treasuryId: usedTreasuryId,
          direction: "IN",
          currencyCode: "YER",
          exchangeRate: 1,
          foreignAmount: proceeds,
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
