import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import { getActiveTenantSlug } from "@/lib/tenant";
import {
  enforceWorkspaceWebhookIsolation,
  ensureWorkspaceWebhookTables,
  generateWebhookSecret,
  recordWebhookAudit,
  serializeDeliveryRow,
  serializeWebhookRow,
  validateWebhookTargetUrl,
  WORKSPACE_WEBHOOK_EVENTS,
} from "@/lib/workspaceWebhooks";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, { moduleId: "system", action: "view" });
    if (!auth.ok) return auth.response;
    const blocked = enforceWorkspaceWebhookIsolation(auth.actor);
    if (blocked) return blocked;

    await ensureWorkspaceWebhookTables();
    const slug = getActiveTenantSlug();
    const webhooks = (await prisma.$queryRaw`
      SELECT id, workspace_slug, name, description, target_url, events_json, signing_secret,
             is_enabled, last_status_code, last_latency_ms, last_error, last_triggered_at,
             created_by, created_at, updated_at
      FROM workspace_webhooks
      WHERE workspace_slug = ${slug}
      ORDER BY updated_at DESC
    `) as Record<string, unknown>[];

    const deliveries = (await prisma.$queryRaw`
      SELECT id, delivery_id, webhook_id, workspace_slug, event_type, response_status,
             latency_ms, error_message, attempt_count, status, created_at
      FROM workspace_webhook_deliveries
      WHERE workspace_slug = ${slug}
      ORDER BY created_at DESC
      LIMIT 25
    `) as Record<string, unknown>[];

    return NextResponse.json({
      ok: true,
      workspaceSlug: slug,
      webhooks: webhooks.map((r) => serializeWebhookRow(r)),
      deliveries: deliveries.map((r) => serializeDeliveryRow(r)),
    });
  } catch (err) {
    console.error("GET /api/workspace/webhooks error:", err);
    return jsonError("تعذر تحميل نقاط الويب هوك / Failed to load webhooks", 500);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    let body: Record<string, unknown>;
    try {
      body = (await req.clone().json()) as Record<string, unknown>;
    } catch {
      return jsonError("تنسيق JSON غير صالح / Invalid JSON payload", 400);
    }

    const auth = await authorizeApiAction(body, req, { moduleId: "system", action: "settings" });
    if (!auth.ok) return auth.response;
    const blocked = enforceWorkspaceWebhookIsolation(auth.actor);
    if (blocked) return blocked;

    await ensureWorkspaceWebhookTables();
    const slug = getActiveTenantSlug();
    const check = await validateWebhookTargetUrl(String(body.url || body.targetUrl || ""));
    if (!check.ok) {
      return NextResponse.json({ error: check.error, code: "INVALID_WEBHOOK_URL" }, { status: 400 });
    }

    const allowedSet = new Set<string>(WORKSPACE_WEBHOOK_EVENTS);
    const rawEvents = Array.isArray(body.events) ? body.events : [];
    const events = rawEvents.map((e) => String(e).trim()).filter((e) => allowedSet.has(e));
    const finalEvents = events.length > 0 ? events : ["order.created", "invoice.posted"];

    const name = String(body.name || "").trim().slice(0, 120) || new URL(check.url).hostname;
    const description = String(body.description || "").trim().slice(0, 320);
    const isEnabled = body.isEnabled === false ? 0 : 1;
    const id = `wh_${crypto.randomBytes(8).toString("hex")}`;
    const signingSecret = generateWebhookSecret();
    const now = new Date().toISOString();

    await prisma.$executeRaw`
      INSERT INTO workspace_webhooks (
        id, workspace_slug, name, description, target_url, events_json, signing_secret,
        is_enabled, last_error, created_by, created_at, updated_at
      ) VALUES (
        ${id}, ${slug}, ${name}, ${description}, ${check.url}, ${JSON.stringify(finalEvents)},
        ${signingSecret}, ${isEnabled}, ${""}, ${auth.actor.userDisplay || auth.actor.userId}, ${now}, ${now}
      )
    `;

    await recordWebhookAudit(
      auth.actor,
      "إنشاء نقطة ويب هوك / Create Webhook",
      `WorkspaceWebhook:${id}`,
      `Created webhook "${name}" (${check.url}) in workspace ${slug}`
    );

    const rows = (await prisma.$queryRaw`
      SELECT id, workspace_slug, name, description, target_url, events_json, signing_secret,
             is_enabled, last_status_code, last_latency_ms, last_error, last_triggered_at,
             created_by, created_at, updated_at
      FROM workspace_webhooks
      WHERE id = ${id} AND workspace_slug = ${slug}
      LIMIT 1
    `) as Record<string, unknown>[];

    return NextResponse.json(
      { ok: true, webhook: serializeWebhookRow(rows[0] || {}, signingSecret) },
      { status: 201 }
    );
  } catch (err) {
    console.error("POST /api/workspace/webhooks error:", err);
    return jsonError("تعذر إنشاء نقطة الويب هوك / Failed to create webhook", 500);
  }
});
