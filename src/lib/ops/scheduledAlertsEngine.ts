import { prisma, runWithTenant } from "@/lib/prisma";
import { emitNotification } from "@/lib/notifications/notificationService";
import { toDecimalNumber } from "@/lib/decimalMath";

export interface FefoExpiryAlertSummary {
  expiredCount: number;
  expiring7dCount: number;
  expiring15dCount: number;
  expiring30dCount: number;
  totalFlaggedLots: number;
  emitted: boolean;
  dedupKey: string;
}

export interface LowStockDigestSummary {
  flaggedItemCount: number;
  sampleSkus: string[];
  emitted: boolean;
  dedupKey: string;
}

export interface OverdueArAgingSummary {
  overdueCustomerCount: number;
  overdueInvoiceCount: number;
  totalOverdueAmount: number;
  buckets: {
    days1to30: { count: number; amount: number };
    days31to60: { count: number; amount: number };
    days61to90: { count: number; amount: number };
    over90Days: { count: number; amount: number };
  };
  emitted: boolean;
  dedupKey: string;
}

export interface ScheduledOperationalAlertsReport {
  tenantSlug: string;
  dateYmd: string;
  fefoExpiry: FefoExpiryAlertSummary;
  lowStock: LowStockDigestSummary;
  overdueAr: OverdueArAgingSummary;
  totalNotificationsEmitted: number;
}

function toYmd(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function parseYmdToUtcMidnight(ymd: string): number | null {
  const clean = String(ymd || "").trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return null;
  const ms = Date.parse(`${clean}T00:00:00.000Z`);
  return Number.isFinite(ms) ? ms : null;
}

async function hasDailyAlertAlreadyEmitted(dedupKey: string): Promise<boolean> {
  const existing = await prisma.notificationEvent
    .findFirst({
      where: {
        targetEntityType: "SCHEDULED_ALERT",
        targetEntityId: dedupKey,
      },
      select: { id: true },
    })
    .catch(() => null);
  return Boolean(existing);
}

/**
 * Runs FEFO expiry, low-stock digest, and overdue-AR aging scanners inside the active tenant context
 * with daily idempotent deduplication keys so running every 5-10 minutes never duplicates alerts.
 */
export async function runScheduledOperationalAlerts(params?: {
  tenantSlug?: string;
  now?: Date;
}): Promise<ScheduledOperationalAlertsReport> {
  const now = params?.now ?? new Date();
  const dateYmd = toYmd(now);
  const todayMidnightMs = Date.parse(`${dateYmd}T00:00:00.000Z`);
  const dayMs = 86_400_000;
  const tenantSlug = (params?.tenantSlug || "default").trim().toLowerCase();

  // 1. FEFO Expiry Scanner (InventoryLot with currentQuantity > 0 and expiresAt set)
  const lots = await prisma.inventoryLot
    .findMany({
      where: {
        currentQuantity: { gt: 0 },
        expiresAt: { not: null },
      },
      select: {
        id: true,
        lotNumber: true,
        itemId: true,
        currentQuantity: true,
        expiresAt: true,
      },
    })
    .catch(() => []);

  let expiredCount = 0;
  let expiring7dCount = 0;
  let expiring15dCount = 0;
  let expiring30dCount = 0;
  for (const lot of lots) {
    if (!lot.expiresAt) continue;
    const expMs = parseYmdToUtcMidnight(lot.expiresAt);
    if (expMs === null) continue;
    const daysLeft = Math.floor((expMs - todayMidnightMs) / dayMs);
    if (daysLeft < 0) {
      expiredCount += 1;
    } else if (daysLeft <= 7) {
      expiring7dCount += 1;
    } else if (daysLeft <= 15) {
      expiring15dCount += 1;
    } else if (daysLeft <= 30) {
      expiring30dCount += 1;
    }
  }
  const totalFlaggedLots = expiredCount + expiring7dCount + expiring15dCount + expiring30dCount;
  const fefoDedupKey = `FEFO_EXPIRY:${dateYmd}`;
  let fefoEmitted = false;
  if (totalFlaggedLots > 0 && !(await hasDailyAlertAlreadyEmitted(fefoDedupKey))) {
    const res = await emitNotification({
      eventType: "SYSTEM_ALERT",
      channel: "operations",
      severity: expiredCount > 0 || expiring7dCount > 0 ? "CRITICAL" : "WARNING",
      titleAr: `تنبيه صلاحية المخزون (FEFO): ${totalFlaggedLots} تشغيلة تتطلب المتابعة`,
      titleEn: `FEFO Expiry Alert: ${totalFlaggedLots} lot(s) require attention`,
      messageAr: `منتهية الصلاحية: ${expiredCount} | خلال 7 أيام: ${expiring7dCount} | خلال 15 يوماً: ${expiring15dCount} | خلال 30 يوماً: ${expiring30dCount}.`,
      messageEn: `Expired: ${expiredCount} | <=7d: ${expiring7dCount} | <=15d: ${expiring15dCount} | <=30d: ${expiring30dCount}.`,
      targetTab: "inventory",
      targetEntityType: "SCHEDULED_ALERT",
      targetEntityId: fefoDedupKey,
      metadata: {
        kind: "FEFO_EXPIRY",
        dateYmd,
        expiredCount,
        expiring7dCount,
        expiring15dCount,
        expiring30dCount,
      },
    });
    fefoEmitted = Boolean(res);
  }

  // 2. Low-Stock Digest Scanner (active items where availableBaseQty <= minStockAlert)
  const activeItems = await prisma.inventoryItem
    .findMany({
      where: {
        isActive: true,
        archivedAt: null,
        minStockAlert: { gt: 0 },
      },
      select: {
        id: true,
        sku: true,
        nameAr: true,
        minStockAlert: true,
        balances: {
          select: {
            availableBaseQty: true,
            onHandBaseQty: true,
            qtyOnHandBase: true,
            reservedBaseQty: true,
          },
        },
      },
    })
    .catch(() => []);

  const lowStockSkus: string[] = [];
  for (const item of activeItems) {
    const threshold = toDecimalNumber(item.minStockAlert, 0);
    if (threshold <= 0) continue;
    const avail = item.balances.reduce((sum, b) => {
      const a =
        toDecimalNumber(b.availableBaseQty, 0) ||
        Math.max(
          0,
          (toDecimalNumber(b.onHandBaseQty, 0) || toDecimalNumber(b.qtyOnHandBase, 0)) -
            toDecimalNumber(b.reservedBaseQty, 0)
        );
      return sum + a;
    }, 0);
    if (avail <= threshold + 0.0001) {
      lowStockSkus.push(item.sku);
    }
  }
  const lowStockDedupKey = `LOW_STOCK_DIGEST:${dateYmd}`;
  let lowStockEmitted = false;
  if (lowStockSkus.length > 0 && !(await hasDailyAlertAlreadyEmitted(lowStockDedupKey))) {
    const sample = lowStockSkus.slice(0, 5).join(", ");
    const res = await emitNotification({
      eventType: "LOW_STOCK",
      channel: "operations",
      severity: "WARNING",
      titleAr: `ملخص انخفاض المخزون اليومي: ${lowStockSkus.length} صنف وصل لحد إعادة الطلب`,
      titleEn: `Daily Low-Stock Digest: ${lowStockSkus.length} SKU(s) at or below reorder point`,
      messageAr: `عدد الأصناف المنخفضة: ${lowStockSkus.length} (أمثلة: ${sample}).`,
      messageEn: `Flagged SKUs: ${lowStockSkus.length} (sample: ${sample}).`,
      targetTab: "inventory",
      targetEntityType: "SCHEDULED_ALERT",
      targetEntityId: lowStockDedupKey,
      metadata: {
        kind: "LOW_STOCK_DIGEST",
        dateYmd,
        flaggedItemCount: lowStockSkus.length,
        sampleSkus: lowStockSkus.slice(0, 10),
      },
    });
    lowStockEmitted = Boolean(res);
  }

  // 3. Overdue-AR Aging Scanner (unpaid posted invoices past dueDate, bucketed 1-30, 31-60, 61-90, >90)
  const overdueInvoices = await prisma.salesInvoice
    .findMany({
      where: {
        status: { notIn: ["VOIDED", "DRAFT", "REJECTED", "PAID"] },
        balanceDue: { gt: 0 },
        dueDate: { lt: now },
      },
      select: {
        id: true,
        customerId: true,
        dueDate: true,
        balanceDue: true,
      },
    })
    .catch(() => []);

  const buckets = {
    days1to30: { count: 0, amount: 0 },
    days31to60: { count: 0, amount: 0 },
    days61to90: { count: 0, amount: 0 },
    over90Days: { count: 0, amount: 0 },
  };
  const overdueCustomers = new Set<string>();
  let totalOverdueAmount = 0;

  for (const inv of overdueInvoices) {
    if (!inv.dueDate) continue;
    const dueAmt = toDecimalNumber(inv.balanceDue, 0);
    if (dueAmt <= 0.005) continue;
    const overdueDays = Math.max(1, Math.floor((now.getTime() - inv.dueDate.getTime()) / dayMs));
    overdueCustomers.add(inv.customerId);
    totalOverdueAmount += dueAmt;
    if (overdueDays <= 30) {
      buckets.days1to30.count += 1;
      buckets.days1to30.amount = Math.round((buckets.days1to30.amount + dueAmt) * 100) / 100;
    } else if (overdueDays <= 60) {
      buckets.days31to60.count += 1;
      buckets.days31to60.amount = Math.round((buckets.days31to60.amount + dueAmt) * 100) / 100;
    } else if (overdueDays <= 90) {
      buckets.days61to90.count += 1;
      buckets.days61to90.amount = Math.round((buckets.days61to90.amount + dueAmt) * 100) / 100;
    } else {
      buckets.over90Days.count += 1;
      buckets.over90Days.amount = Math.round((buckets.over90Days.amount + dueAmt) * 100) / 100;
    }
  }
  totalOverdueAmount = Math.round(totalOverdueAmount * 100) / 100;

  const arDedupKey = `OVERDUE_AR_AGING:${dateYmd}`;
  let arEmitted = false;
  if (overdueInvoices.length > 0 && !(await hasDailyAlertAlreadyEmitted(arDedupKey))) {
    const res = await emitNotification({
      eventType: "SYSTEM_ALERT",
      severity: buckets.over90Days.count > 0 || buckets.days61to90.count > 0 ? "CRITICAL" : "WARNING",
      titleAr: `تنبيه أعمار الذمم المتأخرة (AR): ${overdueCustomers.size} عميل / ${overdueInvoices.length} فاتورة`,
      titleEn: `Overdue AR Aging Alert: ${overdueCustomers.size} customer(s) / ${overdueInvoices.length} invoice(s)`,
      messageAr: `إجمالي المتأخرات: ${totalOverdueAmount.toLocaleString("en-US")} YER | 1-30 يوم: ${buckets.days1to30.count} | 31-60 يوم: ${buckets.days31to60.count} | 61-90 يوم: ${buckets.days61to90.count} | +90 يوم: ${buckets.over90Days.count}.`,
      messageEn: `Total overdue: ${totalOverdueAmount.toLocaleString("en-US")} YER | 1-30d: ${buckets.days1to30.count} | 31-60d: ${buckets.days31to60.count} | 61-90d: ${buckets.days61to90.count} | >90d: ${buckets.over90Days.count}.`,
      targetTab: "sales",
      targetEntityType: "SCHEDULED_ALERT",
      targetEntityId: arDedupKey,
      metadata: {
        kind: "OVERDUE_AR_AGING",
        dateYmd,
        overdueCustomerCount: overdueCustomers.size,
        overdueInvoiceCount: overdueInvoices.length,
        totalOverdueAmount,
        buckets,
      },
    });
    arEmitted = Boolean(res);
  }

  return {
    tenantSlug,
    dateYmd,
    fefoExpiry: {
      expiredCount,
      expiring7dCount,
      expiring15dCount,
      expiring30dCount,
      totalFlaggedLots,
      emitted: fefoEmitted,
      dedupKey: fefoDedupKey,
    },
    lowStock: {
      flaggedItemCount: lowStockSkus.length,
      sampleSkus: lowStockSkus.slice(0, 10),
      emitted: lowStockEmitted,
      dedupKey: lowStockDedupKey,
    },
    overdueAr: {
      overdueCustomerCount: overdueCustomers.size,
      overdueInvoiceCount: overdueInvoices.length,
      totalOverdueAmount,
      buckets,
      emitted: arEmitted,
      dedupKey: arDedupKey,
    },
    totalNotificationsEmitted: Number(fefoEmitted) + Number(lowStockEmitted) + Number(arEmitted),
  };
}

export async function runScheduledOperationalAlertsForTenant(
  tenantSlug: string,
  now?: Date
): Promise<ScheduledOperationalAlertsReport> {
  const clean = (tenantSlug || "default").trim().toLowerCase();
  return runWithTenant(clean, () => runScheduledOperationalAlerts({ tenantSlug: clean, now }));
}
