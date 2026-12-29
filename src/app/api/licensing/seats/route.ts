import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { ensureSqliteDatabaseReady, isSqliteRuntime } from "@/lib/sqliteBootstrap";
import { getRuntimeConfig } from "@/lib/runtimeMode";
import { getMachineHwid } from "@/lib/licensing/hwid";
import { loadInstalledLicense, verifyLicense } from "@/lib/licensing/verifier";
import { isCompanyLockedPayload } from "@/lib/licensing/licenseSchema";
import { createPrismaSeatStore } from "@/lib/licensing/prismaSeatStore";
import { createPrismaProfileRepo } from "@/lib/licensing/companyLockServer";
import { enforceActivationPolicy } from "@/lib/licensing/activationPolicy";
import {
  isLoopbackRequest,
  resolveSeatHwid,
  resolveTenantSeatActor,
} from "@/lib/licensing/seatContext";
import {
  getSeatUsage,
  normalizePlatform,
  normalizeSeatHwid,
  normalizeUserEmail,
  seatPolicyFromLicense,
  summarizeSeatUsage,
  toDeviceRequestSummary,
} from "@/lib/licensing/seatService";
import { ensureTenantDeviceColumns, resolveWorkspaceActivationInfo } from "@/lib/devices/deviceService";
import { forbiddenError } from "@/lib/apiHelpers";

export const dynamic = "force-dynamic";

function noLicense() {
  return NextResponse.json(
    {
      success: false,
      code: "LICENSE_MISSING",
      error: "المنظومة غير مفعلة بترخيص رسمي. / System is not activated with a valid license.",
    },
    { status: 403 }
  );
}

/** Seat usage for the installed license. Full user/device details & pending requests are returned to tenant admins only. */
export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    if (isSqliteRuntime()) {
      await ensureSqliteDatabaseReady();
    }
    const { license } = loadInstalledLicense();
    if (!license) return noLicense();
    if (!isCompanyLockedPayload(license)) {
      return NextResponse.json({ success: true, seat_managed: false });
    }

    const seatActor = await resolveTenantSeatActor(req);
    if (seatActor.tenantMismatch || seatActor.spoofAttempt) {
      return forbiddenError("⛔ رفض أمني: الرمز غير مصرح لهذه المنشأة / Cross-tenant session denied");
    }
    if (seatActor.deviceRevoked) {
      return NextResponse.json(
        {
          success: false,
          code: "DEVICE_REVOKED",
          clearCredentials: true,
          error: "🔒 تم إلغاء صلاحية هذا الجهاز نهائياً من قِبل مدير المنشأة / Device revoked by administrator",
        },
        { status: 403 }
      );
    }
    if (!seatActor.authenticated) {
      return NextResponse.json(
        {
          success: false,
          code: "AUTH_REQUIRED",
          error: "يجب تسجيل الدخول لعرض بيانات المقاعد / Authentication required.",
        },
        { status: 401 }
      );
    }

    const policy = seatPolicyFromLicense(license);
    const usage = await getSeatUsage(createPrismaSeatStore(), license.license_id, policy);
    const canManage = seatActor.isTenantAdmin;

    const selfEmail = normalizeUserEmail(seatActor.actor?.email || "");
    const myRequests =
      !canManage && selfEmail
        ? (usage.deviceRequests ?? []).filter((r) => r.userEmail === selfEmail)
        : undefined;

    return NextResponse.json({
      success: true,
      seat_managed: true,
      company_name: license.company_name,
      license_id: license.license_id,
      can_manage: canManage,
      usage: canManage ? usage : summarizeSeatUsage(usage),
      ...(myRequests ? { my_requests: myRequests } : {}),
    });
  } catch (err) {
    console.error("GET /api/licensing/seats error:", err);
    return NextResponse.json({ success: false, error: "تعذر تحميل المقاعد. / Failed to load seats." }, { status: 500 });
  }
});

/**
 * Bind (or refresh) the seat of the signed-in user on this device.
 * Tenant admins (ADMIN / tenant-confined SUPER_ADMIN) get unlimited devices/browsers.
 * Standard users auto-bind their 1st device and queue 2nd+ hardware devices as PENDING_APPROVAL.
 * Body: { userEmail, platform?: "windows"|"android"|"web", clientType?, deviceId?, deviceName? }
 */
export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    if (isSqliteRuntime()) {
      await ensureSqliteDatabaseReady();
    }
    const body = (await req.json()) as Record<string, unknown>;

    const { license } = loadInstalledLicense();
    if (!license) return noLicense();

    const runtime = getRuntimeConfig();
    const verification = verifyLicense(license, runtime.mode);
    if (!verification.valid) {
      return NextResponse.json(
        { success: false, code: `LICENSE_${verification.status}`, error: verification.error },
        { status: 403 }
      );
    }

    if (!isCompanyLockedPayload(license)) {
      return NextResponse.json({ success: true, seat_managed: false, license });
    }

    const rawPlatform = String(body.platform ?? "windows").trim().toLowerCase();
    const clientType =
      rawPlatform === "web" || String(body.clientType ?? "").trim().toLowerCase() === "web"
        ? "web"
        : "native";
    const platform = rawPlatform === "web" ? "windows" : normalizePlatform(rawPlatform);
    if (!platform) {
      return NextResponse.json(
        { success: false, code: "INVALID_REQUEST", error: "منصة غير صالحة / Invalid platform (windows | android)." },
        { status: 400 }
      );
    }

    const rawBodyEmail = typeof body.userEmail === "string" ? body.userEmail : "";
    const seatActor = await resolveTenantSeatActor(req, body, rawBodyEmail);
    if (seatActor.tenantMismatch || seatActor.spoofAttempt) {
      return forbiddenError("⛔ رفض أمني: الرمز غير مصرح لهذه المنشأة / Cross-tenant session denied");
    }
    if (seatActor.deviceRevoked) {
      return NextResponse.json(
        {
          success: false,
          code: "DEVICE_REVOKED",
          clearCredentials: true,
          error: "🔒 تم إلغاء صلاحية هذا الجهاز نهائياً من قِبل مدير المنشأة / Device revoked by administrator",
        },
        { status: 403 }
      );
    }
    if (!seatActor.authenticated || !seatActor.actor) {
      return NextResponse.json(
        {
          success: false,
          code: "AUTH_REQUIRED",
          error: "يجب تسجيل الدخول لربط الجهاز / Authentication required.",
        },
        { status: 401 }
      );
    }

    const callerEmailNorm = normalizeUserEmail(seatActor.actor.email || "");
    const requestedEmailNorm = normalizeUserEmail(rawBodyEmail);
    if (!seatActor.isTenantAdmin) {
      if (requestedEmailNorm && requestedEmailNorm !== callerEmailNorm) {
        return forbiddenError("⛔ غير مصرح بربط جهاز لحساب مستخدم آخر / Cannot bind a seat for another user.");
      }
    }
    const userEmail = seatActor.isTenantAdmin
      ? requestedEmailNorm || callerEmailNorm
      : callerEmailNorm;

    const hwid = resolveSeatHwid(req, platform, body.deviceId, {
      clientType,
      licenseId: license.license_id,
      userEmail,
    });
    if (!hwid) {
      return NextResponse.json(
        { success: false, code: "INVALID_REQUEST", error: "معرّف الجهاز مطلوب / deviceId is required." },
        { status: 400 }
      );
    }

    const userAgent = (req.headers.get("user-agent") || "").trim();
    const ipAddress =
      (req.headers.get("x-forwarded-for") || req.headers.get("x-real-ip") || "local")
        .split(",")[0]
        ?.trim() || "local";

    const result = await enforceActivationPolicy(
      {
        license,
        userEmail,
        platform,
        hwid,
        deviceName: typeof body.deviceName === "string" ? body.deviceName : undefined,
        userRole: seatActor.effectiveRole,
        unlimitedDevices: seatActor.unlimitedDevices,
        userAgent,
        ipAddress,
      },
      { profileRepo: createPrismaProfileRepo(), seatStore: createPrismaSeatStore() }
    );

    if (!result.ok) {
      return NextResponse.json({ success: false, code: result.code, error: result.error }, { status: result.status });
    }
    if (!result.seat) {
      return NextResponse.json(
        { success: false, code: "INVALID_REQUEST", error: "البريد الإلكتروني مطلوب / userEmail is required." },
        { status: 400 }
      );
    }

    const isPending = result.seat.status === "PENDING_APPROVAL";
    if (isPending && result.seat.deviceRequest) {
      try {
        await ensureTenantDeviceColumns();
        const ws = resolveWorkspaceActivationInfo();
        const normHwid = normalizeSeatHwid(hwid);
        const existingDev = await prisma.tenantDevice.findUnique({ where: { deviceId: normHwid } });
        if (!existingDev) {
          await prisma.tenantDevice.create({
            data: {
              deviceId: normHwid,
              tenantSlug: ws.tenantSlug,
              activationKey: ws.workspaceLicenseKey,
              platform,
              deviceLabel: result.seat.deviceRequest.deviceName || `${platform.toUpperCase()} Device`,
              userId: seatActor.actor?.userId ?? null,
              userEmail: normalizeUserEmail(userEmail),
              userDisplay: seatActor.actor?.userDisplay ?? null,
              ipAddress,
              status: "PENDING_APPROVAL",
              lastSeenAt: new Date(),
            },
          });
        } else if (!existingDev.tenantSlug || existingDev.tenantSlug === ws.tenantSlug) {
          await prisma.tenantDevice.update({
            where: { deviceId: normHwid },
            data: {
              status: existingDev.status === "REVOKED" ? "REVOKED" : "PENDING_APPROVAL",
              userEmail: normalizeUserEmail(userEmail),
              ipAddress,
              lastSeenAt: new Date(),
            },
          });
        }
      } catch {
        // Non-fatal if TenantDevice table is unavailable in minimal test DB
      }
    }

    const summaryUsage = summarizeSeatUsage(result.seat.usage);

    return NextResponse.json({
      success: true,
      seat_managed: true,
      seat_status: result.seat.status,
      ...(isPending
        ? {
            status: "PENDING_APPROVAL",
            pending_approval: true,
            message:
              "تم إرسال طلب تفعيل هذا الجهاز الإضافي وبانتظار موافقة مدير المنشأة. / Additional device request submitted and awaiting tenant administrator approval.",
            device_request: result.seat.deviceRequest
              ? toDeviceRequestSummary(result.seat.deviceRequest)
              : undefined,
          }
        : {}),
      license,
      binding: {
        user_email: result.seat.binding.userEmail,
        platform: result.seat.binding.platform,
        hwid: isPending ? result.seat.deviceRequest?.hwid || normalizeSeatHwid(hwid) : result.seat.binding.hwid,
        activated_at: result.seat.binding.activatedAt.toISOString(),
        last_seen_at: result.seat.binding.lastSeenAt.toISOString(),
      },
      usage: summaryUsage,
      local_device: isLoopbackRequest(req) && platform === "windows" ? getMachineHwid() : undefined,
    });
  } catch (err) {
    console.error("POST /api/licensing/seats error:", err);
    return NextResponse.json({ success: false, error: "تعذر ربط الجهاز. / Failed to bind device." }, { status: 500 });
  }
});
