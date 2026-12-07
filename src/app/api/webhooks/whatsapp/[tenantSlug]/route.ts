import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { prisma, runWithTenant } from "@/lib/prisma";
import { jsonError } from "@/lib/apiHelpers";
import { resolveTenantBySlugAsync } from "@/lib/tenant/tenantRegistry";
import { ensurePortalSchemaReady } from "@/lib/clientPortal/ensurePortalSchema";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import { emitNotification } from "@/lib/notifications/notificationService";
import {
  buildTenantSlugVariants,
  getTenantWhatsAppSecretsInternal,
  verifyWhatsAppVerifyToken,
  verifyWhatsAppWebhookHmacSha256,
} from "@/lib/whatsapp/outboxService";

export const dynamic = "force-dynamic";

function assertTenantSlugAuthorized(req: NextRequest, routeSlug: string): string | null {
  const cleanSlug = routeSlug.trim().toLowerCase();
  if (!cleanSlug || !/^[a-z0-9_-]{1,64}$/.test(cleanSlug)) return null;
  const hostBound = req.headers.get("x-uas-resolved-tenant")?.trim().toLowerCase();
  if (hostBound && hostBound !== "default" && hostBound !== cleanSlug.replace(/_/g, "-")) {
    return null;
  }
  return cleanSlug;
}

async function resolveWebhookTenant(cleanSlug: string): Promise<{ tenantId: string; slug: string } | null> {
  if (cleanSlug === "default") {
    const found = await resolveTenantBySlugAsync("default").catch(() => null);
    return { tenantId: found?.tenantId || "default", slug: "default" };
  }
  const found = await resolveTenantBySlugAsync(cleanSlug);
  if (!found || found.status === "SUSPENDED") return null;
  return {
    tenantId: found.tenantId,
    slug: found.slug.trim().toLowerCase().replace(/_/g, "-"),
  };
}

async function resolveSecretsWithSlugFallback(
  canonicalSlug: string,
  routeSlug: string
) {
  const primary = await getTenantWhatsAppSecretsInternal(canonicalSlug);
  if (primary.webhookSecret || primary.verifyToken || canonicalSlug === routeSlug) {
    return primary;
  }
  const alt = await getTenantWhatsAppSecretsInternal(routeSlug);
  return {
    ...primary,
    webhookSecret: primary.webhookSecret || alt.webhookSecret,
    verifyToken: primary.verifyToken || alt.verifyToken,
    apiToken: primary.apiToken || alt.apiToken,
  };
}

function phoneTailDigits(raw: string | null | undefined): string {
  const digits = String(raw || "").replace(/\D/g, "");
  return digits.length >= 7 ? digits.slice(-9) : digits;
}

interface ParsedInboundItem {
  externalMessageId: string;
  from: string;
  senderName: string;
  text: string;
  mediaUrl: string | null;
}

interface ParsedStatusItem {
  externalMessageId: string;
  status: "SENT" | "DELIVERED" | "READ" | "FAILED";
  errorMessage?: string | null;
  timestampMs?: number;
}

function extractWebhookEvents(payload: Record<string, unknown>): {
  statuses: ParsedStatusItem[];
  messages: ParsedInboundItem[];
} {
  const statuses: ParsedStatusItem[] = [];
  const messages: ParsedInboundItem[] = [];

  const entries = Array.isArray(payload.entry)
    ? (payload.entry as Array<Record<string, unknown>>)
    : [];
  for (const entry of entries) {
    const changes = Array.isArray(entry.changes)
      ? (entry.changes as Array<Record<string, unknown>>)
      : [];
    for (const ch of changes) {
      const value =
        ch.value && typeof ch.value === "object"
          ? (ch.value as Record<string, unknown>)
          : {};
      const contacts = Array.isArray(value.contacts)
        ? (value.contacts as Array<Record<string, unknown>>)
        : [];
      const contactNameByWaId = new Map<string, string>();
      for (const c of contacts) {
        const waId = String(c.wa_id || "");
        const prof =
          c.profile && typeof c.profile === "object"
            ? (c.profile as Record<string, unknown>)
            : {};
        if (waId && prof.name) contactNameByWaId.set(waId, String(prof.name));
      }

      const rawStatuses = Array.isArray(value.statuses)
        ? (value.statuses as Array<Record<string, unknown>>)
        : [];
      for (const st of rawStatuses) {
        const extId = String(st.id || "").trim();
        const rawState = String(st.status || "").trim().toUpperCase();
        if (!extId) continue;
        if (
          rawState === "SENT" ||
          rawState === "DELIVERED" ||
          rawState === "READ" ||
          rawState === "FAILED"
        ) {
          const errs = Array.isArray(st.errors)
            ? (st.errors as Array<Record<string, unknown>>)
            : [];
          const errTitle = errs[0]?.message || errs[0]?.title || null;
          statuses.push({
            externalMessageId: extId,
            status: rawState,
            errorMessage: errTitle ? String(errTitle) : null,
            timestampMs: st.timestamp ? Number(st.timestamp) * 1000 : undefined,
          });
        }
      }

      const rawMessages = Array.isArray(value.messages)
        ? (value.messages as Array<Record<string, unknown>>)
        : [];
      for (const msg of rawMessages) {
        const extId = String(msg.id || "").trim();
        const from = String(msg.from || "").trim();
        if (!extId || !from) continue;
        const textObj =
          msg.text && typeof msg.text === "object"
            ? (msg.text as Record<string, unknown>)
            : {};
        const docObj =
          msg.document && typeof msg.document === "object"
            ? (msg.document as Record<string, unknown>)
            : {};
        const imgObj =
          msg.image && typeof msg.image === "object"
            ? (msg.image as Record<string, unknown>)
            : {};
        const caption = String(docObj.caption || imgObj.caption || "").trim();
        const text = String(textObj.body || caption || `[${String(msg.type || "media")}]`).trim();
        const mediaId = String(docObj.id || imgObj.id || msg.mediaUrl || "").trim() || null;
        messages.push({
          externalMessageId: extId,
          from,
          senderName: contactNameByWaId.get(from) || from,
          text,
          mediaUrl: mediaId,
        });
      }
    }
  }

  if (statuses.length === 0 && messages.length === 0) {
    const extId = String(
      payload.externalMessageId || payload.MessageSid || payload.messageId || payload.id || ""
    ).trim();
    const statusRaw = String(payload.status || payload.MessageStatus || "")
      .trim()
      .toUpperCase();
    if (
      extId &&
      (statusRaw === "SENT" ||
        statusRaw === "DELIVERED" ||
        statusRaw === "READ" ||
        statusRaw === "FAILED")
    ) {
      statuses.push({
        externalMessageId: extId,
        status: statusRaw,
        errorMessage: payload.error ? String(payload.error) : null,
      });
    } else if (payload.from && (payload.text || payload.Body || payload.mediaUrl)) {
      const from = String(payload.from || "").replace(/^whatsapp:/i, "").trim();
      messages.push({
        externalMessageId:
          extId || `in-${crypto.randomBytes(6).toString("hex")}`,
        from,
        senderName: String(payload.senderName || payload.ProfileName || from).trim(),
        text: String(payload.text || payload.Body || "📎 مرفق وارد عبر واتساب").trim(),
        mediaUrl: payload.mediaUrl
          ? String(payload.mediaUrl).trim()
          : payload.MediaUrl0
          ? String(payload.MediaUrl0).trim()
          : null,
      });
    }
  }

  return { statuses, messages };
}

/**
 * GET /api/webhooks/whatsapp/[tenantSlug]
 * Meta Cloud API webhook verification challenge (`hub.mode=subscribe&hub.verify_token=...&hub.challenge=...`).
 */
export async function GET(
  req: NextRequest,
  context: { params: Promise<{ tenantSlug: string }> }
) {
  try {
    const { tenantSlug } = await context.params;
    const cleanSlug = assertTenantSlugAuthorized(req, tenantSlug);
    if (!cleanSlug) return jsonError("FORBIDDEN_TENANT_SCOPE", 403);

    const tenant = await resolveWebhookTenant(cleanSlug);
    if (!tenant) {
      return jsonError("TENANT_NOT_FOUND", 404);
    }

    const sp = req.nextUrl.searchParams;
    const mode = sp.get("hub.mode");
    const token = sp.get("hub.verify_token");
    const challenge = sp.get("hub.challenge") || "";
    if (mode !== "subscribe" || !challenge) {
      return jsonError("INVALID_CHALLENGE", 400);
    }

    const ok = await runWithTenant(tenant.tenantId, async () => {
      await ensurePortalSchemaReady(tenant.slug);
      const secrets = await resolveSecretsWithSlugFallback(tenant.slug, cleanSlug);
      return verifyWhatsAppVerifyToken(secrets.verifyToken, token);
    });

    if (!ok) {
      return jsonError("WEBHOOK_VERIFY_TOKEN_INVALID", 403);
    }
    return new NextResponse(challenge, {
      status: 200,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  } catch (err) {
    console.error("GET /api/webhooks/whatsapp/[tenantSlug] error:", err);
    return jsonError("Webhook verification failed", 500);
  }
}

/**
 * POST /api/webhooks/whatsapp/[tenantSlug]
 * Constant-time HMAC-SHA256 verified webhook for delivery status callbacks & inbound client messages/media.
 */
export async function POST(
  req: NextRequest,
  context: { params: Promise<{ tenantSlug: string }> }
) {
  try {
    const { tenantSlug } = await context.params;
    const cleanSlug = assertTenantSlugAuthorized(req, tenantSlug);
    if (!cleanSlug) return jsonError("FORBIDDEN_TENANT_SCOPE", 403);

    const tenant = await resolveWebhookTenant(cleanSlug);
    if (!tenant) {
      return jsonError("TENANT_NOT_FOUND", 404);
    }

    const rawBody = await req.text();
    const sigHeader =
      req.headers.get("x-hub-signature-256") ||
      req.headers.get("x-whatsapp-signature") ||
      "";

    let parsedPayload: Record<string, unknown> = {};
    try {
      const obj = JSON.parse(rawBody || "{}");
      if (obj && typeof obj === "object" && !Array.isArray(obj)) {
        parsedPayload = obj as Record<string, unknown>;
      }
    } catch {
      return jsonError("INVALID_JSON_PAYLOAD", 400);
    }

    const slugVariants = buildTenantSlugVariants(tenant.slug);
    const outcome = await runWithTenant(tenant.tenantId, async () => {
      await ensurePortalSchemaReady(tenant.slug);
      const secrets = await resolveSecretsWithSlugFallback(tenant.slug, cleanSlug);

      if (!secrets.webhookSecret) {
        return { errorStatus: 403, errorMessage: "WEBHOOK_SECRET_NOT_CONFIGURED" } as const;
      }
      if (
        !verifyWhatsAppWebhookHmacSha256({
          rawBody,
          signatureHeader: sigHeader,
          secret: secrets.webhookSecret,
        })
      ) {
        return { errorStatus: 401, errorMessage: "INVALID_WEBHOOK_SIGNATURE" } as const;
      }

      const { statuses, messages } = extractWebhookEvents(parsedPayload);
      let updatedStatuses = 0;
      let recordedInbound = 0;

      for (const st of statuses) {
        const existingOut = await prisma.whatsAppOutboxMessage.findFirst({
          where: {
            tenantSlug: { in: slugVariants },
            externalMessageId: st.externalMessageId,
          },
        });
        if (!existingOut) continue;

        const now = st.timestampMs ? new Date(st.timestampMs) : new Date();
        await prisma.$transaction(async (tx) => {
          await tx.whatsAppOutboxMessage.update({
            where: { id: existingOut.id },
            data: {
              status: st.status,
              ...(st.status === "DELIVERED" ? { deliveredAt: existingOut.deliveredAt ?? now } : {}),
              ...(st.status === "READ"
                ? { deliveredAt: existingOut.deliveredAt ?? now, readAt: existingOut.readAt ?? now }
                : {}),
              ...(st.status === "FAILED"
                ? { lastError: st.errorMessage || "DELIVERY_FAILED_CALLBACK" }
                : {}),
            },
          });
          await appendAuditLogTx(tx, {
            userDisplay: "WhatsApp Webhook",
            userRole: "SYSTEM",
            actionType: `WHATSAPP_STATUS_${st.status}`,
            entityReference: existingOut.draftNumber,
            details: `[tenant:${tenant.slug}] تحديث حالة تسليم رسالة واتساب (${st.externalMessageId}) إلى ${st.status}`,
          });
        });
        updatedStatuses += 1;
      }

      for (const inbound of messages) {
        const idemKey = `wa:in:${tenant.slug}:${inbound.externalMessageId}`;
        const existingIn = await prisma.whatsAppOutboxMessage.findUnique({
          where: { idempotencyKey: idemKey },
        });
        if (existingIn) continue;

        const tail = phoneTailDigits(inbound.from);
        const accounts = await prisma.clientPortalAccount.findMany({
          where: { tenantSlug: { in: slugVariants } },
          select: { id: true, customerId: true, fullName: true, tradeName: true, phone: true, normalizedPhone: true },
          take: 250,
        });
        const matchedClient =
          accounts.find(
            (a) =>
              phoneTailDigits(a.normalizedPhone || a.phone) === tail && tail.length >= 7
          ) || null;

        let latestRequestId: string | null = null;
        if (matchedClient) {
          const latestReq = await prisma.clientGoodsRequest.findFirst({
            where: { tenantSlug: { in: slugVariants }, clientAccountId: matchedClient.id },
            orderBy: { createdAt: "desc" },
            select: { id: true },
          });
          latestRequestId = latestReq?.id || null;
        }

        const draftNumber = `WA-IN-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${crypto
          .randomBytes(3)
          .toString("hex")
          .toUpperCase()}`;

        await prisma.$transaction(async (tx) => {
          await tx.whatsAppOutboxMessage.create({
            data: {
              tenantSlug: tenant.slug,
              draftNumber,
              idempotencyKey: idemKey,
              direction: "INBOUND",
              eventType: "INBOUND_MESSAGE",
              clientAccountId: matchedClient?.id ?? null,
              customerId: matchedClient?.customerId ?? null,
              requestId: latestRequestId,
              recipientName: matchedClient?.tradeName || matchedClient?.fullName || inbound.senderName,
              recipientPhone: inbound.from,
              templateKey: "INBOUND_MESSAGE",
              originalMessageText: inbound.text,
              finalMessageText: inbound.text,
              status: "RECEIVED",
              dispatchChannel: "INBOUND_WEBHOOK",
              externalMessageId: inbound.externalMessageId,
              mediaUrl: inbound.mediaUrl,
              sentAt: new Date(),
              metadataJson: JSON.stringify({
                routedTo: matchedClient ? "CLIENT_THREAD" : "TEAM_CHAT",
              }),
            },
          });

          if (matchedClient) {
            await tx.clientPortalThreadMessage.create({
              data: {
                tenantSlug: tenant.slug,
                clientAccountId: matchedClient.id,
                requestId: latestRequestId,
                contextType: latestRequestId ? "ORDER" : "GENERAL",
                senderType: "CLIENT",
                senderId: matchedClient.id,
                senderName: `${matchedClient.tradeName || matchedClient.fullName} (WhatsApp)`,
                messageType: "TEXT",
                body: inbound.text,
                attachmentsJson: inbound.mediaUrl
                  ? JSON.stringify([
                      {
                        name: "whatsapp-media",
                        url: inbound.mediaUrl,
                        downloadUrl: inbound.mediaUrl,
                        kind: "file",
                      },
                    ])
                  : "[]",
              },
            });
          } else {
            const generalChannel = await tx.teamChatChannel.findFirst({
              where: { tenantSlug: { in: slugVariants }, code: "general", isArchived: false },
              select: { id: true },
            });
            if (generalChannel) {
              const fallbackUser = await tx.user.findFirst({
                orderBy: { createdAt: "asc" },
                select: { id: true },
              });
              if (fallbackUser) {
                await tx.teamChatMessage.create({
                  data: {
                    tenantSlug: tenant.slug,
                    channelId: generalChannel.id,
                    senderId: fallbackUser.id,
                    senderName: `${inbound.senderName} (WhatsApp ${inbound.from})`,
                    senderRole: "WHATSAPP_INBOUND",
                    body: inbound.text,
                  },
                });
              }
            }
          }

          await appendAuditLogTx(tx, {
            userDisplay: "WhatsApp Webhook",
            userRole: "SYSTEM",
            actionType: "WHATSAPP_INBOUND_RECEIVED",
            entityReference: draftNumber,
            details: `[tenant:${tenant.slug}] رسالة واتساب واردة من ${inbound.from} (${matchedClient ? "تم ربطها بمحادثة العميل" : "تم توجيهها لقناة الفريق"})`,
          });
        });

        await emitNotification({
          eventType: matchedClient ? "SYSTEM_ALERT" : "CHAT_MESSAGE",
          channel: matchedClient ? "operations" : "chat",
          severity: "INFO",
          titleAr: `رسالة واتساب واردة من ${matchedClient?.fullName || inbound.senderName}`,
          titleEn: `Inbound WhatsApp message from ${inbound.senderName}`,
          messageAr: inbound.text.slice(0, 180),
          messageEn: inbound.text.slice(0, 180),
          targetTab: matchedClient ? "sales" : "dashboard",
          targetEntityType: matchedClient ? "ClientGoodsRequest" : "TeamChatChannel",
          targetEntityId: latestRequestId || matchedClient?.id || null,
        }).catch(() => null);

        recordedInbound += 1;
      }

      return { ok: true, updatedStatuses, recordedInbound } as const;
    });

    if ("errorStatus" in outcome && outcome.errorStatus) {
      return jsonError(outcome.errorMessage || "UNAUTHORIZED", outcome.errorStatus);
    }

    return NextResponse.json({
      success: true,
      tenantSlug: tenant.slug,
      updatedStatuses: outcome.updatedStatuses,
      recordedInbound: outcome.recordedInbound,
    });
  } catch (err) {
    console.error("POST /api/webhooks/whatsapp/[tenantSlug] error:", err);
    return jsonError("Webhook processing error", 500);
  }
}
