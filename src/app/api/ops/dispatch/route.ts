import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { corsOptionsResponse } from "@/lib/apiHelpers";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { authorizeCore2Action, core2ErrorResponse } from "@/lib/ops/opsRouteHelpers";
import {
  createDispatchTrip,
  listDispatchTrips,
  recordTripDeliveryAndPostAccounting,
  startTripTransit,
} from "@/lib/ops/core2OpsService";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

/** GET /api/ops/dispatch — dispatch trips, printable manifests & ready staged orders. */
export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeCore2Action(req, {}, { moduleId: "commercial", action: "view" });
    if (!auth.ok) return auth.response;
    const sp = new URL(req.url).searchParams;
    const result = await listDispatchTrips({
      tenantSlug: auth.tenantSlug,
      status: sp.get("status") || null,
      tripId: sp.get("tripId") || null,
    });
    return NextResponse.json({ success: true, tenantSlug: auth.tenantSlug, ...result });
  } catch (err) {
    return core2ErrorResponse(err);
  }
});

async function handleMutation(req: NextRequest, method: "POST" | "PATCH") {
  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(body.action || (method === "POST" ? "CREATE_TRIP" : "")).trim().toUpperCase();
    const auth = await authorizeCore2Action(req, body, {
      moduleId: "commercial",
      action: action === "CREATE_TRIP" ? "create" : "edit",
    });
    if (!auth.ok) return auth.response;

    if (action === "CREATE_TRIP") {
      const res = await createDispatchTrip(auth.actor, {
        outboundOrderIds: Array.isArray(body.outboundOrderIds) ? body.outboundOrderIds.map(String) : [],
        driverName: String(body.driverName || ""),
        driverPhone: body.driverPhone ? String(body.driverPhone) : undefined,
        vehicleInfo: String(body.vehicleInfo || ""),
        plateNumber: body.plateNumber ? String(body.plateNumber) : undefined,
        warehouseId: body.warehouseId ? String(body.warehouseId) : null,
        routeNotes: body.routeNotes ? String(body.routeNotes) : undefined,
      });
      return NextResponse.json({ success: true, message: "✅ تم تخطيط رحلة التوزيع وإصدار بيان الشحن", ...res }, { status: 201 });
    }

    const tripId = String(body.tripId || "").trim();
    if (!tripId) {
      return NextResponse.json({ success: false, code: "MISSING_TRIP_ID", error: "معرف الرحلة مطلوب" }, { status: 400 });
    }

    if (action === "START_TRANSIT") {
      const res = await startTripTransit(auth.actor, tripId);
      return NextResponse.json({ success: true, message: "✅ تم انطلاق الرحلة وتحديث حالة الطلبات", ...res });
    }

    if (action === "RECORD_DELIVERY") {
      const rawDeliv = Array.isArray(body.deliveries) ? (body.deliveries as Array<Record<string, unknown>>) : undefined;
      const res = await recordTripDeliveryAndPostAccounting(auth.actor, {
        tripId,
        postingDate: body.postingDate ? String(body.postingDate) : undefined,
        deliveries: rawDeliv?.map((d) => ({
          outboundOrderId: String(d.outboundOrderId || ""),
          podNotes: d.podNotes ? String(d.podNotes) : undefined,
          clientSignedPod: Boolean(d.clientSignedPod),
          settlementMode: d.settlementMode ? (String(d.settlementMode).toUpperCase() === "CASH_TREASURY" ? "CASH_TREASURY" : "CREDIT_AR") : undefined,
          treasuryId: d.treasuryId ? String(d.treasuryId) : undefined,
          deliveredLines: Array.isArray(d.deliveredLines)
            ? (d.deliveredLines as Array<Record<string, unknown>>).map((l) => ({
                requestLineId: String(l.requestLineId || ""),
                deliveredBaseQty: Number(l.deliveredBaseQty),
              }))
            : undefined,
        })),
      });
      return NextResponse.json({ success: true, message: "✅ تم إثبات التسليم وترحيل الفواتير وتكلفة المبيعات", ...res });
    }

    return NextResponse.json({ success: false, code: "UNKNOWN_ACTION", error: "إجراء غير معروف في التوصيل" }, { status: 400 });
  } catch (err) {
    return core2ErrorResponse(err);
  }
}

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return withIdempotency(req, (r) => handleMutation(r, "POST"));
});

export const PATCH = withTenantRoute(async function PATCH(req: NextRequest) {
  return withIdempotency(req, (r) => handleMutation(r, "PATCH"));
});
