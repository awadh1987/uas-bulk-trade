import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import {
  authorizeApiAction,
  forbiddenError,
  isCommercialPeriodLockError,
  jsonError,
  periodLockedError,
} from "@/lib/apiHelpers";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { getActiveTenantId, getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import { canApprovePortalClients, canCreate, canManageUsers } from "@/lib/permissions";
import { resolveTenantCloudUrl } from "@/lib/serverConnection";
import { ensurePortalSchemaReady } from "@/lib/clientPortal/ensurePortalSchema";
import {
  bindKioskDeviceWarehouse,
  buildKioskScreenSummary,
  listKioskDevices,
  normalizeKioskScreenMode,
  pairKioskDevice,
  pairMultipleKioskDevices,
  setKioskDeviceMaintenanceMode,
  setKioskDeviceStatus,
  triggerKioskDeviceReload,
  updateKioskDevicePolicy,
} from "@/lib/kiosk/kioskDeviceService";
import {
  getLiveKioskDeviceHealth,
  notifyKioskDeviceControlUpdate,
} from "@/lib/kiosk/kioskLiveSessionEngine";
import { renderBarcodeSvg } from "@/lib/barcode/barcodeEngine";
import {
  approveWalkInGateEntry,
  collectAndPayWalkInTicket,
  confirmVisitSessionToDrafts,
  confirmWalkInTicketToDraft,
  listWalkInGateTickets,
  transitionWalkInGateStatus,
} from "@/lib/kiosk/walkInGateEngine";
import {
  executeEditPostedInvoice,
  executeFullRefundAndVoid,
  executePartialReturnAndRefund,
  listAfterSaleControlData,
  rejectAfterSaleRequest,
} from "@/lib/sales/afterSaleControlEngine";
import { deleteDraftSalesInvoice } from "@/lib/sales/directSalesDraftEngine";
import {
  listKioskPortalAccountRequests,
  promoteWalkInToPermanentCustomer,
  provisionWalkInPortalAccountWithInvite,
  reviewKioskPortalAccountRequest,
} from "@/lib/sales/walkInCustomerPolicy";
import type { DirectSalesFulfillmentMode } from "@/lib/accounting/ledgerService";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    await ensurePortalSchemaReady();
    const auth = await authorizeApiAction({}, req, { moduleId: "sales", action: "view" });
    if (!auth.ok) return auth.response;

    const tenantSlug = getActiveTenantSlug();
    const sp = req.nextUrl.searchParams;
    const scopeParam = (sp.get("scope") || "").trim().toLowerCase();
    if (scopeParam === "after_sale") {
      const data = await listAfterSaleControlData({ tenantSlug });
      return NextResponse.json({
        success: true,
        tenantSlug,
        ...data,
        canMutatePostedBills:
          canManageUsers(auth.actor.user || auth.actor.userRole) ||
          auth.actor.userRole === "CHIEF_ACCOUNTANT" ||
          auth.actor.userRole === "FIELD_ACCOUNTANT",
      });
    }

    const dateYmd = (sp.get("date") || "").trim() || null;
    const includeCompleted = sp.get("includeCompleted") === "true";

    const [queue, rawKioskDevices, afterSaleSnapshot, portalAccountRequests, warehouses] =
      await Promise.all([
        listWalkInGateTickets({ tenantSlug, dateYmd, includeCompleted }),
        listKioskDevices(tenantSlug),
        listAfterSaleControlData({ tenantSlug }),
        listKioskPortalAccountRequests({ tenantSlug, includeResolved: includeCompleted }),
        prisma.warehouse
          .findMany({
            where: { isActive: true },
            select: { id: true, code: true, nameAr: true, isDefault: true },
            orderBy: [{ isDefault: "desc" }, { nameAr: "asc" }],
          })
          .catch(() => []),
      ]);

    const kioskDevices = rawKioskDevices.map((d) => ({
      ...d,
      health: getLiveKioskDeviceHealth(tenantSlug, d.deviceId),
    }));

    return NextResponse.json({
      success: true,
      tenantSlug,
      tickets: queue.tickets,
      counts: queue.counts,
      kioskDevices,
      warehouses,
      screenSummary: buildKioskScreenSummary(kioskDevices),
      afterSalePendingCount: afterSaleSnapshot.requests.filter(
        (r) => r.requestStatus === "PENDING_STAFF_APPROVAL"
      ).length,
      portalAccountRequests,
      portalAccountPendingCount: portalAccountRequests.filter(
        (r) => r.requestStatus === "PENDING_STAFF_APPROVAL"
      ).length,
      canManageDevices: canManageUsers(auth.actor.user || auth.actor.userRole),
      canControlScreens:
        canManageUsers(auth.actor.user || auth.actor.userRole) ||
        canCreate(auth.actor.user || auth.actor.userRole, "sales"),
      canApprovePortalClients: canApprovePortalClients(auth.actor.user || auth.actor.userRole),
    });
  } catch (err) {
    console.error("GET /api/sales/gate-queue error:", err);
    return jsonError("تعذر تحميل قائمة انتظار بوابة العملاء الحضورية", 500);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return withIdempotency(req, async (r) => {
    try {
      await ensurePortalSchemaReady();
      const body = (await r.json().catch(() => ({}))) as Record<string, unknown>;
      const action = String(body.action || "").trim().toUpperCase();

      const isScreenControlAction =
        action === "KIOSK_DEVICE_RELOAD" ||
        action === "KIOSK_DEVICE_LOCK" ||
        action === "KIOSK_DEVICE_UNLOCK" ||
        action === "KIOSK_DEVICE_POLICY_UPDATE" ||
        action === "KIOSK_DEVICE_WAREHOUSE_CHANGE";

      const auth = await authorizeApiAction(body, r, {
        moduleId: "sales",
        action:
          action === "COLLECT_AND_PAY" || isScreenControlAction
            ? "create"
            : action === "AFTER_SALE_FULL_VOID" ||
              action === "AFTER_SALE_PARTIAL_RETURN" ||
              action === "AFTER_SALE_EDIT_REISSUE" ||
              action === "AFTER_SALE_DELETE_DRAFT"
              ? "delete"
              : "edit",
      });
      if (!auth.ok) return auth.response;

      const tenantSlug = getActiveTenantSlug();
      const actor = {
        userId: auth.actor.userId ?? null,
        userRole: auth.actor.userRole,
        userDisplay: auth.actor.userDisplay || "مسؤول المبيعات",
      };

      // --- Kiosk Device Pairing & Multi-Screen Batch Provisioning ---
      if (action === "PAIR_KIOSK" || action === "PAIR_KIOSK_BATCH") {
        if (!canManageUsers(auth.actor.user || auth.actor.userRole)) {
          return forbiddenError("⛔ إقران شاشات الكشك محصور بمدير المنشأة / النظام");
        }
        const screenMode = normalizeKioskScreenMode(body.screenMode);
        const mode =
          String(body.mode || "").trim().toUpperCase() === "LOCKED_COUNTER_TAB"
            ? "LOCKED_COUNTER_TAB"
            : "PAIRED_KIOSK";
        const idleTimeoutSec =
          body.idleTimeoutSec !== undefined ? Number(body.idleTimeoutSec) : undefined;
        const exitPin = body.exitPin ? String(body.exitPin) : null;
        const requestedCount =
          action === "PAIR_KIOSK_BATCH" || body.count !== undefined
            ? Math.min(10, Math.max(1, Math.floor(Number(body.count) || 1)))
            : 1;

        const proto =
          (r.headers.get("x-forwarded-proto") || "https").split(",")[0].trim() || "https";
        const host = (r.headers.get("x-forwarded-host") || r.headers.get("host") || "")
          .split(",")[0]
          .trim();

        const buildPairingResponseItem = (paired: {
          device: Awaited<ReturnType<typeof pairKioskDevice>>["device"];
          pairingToken: string;
        }) => {
          const qs = new URLSearchParams({
            deviceId: paired.device.deviceId,
            token: paired.pairingToken,
          });
          if (paired.device.mode === "LOCKED_COUNTER_TAB") qs.set("mode", "locked_tab");
          if (paired.device.screenMode === "GOODS_REGISTRATION_SCREEN") {
            qs.set("screen", "goods_registration");
          }
          const kioskPath = `/portal/kiosk?${qs.toString()}`;
          const pairingUrl = host ? `${proto}://${host}${kioskPath}` : kioskPath;
          const qrSvg = renderBarcodeSvg(pairingUrl, "QR", {
            showText: false,
            moduleWidth: 3,
            quietZone: 2,
          });
          return {
            device: paired.device,
            pairingToken: paired.pairingToken,
            kioskPath,
            pairingUrl,
            qrSvg,
            pairingPayload: {
              deviceId: paired.device.deviceId,
              token: paired.pairingToken,
              mode: paired.device.mode,
              screenMode: paired.device.screenMode,
              kioskPath,
            },
          };
        };

        const pairedList =
          requestedCount > 1 || action === "PAIR_KIOSK_BATCH"
            ? await pairMultipleKioskDevices({
              tenantSlug,
              count: requestedCount,
              baseLabel: body.label ? String(body.label) : undefined,
              mode,
              screenMode,
              idleTimeoutSec,
              exitPin,
              warehouseId: body.warehouseId ? String(body.warehouseId).trim() : null,
              branchName: body.branchName ? String(body.branchName).trim() : null,
              actor,
            })
            : [
              await pairKioskDevice({
                tenantSlug,
                label: String(
                  body.label ||
                  (screenMode === "GOODS_REGISTRATION_SCREEN"
                    ? "شاشة تسجيل طلبات بضاعة"
                    : "شاشة عملاء حضورية")
                ),
                mode,
                screenMode,
                idleTimeoutSec,
                exitPin,
                warehouseId: body.warehouseId ? String(body.warehouseId).trim() : null,
                branchName: body.branchName ? String(body.branchName).trim() : null,
                actor,
              }),
            ];

        const pairedScreens = pairedList.map(buildPairingResponseItem);
        const first = pairedScreens[0];
        const allDevices = await listKioskDevices(tenantSlug);
        return NextResponse.json(
          {
            success: true,
            ...first,
            pairedScreens,
            screenSummary: buildKioskScreenSummary(allDevices),
          },
          { status: 201 }
        );
      }

      if (action === "REVOKE_KIOSK" || action === "SUSPEND_KIOSK" || action === "ACTIVATE_KIOSK") {
        if (!canManageUsers(auth.actor.user || auth.actor.userRole)) {
          return forbiddenError("⛔ إدارة صلاحية أجهزة الكشك محصورة بمدير المنشأة / النظام");
        }
        const deviceId = String(body.deviceId || "").trim();
        if (!deviceId) return jsonError("معرف جهاز الكشك مطلوب.", 400);
        const govAction =
          action === "REVOKE_KIOSK"
            ? "REVOKE"
            : action === "SUSPEND_KIOSK"
              ? "SUSPEND"
              : "APPROVE";
        const device = await setKioskDeviceStatus({
          deviceId,
          action: govAction,
          reason: body.reason ? String(body.reason) : undefined,
          actor,
        });
        notifyKioskDeviceControlUpdate(tenantSlug, device);
        return NextResponse.json({ success: true, device });
      }

      if (action === "KIOSK_DEVICE_RELOAD") {
        const deviceId = String(body.deviceId || "").trim();
        if (!deviceId) return jsonError("معرف جهاز الكشك مطلوب.", 400);
        const reloadType =
          String(body.reloadType || "CATALOG").trim().toUpperCase() === "PAGE" ? "PAGE" : "CATALOG";
        const device = await triggerKioskDeviceReload({
          tenantSlug,
          deviceId,
          reloadType,
          reason: body.reason ? String(body.reason) : undefined,
          actor,
        });
        notifyKioskDeviceControlUpdate(tenantSlug, device);
        return NextResponse.json({ success: true, device });
      }

      if (action === "KIOSK_DEVICE_LOCK" || action === "KIOSK_DEVICE_UNLOCK") {
        const deviceId = String(body.deviceId || "").trim();
        if (!deviceId) return jsonError("معرف جهاز الكشك مطلوب.", 400);
        const device = await setKioskDeviceMaintenanceMode({
          tenantSlug,
          deviceId,
          maintenanceMode: action === "KIOSK_DEVICE_LOCK",
          reason: body.reason ? String(body.reason) : null,
          actor,
        });
        notifyKioskDeviceControlUpdate(tenantSlug, device);
        return NextResponse.json({ success: true, device });
      }

      if (action === "KIOSK_DEVICE_POLICY_UPDATE") {
        const deviceId = String(body.deviceId || "").trim();
        if (!deviceId) return jsonError("معرف جهاز الكشك مطلوب.", 400);
        const device = await updateKioskDevicePolicy({
          tenantSlug,
          deviceId,
          allowVisualMirror:
            typeof body.allowVisualMirror === "boolean" ? body.allowVisualMirror : undefined,
          allowStaffTakeover:
            typeof body.allowStaffTakeover === "boolean" ? body.allowStaffTakeover : undefined,
          allowKioskAi: typeof body.allowKioskAi === "boolean" ? body.allowKioskAi : undefined,
          idleTimeoutSec:
            body.idleTimeoutSec !== undefined ? Number(body.idleTimeoutSec) : undefined,
          label: typeof body.label === "string" ? body.label : undefined,
          actor,
        });
        notifyKioskDeviceControlUpdate(tenantSlug, device);
        return NextResponse.json({ success: true, device });
      }

      if (action === "KIOSK_DEVICE_WAREHOUSE_CHANGE") {
        const deviceId = String(body.deviceId || "").trim();
        if (!deviceId) return jsonError("معرف جهاز الكشك مطلوب.", 400);
        const rawWh = body.warehouseId;
        const warehouseId =
          rawWh !== undefined && rawWh !== null && String(rawWh).trim()
            ? String(rawWh).trim()
            : null;
        const device = await bindKioskDeviceWarehouse({
          tenantSlug,
          deviceId,
          warehouseId,
          branchName:
            body.branchName !== undefined
              ? body.branchName
                ? String(body.branchName)
                : null
              : undefined,
          actor,
        });
        notifyKioskDeviceControlUpdate(tenantSlug, device);
        return NextResponse.json({ success: true, device });
      }

      // --- Staff After-Sale Control Plane (RBAC Enforced) ---
      if (action === "AFTER_SALE_DELETE_DRAFT") {
        const draftId = String(body.draftId || "").trim();
        if (!draftId) return jsonError("معرف المسودة مطلوب.", 400);
        const deleted = await deleteDraftSalesInvoice({
          tenantSlug,
          draftId,
          actor,
        });
        return NextResponse.json({ success: true, ...deleted });
      }

      if (action === "AFTER_SALE_REJECT") {
        const requestId = String(body.requestId || "").trim();
        if (!requestId) return jsonError("معرف طلب ما بعد البيع مطلوب.", 400);
        const rejected = await rejectAfterSaleRequest({
          tenantSlug,
          requestId,
          reason: body.reason ? String(body.reason) : undefined,
          actor,
        });
        return NextResponse.json({ success: true, request: rejected });
      }

      if (
        action === "AFTER_SALE_PARTIAL_RETURN" ||
        action === "AFTER_SALE_FULL_VOID" ||
        action === "AFTER_SALE_EDIT_REISSUE"
      ) {
        const allowedPostedRoles = [
          "SUPER_ADMIN",
          "ADMIN",
          "OWNER",
          "CHIEF_ACCOUNTANT",
          "ACCOUNTANT",
          "SALES_MANAGER",
        ];
        const canMutatePosted =
          canManageUsers(auth.actor.user || auth.actor.userRole) ||
          allowedPostedRoles.includes(String(auth.actor.userRole || "").toUpperCase());
        if (!canMutatePosted) {
          return forbiddenError(
            "⛔ تعديل أو استرداد أو إلغاء الفواتير المرحلة محصور بمدير المبيعات أو المحاسب المخوّل."
          );
        }

        const invoiceId = String(body.invoiceId || "").trim();
        if (!invoiceId) return jsonError("معرف الفاتورة المرحلة مطلوب.", 400);

        if (action === "AFTER_SALE_FULL_VOID") {
          const res = await executeFullRefundAndVoid({
            tenantSlug,
            invoiceId,
            requestId: body.requestId ? String(body.requestId).trim() : null,
            reason: String(body.reason || "استرداد وإلغاء كامل للفاتورة"),
            date: body.date ? String(body.date).trim() : undefined,
            actor,
          });
          return NextResponse.json({ success: true, ...res });
        }

        const rawItems = Array.isArray(body.items)
          ? (body.items as Array<Record<string, unknown>>)
          : [];
        const mappedItems = rawItems.map((l) => ({
          invoiceItemId: l.invoiceItemId ? String(l.invoiceItemId).trim() : null,
          itemId: l.itemId ? String(l.itemId).trim() : null,
          description: String(l.description || "").trim(),
          unitId: l.unitId ? String(l.unitId).trim() : null,
          unitCode: l.unitCode ? String(l.unitCode).trim() : null,
          unitLabel: l.unitLabel ? String(l.unitLabel).trim() : null,
          factorToBase: l.factorToBase !== undefined ? Number(l.factorToBase) : undefined,
          quantity: Number(l.quantity) || 0,
          unitPrice: Number(l.unitPrice) || 0,
          warehouseId: l.warehouseId ? String(l.warehouseId).trim() : null,
        }));

        if (action === "AFTER_SALE_PARTIAL_RETURN") {
          const res = await executePartialReturnAndRefund({
            tenantSlug,
            invoiceId,
            requestId: body.requestId ? String(body.requestId).trim() : null,
            reason: String(body.reason || "مرتجع جزئي معتمد"),
            date: body.date ? String(body.date).trim() : undefined,
            treasuryAccountId: body.treasuryAccountId
              ? String(body.treasuryAccountId).trim()
              : null,
            refundCashAmount:
              body.refundCashAmount !== undefined &&
                body.refundCashAmount !== null &&
                body.refundCashAmount !== ""
                ? Number(body.refundCashAmount)
                : undefined,
            items: mappedItems,
            actor,
          });
          return NextResponse.json({ success: true, ...res }, { status: 201 });
        }

        const res = await executeEditPostedInvoice({
          tenantSlug,
          invoiceId,
          requestId: body.requestId ? String(body.requestId).trim() : null,
          reason: String(body.reason || "تعديل فاتورة مرحلة (عكس وإعادة إصدار)"),
          date: body.date ? String(body.date).trim() : undefined,
          treasuryAccountId: body.treasuryAccountId
            ? String(body.treasuryAccountId).trim()
            : null,
          fulfillmentMode:
            String(body.fulfillmentMode || "").trim().toUpperCase() === "QUEUE_OUTBOUND_PICK"
              ? "QUEUE_OUTBOUND_PICK"
              : "DIRECT_COUNTER_DISPATCH",
          creditPaid:
            body.creditPaid !== undefined && body.creditPaid !== null && body.creditPaid !== ""
              ? Number(body.creditPaid)
              : undefined,
          items: mappedItems,
          actor,
        });
        return NextResponse.json({ success: true, ...res }, { status: 201 });
      }

      // --- Kiosk Portal Account Opt-In Review & Walk-In Customer Opt-In Promotion ---
      if (action === "APPROVE_PORTAL_ACCOUNT_REQUEST" || action === "REJECT_PORTAL_ACCOUNT_REQUEST") {
        if (!canApprovePortalClients(auth.actor.user || auth.actor.userRole)) {
          return forbiddenError("⛔ ليس لديك صلاحية مراجعة أو تفعيل طلبات بوابة العملاء");
        }
        const requestId = String(body.requestId || "").trim();
        if (!requestId) return jsonError("معرف طلب حساب البوابة مطلوب.", 400);
        const portalUrl = `${resolveTenantCloudUrl(tenantSlug)}/portal`;
        const reviewed = await reviewKioskPortalAccountRequest({
          tenantSlug,
          tenantId: getActiveTenantId(),
          requestId,
          decision: action === "APPROVE_PORTAL_ACCOUNT_REQUEST" ? "APPROVE" : "REJECT",
          reason: body.reason ? String(body.reason) : null,
          portalUrl,
          actor,
        });
        return NextResponse.json({ success: true, ...reviewed });
      }

      if (action === "PROMOTE_WALKIN_CUSTOMER") {
        const promoted = await promoteWalkInToPermanentCustomer({
          tenantSlug,
          name: String(body.customerName || body.name || "").trim(),
          phone: String(body.customerPhone || body.phone || "").trim(),
          sourceTicketId: body.ticketId ? String(body.ticketId).trim() : null,
          actor,
        });
        return NextResponse.json({ success: true, ...promoted }, { status: promoted.alreadyExisted ? 200 : 201 });
      }

      if (action === "PROVISION_WALKIN_PORTAL_ACCOUNT") {
        if (!canApprovePortalClients(auth.actor.user || auth.actor.userRole)) {
          return forbiddenError("⛔ ليس لديك صلاحية تفعيل حسابات بوابة العملاء");
        }
        const portalUrl = `${resolveTenantCloudUrl(tenantSlug)}/portal`;
        const provisioned = await provisionWalkInPortalAccountWithInvite({
          tenantSlug,
          tenantId: getActiveTenantId(),
          customerId: body.customerId ? String(body.customerId).trim() : null,
          name: String(body.customerName || body.name || "").trim(),
          phone: String(body.customerPhone || body.phone || "").trim(),
          email: body.email ? String(body.email).trim() : undefined,
          portalUrl,
          actor,
        });
        return NextResponse.json({ success: true, ...provisioned }, { status: 201 });
      }

      // --- Chained Visit Session Batch / Merged Draft Handoff ---
      if (action === "CONFIRM_SESSION_TO_DRAFTS") {
        const visitSessionId = String(body.visitSessionId || "").trim();
        if (!visitSessionId) return jsonError("معرف جلسة الزيارة مطلوب.", 400);
        const mergeMode =
          String(body.mergeMode || body.mode || "SEPARATE").trim().toUpperCase() === "MERGED"
            ? "MERGED"
            : "SEPARATE";
        const fulfillmentMode: DirectSalesFulfillmentMode | undefined =
          String(body.fulfillmentMode || "").trim().toUpperCase() === "QUEUE_OUTBOUND_PICK"
            ? "QUEUE_OUTBOUND_PICK"
            : String(body.fulfillmentMode || "").trim().toUpperCase() === "DIRECT_COUNTER_DISPATCH"
              ? "DIRECT_COUNTER_DISPATCH"
              : undefined;
        const res = await confirmVisitSessionToDrafts({
          tenantSlug,
          visitSessionId,
          mode: mergeMode,
          warehouseId: body.warehouseId ? String(body.warehouseId).trim() : null,
          fulfillmentMode,
          softHoldEnabled: Boolean(body.softHoldEnabled),
          softHoldTtlMinutes:
            body.softHoldTtlMinutes !== undefined ? Number(body.softHoldTtlMinutes) : 30,
          actor,
        });
        return NextResponse.json({ success: true, ...res });
      }

      // --- Walk-In Gate Ticket Workflow Actions ---
      const ticketId = String(body.ticketId || "").trim();
      if (!ticketId) return jsonError("معرف تذكرة البوابة مطلوب.", 400);

      if (action === "APPROVE_ENTRY") {
        const ticket = await approveWalkInGateEntry({ tenantSlug, ticketId, actor });
        return NextResponse.json({ success: true, ticket });
      }

      if (action === "CONFIRM_TO_DRAFT") {
        const fulfillmentMode: DirectSalesFulfillmentMode =
          String(body.fulfillmentMode || "").trim().toUpperCase() === "QUEUE_OUTBOUND_PICK"
            ? "QUEUE_OUTBOUND_PICK"
            : "DIRECT_COUNTER_DISPATCH";
        const res = await confirmWalkInTicketToDraft({
          tenantSlug,
          ticketId,
          warehouseId: body.warehouseId ? String(body.warehouseId).trim() : null,
          fulfillmentMode,
          softHoldEnabled: Boolean(body.softHoldEnabled),
          softHoldTtlMinutes:
            body.softHoldTtlMinutes !== undefined ? Number(body.softHoldTtlMinutes) : 30,
          actor,
        });
        return NextResponse.json({ success: true, ...res });
      }

      if (action === "UPDATE_STATUS") {
        const nextRaw = String(body.nextState || body.status || "").trim().toUpperCase();
        if (!["PREPARING", "READY_FOR_PAYMENT", "EXITED", "CANCELLED"].includes(nextRaw)) {
          return jsonError("حالة التحديث غير صالحة.", 400);
        }
        const ticket = await transitionWalkInGateStatus({
          tenantSlug,
          ticketId,
          nextState: nextRaw as "PREPARING" | "READY_FOR_PAYMENT" | "EXITED" | "CANCELLED",
          reason: body.reason ? String(body.reason) : undefined,
          actor,
        });
        return NextResponse.json({ success: true, ticket });
      }

      if (action === "COLLECT_AND_PAY") {
        const fulfillmentMode: DirectSalesFulfillmentMode =
          String(body.fulfillmentMode || "").trim().toUpperCase() === "QUEUE_OUTBOUND_PICK"
            ? "QUEUE_OUTBOUND_PICK"
            : "DIRECT_COUNTER_DISPATCH";
        const canOverrideCredit =
          auth.actor.userRole === "SUPER_ADMIN" || auth.actor.userRole === "CHIEF_ACCOUNTANT";
        const settled = await collectAndPayWalkInTicket({
          tenantSlug,
          ticketId,
          warehouseId: body.warehouseId ? String(body.warehouseId).trim() : null,
          treasuryAccountId: body.treasuryAccountId ? String(body.treasuryAccountId).trim() : "t1",
          fulfillmentMode,
          creditPaid:
            body.creditPaid !== undefined && body.creditPaid !== null && body.creditPaid !== ""
              ? Number(body.creditPaid)
              : undefined,
          tenderedCash:
            body.tenderedCash !== undefined && body.tenderedCash !== null && body.tenderedCash !== ""
              ? Number(body.tenderedCash)
              : null,
          currency: body.currency ? String(body.currency).trim().toUpperCase() : "YER",
          date: body.date ? String(body.date).trim() : undefined,
          notes: body.notes ? String(body.notes) : undefined,
          overrideCreditLimit: canOverrideCredit && Boolean(body.overrideCreditLimit),
          actor,
        });
        return NextResponse.json({ success: true, ...settled }, { status: 201 });
      }

      return jsonError(`إجراء غير معروف في بوابة العملاء: ${action || "(empty)"}`, 400);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "تعذر تنفيذ العملية على بوابة العملاء";
      if (isCommercialPeriodLockError(msg)) return periodLockedError(msg);
      if (msg.includes("FORBIDDEN_CROSS_TENANT")) return forbiddenError(msg);
      if (msg.includes("NOT_FOUND")) return jsonError(msg, 404);
      if (
        msg.includes("INVALID_STATE") ||
        msg.includes("ALREADY_PAID") ||
        msg.includes("CREDIT_LIMIT_EXCEEDED") ||
        msg.includes("INSUFFICIENT_") ||
        msg.includes("DUPLICATE_COLLECTION_DOCUMENT")
      ) {
        return jsonError(msg, 409);
      }
      return jsonError(msg, 400);
    }
  });
});
