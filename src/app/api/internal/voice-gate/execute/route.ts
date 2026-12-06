import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { ensureSqliteDatabaseReady } from "@/lib/sqliteBootstrap";
import { authorizeApiAction, forbiddenError, jsonError } from "@/lib/apiHelpers";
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

  function timingSafeBearerEqual(authHeader: string, expectedToken: string): boolean {
    const expected = `Bearer ${expectedToken}`;
    const a = Buffer.from(authHeader, "utf8");
    const b = Buffer.from(expected, "utf8");
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  export const POST = withTenantRoute(async function POST(req: NextRequest) {
    const expectedToken = asTrimmedString(process.env.TRADING_YE_GATE_TOKEN);
      if (expectedToken.length < 16) {
        return NextResponse.json(
          { ok: false, error: "voice_gate_token_not_configured" },
          { status: 503 }
        );
      }

      const authHeader = asTrimmedString(req.headers.get("authorization"));
      if (!timingSafeBearerEqual(authHeader, expectedToken)) {
        return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
      }

      let body: Record<string, unknown> = {};
      try {
        body = (await req.json()) as Record<string, unknown>;
      } catch {
        return NextResponse.json({ ok: false, error: "invalid_json" }, { status: 400 });
      }

      // Require a verified staff session (no hardcoded SUPERADMIN / ADMIN fallback!)
      const actorAuth = await authorizeApiAction(body, req, {
        moduleId: "system",
        action: "edit",
      });
      if (!actorAuth.ok) {
        return actorAuth.response;
      }
      const actor = actorAuth.actor;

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
          if (actor.userRole !== "SUPER_ADMIN") {
            return forbiddenError("⛔ تجاوز الدفع وإنشاء المستأجرين محصور بمدير النظام العام (SUPER_ADMIN)");
          }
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
        {
              email: actor.user?.username || actor.userId || "superadmin",
              role: "SUPER_ADMIN",
            }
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
          if (actor.userRole !== "SUPER_ADMIN") {
            return forbiddenError("⛔ إصدار تراخيص المستأجرين محصور بمدير النظام العام (SUPER_ADMIN)");
          }
          const issued = await issueSuperadminTenantLicense({
            slug,
            companyName: asTrimmedString(body.companyName) || slug,
            plan: asTrimmedString(body.plan) || "starter",
            validityDays: typeof body.validityDays === "number" ? body.validityDays : 30,
            reason: reason.slice(0, 500),
            actor: {
              email: actor.user?.username || actor.userId || "superadmin",
              role: "SUPER_ADMIN",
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

        if (!actor.userId) {
          return jsonError("ACTOR_REQUIRED", 401);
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
            userId: actor.userId,
            userName: actor.userDisplay,
            userRole: actor.userRole,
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
  });
