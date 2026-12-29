import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { ensureSqliteDatabaseReady, isSqliteRuntime } from "@/lib/sqliteBootstrap";
import {
  DeviceRegistrationError,
  listTenantDevices,
  registerOrHeartbeatDevice,
} from "@/lib/devices/deviceService";
import {
  buildKioskScreenSummary,
  listKioskDevices,
  normalizeKioskScreenMode,
  pairKioskDevice,
  pairMultipleKioskDevices,
} from "@/lib/kiosk/kioskDeviceService";
import { getLiveKioskDeviceHealth } from "@/lib/kiosk/kioskLiveSessionEngine";
import { getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import { isTenantAdminRole } from "@/lib/licensing/seatContext";
import {
  authorizeApiAction,
  forbiddenError,
  jsonError,
  resolveVerifiedActor,
  unauthorizedError,
} from "@/lib/apiHelpers";
import { extractSessionTokenFromRequest } from "@/lib/authSession";
import { canManageUsers } from "@/lib/permissions";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    if (isSqliteRuntime()) {
      await ensureSqliteDatabaseReady();
    }
    const auth = await authorizeApiAction({}, req, { moduleId: "system" });
    if (!auth.ok) return auth.response;

    if (!canManageUsers(auth.actor.user || auth.actor.userRole)) {
      return forbiddenError(
        "⛔ عرض سجل أجهزة المنشأة محصور بمدير النظام / Listing tenant devices requires admin permission"
      );
    }

    const modeFilter = (req.nextUrl.searchParams.get("mode") || "").trim().toUpperCase();
    if (modeFilter === "KIOSK") {
      const tenantSlug = getActiveTenantSlug();
      const rawKioskDevices = await listKioskDevices(tenantSlug);
      const kioskDevices = rawKioskDevices.map((d) => ({
        ...d,
        health: getLiveKioskDeviceHealth(tenantSlug, d.deviceId),
      }));
      return NextResponse.json({
        success: true,
        kioskDevices,
        screenSummary: buildKioskScreenSummary(kioskDevices),
      });
    }

    const data = await listTenantDevices();
    return NextResponse.json({
      success: true,
      ...data,
    });
  } catch (err) {
    console.error("GET /api/devices error:", err);
    return jsonError("تعذر تحميل سجل الأجهزة / Failed to load tenant devices", 500);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    if (isSqliteRuntime()) {
      await ensureSqliteDatabaseReady();
    }
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const actor = await resolveVerifiedActor(body, req);
    if (actor.spoofAttempt) {
      return jsonError("⛔ رفض أمني: عدم تطابق الصلاحية", 403);
    }
    if (actor.tenantMismatch) {
      return forbiddenError("⛔ رفض أمني: الرمز غير مصرح لهذه المنشأة / Cross-tenant session denied");
    }
    if (actor.deviceRevoked) {
      return NextResponse.json(
        {
          success: false,
          error:
            "🔒 تم إلغاء صلاحية هذا الجهاز نهائياً — يرجى إعادة التفعيل أو مراجعة مدير النظام / Device revoked by administrator",
          code: "DEVICE_REVOKED",
          clearCredentials: true,
        },
        { status: 403 }
      );
    }
    if (actor.sessionRevoked) {
      return NextResponse.json(
        {
          success: false,
          error: "🔒 تم إنهاء الجلسة وإلغاء صلاحية الدخول لهذا الحساب / Session revoked by administrator",
          code: "SESSION_REVOKED",
        },
        { status: 401 }
      );
    }
    if (actor.inactive) {
      return forbiddenError("🔒 الحساب موقوف أو مؤرشف — لا يمكن تنفيذ الإجراء المطلوب");
    }

    const bodyAction = String(body.action || "").trim().toUpperCase();
    if (bodyAction === "PAIR_KIOSK" || bodyAction === "PAIR_KIOSK_BATCH") {
      const auth = await authorizeApiAction(body, req, { moduleId: "system", action: "edit" });
      if (!auth.ok) return auth.response;
      if (!canManageUsers(auth.actor.user || auth.actor.userRole)) {
        return forbiddenError("⛔ إقران شاشات الكشك محصور بمدير النظام");
      }
      const mode =
        String(body.mode || "").trim().toUpperCase() === "LOCKED_COUNTER_TAB"
          ? "LOCKED_COUNTER_TAB"
          : "PAIRED_KIOSK";
      const screenMode = normalizeKioskScreenMode(body.screenMode);
      const idleTimeoutSec =
        body.idleTimeoutSec !== undefined ? Number(body.idleTimeoutSec) : undefined;
      const exitPin = body.exitPin ? String(body.exitPin) : null;
      const count =
        bodyAction === "PAIR_KIOSK_BATCH" || body.count !== undefined
          ? Math.min(10, Math.max(1, Math.floor(Number(body.count) || 1)))
          : 1;

      if (count > 1 || bodyAction === "PAIR_KIOSK_BATCH") {
        const pairedScreens = await pairMultipleKioskDevices({
          count,
          baseLabel: body.label || body.deviceLabel ? String(body.label || body.deviceLabel) : undefined,
          mode,
          screenMode,
          idleTimeoutSec,
          exitPin,
          actor: auth.actor,
        });
        const allDevices = await listKioskDevices();
        return NextResponse.json(
          {
            success: true,
            ...pairedScreens[0],
            pairedScreens,
            screenSummary: buildKioskScreenSummary(allDevices),
          },
          { status: 201 }
        );
      }

      const paired = await pairKioskDevice({
        label: String(body.label || body.deviceLabel || "شاشة عملاء حضورية"),
        mode,
        screenMode,
        idleTimeoutSec,
        exitPin,
        actor: auth.actor,
      });
      return NextResponse.json({ success: true, ...paired, pairedScreens: [paired] }, { status: 201 });
    }
    if (!actor.authenticated || !actor.userId || !actor.user) {
      return unauthorizedError();
    }

    const actorIsTenantAdmin = isTenantAdminRole(actor.user.role || actor.userRole);

    const deviceId =
      (typeof body.deviceId === "string" ? body.deviceId : "") ||
      req.headers.get("x-uas-device-id") ||
      "";

    if (!deviceId.trim()) {
      return jsonError("deviceId مطلوب لتسجيل الجهاز / deviceId is required", 400);
    }

    const rawTokenSession = extractSessionTokenFromRequest(req);
    const boundSessionDeviceId = rawTokenSession.payload?.did?.trim() || null;
    if (!actorIsTenantAdmin && boundSessionDeviceId && boundSessionDeviceId !== deviceId.trim()) {
      return NextResponse.json(
        {
          success: false,
          error:
            "⛔ رفض أمني: لا يمكن تسجيل أو تحديث جهاز مختلف عن جهاز الجلسة المصرح به / Device ID does not match authenticated session device",
          code: "DEVICE_BINDING_MISMATCH",
        },
        { status: 403 }
      );
    }

    const ipAddress =
      (req.headers.get("x-forwarded-for") || req.headers.get("x-real-ip") || "").split(",")[0]?.trim() ||
      null;

    const result = await registerOrHeartbeatDevice({
      deviceId,
      activationKey:
        (typeof body.activationKey === "string" ? body.activationKey : "") ||
        (typeof body.licenseKey === "string" ? body.licenseKey : "") ||
        req.headers.get("x-uas-license-key") ||
        req.headers.get("x-uas-activation-key") ||
        undefined,
      platform:
        (typeof body.platform === "string" ? body.platform : "") ||
        req.headers.get("x-uas-platform") ||
        "web",
      appVersion:
        (typeof body.appVersion === "string" ? body.appVersion : "") ||
        req.headers.get("x-uas-app-version") ||
        "1.0.0",
      osVersion:
        (typeof body.osVersion === "string" ? body.osVersion : "") ||
        req.headers.get("x-uas-os-version") ||
        "",
      deviceLabel:
        (typeof body.deviceLabel === "string" ? body.deviceLabel : "") ||
        req.headers.get("x-uas-device-name") ||
        "",
      userId: actor.userId,
      userEmail: actor.user.email || undefined,
      userDisplay: actor.user.displayName || actor.user.name || actor.userDisplay,
      ipAddress,
      userAgent: req.headers.get("user-agent") || null,
      isTenantAdmin: actorIsTenantAdmin,
      pendingQueueCount:
        body.pendingQueueCount !== undefined ? Number(body.pendingQueueCount) : undefined,
      lastCursor: body.lastCursor !== undefined ? Number(body.lastCursor) : undefined,
      lastSyncError:
        typeof body.lastSyncError === "string" || body.lastSyncError === null
          ? (body.lastSyncError as string | null)
          : undefined,
      syncMode:
        body.syncMode === "MANUAL" || body.syncMode === "AUTO" ? body.syncMode : undefined,
    });

    const isBlocked =
      result.device.status === "REVOKED" ||
      result.device.status === "SUSPENDED" ||
      result.device.status === "REJECTED";
    const status = isBlocked ? 403 : 200;
    const responseDevice = actorIsTenantAdmin
      ? result.device
      : {
          ...result.device,
          activationKey: null,
          licenseKey: null,
          workspaceLicenseKey: null,
        };
    return NextResponse.json(
      {
        success: status === 200,
        pendingApproval: result.device.status === "PENDING_APPROVAL",
        code:
          result.device.status === "REVOKED"
            ? "DEVICE_REVOKED"
            : result.device.status === "REJECTED"
              ? "DEVICE_REJECTED"
              : result.device.status === "SUSPENDED"
                ? "DEVICE_LOCKED"
                : result.device.status === "PENDING_APPROVAL"
                  ? "PENDING_APPROVAL"
                  : undefined,
        clearCredentials: result.device.status === "REVOKED" || result.device.status === "REJECTED",
        device: responseDevice,
        latestCursor: result.latestCursor,
      },
      { status }
    );
  } catch (err) {
    if (err instanceof DeviceRegistrationError) {
      return NextResponse.json(
        {
          success: false,
          error: err.message,
          code: err.code,
        },
        { status: err.status }
      );
    }
    console.error("POST /api/devices error:", err);
    return jsonError("تعذر تسجيل أو تحديث الجهاز / Failed to register device", 500);
  }
});
