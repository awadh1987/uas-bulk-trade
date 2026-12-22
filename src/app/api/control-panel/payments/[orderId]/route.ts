import { NextRequest } from "next/server";
import { corsOptionsResponse } from "@/lib/apiHelpers";
import { appendControlPanelAudit } from "@/lib/controlPanel/governanceStore";
import { billingError, billingJson } from "@/lib/billing/routeSupport";
import { decideManualPayment, toPublicOrder } from "@/lib/billing/subscriptionService";
import { requireSuperadminRootAuth } from "@/lib/licensing/superadminLicenseService";
import { withIdempotency } from "@/lib/idempotencyGuard";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

/** POST /api/control-panel/payments/[orderId] { decision: "approve" | "reject" } */
export async function POST(req: NextRequest, ctx: { params: Promise<{ orderId: string }> }) {
  return withIdempotency(req, async (idemReq) => {
    try {
      const auth = await requireSuperadminRootAuth(idemReq);
      if (!auth.ok) return auth.response;
      const { orderId } = await ctx.params;
      const body = (await idemReq.json().catch(() => ({}))) as { decision?: unknown };
      const decision = body.decision === "approve" ? "approve" : body.decision === "reject" ? "reject" : null;
      if (!decision) return billingJson({ success: false, error: "decision must be approve or reject" }, 400);

      const order = await decideManualPayment(orderId, decision);
      appendControlPanelAudit({
        actorEmail: auth.actor.email,
        actorRole: auth.actor.role,
        actionType: decision === "approve" ? "PAYMENT_APPROVED" : "PAYMENT_REJECTED",
        targetTenantSlug: order.slug,
        targetEntityType: "LICENSE",
        targetEntityId: order.id,
        details: `${decision} manual payment for order ${order.id} (${order.status})`,
      });
      return billingJson({ success: true, order: toPublicOrder(order) });
    } catch (err) {
      return billingError(err, "Failed to apply payment decision");
    }
  });
}
