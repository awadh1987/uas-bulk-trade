import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { corsOptionsResponse } from "@/lib/apiHelpers";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { requirePortalClient, portalErrorResponse } from "@/lib/clientPortal/portalRouteHelpers";
import {
  RETURN_REASON_LABELS_AR,
  SETTLEMENT_LABELS_AR,
  cancelClientReturnRequest,
  createClientReturnRequest,
  listClientReturnRequests,
} from "@/lib/clientPortal/portalTradeService";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

/** GET /api/portal/returns — own return / billing-deduction requests (+ reason & settlement catalogs). */
export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await requirePortalClient(req);
    if (!auth.ok) return auth.response;
    const sp = new URL(req.url).searchParams;
    const result = await listClientReturnRequests(auth.ctx, { requestId: sp.get("requestId") || null });
    return NextResponse.json({
      success: true,
      ...result,
      reasons: Object.entries(RETURN_REASON_LABELS_AR).map(([code, labelAr]) => ({ code, labelAr })),
      settlements: Object.entries(SETTLEMENT_LABELS_AR).map(([code, labelAr]) => ({ code, labelAr })),
    });
  } catch (err) {
    return portalErrorResponse(err, "تعذر تحميل طلبات الإرجاع");
  }
});

async function handleCreate(req: NextRequest) {
  try {
    const auth = await requirePortalClient(req);
    if (!auth.ok) return auth.response;
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const result = await createClientReturnRequest(auth.ctx, {
      requestId: body.requestId ? String(body.requestId) : "",
      requestKind: body.requestKind ? String(body.requestKind) : undefined,
      settlementPreference: body.settlementPreference ? String(body.settlementPreference) : undefined,
      reasonCode: body.reasonCode ? String(body.reasonCode) : undefined,
      reasonNote: body.reasonNote ? String(body.reasonNote) : undefined,
      requestedAmount: body.requestedAmount !== undefined ? Number(body.requestedAmount) : undefined,
      attachments: body.attachments,
      lines: Array.isArray(body.lines)
        ? (body.lines as Array<Record<string, unknown>>).map((l) => ({
            lineId: l.lineId ? String(l.lineId) : undefined,
            qty: l.qty !== undefined ? Number(l.qty) : undefined,
            components: Array.isArray(l.components)
              ? (l.components as Array<Record<string, unknown>>).map((c) => ({
                  qty: Number(c.qty),
                  multiplierToBase: c.multiplierToBase !== undefined ? Number(c.multiplierToBase) : 1,
                  label: c.label ? String(c.label) : undefined,
                }))
              : undefined,
          }))
        : [],
    });
    return NextResponse.json({ success: true, message: "✅ تم إرسال طلب الإرجاع / الخصم للمراجعة", ...result }, { status: 201 });
  } catch (err) {
    return portalErrorResponse(err, "تعذر إنشاء طلب الإرجاع");
  }
}

/** POST /api/portal/returns — create a return / billing-deduction request linked to a delivered order. */
export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return withIdempotency(req, (r) => handleCreate(r));
});

/** PATCH /api/portal/returns { action: "CANCEL", returnId } — cancel own SUBMITTED request. */
export const PATCH = withTenantRoute(async function PATCH(req: NextRequest) {
  return withIdempotency(req, async (req) => {
  try {
    const auth = await requirePortalClient(req);
    if (!auth.ok) return auth.response;
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    if (String(body.action || "").trim().toUpperCase() !== "CANCEL") {
      return NextResponse.json({ success: false, code: "UNKNOWN_ACTION", error: "إجراء غير معروف" }, { status: 400 });
    }
    const result = await cancelClientReturnRequest(auth.ctx, String(body.returnId || ""));
    return NextResponse.json({ success: true, message: "تم إلغاء طلب الإرجاع", ...result });
  } catch (err) {
    return portalErrorResponse(err, "تعذر إلغاء طلب الإرجاع");
  }
  });
});
