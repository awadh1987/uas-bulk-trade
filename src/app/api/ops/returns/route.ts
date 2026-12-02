import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { corsOptionsResponse } from "@/lib/apiHelpers";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { authorizeCore2Action, core2ErrorResponse } from "@/lib/ops/opsRouteHelpers";
import {
  approveAndSettleReturnRequest,
  listOpsReturns,
  triageOrInspectReturnRequest,
} from "@/lib/ops/core2OpsService";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

/** GET /api/ops/returns — Core 2 RMA QC, stock restock/scrap & billing/cash/replacement settlements. */
export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeCore2Action(req, {}, { moduleId: "sales", action: "view" });
    if (!auth.ok) return auth.response;
    const sp = new URL(req.url).searchParams;
    const result = await listOpsReturns({
      tenantSlug: auth.tenantSlug,
      status: sp.get("status") || null,
      requestKind: sp.get("requestKind") || null,
      returnId: sp.get("returnId") || null,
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
      action: action === "APPROVE_AND_SETTLE" ? "approve" : "edit",
    });
    if (!auth.ok) return auth.response;

    const returnId = String(body.returnId || "").trim();
    if (!returnId) {
      return NextResponse.json({ success: false, code: "MISSING_RETURN_ID", error: "معرف طلب الإرجاع مطلوب" }, { status: 400 });
    }

    if (action === "START_REVIEW" || action === "INSPECT_QC" || action === "REJECT") {
      const res = await triageOrInspectReturnRequest(auth.actor, {
        returnId,
        action,
        warehouseId: body.warehouseId ? String(body.warehouseId) : null,
        qcNotes: body.qcNotes ? String(body.qcNotes) : undefined,
        staffNotes: body.staffNotes ? String(body.staffNotes) : undefined,
        qcLines: Array.isArray(body.qcLines)
          ? (body.qcLines as Array<Record<string, unknown>>).map((q) => ({
            requestLineId: String(q.requestLineId || ""),
            restockBaseQty: Number(q.restockBaseQty ?? 0),
            scrapBaseQty: Number(q.scrapBaseQty ?? 0),
          }))
          : undefined,
      });
      return NextResponse.json({ success: true, message: "✅ تم تحديث فحص ومراجعة طلب الإرجاع", ...res });
    }

    if (action === "APPROVE_AND_SETTLE") {
      const res = await approveAndSettleReturnRequest(auth.actor, {
        returnId,
        warehouseId: body.warehouseId ? String(body.warehouseId) : null,
        settlementPreference: body.settlementPreference ? String(body.settlementPreference) : undefined,
        approvedAmount: body.approvedAmount !== undefined ? Number(body.approvedAmount) : undefined,
        treasuryId: body.treasuryId ? String(body.treasuryId) : null,
        taxCodeId: body.taxCodeId ? String(body.taxCodeId) : null,
        whtCodeId: body.whtCodeId ? String(body.whtCodeId) : null,
        taxInclusive: Boolean(body.taxInclusive),
        originalInvoiceId: body.originalInvoiceId ? String(body.originalInvoiceId) : null,
        allocations: Array.isArray(body.allocations)
          ? (body.allocations as Array<Record<string, unknown>>)
            .filter((a) => a.invoiceId && Number(a.amount) > 0)
            .map((a) => ({ invoiceId: String(a.invoiceId), amount: Number(a.amount) }))
          : undefined,
        skipApprovalCheck: Boolean(body.skipApprovalCheck) && auth.actor.userRole === "SUPER_ADMIN",
        staffNotes: body.staffNotes ? String(body.staffNotes) : undefined,
        qcNotes: body.qcNotes ? String(body.qcNotes) : undefined,
        postingDate: body.postingDate ? String(body.postingDate) : undefined,
        qcLines: Array.isArray(body.qcLines)
          ? (body.qcLines as Array<Record<string, unknown>>).map((q) => ({
            requestLineId: String(q.requestLineId || ""),
            restockBaseQty: Number(q.restockBaseQty ?? 0),
            scrapBaseQty: Number(q.scrapBaseQty ?? 0),
          }))
          : undefined,
      });
      return NextResponse.json({
        success: true,
        message: (res as { requiresApproval?: boolean }).requiresApproval
          ? "⏳ تم تعليق تسوية المرتجع لحين اعتماد المراجع المالي"
          : "✅ تم اعتماد المرتجع وإتمام التسوية المحاسبية والمخزنية",
        ...res,
      });
    }

    return NextResponse.json({ success: false, code: "UNKNOWN_ACTION", error: "إجراء غير معروف على المرتجع" }, { status: 400 });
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
