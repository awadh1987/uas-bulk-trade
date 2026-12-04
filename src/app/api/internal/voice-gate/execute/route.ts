import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { ensureSqliteDatabaseReady } from "@/lib/sqliteBootstrap";
import { submitApprovalRequest } from "@/lib/approvalEngine";
import { registerTenantWithoutPayment } from "@/lib/billing/registrationOverride";
import { SubscriptionError, toPublicOrder } from "@/lib/billing/subscriptionService";
import {
  issueSuperadminTenantLicense,
  SuperadminValidationError,
} from "@/lib/licensing/superadminLicenseService";

export const dynamic = "force-dynamic";

function asTrimmedString(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

export async function POST(req: NextRequest) {
  const expectedToken = asTrimmedString(process.env.TRADING_YE_GATE_TOKEN);
  if (expectedToken) {
    const authHeader = asTrimmedString(req.headers.get("authorization"));
    if (authHeader !== `Bearer ${expectedToken}`) {
      return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
    }
  }

  let body: Record<string, unknown> = {};
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: "invalid_json" }, { status: 400 });
  }

  const executionId = `vg-exec-${Date.now()}`;
  const locale = asTrimmedString(body.locale) === "en" ? "en" : "ar";
  const scope = asTrimmedString(body.scope) || "trading-ye";
  const commandText = asTrimmedString(body.command);
  const executeAction = body.executeAction === true;
  const actionKind = asTrimmedString(body.action || body.kind).toLowerCase();

  try {
    await ensureSqliteDatabaseReady();

    const slug = asTrimmedString(body.slug || body.tenantSlug || body.preferredSlug).toLowerCase();
    const reason =
      asTrimmedString(body.reason) ||
      (commandText ? `Voice gate approved command: ${commandText}` : "Voice gate approved operation");

    if (executeAction && (actionKind === "register_override" || actionKind === "billing_override") && slug) {
      const idempotencyKey =
        asTrimmedString(req.headers.get("idempotency-key") || body.idempotencyKey) ||
        `vg-${crypto.randomUUID()}`;
      const { order, created } = await registerTenantWithoutPayment(
        {
          idempotencyKey,
          plan: asTrimmedString(body.plan) || "starter",
          companyName: asTrimmedString(body.companyName) || slug,
          nameAr: asTrimmedString(body.nameAr) || undefined,
          nameEn: asTrimmedString(body.nameEn) || undefined,
          preferredSlug: slug,
          adminEmail: asTrimmedString(body.adminEmail) || `admin@${slug}.trading-ye.online`,
          reason: reason.length >= 10 ? reason.slice(0, 500) : `${reason} (voice-gate)`,
          validityDays: typeof body.validityDays === "number" ? body.validityDays : 30,
          users: typeof body.users === "number" ? body.users : undefined,
          branches: typeof body.branches === "number" ? body.branches : undefined,
        },
        { email: "voice-gate@trading-ye.local", role: "SUPERADMIN" }
      );
      const pubOrder = toPublicOrder(order);

      return NextResponse.json({
        ok: true,
        executionId,
        scope,
        locale,
        status: "subscription_order_processed",
        created,
        orderId: pubOrder.id,
        slug: pubOrder.slug || slug,
      });
    }

    if (executeAction && (actionKind === "issue_license" || actionKind === "license") && slug) {
      const issued = await issueSuperadminTenantLicense({
        slug,
        companyName: asTrimmedString(body.companyName) || slug,
        plan: asTrimmedString(body.plan) || "starter",
        validityDays: typeof body.validityDays === "number" ? body.validityDays : 30,
        reason: reason.slice(0, 500),
        actor: {
          email: "voice-gate@trading-ye.local",
          role: "SUPERADMIN",
        },
      });

      return NextResponse.json({
        ok: true,
        executionId,
        scope,
        locale,
        status: "license_issued",
        slug: issued.slug,
        expiresAt: issued.expiresAt,
      });
    }

    const amountBase = Number(body.amountBase ?? body.amount ?? 0) || 0;
    const currencyCode = (asTrimmedString(body.currencyCode || body.currency) || "USD").toUpperCase();
    const docNum = `VG-${Date.now().toString().slice(-6)}`;
    const summaryText = commandText || "إجراء معتمد عبر بوابة الصوت Trading-YE";

    const approvalReq = await submitApprovalRequest({
      module: asTrimmedString(body.module) || "LICENSING",
      actionType: "HIGH_VALUE_TRANSACTION",
      targetType: "VoiceGateCommand",
      targetId: executionId,
      documentNumber: docNum,
      summaryAr: summaryText.slice(0, 240),
      summaryEn: (asTrimmedString(body.summaryEn) || summaryText).slice(0, 240),
      amountBase,
      currencyCode,
      afterSnapshot: {
        executionId,
        scope,
        locale,
        command: commandText || null,
        slug: slug || null,
      },
      reasonAr: reason.slice(0, 500),
      actor: {
        userId: "voice-gate",
        userName: "voice-gate",
        userRole: "ADMIN",
      },
    });

    return NextResponse.json({
      ok: true,
      executionId,
      scope,
      locale,
      status: "queued_approval_request",
      approvalRequestId: approvalReq.id,
      requestNumber: approvalReq.requestNumber,
    });
  } catch (err) {
    if (err instanceof SuperadminValidationError) {
      return NextResponse.json(
        { ok: false, executionId, error: err.code || "validation_error", message: err.message },
        { status: err.status || 400 }
      );
    }
    if (err instanceof SubscriptionError) {
      const status =
        (err as { statusCode?: number; status?: number }).statusCode ??
        (err as { statusCode?: number; status?: number }).status ??
        400;
      return NextResponse.json(
        { ok: false, executionId, error: err.code || "subscription_error", message: err.message },
        { status }
      );
    }
    const message = err instanceof Error ? err.message : "voice_gate_execution_failed";
    console.error("[trading-ye-voice-gate] execution error:", err);
    return NextResponse.json({ ok: false, executionId, error: message }, { status: 500 });
  }
}
