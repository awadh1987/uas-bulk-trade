import crypto from "crypto";
import { NextResponse } from "next/server";
import { assertSafeOutboundUrl, isForbiddenIp as sharedIsForbiddenIp } from "@/lib/security/ssrfGuard";
import { prisma } from "@/lib/prisma";
import net from "net";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import { getActiveTenantSlug } from "@/lib/tenant";

export const WORKSPACE_WEBHOOK_EVENTS = [
  "order.created",
  "order.approved",
  "invoice.posted",
  "payment.received",
  "stock.adjusted",
  "client.registered",
  "domain.linked",
  "domain.verified",
  "domain.unlinked",
  "webhook.test",
] as const;

export type WorkspaceWebhookEvent = (typeof WORKSPACE_WEBHOOK_EVENTS)[number];

export interface WorkspaceWebhookPublic {
  id: string;
  workspaceSlug: string;
  name: string;
  description: string;
  url: string;
  events: string[];
  maskedSecret: string;
  plainSecret?: string;
  isEnabled: boolean;
  lastStatusCode: number | null;
  lastLatencyMs: number | null;
  lastError: string;
  lastTriggeredAt: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceWebhookDeliveryPublic {
  id: string;
  deliveryId: string;
  webhookId: string;
  workspaceSlug: string;
  eventType: string;
  responseStatus: number | null;
  latencyMs: number | null;
  errorMessage: string;
  attemptCount: number;
  status: string;
  createdAt: string;
}

export function enforceWorkspaceWebhookIsolation(actor: { userRole?: string | null; role?: string | null }): NextResponse | null {
  const slug = (getActiveTenantSlug() || "default").trim().toLowerCase();
  const roleUpper = String(actor.userRole || actor.role || "").trim().toUpperCase();
  if (slug === "default" || slug === "_platform" || roleUpper === "SUPER_ADMIN" || roleUpper === "PLATFORM_SUPER_ADMIN") {
    return NextResponse.json(
      {
        error:
          "عزل صارم: لا يملك المدير العام للمنصة صلاحية الوصول إلى نقاط الويب هوك أو أسرار مساحات العمل / Strict isolation: Platform Super Admin cannot access isolated workspace webhooks or secrets",
        code: "SUPER_ADMIN_WORKSPACE_ISOLATION_FORBIDDEN",
      },
      { status: 403 }
    );
  }
  return null;
}

export function maskWebhookSecret(secret: string): string {
  const clean = String(secret || "").trim();
  if (clean.length <= 8) return "whsec_••••••••";
  return `whsec_••••••••${clean.slice(-4)}`;
}

export function generateWebhookSecret(): string {
  return `whsec_${crypto.randomBytes(24).toString("hex")}`;
}

export async function validateWebhookTargetUrl(rawUrl: string): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed || trimmed.length > 512) {
    return { ok: false, error: "يرجى إدخال رابط ويب هوك صالح (HTTPS) / Valid webhook URL is required." };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "تنسيق الرابط غير صالح / Invalid URL format." };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { ok: false, error: "يجب أن يبدأ الرابط بـ https:// / Webhook URL must use https://." };
  }
  const host = parsed.hostname.trim().toLowerCase().replace(/\.$/, "");
  if (
    !host ||
    host === "localhost" ||
    host === "localhost.localdomain" ||
    host === "metadata.google.internal" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".home.arpa")
  ) {
    return {
      ok: false,
      error: "حماية SSRF: يتم رفض روابط localhost أو الشبكات الخاصة / SSRF guardrail: localhost and private hosts are rejected.",
    };
  }
  if (net.isIP(host)) {
    if (sharedIsForbiddenIp(host)) {
      return {
        ok: false,
        error: "حماية SSRF: يتم رفض عناوين IP الخاصة أو المحلية / SSRF guardrail: private/loopback IP targets are rejected.",
      };
    }
    return { ok: true, url: trimmed };
  }
  try {
    await assertSafeOutboundUrl(trimmed, {
      allowHttp: false,
      allowLocalInTest: false,
    });
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? `حماية SSRF: ${err.message}`
          : "حماية SSRF: يتم رفض رابط الوجهة / SSRF guardrail blocked destination URL.",
    };
  }
  return { ok: true, url: trimmed };
}

const initializedWebhookTenants = new Set<string>();

export async function ensureWorkspaceWebhookTables(): Promise<void> {
  const key = (getActiveTenantSlug() || "default").trim().toLowerCase() || "default";
  if (initializedWebhookTenants.has(key)) return;
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS workspace_webhooks (
      id TEXT PRIMARY KEY,
      workspace_slug TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      target_url TEXT NOT NULL,
      events_json TEXT NOT NULL DEFAULT '[]',
      signing_secret TEXT NOT NULL,
      is_enabled INTEGER NOT NULL DEFAULT 1,
      last_status_code INTEGER,
      last_latency_ms INTEGER,
      last_error TEXT NOT NULL DEFAULT '',
      last_triggered_at TEXT,
      created_by TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS workspace_webhook_deliveries (
      id TEXT PRIMARY KEY,
      delivery_id TEXT NOT NULL,
      webhook_id TEXT NOT NULL,
      workspace_slug TEXT NOT NULL,
      event_type TEXT NOT NULL,
      payload_json TEXT NOT NULL DEFAULT '{}',
      response_status INTEGER,
      latency_ms INTEGER,
      error_message TEXT NOT NULL DEFAULT '',
      attempt_count INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL
    )
  `);
  initializedWebhookTenants.add(key);
}

export function serializeWebhookRow(row: Record<string, unknown>, plainSecret?: string): WorkspaceWebhookPublic {
  let events: string[] = [];
  try {
    const parsed = JSON.parse(String(row.events_json || "[]"));
    if (Array.isArray(parsed)) events = parsed.map((e) => String(e));
  } catch {
    events = [];
  }
  return {
    id: String(row.id || ""),
    workspaceSlug: String(row.workspace_slug || ""),
    name: String(row.name || ""),
    description: String(row.description || ""),
    url: String(row.target_url || ""),
    events,
    maskedSecret: maskWebhookSecret(String(row.signing_secret || "")),
    ...(plainSecret ? { plainSecret } : {}),
    isEnabled: Number(row.is_enabled ?? 1) === 1 || row.is_enabled === true,
    lastStatusCode: row.last_status_code === null || row.last_status_code === undefined ? null : Number(row.last_status_code),
    lastLatencyMs: row.last_latency_ms === null || row.last_latency_ms === undefined ? null : Number(row.last_latency_ms),
    lastError: String(row.last_error || ""),
    lastTriggeredAt: row.last_triggered_at ? String(row.last_triggered_at) : null,
    createdBy: String(row.created_by || ""),
    createdAt: String(row.created_at || ""),
    updatedAt: String(row.updated_at || ""),
  };
}

export function serializeDeliveryRow(row: Record<string, unknown>): WorkspaceWebhookDeliveryPublic {
  return {
    id: String(row.id || ""),
    deliveryId: String(row.delivery_id || ""),
    webhookId: String(row.webhook_id || ""),
    workspaceSlug: String(row.workspace_slug || ""),
    eventType: String(row.event_type || ""),
    responseStatus: row.response_status === null || row.response_status === undefined ? null : Number(row.response_status),
    latencyMs: row.latency_ms === null || row.latency_ms === undefined ? null : Number(row.latency_ms),
    errorMessage: String(row.error_message || ""),
    attemptCount: Number(row.attempt_count || 1),
    status: String(row.status || "failed"),
    createdAt: String(row.created_at || ""),
  };
}

export async function dispatchSignedWebhook(params: {
  url: string;
  secret: string;
  eventType: string;
  payload: Record<string, unknown>;
  deliveryId: string;
}): Promise<{ ok: boolean; statusCode: number | null; latencyMs: number; errorMessage: string }> {
  const check = await validateWebhookTargetUrl(params.url);
  if (!check.ok) {
    return { ok: false, statusCode: null, latencyMs: 0, errorMessage: check.error };
  }
  const ts = String(Math.floor(Date.now() / 1000));
  const body = JSON.stringify(params.payload);
  const sig = crypto.createHmac("sha256", params.secret).update(`${ts}.${body}`).digest("hex");
  const t0 = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(check.url, {
      method: "POST",
      redirect: "error",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "User-Agent": "TradingYE-Webhook-Dispatcher/1.0",
        "X-Platform-Signature": `t=${ts},v1=${sig}`,
        "X-Platform-Timestamp": ts,
        "X-Platform-Delivery-Id": params.deliveryId,
        "X-Platform-Event": params.eventType,
      },
      body,
      signal: controller.signal,
    });
    const latencyMs = Date.now() - t0;
    const ok = res.status >= 200 && res.status < 300;
    return {
      ok,
      statusCode: res.status,
      latencyMs,
      errorMessage: ok ? "" : `HTTP ${res.status} ${res.statusText || ""}`.trim(),
    };
  } catch (err) {
    return {
      ok: false,
      statusCode: null,
      latencyMs: Date.now() - t0,
      errorMessage: err instanceof Error ? err.message.slice(0, 260) : "Request failed",
    };
  } finally {
    clearTimeout(timer);
  }
}

export const WORKSPACE_WEBHOOK_MAX_ATTEMPTS = 3;
export const WORKSPACE_WEBHOOK_BACKOFF_MS = [150, 500, 1500] as const;

export interface WorkspaceWebhookEmitSummary {
  workspaceSlug: string;
  eventType: WorkspaceWebhookEvent;
  matched: number;
  delivered: number;
  deadLettered: number;
  deliveries: Array<{
    webhookId: string;
    deliveryId: string;
    status: "delivered" | "failed" | "dead_letter";
    attemptCount: number;
    statusCode: number | null;
    errorMessage: string;
  }>;
}

function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Emits a declared workspace business event to all enabled webhooks subscribed to `eventType`
 * for the given workspace, signing every attempt with HMAC-SHA256 and applying bounded
 * exponential-backoff retries before marking exhausted deliveries as `dead_letter`.
 */
export async function emitWorkspaceWebhookEvent(params: {
  workspaceSlug: string;
  eventType: WorkspaceWebhookEvent;
  data: Record<string, unknown>;
  maxAttempts?: number;
  backoffMs?: readonly number[];
  dispatcher?: typeof dispatchSignedWebhook;
}): Promise<WorkspaceWebhookEmitSummary> {
  const workspaceSlug = String(params.workspaceSlug || "default").trim().toLowerCase() || "default";
  const maxAttempts = Math.max(1, Math.min(5, Math.floor(params.maxAttempts ?? WORKSPACE_WEBHOOK_MAX_ATTEMPTS)));
  const backoffMs = params.backoffMs ?? WORKSPACE_WEBHOOK_BACKOFF_MS;
  const dispatchFn = params.dispatcher ?? dispatchSignedWebhook;

  await ensureWorkspaceWebhookTables();

  const rows = (await prisma.$queryRawUnsafe(
    `SELECT * FROM workspace_webhooks WHERE workspace_slug = $1 AND is_enabled = 1`,
    workspaceSlug
  )) as Array<Record<string, unknown>>;

  const matching = rows.filter((row) => {
    try {
      const parsed = JSON.parse(String(row.events_json || "[]"));
      return Array.isArray(parsed) && parsed.map((e) => String(e)).includes(params.eventType);
    } catch {
      return false;
    }
  });

  if (matching.length === 0) {
    return {
      workspaceSlug,
      eventType: params.eventType,
      matched: 0,
      delivered: 0,
      deadLettered: 0,
      deliveries: [],
    };
  }

  let delivered = 0;
  let deadLettered = 0;
  const deliveries: WorkspaceWebhookEmitSummary["deliveries"] = [];

  for (const wh of matching) {
    const webhookId = String(wh.id || "");
    const targetUrl = String(wh.target_url || "");
    const signingSecret = String(wh.signing_secret || "");
    const deliveryId = `dlv_${crypto.randomBytes(8).toString("hex")}`;
    const rowId = `whd_${crypto.randomBytes(8).toString("hex")}`;
    const createdAt = new Date().toISOString();

    const envelope: Record<string, unknown> = {
      event: params.eventType,
      workspaceSlug,
      deliveryId,
      timestamp: createdAt,
      data: params.data,
    };

    let attemptCount = 0;
    let lastRes: { ok: boolean; statusCode: number | null; latencyMs: number; errorMessage: string } = {
      ok: false,
      statusCode: null,
      latencyMs: 0,
      errorMessage: "Not attempted",
    };

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      attemptCount = attempt;
      lastRes = await dispatchFn({
        url: targetUrl,
        secret: signingSecret,
        eventType: params.eventType,
        payload: envelope,
        deliveryId,
      });
      if (lastRes.ok) break;
      if (attempt < maxAttempts) {
        const delay = backoffMs[Math.min(attempt - 1, backoffMs.length - 1)] ?? 0;
        await sleepMs(delay);
      }
    }

    const finalStatus: "delivered" | "failed" | "dead_letter" = lastRes.ok
      ? "delivered"
      : attemptCount >= maxAttempts && maxAttempts > 1
        ? "dead_letter"
        : "failed";
    const finalError =
      finalStatus === "dead_letter"
        ? `[DEAD_LETTER after ${attemptCount} attempts] ${lastRes.errorMessage}`.slice(0, 300)
        : lastRes.errorMessage.slice(0, 300);

    if (finalStatus === "delivered") delivered += 1;
    if (finalStatus === "dead_letter") deadLettered += 1;

    const payloadJson = JSON.stringify(envelope);
    const updatedAt = new Date().toISOString();

    await prisma.$executeRawUnsafe(
      `INSERT INTO workspace_webhook_deliveries (
        id, delivery_id, webhook_id, workspace_slug, event_type,
        payload_json, response_status, latency_ms, error_message,
        attempt_count, status, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      rowId,
      deliveryId,
      webhookId,
      workspaceSlug,
      params.eventType,
      payloadJson,
      lastRes.statusCode,
      lastRes.latencyMs,
      finalError,
      attemptCount,
      finalStatus,
      createdAt
    );

    await prisma.$executeRawUnsafe(
      `UPDATE workspace_webhooks
       SET last_status_code = $1, last_latency_ms = $2, last_error = $3,
           last_triggered_at = $4, updated_at = $5
       WHERE id = $6`,
      lastRes.statusCode,
      lastRes.latencyMs,
      finalError,
      updatedAt,
      updatedAt,
      webhookId
    );

    deliveries.push({
      webhookId,
      deliveryId,
      status: finalStatus,
      attemptCount,
      statusCode: lastRes.statusCode,
      errorMessage: finalError,
    });
  }

  return {
    workspaceSlug,
    eventType: params.eventType,
    matched: matching.length,
    delivered,
    deadLettered,
    deliveries,
  };
}

/**
 * Non-blocking post-commit webhook emitter: never throws into business routes.
 */
export function emitWorkspaceWebhookEventBackground(params: {
  workspaceSlug: string;
  eventType: WorkspaceWebhookEvent;
  data: Record<string, unknown>;
}): void {
  void emitWorkspaceWebhookEvent(params).catch(() => {
    // Non-fatal: delivery errors are recorded in workspace_webhook_deliveries
  });
}

export async function recordWebhookAudit(
  actor: { userId: string | null; userDisplay: string; userRole: string },
  actionType: string,
  entityReference: string,
  details: string
): Promise<void> {
  try {
    await prisma.$transaction(async (tx) => {
      await appendAuditLogTx(tx, {
        userId: actor.userId ?? undefined,
        userDisplay: actor.userDisplay,
        userRole: actor.userRole,
        actionType,
        entityReference,
        details,
      });
    });
  } catch {
    // non-fatal audit write fallback
  }
}

/**
 * Asynchronous retry & DLQ processor for failed workspace webhook deliveries.
 * Re-attempts due `failed` deliveries up to `maxRetries`, transitioning exhausted
 * deliveries into `dead_letter`.
 */
export async function processRetryableWorkspaceWebhooks(params?: {
  workspaceSlug?: string;
  limit?: number;
  maxRetries?: number;
}): Promise<{
  processed: number;
  delivered: number;
  failed: number;
  deadLettered: number;
}> {
  await ensureWorkspaceWebhookTables();
  const slug = (params?.workspaceSlug || getActiveTenantSlug() || "default").trim().toLowerCase();
  const limit = Math.min(100, Math.max(1, Number(params?.limit || 25)));
  const maxRetries = Math.min(10, Math.max(2, Number(params?.maxRetries || 5)));

  const dueRows = await prisma.$queryRawUnsafe<Array<Record<string, unknown>>>(
    `SELECT d.id, d.delivery_id, d.webhook_id, d.event_type, d.payload_json, d.attempt_count,
            w.target_url, w.signing_secret, w.is_enabled
     FROM workspace_webhook_deliveries d
     JOIN workspace_webhooks w ON w.id = d.webhook_id
     WHERE d.workspace_slug = $1
       AND d.status = 'failed'
       AND d.attempt_count < $2
       AND w.is_enabled = 1
     ORDER BY d.created_at ASC
     LIMIT $3`,
    slug,
    maxRetries,
    limit
  ).catch(() => []);

  let processed = 0;
  let delivered = 0;
  let failed = 0;
  let deadLettered = 0;

  for (const row of dueRows) {
    processed += 1;
    const rowId = String(row.id || "");
    const deliveryId = String(row.delivery_id || "");
    const webhookId = String(row.webhook_id || "");
    const eventType = String(row.event_type || "webhook.test");
    const targetUrl = String(row.target_url || "");
    const secret = String(row.signing_secret || "");
    const nextAttempt = Number(row.attempt_count || 1) + 1;

    let payload: Record<string, unknown> = {};
    try {
      payload = JSON.parse(String(row.payload_json || "{}")) as Record<string, unknown>;
    } catch {
      payload = {};
    }

    const res = await dispatchSignedWebhook({
      url: targetUrl,
      secret,
      eventType,
      payload,
      deliveryId,
    });

    const nextStatus = res.ok
      ? "delivered"
      : nextAttempt >= maxRetries
        ? "dead_letter"
        : "failed";
    const errMsg = res.ok
      ? ""
      : nextStatus === "dead_letter"
        ? `[DEAD_LETTER after ${nextAttempt} attempts] ${res.errorMessage}`.slice(0, 300)
        : res.errorMessage.slice(0, 300);

    await prisma.$executeRawUnsafe(
      `UPDATE workspace_webhook_deliveries
       SET status = $1, attempt_count = $2, response_status = $3, latency_ms = $4, error_message = $5
       WHERE id = $6`,
      nextStatus,
      nextAttempt,
      res.statusCode,
      res.latencyMs,
      errMsg,
      rowId
    );
    await prisma.$executeRawUnsafe(
      `UPDATE workspace_webhooks
       SET last_status_code = $1, last_latency_ms = $2, last_error = $3, last_triggered_at = $4, updated_at = $5
       WHERE id = $6`,
      res.statusCode,
      res.latencyMs,
      errMsg,
      new Date().toISOString(),
      new Date().toISOString(),
      webhookId
    );

    if (nextStatus === "delivered") delivered += 1;
    else if (nextStatus === "dead_letter") deadLettered += 1;
    else failed += 1;
  }

  return { processed, delivered, failed, deadLettered };
}
