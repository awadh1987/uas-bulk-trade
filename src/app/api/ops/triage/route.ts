import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { corsOptionsResponse } from "@/lib/apiHelpers";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { authorizeCore2Action, core2ErrorResponse } from "@/lib/ops/opsRouteHelpers";
import {
  cancelAndReleaseOrder,
  confirmAndReserveOrder,
  listTriageQueue,
  mapOrPromoteSubmissionLine,
  startOrderReview,
} from "@/lib/ops/core2OpsService";
import { postStaffThreadMessage } from "@/lib/clientPortal/portalTradeService";
import { emitWorkspaceWebhookEventBackground } from "@/lib/workspaceWebhooks";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

/** GET /api/ops/triage — commercial client submissions, custom SKU mapping & ATP visibility. */
export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeCore2Action(req, {}, { moduleId: "sales", action: "view" });
    if (!auth.ok) return auth.response;
    const sp = new URL(req.url).searchParams;
    const result = await listTriageQueue({
      tenantSlug: auth.tenantSlug,
      requestId: sp.get("requestId") || null,
      status: sp.get("status") || null,
    });
    return NextResponse.json({ success: true, tenantSlug: auth.tenantSlug, ...result });
  } catch (err) {
    return core2ErrorResponse(err);
  }
});

async function handleMutation(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(body.action || "").trim().toUpperCase();
    const auth = await authorizeCore2Action(req, body, {
      moduleId: "sales",
      action: action === "CONFIRM_ORDER" ? "approve" : "edit",
    });
    if (!auth.ok) return auth.response;

    const requestId = String(body.requestId || "").trim();
    if (!requestId) {
      return NextResponse.json({ success: false, code: "MISSING_REQUEST_ID", error: "معرف الطلب مطلوب" }, { status: 400 });
    }

    if (action === "START_REVIEW") {
      const res = await startOrderReview(auth.actor, requestId);
      return NextResponse.json({ success: true, message: "✅ تم فتح الطلب للمراجعة", ...res });
    }

    if (action === "MAP_OR_PROMOTE_LINE") {
      const mode = String(body.mode || "MAP_EXISTING").toUpperCase() === "PROMOTE_NEW_SKU" ? "PROMOTE_NEW_SKU" : "MAP_EXISTING";
      const res = await mapOrPromoteSubmissionLine(auth.actor, {
        requestId,
        lineId: String(body.lineId || ""),
        mode,
        itemId: body.itemId ? String(body.itemId) : undefined,
        variantId: body.variantId ? String(body.variantId) : null,
        unitCode: body.unitCode ? String(body.unitCode) : null,
        saleMode: body.saleMode ? String(body.saleMode) : null,
        unitPrice: body.unitPrice !== undefined ? Number(body.unitPrice) : undefined,
        sku: body.sku ? String(body.sku) : undefined,
        nameAr: body.nameAr ? String(body.nameAr) : undefined,
        nameEn: body.nameEn ? String(body.nameEn) : undefined,
        customCategoryName: body.customCategoryName ? String(body.customCategoryName) : undefined,
        customBaseUnitName: body.customBaseUnitName ? String(body.customBaseUnitName) : undefined,
        purchasePrice: body.purchasePrice !== undefined ? Number(body.purchasePrice) : undefined,
        wholesalePrice: body.wholesalePrice !== undefined ? Number(body.wholesalePrice) : undefined,
        retailPrice: body.retailPrice !== undefined ? Number(body.retailPrice) : undefined,
        multiplierToBase: body.multiplierToBase !== undefined ? Number(body.multiplierToBase) : undefined,
        unitLabel: body.unitLabel ? String(body.unitLabel) : undefined,
      });
      return NextResponse.json({ success: true, message: "✅ تم ربط/ترقية الصنف بنجاح", ...res });
    }

    if (action === "SEND_OFFER") {
      const offerRaw = body.offer && typeof body.offer === "object" ? (body.offer as Record<string, unknown>) : null;
      const res = await postStaffThreadMessage({
        tenantSlug: auth.tenantSlug,
        actor: { userId: auth.actor.userId, userDisplay: auth.actor.userDisplay },
        requestId,
        body: body.body !== undefined ? String(body.body) : "",
        offer: offerRaw
          ? {
              note: offerRaw.note ? String(offerRaw.note) : undefined,
              lines: Array.isArray(offerRaw.lines)
                ? (offerRaw.lines as Array<Record<string, unknown>>).map((l) => ({
                    lineId: String(l.lineId || ""),
                    ...(l.proposedUnitPrice !== undefined ? { proposedUnitPrice: Number(l.proposedUnitPrice) } : {}),
                    ...(l.proposedQty !== undefined ? { proposedQty: Number(l.proposedQty) } : {}),
                  }))
                : [],
            }
          : null,
      });
      const { message: threadMessage, ...rest } = res;
      return NextResponse.json(
        { success: true, message: "✅ تم إرسال العرض للعميل", threadMessage, ...rest },
        { status: 201 }
      );
    }

    if (action === "CONFIRM_ORDER") {
      const res = await confirmAndReserveOrder(auth.actor, {
        requestId,
        warehouseId: body.warehouseId ? String(body.warehouseId) : null,
        staffNotes: body.staffNotes !== undefined ? String(body.staffNotes) : undefined,
        creditPaidPlanned: body.creditPaidPlanned !== undefined ? Number(body.creditPaidPlanned) : undefined,
        overrideCreditLimit: Boolean(body.overrideCreditLimit),
        lines: Array.isArray(body.lines)
          ? (body.lines as Array<Record<string, unknown>>).map((l) => ({
              lineId: String(l.lineId || ""),
              ...(l.confirmedQty !== undefined ? { confirmedQty: Number(l.confirmedQty) } : {}),
              ...(l.unitPrice !== undefined ? { unitPrice: Number(l.unitPrice) } : {}),
              ...(l.saleMode !== undefined ? { saleMode: String(l.saleMode) } : {}),
              ...(l.warehouseId !== undefined ? { warehouseId: String(l.warehouseId) } : {}),
            }))
          : undefined,
      });
      emitWorkspaceWebhookEventBackground({
        workspaceSlug: auth.tenantSlug,
        eventType: "order.approved",
        data: {
          requestId,
          outboundOrderId: (res as Record<string, unknown>).outboundOrderId ?? null,
          status: "CONFIRMED",
        },
      });
      return NextResponse.json({ success: true, message: "✅ تم اعتماد الطلب وحجز المخزون وإنشاء أمر التجهيز", ...res });
    }

    if (action === "CANCEL_ORDER") {
      const res = await cancelAndReleaseOrder(auth.actor, requestId, body.reason ? String(body.reason) : undefined);
      return NextResponse.json({ success: true, message: "تم إلغاء الطلب وفك الحجز المخزني", ...res });
    }

    return NextResponse.json({ success: false, code: "UNKNOWN_ACTION", error: "إجراء غير معروف في فرز الطلبات" }, { status: 400 });
  } catch (err) {
    return core2ErrorResponse(err);
  }
}

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return withIdempotency(req, (r) => handleMutation(r));
});

export const PATCH = withTenantRoute(async function PATCH(req: NextRequest) {
  return withIdempotency(req, (r) => handleMutation(r));
});
