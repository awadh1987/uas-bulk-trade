import crypto from "crypto";
import dns from "dns/promises";
import net from "net";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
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

function isForbiddenIpv4(ip: string): boolean {
  const parts = ip.split(".").map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true; // link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function isForbiddenIp(rawIp: string): boolean {
  const clean = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];
  const ver = net.isIP(clean);
  if (ver === 4) return isForbiddenIpv4(clean);
  if (ver === 6) {
    if (clean === "::1" || clean === "::") return true;
    if (clean.startsWith("fe80:") || clean.startsWith("fc") || clean.startsWith("fd") || clean.startsWith("ff")) {
      return true;
    }
    if (clean.startsWith("::ffff:")) {
      return isForbiddenIpv4(clean.slice(7));
    }
    return false;
  }
  return false;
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
    if (isForbiddenIp(host)) {
      return {
        ok: false,
        error: "حماية SSRF: يتم رفض عناوين IP الخاصة أو المحلية / SSRF guardrail: private/loopback IP targets are rejected.",
      };
    }
    return { ok: true, url: trimmed };
  }
  try {
    const records = await dns.lookup(host, { all: true });
    for (const rec of records) {
      if (isForbiddenIp(rec.address)) {
        return {
          ok: false,
          error: "حماية SSRF: النطاق يشير إلى عنوان IP خاص أو محلي / SSRF guardrail: hostname resolves to a private/loopback IP.",
        };
      }
    }
  } catch {
    // Allow unresolvable external hostnames at save time; dispatch will still re-check DNS
  }
  return { ok: true, url: trimmed };
}

export async function ensureWorkspaceWebhookTables(): Promise<void> {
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
