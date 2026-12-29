import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { ensureSqliteDatabaseReady, isSqliteRuntime } from "@/lib/sqliteBootstrap";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import { emitNotification } from "@/lib/notifications/notificationService";
import {
  clearDeviceSessionRevocation,
  recordDeviceSessionRevocation,
} from "@/lib/controlPanel/governanceStore";
import { getActiveTenantId } from "@/lib/tenant";
import { loadInstalledLicense } from "@/lib/licensing/verifier";
import { isCompanyLockedPayload } from "@/lib/licensing/licenseSchema";
import {
  createPrismaSeatStore,
  ensureSeatDeviceRequestTable,
} from "@/lib/licensing/prismaSeatStore";
import { requireTenantSeatAdmin } from "@/lib/licensing/seatContext";
import {
  getSeatUsage,
  normalizePlatform,
  normalizeSeatHwid,
  normalizeUserEmail,
  reviewSeatDevice,
  seatPolicyFromLicense,
  toDeviceRequestSummary,
  type SeatDeviceReviewAction,
} from "@/lib/licensing/seatService";
import { ensureTenantDeviceColumns, resolveWorkspaceActivationInfo } from "@/lib/devices/deviceService";

export const dynamic = "force-dynamic";

const ALLOWED_ACTIONS: readonly SeatDeviceReviewAction[] = ["APPROVE", "REJECT", "REVOKE"];

function noSeatLicense() {
  return NextResponse.json(
    {
      success: false,
      code: "NOT_SEAT_MANAGED",
      error: "لا يوجد ترخيص بمقاعد مُدارة. / No seat-managed license installed.",
    },
    { status: 400 }
  );
}

/**
 * GET /api/licensing/seats/review
 * Tenant admin: lists bound seats, pending 2nd+ device requests, and review history for this tenant.
 */
export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    if (isSqliteRuntime()) {
      await ensureSqliteDatabaseReady();
    }
    const admin = await requireTenantSeatAdmin(req);
    if (!admin.ok) {
      if (admin.unauthenticated && !admin.tenantMismatch && !admin.spoofAttempt && !admin.deviceRevoked) {
        return NextResponse.json(
          {
            success: false,
            code: "AUTH_REQUIRED",
            error: "يجب تسجيل الدخول لإدارة طلبات الأجهزة / Authentication required.",
          },
          { status: 401 }
        );
      }
      return NextResponse.json(
        {
          success: false,
          code: "FORBIDDEN",
          error: admin.tenantMismatch
            ? "⛔ رفض أمني: الرمز غير مصرح لهذه المنشأة / Cross-tenant session denied"
            : "⛔ إدارة واعتماد الأجهزة محصورة بمدير المنشأة / Device review is restricted to tenant administrators.",
        },
        { status: 403 }
      );
    }

    const { license } = loadInstalledLicense();
    if (!license || !isCompanyLockedPayload(license)) return noSeatLicense();

    const policy = seatPolicyFromLicense(license);
    const usage = await getSeatUsage(createPrismaSeatStore(), license.license_id, policy);
    return NextResponse.json({
      success: true,
      license_id: license.license_id,
      company_name: license.company_name,
      usage,
    });
  } catch (err) {
    console.error("GET /api/licensing/seats/review error:", err);
    return NextResponse.json(
      { success: false, error: "تعذر تحميل طلبات الأجهزة. / Failed to load device approval queue." },
      { status: 500 }
    );
  }
});

async function handleReview(req: NextRequest) {
  try {
    if (isSqliteRuntime()) {
      await ensureSqliteDatabaseReady();
    }
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const admin = await requireTenantSeatAdmin(req, body);
    if (!admin.ok) {
      if (admin.unauthenticated && !admin.tenantMismatch && !admin.spoofAttempt && !admin.deviceRevoked) {
        return NextResponse.json(
          {
            success: false,
            code: "AUTH_REQUIRED",
            error: "يجب تسجيل الدخول لمراجعة طلبات الأجهزة / Authentication required.",
          },
          { status: 401 }
        );
      }
      return NextResponse.json(
        {
          success: false,
          code: "FORBIDDEN",
          error: admin.tenantMismatch
            ? "⛔ رفض أمني: الرمز غير مصرح لهذه المنشأة / Cross-tenant session denied"
            : "⛔ اعتماد أو رفض أو إلغاء الأجهزة محصور بمدير المنشأة / Device review is restricted to tenant administrators.",
        },
        { status: 403 }
      );
    }

    const { license } = loadInstalledLicense();
    if (!license || !isCompanyLockedPayload(license)) return noSeatLicense();

    const action = String(body.action ?? "").trim().toUpperCase() as SeatDeviceReviewAction;
    if (!ALLOWED_ACTIONS.includes(action)) {
      return NextResponse.json(
        {
          success: false,
          code: "INVALID_REQUEST",
          error: `إجراء غير صالح (${ALLOWED_ACTIONS.join(" | ")}). / Invalid action.`,
        },
        { status: 400 }
      );
    }

    const userEmail = normalizeUserEmail(String(body.userEmail ?? body.user_email ?? ""));
    const platform = normalizePlatform(String(body.platform ?? ""));
    const targetHwid = normalizeSeatHwid(String(body.deviceId ?? body.hwid ?? ""));
    const deviceName = typeof body.deviceName === "string" ? body.deviceName.trim() : undefined;
    const reason = typeof body.reason === "string" ? body.reason.trim() : undefined;

    if (!userEmail || !platform || !targetHwid) {
      return NextResponse.json(
        {
          success: false,
          code: "INVALID_REQUEST",
          error: "userEmail و platform و deviceId مطلوبة. / userEmail, platform, and deviceId are required.",
        },
        { status: 400 }
      );
    }

    await ensureSeatDeviceRequestTable(prisma);
    await ensureTenantDeviceColumns().catch(() => undefined);

    const tenantId = getActiveTenantId();
    const ws = resolveWorkspaceActivationInfo(tenantId);
    const policy = seatPolicyFromLicense(license);
    const now = new Date();

    const result = await prisma.$transaction(async (tx) => {
      const reviewRes = await reviewSeatDevice(
        createPrismaSeatStore(tx, prisma),
        policy,
        {
          licenseId: license.license_id,
          userEmail,
          platform,
          deviceId: targetHwid,
          deviceName,
          action,
          reviewedBy: admin.actor.userDisplay,
          reviewNote: reason ?? null,
        },
        now
      );

      // Keep TenantDevice in sync when a matching device record exists in this tenant
      try {
        const existingDev = await tx.tenantDevice.findUnique({ where: { deviceId: targetHwid } });
        if (existingDev && (!existingDev.tenantSlug || existingDev.tenantSlug === ws.tenantSlug)) {
          await tx.tenantDevice.update({
            where: { deviceId: targetHwid },
            data: {
              status:
                action === "APPROVE"
                  ? "ACTIVE"
                  : action === "REJECT"
                    ? "REJECTED"
                    : "REVOKED",
              pendingCommand: action === "APPROVE" ? null : "WIPE_CREDENTIALS",
              ...(action === "APPROVE" ? {} : { pendingCommandAt: now }),
            },
          });
        }
      } catch {
        // Non-fatal if TenantDevice table is unavailable in minimal test DB
      }

      const actionType =
        action === "APPROVE"
          ? "اعتماد جهاز إضافي للترخيص (Approve Seat Device)"
          : action === "REJECT"
            ? "رفض طلب جهاز إضافي للترخيص (Reject Seat Device)"
            : "إلغاء صلاحية جهاز ترخيص (Revoke Seat Device)";

      await appendAuditLogTx(tx, {
        userId: admin.actor.userId,
        userDisplay: admin.actor.userDisplay,
        userRole: admin.actor.userRole,
        actionType,
        entityReference: `LicenseSeatDevice:${license.license_id}:${targetHwid}`,
        details: [
          `tenant=${ws.tenantSlug}`,
          `license=${license.license_id}`,
          `user=${userEmail}`,
          `platform=${platform}`,
          `deviceId=${targetHwid}`,
          `action=${action}`,
          `reviewer=${admin.actor.userDisplay}`,
          `reviewedAt=${now.toISOString()}`,
          ...(reason ? [`reason=${reason}`] : []),
        ].join(" | "),
      });

      try {
        await emitNotification(
          {
            eventType: action === "APPROVE" ? "SYSTEM_ALERT" : "DEVICE_LOCKED",
            channel: "security",
            severity: action === "APPROVE" ? "INFO" : "CRITICAL",
            titleAr:
              action === "APPROVE"
                ? `تم اعتماد الجهاز الإضافي (${targetHwid})`
                : action === "REJECT"
                  ? `تم رفض طلب الجهاز الإضافي (${targetHwid})`
                  : `تم إلغاء صلاحية الجهاز (${targetHwid})`,
            titleEn:
              action === "APPROVE"
                ? `Additional Device Approved (${targetHwid})`
                : action === "REJECT"
                  ? `Additional Device Rejected (${targetHwid})`
                  : `Device Seat Revoked (${targetHwid})`,
            messageAr: `${userEmail} • ${platform} • ${admin.actor.userDisplay}`,
            messageEn: `${action} for ${userEmail} (${platform}/${targetHwid}) by ${admin.actor.userDisplay}`,
            targetTab: "system",
            targetEntityType: "LicenseSeatDeviceRequest",
            targetEntityId: targetHwid,
            actorUserId: admin.actor.userId,
            metadata: {
              tenantSlug: ws.tenantSlug,
              licenseId: license.license_id,
              userEmail,
              platform,
              deviceId: targetHwid,
              action,
              reviewedBy: admin.actor.userDisplay,
              reviewedAt: now.toISOString(),
            },
          },
          tx
        );
      } catch {
        // Notification emission is non-fatal
      }

      return reviewRes;
    });

    if (action === "APPROVE") {
      clearDeviceSessionRevocation(tenantId, targetHwid);
    } else {
      recordDeviceSessionRevocation(tenantId, targetHwid, {
        reason: reason || `Seat device ${action.toLowerCase()} by ${admin.actor.userDisplay}`,
        updatedBy: admin.actor.userDisplay,
      });
    }

    return NextResponse.json({
      success: true,
      action,
      device_request: toDeviceRequestSummary(result.deviceRequest),
      binding: result.binding
        ? {
            user_email: result.binding.userEmail,
            platform: result.binding.platform,
            hwid: result.binding.hwid,
            active: result.binding.active,
            last_seen_at: result.binding.lastSeenAt.toISOString(),
          }
        : null,
      usage: result.usage,
    });
  } catch (err) {
    console.error("POST /api/licensing/seats/review error:", err);
    return NextResponse.json(
      { success: false, error: "تعذر تنفيذ مراجعة الجهاز. / Failed to review device request." },
      { status: 500 }
    );
  }
}

export const POST = withTenantRoute(handleReview);
export const PATCH = withTenantRoute(handleReview);
