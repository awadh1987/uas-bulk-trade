import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { ensureSqliteDatabaseReady } from "@/lib/sqliteBootstrap";
import {
  authorizeApiAction,
  forbiddenError,
  isCommercialPeriodLockError,
  jsonError,
  periodLockedError,
} from "@/lib/apiHelpers";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { hasGranularPermission } from "@/lib/permissions";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import { parseAccountingSettings } from "@/lib/accountingSettings";
import { assertCommercialPostingDateOpenTx } from "@/lib/accounting/periodEngine";
import { dAdd } from "@/lib/decimalMath";
import {
  createHierarchicalAccount,
  getExchangeRateToYER,
  postJournalEntry,
  resolveLatestRolloverAnchorDate,
  syncTreasuryBalancesFromGlTx,
} from "@/lib/accounting/ledgerService";
import {
  computeUnrealizedFxRevaluation,
  type FxOpenPosition,
} from "@/lib/multiCurrencyEngine";

export const dynamic = "force-dynamic";

async function collectOpenFxPositions(
  spotRatesOverride?: Record<string, number>,
  asOfDate?: string | Date
): Promise<FxOpenPosition[]> {
  let asOfEnd: Date | undefined;
  if (asOfDate) {
    asOfEnd = new Date(asOfDate);
    if (typeof asOfDate === "string" && asOfDate.length <= 10) {
      asOfEnd.setUTCHours(23, 59, 59, 999);
    }
  }
  const anchorDate = await resolveLatestRolloverAnchorDate(prisma, asOfEnd);
  const dateFilter: { gte?: Date; lte?: Date } = {};
  if (anchorDate) dateFilter.gte = anchorDate;
  if (asOfEnd) dateFilter.lte = asOfEnd;

  const lines = await prisma.journalEntryLine.findMany({
    where: {
      OR: [
        { currencyCode: { not: "YER" } },
        { currency: { not: "YER" } },
      ],
      journalEntry: {
        status: "POSTED",
        documentStatus: "POSTED",
        entryType: { not: "YEAR_END_CLOSING" },
        ...(anchorDate || asOfEnd ? { date: dateFilter } : {}),
      },
    },
    include: { account: true },
  });

  // Load effective spot rates asOfEnd without future-date leakage or silent 1 fallback
  const latestRates = await prisma.exchangeRate.findMany({
    where: asOfEnd ? { rateDate: { lte: asOfEnd } } : undefined,
    orderBy: { rateDate: "desc" },
  });
  const spotMap: Record<string, number> = {};
  for (const r of latestRates) {
    const code = r.currencyCode.toUpperCase();
    if (spotMap[code] === undefined) spotMap[code] = Number(r.midRate);
  }
  const legacyRates = await prisma.currencyRate.findMany();
  for (const lr of legacyRates) {
    const code = lr.currencyCode.toUpperCase();
    if (spotMap[code] === undefined) spotMap[code] = Number(lr.rateToYER);
  }
  if (spotRatesOverride) {
    for (const [code, val] of Object.entries(spotRatesOverride)) {
      if (Number.isFinite(val) && val > 0) spotMap[code.toUpperCase()] = val;
    }
  }

  // IAS 21: Restrict FX revaluation strictly to monetary balance sheet accounts
  // Exclude non-monetary prefixes: 113* Inventory, 114* Tax/Prepayments, 12* Fixed Assets,
  // 213* Customer Advances, 214* Tax Payables, 215* Accrued/GRN Clearing
  const NON_MONETARY_PREFIXES = ["113", "114", "12", "213", "214", "215"];

  const grouped = new Map<string, FxOpenPosition>();
  for (const l of lines) {
    const code = (l.currencyCode || l.currency || "YER").toUpperCase();
    if (code === "YER") continue;
    const accType = l.account.type.toUpperCase();
    if (accType !== "ASSET" && accType !== "LIABILITY") continue;
    if (NON_MONETARY_PREFIXES.some((prefix) => l.account.code.startsWith(prefix))) continue;

    const resolvedSpot =
      spotMap[code] ?? (await getExchangeRateToYER(prisma, code, asOfEnd));
    spotMap[code] = resolvedSpot;

    const key = `${l.accountId}::${code}`;
    const isLiability = accType === "LIABILITY";
    const bDebit = Number(l.baseDebit || l.debitBase || 0);
    const bCredit = Number(l.baseCredit || l.creditBase || 0);
    // Pure base-currency FX revaluation lines have debit=0, credit=0, foreignDebit=0, foreignCredit=0
    const isBaseOnlyReval =
      Number(l.debit) === 0 &&
      Number(l.credit) === 0 &&
      Number(l.foreignDebit) === 0 &&
      Number(l.foreignCredit) === 0 &&
      (bDebit > 0 || bCredit > 0);
    const fDebit = isBaseOnlyReval ? 0 : Number(l.foreignDebit) || Number(l.debit) || 0;
    const fCredit = isBaseOnlyReval ? 0 : Number(l.foreignCredit) || Number(l.credit) || 0;

    const foreignDelta = isLiability ? fCredit - fDebit : fDebit - fCredit;
    const baseDelta = isLiability ? bCredit - bDebit : bDebit - bCredit;

    const existing = grouped.get(key) ?? {
      accountId: l.accountId,
      accountCode: l.account.code,
      accountNameAr: l.account.nameAr,
      accountType: l.account.type,
      currencyCode: code,
      foreignBalance: 0,
      bookedBaseBalance: 0,
      spotRate: resolvedSpot,
    };
    existing.foreignBalance = dAdd(existing.foreignBalance, foreignDelta, 4);
    existing.bookedBaseBalance = dAdd(existing.bookedBaseBalance, baseDelta, 4);
    grouped.set(key, existing);
  }

  return Array.from(grouped.values()).filter((p) => Math.abs(p.foreignBalance) > 0.0001);
}

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    await ensureSqliteDatabaseReady();
    const auth = await authorizeApiAction({}, req, { moduleId: "ledger" });
    if (!auth.ok) return auth.response;

    const settingsRow = await prisma.systemSettings.findUnique({ where: { id: "default" } });
    const settings = parseAccountingSettings(settingsRow);
    const asOfParam = req.nextUrl?.searchParams.get("date") || new Date().toISOString().slice(0, 10);
    const positions = await collectOpenFxPositions(undefined, asOfParam);
    const preview = computeUnrealizedFxRevaluation(positions, {
      unrealizedFxGainAccount: settings.controlAccounts.unrealizedFxGainAccount,
      unrealizedFxLossAccount: settings.controlAccounts.unrealizedFxLossAccount,
    });
    return NextResponse.json({
      success: true,
      asOfDate: asOfParam.slice(0, 10),
      ...preview,
    });
  } catch (error) {
    console.error("GET /api/accounting/fx-revaluation error:", error);
    const msg = error instanceof Error ? error.message : "تعذر معاينة إعادة تقييم العملات الأجنبية / Failed to preview FX revaluation";
    if (msg.includes("FX_RATE_NOT_FOUND")) return jsonError(msg, 400);
    return jsonError("تعذر معاينة إعادة تقييم العملات الأجنبية / Failed to preview FX revaluation", 500);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return withIdempotency(req, async (r) => {
    try {
      await ensureSqliteDatabaseReady();
      const body = (await r.json()) as Record<string, unknown>;
      const auth = await authorizeApiAction(body, r, {
        moduleId: "ledger",
        action: "post",
        dateChanged: Boolean(body.date),
      });
      if (!auth.ok) return auth.response;
      const actor = auth.actor;

      if (!hasGranularPermission(actor.user || actor.userRole, "accounting.fx_revalue")) {
        return forbiddenError("غير مصرح: ليس لديك صلاحية إعادة تقييم فروق العملات الأجنبية");
      }

      const revalDateStr = String(body.date || new Date().toISOString().slice(0, 10));

      const settingsRow = await prisma.systemSettings.findUnique({ where: { id: "default" } });
      const settings = parseAccountingSettings(settingsRow);
      await assertCommercialPostingDateOpenTx(
        prisma,
        new Date(`${revalDateStr.slice(0, 10)}T12:00:00.000Z`)
      );

      const spotRatesOverride =
        body.spotRates && typeof body.spotRates === "object"
          ? (body.spotRates as Record<string, number>)
          : undefined;

      // Server recomputes open monetary FX positions strictly; ignore client-supplied positions
      const positions = await collectOpenFxPositions(spotRatesOverride, revalDateStr);

      const calc = computeUnrealizedFxRevaluation(positions, {
        unrealizedFxGainAccount: settings.controlAccounts.unrealizedFxGainAccount,
        unrealizedFxLossAccount: settings.controlAccounts.unrealizedFxLossAccount,
      });

      if (calc.journalLines.length === 0) {
        return NextResponse.json({
          success: true,
          posted: false,
          message: "لا توجد فروق إعادة تقييم لترحيلها / No FX revaluation differences to post.",
          ...calc,
        });
      }

      const result = await prisma.$transaction(async (tx) => {
        const refStr = `FX-REVAL-${revalDateStr.slice(0, 10)}`;
        const dup = await tx.journalEntry.findFirst({
          where: {
            sourceType: "FX_REVALUATION",
            reference: refStr,
            status: "POSTED",
            isReversed: false,
          },
          select: { id: true, entryNumber: true },
        });
        if (dup) {
          throw new Error(`DUPLICATE_FX_REVALUATION: تم ترحيل إعادة تقييم العملات لهذا التاريخ مسبقاً (${dup.entryNumber}).`);
        }

        const gainCode = settings.controlAccounts.unrealizedFxGainAccount || "421102";
        const lossCode = settings.controlAccounts.unrealizedFxLossAccount || "532102";

        const ensureFxControlAccount = async (code: string, isGain: boolean) => {
          const existingAcc = await tx.account.findUnique({ where: { code } });
          if (existingAcc) return existingAcc;
          const parentCode = isGain ? "421100" : "532100";
          const parent = await tx.account.findUnique({ where: { code: parentCode } });
          if (parent) {
            return createHierarchicalAccount({
              code,
              nameAr: isGain ? "أرباح فروق عملة غير محققة" : "خسائر فروق عملة غير محققة",
              nameEn: isGain ? "Unrealized FX Gain" : "Unrealized FX Loss",
              parentId: parent.id,
              parentCode: parent.code,
              type: isGain ? "REVENUE" : "EXPENSE",
              tx,
              userId: actor.userId ?? undefined,
            });
          }
          return tx.account.create({
            data: {
              code,
              nameAr: isGain ? "أرباح فروق عملة غير محققة" : "خسائر فروق عملة غير محققة",
              nameEn: isGain ? "Unrealized FX Gain" : "Unrealized FX Loss",
              level: 5,
              generation: 5,
              type: isGain ? "REVENUE" : "EXPENSE",
              isPosting: true,
              isPostable: true,
            },
          });
        };

        const journalLines: Array<{
          accountId?: string;
          accountCode?: string;
          debit?: number;
          credit?: number;
          foreignDebit?: number;
          foreignCredit?: number;
          baseDebit?: number;
          baseCredit?: number;
          currency?: string;
          exchangeRate?: number;
          memo?: string;
        }> = [];

        for (const row of calc.rows) {
          if (row.unrealizedGain > 0) {
            const gainAcc = await ensureFxControlAccount(gainCode, true);
            journalLines.push({
              accountId: row.accountId,
              debit: 0,
              credit: 0,
              foreignDebit: 0,
              foreignCredit: 0,
              baseDebit: row.unrealizedGain,
              baseCredit: 0,
              currency: row.currencyCode,
              exchangeRate: row.spotRate,
              memo: `إعادة تقييم عملة ${row.currencyCode} بسعر ${row.spotRate}`,
            });
            journalLines.push({
              accountId: gainAcc.id,
              debit: row.unrealizedGain ? 0 : 0,
              credit: row.unrealizedGain,
              currency: "YER",
              exchangeRate: 1,
              memo: `أرباح فروق عملة غير محققة (${row.currencyCode})`,
            });
          } else if (row.unrealizedLoss > 0) {
            const lossAcc = await ensureFxControlAccount(lossCode, false);
            journalLines.push({
              accountId: lossAcc.id,
              debit: row.unrealizedLoss,
              credit: 0,
              currency: "YER",
              exchangeRate: 1,
              memo: `خسائر فروق عملة غير محققة (${row.currencyCode})`,
            });
            journalLines.push({
              accountId: row.accountId,
              debit: 0,
              credit: 0,
              foreignDebit: 0,
              foreignCredit: 0,
              baseDebit: 0,
              baseCredit: row.unrealizedLoss,
              currency: row.currencyCode,
              exchangeRate: row.spotRate,
              memo: `إعادة تقييم عملة ${row.currencyCode} بسعر ${row.spotRate}`,
            });
          }
        }

        const revalDateObj = new Date(`${revalDateStr.slice(0, 10)}T12:00:00.000Z`);
        const deferAutoReverse = body.autoReverseNextPeriod === true && body.autoReverse !== true;
        const je = await postJournalEntry({
          tx,
          date: revalDateObj,
          reference: `FX-REVAL-${revalDateStr.slice(0, 10)}`,
          narrationAr: `قيد إعادة تقييم العملات الأجنبية بتاريخ ${revalDateStr}`,
          narrationEn: `Period-End Unrealized FX Revaluation as of ${revalDateStr}`,
          sourceType: "FX_REVALUATION",
          entryType: "ADJUSTMENT",
          autoReverseNextPeriod: deferAutoReverse,
          status: "POSTED",
          createdById: actor.userId ?? undefined,
          lines: journalLines,
        });

        let autoReversalEntry: { id: string; entryNumber: string; status: string } | null = null;
        if (body.autoReverse === true) {
          const nextPeriodDate = new Date(
            Date.UTC(revalDateObj.getUTCFullYear(), revalDateObj.getUTCMonth() + 1, 1, 12, 0, 0)
          );
          const revLines = journalLines.map((l) => ({
            accountId: l.accountId,
            accountCode: l.accountCode,
            debit: l.credit ?? 0,
            credit: l.debit ?? 0,
            ...(l.foreignCredit !== undefined ? { foreignDebit: l.foreignCredit } : {}),
            ...(l.foreignDebit !== undefined ? { foreignCredit: l.foreignDebit } : {}),
            ...(l.baseCredit !== undefined ? { baseDebit: l.baseCredit } : {}),
            ...(l.baseDebit !== undefined ? { baseCredit: l.baseDebit } : {}),
            currency: l.currency,
            exchangeRate: l.exchangeRate,
            memo: `عكس تلقائي لفروق تقييم عملة: ${l.memo || revalDateStr}`,
          }));

          let nextPeriodOpen = true;
          try {
            await assertCommercialPostingDateOpenTx(tx, nextPeriodDate);
          } catch {
            nextPeriodOpen = false;
          }

          autoReversalEntry = await postJournalEntry({
            tx,
            date: nextPeriodDate,
            reference: `FX-REVAL-REV-${revalDateStr.slice(0, 10)}`,
            narrationAr: `عكس تلقائي لقيد إعادة تقييم العملات الأجنبية (${revalDateStr})`,
            narrationEn: `Auto-Reversal of FX Revaluation (${revalDateStr})`,
            sourceType: "FX_REVALUATION_REVERSAL",
            sourceId: je.id,
            entryType: "ADJUSTMENT",
            status: nextPeriodOpen ? "POSTED" : "DRAFT",
            skipApprovalCheck: true,
            createdById: actor.userId ?? undefined,
            lines: revLines,
          });
        }

        await syncTreasuryBalancesFromGlTx(tx);

        await appendAuditLogTx(tx, {
          ...actor,
          actionType: "ترحيل قيد إعادة تقييم العملات الأجنبية",
          entityReference: je.entryNumber,
          details: `Gain: ${calc.totalUnrealizedGain} | Loss: ${calc.totalUnrealizedLoss}${autoReversalEntry ? ` | AutoRev: ${autoReversalEntry.entryNumber}` : ""}`,
        });

        return { je, autoReversalEntry };
      });

      return NextResponse.json({
        success: true,
        posted: true,
        journalEntryId: result.je.id,
        entryNumber: result.je.entryNumber,
        autoReversalEntryId: result.autoReversalEntry?.id ?? null,
        autoReversalEntryNumber: result.autoReversalEntry?.entryNumber ?? null,
        ...calc,
      }, { status: 201 });
    } catch (error) {
      console.error("POST /api/accounting/fx-revaluation error:", error);
      const msg = error instanceof Error ? error.message : "تعذر ترحيل قيد إعادة التقييم / Failed to post FX revaluation";
      if (isCommercialPeriodLockError(msg)) return periodLockedError(msg);
      if (msg.includes("DUPLICATE_FX_REVALUATION")) return jsonError(msg, 409);
      if (msg.includes("FX_RATE_NOT_FOUND")) return jsonError(msg, 400);
      return jsonError(msg, msg.includes("CLOSED") ? 403 : 500);
    }
  });
});
