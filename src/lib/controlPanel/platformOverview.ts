import { listSubscriptionOrders } from "@/lib/billing/subscriptionService";

export interface PlatformBillingOverview {
  pendingApprovals: number;
  paidOrders: number;
  overrideOrders: number;
  monthlyOrders: number;
  annualOrders: number;
  /** Paid (non-override) subscription revenue per currency. */
  revenueByCurrency: Record<"YER" | "USD" | "SAR", number>;
  /** Same revenue converted to USD with the rates snapshotted on each order. */
  revenueUsdEquivalent: number;
}

/** KPI summary for the platform console computed from subscription orders. */
export async function getPlatformBillingOverview(): Promise<PlatformBillingOverview> {
  const orders = await listSubscriptionOrders();
  const out: PlatformBillingOverview = {
    pendingApprovals: 0,
    paidOrders: 0,
    overrideOrders: 0,
    monthlyOrders: 0,
    annualOrders: 0,
    revenueByCurrency: { YER: 0, USD: 0, SAR: 0 },
    revenueUsdEquivalent: 0,
  };
  for (const o of orders) {
    if (o.status === "PENDING_VERIFICATION") out.pendingApprovals++;
    if (o.override) out.overrideOrders++;
    if (o.status !== "PAID" && o.status !== "LICENSE_ISSUED") continue;
    if (o.override) continue;
    out.paidOrders++;
    if (o.billingCycle === "MONTHLY") out.monthlyOrders++;
    else out.annualOrders++;
    const cur = o.currency as "YER" | "USD" | "SAR";
    if (cur in out.revenueByCurrency) out.revenueByCurrency[cur] += o.amount;
    out.revenueUsdEquivalent += o.usdEquivalent ?? 0;
  }
  out.revenueUsdEquivalent = Math.round(out.revenueUsdEquivalent * 100) / 100;
  return out;
}
