import { NextRequest } from "next/server";
import { billingError, billingJson } from "@/lib/billing/routeSupport";
import { handleGatewayWebhook, toPublicOrder } from "@/lib/billing/subscriptionService";

export const dynamic = "force-dynamic";

/**
 * POST /api/public/payments/webhook — HMAC-SHA256 signed gateway callback
 * (`x-payment-signature: sha256=<hex>` over the raw body). Idempotent per `eventId`.
 */
export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();
    const result = await handleGatewayWebhook(
      rawBody,
      req.headers.get("x-payment-signature") || req.headers.get("x-signature")
    );
    if (!result.ok) return billingJson({ success: false, error: result.error }, result.status);
    return billingJson({ success: true, duplicate: result.duplicate, order: toPublicOrder(result.order) });
  } catch (err) {
    return billingError(err, "Failed to process payment webhook");
  }
}
