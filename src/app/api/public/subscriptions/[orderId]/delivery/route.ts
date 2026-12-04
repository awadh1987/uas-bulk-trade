import { NextRequest, NextResponse } from "next/server";
import { corsOptionsResponse } from "@/lib/apiHelpers";
import { billingError, billingJson, NO_STORE } from "@/lib/billing/routeSupport";
import { getSubscriptionOrder, verifyOrderAccessToken } from "@/lib/billing/subscriptionService";
import { resolveSafeLicenseDownloadFile } from "@/lib/licensing/superadminLicenseService";
import { extractUasKeyToken } from "@/lib/licensing/licenseSchema";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

/**
 * GET /api/public/subscriptions/[orderId]/delivery?token=...&type=uas|txt|key
 * Delivers the signed `.uas`, the `.uaskey.txt` bundle, or the raw `UASKEY-...` token
 * (copy-friendly JSON) once the order is paid and the license is issued.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ orderId: string }> }) {
  try {
    const { orderId } = await ctx.params;
    if (!verifyOrderAccessToken(orderId, req.nextUrl.searchParams.get("token"))) {
      return billingJson({ success: false, error: "Invalid order token" }, 403);
    }
    const order = await getSubscriptionOrder(orderId);
    if (!order) return billingJson({ success: false, error: "Order not found" }, 404);
    if (order.status !== "LICENSE_ISSUED") {
      return billingJson({ success: false, error: "License not issued yet", status: order.status }, 409);
    }
    const type = (req.nextUrl.searchParams.get("type") || "key").toLowerCase();
    if (type === "key") {
      const txt = resolveSafeLicenseDownloadFile(order.slug, "txt");
      if (!txt.ok) return billingJson({ success: false, error: txt.error }, txt.status);
      const uaskey = extractUasKeyToken(txt.content.toString("utf8"));
      return billingJson({
        success: true,
        uaskey,
        receiptNo: order.receiptNo,
        licenseId: order.licenseId,
        workspaceUrl: `https://${order.slug}.trading-ye.online`,
      });
    }
    const file = resolveSafeLicenseDownloadFile(order.slug, type === "txt" ? "txt" : "uas");
    if (!file.ok) return billingJson({ success: false, error: file.error }, file.status);
    return new NextResponse(new Uint8Array(file.content), {
      status: 200,
      headers: {
        ...NO_STORE,
        "Content-Type": file.contentType,
        "Content-Disposition": `attachment; filename="${file.filename}"`,
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (err) {
    return billingError(err, "Failed to deliver license");
  }
}
