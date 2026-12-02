import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { corsOptionsResponse } from "@/lib/apiHelpers";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { authorizeCore2Action, core2ErrorResponse } from "@/lib/ops/opsRouteHelpers";
import {
  createOutboundOrderForRequest,
  listOutboundQueue,
  packAndStageOutbound,
  splitBulkToPartialForOutbound,
  startOutboundPicking,
} from "@/lib/ops/core2OpsService";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

/** GET /api/ops/outbound — warehouse pick/pack/split queue (`pending_pick` -> `picking` -> `packed_staged`). */
export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeCore2Action(req, {}, { moduleId: "inventory", action: "view" });
    if (!auth.ok) return auth.response;
    const sp = new URL(req.url).searchParams;
    const result = await listOutboundQueue({
      tenantSlug: auth.tenantSlug,
      status: sp.get("status") || null,
      outboundId: sp.get("outboundId") || null,
    });
    return NextResponse.json({ success: true, tenantSlug: auth.tenantSlug, ...result });
  } catch (err) {
    return core2ErrorResponse(err);
  }
});

async function handleMutation(req: NextRequest, method: "POST" | "PATCH") {
  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(body.action || (method === "POST" ? "CREATE_OUTBOUND" : "")).trim().toUpperCase();
    const auth = await authorizeCore2Action(req, body, {
      moduleId: "inventory",
      action: action === "CREATE_OUTBOUND" ? "create" : "edit",
    });
    if (!auth.ok) return auth.response;

    if (action === "CREATE_OUTBOUND") {
      const res = await createOutboundOrderForRequest(auth.actor, String(body.requestId || ""));
      return NextResponse.json({ success: true, message: "✅ تم تجهيز أمر السحب", ...res }, { status: 201 });
    }

    const outboundId = String(body.outboundId || "").trim();
    if (!outboundId) {
      return NextResponse.json({ success: false, code: "MISSING_OUTBOUND_ID", error: "معرف أمر التجهيز مطلوب" }, { status: 400 });
    }

    if (action === "START_PICKING") {
      const res = await startOutboundPicking(auth.actor, outboundId);
      return NextResponse.json({ success: true, message: "✅ تم بدء سحب البضاعة في المستودع", ...res });
    }

    if (action === "SPLIT_BULK_UNIT") {
      const res = await splitBulkToPartialForOutbound(auth.actor, {
        outboundId,
        itemId: String(body.itemId || ""),
        bulkQty: Number(body.bulkQty ?? 0),
        multiplierToBase: Number(body.multiplierToBase ?? 1),
        bulkUnitCode: body.bulkUnitCode ? String(body.bulkUnitCode) : undefined,
        note: body.note ? String(body.note) : undefined,
      });
      return NextResponse.json({ success: true, message: "✅ تم توثيق تجزئة وحدة الجملة إلى تجزئة", ...res });
    }

    if (action === "PACK_AND_STAGE") {
      const res = await packAndStageOutbound(auth.actor, {
        outboundId,
        shortPickReason: body.shortPickReason ? String(body.shortPickReason) : undefined,
        notes: body.notes ? String(body.notes) : undefined,
        lines: Array.isArray(body.lines)
          ? (body.lines as Array<Record<string, unknown>>).map((l) => ({
              requestLineId: String(l.requestLineId || ""),
              ...(l.pickedBaseQty !== undefined ? { pickedBaseQty: Number(l.pickedBaseQty) } : {}),
              ...(l.variantVerified !== undefined ? { variantVerified: Boolean(l.variantVerified) } : {}),
              ...(l.splitPerformed !== undefined ? { splitPerformed: Boolean(l.splitPerformed) } : {}),
            }))
          : undefined,
      });
      return NextResponse.json({ success: true, message: "✅ تم تغليف الشحنة ونقلها إلى التجهيز للصرف", ...res });
    }

    return NextResponse.json({ success: false, code: "UNKNOWN_ACTION", error: "إجراء غير معروف في عمليات الصادر" }, { status: 400 });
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
