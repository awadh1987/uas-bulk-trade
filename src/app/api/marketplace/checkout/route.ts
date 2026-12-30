import { NextRequest, NextResponse } from "next/server";
import { jsonError } from "@/lib/apiHelpers";
import { withIdempotency } from "@/lib/idempotencyGuard";
import {
  executeMarketplaceSplitCheckout,
  resolveAuthenticatedMarketplaceBuyer,
  type MarketplaceSplitCartLineInput,
} from "@/lib/marketplace/marketplaceClientService";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  return withIdempotency(req, async (guardedReq) => {
    try {
      const auth = await resolveAuthenticatedMarketplaceBuyer(guardedReq);
      if (!auth.ok) {
        return jsonError(auth.error, auth.status);
      }

      const body = (await guardedReq.json().catch(() => ({}))) as Record<string, unknown>;
      const rawLines = Array.isArray(body.lines) ? (body.lines as Array<Record<string, unknown>>) : [];
      const lines: MarketplaceSplitCartLineInput[] = rawLines.map((r) => ({
        tenantSlug: String(r.tenantSlug || "").trim().toLowerCase(),
        itemId: String(r.itemId || r.inventoryItemId || "").trim(),
        boardItemId: r.boardItemId ? String(r.boardItemId).trim() : null,
        unitCode: r.unitCode ? String(r.unitCode).trim() : null,
        quantity: Number(r.quantity ?? r.qty ?? 0),
        notes: r.notes ? String(r.notes).trim() : null,
      }));

      const fulfillmentPreference =
        String(body.fulfillmentPreference || "branch_pickup").trim().toLowerCase() === "delivery"
          ? "delivery"
          : "branch_pickup";

      const receipt = await executeMarketplaceSplitCheckout({
        identity: auth.identity,
        lines,
        fulfillmentPreference,
        deliveryAddress: body.deliveryAddress ? String(body.deliveryAddress).trim() : null,
        pickupLocation: body.pickupLocation ? String(body.pickupLocation).trim() : null,
        clientNotes: body.clientNotes ? String(body.clientNotes).trim() : null,
      });

      return NextResponse.json(
        {
          success: true,
          message: `✅ تم تقسيم وإرسال ${receipt.orderCount} طلب بنجاح إلى التجار`,
          ...receipt,
        },
        { status: 201 }
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : "تعذر إتمام عملية الشراء";
      const status = msg.includes("غير مفعل") ? 403 : 400;
      return jsonError(msg, status);
    }
  });
}
