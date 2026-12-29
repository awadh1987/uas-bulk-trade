import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { corsOptionsResponse, jsonError } from "@/lib/apiHelpers";
import { ensurePortalSchemaReady } from "@/lib/clientPortal/ensurePortalSchema";
import {
  attachClientSessionCookie,
  clearClientSessionCookie,
  issueClientPortalToken,
  resolveRequestTenantScope,
} from "@/lib/clientPortal/clientAuth";
import { authenticateClientPortalAccount, resolveClientSectorAccess } from "@/lib/clientPortal/portalService";
import {
  consumeSlidingRateLimit,
  extractTrustedClientIp,
} from "@/lib/security/clientIp";

const PORTAL_LOGIN_WINDOW_MS = 15 * 60 * 1000;
const PORTAL_LOGIN_IP_LIMIT = 30;
const PORTAL_LOGIN_ACCOUNT_LIMIT = 10;

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    const scope = resolveRequestTenantScope(req);
    await ensurePortalSchemaReady(scope.tenantSlug);
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const identifier = String(body.identifier || body.phone || body.email || "");
    const password = String(body.password || "");
    if (!identifier.trim() || !password) {
      return jsonError("يرجى إدخال رقم الجوال أو البريد الإلكتروني وكلمة المرور", 400);
    }

    const clientIp = extractTrustedClientIp(req, "unknown");
    const acctKey = identifier.trim().toLowerCase().slice(0, 160);
    const ipRate = consumeSlidingRateLimit(
      `portal-login:ip:${scope.tenantSlug}:${clientIp}`,
      PORTAL_LOGIN_IP_LIMIT,
      PORTAL_LOGIN_WINDOW_MS
    );
    const acctRate = consumeSlidingRateLimit(
      `portal-login:acct:${scope.tenantSlug}:${acctKey}`,
      PORTAL_LOGIN_ACCOUNT_LIMIT,
      PORTAL_LOGIN_WINDOW_MS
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

    const { sessionVersion, ...baseAccount } = await authenticateClientPortalAccount({
      identifier,
      password,
      tenantSlug: scope.tenantSlug,
      tenantId: scope.tenantId,
    });
    const account = { ...baseAccount, ...(await resolveClientSectorAccess(baseAccount)) };
    const token = issueClientPortalToken({
      clientAccountId: account.id,
      globalClientId: account.globalClientId,
      customerId: account.customerId,
      tenantId: scope.tenantId,
      tenantSlug: scope.tenantSlug,
      phone: account.phone,
      displayName: account.fullName,
      sessionVersion,
    });

    const res = NextResponse.json({
      success: true,
      tenantSlug: scope.tenantSlug,
      account,
      token,
    });
    return attachClientSessionCookie(res, token, req, scope.tenantSlug);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "تعذر تسجيل الدخول";
    const isRejectedOrSuspended =
      msg.includes("رفض") || msg.includes("تعليق") || msg.includes("أرشفة");
    const isAuthRejection =
      isRejectedOrSuspended ||
      msg.includes("بيانات الدخول غير صحيحة") ||
      msg.includes("يرجى إدخال") ||
      msg.includes("قيد المراجعة") ||
      msg.includes("الموافقة");
    if (!isAuthRejection) {
      console.error("POST /api/client-portal/login error:", err);
      return jsonError("تعذر إتمام تسجيل الدخول حالياً، يرجى المحاولة لاحقاً", 500);
    }
    const status = isRejectedOrSuspended ? 403 : 401;
    return jsonError(msg, status);
  }
});

export const DELETE = withTenantRoute(async function DELETE(req: NextRequest) {
  const scope = resolveRequestTenantScope(req);
  const res = NextResponse.json({ success: true });
  return clearClientSessionCookie(res, req, scope.tenantSlug);
});
