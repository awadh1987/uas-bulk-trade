import { NextRequest } from "next/server";
import { corsOptionsResponse } from "@/lib/apiHelpers";
import { billingJson } from "@/lib/billing/routeSupport";
import { getSubscriptionOrder } from "@/lib/billing/subscriptionService";
import { getAttachment } from "@/lib/attachments/paymentAttachmentStore";
import { attachmentResponse } from "@/lib/attachments/uploadHelpers";
import { requireSuperadminRootAuth } from "@/lib/licensing/superadminLicenseService";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

/** GET — platform super-admin reviews a subscription payment proof file. */
export async function GET(req: NextRequest, ctx: { params: Promise<{ orderId: string; id: string }> }) {
  const auth = await requireSuperadminRootAuth(req);
  if (!auth.ok) return auth.response;
  const { orderId, id } = await ctx.params;
  const order = await getSubscriptionOrder(orderId);
  if (!order || !order.attachments?.some((a) => a.id === id)) {
    return billingJson({ success: false, error: "Attachment not found" }, 404);
  }
  const found = getAttachment(id, "SUBSCRIPTION_PROOF", "platform");
  if (!found) return billingJson({ success: false, error: "Attachment not found" }, 404);
  return attachmentResponse(found.buffer, found.meta);
}
