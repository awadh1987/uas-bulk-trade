import { NextRequest } from "next/server";
import { corsOptionsResponse } from "@/lib/apiHelpers";
import { billingError, billingJson } from "@/lib/billing/routeSupport";
import {
  getSubscriptionOrder,
  toPublicOrder,
  verifyOrderAccessToken,
} from "@/lib/billing/subscriptionService";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

/** GET /api/public/subscriptions/[orderId]?token=... — order status / receipt data. */
export async function GET(req: NextRequest, ctx: { params: Promise<{ orderId: string }> }) {
  try {
    const { orderId } = await ctx.params;
    if (!verifyOrderAccessToken(orderId, req.nextUrl.searchParams.get("token"))) {
      return billingJson({ success: false, error: "Invalid order token" }, 403);
    }
    const order = await getSubscriptionOrder(orderId);
    if (!order) return billingJson({ success: false, error: "Order not found" }, 404);
    return billingJson({ success: true, order: toPublicOrder(order) });
  } catch (err) {
    return billingError(err, "Failed to load order");
  }
}
