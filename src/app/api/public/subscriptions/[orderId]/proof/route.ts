import { NextRequest } from "next/server";
import { corsOptionsResponse } from "@/lib/apiHelpers";
import { billingError, billingJson, clientIp, rateLimited } from "@/lib/billing/routeSupport";
import {
  submitTransferProof,
  toPublicOrder,
  verifyOrderAccessToken,
} from "@/lib/billing/subscriptionService";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

/** POST /api/public/subscriptions/[orderId]/proof — bank/wallet transfer proof submission. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ orderId: string }> }) {
  try {
    const { orderId } = await ctx.params;
    if (rateLimited(`proof:${clientIp(req)}`, 20, 60 * 60 * 1000)) {
      return billingJson({ success: false, error: "Too many requests", code: "RATE_LIMITED" }, 429);
    }
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    if (!verifyOrderAccessToken(orderId, body.token)) {
      return billingJson({ success: false, error: "Invalid order token" }, 403);
    }
    const str = (v: unknown) => (typeof v === "string" ? v : "");
    const order = await submitTransferProof(orderId, {
      reference: str(body.reference),
      payerName: str(body.payerName),
      note: str(body.note),
    });
    return billingJson({ success: true, order: toPublicOrder(order) });
  } catch (err) {
    return billingError(err, "Failed to submit transfer proof");
  }
}
