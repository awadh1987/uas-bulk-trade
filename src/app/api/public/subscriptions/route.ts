import { NextRequest } from "next/server";
import { corsOptionsResponse } from "@/lib/apiHelpers";
import { listPaymentMethods } from "@/lib/billing/paymentEngines";
import { billingError, billingJson, clientIp, rateLimited } from "@/lib/billing/routeSupport";
import { createSubscriptionOrder, toPublicOrder } from "@/lib/billing/subscriptionService";
import { getPricingConfig } from "@/lib/billing/pricingStore";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

/** GET /api/public/subscriptions — available plans and payment methods. */
export async function GET() {
  const cfg = getPricingConfig();
  return billingJson({
    success: true,
    defaultSector: "COMMERCIAL",
    currencies: ["YER", "USD", "SAR"],
    rates: cfg.rates,
    plans: cfg.plans.filter((p) => p.active),
    methods: listPaymentMethods().filter((m) => m.available),
  });
}

/** POST /api/public/subscriptions — creates (or idempotently replays) a subscription order. */
export async function POST(req: NextRequest) {
  try {
    if (rateLimited(`sub:${clientIp(req)}`, 12, 60 * 60 * 1000)) {
      return billingJson({ success: false, error: "Too many requests", code: "RATE_LIMITED" }, 429);
    }
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === "string" ? v : "");
    const result = await createSubscriptionOrder({
      idempotencyKey: req.headers.get("idempotency-key") || str(body.idempotencyKey),
      plan: str(body.plan),
      method: str(body.method),
      currency: str(body.currency) || undefined,
      companyName: str(body.companyName),
      nameAr: str(body.nameAr),
      nameEn: str(body.nameEn),
      preferredSlug: str(body.preferredSlug),
      contactEmail: str(body.contactEmail),
      contactPhone: str(body.contactPhone),
      adminEmail: str(body.adminEmail),
    });
    const { getPaymentEngine } = await import("@/lib/billing/paymentEngines");
    const engine = getPaymentEngine(result.order.method);
    const init = engine?.init({
      id: result.order.id,
      amount: result.order.amount,
      currency: result.order.currency,
    });
    return billingJson(
      {
        success: true,
        created: result.created,
        order: toPublicOrder(result.order),
        accessToken: result.accessToken,
        instructionsAr: init?.instructionsAr,
        instructionsEn: init?.instructionsEn,
      },
      result.created ? 201 : 200
    );
  } catch (err) {
    return billingError(err, "Failed to create subscription order");
  }
}
