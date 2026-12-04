import { NextRequest } from "next/server";
import { corsOptionsResponse } from "@/lib/apiHelpers";
import { appendControlPanelAudit } from "@/lib/controlPanel/governanceStore";
import { billingJson } from "@/lib/billing/routeSupport";
import {
  getPricingConfig,
  PricingValidationError,
  savePricingConfig,
  summarizePricingChange,
} from "@/lib/billing/pricingStore";
import type { PricingConfig } from "@/lib/billing/subscriptionPlans";
import { requireSuperadminRootAuth } from "@/lib/licensing/superadminLicenseService";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

/** GET /api/control-panel/pricing — current plan prices, rates and payment methods. */
export async function GET(req: NextRequest) {
  const auth = await requireSuperadminRootAuth(req);
  if (!auth.ok) return auth.response;
  return billingJson({ success: true, config: getPricingConfig() });
}

/** PUT /api/control-panel/pricing — validated, audited update (platform super-admin only). */
export async function PUT(req: NextRequest) {
  const auth = await requireSuperadminRootAuth(req);
  if (!auth.ok) return auth.response;
  try {
    const body = (await req.json().catch(() => null)) as { config?: PricingConfig } | null;
    if (!body?.config) return billingJson({ success: false, error: "config is required" }, 400);
    const { previous, next } = savePricingConfig(body.config, auth.actor.email);
    appendControlPanelAudit({
      actorEmail: auth.actor.email,
      actorRole: auth.actor.role,
      actionType: "PRICING_UPDATED",
      targetTenantSlug: null,
      targetEntityType: "LICENSE",
      targetEntityId: "pricing",
      details: summarizePricingChange(previous, next),
    });
    return billingJson({ success: true, config: next });
  } catch (err) {
    if (err instanceof PricingValidationError) {
      return billingJson({ success: false, error: err.message, code: "INVALID_PRICING" }, 400);
    }
    console.error("PUT /api/control-panel/pricing failed");
    return billingJson({ success: false, error: "Failed to save pricing" }, 500);
  }
}
