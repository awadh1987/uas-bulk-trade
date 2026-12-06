import { prisma } from "@/lib/prisma";
import { parseAccountingSettings } from "@/lib/accountingSettings";
import { dAdd, dMul, dSub, round4Decimal, toDecimalNumber, type DecimalLike } from "@/lib/decimalMath";
import { runWithTenant } from "@/lib/tenant/tenantContext";
import { ensureStandardCoaAccountTx } from "@/lib/accounting/coaEnsureHelper";
import {
  getExchangeRateToYER,
  postJournalEntry,
  syncTreasuryBalancesFromGlTx,
} from "@/lib/accounting/ledgerService";
import { listSubscriptionOrders, type SubscriptionOrder } from "./subscriptionService";

function round4(n: number): number {
  return round4Decimal(n);
}

function toNum(v: unknown, fallback = 0): number {
  if (v === null || v === undefined) return fallback;
  return toDecimalNumber(
    typeof v === "number" || typeof v === "string" || (typeof v === "object" && "toString" in v)
      ? (v as DecimalLike)
      : String(v),
    fallback
  );
}

function resolveOrderExchangeRateToBase(order: SubscriptionOrder): number | null {
  const cur = (order.currency || "USD").toUpperCase();
  if (cur === "YER") return 1;
  const snap = order.rateSnapshot as Record<string, number> | undefined;
  if (snap && Number(snap.YER) > 0) {
    const unitPerUsd = cur === "USD" ? 1 : Number(snap[cur]) || 0;
    if (unitPerUsd > 0) {
      return round4(Number(snap.YER) / unitPerUsd);
    }
  }
  return null;
}

/**
 * Records a paid SaaS Subscription order in the platform root ("default") General Ledger
 * per IFRS 15:
 *   DR Cash / Bank (111201 / 111101)
 *   CR Deferred SaaS Subscription Revenue / Contract Liability (213201)
 * and persists an amortization schedule over `validityDays` (30 monthly / 365 annual).
 * Idempotent per `order.id`.
 */
export async function recordPaidSubscriptionOrderToGl(order: SubscriptionOrder) {
  if (!order || order.paidSource === "ADMIN_OVERRIDE" || order.method === "ADMIN_OVERRIDE") {
    return { skipped: true, reason: "ADMIN_OVERRIDE" };
  }
  const grossForeign = round4(Number(order.amount) || 0);
  if (grossForeign <= 0) {
    return { skipped: true, reason: "ZERO_AMOUNT" };
  }

  return runWithTenant("default", async () => {
    return prisma.$transaction(async (tx) => {
      const existing = await tx.saasSubscriptionRevenueSchedule.findUnique({
        where: { orderId: order.id },
      });
      if (existing) {
        return { skipped: true, reason: "ALREADY_RECORDED", schedule: existing };
      }

      const paidDate = order.paidAt ? new Date(order.paidAt) : new Date(order.createdAt);
      const validityDays = Math.max(1, Number(order.validityDays) || (order.billingCycle === "MONTHLY" ? 30 : 365));
      const serviceEndDate = new Date(paidDate.getTime() + validityDays * 86_400_000);
      const cur = (order.currency || "USD").trim().toUpperCase();

      let fxRate = 1;
      if (cur !== "YER") {
        try {
          fxRate = await getExchangeRateToYER(tx, cur, paidDate);
        } catch {
          const snapRate = resolveOrderExchangeRateToBase(order);
          if (!snapRate || snapRate <= 0) {
            throw new Error(`FX_RATE_NOT_FOUND:${cur}`);
          }
          fxRate = snapRate;
        }
      }
      const totalBase = round4(dMul(grossForeign, fxRate, 4));

      const settingsRow = await tx.systemSettings.findUnique({ where: { id: "default" } });
      const ctrl = parseAccountingSettings(settingsRow).controlAccounts;
      const deferredAcc = await ensureStandardCoaAccountTx(tx, ctrl.deferredSaasRevenueAccount || "213201");

      const treasury =
        (await tx.treasuryAccount.findFirst({
          where: { isDefaultReceipts: true, isActive: true },
        })) ||
        (await tx.treasuryAccount.findFirst({
          where: { type: "BANK", isActive: true },
          orderBy: { code: "asc" },
        })) ||
        (await tx.treasuryAccount.findFirst({
          where: { isActive: true },
          orderBy: { code: "asc" },
        }));

      const collectionAccount = treasury
        ? await tx.account.findUniqueOrThrow({ where: { id: treasury.accountId } })
        : await ensureStandardCoaAccountTx(tx, ctrl.cashAccount || "111101");

      const orderRef = order.receiptNo || order.id;
      const desc = `تحصيل اشتراك سحابي (${order.plan}/${order.billingCycle || "ANNUAL"}) - ${order.companyName} [${orderRef}]`;

      const je = await postJournalEntry({
        tx,
        date: paidDate,
        reference: `SAAS-${orderRef}`,
        narrationAr: desc,
        narrationEn: `IFRS 15 SaaS Subscription Collection (${order.slug})`,
        sourceType: "SAAS_SUBSCRIPTION",
        sourceId: order.id,
        skipApprovalCheck: true,
        lines: [
          {
            accountId: collectionAccount.id,
            debit: totalBase,
            currency: "YER",
            exchangeRate: 1,
            memo: desc,
          },
          {
            accountId: deferredAcc.id,
            credit: totalBase,
            currency: "YER",
            exchangeRate: 1,
            memo: `التزام عقد اشتراك مؤجل (IFRS 15) - ${order.slug}`,
          },
        ],
      });

      if (treasury) {
        await syncTreasuryBalancesFromGlTx(tx);
      }

      const schedule = await tx.saasSubscriptionRevenueSchedule.create({
        data: {
          tenantSlug: "default",
          orderId: order.id,
          orderNumber: orderRef,
          customerTenantSlug: order.slug,
          planId: order.plan,
          billingCycle: order.billingCycle || "ANNUAL",
          currencyCode: cur,
          exchangeRate: fxRate,
          grossForeignAmount: grossForeign,
          totalBaseAmount: totalBase,
          recognizedBaseAmount: 0,
          deferredBaseBalance: totalBase,
          serviceStartDate: paidDate,
          serviceEndDate,
          validityDays,
          collectionJournalId: je.id,
          status: "ACTIVE",
        },
      });

      return { skipped: false, schedule, journalEntry: je };
    });
  });
}

export async function syncUnpostedPaidOrdersToGl() {
  const orders = await listSubscriptionOrders();
  const eligible = orders.filter(
    (o) =>
      (o.status === "PAID" || o.status === "LICENSE_ISSUED") &&
      o.paidSource !== "ADMIN_OVERRIDE" &&
      o.method !== "ADMIN_OVERRIDE" &&
      Number(o.amount) > 0
  );

  let syncedCount = 0;
  let skippedCount = 0;
  const errors: Array<{ orderId: string; error: string }> = [];

  for (const o of eligible) {
    try {
      const res = await recordPaidSubscriptionOrderToGl(o);
      if (res.skipped) skippedCount++;
      else syncedCount++;
    } catch (err) {
      errors.push({ orderId: o.id, error: err instanceof Error ? err.message : "SYNC_FAILED" });
    }
  }
  return { syncedCount, skippedCount, errors };
}

/**
 * Recognizes earned SaaS subscription revenue up to `asOfDate` for period `periodCode` (IFRS 15 over-time recognition):
 *   DR 213201 Deferred SaaS Subscription Revenue
 *   CR 413101 SaaS Subscription Revenue
 */
export async function recognizeDueSaasDeferredRevenue(input: {
  asOfDate?: Date | string;
  periodCode?: string;
  createdById?: string | null;
}) {
  const asOf = input.asOfDate ? new Date(input.asOfDate) : new Date();
  if (typeof input.asOfDate === "string" && input.asOfDate.trim().length <= 10) {
    asOf.setUTCHours(23, 59, 59, 999);
  }
  const periodCode = input.periodCode || asOf.toISOString().slice(0, 7);

  return runWithTenant("default", async () => {
    const schedules = await prisma.saasSubscriptionRevenueSchedule.findMany({
      where: {
        status: "ACTIVE",
        serviceStartDate: { lte: asOf },
      },
      include: { recognitionLogs: true },
    });

    const settingsRow = await prisma.systemSettings.findUnique({ where: { id: "default" } });
    const ctrl = parseAccountingSettings(settingsRow).controlAccounts;

    const recognized: Array<{ scheduleId: string; orderId: string; amountBase: number; journalEntryId: string }> = [];
    for (const s of schedules) {
      if (s.recognitionLogs.some((l) => l.periodCode === periodCode)) {
        continue;
      }

      const startMs = s.serviceStartDate.getTime();
      const endMs = Math.max(startMs + 86_400_000, s.serviceEndDate.getTime());
      const cappedMs = Math.min(asOf.getTime(), endMs);
      const earnedRatio = Math.max(0, Math.min(1, (cappedMs - startMs) / (endMs - startMs)));
      const totalBase = toNum(s.totalBaseAmount);
      const targetEarned = round4(dMul(totalBase, earnedRatio, 4));
      const alreadyEarned = toNum(s.recognizedBaseAmount);
      const toRecognize = round4(dSub(targetEarned, alreadyEarned, 4));

      if (toRecognize <= 0.005) continue;

      const je = await prisma.$transaction(async (tx) => {
        const deferredAcc = await ensureStandardCoaAccountTx(tx, ctrl.deferredSaasRevenueAccount || "213201");
        const saasRevAcc = await ensureStandardCoaAccountTx(tx, ctrl.saasRevenueAccount || "413101");
        const desc = `إثبات إيراد اشتراك سحابي مكتسب (${s.planId}/${s.customerTenantSlug || s.orderNumber}) - ${periodCode}`;

        const entry = await postJournalEntry({
          tx,
          date: asOf,
          reference: `IFRS15-${s.orderNumber}-${periodCode}`,
          narrationAr: desc,
          narrationEn: `IFRS 15 SaaS Revenue Recognition (${s.orderNumber}, ${periodCode})`,
          sourceType: "SAAS_REVENUE_RECOGNITION",
          sourceId: s.id,
          skipApprovalCheck: true,
          createdById: input.createdById || undefined,
          lines: [
            { accountId: deferredAcc.id, debit: toRecognize, memo: desc },
            { accountId: saasRevAcc.id, credit: toRecognize, memo: desc },
          ],
        });

        await tx.saasRevenueRecognitionLog.create({
          data: {
            tenantSlug: "default",
            scheduleId: s.id,
            periodCode,
            recognizedDate: asOf,
            amountBase: toRecognize,
            journalEntryId: entry.id,
          },
        });

        const nextRecognized = round4(dAdd(alreadyEarned, toRecognize, 4));
        const nextDeferred = Math.max(0, round4(dSub(totalBase, nextRecognized, 4)));
        await tx.saasSubscriptionRevenueSchedule.update({
          where: { id: s.id },
          data: {
            recognizedBaseAmount: nextRecognized,
            deferredBaseBalance: nextDeferred,
            status: nextDeferred <= 0.005 ? "FULLY_RECOGNIZED" : "ACTIVE",
          },
        });

        return entry;
      });

      recognized.push({
        scheduleId: s.id,
        orderId: s.orderId,
        amountBase: toRecognize,
        journalEntryId: je.id,
      });
    }

    return { periodCode, recognizedCount: recognized.length, recognized };
  });
}

export async function listSaasRevenueSchedules() {
  return runWithTenant("default", async () => {
    const schedules = await prisma.saasSubscriptionRevenueSchedule.findMany({
      include: { recognitionLogs: { orderBy: { recognizedDate: "desc" } } },
      orderBy: { serviceStartDate: "desc" },
    });
    const totals = schedules.reduce(
      (acc, s) => ({
        totalContractBase: round4(dAdd(acc.totalContractBase, toNum(s.totalBaseAmount), 4)),
        recognizedBase: round4(dAdd(acc.recognizedBase, toNum(s.recognizedBaseAmount), 4)),
        deferredBalanceBase: round4(dAdd(acc.deferredBalanceBase, toNum(s.deferredBaseBalance), 4)),
      }),
      { totalContractBase: 0, recognizedBase: 0, deferredBalanceBase: 0 }
    );
    return { schedules, totals };
  });
}
