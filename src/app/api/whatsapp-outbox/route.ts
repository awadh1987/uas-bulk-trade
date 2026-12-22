import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction, corsOptionsResponse, jsonError } from "@/lib/apiHelpers";
import { ensurePortalSchemaReady } from "@/lib/clientPortal/ensurePortalSchema";
import { resolveRequestTenantScope } from "@/lib/clientPortal/clientAuth";
import { formatIsoToDmy, formatIsoToDmyTime, formatIsoToTimeHm } from "@/lib/uiFormatters";
import {
  approveAndSendWhatsAppDraft,
  buildTenantSlugVariants,
  createWhatsAppDraftTx,
  getTenantWhatsAppSettings,
  listWhatsAppOutboxDrafts,
  normalizeDispatchPolicy,
  normalizeWhatsAppProvider,
  processRetryableWhatsAppOutbox,
  retryWhatsAppOutboxMessage,
  saveTenantWhatsAppSettings,
  sendQuickWhatsAppMessage,
  skipWhatsAppDraft,
  triggerAutoWhatsAppAfterCommit,
  type WhatsAppEventType,
} from "@/lib/whatsapp/outboxService";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    await ensurePortalSchemaReady();
    const auth = await authorizeApiAction({}, req, { moduleId: "sales" });
    if (!auth.ok) return auth.response;

    const scope = resolveRequestTenantScope(req);
    const { searchParams } = new URL(req.url);
    const status = (searchParams.get("status") || "ALL").trim().toUpperCase();
    const direction = (searchParams.get("direction") || "ALL").trim().toUpperCase();

    const [drafts, settings, allForCounts] = await Promise.all([
      listWhatsAppOutboxDrafts({
        statusFilter: status,
        directionFilter: direction,
        tenantSlug: scope.tenantSlug,
      }),
      getTenantWhatsAppSettings(scope.tenantSlug),
      prisma.whatsAppOutboxMessage.findMany({
        where: { tenantSlug: { in: buildTenantSlugVariants(scope.tenantSlug) } },
        select: { status: true, direction: true },
        take: 1000,
      }),
    ]);

    const statusCounts: Record<string, number> = {
      ALL: allForCounts.length,
      PENDING_APPROVAL: 0,
      QUEUED: 0,
      SENT: 0,
      APPROVED_SENT: 0,
      DISPATCHED_LINK: 0,
      DELIVERED: 0,
      READ: 0,
      FAILED: 0,
      DEAD_LETTER: 0,
      SKIPPED: 0,
      RECEIVED: 0,
      INBOUND: 0,
    };
    for (const row of allForCounts) {
      statusCounts[row.status] = (statusCounts[row.status] || 0) + 1;
      if (row.direction === "INBOUND") statusCounts.INBOUND += 1;
    }

    return NextResponse.json({
      success: true,
      tenantSlug: scope.tenantSlug,
      statusCounts,
      drafts: drafts.map((d) => ({
        ...d,
        createdAtDmy: formatIsoToDmy(d.createdAt),
        createdAtTime: formatIsoToTimeHm(d.createdAt),
        createdAtDisplay: formatIsoToDmyTime(d.createdAt),
        approvedAtDisplay: d.approvedAt ? formatIsoToDmyTime(d.approvedAt) : null,
        sentAtDisplay: d.sentAt ? formatIsoToDmyTime(d.sentAt) : null,
        deliveredAtDisplay: d.deliveredAt ? formatIsoToDmyTime(d.deliveredAt) : null,
        readAtDisplay: d.readAt ? formatIsoToDmyTime(d.readAt) : null,
      })),
      settings,
    });
  } catch (err) {
    console.error("GET /api/whatsapp-outbox error:", err);
    return jsonError("تعذر تحميل قائمة الإشعارات", 500);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    await ensurePortalSchemaReady();
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(body.action || "").trim().toUpperCase();
    const scope = resolveRequestTenantScope(req);

    if (action === "SAVE_SETTINGS") {
      const auth = await authorizeApiAction(body, req, {
        moduleId: "system",
        action: "edit",
      });
      if (!auth.ok) return auth.response;

      const provider =
        body.provider !== undefined ? normalizeWhatsAppProvider(body.provider) : undefined;
      const dispatchPolicy =
        body.dispatchPolicy !== undefined
          ? normalizeDispatchPolicy(body.dispatchPolicy)
          : undefined;

      const settings = await saveTenantWhatsAppSettings({
        tenantSlug: scope.tenantSlug,
        provider,
        dispatchPolicy,
        gatewayUrl: body.gatewayUrl !== undefined ? String(body.gatewayUrl) : undefined,
        phoneNumberId: body.phoneNumberId !== undefined ? String(body.phoneNumberId) : undefined,
        twilioAccountSid:
          body.twilioAccountSid !== undefined ? String(body.twilioAccountSid) : undefined,
        apiToken: body.apiToken !== undefined ? String(body.apiToken) : undefined,
        clearApiToken: Boolean(body.clearApiToken),
        webhookSecret:
          body.webhookSecret !== undefined ? String(body.webhookSecret) : undefined,
        clearWebhookSecret: Boolean(body.clearWebhookSecret),
        verifyToken: body.verifyToken !== undefined ? String(body.verifyToken) : undefined,
        clearVerifyToken: Boolean(body.clearVerifyToken),
        senderPhone: body.senderPhone !== undefined ? String(body.senderPhone) : undefined,
        defaultCountryCode:
          body.defaultCountryCode !== undefined ? String(body.defaultCountryCode) : undefined,
        isActive: body.isActive !== undefined ? Boolean(body.isActive) : undefined,
        autoDraftEvents:
          body.autoDraftEvents && typeof body.autoDraftEvents === "object"
            ? (body.autoDraftEvents as Partial<Record<WhatsAppEventType, boolean>>)
            : undefined,
        templates:
          body.templates && typeof body.templates === "object"
            ? (body.templates as Partial<Record<WhatsAppEventType, string>>)
            : undefined,
        updatedById: auth.actor.userId,
      });

      return NextResponse.json({
        success: true,
        settings,
        message: "✅ تم حفظ إعدادات بوابة الواتساب الخاصة بالمنشأة بأمان",
      });
    }

    const auth = await authorizeApiAction(body, req, {
      moduleId: action === "QUICK_SEND" ? "sales" : "sales",
      action: action === "APPROVE_SEND" || action === "RETRY" ? "approve" : "edit",
    });
    if (!auth.ok) return auth.response;

    const actor = {
      userId: auth.actor.userId,
      userDisplay: auth.actor.userDisplay || "موظف المبيعات",
      userRole: auth.actor.userRole,
    };

    if (action === "APPROVE_SEND") {
      const id = String(body.id || "").trim();
      if (!id) return jsonError("معرف المسودة مطلوب", 400);

      const res = await approveAndSendWhatsAppDraft({
        id,
        editedMessageText:
          body.editedMessageText !== undefined ? String(body.editedMessageText) : undefined,
        recipientPhone: body.recipientPhone ? String(body.recipientPhone) : undefined,
        forceWebLink: Boolean(body.forceWebLink),
        tenantSlug: scope.tenantSlug,
        actor,
      });

      return NextResponse.json({
        success: true,
        messageRecord: res.message,
        whatsappUrl: res.whatsappUrl,
        message:
          res.message.status === "FAILED"
            ? "⚠️ تعذر الإرسال عبر بوابة API — يمكنك فتح رابط الإشعار مباشرة"
            : "✅ تم اعتماد وتجهيز الإشعار وتسجيله في سجل التدقيق",
      });
    }

    if (action === "RETRY") {
      const id = String(body.id || "").trim();
      if (!id) return jsonError("معرف الرسالة مطلوب", 400);

      const res = await retryWhatsAppOutboxMessage({
        id,
        tenantSlug: scope.tenantSlug,
        editedMessageText:
          body.editedMessageText !== undefined ? String(body.editedMessageText) : undefined,
        forceRetryDeadLetter: Boolean(body.forceRetryDeadLetter),
        actor,
      });

      return NextResponse.json({
        success: true,
        messageRecord: res.message,
        whatsappUrl: res.whatsappUrl,
        message:
          res.message.status === "DEAD_LETTER"
            ? `⛔ تم نقل الرسالة إلى قائمة الرسائل المتعثرة (DEAD_LETTER) بعد استنفاد المحاولات: ${res.message.lastError || ""}`
            : res.message.status === "FAILED"
              ? `⚠️ فشلت إعادة المحاولة: ${res.message.lastError || "خطأ غير معروف"}`
              : "✅ تم إعادة إرسال الرسالة بنجاح وتحديث سجل التدقيق",
      });
    }

    if (action === "PROCESS_RETRIES") {
      const summary = await processRetryableWhatsAppOutbox({
        tenantSlug: scope.tenantSlug,
        maxBatch: body.maxBatch !== undefined ? Number(body.maxBatch) : undefined,
        actor,
      });
      return NextResponse.json({
        success: true,
        summary,
        message: `تمت معالجة ${summary.processed} رسالة (أُرسل: ${summary.sent}، فشل: ${summary.failed}، متعثر نهائياً: ${summary.deadLettered}، مؤجل: ${summary.deferred})`,
      });
    }

    if (action === "QUICK_SEND") {
      const recipientPhone = String(body.recipientPhone || "").trim();
      const recipientName = String(body.recipientName || "مستلم").trim();
      const messageText = String(body.messageText || "").trim();
      const eventTypeRaw = String(body.eventType || "CUSTOM").trim().toUpperCase();
      if (!recipientPhone || !messageText) {
        return jsonError("رقم الجوال ونص الرسالة مطلوبان للإرسال السريع", 400);
      }

      const res = await sendQuickWhatsAppMessage({
        tenantSlug: scope.tenantSlug,
        eventType: eventTypeRaw as WhatsAppEventType,
        recipientName,
        recipientPhone,
        messageText,
        clientAccountId: body.clientAccountId ? String(body.clientAccountId) : null,
        customerId: body.customerId ? String(body.customerId) : null,
        requestId: body.requestId ? String(body.requestId) : null,
        forceWebLink: Boolean(body.forceWebLink),
        metadata:
          body.metadata && typeof body.metadata === "object"
            ? (body.metadata as Record<string, unknown>)
            : undefined,
        actor,
      });

      return NextResponse.json({
        success: true,
        messageRecord: res.message,
        whatsappUrl: res.whatsappUrl,
        message:
          res.message.status === "FAILED"
            ? "⚠️ تم تسجيل الرسالة وتعذر الإرسال التلقائي — يمكنك المتابعة عبر رابط واتساب المباشر"
            : "✅ تم إرسال الرسالة عبر واتساب وتوثيقها في سجل التدقيق",
      });
    }

    if (action === "SKIP") {
      const id = String(body.id || "").trim();
      if (!id) return jsonError("معرف المسودة مطلوب", 400);
      const skipped = await skipWhatsAppDraft({
        id,
        reason: body.reason ? String(body.reason) : undefined,
        actor,
      });
      return NextResponse.json({
        success: true,
        messageRecord: skipped,
        message: "تم تجاهل مسودة الإرسال وتوثيق ذلك",
      });
    }

    if (action === "CREATE_DRAFT") {
      const recipientName = String(body.recipientName || "").trim();
      const recipientPhone = String(body.recipientPhone || "").trim();
      const eventType = String(body.eventType || "BALANCE_SUMMARY")
        .trim()
        .toUpperCase() as WhatsAppEventType;
      if (!recipientName || !recipientPhone) {
        return jsonError("اسم العميل ورقم الجوال مطلوبان", 400);
      }

      const draft = await createWhatsAppDraftTx(prisma, {
        tenantSlug: scope.tenantSlug,
        idempotencyKey: body.idempotencyKey ? String(body.idempotencyKey) : undefined,
        eventType,
        clientAccountId: body.clientAccountId ? String(body.clientAccountId) : null,
        customerId: body.customerId ? String(body.customerId) : null,
        requestId: body.requestId ? String(body.requestId) : null,
        recipientName,
        recipientPhone,
        explicitMessageText: body.messageText ? String(body.messageText) : undefined,
        variables:
          body.variables && typeof body.variables === "object"
            ? (body.variables as Record<string, string | number | null | undefined>)
            : undefined,
      });

      if (draft && draft.status === "QUEUED") {
        await triggerAutoWhatsAppAfterCommit(scope.tenantSlug, draft);
      }

      return NextResponse.json({
        success: true,
        draft,
        message: "✅ تم إنشاء مسودة إشعار للمراجعة والاعتماد",
      });
    }

    return jsonError("إجراء غير معروف في قائمة الإشعارات", 400);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "تعذر تنفيذ العملية على قائمة الإشعارات";
    return jsonError(msg, 400);
  }
});
