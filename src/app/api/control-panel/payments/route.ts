import { NextRequest } from "next/server";
import { corsOptionsResponse } from "@/lib/apiHelpers";
import { billingError, billingJson } from "@/lib/billing/routeSupport";
import { listSubscriptionOrders } from "@/lib/billing/subscriptionService";
import { requireSuperadminRootAuth } from "@/lib/licensing/superadminLicenseService";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

/** GET /api/control-panel/payments — subscription orders (platform super-admin only). */
export async function GET(req: NextRequest) {
  try {
    const auth = await requireSuperadminRootAuth(req);
    if (!auth.ok) return auth.response;
    const orders = (await listSubscriptionOrders()).map((o) => ({
      id: o.id,
      status: o.status,
      plan: o.plan,
      method: o.method,
      amount: o.amount,
      currency: o.currency,
      usdEquivalent: o.usdEquivalent,
      billingCycle: o.billingCycle || "ANNUAL",
      validityDays: o.validityDays,
      override: o.override,
      companyName: o.companyName,
      slug: o.slug,
      contactEmail: o.contactEmail,
      contactPhone: o.contactPhone,
      proof: o.proof,
      attachments: o.attachments,
      receiptNo: o.receiptNo,
      licenseId: o.licenseId,
      lastError: o.lastError,
      createdAt: o.createdAt,
    }));
    return billingJson({ success: true, orders });
  } catch (err) {
    return billingError(err, "Failed to list subscription orders");
  }
}
