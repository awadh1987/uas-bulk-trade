import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import {
  evaluateAndPostInventoryNrv,
  listIfrs9AndIas2Summaries,
} from "@/lib/accounting/ifrs9AndIas2ValuationEngine";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, { moduleId: "inventory", action: "view" });
    if (!auth.ok) return auth.response;

    const summaries = await listIfrs9AndIas2Summaries();
    return NextResponse.json({ valuations: summaries.nrvValuations });
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : "FAILED_TO_LIST_NRV", 400);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return withIdempotency(req, async (guardedReq) => {
    try {
      const body = (await guardedReq.json()) as Record<string, unknown>;
      const auth = await authorizeApiAction(body, guardedReq, {
        moduleId: "inventory",
        action: "post",
      });
      if (!auth.ok) return auth.response;

      const itemId = String(body.itemId || "").trim();
      const warehouseId = String(body.warehouseId || "").trim();
      if (!itemId || !warehouseId) return jsonError("ITEM_ID_AND_WAREHOUSE_ID_REQUIRED", 400);

      const valuation = await evaluateAndPostInventoryNrv({
        itemId,
        warehouseId,
        nrvPerUnitBase: Number(body.nrvPerUnitBase),
        asOfDate: body.asOfDate ? String(body.asOfDate) : undefined,
        notes: body.notes ? String(body.notes) : null,
        createdById: auth.actor.userId,
        tenantSlug: getActiveTenantSlug(),
      });

      return NextResponse.json({ valuation }, { status: 201 });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "NRV_VALUATION_FAILED";
      return jsonError(msg, msg.includes("NOT_FOUND") ? 404 : 400);
    }
  });
});
