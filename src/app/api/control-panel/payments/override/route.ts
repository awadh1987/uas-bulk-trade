import { NextRequest } from "next/server";
import { corsOptionsResponse } from "@/lib/apiHelpers";
import { billingError, billingJson } from "@/lib/billing/routeSupport";
import { registerTenantWithoutPayment } from "@/lib/billing/registrationOverride";
import { toPublicOrder } from "@/lib/billing/subscriptionService";
import { requireSuperadminRootAuth } from "@/lib/licensing/superadminLicenseService";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

/** POST /api/control-panel/payments/override — approve/register a tenant without payment. */
export async function POST(req: NextRequest) {
  try {
    const auth = await requireSuperadminRootAuth(req);
    if (!auth.ok) return auth.response;
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === "string" ? v : "");
    const result = await registerTenantWithoutPayment(
      {
        idempotencyKey: req.headers.get("idempotency-key") || str(body.idempotencyKey),
        plan: str(body.plan),
        companyName: str(body.companyName),
        nameAr: str(body.nameAr),
        nameEn: str(body.nameEn),
        preferredSlug: str(body.preferredSlug),
        adminEmail: str(body.adminEmail),
        reason: str(body.reason),
        validityDays: body.validityDays as number | undefined,
        users: body.users as number | undefined,
        branches: body.branches as number | undefined,
      },
      { email: auth.actor.email, role: auth.actor.role }
    );
    return billingJson(
      { success: true, created: result.created, order: toPublicOrder(result.order) },
      result.created ? 201 : 200
    );
  } catch (err) {
    return billingError(err, "Failed to register tenant without payment");
  }
}
