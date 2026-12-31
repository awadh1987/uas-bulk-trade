import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { getActiveTenantId, getTenantMetadata } from "@/lib/tenant";
import { ensureSqliteDatabaseReady, isSqliteRuntime } from "@/lib/sqliteBootstrap";
import {
  authenticateAndBuildSessionTx,
  hashPassword,
  verifyPassword,
} from "@/lib/serverBootstrap";
import { attachSessionCookie } from "@/lib/authSession";
import {
  evaluateLicenseGovernance,
  getUserSessionRevocation,
} from "@/lib/controlPanel/governanceStore";
import { isTenantAdminRole } from "@/lib/licensing/seatContext";
import { isAdminPortalRequestHeaders } from "@/lib/licensing/adminPortalHost";
import { isPlatformOwnerIdentity } from "@/lib/licensing/platformOwnerAuth";
import { isApexCloudHost } from "@/lib/tenant/edgeHostRouting";
import { jsonError } from "@/lib/apiHelpers";
import { logStructured } from "@/lib/observability/structuredLog";
import {
  consumeSlidingRateLimit,
  extractTrustedClientIp,
} from "@/lib/security/clientIp";

const DUMMY_LOGIN_HASH = hashPassword("trading-ye-dummy-timing-guard-v1");
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_IP_LIMIT = 30;
const LOGIN_ACCOUNT_LIMIT = 10;

function invalidCredentialsResponse() {
  return NextResponse.json(
    { error: "بيانات الدخول غير صحيحة" },
    {
      status: 401,
      headers: {
        "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0",
      },
    }
  );
}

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

    const activeTenantId = getActiveTenantId();
    const clientIp = extractTrustedClientIp(req, "unknown");
    const accountKey = (userId || identifier).toLowerCase().slice(0, 160);

    const ipRate = consumeSlidingRateLimit(
      `erp-login:ip:${activeTenantId}:${clientIp}`,
      LOGIN_IP_LIMIT,
      LOGIN_WINDOW_MS
    );
    const acctRate = consumeSlidingRateLimit(
      `erp-login:acct:${activeTenantId}:${accountKey}`,
      LOGIN_ACCOUNT_LIMIT,
      LOGIN_WINDOW_MS
    );
    if (!ipRate.allowed || !acctRate.allowed) {
      const retryAfter = Math.max(ipRate.retryAfterSec, acctRate.retryAfterSec);
      return NextResponse.json(
        {
          error: "تم تجاوز الحد المسموح لمحاولات تسجيل الدخول. يرجى المحاولة لاحقاً",
          code: "RATE_LIMITED",
        },
        {
          status: 429,
          headers: {
            "Retry-After": String(retryAfter),
            "Cache-Control": "no-store",
          },
        }
      );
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

    // Constant-time anti-enumeration: always run scrypt verification before returning 401
    const logFailedLogin = async (reason: string, matchedUserId?: string | null) => {
      logStructured("warn", "auth_login_failed", {
        reason,
        tenantId: activeTenantId,
        identifier: accountKey,
        ip: clientIp === "unknown" ? null : clientIp,
      });
      if (!matchedUserId) return;
      try {
        await prisma.auditLog.create({
          data: {
            userId: matchedUserId,
            action: "LOGIN_FAILED",
            entity: "User",
            entityId: matchedUserId,
            details: {
              identifier: accountKey,
              reason,
              tenantId: activeTenantId,
            },
            ipAddress: clientIp === "unknown" ? null : clientIp,
          },
        });
      } catch {
        // Non-fatal audit write fallback
      }
    };

    if (!user) {
      verifyPassword(password, DUMMY_LOGIN_HASH);
      await logFailedLogin("USER_NOT_FOUND");
      return invalidCredentialsResponse();
    }

    if (!verifyPassword(password, user.passwordHash)) {
      await logFailedLogin("INVALID_PASSWORD", user.id);
      return invalidCredentialsResponse();
    }

    // Strict host-to-account scope isolation:
    // Platform apex / adminportal hosts accept ONLY platform owner accounts.
    const reqEffectiveHost = req.headers.get("x-forwarded-host") || req.headers.get("host");
    const isPlatformHostLogin =
      activeTenantId === "default" &&
      (isAdminPortalRequestHeaders(req.headers) || isApexCloudHost(reqEffectiveHost));
    if (
      isPlatformHostLogin &&
      !isPlatformOwnerIdentity({
        role: user.role,
        email: user.email,
        username: user.username,
      })
    ) {
      await logFailedLogin("HOST_ROLE_MISMATCH", user.id);
      return NextResponse.json(
        {
          error: "هذا الحساب غير مخول بالدخول إلى لوحة تحكم المنصة / Account not authorized for platform administration",
          code: "HOST_ROLE_MISMATCH",
        },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }

    // Only disclose account/license/device status AFTER password verification succeeds
    if (user.active === false || user.isActive === false) {
      return NextResponse.json(
        {
          error: "الحساب موقوف. يرجى مراجعة مدير النظام العام",
          code: "ACCOUNT_SUSPENDED",
        },
        { status: 403 }
      );
    }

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
