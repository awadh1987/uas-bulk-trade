import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { corsOptionsResponse } from "@/lib/apiHelpers";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { requirePortalClient, portalErrorResponse } from "@/lib/clientPortal/portalRouteHelpers";
import { createPortalSubmission, listPortalSubmissions } from "@/lib/clientPortal/portalTradeService";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

/** GET /api/portal/submissions — the authenticated client's own orders & goods registrations only. */
export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await requirePortalClient(req);
    if (!auth.ok) return auth.response;
    const sp = new URL(req.url).searchParams;
    const result = await listPortalSubmissions(auth.ctx, {
      lifecycle: sp.get("lifecycle") || undefined,
      submissionType: sp.get("submissionType") || undefined,
      search: (sp.get("search") || sp.get("q") || "").trim() || undefined,
      page: Number.parseInt(sp.get("page") || "1", 10) || 1,
      pageSize: Number.parseInt(sp.get("pageSize") || "50", 10) || 50,
    });
    return NextResponse.json({ success: true, tenantSlug: auth.ctx.tenantSlug, ...result });
  } catch (err) {
    return portalErrorResponse(err, "تعذر تحميل الطلبات");
  }
});

async function handleCreate(req: NextRequest) {
  try {
    const auth = await requirePortalClient(req);
    if (!auth.ok) return auth.response;
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const result = await createPortalSubmission(auth.ctx, {
      submissionType: body.submissionType ? String(body.submissionType) : undefined,
      mode: body.mode ? String(body.mode) : "SUBMIT",
      sectorType: body.sectorType ? String(body.sectorType) : undefined,
      fulfillmentPreference: body.fulfillmentPreference ? String(body.fulfillmentPreference) : undefined,
      requestedDeliveryDate: body.requestedDeliveryDate ? String(body.requestedDeliveryDate) : null,
      deliveryAddress: body.deliveryAddress ? String(body.deliveryAddress) : null,
      pickupLocation: body.pickupLocation ? String(body.pickupLocation) : null,
      clientNotes: body.clientNotes ? String(body.clientNotes) : null,
      lines: Array.isArray(body.lines) ? (body.lines as Array<Record<string, unknown>>) : [],
    });
    return NextResponse.json(
      {
        success: true,
        message:
          result.submission.lifecycleStatus === "draft"
            ? "✅ تم حفظ الطلب كمسودة"
            : "✅ تم إرسال طلبك وهو بانتظار المراجعة",
        ...result,
      },
      { status: 201 }
    );
  } catch (err) {
    return portalErrorResponse(err, "تعذر إنشاء الطلب");
  }
}

/** POST /api/portal/submissions — create catalog_order / client_goods_registration (DRAFT or SUBMIT). */
export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return withIdempotency(req, (r) => handleCreate(r));
});
