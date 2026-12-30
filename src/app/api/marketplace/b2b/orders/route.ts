import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { getActiveTenantSlug } from "@/lib/tenant";
import {
  createB2bMarketplaceOrder,
  listB2bOutgoingOrders,
  type B2bOrderLineInput,
} from "@/lib/marketplace/b2bMarketplaceService";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, {
      moduleId: "procurement",
      action: "view",
    });
    if (!auth.ok) return auth.response;

    const buyerTenantSlug = (getActiveTenantSlug() || "default").trim().toLowerCase();
    const orders = await listB2bOutgoingOrders(buyerTenantSlug);
    return NextResponse.json(
      {
        success: true,
        buyerTenantSlug,
        orders,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    console.error("GET /api/marketplace/b2b/orders error:", err);
    return jsonError("تعذر تحميل أوامر الشراء بين التجار (B2B)", 500);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return withIdempotency(req, async (guardedReq) => {
    try {
      const body = (await guardedReq.json().catch(() => ({}))) as Record<string, unknown>;
      const auth = await authorizeApiAction(body, guardedReq, {
        moduleId: "procurement",
        action: "create",
      });
      if (!auth.ok) return auth.response;

      const buyerTenantSlug = (getActiveTenantSlug() || "default").trim().toLowerCase();
      const sellerTenantSlug = String(body.sellerTenantSlug || body.targetTenantSlug || "")
        .trim()
        .toLowerCase();
      const rawLines = Array.isArray(body.lines)
        ? (body.lines as Array<Record<string, unknown>>)
        : [];
      const lines: B2bOrderLineInput[] = rawLines.map((r) => ({
        itemId: String(r.itemId || r.inventoryItemId || "").trim(),
        boardItemId: r.boardItemId ? String(r.boardItemId).trim() : null,
        unitCode: r.unitCode ? String(r.unitCode).trim() : null,
        quantity: Number(r.quantity ?? r.qty ?? 0),
        notes: r.notes ? String(r.notes).trim() : null,
      }));

      const fulfillmentPreference =
        String(body.fulfillmentPreference || "delivery").trim().toLowerCase() === "branch_pickup"
          ? "branch_pickup"
          : "delivery";

      const receipt = await createB2bMarketplaceOrder({
        buyerTenantSlug,
        sellerTenantSlug,
        actor: {
          userId: auth.actor.userId || "system",
          userName: auth.actor.userDisplay,
          userRole: auth.actor.userRole,
        },
        lines,
        fulfillmentPreference,
        deliveryAddress: body.deliveryAddress ? String(body.deliveryAddress).trim() : null,
        notes: body.notes ? String(body.notes).trim() : null,
      });

      return NextResponse.json(
        {
          success: true,
          message: `✅ تم إنشاء أمر الشراء ${receipt.poNumber} وإرسال الطلب ${receipt.sellerRequestNumber} إلى ${receipt.sellerNameAr}`,
          order: receipt,
        },
        { status: 201 }
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : "تعذر إرسال أمر الشراء B2B";
      return jsonError(msg, 400);
    }
  });
});
