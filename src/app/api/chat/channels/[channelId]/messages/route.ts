import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { ensureSqliteDatabaseReady } from "@/lib/sqliteBootstrap";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import {
  listChannelMessages,
  markChannelRead,
  postChannelMessage,
} from "@/lib/chat/teamChatService";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(
  req: NextRequest,
  context: { params: Promise<{ channelId: string }> }
) {
  try {
    await ensureSqliteDatabaseReady();
    const auth = await authorizeApiAction({}, req, {
      moduleId: "dashboard",
      action: "view",
    });
    if (!auth.ok) return auth.response;

    const { channelId } = await context.params;
    const { searchParams } = new URL(req.url);
    const before = searchParams.get("before");
    const limit = Number(searchParams.get("limit") || 50);
    const markRead = searchParams.get("markRead") !== "false";

    const res = await listChannelMessages({
      tenantSlug: getActiveTenantSlug(),
      channelId: decodeURIComponent(channelId).trim(),
      userId: auth.actor.userId || "",
      before,
      limit,
      markRead,
    });

    if (!res.ok) {
      return NextResponse.json(
        { success: false, code: res.code, error: res.error },
        { status: res.status }
      );
    }

    return NextResponse.json({
      success: true,
      channel: res.channel,
      hasMore: res.hasMore,
      messages: res.messages,
    });
  } catch (err) {
    console.error("GET /api/chat/channels/[channelId]/messages error:", err);
    return jsonError("تعذر تحميل رسائل القناة / Failed to load channel messages", 500);
  }
});

export const POST = withTenantRoute(async function POST(
  req: NextRequest,
  context: { params: Promise<{ channelId: string }> }
) {
  try {
    await ensureSqliteDatabaseReady();
    let body: Record<string, unknown>;
    try {
      body = (await req.clone().json()) as Record<string, unknown>;
    } catch {
      return jsonError("تنسيق JSON غير صالح / Invalid JSON payload", 400);
    }

    const isMarkRead = body.action === "mark_read";
    const auth = await authorizeApiAction(body, req, {
      moduleId: "dashboard",
      action: isMarkRead ? "view" : "create",
    });
    if (!auth.ok) return auth.response;

    const { channelId } = await context.params;
    const cleanChannelId = decodeURIComponent(channelId).trim();

    if (isMarkRead) {
      const readRes = await markChannelRead({
        tenantSlug: getActiveTenantSlug(),
        channelId: cleanChannelId,
        userId: auth.actor.userId || "",
      });
      if (!readRes.ok) {
        return NextResponse.json(
          { success: false, code: readRes.code, error: readRes.error },
          { status: readRes.status }
        );
      }
      return NextResponse.json({ success: true, lastReadAt: readRes.lastReadAt });
    }

    return withIdempotency(
      req,
      async () => {
        const res = await postChannelMessage({
          tenantSlug: getActiveTenantSlug(),
          channelId: cleanChannelId,
          actor: {
            userId: auth.actor.userId || "",
            userDisplay: auth.actor.userDisplay,
            userRole: auth.actor.userRole,
          },
          body: typeof body.body === "string" ? body.body : "",
          mentionUserIds: Array.isArray(body.mentionUserIds)
            ? body.mentionUserIds.filter((x): x is string => typeof x === "string")
            : undefined,
          attachmentIds: Array.isArray(body.attachmentIds)
            ? body.attachmentIds.filter((x): x is string => typeof x === "string")
            : undefined,
          linkedEntityType: typeof body.linkedEntityType === "string" ? body.linkedEntityType : null,
          linkedEntityId: typeof body.linkedEntityId === "string" ? body.linkedEntityId : null,
          linkedEntityRef: typeof body.linkedEntityRef === "string" ? body.linkedEntityRef : null,
          replyToMessageId: typeof body.replyToMessageId === "string" ? body.replyToMessageId : null,
        });

        if (!res.ok) {
          return NextResponse.json(
            { success: false, code: res.code, error: res.error },
            { status: res.status }
          );
        }

        return NextResponse.json({ success: true, message: res.message }, { status: 201 });
      },
      { userId: auth.actor.userId }
    );
  } catch (err) {
    console.error("POST /api/chat/channels/[channelId]/messages error:", err);
    return jsonError("تعذر إرسال الرسالة / Failed to send message", 500);
  }
});
