import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import { normalizeRole } from "@/lib/permissions";
import { clearSessionCookies } from "@/lib/authSession";
import { resolveVerifiedActor, unauthorizedError } from "@/lib/apiHelpers";
import { recordUserSessionRevocation } from "@/lib/controlPanel/governanceStore";
import { getActiveTenantId } from "@/lib/tenant";
import { extractTrustedClientIp } from "@/lib/security/clientIp";

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  let body: Record<string, unknown> = {};
  try {
    body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  } catch {
    body = {};
  }

  const actor = await resolveVerifiedActor(body, req);
  if (!actor.authenticated || !actor.userId) {
    const unauth = unauthorizedError("يرجى تسجيل الدخول لإتمام تسجيل الخروج");
    clearSessionCookies(unauth);
    return unauth;
  }

  try {
    const targetUserId = actor.userId;
    const activeTenantId = getActiveTenantId();
    const ipAddress = extractTrustedClientIp(req, "unknown");

    // Server-side revocation so stolen/replayed cookies or bearer tokens issued before logout fail immediately
    recordUserSessionRevocation(activeTenantId, targetUserId, {
      blockSignIn: false,
      reason: "USER_LOGOUT",
      updatedBy: targetUserId,
    });

    const user = await prisma.user.findUnique({
      where: { id: targetUserId },
      select: { id: true, name: true, displayName: true, role: true },
    });

    if (user) {
      const resolvedRole = normalizeRole(user.role);
      const display = user.displayName || user.name;
      await prisma.$transaction(async (tx) => {
        await tx.auditLog.create({
          data: {
            userId: user.id,
            action: "USER_LOGOUT",
            entity: "User",
            entityId: user.id,
            details: {
              actorId: user.id,
              actorRole: resolvedRole,
              event: "USER_LOGOUT",
            },
            ipAddress: ipAddress === "unknown" ? null : ipAddress,
          },
        });

        await appendAuditLogTx(tx, {
          userId: user.id,
          userDisplay: `${display} (${resolvedRole})`,
          userRole: resolvedRole,
          actionType: "USER_LOGOUT",
          entityReference: user.id,
          details: `تم تسجيل الخروج بنجاح لحساب ${display}`,
        });
      });
    }
  } catch (err) {
    console.warn("POST /api/auth/logout audit log skipped:", err);
  }

  const res = NextResponse.json(
    { ok: true },
    {
      headers: {
        "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0",
      },
    }
  );
  clearSessionCookies(res);
  return res;
});

