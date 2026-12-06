import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import { getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import {
  closePosShiftAndPostZReport,
  listPosShifts,
  openPosShift,
  recordPosShiftTransaction,
} from "@/lib/pos/posShiftEngine";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, { moduleId: "sales", action: "view" });
    if (!auth.ok) return auth.response;

    const shifts = await listPosShifts();
    return NextResponse.json({ shifts });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "POS_SHIFTS_LOAD_FAILED";
    if (msg.startsWith("FEATURE_EXTENSION_DISABLED")) {
      return NextResponse.json({ error: msg, code: "FEATURE_EXTENSION_DISABLED" }, { status: 403 });
    }
    return jsonError(msg, 400);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return withIdempotency(req, async (guardedReq) => {
    try {
      const body = (await guardedReq.json().catch(() => ({}))) as Record<string, unknown>;
      const auth = await authorizeApiAction(body, guardedReq, {
        moduleId: "sales",
        action: "create",
      });
      if (!auth.ok) return auth.response;

      const action = String(body.action || "OPEN").trim().toUpperCase();
      if (action === "TX") {
        const res = await recordPosShiftTransaction({
          shiftId: String(body.shiftId || ""),
          txType: String(body.txType || "SALE").toUpperCase() as
            | "SALE"
            | "RETURN"
            | "CASH_IN"
            | "CASH_OUT",
          paymentMethod: String(body.paymentMethod || "CASH").toUpperCase() as
            | "CASH"
            | "CARD"
            | "WALLET",
          itemId: body.itemId ? String(body.itemId) : null,
          unitId: body.unitId ? String(body.unitId) : null,
          quantity: body.quantity !== undefined ? Number(body.quantity) : 1,
          unitPriceBase: Number(body.unitPriceBase),
          taxRatePct: body.taxRatePct !== undefined ? Number(body.taxRatePct) : 0,
          description: body.description ? String(body.description) : null,
        });
        return NextResponse.json(res, { status: 201 });
      }

      if (action === "CLOSE") {
        const res = await closePosShiftAndPostZReport({
          shiftId: String(body.shiftId || ""),
          countedCashBase: Number(body.countedCashBase),
          cardClearingAccountCode: body.cardClearingAccountCode
            ? String(body.cardClearingAccountCode)
            : undefined,
          notes: body.notes ? String(body.notes) : null,
          closedByUserId: auth.actor.userId,
        });
        return NextResponse.json(res);
      }

      const shift = await openPosShift({
        registerCode: body.registerCode ? String(body.registerCode) : "POS-01",
        warehouseId: String(body.warehouseId || ""),
        treasuryId: String(body.treasuryId || ""),
        projectId: String(body.projectId || ""),
        costCenterId: body.costCenterId ? String(body.costCenterId) : null,
        cashierUserId: auth.actor.userId || "cashier",
        cashierName: String(body.cashierName || auth.actor.userDisplay || "Cashier"),
        openingFloatBase: body.openingFloatBase !== undefined ? Number(body.openingFloatBase) : 0,
        notes: body.notes ? String(body.notes) : null,
        tenantSlug: getActiveTenantSlug(),
      });
      return NextResponse.json({ shift }, { status: 201 });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "POS_SHIFT_OPERATION_FAILED";
      if (msg.startsWith("FEATURE_EXTENSION_DISABLED")) {
        return NextResponse.json({ error: msg, code: "FEATURE_EXTENSION_DISABLED" }, { status: 403 });
      }
      const status = msg.includes("NOT_FOUND")
        ? 404
        : msg.includes("ALREADY_") || msg.includes("NEGATIVE_STOCK")
          ? 409
          : 400;
      return jsonError(msg, status);
    }
  });
});
