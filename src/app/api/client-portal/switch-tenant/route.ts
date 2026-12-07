import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { corsOptionsResponse, jsonError } from "@/lib/apiHelpers";
import { ensurePortalSchemaReady } from "@/lib/clientPortal/ensurePortalSchema";
import {
  attachClientSessionCookie,
  issueClientPortalToken,
  resolveAuthenticatedClient,
} from "@/lib/clientPortal/clientAuth";
import { sanitizeClientAccount } from "@/lib/clientPortal/portalService";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

/**
 * POST /api/client-portal/switch-tenant
 * Cross-tenant switching and quick-join from the client portal are disabled (`403`).
 * Only allows switching between the authenticated client's own ACTIVE sub-accounts
 * within the current tenant (`auth.scope.tenantSlug`).
 */
export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    const auth = await resolveAuthenticatedClient(req);
    if (!auth.ok) return jsonError(auth.error, auth.status);

    const activeSlug = auth.scope.tenantSlug.toLowerCase();
    await ensurePortalSchemaReady(activeSlug);

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const rawTargetSlug = String(body.targetTenantSlug || body.tenantSlug || "")
      .trim()
      .toLowerCase();
    const joinIfMissing = Boolean(body.joinIfMissing);
    const targetClientAccountId = String(body.targetClientAccountId || body.clientAccountId || "").trim();

    if (joinIfMissing || (rawTargetSlug && rawTargetSlug !== activeSlug)) {
      return NextResponse.json(
        {
          error:
            "⛔ التبديل أو الانضمام إلى منشأة أخرى غير متاح من بوابة العملاء — البوابة محصورة بالمنشأة الحالية فقط.",
          code: "CROSS_TENANT_SWITCH_DISABLED",
        },
        { status: 403 }
      );
    }

    const orClauses: Array<Record<string, unknown>> = [{ id: auth.account.id }];
    if (auth.account.globalClientId) {
      orClauses.push({ globalClientId: auth.account.globalClientId });
    }
    const cleanPhone = (auth.account.normalizedPhone || auth.account.phone || "").trim();
    if (cleanPhone) {
      orClauses.push({ normalizedPhone: cleanPhone });
    }
    const cleanEmail = (auth.account.normalizedEmail || auth.account.email || "").trim().toLowerCase();
    if (cleanEmail) {
      orClauses.push({ normalizedEmail: cleanEmail });
    }

    const targetAcc = targetClientAccountId
      ? await prisma.clientPortalAccount.findFirst({
          where: {
            id: targetClientAccountId,
            tenantSlug: activeSlug,
            archivedAt: null,
            OR: orClauses,
          },
        })
      : auth.account;

    if (!targetAcc) {
      return NextResponse.json(
        {
          error: "الحساب الفرعي المطلوب غير موجود ضمن هذه المنشأة",
          code: "SUB_ACCOUNT_NOT_FOUND",
        },
        { status: 404 }
      );
    }

    if (targetAcc.status === "REJECTED") {
      return jsonError(targetAcc.rejectedReason || "تم رفض هذا الحساب في المنشأة", 403);
    }
    if (targetAcc.status === "SUSPENDED") {
      return jsonError("تم تعليق هذا الحساب في المنشأة", 403);
    }

    let creditLimit = 0;
    if (targetAcc.customerId) {
      const cust = await prisma.customer.findUnique({
        where: { id: targetAcc.customerId },
        select: { creditLimit: true },
      });
      creditLimit = Number(cust?.creditLimit || 0);
    }

    const sanitized = sanitizeClientAccount(targetAcc, creditLimit);
    const token = issueClientPortalToken({
      clientAccountId: sanitized.id,
      globalClientId: sanitized.globalClientId || auth.account.globalClientId,
      customerId: sanitized.customerId,
      tenantId: auth.scope.tenantId,
      tenantSlug: activeSlug,
      phone: sanitized.phone,
      displayName: sanitized.fullName,
      sessionVersion: targetAcc.sessionVersion ?? 1,
    });

    const res = NextResponse.json({
      success: true,
      tenantSlug: activeSlug,
      tenantId: auth.scope.tenantId,
      account: sanitized,
      token,
    });
    return attachClientSessionCookie(res, token, req, activeSlug);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "تعذر التبديل إلى الحساب الفرعي المحدد";
    return jsonError(msg, 400);
  }
});
