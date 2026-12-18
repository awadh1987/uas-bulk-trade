import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import { getActiveTenantSlug } from "@/lib/tenant";
import {
  dispatchSignedWebhook,
  enforceWorkspaceWebhookIsolation,
  ensureWorkspaceWebhookTables,
  recordWebhookAudit,
  serializeDeliveryRow,
} from "@/lib/workspaceWebhooks";

export const dynamic = "force-dynamic";

export const POST = withTenantRoute(async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const body = (await req.clone().json().catch(() => ({}))) as Record<string, unknown>;
    const auth = await authorizeApiAction(body, req, { moduleId: "system", action: "settings" });
    if (!auth.ok) return auth.response;
    const blocked = enforceWorkspaceWebhookIsolation(auth.actor);
    if (blocked) return blocked;

    await ensureWorkspaceWebhookTables();
    const slug = getActiveTenantSlug();
    const { id } = await context.params;
    const rows = (await prisma.$queryRaw`
      SELECT id, name, target_url, signing_secret
      FROM workspace_webhooks
      WHERE id = ${id} AND workspace_slug = ${slug}
      LIMIT 1
    `) as Record<string, unknown>[];
    if (!rows.length) {
      return NextResponse.json({ error: "نقطة الويب هوك غير موجودة / Webhook not found" }, { status: 404 });
    }
    const wh = rows[0];
    const deliveryId = `dlv_${crypto.randomBytes(9).toString("hex")}`;
    const rowId = `wdr_${crypto.randomBytes(8).toString("hex")}`;
    const now = new Date().toISOString();
    const payload = {
      id: deliveryId,
      event: "webhook.test",
      workspace: slug,
      timestamp: now,
      test: true,
      data: {
        webhookId: String(wh.id),
        webhookName: String(wh.name || ""),
        message: "Signed Trading-YE workspace webhook test event",
      },
    };

    const result = await dispatchSignedWebhook({
      url: String(wh.target_url || ""),
      secret: String(wh.signing_secret || ""),
      eventType: "webhook.test",
      payload,
      deliveryId,
    });
    const status = result.ok ? "delivered" : "failed";

    await prisma.$executeRaw`
      INSERT INTO workspace_webhook_deliveries (
        id, delivery_id, webhook_id, workspace_slug, event_type, payload_json,
        response_status, latency_ms, error_message, attempt_count, status, created_at
      ) VALUES (
        ${rowId}, ${deliveryId}, ${id}, ${slug}, ${"webhook.test"}, ${JSON.stringify(payload)},
        ${result.statusCode}, ${result.latencyMs}, ${result.errorMessage}, ${1}, ${status}, ${now}
      )
    `;
    await prisma.$executeRaw`
      UPDATE workspace_webhooks
      SET last_status_code = ${result.statusCode}, last_latency_ms = ${result.latencyMs},
          last_error = ${result.errorMessage}, last_triggered_at = ${now}, updated_at = ${now}
      WHERE id = ${id} AND workspace_slug = ${slug}
    `;

    await recordWebhookAudit(
      auth.actor,
      "اختبار نقطة ويب هوك / Test Webhook",
      `WorkspaceWebhook:${id}`,
      `Dispatched test event ${deliveryId} -> ${status} (HTTP ${result.statusCode ?? "ERR"}, ${result.latencyMs}ms)`
    );

    const saved = (await prisma.$queryRaw`
      SELECT id, delivery_id, webhook_id, workspace_slug, event_type, response_status,
             latency_ms, error_message, attempt_count, status, created_at
      FROM workspace_webhook_deliveries
      WHERE id = ${rowId}
      LIMIT 1
    `) as Record<string, unknown>[];

    return NextResponse.json({
      ok: true,
      delivered: result.ok,
      delivery: serializeDeliveryRow(saved[0] || {}),
    });
  } catch (err) {
    console.error("POST /api/workspace/webhooks/[id]/test error:", err);
    return jsonError("تعذر إرسال الحدث التجريبي / Failed to dispatch test webhook", 500);
  }
});
