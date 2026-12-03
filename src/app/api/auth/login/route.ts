import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { getActiveTenantId, getTenantMetadata } from "@/lib/tenant";
import { ensureSqliteDatabaseReady, isSqliteRuntime } from "@/lib/sqliteBootstrap";
import {
  authenticateAndBuildSessionTx,
  verifyPassword,
} from "@/lib/serverBootstrap";
import { attachSessionCookie } from "@/lib/authSession";
import {
  evaluateLicenseGovernance,
  getUserSessionRevocation,
} from "@/lib/controlPanel/governanceStore";
import { isTenantAdminRole } from "@/lib/licensing/seatContext";
import { jsonError } from "@/lib/apiHelpers";

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    if (isSqliteRuntime()) {
      await ensureSqliteDatabaseReady();
    }
    const body = (await req.json()) as Record<string, unknown>;
    const userId = String(body.userId || "").trim();
    const identifier = String(body.identifier || body.email || body.username || "").trim();
    const password = String(body.password || "");
    const requestDeviceId = (
      req.headers.get("x-uas-device-id") ||
      (typeof body.deviceId === "string" ? body.deviceId : "") ||
      ""
    ).trim();

    if ((!userId && !identifier) || !password) {
      return jsonError("يرجى إدخال اسم المستخدم أو البريد الإلكتروني وكلمة المرور", 400);
    }

    const cleanId = identifier.trim();
    const user = userId
      ? await prisma.user.findFirst({
          where: {
            OR: [
              { id: userId },
              { email: userId.toLowerCase() },
              { username: userId },
              { username: userId.toLowerCase() },
              { name: userId },
            ],
          },
        })
      : await prisma.user.findFirst({
          where: {
            OR: [
              { id: cleanId },
              { email: cleanId.toLowerCase() },
              { username: cleanId },
              { username: cleanId.toLowerCase() },
              { name: cleanId },
            ],
          },
        });

    if (!user) {
      return jsonError("اسم المستخدم أو البريد الإلكتروني غير صحيح", 404);
    }

    if (user.active === false || user.isActive === false) {
      return NextResponse.json(
        {
          error: "الحساب موقوف. يرجى مراجعة مدير النظام العام",
          code: "ACCOUNT_SUSPENDED",
        },
        { status: 403 }
      );
    }

    const activeTenantId = getActiveTenantId();
    const userRevocation = getUserSessionRevocation(activeTenantId, user.id);
    if (userRevocation?.blockSignIn) {
      return NextResponse.json(
        {
          error: "تم إلغاء صلاحية الدخول لهذا الحساب من لوحة تحكم المنصة / Account sign-in blocked by platform administrator",
          code: "ACCOUNT_REVOKED",
        },
        { status: 403 }
      );
    }

    if (activeTenantId !== "default") {
      const tenantMeta = getTenantMetadata(activeTenantId);
      const govCheck = evaluateLicenseGovernance({
        slug: tenantMeta?.slug || activeTenantId,
        licenseId: tenantMeta?.licenseId || null,
        registryStatus: tenantMeta?.status || null,
      });
      if (!govCheck.allowed) {
        return NextResponse.json(
          {
            error: govCheck.error,
            code: govCheck.code || `LICENSE_${govCheck.status}`,
          },
          { status: 403 }
        );
      }
    }

    if (!verifyPassword(password, user.passwordHash)) {
      return jsonError("كلمة المرور غير صحيحة", 401);
    }

    const isAdminUser = isTenantAdminRole(user.role);
    let deviceApprovalStatus: string | undefined;

    if (requestDeviceId) {
      try {
        const deviceRow = await prisma.tenantDevice.findUnique({
          where: { deviceId: requestDeviceId },
          select: { status: true },
        });
        if (deviceRow?.status === "REVOKED") {
          return NextResponse.json(
            {
              error:
                "🔒 تم إلغاء صلاحية هذا الجهاز نهائياً — يرجى إعادة التفعيل أو مراجعة مدير النظام / Device revoked by administrator",
              code: "DEVICE_REVOKED",
              clearCredentials: true,
            },
            { status: 403 }
          );
        }
        if (deviceRow?.status === "REJECTED" && !isAdminUser) {
          return NextResponse.json(
            {
              error:
                "🔒 تم رفض طلب تفعيل هذا الجهاز من لوحة تحكم المنشأة / Device request rejected by administrator",
              code: "DEVICE_REJECTED",
              clearCredentials: true,
            },
            { status: 403 }
          );
        }
        if (deviceRow?.status === "SUSPENDED" && !isAdminUser) {
          return NextResponse.json(
            {
              error:
                "🔒 هذا الجهاز موقوف مؤقتاً من لوحة تحكم المنشأة / Device suspended by administrator",
              code: "DEVICE_LOCKED",
            },
            { status: 403 }
          );
        }
        if (deviceRow?.status === "PENDING_APPROVAL" && !isAdminUser) {
          deviceApprovalStatus = "PENDING_APPROVAL";
        }
      } catch {
        // Ignore if TenantDevice table does not exist in minimal test DB
      }
    }

    const sessionData = await authenticateAndBuildSessionTx(user, activeTenantId, {
      plainPassword: password,
      deviceId: requestDeviceId || null,
    });

    const response = NextResponse.json(
      {
        ...sessionData,
        ...(deviceApprovalStatus ? { deviceApprovalStatus } : {}),
      },
      {
        headers: {
          "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0",
        },
      }
    );
    attachSessionCookie(response, sessionData.sessionToken);
    return response;
  } catch (error) {
    console.error("POST /api/auth/login error:", error);
    return jsonError("تعذر تسجيل الدخول", 500);
  }
});
