import { NextRequest } from "next/server";
import { corsOptionsResponse } from "@/lib/apiHelpers";
import { listPaymentMethods } from "@/lib/billing/paymentEngines";
import { billingError, billingJson, clientIp, rateLimited } from "@/lib/billing/routeSupport";
import {
  createSubscriptionOrder,
  submitTransferProof,
  SubscriptionError,
  toPublicOrder,
} from "@/lib/billing/subscriptionService";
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
    billingCycles: ["MONTHLY", "ANNUAL"],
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
    const rawAmount = body.payment_amount ?? body.amount;
    const paymentAmount =
      typeof rawAmount === "number" && Number.isFinite(rawAmount) && rawAmount > 0 ? rawAmount : undefined;
    const result = await createSubscriptionOrder({
      idempotencyKey: req.headers.get("idempotency-key") || str(body.idempotencyKey),
      registrationMode: str(body.registration_mode) || str(body.registrationMode) || undefined,
      plan: str(body.plan_tier) || str(body.plan),
      method: str(body.payment_method) || str(body.method),
      currency: str(body.default_currency) || str(body.currency) || undefined,
      billingCycle: str(body.billing_cycle) || str(body.billingCycle) || undefined,
      companyName: str(body.companyName) || str(body.brand_name_ar) || str(body.brand_name_en),
      nameAr: str(body.nameAr) || str(body.brand_name_ar),
      nameEn: str(body.nameEn) || str(body.brand_name_en),
      preferredSlug: str(body.preferredSlug) || str(body.slug),
      contactEmail: str(body.contactEmail) || str(body.email),
      contactPhone: str(body.contactPhone) || str(body.phone),
      adminEmail: str(body.adminEmail) || str(body.email),
      adminName: str(body.adminName) || str(body.owner_name),
      adminPassword: str(body.adminPassword) || str(body.password),
      paymentAmount,
    });
    let current = result.order;
    const transferReference = (
      str(body.payment_reference) ||
      str(body.transfer_reference) ||
      str(body.transferReference)
    ).trim();
    let proofWarning: string | undefined;
    let proofWarningCode: string | undefined;
    if (
      result.created &&
      transferReference &&
      current.method !== "CARD_GATEWAY" &&
      current.method !== "FREE_TRIAL" &&
      current.method !== "ADMIN_OVERRIDE"
    ) {
      // A rejected duplicate or invalid reference must not discard the freshly created order.
      try {
        current = await submitTransferProof(current.id, {
          reference: transferReference,
          payerName: str(body.adminName) || str(body.owner_name),
        });
      } catch (proofErr) {
        proofWarning =
          proofErr instanceof Error ? proofErr.message : "Transfer reference could not be attached";
        proofWarningCode = proofErr instanceof SubscriptionError ? proofErr.code : "PROOF_REJECTED";
      }
    }
    const { getPaymentEngine } = await import("@/lib/billing/paymentEngines");
    const engine = current.method === "FREE_TRIAL" ? null : getPaymentEngine(current.method);
    const init = engine?.init({
      id: current.id,
      amount: current.amount,
      currency: current.currency,
    });
    return billingJson(
      {
        success: true,
        created: result.created,
        registration_mode: current.registrationMode || (current.method === "FREE_TRIAL" ? "trial_30d" : "paid_permanent"),
        plan_tier: current.plan,
        billing_cycle: (current.billingCycle || "ANNUAL") === "MONTHLY" ? "monthly" : "yearly",
        billing_status: current.billingStatus || (current.proof ? "paid_pending_verification" : "active"),
        trial_ends_at: current.trialEndsAt ?? null,
        payment_method: current.paymentMethodRaw || String(current.method || "none").toLowerCase(),
        payment_reference: current.paymentReference ?? current.proof?.reference ?? null,
        default_currency: current.currency,
        order: toPublicOrder(current),
        accessToken: result.accessToken,
        instructionsAr: init?.instructionsAr,
        instructionsEn: init?.instructionsEn,
        ...(proofWarning ? { proofWarning, proofWarningCode } : {}),
      },
      result.created ? 201 : 200
    );
  } catch (err) {
    return billingError(err, "Failed to create subscription order");
  }
}
