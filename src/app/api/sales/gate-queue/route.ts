import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import {
  authorizeApiAction,
  forbiddenError,
  isCommercialPeriodLockError,
  jsonError,
  periodLockedError,
} from "@/lib/apiHelpers";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import { canManageUsers } from "@/lib/permissions";
import { ensurePortalSchemaReady } from "@/lib/clientPortal/ensurePortalSchema";
import {
  buildKioskScreenSummary,
  listKioskDevices,
  normalizeKioskScreenMode,
  pairKioskDevice,
  pairMultipleKioskDevices,
  setKioskDeviceStatus,
} from "@/lib/kiosk/kioskDeviceService";
import { renderBarcodeSvg } from "@/lib/barcode/barcodeEngine";
import {
  approveWalkInGateEntry,
  collectAndPayWalkInTicket,
  confirmVisitSessionToDrafts,
  confirmWalkInTicketToDraft,
  listWalkInGateTickets,
  transitionWalkInGateStatus,
} from "@/lib/kiosk/walkInGateEngine";
import type { DirectSalesFulfillmentMode } from "@/lib/accounting/ledgerService";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    await ensurePortalSchemaReady();
    const auth = await authorizeApiAction({}, req, { moduleId: "sales", action: "view" });
    if (!auth.ok) return auth.response;

    const tenantSlug = getActiveTenantSlug();
    const sp = req.nextUrl.searchParams;
    const dateYmd = (sp.get("date") || "").trim() || null;
    const includeCompleted = sp.get("includeCompleted") === "true";

    const [queue, kioskDevices] = await Promise.all([
      listWalkInGateTickets({ tenantSlug, dateYmd, includeCompleted }),
      listKioskDevices(tenantSlug),
    ]);

    return NextResponse.json({
      success: true,
      tenantSlug,
      tickets: queue.tickets,
      counts: queue.counts,
      kioskDevices,
      screenSummary: buildKioskScreenSummary(kioskDevices),
      canManageDevices: canManageUsers(auth.actor.user || auth.actor.userRole),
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

      const auth = await authorizeApiAction(body, r, {
        moduleId: "sales",
        action: action === "COLLECT_AND_PAY" ? "create" : "edit",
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
        return NextResponse.json({ success: true, device });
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
