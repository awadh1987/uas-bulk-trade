import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { corsOptionsResponse } from "@/lib/apiHelpers";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { authorizeCore2Action, core2ErrorResponse } from "@/lib/ops/opsRouteHelpers";
import {
  createCommercialVendor,
  createInboundPurchaseOrder,
  createInboundVendorBillOrPayment,
  listInboundWorkspace,
  postGoodsReceipt,
  transitionPoWorkflow,
} from "@/lib/ops/core2OpsService";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

/** GET /api/ops/inbound — commercial vendors, POs (`po_draft`..`grn_posted`) & GRN history. */
export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeCore2Action(req, {}, { moduleId: "procurement", action: "view" });
    if (!auth.ok) return auth.response;
    const sp = new URL(req.url).searchParams;
    const result = await listInboundWorkspace({
      tenantSlug: auth.tenantSlug,
      poId: sp.get("poId") || null,
    });
    return NextResponse.json({ success: true, tenantSlug: auth.tenantSlug, ...result });
  } catch (err) {
    return core2ErrorResponse(err);
  }
});

async function handleMutation(req: NextRequest, method: "POST" | "PATCH") {
  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(body.action || "").trim().toUpperCase();
    const auth = await authorizeCore2Action(req, body, {
      moduleId: "procurement",
      action: method === "POST" ? "create" : "edit",
      dateChanged: Boolean(body.postingDate || body.date),
    } as { moduleId: "procurement"; action: "create" | "edit" });
    if (!auth.ok) return auth.response;

    if (action === "CREATE_VENDOR") {
      const res = await createCommercialVendor(auth.actor, {
        nameAr: String(body.nameAr || ""),
        nameEn: body.nameEn ? String(body.nameEn) : undefined,
        phone: body.phone ? String(body.phone) : undefined,
        email: body.email ? String(body.email) : undefined,
        address: body.address ? String(body.address) : undefined,
      });
      return NextResponse.json({ success: true, message: "✅ تم تسجيل المورد بنجاح", ...res }, { status: 201 });
    }

    if (action === "CREATE_PO") {
      const rawItems = Array.isArray(body.items) ? (body.items as Array<Record<string, unknown>>) : [];
      const res = await createInboundPurchaseOrder(auth.actor, {
        vendorId: String(body.vendorId || ""),
        warehouseId: body.warehouseId ? String(body.warehouseId) : null,
        expectedDate: body.expectedDate ? String(body.expectedDate) : null,
        currency: body.currency ? String(body.currency) : undefined,
        notes: body.notes ? String(body.notes) : undefined,
        sendImmediately: Boolean(body.sendImmediately),
        items: rawItems.map((it) => ({
          itemId: it.itemId ? String(it.itemId) : null,
          variantId: it.variantId ? String(it.variantId) : null,
          description: it.description ? String(it.description) : undefined,
          unit: it.unit ? String(it.unit) : undefined,
          unitCode: it.unitCode ? String(it.unitCode) : null,
          multiplierToBase: it.multiplierToBase !== undefined ? Number(it.multiplierToBase) : undefined,
          quantity: Number(it.quantity ?? 0),
          unitPrice: Number(it.unitPrice ?? 0),
        })),
      });
      return NextResponse.json({ success: true, message: "✅ تم إنشاء أمر الشراء بنجاح", ...res }, { status: 201 });
    }

    if (action === "SEND_PO" || action === "START_GRN_RECEIVING") {
      const res = await transitionPoWorkflow(auth.actor, {
        purchaseOrderId: String(body.purchaseOrderId || ""),
        action,
        warehouseId: body.warehouseId ? String(body.warehouseId) : null,
        warehouseNotes: body.warehouseNotes ? String(body.warehouseNotes) : undefined,
      });
      return NextResponse.json({
        success: true,
        message: action === "SEND_PO" ? "✅ تم إرسال أمر الشراء للمورد" : "✅ تم فتح سند الاستلام قيد الفحص",
        ...res,
      });
    }

    if (action === "CREATE_GRN" && !body.postImmediately) {
      const res = await transitionPoWorkflow(auth.actor, {
        purchaseOrderId: String(body.purchaseOrderId || ""),
        action: "START_GRN_RECEIVING",
        warehouseId: body.warehouseId ? String(body.warehouseId) : null,
        warehouseNotes: body.warehouseNotes ? String(body.warehouseNotes) : undefined,
      });
      return NextResponse.json({ success: true, message: "✅ تم إنشاء مسودة استلام مخزني (GRN)", ...res }, { status: 201 });
    }

    if (action === "POST_GRN" || (action === "CREATE_GRN" && body.postImmediately)) {
      const rawItems = Array.isArray(body.items) ? (body.items as Array<Record<string, unknown>>) : undefined;
      const res = await postGoodsReceipt(auth.actor, {
        purchaseOrderId: String(body.purchaseOrderId || ""),
        grnId: body.grnId ? String(body.grnId) : null,
        warehouseId: body.warehouseId ? String(body.warehouseId) : null,
        qualityStatus: body.qualityStatus ? String(body.qualityStatus) : undefined,
        warehouseNotes: body.warehouseNotes ? String(body.warehouseNotes) : undefined,
        postingDate: body.postingDate ? String(body.postingDate) : undefined,
        autoPostBill: Boolean(body.autoPostBill),
        deliveryNoteRef: body.deliveryNoteRef ? String(body.deliveryNoteRef) : null,
        shipmentRef: body.shipmentRef ? String(body.shipmentRef) : null,
        grossWeightKg: body.grossWeightKg !== undefined && body.grossWeightKg !== "" ? Number(body.grossWeightKg) : null,
        volumeCbm: body.volumeCbm !== undefined && body.volumeCbm !== "" ? Number(body.volumeCbm) : null,
        palletCount: body.palletCount !== undefined && body.palletCount !== "" ? Number(body.palletCount) : null,
        cartonCount: body.cartonCount !== undefined && body.cartonCount !== "" ? Number(body.cartonCount) : null,
        whZone: body.whZone ? String(body.whZone) : null,
        zoneLocation: body.zoneLocation ? String(body.zoneLocation) : null,
        zoneBin: body.zoneBin ? String(body.zoneBin) : null,
        items: rawItems?.map((it) => ({
          poItemId: it.poItemId ? String(it.poItemId) : undefined,
          itemId: it.itemId ? String(it.itemId) : null,
          variantId: it.variantId ? String(it.variantId) : null,
          quantity: it.quantity !== undefined ? Number(it.quantity) : undefined,
          unitCost: it.unitCost !== undefined ? Number(it.unitCost) : undefined,
          multiplierToBase: it.multiplierToBase !== undefined ? Number(it.multiplierToBase) : undefined,
          batchCode: it.batchCode ? String(it.batchCode) : null,
          supplierBatchCode: it.supplierBatchCode ? String(it.supplierBatchCode) : null,
          manufacturedAt: it.manufacturedAt ? String(it.manufacturedAt) : null,
          expiresAt: it.expiresAt ? String(it.expiresAt) : null,
          whZone: it.whZone ? String(it.whZone) : null,
          zoneLocation: it.zoneLocation ? String(it.zoneLocation) : null,
          zoneBin: it.zoneBin ? String(it.zoneBin) : null,
        })),
      });
      if (rawItems) {
        for (const it of rawItems) {
          const itemId = it.itemId ? String(it.itemId).trim() : "";
          const imageUrl = typeof it.imageUrl === "string" ? it.imageUrl.trim() : "";
          if (itemId && imageUrl) {
            await prisma.inventoryItem.updateMany({
              where: { id: itemId, tenantSlug: auth.tenantSlug },
              data: { imageUrl },
            });
            await prisma.portalCatalogBoardItem.updateMany({
              where: { inventoryItemId: itemId },
              data: { imageUrl },
            });
          }
        }
      }
      return NextResponse.json({ success: true, message: "✅ تم ترحيل سند الاستلام وزيادة أرصدة المستودع", ...res }, { status: 201 });
    }

    if (action === "POST_VENDOR_BILL") {
      const res = await createInboundVendorBillOrPayment(auth.actor, {
        mode: "BILL",
        vendorId: String(body.vendorId || ""),
        purchaseOrderId: body.purchaseOrderId ? String(body.purchaseOrderId) : null,
        amount: body.amount !== undefined ? Number(body.amount) : undefined,
        notes: body.notes ? String(body.notes) : undefined,
        date: body.date ? String(body.date) : undefined,
      });
      return NextResponse.json({ success: true, message: "✅ تم ترحيل فاتورة المورد ومطابقة وسيط الاستلام", ...res }, { status: 201 });
    }

    if (action === "POST_VENDOR_PAYMENT") {
      const res = await createInboundVendorBillOrPayment(auth.actor, {
        mode: "PAYMENT",
        vendorId: String(body.vendorId || ""),
        billId: body.billId ? String(body.billId) : null,
        treasuryId: body.treasuryId ? String(body.treasuryId) : null,
        amount: Number(body.amount ?? 0),
        notes: body.notes ? String(body.notes) : undefined,
        date: body.date ? String(body.date) : undefined,
      });
      return NextResponse.json({ success: true, message: "✅ تم تسجيل سند صرف للمورد", ...res }, { status: 201 });
    }

    return NextResponse.json({ success: false, code: "UNKNOWN_ACTION", error: "إجراء غير معروف في عمليات الوارد" }, { status: 400 });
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
