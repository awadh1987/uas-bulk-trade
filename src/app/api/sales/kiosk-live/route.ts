import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import { getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import { ensurePortalSchemaReady } from "@/lib/clientPortal/ensurePortalSchema";
import { canCreate } from "@/lib/permissions";
import {
  KioskLeaseConflictError,
  acquireKioskTakeoverLease,
  applyKioskTakeoverPatch,
  clearKioskQuickBanner,
  cloneLiveKioskToDirectSalesDraft,
  closeKioskShadow,
  enqueueKioskRemoteKeyEvent,
  getNextTenantStreamSeq,
  heartbeatKioskTakeoverLease,
  listTenantLiveKioskTiles,
  openOrHeartbeatKioskShadow,
  relayKioskIntercomSignal,
  relayKioskVisualSignal,
  releaseKioskTakeoverLease,
  resetKioskCartRemotely,
  sendKioskQuickBanner,
  setKioskCustomerTouchLock,
  submitKioskTakeoverOrder,
  subscribeTenantKioskLive,
  triggerKioskRemoteRecovery,
  updateKioskTakeoverPointer,
} from "@/lib/kiosk/kioskLiveSessionEngine";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    await ensurePortalSchemaReady();
    const auth = await authorizeApiAction({}, req, { moduleId: "sales", action: "view" });
    if (!auth.ok) return auth.response;

    const tenantSlug = getActiveTenantSlug();
    const viewerUserId = auth.actor.userId ?? null;
    const canTakeOver = canCreate(auth.actor.user || auth.actor.userRole, "sales");
    const sp = req.nextUrl.searchParams;

    // Optional Server-Sent Events (SSE) live stream scoped strictly to this tenantSlug
    // Serialized single-flight snapshot loop + explicit retry + Last-Event-ID resync + X-Accel-Buffering: no
    if (sp.get("stream") === "1") {
      const encoder = new TextEncoder();
      const rawLastEventId =
        req.headers.get("last-event-id") || sp.get("lastEventId") || "";
      const isReconnectResync = Boolean(rawLastEventId.trim());
      let unsubscribe: (() => void) | null = null;
      let keepAliveTimer: ReturnType<typeof setInterval> | null = null;
      let closed = false;
      let pushing = false;
      let queuedEventType: string | null = null;

      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          const enqueueEvent = async (eventType: string) => {
            if (closed) return;
            try {
              const tiles = await listTenantLiveKioskTiles({ tenantSlug, viewerUserId });
              if (closed) return;
              const streamSeq = getNextTenantStreamSeq(tenantSlug);
              const payload = JSON.stringify({
                type: eventType,
                streamSeq,
                resynced: eventType === "resync",
                tenantSlug,
                tiles,
                canTakeOver,
                at: new Date().toISOString(),
              });
              controller.enqueue(
                encoder.encode(`id: ${streamSeq}\nevent: kiosk_live\ndata: ${payload}\n\n`)
              );
            } catch {
              // Stream may have been closed concurrently
            }
          };

          const schedulePush = (eventType: string) => {
            if (closed) return;
            if (pushing) {
              // Coalesce bursts into latest pending snapshot so frames never race out-of-order
              queuedEventType = eventType;
              return;
            }
            pushing = true;
            void (async () => {
              let nextType: string | null = eventType;
              while (nextType && !closed) {
                const cur = nextType;
                nextType = null;
                await enqueueEvent(cur);
                if (queuedEventType && !closed) {
                  nextType = queuedEventType;
                  queuedEventType = null;
                }
              }
              pushing = false;
            })();
          };

          const cleanupStream = () => {
            closed = true;
            if (keepAliveTimer) {
              clearInterval(keepAliveTimer);
              keepAliveTimer = null;
            }
            unsubscribe?.();
            unsubscribe = null;
          };

          // Tell browser EventSource reconnect retry interval (2.5s) and immediately send initial/resync snapshot
          try {
            controller.enqueue(encoder.encode(`retry: 2500\n\n`));
          } catch {
            cleanupStream();
            return;
          }

          await enqueueEvent(isReconnectResync ? "resync" : "initial");
          if (closed || req.signal.aborted) {
            cleanupStream();
            return;
          }

          unsubscribe = subscribeTenantKioskLive(tenantSlug, (evt) => {
            schedulePush(evt.type);
          });

          keepAliveTimer = setInterval(() => {
            if (closed || req.signal.aborted) {
              cleanupStream();
              return;
            }
            try {
              controller.enqueue(encoder.encode(`: keep-alive ${Date.now()}\n\n`));
            } catch {
              cleanupStream();
            }
          }, 15_000);
          keepAliveTimer.unref?.();

          req.signal.addEventListener("abort", () => {
            cleanupStream();
            try {
              controller.close();
            } catch {
              // already closed
            }
          });
        },
        cancel() {
          closed = true;
          if (keepAliveTimer) {
            clearInterval(keepAliveTimer);
            keepAliveTimer = null;
          }
          unsubscribe?.();
          unsubscribe = null;
        },
      });

      return new NextResponse(stream, {
        status: 200,
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        },
      });
    }

    const targetDeviceId = (sp.get("deviceId") || "").trim();
    if (targetDeviceId && sp.get("shadowOpen") === "1") {
      const tile = await openOrHeartbeatKioskShadow({
        tenantSlug,
        deviceId: targetDeviceId,
        isInitialOpen: true,
        actor: {
          userId: auth.actor.userId ?? null,
          userRole: auth.actor.userRole,
          userDisplay: auth.actor.userDisplay || "موظف المبيعات",
        },
      });
      return NextResponse.json({
        success: true,
        tenantSlug,
        canTakeOver,
        tile,
      });
    }

    const tiles = await listTenantLiveKioskTiles({ tenantSlug, viewerUserId });
    if (targetDeviceId) {
      const matched = tiles.find((t) => t.deviceId === targetDeviceId) || null;
      if (!matched) {
        return jsonError("جهاز الكشك غير موجود ضمن نطاق هذه المنشأة.", 404);
      }
      return NextResponse.json({
        success: true,
        tenantSlug,
        canTakeOver,
        tile: matched,
      });
    }

    return NextResponse.json({
      success: true,
      tenantSlug,
      canTakeOver,
      tiles,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "تعذر تحميل شاشات الكشك المباشرة";
    return jsonError(msg, msg.includes("NOT_FOUND") ? 404 : 500);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    await ensurePortalSchemaReady();
    // Parse both application/json and text/plain JSON payloads (supports navigator.sendBeacon on tab close)
    const rawText = await req.text().catch(() => "");
    let body: Record<string, unknown> = {};
    if (rawText.trim()) {
      try {
        const parsed = JSON.parse(rawText);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          body = parsed as Record<string, unknown>;
        }
      } catch {
        body = {};
      }
    }
    const action = String(body.action || "").trim().toUpperCase();

    const isReadOnlyShadowAction =
      action === "SHADOW_OPEN" ||
      action === "SHADOW_HEARTBEAT" ||
      action === "SHADOW_CLOSE" ||
      action === "VISUAL_SIGNAL";

    const auth = await authorizeApiAction(body, req, {
      moduleId: "sales",
      action: isReadOnlyShadowAction ? "view" : "create",
    });
    if (!auth.ok) return auth.response;

    const tenantSlug = getActiveTenantSlug();
    const actor = {
      userId: auth.actor.userId ?? null,
      userRole: auth.actor.userRole,
      userDisplay: auth.actor.userDisplay || "موظف المبيعات",
    };

    const deviceId = String(body.deviceId || "").trim();
    if (!deviceId) {
      return jsonError("معرف جهاز الكشك (deviceId) مطلوب.", 400);
    }

    if (action === "SHADOW_OPEN" || action === "SHADOW_HEARTBEAT") {
      const tile = await openOrHeartbeatKioskShadow({
        tenantSlug,
        deviceId,
        isInitialOpen: action === "SHADOW_OPEN",
        visualRequested:
          typeof body.visualRequested === "boolean" ? body.visualRequested : undefined,
        actor,
      });
      return NextResponse.json({ success: true, tile });
    }

    if (action === "VISUAL_SIGNAL") {
      const tile = await relayKioskVisualSignal({
        tenantSlug,
        deviceId,
        visualRequested:
          typeof body.visualRequested === "boolean" ? body.visualRequested : undefined,
        webrtcSessionId: body.webrtcSessionId ? String(body.webrtcSessionId).trim() : null,
        staffAnswerSdp: body.staffAnswerSdp ? String(body.staffAnswerSdp) : null,
        staffIceCandidates: body.staffIceCandidates,
        resetWebrtc: Boolean(body.resetWebrtc),
        actor,
      });
      return NextResponse.json({ success: true, tile });
    }

    if (action === "TAKEOVER_POINTER") {
      const sessionLeaseId = String(body.sessionLeaseId || "").trim();
      if (!sessionLeaseId) return jsonError("معرف جلسة التحكم (sessionLeaseId) مطلوب.", 400);
      const ptrRaw =
        body.pointer && typeof body.pointer === "object"
          ? (body.pointer as Record<string, unknown>)
          : body;
      const res = await updateKioskTakeoverPointer({
        tenantSlug,
        deviceId,
        sessionLeaseId,
        expectedLeaseEpoch:
          body.leaseEpoch !== undefined && body.leaseEpoch !== null
            ? Number(body.leaseEpoch)
            : undefined,
        pointer: {
          pointerSeq:
            ptrRaw.pointerSeq !== undefined ? Number(ptrRaw.pointerSeq) : undefined,
          xRatio: Number(ptrRaw.xRatio ?? 0.5),
          yRatio: Number(ptrRaw.yRatio ?? 0.5),
          scrollYRatio:
            ptrRaw.scrollYRatio !== undefined ? Number(ptrRaw.scrollYRatio) : undefined,
          scrollTopPx: ptrRaw.scrollTopPx !== undefined ? Number(ptrRaw.scrollTopPx) : undefined,
          viewportWidth:
            ptrRaw.viewportWidth !== undefined ? Number(ptrRaw.viewportWidth) : undefined,
          viewportHeight:
            ptrRaw.viewportHeight !== undefined ? Number(ptrRaw.viewportHeight) : undefined,
          visible: ptrRaw.visible !== false,
          clickRipple:
            ptrRaw.clickRipple && typeof ptrRaw.clickRipple === "object"
              ? {
                  seq:
                    (ptrRaw.clickRipple as Record<string, unknown>).seq !== undefined
                      ? Number((ptrRaw.clickRipple as Record<string, unknown>).seq)
                      : undefined,
                  xRatio:
                    (ptrRaw.clickRipple as Record<string, unknown>).xRatio !== undefined
                      ? Number((ptrRaw.clickRipple as Record<string, unknown>).xRatio)
                      : undefined,
                  yRatio:
                    (ptrRaw.clickRipple as Record<string, unknown>).yRatio !== undefined
                      ? Number((ptrRaw.clickRipple as Record<string, unknown>).yRatio)
                      : undefined,
                }
              : null,
        },
        actor,
      });
      return NextResponse.json({ success: true, ...res });
    }

    if (action === "SHADOW_CLOSE") {
      await closeKioskShadow({ tenantSlug, deviceId, actor });
      return NextResponse.json({ success: true });
    }

    if (action === "TAKEOVER_ACQUIRE") {
      const res = await acquireKioskTakeoverLease({
        tenantSlug,
        deviceId,
        ttlSec: body.ttlSec !== undefined ? Number(body.ttlSec) : undefined,
        actor,
      });
      return NextResponse.json({ success: true, ...res });
    }

    if (action === "TAKEOVER_HEARTBEAT") {
      const sessionLeaseId = String(body.sessionLeaseId || "").trim();
      if (!sessionLeaseId) return jsonError("معرف جلسة التحكم (sessionLeaseId) مطلوب.", 400);
      const res = await heartbeatKioskTakeoverLease({
        tenantSlug,
        deviceId,
        sessionLeaseId,
        expectedLeaseEpoch:
          body.leaseEpoch !== undefined && body.leaseEpoch !== null
            ? Number(body.leaseEpoch)
            : undefined,
        ttlSec: body.ttlSec !== undefined ? Number(body.ttlSec) : undefined,
        actor,
      });
      return NextResponse.json({ success: true, ...res });
    }

    if (action === "TAKEOVER_PATCH") {
      const sessionLeaseId = String(body.sessionLeaseId || "").trim();
      if (!sessionLeaseId) return jsonError("معرف جلسة التحكم (sessionLeaseId) مطلوب.", 400);
      const tile = await applyKioskTakeoverPatch({
        tenantSlug,
        deviceId,
        sessionLeaseId,
        expectedLeaseEpoch:
          body.leaseEpoch !== undefined && body.leaseEpoch !== null
            ? Number(body.leaseEpoch)
            : undefined,
        searchQuery: body.searchQuery !== undefined ? String(body.searchQuery) : undefined,
        selectedCategory:
          body.selectedCategory !== undefined ? String(body.selectedCategory) : undefined,
        cartLines: body.cartLines !== undefined ? body.cartLines : undefined,
        paymentChoice:
          body.paymentChoice && typeof body.paymentChoice === "object"
            ? {
                methodId: (body.paymentChoice as Record<string, unknown>).methodId
                  ? String((body.paymentChoice as Record<string, unknown>).methodId)
                  : null,
                labelAr: (body.paymentChoice as Record<string, unknown>).labelAr
                  ? String((body.paymentChoice as Record<string, unknown>).labelAr)
                  : null,
                channelType: (body.paymentChoice as Record<string, unknown>).channelType
                  ? String((body.paymentChoice as Record<string, unknown>).channelType)
                  : null,
                reference: (body.paymentChoice as Record<string, unknown>).reference
                  ? String((body.paymentChoice as Record<string, unknown>).reference)
                  : null,
              }
            : undefined,
        stagingHint: body.stagingHint !== undefined ? String(body.stagingHint) : undefined,
        customerName: body.customerName !== undefined ? String(body.customerName) : undefined,
        customerPhone: body.customerPhone !== undefined ? String(body.customerPhone) : undefined,
        notes: body.notes !== undefined ? String(body.notes) : undefined,
        actor,
      });
      return NextResponse.json({ success: true, tile });
    }

    if (action === "TAKEOVER_SUBMIT") {
      const sessionLeaseId = String(body.sessionLeaseId || "").trim();
      if (!sessionLeaseId) return jsonError("معرف جلسة التحكم (sessionLeaseId) مطلوب.", 400);
      const res = await submitKioskTakeoverOrder({
        tenantSlug,
        deviceId,
        sessionLeaseId,
        expectedLeaseEpoch:
          body.leaseEpoch !== undefined && body.leaseEpoch !== null
            ? Number(body.leaseEpoch)
            : undefined,
        actor,
      });
      return NextResponse.json({ success: true, ...res }, { status: 201 });
    }

    if (action === "TAKEOVER_LOCK_INPUT") {
      const sessionLeaseId = String(body.sessionLeaseId || "").trim();
      if (!sessionLeaseId) return jsonError("معرف جلسة التحكم (sessionLeaseId) مطلوب.", 400);
      const res = await setKioskCustomerTouchLock({
        tenantSlug,
        deviceId,
        sessionLeaseId,
        expectedLeaseEpoch:
          body.leaseEpoch !== undefined && body.leaseEpoch !== null
            ? Number(body.leaseEpoch)
            : undefined,
        locked: Boolean(body.locked),
        actor,
      });
      return NextResponse.json({ success: true, ...res });
    }

    if (action === "TAKEOVER_KEY") {
      const sessionLeaseId = String(body.sessionLeaseId || "").trim();
      if (!sessionLeaseId) return jsonError("معرف جلسة التحكم (sessionLeaseId) مطلوب.", 400);
      const res = await enqueueKioskRemoteKeyEvent({
        tenantSlug,
        deviceId,
        sessionLeaseId,
        expectedLeaseEpoch:
          body.leaseEpoch !== undefined && body.leaseEpoch !== null
            ? Number(body.leaseEpoch)
            : undefined,
        key: String(body.key || "Text"),
        text: body.text !== undefined ? String(body.text) : undefined,
        target:
          body.target === "search" || body.target === "barcode" ? body.target : "active",
        replace: Boolean(body.replace),
        submit: Boolean(body.submit),
        actor,
      });
      return NextResponse.json({ success: true, ...res });
    }

    if (action === "QUICK_BANNER") {
      const res = await sendKioskQuickBanner({
        tenantSlug,
        deviceId,
        text: String(body.text || ""),
        tone:
          body.tone === "success" || body.tone === "warning" ? body.tone : "info",
        ttlSec: body.ttlSec !== undefined ? Number(body.ttlSec) : undefined,
        actor,
      });
      return NextResponse.json({ success: true, ...res });
    }

    if (action === "QUICK_BANNER_CLEAR") {
      const res = await clearKioskQuickBanner({ tenantSlug, deviceId, actor });
      return NextResponse.json({ success: true, ...res });
    }

    if (action === "REMOTE_CART_RESET") {
      const res = await resetKioskCartRemotely({
        tenantSlug,
        deviceId,
        returnToAttract: body.returnToAttract !== false,
        actor,
      });
      return NextResponse.json({ success: true, ...res });
    }

    if (action === "INTERCOM_SIGNAL") {
      const res = await relayKioskIntercomSignal({
        tenantSlug,
        deviceId,
        sessionId: body.sessionId ? String(body.sessionId) : null,
        active: body.active !== false,
        staffOfferSdp: body.staffOfferSdp ? String(body.staffOfferSdp) : null,
        staffIceCandidates: body.staffIceCandidates,
        actor,
      });
      return NextResponse.json({ success: true, ...res });
    }

    if (action === "REMOTE_RECOVERY") {
      const kindRaw = String(body.kind || "RELOAD_CATALOG").trim().toUpperCase();
      const kind =
        kindRaw === "RELOAD_PAGE" ||
        kindRaw === "MAINTENANCE_ON" ||
        kindRaw === "MAINTENANCE_OFF"
          ? kindRaw
          : "RELOAD_CATALOG";
      const res = await triggerKioskRemoteRecovery({
        tenantSlug,
        deviceId,
        kind,
        reason: body.reason ? String(body.reason) : undefined,
        actor,
      });
      return NextResponse.json({ success: true, ...res });
    }

    if (action === "TAKEOVER_RELEASE") {
      const res = await releaseKioskTakeoverLease({
        tenantSlug,
        deviceId,
        sessionLeaseId: body.sessionLeaseId ? String(body.sessionLeaseId).trim() : null,
        reason: body.reason ? String(body.reason).trim() : undefined,
        actor,
      });
      return NextResponse.json({ success: true, ...res });
    }

    if (action === "CLONE_TO_DIRECT_SALES") {
      const res = await cloneLiveKioskToDirectSalesDraft({
        tenantSlug,
        deviceId,
        warehouseId: body.warehouseId ? String(body.warehouseId).trim() : null,
        softHoldEnabled: Boolean(body.softHoldEnabled),
        actor,
      });
      return NextResponse.json(
        {
          success: true,
          draftId: res.draft.id,
          draftNumber: res.draft.invoiceNumber,
          draft: res.draft,
          tile: res.tile,
        },
        { status: 201 }
      );
    }

    return jsonError(`إجراء غير معروف في المراقبة المباشرة للكشك: ${action || "(empty)"}`, 400);
  } catch (err) {
    if (err instanceof KioskLeaseConflictError) {
      return NextResponse.json(
        {
          success: false,
          code: err.code,
          error: err.message,
          heldBy: err.heldBy ?? null,
          expiresAt: err.expiresAt ?? null,
        },
        { status: 409 }
      );
    }
    const msg = err instanceof Error ? err.message : "تعذر تنفيذ العملية على شاشة الكشك المباشرة";
    const status = msg.includes("NOT_FOUND")
      ? 404
      : msg.includes("KIOSK_TAKEOVER_DISABLED") || msg.includes("KIOSK_VISUAL_MIRROR_DISABLED")
        ? 403
        : msg.includes("INSUFFICIENT_AVAILABLE_STOCK")
          ? 409
          : msg.includes("ITEM_NOT_DIVISIBLE") ||
              msg.includes("STEP_QTY_VIOLATION") ||
              msg.includes("BELOW_MIN_ORDER_QTY") ||
              msg.includes("BELOW_MIN_SELL_PRICE") ||
              msg.includes("AMOUNT_MODE_REQUIRES_UNIT_PRICE")
            ? 422
            : 400;
    return jsonError(msg, status);
  }
});
