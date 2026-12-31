import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { corsOptionsResponse } from "@/lib/apiHelpers";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { requirePortalClient, portalErrorResponse } from "@/lib/clientPortal/portalRouteHelpers";
import {
  cancelPortalSubmission,
  confirmPortalPod,
  deletePortalDraft,
  getPortalSubmissionDetail,
  submitPortalDraft,
  updatePortalDraft,
} from "@/lib/clientPortal/portalTradeService";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

/** GET /api/portal/orders/[id] — own order detail, lifecycle timeline, thread & linked returns. */
export const GET = withTenantRoute(async function GET(req: NextRequest, context: Ctx) {
  try {
    const auth = await requirePortalClient(req);
    if (!auth.ok) return auth.response;
    const { id } = await context.params;
    const detail = await getPortalSubmissionDetail(auth.ctx, id);
    return NextResponse.json({ success: true, ...detail });
  } catch (err) {
    return portalErrorResponse(err, "تعذر تحميل تفاصيل الطلب");
  }
});

async function handlePatch(req: NextRequest, context: Ctx) {
  try {
    const auth = await requirePortalClient(req);
    if (!auth.ok) return auth.response;
    const { id } = await context.params;
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(body.action || "").trim().toUpperCase();

    if (action === "UPDATE_DRAFT") {
      const result = await updatePortalDraft(auth.ctx, id, {
        fulfillmentPreference: body.fulfillmentPreference ? String(body.fulfillmentPreference) : undefined,
        requestedDeliveryDate:
          body.requestedDeliveryDate !== undefined ? (body.requestedDeliveryDate ? String(body.requestedDeliveryDate) : null) : undefined,
        deliveryAddress: body.deliveryAddress !== undefined ? (body.deliveryAddress ? String(body.deliveryAddress) : null) : undefined,
        pickupLocation: body.pickupLocation ? String(body.pickupLocation) : undefined,
        clientNotes: body.clientNotes !== undefined ? String(body.clientNotes || "") : undefined,
        lines: Array.isArray(body.lines) ? (body.lines as Array<Record<string, unknown>>) : undefined,
      });
      return NextResponse.json({ success: true, message: "✅ تم تحديث المسودة", ...result });
    }
    if (action === "SUBMIT") {
      const result = await submitPortalDraft(auth.ctx, id);
      return NextResponse.json({ success: true, message: "✅ تم إرسال الطلب للمراجعة", ...result });
    }
    if (action === "CANCEL") {
      const result = await cancelPortalSubmission(auth.ctx, id, body.reason ? String(body.reason) : undefined);
      return NextResponse.json({ success: true, message: "تم إلغاء الطلب", ...result });
    }
    if (action === "CONFIRM_POD") {
      const result = await confirmPortalPod(auth.ctx, id, {
        outcome: body.outcome ? String(body.outcome) : undefined,
        notes: body.notes ? String(body.notes) : undefined,
        deliveredLines: Array.isArray(body.deliveredLines)
          ? (body.deliveredLines as Array<Record<string, unknown>>).map((l) => ({
              lineId: String(l.lineId || ""),
              deliveredQty: Number(l.deliveredQty),
            }))
          : undefined,
      });
      return NextResponse.json({ success: true, message: "✅ تم تسجيل تأكيد الاستلام (POD)", ...result });
    }
    return NextResponse.json({ success: false, code: "UNKNOWN_ACTION", error: "إجراء غير معروف على الطلب" }, { status: 400 });
  } catch (err) {
    return portalErrorResponse(err, "تعذر تحديث الطلب");
  }
}

/** PATCH /api/portal/orders/[id] — UPDATE_DRAFT | SUBMIT | CANCEL | CONFIRM_POD */
export const PATCH = withTenantRoute(async function PATCH(req: NextRequest, context: Ctx) {
  return withIdempotency(req, (r) => handlePatch(r, context));
});

/** DELETE /api/portal/orders/[id] — delete own draft only. */
export const DELETE = withTenantRoute(async function DELETE(req: NextRequest, context: Ctx) {
  return withIdempotency(req, async (req) => {
  try {
    const auth = await requirePortalClient(req);
    if (!auth.ok) return auth.response;
    const { id } = await context.params;
    const result = await deletePortalDraft(auth.ctx, id);
    return NextResponse.json({ success: true, message: "تم حذف المسودة", ...result });
  } catch (err) {
    return portalErrorResponse(err, "تعذر حذف المسودة");
  }
  });
});
