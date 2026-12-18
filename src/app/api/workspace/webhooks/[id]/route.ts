import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import { getActiveTenantSlug } from "@/lib/tenant";
import {
  enforceWorkspaceWebhookIsolation,
  ensureWorkspaceWebhookTables,
  recordWebhookAudit,
  serializeWebhookRow,
  validateWebhookTargetUrl,
  WORKSPACE_WEBHOOK_EVENTS,
} from "@/lib/workspaceWebhooks";

export const dynamic = "force-dynamic";

export const PATCH = withTenantRoute(async function PATCH(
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
    const existingRows = (await prisma.$queryRaw`
      SELECT id, workspace_slug, name, description, target_url, events_json, signing_secret, is_enabled
      FROM workspace_webhooks
      WHERE id = ${id} AND workspace_slug = ${slug}
      LIMIT 1
    `) as Record<string, unknown>[];
    if (!existingRows.length) {
      return NextResponse.json({ error: "نقطة الويب هوك غير موجودة / Webhook not found" }, { status: 404 });
    }
    const existing = existingRows[0];
    let targetUrl = String(existing.target_url || "");
    if ("url" in body || "targetUrl" in body) {
      const check = await validateWebhookTargetUrl(String(body.url || body.targetUrl || ""));
      if (!check.ok) {
        return NextResponse.json({ error: check.error, code: "INVALID_WEBHOOK_URL" }, { status: 400 });
      }
      targetUrl = check.url;
    }
    const name = "name" in body ? String(body.name || "").trim().slice(0, 120) || String(existing.name) : String(existing.name);
    const description = "description" in body ? String(body.description || "").trim().slice(0, 320) : String(existing.description || "");
    let eventsJson = String(existing.events_json || "[]");
    if (Array.isArray(body.events)) {
      const allowedSet = new Set<string>(WORKSPACE_WEBHOOK_EVENTS);
      const filtered = body.events.map((e) => String(e).trim()).filter((e) => allowedSet.has(e));
      eventsJson = JSON.stringify(filtered.length > 0 ? filtered : ["order.created"]);
    }
    const isEnabled =
      "isEnabled" in body
        ? body.isEnabled
          ? 1
          : 0
        : Number(existing.is_enabled ?? 1);
    const now = new Date().toISOString();

    await prisma.$executeRaw`
      UPDATE workspace_webhooks
      SET name = ${name}, description = ${description}, target_url = ${targetUrl},
          events_json = ${eventsJson}, is_enabled = ${isEnabled}, updated_at = ${now}
      WHERE id = ${id} AND workspace_slug = ${slug}
    `;

    await recordWebhookAudit(
      auth.actor,
      "تحديث نقطة ويب هوك / Update Webhook",
      `WorkspaceWebhook:${id}`,
      `Updated webhook "${name}" (enabled=${isEnabled === 1}) in workspace ${slug}`
    );

    const updated = (await prisma.$queryRaw`
      SELECT id, workspace_slug, name, description, target_url, events_json, signing_secret,
             is_enabled, last_status_code, last_latency_ms, last_error, last_triggered_at,
             created_by, created_at, updated_at
      FROM workspace_webhooks
      WHERE id = ${id} AND workspace_slug = ${slug}
      LIMIT 1
    `) as Record<string, unknown>[];

    return NextResponse.json({ ok: true, webhook: serializeWebhookRow(updated[0] || {}) });
  } catch (err) {
    console.error("PATCH /api/workspace/webhooks/[id] error:", err);
    return jsonError("تعذر تحديث نقطة الويب هوك / Failed to update webhook", 500);
  }
});

export const DELETE = withTenantRoute(async function DELETE(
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
    const existingRows = (await prisma.$queryRaw`
      SELECT id, name FROM workspace_webhooks
      WHERE id = ${id} AND workspace_slug = ${slug}
      LIMIT 1
    `) as Record<string, unknown>[];
    if (!existingRows.length) {
      return NextResponse.json({ error: "نقطة الويب هوك غير موجودة / Webhook not found" }, { status: 404 });
    }

    await prisma.$executeRaw`
      DELETE FROM workspace_webhooks WHERE id = ${id} AND workspace_slug = ${slug}
    `;
    await recordWebhookAudit(
      auth.actor,
      "حذف نقطة ويب هوك / Delete Webhook",
      `WorkspaceWebhook:${id}`,
      `Deleted webhook "${String(existingRows[0].name || id)}" in workspace ${slug}`
    );

    return NextResponse.json({ ok: true, deletedId: id });
  } catch (err) {
    console.error("DELETE /api/workspace/webhooks/[id] error:", err);
    return jsonError("تعذر حذف نقطة الويب هوك / Failed to delete webhook", 500);
  }
});
